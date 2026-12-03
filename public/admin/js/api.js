// Todas las llamadas al servidor del panel. Si la sesión venció, vuelve al login.
async function call(method, path, body) {
  let r;
  try {
    r = await fetch("/api/admin/" + path, {
      method,
      credentials: "same-origin",
      cache: "no-store",
      headers: { "content-type": "application/json", "x-requested-with": "toxi" },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error("Sin conexión. Revisá tu internet y probá de nuevo.");
  }
  if (r.status === 401) {
    location.replace("/admin/login.html");
    throw new Error("Tu sesión venció. Ingresá de nuevo.");
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || "Algo salió mal. Probá de nuevo.");
  return j;
}

export const api = {
  me: () => call("GET", "me"),
  logout: () => call("POST", "logout"),
  resumen: () => call("GET", "resumen"),
  agenda: () => call("GET", "agenda"),
  turno: (id, action, extra = {}) => call("POST", "turno", { id, action, ...extra }),
  turnoNuevo: (data) => call("POST", "turno-nuevo", data),
  clientas: () => call("GET", "clientas"),
  nota: (key, notes) => call("POST", "clienta-nota", { key, notes }),
  metricas: (dias) => call("GET", "metricas?dias=" + dias),
  getConfig: () => call("GET", "config"),
  putConfig: (config) => call("PUT", "config", config),
  recordatorioPrueba: () => call("POST", "recordatorio-prueba"),
  mpConectar: () => call("POST", "mp-conectar"),
  mpDesconectar: () => call("POST", "mp-desconectar"),
  descartarPago: (paymentId) => call("POST", "pago-huerfano", { paymentId }),
};
