// API pública: /api/turnos  (reservas de las clientas). Nunca devuelve nombres ni teléfonos.
import { createHash } from "node:crypto";
import { bookableDays, slotId, todayAR, validateBooking } from "../../public/shared/rules.mjs";
import { json, readJson } from "./http.mjs";
import { loadConfig, newRecord } from "./data.mjs";
import { addHold, applyPayment, buildPreference, makeRef, parseRef, releaseExpired, reservationState } from "./mp.mjs";

// Máximo de turnos que se pueden sacar por dispositivo/red en un mismo día (frena a quien quiera llenar la agenda)
export const MAX_PER_IP_PER_DAY = 4;

// Lo que el navegador necesita para dibujar la reserva. El alias/CBU NO se publica acá: se entrega recién al reservar.
export const publicConfig = (cfg, mp) => ({
  salon: cfg.salon,
  waNumber: cfg.waNumber,
  daysAhead: cfg.daysAhead,
  closedDays: cfg.closedDays,
  hoursWeek: cfg.hoursWeek,
  hoursSat: cfg.hoursSat,
  services: cfg.services,
  deposit: {
    enabled: cfg.deposit.enabled,
    percent: cfg.deposit.percent,
    method: cfg.deposit.method === "mercadopago" && mp?.configured ? "mercadopago" : "transferencia",
    holdMinutes: cfg.deposit.holdMinutes,
  },
});

// Datos para señar por transferencia (solo si ese es el método de cobro)
export const depositInfo = (cfg, rec) =>
  rec.deposit?.required && rec.deposit.method !== "mercadopago"
    ? { amount: rec.deposit.amount, alias: cfg.deposit.alias, cbu: cfg.deposit.cbu, holder: cfg.deposit.holder, note: cfg.deposit.note }
    : null;

export function createHandler(stores, { mp = null, siteUrl = "" } = {}) {
  const { turnos, limites } = stores;

  return async (req, context = {}) => {
    const url = new URL(req.url);

    if (req.method === "GET") {
      const cfg = await loadConfig(stores);
      if (url.searchParams.has("config")) return json(publicConfig(cfg, mp));

      await releaseExpired(stores); // libera los horarios cuyo pago no llegó

      // Estado de una reserva con pago (pantalla a la que vuelve la clienta desde Mercado Pago)
      if (url.searchParams.has("ref")) {
        const ref = parseRef(url.searchParams.get("ref"));
        if (!ref) return json({ estado: "desconocido" }, 404);
        const paymentId = url.searchParams.get("payment_id") || url.searchParams.get("collection_id");
        if (paymentId && /^\d{3,20}$/.test(paymentId) && mp?.configured) {
          try {
            // Se verifica el pago contra Mercado Pago; nada de lo que venga en la URL se toma como cierto
            const pay = await mp.getPayment(paymentId);
            if (pay && pay.external_reference === url.searchParams.get("ref")) await applyPayment(stores, pay);
          } catch { /* si Mercado Pago no responde, se muestra el estado guardado */ }
        }
        return json(await reservationState(stores, ref));
      }

      // Público: SOLO los ids de horarios ocupados (sin nombres ni teléfonos)
      const dias = new Set(bookableDays(cfg));
      const { blobs } = await turnos.list();
      return json({ taken: blobs.map((b) => b.key).filter((k) => dias.has(k.slice(0, 10))) });
    }

    if (req.method === "POST") {
      const { body, error: bad } = await readJson(req, 2000);
      if (bad) return bad;
      const cfg = await loadConfig(stores);
      const { error, value } = validateBooking(body, cfg);
      if (error) return json({ error }, 400);

      // Tope diario por dispositivo/red (no se guarda la IP, solo un hash)
      let limKey = null;
      let usados = 0;
      if (context.ip) {
        limKey = "reserva_" + todayAR() + "_" + createHash("sha256").update(String(context.ip)).digest("hex").slice(0, 32);
        usados = Number(await limites.get(limKey, { type: "json" })) || 0;
        if (usados >= MAX_PER_IP_PER_DAY) {
          return json({ error: "Ya sacaste varios turnos hoy desde este dispositivo. Escribinos por WhatsApp." }, 429);
        }
      }

      await releaseExpired(stores);
      const id = slotId(value.date, value.time);
      const rec = newRecord(value, cfg, "web");
      const withMp = rec.deposit.required && rec.deposit.method === "mercadopago" && !!mp?.configured;
      if (rec.deposit.method === "mercadopago" && !withMp) rec.deposit.method = "manual"; // Mercado Pago sin conectar: la manicura cobra a mano
      if (withMp) rec.deposit.holdUntil = Date.now() + cfg.deposit.holdMinutes * 60000;

      // onlyIfNew: escritura atómica; si dos personas reservan a la vez, solo una gana.
      const res = await turnos.setJSON(id, rec, { onlyIfNew: true });
      if (!res.modified) return json({ error: "Ese horario ya fue reservado, elegí otro." }, 409);

      let pay = null;
      if (withMp) {
        const ref = makeRef(id, rec.created);
        try {
          const origin = siteUrl || url.origin;
          const pref = await mp.createPreference(buildPreference({ cfg, rec, ref, origin }));
          rec.deposit.prefId = pref.id;
          rec.deposit.payUrl = pref.url;
          await turnos.setJSON(id, rec);
          await addHold(stores, id, rec.created, rec.deposit.holdUntil);
          pay = { url: pref.url, ref, amount: rec.deposit.amount, minutes: cfg.deposit.holdMinutes };
        } catch {
          await turnos.delete(id); // si no se pudo armar el cobro, el horario se libera enseguida
          return json({ error: "No pudimos iniciar el pago. Probá de nuevo en un momento o escribinos por WhatsApp." }, 502);
        }
      }
      if (limKey) await limites.setJSON(limKey, usados + 1);
      return json({ ok: true, id, deposit: depositInfo(cfg, rec), pay }, 201);
    }

    return json({ error: "Método no permitido." }, 405);
  };
}
