import { NextResponse, after } from 'next/server'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { fetchOrder, tiendanubeConfig } from '@/lib/tiendanube/api'
import { verifySignature } from '@/lib/tiendanube/mapping'
import { getStoreByStoreId, logWebhook } from '@/lib/tiendanube/store'
import { syncOrder } from '@/lib/tiendanube/sync'

export const maxDuration = 60

/**
 * Webhooks de pedidos de Tienda Nube (order/created, paid, packed,
 * fulfilled, cancelled, updated). Tienda Nube espera un 2XX en menos de
 * 3 s y reintenta durante 48 h; por eso respondemos enseguida y el
 * trabajo corre en `after()`. El payload solo trae { store_id, event, id }:
 * el pedido completo se pide a la API, así el estado siempre es el
 * actual aunque los eventos lleguen desordenados.
 */
export async function POST(request: Request) {
  const raw = await request.text()
  const ok = await verifySignature(
    raw,
    request.headers.get('x-linkedstore-hmac-sha256'),
    tiendanubeConfig().clientSecret,
  )
  if (!ok) {
    console.warn('[tiendanube] webhook rejected: invalid signature')
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }

  let payload: { store_id?: number | string; event?: string; id?: number | string }
  try {
    payload = JSON.parse(raw)
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const storeId = Number(payload.store_id)
  const orderId = Number(payload.id)
  const event = String(payload.event ?? '')

  after(async () => {
    const db = supabaseAdmin()
    const base = { store_id: storeId || null, event, resource_id: orderId || null }
    try {
      if (!event.startsWith('order/') || !storeId || !orderId) {
        await logWebhook(db, { ...base, status: 'skipped', detail: 'evento no soportado' })
        return
      }
      const store = await getStoreByStoreId(db, storeId)
      if (!store) {
        await logWebhook(db, { ...base, status: 'skipped', detail: 'tienda no conectada' })
        return
      }
      const order = await fetchOrder(storeId, store.accessToken, orderId)
      const result = await syncOrder(
        db,
        { accountId: store.accountId, userId: store.userId },
        order,
      )
      await logWebhook(db, { ...base, status: result.status, detail: result.detail })
    } catch (err) {
      console.error('[tiendanube] webhook processing failed:', err)
      await logWebhook(db, {
        ...base,
        status: 'error',
        detail: err instanceof Error ? err.message : String(err),
      })
    }
  })

  return NextResponse.json({ status: 'received' })
}
