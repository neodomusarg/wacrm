import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { tiendanubeConfig } from '@/lib/tiendanube/api'
import { verifySignature } from '@/lib/tiendanube/mapping'
import { logWebhook } from '@/lib/tiendanube/store'

/**
 * Webhooks de privacidad obligatorios (LGPD) que pide el portal de socios:
 *   store-redact            → la tienda desinstaló la app: borramos su token
 *   customers-redact        → registrado; el borrado de un contacto lo
 *   customers-data-request     decide una persona desde el CRM
 *
 * Se configuran como URLs en la app (no por API):
 *   /api/integrations/tiendanube/privacy/store-redact
 *   /api/integrations/tiendanube/privacy/customers-redact
 *   /api/integrations/tiendanube/privacy/customers-data-request
 */
const TOPICS = new Set(['store-redact', 'customers-redact', 'customers-data-request'])

export async function POST(
  request: Request,
  { params }: { params: Promise<{ topic: string }> },
) {
  const { topic } = await params
  if (!TOPICS.has(topic)) return NextResponse.json({ error: 'Unknown topic' }, { status: 404 })

  const raw = await request.text()
  const ok = await verifySignature(
    raw,
    request.headers.get('x-linkedstore-hmac-sha256'),
    tiendanubeConfig().clientSecret,
  )
  if (!ok) return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })

  let payload: { store_id?: number | string; customer?: { id?: number | string } }
  try {
    payload = JSON.parse(raw)
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const db = supabaseAdmin()
  const storeId = Number(payload.store_id) || null
  if (topic === 'store-redact' && storeId) {
    await db.from('tiendanube_stores').delete().eq('store_id', storeId)
  }
  await logWebhook(db, {
    store_id: storeId,
    event: topic,
    resource_id: Number(payload.customer?.id) || null,
    status: 'ok',
    detail: topic === 'store-redact' ? 'tienda desconectada' : 'solicitud registrada para revisión manual',
  })
  return NextResponse.json({ status: 'received' })
}
