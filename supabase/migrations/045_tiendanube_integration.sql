-- ============================================================
-- 045_tiendanube_integration
--
-- Conexión Tienda Nube → CRM:
--   * tiendanube_stores  — una fila por tienda instalada (token cifrado
--                          con ENCRYPTION_KEY, igual que el de WhatsApp)
--   * tiendanube_webhook_log — rastro de cada webhook recibido, para
--                          diagnosticar sin leer logs del contenedor
--
-- Solo la service role escribe/lee (sin políticas). La UI consulta el
-- estado por una API route que nunca devuelve el token.
-- Idempotente. Requiere 044.
-- ============================================================

CREATE TABLE IF NOT EXISTS tiendanube_stores (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  store_id BIGINT NOT NULL UNIQUE,
  access_token TEXT NOT NULL,
  scope TEXT,
  installed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  webhooks_registered_at TIMESTAMPTZ,
  last_synced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tiendanube_stores_account ON tiendanube_stores(account_id);
ALTER TABLE tiendanube_stores ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS tiendanube_webhook_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id BIGINT,
  event TEXT,
  resource_id BIGINT,
  status TEXT NOT NULL CHECK (status IN ('ok', 'skipped', 'error')),
  detail TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tiendanube_webhook_log_created
  ON tiendanube_webhook_log(created_at DESC);
ALTER TABLE tiendanube_webhook_log ENABLE ROW LEVEL SECURITY;

-- Un pedido de Tienda Nube = un deal por cuenta. Protege contra webhooks
-- duplicados o concurrentes (Tienda Nube no garantiza orden ni unicidad).
CREATE UNIQUE INDEX IF NOT EXISTS uq_deals_account_order_ref
  ON deals(account_id, order_ref)
  WHERE order_ref IS NOT NULL;
