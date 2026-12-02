// Cobro de la seña con Mercado Pago (Checkout Pro).
// Regla de oro: un pago NUNCA se da por bueno por lo que diga un aviso o la URL de retorno. Siempre se consulta
// a la API de Mercado Pago con nuestra clave privada y se compara estado, moneda, monto y referencia.

export const GRACE_MINUTES = 10; // margen extra antes de liberar un turno sin pagar (por si el aviso de pago demora)

export function makeMp(accessToken, fetchImpl = globalThis.fetch) {
  const configured = typeof accessToken === "string" && accessToken.length >= 20;
  async function call(method, path, body) {
    const r = await fetchImpl("https://api.mercadopago.com" + path, {
      method,
      headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(8000),
    });
    let json = {};
    try { json = JSON.parse(await r.text()); } catch { /* respuesta sin cuerpo */ }
    return { status: r.status, ok: r.ok, body: json };
  }
  return {
    configured,
    // → { id, url } o lanza error
    async createPreference(preference) {
      const r = await call("POST", "/checkout/preferences", preference);
      if (!r.ok || !r.body?.init_point) throw new Error("mp_preference_" + r.status);
      return { id: r.body.id, url: r.body.init_point };
    },
    // → el pago, o null si no existe; lanza error si Mercado Pago no responde (para que el aviso se reintente)
    async getPayment(id) {
      const r = await call("GET", "/v1/payments/" + encodeURIComponent(id));
      if (r.status === 404 || r.status === 400) return null;
      if (!r.ok) throw new Error("mp_payment_" + r.status);
      return r.body;
    },
  };
}

// La referencia une un pago con UNA reserva concreta: horario + momento de creación (así un horario reusado no se confunde).
export const makeRef = (id, created) => `${id}.${created}`;
export function parseRef(ref) {
  const m = /^(\d{4}-\d{2}-\d{2}_\d{4})\.(\d{10,15})$/.exec(String(ref || ""));
  return m ? { id: m[1], created: Number(m[2]) } : null;
}

const isoAR = (ms) => new Date(ms - 3 * 3600 * 1000).toISOString().replace("Z", "-03:00");

export function buildPreference({ cfg, rec, ref, origin, now = Date.now() }) {
  const back = (estado) => `${origin}/?pago=${estado}&ref=${encodeURIComponent(ref)}`;
  return {
    items: [{ id: ref, title: `Seña · ${rec.service}`.slice(0, 60), quantity: 1, unit_price: rec.deposit.amount, currency_id: "ARS" }],
    external_reference: ref,
    notification_url: origin + "/api/mp/webhook",
    back_urls: { success: back("ok"), pending: back("pendiente"), failure: back("error") },
    auto_return: "approved",
    expires: true,
    expiration_date_from: isoAR(now),
    expiration_date_to: isoAR(now + cfg.deposit.holdMinutes * 60000),
    // Solo medios que se acreditan al instante: un pago en efectivo tardaría más que lo que se guarda el horario
    payment_methods: { excluded_payment_types: [{ id: "ticket" }, { id: "atm" }] },
  };
}

// ---------- Horarios guardados mientras se paga ----------
const holdKey = (id, created) => `hold_${id}_${created}`;
export const addHold = (stores, id, created, until) => stores.limites.setJSON(holdKey(id, created), { id, created, until });
export const removeHold = (stores, id, created) => stores.limites.delete(holdKey(id, created));

// Libera los turnos con pago pendiente que ya vencieron. Se llama cada vez que alguien mira los horarios.
export async function releaseExpired(stores, now = Date.now()) {
  const { blobs } = await stores.limites.list({ prefix: "hold_" });
  let released = 0;
  for (const { key } of blobs) {
    const h = await stores.limites.get(key, { type: "json" });
    if (!h) continue;
    if (h.until + GRACE_MINUTES * 60000 > now) continue;
    const rec = await stores.turnos.get(h.id, { type: "json" });
    if (rec && rec.created === h.created && !rec.deposit?.paid && !rec.deposit?.review && (rec.status || "pendiente") === "pendiente") {
      await stores.archivo.setJSON(`${h.id}_${h.created}`, { ...rec, status: "cancelado", cancelReason: "sin_pago", canceledAt: now });
      await stores.turnos.delete(h.id);
      released++;
    }
    await stores.limites.delete(key);
  }
  return released;
}

// ---------- Pagos que no encajan con ningún turno (hay que devolverlos desde Mercado Pago) ----------
export async function listOrphans(stores) {
  const { blobs } = await stores.limites.list({ prefix: "orphan_" });
  const rows = await Promise.all(blobs.map((b) => stores.limites.get(b.key, { type: "json" })));
  return rows.filter(Boolean).sort((a, b) => b.at - a.at);
}
export const dismissOrphan = (stores, paymentId) => stores.limites.delete(`orphan_${paymentId}`);

// Aplica un pago YA CONSULTADO a la API. Devuelve { outcome }:
// confirmed | already | review | refunded | pending | failed | revived | orphan | ignored
export async function applyPayment(stores, pay, now = Date.now()) {
  const ref = parseRef(pay?.external_reference);
  if (!ref) return { outcome: "ignored" };
  const pid = String(pay.id);
  const approved = pay.status === "approved";
  const amountOk = (rec) => pay.currency_id === "ARS" && Math.abs(Number(pay.transaction_amount) - rec.deposit.amount) < 0.01;

  const rec = await stores.turnos.get(ref.id, { type: "json" });
  if (rec && rec.created === ref.created && rec.deposit?.required) {
    const dep = rec.deposit;
    if (dep.paid && dep.paymentId === pid && approved) return { outcome: "already", turno: rec };

    if (dep.paymentId === pid && (pay.status === "refunded" || pay.status === "charged_back")) {
      rec.deposit = { ...dep, paid: false, review: { reason: "devuelto", paymentId: pid } };
      await stores.turnos.setJSON(ref.id, rec);
      return { outcome: "refunded", turno: rec };
    }
    if (approved) {
      if (!amountOk(rec)) {
        // pagó otro monto: no se confirma solo, queda marcado para que lo resuelva la manicura
        rec.deposit = { ...dep, review: { reason: "monto", paymentId: pid, paid: Number(pay.transaction_amount), expected: dep.amount } };
        await stores.turnos.setJSON(ref.id, rec);
        return { outcome: "review", turno: rec };
      }
      rec.deposit = { ...dep, paid: true, paidAt: now, method: "mercadopago", paymentId: pid, review: null };
      if ((rec.status || "pendiente") === "pendiente") rec.status = "confirmado";
      await stores.turnos.setJSON(ref.id, rec);
      await removeHold(stores, ref.id, ref.created);
      await stores.archivo.delete(`${ref.id}_${ref.created}`); // por si se liberó justo en ese instante
      return { outcome: "confirmed", turno: rec };
    }
    return { outcome: ["pending", "in_process", "authorized"].includes(pay.status) ? "pending" : "failed" };
  }

  // No hay turno vivo para esta referencia
  if (!approved) return { outcome: "ignored" };
  const arcKey = `${ref.id}_${ref.created}`;
  const arc = await stores.archivo.get(arcKey, { type: "json" });
  if (arc?.cancelReason === "sin_pago" && arc.deposit?.required && amountOk(arc)) {
    // Pagó después de que se liberó el horario: si sigue libre, se lo devolvemos confirmado
    const { cancelReason, canceledAt, ...base } = arc;
    const revived = { ...base, status: "confirmado", deposit: { ...arc.deposit, paid: true, paidAt: now, method: "mercadopago", paymentId: pid, review: null } };
    const res = await stores.turnos.setJSON(ref.id, revived, { onlyIfNew: true });
    if (res.modified) {
      await stores.archivo.delete(arcKey);
      return { outcome: "revived", turno: revived };
    }
  }
  await stores.limites.setJSON(`orphan_${pid}`, {
    paymentId: pid,
    amount: Number(pay.transaction_amount),
    ref: String(pay.external_reference),
    name: arc?.name || null,
    service: arc?.service || null,
    date: arc?.date || ref.id.slice(0, 10),
    time: arc?.time || null,
    reason: arc ? (arc.cancelReason === "sin_pago" ? "horario_ocupado" : "turno_cancelado") : "sin_turno",
    at: now,
  });
  return { outcome: "orphan" };
}

// Estado de una reserva para la pantalla de retorno de la clienta (sin datos personales)
export async function reservationState(stores, ref, now = Date.now()) {
  const rec = await stores.turnos.get(ref.id, { type: "json" });
  if (rec && rec.created === ref.created) {
    const base = { service: rec.service, date: rec.date, time: rec.time, firstName: String(rec.name || "").split(" ")[0], amount: rec.deposit?.amount || 0 };
    if (rec.deposit?.paid) return { estado: "confirmado", ...base };
    if (rec.deposit?.review) return { estado: "revision", ...base };
    if (rec.deposit?.holdUntil && rec.deposit.holdUntil + GRACE_MINUTES * 60000 < now) return { estado: "vencido", ...base };
    return { estado: "pendiente_pago", ...base, holdUntil: rec.deposit?.holdUntil || null, payUrl: rec.deposit?.payUrl || null };
  }
  const arc = await stores.archivo.get(`${ref.id}_${ref.created}`, { type: "json" });
  if (arc?.cancelReason === "sin_pago") return { estado: "vencido", service: arc.service, date: arc.date, time: arc.time, firstName: String(arc.name || "").split(" ")[0], amount: arc.deposit?.amount || 0 };
  return { estado: "desconocido" };
}
