import { randomBytes } from 'node:crypto'
import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { STATE_COOKIE, authorizeUrl, tiendanubeConfig } from '@/lib/tiendanube/api'

/**
 * Inicia la instalación: un admin del CRM abre
 * /api/integrations/tiendanube/install y lo mandamos a autorizar la app
 * en Tienda Nube. El `state` (cookie httpOnly) protege el callback de CSRF.
 */
export async function GET() {
  try {
    await requireRole('admin')
  } catch (err) {
    return toErrorResponse(err)
  }

  const { appId, configured } = tiendanubeConfig()
  if (!configured || !appId) {
    return NextResponse.json(
      { error: 'Faltan TIENDANUBE_APP_ID / TIENDANUBE_CLIENT_SECRET en el entorno' },
      { status: 503 },
    )
  }

  const state = randomBytes(24).toString('hex')
  const res = NextResponse.redirect(authorizeUrl(appId, state))
  res.cookies.set(STATE_COOKIE, state, {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    maxAge: 600,
    path: '/api/integrations/tiendanube',
  })
  return res
}
