# Integración Tienda Nube → CRM

Cada pedido de la tienda crea o actualiza el **contacto** y su **deal** en el
embudo *Ventas Online*. El deal se identifica por `TN-<número de pedido>`.

| Pedido en Tienda Nube | Deal en el CRM |
|---|---|
| Creado / pago pendiente | **Pago pendiente** |
| Pagado | **Compra confirmada / En preparación** (+ etiqueta `Cliente`) |
| Despachado | **Despachado**, con transportista y código de seguimiento |
| Entregado | **Entregado / Postventa** |
| Cancelado, anulado o reembolsado | **Perdido**, motivo "Pago no concretado" |

- Los deals solo avanzan: si un aviso llega tarde o repetido, no hace retroceder nada.
- Lo que alguien cargó a mano (ciudad, tracking) no se pisa con datos vacíos.
- Todo contacto que entra queda con la etiqueta `Origen: Tienda Nube`, y con Ciudad y Provincia si el pedido las trae.
- La integración **no manda mensajes**. Para avisar al cliente se crea una automatización "Deal entra en una etapa" con la plantilla que corresponda (`pedido_confirmado`, `pedido_despachado`).

## Puesta en marcha (una sola vez)

1. **Migración**: ejecutar `supabase/migrations/045_tiendanube_integration.sql` en Supabase.
2. **Crear la app** en https://partners.tiendanube.com (cuenta de socio, gratis):
   - Tipo: app para tu propia tienda.
   - **URL de redirección**: `https://wacrm-wacrm.abkszs.easypanel.host/api/integrations/tiendanube/callback`
   - **Permisos (scopes)**: `read_orders` y `read_customers`.
   - **Webhooks de privacidad (LGPD)**:
     - Store redact: `https://wacrm-wacrm.abkszs.easypanel.host/api/integrations/tiendanube/privacy/store-redact`
     - Customers redact: `https://wacrm-wacrm.abkszs.easypanel.host/api/integrations/tiendanube/privacy/customers-redact`
     - Customers data request: `https://wacrm-wacrm.abkszs.easypanel.host/api/integrations/tiendanube/privacy/customers-data-request`
3. **Variables en Easypanel** (servicio `wacrm` → Entorno), las pega una persona:
   - `TIENDANUBE_APP_ID=<id de la app>`
   - `TIENDANUBE_CLIENT_SECRET=<client secret de la app>`
4. **Implementar** el servicio `wacrm`.
5. En el CRM, entrar a **/settings/tiendanube** → **Conectar Tienda Nube** → autorizar.
   Eso guarda el token (cifrado) y registra los webhooks de pedidos.
6. **Importar pedidos de los últimos 90 días** desde la misma página (opcional, se puede repetir).

## Diagnóstico

`/settings/tiendanube` muestra los últimos 20 eventos recibidos (ok / omitido / error con el detalle).
El webhook verifica la firma `x-linkedstore-hmac-sha256`; si el secreto no coincide, responde 401 y Tienda Nube reintenta.
