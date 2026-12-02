// Aviso de pago de Mercado Pago: /api/mp/webhook
// El aviso solo dice "hay novedades del pago N". Todo lo demás se consulta a la API de Mercado Pago con nuestra clave.
import { json } from "./http.mjs";
import { applyPayment } from "./mp.mjs";

export function createWebhookHandler(stores, { mp = null } = {}) {
  return async (req) => {
    if (req.method !== "POST") return json({ error: "Método no permitido." }, 405);
    const url = new URL(req.url);
    const text = await req.text();
    if (text.length > 5000) return json({ error: "Datos inválidos." }, 413);
    let body = {};
    try { body = JSON.parse(text || "{}"); } catch { /* algunos avisos viajan solo por la URL */ }

    const topic = body.type || body.topic || url.searchParams.get("type") || url.searchParams.get("topic");
    const rawId = body?.data?.id ?? url.searchParams.get("data.id") ?? url.searchParams.get("id");
    if (topic !== "payment" || !/^\d{3,20}$/.test(String(rawId ?? ""))) return json({ ok: true, ignored: true });
    if (!mp?.configured) return json({ ok: true, ignored: true });

    let pay;
    try {
      pay = await mp.getPayment(String(rawId));
    } catch {
      return json({ error: "Reintentá más tarde." }, 500); // Mercado Pago vuelve a avisar
    }
    if (!pay) return json({ ok: true, ignored: true }); // pago inexistente o aviso de prueba
    const { outcome } = await applyPayment(stores, pay);
    return json({ ok: true, outcome });
  };
}
