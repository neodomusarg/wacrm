import { timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { cookies } from 'next/headers'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { encrypt } from '@/lib/whatsapp/encryption'
import { STATE_COOKIE, ensureOrderWebhooks, exchangeCode } from '@/lib/tiendanube/api'
import { publicOrigin } from '@/lib/tiendanube/store'

/**
 * Vuelta de Tienda Nube después de autorizar la app ("URL de
 * redirección" en el portal de socios). Canjea el código por el token,
 * guarda la tienda para la cuenta del admin logueado y registra los
 * webhooks de pedidos.
 */
export async function GET(request: Request) {
  let ctx
  try {
    ctx = await requireRole('admin')
  } catch (err) {
    return toErrorResponse(err)
  }

  const url = new URL(request.url)
  const origin = publicOrigin(request)
  const done = (result: string) =>
    NextResponse.redirect(`${origin}/settings/tiendanube?result=${encodeURIComponent(result)}`)

  const code = url.searchParams.get('code')
  const state = url.searchParams.get('state') ?? ''
  const jar = await cookies()
  const expected = jar.get(STATE_COOKIE)?.value ?? ''
  jar.delete(STATE_COOKIE)
  if (
    !code ||
    !expected ||
    state.length !== expected.length ||
    !timingSafeEqual(Buffer.from(state), Buffer.from(expected))
  ) {
    return done('error-estado')
  }

  try {
    const { accessToken, storeId, scope } = await exchangeCode(code)
    const db = supabaseAdmin()

    // Una tienda pertenece a una sola cuenta del CRM.
    const { data: other } = await db
      .from('tiendanube_stores')
      .select('account_id')
      .eq('store_id', storeId)
      .maybeSingle()
    if (other && other.account_id !== ctx.accountId) return done('error-otra-cuenta')

    const { error } = await db.from('tiendanube_stores').upsert(
      {
        account_id: ctx.accountId,
        store_id: storeId,
        access_token: encrypt(accessToken),
        scope,
        installed_by: ctx.userId,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'store_id' },
    )
    if (error) throw new Error(error.message)

    await ensureOrderWebhooks(storeId, accessToken, `${origin}/api/integrations/tiendanube/webhook`)
    await db
      .from('tiendanube_stores')
      .update({ webhooks_registered_at: new Date().toISOString() })
      .eq('store_id', storeId)

    return done('conectado')
  } catch (err) {
    console.error('[tiendanube] callback failed:', err)
    return done('error')
  }
}
