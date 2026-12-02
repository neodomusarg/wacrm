/**
 * Tienda Nube → CRM: reglas puras (sin red ni base), testeadas aparte.
 *
 * Referencia: https://tiendanube.github.io/api-documentation/resources/order
 */

/** Subconjunto del recurso Order que usamos. */
export interface TnOrder {
  id: number;
  number: number;
  status?: 'open' | 'closed' | 'cancelled' | string;
  payment_status?: string;
  shipping_status?: string;
  total?: string | number;
  currency?: string;
  contact_name?: string | null;
  contact_phone?: string | null;
  contact_email?: string | null;
  customer?: { name?: string | null; phone?: string | null; email?: string | null } | null;
  shipping_address?: {
    city?: string | null;
    province?: string | null;
    locality?: string | null;
    phone?: string | null;
  } | null;
  products?: Array<{ name?: string; quantity?: string | number }>;
  fulfillments?: TnFulfillment[];
  fulfillment_orders?: TnFulfillment[];
  created_at?: string;
}

export interface TnFulfillment {
  shipping?: {
    carrier?: { name?: string | null } | null;
    option?: { name?: string | null } | null;
  } | null;
  tracking_info?: { code?: string | null; url?: string | null } | null;
}

/** Claves de etapa del embudo Online (ver ONLINE_PIPELINE en neodomus.ts). */
export type OnlineStageKey =
  | 'online_payment_pending'
  | 'online_confirmed'
  | 'online_shipped'
  | 'online_delivered'
  | 'online_lost';

/** Orden de avance; un pedido nunca retrocede salvo para cancelarse. */
const STAGE_RANK: Record<OnlineStageKey, number> = {
  online_payment_pending: 0,
  online_confirmed: 1,
  online_shipped: 2,
  online_delivered: 3,
  online_lost: 99,
};

const PAID = new Set(['paid', 'partially_paid', 'authorized']);
const VOIDED = new Set(['voided', 'refunded', 'abandoned']);

/** Etapa en la que debería estar un deal según el estado del pedido. */
export function targetStageFor(order: TnOrder): OnlineStageKey {
  if (order.status === 'cancelled' || VOIDED.has(order.payment_status ?? '')) {
    return 'online_lost';
  }
  if (order.shipping_status === 'delivered') return 'online_delivered';
  if (order.shipping_status === 'shipped' || order.shipping_status === 'partially_fulfilled') {
    return 'online_shipped';
  }
  if (PAID.has(order.payment_status ?? '')) return 'online_confirmed';
  return 'online_payment_pending';
}

/**
 * ¿Hay que mover el deal? Solo hacia adelante (los webhooks llegan
 * desordenados y duplicados) o a "perdido" cuando se cancela. Un deal
 * que alguien movió a mano a una etapa que no es de pedidos (p. ej. "En
 * pausa") no se toca salvo que el pedido avance.
 */
export function shouldMoveStage(
  currentKey: string | null | undefined,
  target: OnlineStageKey,
): boolean {
  if (!currentKey) return true;
  if (currentKey === target) return false;
  if (currentKey === 'online_lost') return false; // perdido es terminal para la sync
  if (target === 'online_lost') return true;
  const current = STAGE_RANK[currentKey as OnlineStageKey];
  if (current === undefined) return STAGE_RANK[target] >= STAGE_RANK.online_confirmed;
  return STAGE_RANK[target] > current;
}

/**
 * Teléfono argentino en el formato que usa WhatsApp: +549 + área +
 * número. Tienda Nube guarda celulares sin el 9 (+543515551234) y a veces
 * con 0 / 15 locales.
 */
export function normalizeArPhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let d = raw.replace(/[^\d+]/g, '');
  if (!d) return null;
  if (d.startsWith('00')) d = '+' + d.slice(2);
  if (!d.startsWith('+')) {
    d = d.replace(/^0/, '');
    d = d.startsWith('54') ? '+' + d : '+54' + d;
  }
  if (d.startsWith('+54') && !d.startsWith('+549')) {
    const national = d.slice(3).replace(/^0/, '');
    if (national.length === 10) d = '+549' + national;
  }
  const digits = d.replace(/\D/g, '');
  return digits.length >= 10 && digits.length <= 15 ? d : null;
}

export function orderRef(order: Pick<TnOrder, 'number'>): string {
  return `TN-${order.number}`;
}

export function customerOf(order: TnOrder) {
  return {
    name: (order.contact_name || order.customer?.name || '').trim() || null,
    phone: normalizeArPhone(
      order.contact_phone || order.customer?.phone || order.shipping_address?.phone,
    ),
    email: (order.contact_email || order.customer?.email || '').trim().toLowerCase() || null,
  };
}

/** Datos de envío del primer fulfillment que tenga seguimiento. */
export function trackingOf(order: TnOrder): { code: string | null; carrier: string | null } {
  const list = [...(order.fulfillment_orders ?? []), ...(order.fulfillments ?? [])];
  const withCode = list.find((f) => f.tracking_info?.code) ?? list[0];
  return {
    code: withCode?.tracking_info?.code?.trim() || null,
    carrier:
      withCode?.shipping?.carrier?.name?.trim() ||
      withCode?.shipping?.option?.name?.trim() ||
      null,
  };
}

export function productsSummary(order: TnOrder, max = 3): string {
  const items = (order.products ?? []).filter((p) => p.name);
  const text = items
    .slice(0, max)
    .map((p) => (Number(p.quantity) > 1 ? `${p.quantity}× ${p.name}` : p.name))
    .join(', ');
  return items.length > max ? `${text} y ${items.length - max} más` : text;
}

/** Firma del webhook: HMAC-SHA256 del cuerpo crudo con el secreto de la app. */
export async function computeSignature(body: string, secret: string): Promise<string> {
  const { createHmac } = await import('node:crypto');
  return createHmac('sha256', secret).update(body, 'utf8').digest('hex');
}

export async function verifySignature(
  body: string,
  header: string | null,
  secret: string | undefined,
): Promise<boolean> {
  if (!header || !secret) return false;
  const { createHmac, timingSafeEqual } = await import('node:crypto');
  const mac = createHmac('sha256', secret).update(body, 'utf8').digest();
  // La doc muestra hex; aceptamos también base64 por si cambia.
  const h = header.trim();
  const pairs: Array<[string, string]> = [
    [mac.toString('hex'), h.toLowerCase()],
    [mac.toString('base64'), h],
  ];
  return pairs.some(([expected, got]) => {
    const a = Buffer.from(expected);
    const b = Buffer.from(got);
    return a.length === b.length && timingSafeEqual(a, b);
  });
}
