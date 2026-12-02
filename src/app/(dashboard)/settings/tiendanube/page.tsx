"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { Loader2, ShoppingBag, RefreshCw, PlugZap } from "lucide-react";

interface Status {
  configured: boolean;
  connected: boolean;
  store: {
    store_id: number;
    webhooks_registered_at: string | null;
    last_synced_at: string | null;
    created_at: string;
  } | null;
  recent: Array<{
    event: string | null;
    resource_id: number | null;
    status: "ok" | "skipped" | "error";
    detail: string | null;
    created_at: string;
  }>;
}

const RESULT_MESSAGES: Record<string, string> = {
  conectado: "Tienda conectada y webhooks registrados.",
  "error-estado": "La autorización venció o no coincide. Probá conectar de nuevo.",
  "error-otra-cuenta": "Esa tienda ya está conectada a otra cuenta del CRM.",
  error: "No se pudo completar la conexión. Revisá el registro del servidor.",
};

function fmt(ts: string | null | undefined) {
  return ts ? new Date(ts).toLocaleString("es-AR") : "—";
}

/**
 * Integración con Tienda Nube (Neo Domus). Página propia, en español,
 * fuera del riel de Configuración para no tocar las traducciones del
 * template: se entra por /settings/tiendanube.
 */
function TiendanubeSettings() {
  const params = useSearchParams();
  const [status, setStatus] = useState<Status | null>(null);
  const [syncing, setSyncing] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch("/api/integrations/tiendanube");
    if (!res.ok) {
      toast.error("Solo un administrador puede ver esta integración.");
      return;
    }
    setStatus(await res.json());
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const result = params.get("result");
    if (!result) return;
    const msg = RESULT_MESSAGES[result] ?? result;
    if (result === "conectado") toast.success(msg);
    else toast.error(msg);
  }, [params]);

  async function syncNow() {
    setSyncing(true);
    try {
      const res = await fetch("/api/integrations/tiendanube", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ days: 90 }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? res.statusText);
      toast.success(
        `Pedidos: ${data.orders} · nuevos ${data.created} · actualizados ${data.updated} · omitidos ${data.skipped}` +
          (data.errors?.length ? ` · errores ${data.errors.length}` : ""),
      );
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Falló la importación");
    } finally {
      setSyncing(false);
    }
  }

  if (!status) {
    return (
      <div className="flex h-64 items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <ShoppingBag className="h-5 w-5" />
        </div>
        <div>
          <h1 className="text-xl font-semibold text-foreground">Tienda Nube</h1>
          <p className="text-sm text-muted-foreground">
            Cada pedido crea o actualiza el contacto y su deal en el embudo Ventas Online.
          </p>
        </div>
      </div>

      <div className="space-y-3 rounded-xl border border-border bg-card p-4">
        {!status.configured ? (
          <p className="text-sm text-amber-400">
            Faltan las variables TIENDANUBE_APP_ID y TIENDANUBE_CLIENT_SECRET en Easypanel.
          </p>
        ) : status.connected && status.store ? (
          <dl className="grid grid-cols-2 gap-2 text-sm">
            <dt className="text-muted-foreground">Tienda</dt>
            <dd className="text-foreground">#{status.store.store_id}</dd>
            <dt className="text-muted-foreground">Conectada</dt>
            <dd className="text-foreground">{fmt(status.store.created_at)}</dd>
            <dt className="text-muted-foreground">Webhooks</dt>
            <dd className="text-foreground">{fmt(status.store.webhooks_registered_at)}</dd>
            <dt className="text-muted-foreground">Última importación</dt>
            <dd className="text-foreground">{fmt(status.store.last_synced_at)}</dd>
          </dl>
        ) : (
          <p className="text-sm text-muted-foreground">Todavía no hay una tienda conectada.</p>
        )}

        <div className="flex flex-wrap gap-2 pt-2">
          {status.configured && (
            // Navegación completa (no router): la ruta redirige a tiendanube.com.
            <a href="/api/integrations/tiendanube/install">
              <Button variant={status.connected ? "outline" : "default"}>
                <PlugZap className="mr-1 h-4 w-4" />
                {status.connected ? "Reconectar" : "Conectar Tienda Nube"}
              </Button>
            </a>
          )}
          {status.connected && (
            <Button variant="outline" onClick={() => void syncNow()} disabled={syncing}>
              {syncing ? (
                <Loader2 className="mr-1 h-4 w-4 animate-spin" />
              ) : (
                <RefreshCw className="mr-1 h-4 w-4" />
              )}
              Importar pedidos de los últimos 90 días
            </Button>
          )}
        </div>
      </div>

      {status.recent.length > 0 && (
        <div className="rounded-xl border border-border bg-card p-4">
          <h2 className="mb-3 text-sm font-semibold text-muted-foreground">Últimos eventos</h2>
          <ul className="space-y-1.5 text-xs">
            {status.recent.map((r, i) => (
              <li key={i} className="flex gap-2">
                <span className="w-36 shrink-0 text-muted-foreground">{fmt(r.created_at)}</span>
                <span
                  className={
                    r.status === "error"
                      ? "text-red-400"
                      : r.status === "skipped"
                        ? "text-amber-400"
                        : "text-emerald-400"
                  }
                >
                  {r.event} {r.resource_id ? `#${r.resource_id}` : ""} — {r.detail}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export default function TiendanubePage() {
  return (
    <Suspense fallback={null}>
      <TiendanubeSettings />
    </Suspense>
  );
}
