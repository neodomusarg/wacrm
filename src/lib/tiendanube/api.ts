import type { TnOrder } from './mapping';

/**
 * Cliente mínimo de la API de Tienda Nube (versión 2025-03).
 * Doc: https://tiendanube.github.io/api-documentation/intro
 *
 * Variables de entorno:
 *   TIENDANUBE_APP_ID         — id de la app en el portal de socios
 *   TIENDANUBE_CLIENT_SECRET  — secreto de la app (token OAuth y firma de webhooks)
 *   TIENDANUBE_CONTACT_EMAIL  — opcional, email o URL de contacto para el
 *                               User-Agent que exige la API
 */
const API_BASE = 'https://api.tiendanube.com/2025-03';
const AUTH_BASE = 'https://www.tiendanube.com/apps';

/** Cookie httpOnly con el `state` OAuth entre install y callback. */
export const STATE_COOKIE = 'tn_oauth_state';

/** Eventos de pedido a los que nos suscribimos. */
export const ORDER_EVENTS = [
  'order/created',
  'order/paid',
  'order/packed',
  'order/fulfilled',
  'order/cancelled',
  'order/updated',
] as const;

export class TiendanubeError extends Error {
  constructor(message: string, public status: number) {
    super(message);
    this.name = 'TiendanubeError';
  }
}

export function tiendanubeConfig() {
  const appId = process.env.TIENDANUBE_APP_ID?.trim();
  const clientSecret = process.env.TIENDANUBE_CLIENT_SECRET?.trim();
  return { appId, clientSecret, configured: Boolean(appId && clientSecret) };
}

function userAgent(): string {
  const contact = process.env.TIENDANUBE_CONTACT_EMAIL?.trim() || 'https://www.neodomus.com.ar';
  return `NeoDomus CRM (${contact})`;
}

export function authorizeUrl(appId: string, state: string): string {
  return `${AUTH_BASE}/${encodeURIComponent(appId)}/authorize?state=${encodeURIComponent(state)}`;
}

/** Canjea el `code` del instalador por un token permanente. */
export async function exchangeCode(code: string): Promise<{
  accessToken: string;
  storeId: number;
  scope: string | null;
}> {
  const { appId, clientSecret } = tiendanubeConfig();
  if (!appId || !clientSecret) throw new TiendanubeError('Tienda Nube no está configurado', 503);
  const res = await fetch(`${AUTH_BASE}/authorize/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: appId,
      client_secret: clientSecret,
      grant_type: 'authorization_code',
      code,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  const storeId = Number(data?.user_id ?? data?.store_id);
  if (!res.ok || !data?.access_token || !Number.isFinite(storeId)) {
    throw new TiendanubeError(
      `No se pudo obtener el token (${res.status}): ${String(data?.error_description ?? data?.error ?? '')}`,
      502,
    );
  }
  return {
    accessToken: String(data.access_token),
    storeId,
    scope: typeof data.scope === 'string' ? data.scope : null,
  };
}

async function api<T>(
  storeId: number,
  token: string,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const res = await fetch(`${API_BASE}/${storeId}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      'User-Agent': userAgent(),
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new TiendanubeError(`Tienda Nube ${init.method ?? 'GET'} ${path} → ${res.status} ${text.slice(0, 200)}`, res.status);
  }
  return (await res.json()) as T;
}

export function fetchOrder(storeId: number, token: string, orderId: number): Promise<TnOrder> {
  // fulfillment_orders trae transportista y código de seguimiento.
  return api<TnOrder>(storeId, token, `/orders/${orderId}?aggregates=fulfillment_orders`);
}

export function listOrders(
  storeId: number,
  token: string,
  opts: { page: number; perPage?: number; createdAtMin?: string },
): Promise<TnOrder[]> {
  const q = new URLSearchParams({
    page: String(opts.page),
    per_page: String(opts.perPage ?? 50),
    aggregates: 'fulfillment_orders',
  });
  if (opts.createdAtMin) q.set('created_at_min', opts.createdAtMin);
  return api<TnOrder[]>(storeId, token, `/orders?${q}`).catch((err) => {
    // Página más allá del final → 404 en Tienda Nube.
    if (err instanceof TiendanubeError && err.status === 404) return [];
    throw err;
  });
}

/** Registra (o reconcilia) los webhooks de pedidos apuntando a `url`. */
export async function ensureOrderWebhooks(storeId: number, token: string, url: string): Promise<void> {
  const existing = await api<Array<{ id: number; event: string; url: string }>>(storeId, token, '/webhooks');
  for (const event of ORDER_EVENTS) {
    const match = existing.find((w) => w.event === event);
    if (match && match.url === url) continue;
    if (match) {
      await api(storeId, token, `/webhooks/${match.id}`, { method: 'PUT', body: { url } });
    } else {
      await api(storeId, token, '/webhooks', { method: 'POST', body: { event, url } });
    }
  }
}
