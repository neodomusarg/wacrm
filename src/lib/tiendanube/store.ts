import type { SupabaseClient } from '@supabase/supabase-js';
import { decrypt } from '@/lib/whatsapp/encryption';

export interface ConnectedStore {
  storeId: number;
  accountId: string;
  accessToken: string;
  /** user_id de auditoría para lo que la sync inserte. */
  userId: string;
}

export async function getStoreByStoreId(
  db: SupabaseClient,
  storeId: number,
): Promise<ConnectedStore | null> {
  const { data } = await db
    .from('tiendanube_stores')
    .select('store_id, account_id, access_token, installed_by, accounts(owner_user_id)')
    .eq('store_id', storeId)
    .maybeSingle();
  if (!data) return null;
  const account = (Array.isArray(data.accounts) ? data.accounts[0] : data.accounts) as
    | { owner_user_id?: string }
    | null;
  const userId = (data.installed_by as string | null) ?? account?.owner_user_id;
  if (!userId) return null;
  return {
    storeId: Number(data.store_id),
    accountId: data.account_id as string,
    accessToken: decrypt(data.access_token as string),
    userId,
  };
}

export async function getStoreForAccount(
  db: SupabaseClient,
  accountId: string,
): Promise<ConnectedStore | null> {
  const { data } = await db
    .from('tiendanube_stores')
    .select('store_id')
    .eq('account_id', accountId)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();
  return data ? getStoreByStoreId(db, Number(data.store_id)) : null;
}

export async function logWebhook(
  db: SupabaseClient,
  row: {
    store_id: number | null;
    event: string | null;
    resource_id: number | null;
    status: 'ok' | 'skipped' | 'error';
    detail: string;
  },
): Promise<void> {
  const { error } = await db.from('tiendanube_webhook_log').insert({
    ...row,
    detail: row.detail.slice(0, 500),
  });
  if (error) console.error('[tiendanube] webhook log failed:', error.message);
}

/** Origen público de la app (detrás del proxy de Easypanel). */
export function publicOrigin(request: Request): string {
  const explicit = process.env.NEXT_PUBLIC_SITE_URL?.trim().replace(/\/+$/, '');
  if (explicit) return explicit;
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host');
  const proto = request.headers.get('x-forwarded-proto') ?? 'https';
  return host ? `${proto.split(',')[0]}://${host.split(',')[0]}` : new URL(request.url).origin;
}
