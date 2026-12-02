import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { listOrders, tiendanubeConfig } from '@/lib/tiendanube/api'
import { getStoreForAccount } from '@/lib/tiendanube/store'
import { syncOrder } from '@/lib/tiendanube/sync'

export const maxDuration = 300

/** Estado de la integración (nunca devuelve el token). */
export async function GET() {
  let ctx
  try {
    ctx = await requireRole('admin')
  } catch (err) {
    return toErrorResponse(err)
  }
  const db = supabaseAdmin()
  const { data: store } = await db
    .from('tiendanube_stores')
    .select('store_id, scope, webhooks_registered_at, last_synced_at, created_at')
    .eq('account_id', ctx.accountId)
    .maybeSingle()
  const { data: log } = store
    ? await db
        .from('tiendanube_webhook_log')
        .select('event, resource_id, status, detail, created_at')
        .eq('store_id', store.store_id)
        .order('created_at', { ascending: false })
        .limit(20)
    : { data: [] }
  return NextResponse.json({
    configured: tiendanubeConfig().configured,
    connected: Boolean(store),
    store,
    recent: log ?? [],
  })
}

/**
 * Importa los pedidos de los últimos `days` días (default 90, máx. 365).
 * Útil justo después de conectar, para traer el historial reciente; es
 * idempotente, se puede repetir. Body opcional: { "days": 30 }.
 */
export async function POST(request: Request) {
  let ctx
  try {
    ctx = await requireRole('admin')
  } catch (err) {
    return toErrorResponse(err)
  }
  const body = (await request.json().catch(() => ({}))) as { days?: number }
  const days = Math.min(Math.max(Number(body.days) || 90, 1), 365)

  const db = supabaseAdmin()
  const store = await getStoreForAccount(db, ctx.accountId)
  if (!store) return NextResponse.json({ error: 'Tienda Nube no está conectado' }, { status: 409 })

  const since = new Date(Date.now() - days * 86_400_000).toISOString()
  const summary = { orders: 0, created: 0, updated: 0, skipped: 0, errors: [] as string[] }

  for (let page = 1; page <= 10; page++) {
    const orders = await listOrders(store.storeId, store.accessToken, { page, createdAtMin: since })
    for (const order of orders) {
      summary.orders++
      try {
        const r = await syncOrder(db, { accountId: store.accountId, userId: store.userId }, order)
        if (r.status === 'skipped') summary.skipped++
        else if (r.detail.includes('creado')) summary.created++
        else summary.updated++
      } catch (err) {
        summary.errors.push(`#${order.number}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    if (orders.length < 50) break
  }

  await db
    .from('tiendanube_stores')
    .update({ last_synced_at: new Date().toISOString() })
    .eq('store_id', store.storeId)

  return NextResponse.json({ days, ...summary })
}
