// API del panel: /api/admin/*  (solo con sesión iniciada, salvo login).
import {
  addDays, bookableDays, isSlotOpen, normalizeConfig, slotId, slotMs, todayAR, validateBooking,
} from "../../public/shared/rules.mjs";
import { json, readJson } from "./http.mjs";
import {
  checkPassword, clearCookie, clearFails, hasSession, lockState, makeCookie, MAX_FAILS, panelEnabled, registerFail,
} from "./auth.mjs";
import {
  buildClients, hydrate, loadConfig, newRecord, readRange, saveClientNote, saveConfig, CLIENT_WINDOW_DAYS,
} from "./data.mjs";
import { computeMetrics, pendingDeposits } from "./metrics.mjs";
import { dismissOrphan, listOrphans, releaseExpired, removeHold } from "./mp.mjs";
import { CALLBACK_PATH, deleteConnection, startConnect } from "./mp-oauth.mjs";
import { MAIL_ERRORS } from "./mail.mjs";
import { buildReminderEmail, confirmadosDe } from "./reminders.mjs";

const ID_RE = /^\d{4}-\d{2}-\d{2}_\d{4}$/;
const ESTADOS = ["pendiente", "confirmado", "asistio", "no_vino"];

export function createAdminHandler(stores, { adminToken = "", sessionSecret = "", mp = null, oauth = null, mailer = null, siteUrl = "" } = {}) {
  const { turnos, archivo, limites } = stores;

  return async (req, context = {}) => {
    const route = new URL(req.url).pathname.replace(/^\/api\/admin\/?/, "").replace(/\/$/, "");
    const m = req.method;
    const now = new Date();

    // ---------- Login (único endpoint sin sesión) ----------
    if (route === "login" && m === "POST") {
      if (req.headers.get("x-requested-with") !== "toxi") return json({ error: "Pedido no permitido." }, 403);
      const lock = await lockState(limites, context.ip);
      if (lock.locked) {
        return json({ error: "Demasiados intentos. Probá de nuevo más tarde.", retryAfter: lock.retryAfter }, 429, {
          "retry-after": String(lock.retryAfter),
        });
      }
      const { body, error: bad } = await readJson(req, 500);
      if (bad) return bad;
      if (!checkPassword(adminToken, typeof body?.password === "string" ? body.password : "")) {
        const { fails } = await registerFail(limites, context.ip);
        const left = MAX_FAILS - (fails % MAX_FAILS);
        return json({ error: "Clave incorrecta.", ...(left <= 2 ? { warn: `Te quedan ${left} intentos antes de un bloqueo temporal.` } : {}) }, 401);
      }
      await clearFails(limites, context.ip);
      return json({ ok: true }, 200, { "set-cookie": makeCookie(adminToken, sessionSecret) });
    }

    if (route === "logout" && m === "POST") return json({ ok: true }, 200, { "set-cookie": clearCookie() });

    // ---------- Todo lo demás exige sesión ----------
    if (!panelEnabled(adminToken) || !hasSession(req, adminToken, sessionSecret)) return json({ error: "No autorizado." }, 401);
    // Los cambios exigen un encabezado propio: bloquea pedidos armados desde otros sitios (CSRF)
    if (m !== "GET" && req.headers.get("x-requested-with") !== "toxi") return json({ error: "Pedido no permitido." }, 403);

    const cfg = await loadConfig(stores);
    const hoy = todayAR(now);

    if (route === "me" && m === "GET") return json({ ok: true, salon: cfg.salon });

    // ---------- Resumen de inicio ----------
    if (route === "resumen" && m === "GET") {
      await releaseExpired(stores);
      const records = await readRange(stores, cfg, addDays(hoy, -CLIENT_WINDOW_DAYS));
      const futuros = records.filter((r) => !r.archived && r.date >= hoy && r.status !== "bloqueado");
      const clientas = await buildClients(stores, cfg, now);
      return json({
        hoy,
        salon: cfg.salon,
        turnosHoy: records.filter((r) => !r.archived && r.date === hoy),
        proximos7: futuros.filter((r) => r.date <= addDays(hoy, 7)).length,
        porConfirmar: futuros.filter((r) => r.status === "pendiente").length,
        sena: cfg.deposit.enabled ? pendingDeposits(records, now) : null,
        metricas: computeMetrics(records, cfg, 30, now),
        recontactar: clientas.filter((c) => c.recontact).slice(0, 6),
        pagosSinTurno: await listOrphans(stores), // pagos de seña que no encajan con ningún turno
        manana: { date: addDays(hoy, 1), turnos: confirmadosDe(records, addDays(hoy, 1)) }, // para mandar los recordatorios
      });
    }

    // ---------- Agenda ----------
    if (route === "agenda" && m === "GET") {
      await releaseExpired(stores);
      const hasta = addDays(hoy, cfg.daysAhead);
      const rows = (await readRange(stores, cfg, hoy, hasta)).filter((r) => !r.archived);
      return json({ hoy, hasta, config: cfg, turnos: rows });
    }

    // ---------- Acciones sobre un turno ----------
    if (route === "turno" && m === "POST") {
      const { body, error: bad } = await readJson(req, 1000);
      if (bad) return bad;
      const id = String(body?.id || "");
      if (!ID_RE.test(id)) return json({ error: "Id inválido." }, 400);
      const cur = await turnos.get(id, { type: "json" });
      if (!cur) return json({ error: "Ese turno ya no existe." }, 404);
      const rec = hydrate(id, cur, cfg);
      delete rec.id;

      switch (body.action) {
        case "estado": {
          if (rec.status === "bloqueado") return json({ error: "Un horario bloqueado no tiene estado." }, 400);
          if (!ESTADOS.includes(body.estado)) return json({ error: "Estado inválido." }, 400);
          if ((body.estado === "asistio" || body.estado === "no_vino") && slotMs(rec.date, rec.time) > now.getTime()) {
            return json({ error: "Todavía no llegó la hora de este turno." }, 400);
          }
          rec.status = body.estado;
          await turnos.setJSON(id, rec);
          return json({ ok: true, turno: { id, ...rec } });
        }
        case "sena": {
          if (!rec.deposit?.required) return json({ error: "Este turno no tiene seña." }, 400);
          rec.deposit = { ...rec.deposit, paid: body.paid === true, paidAt: body.paid === true ? Date.now() : null, review: null };
          if (body.paid === true) {
            rec.deposit.method = rec.deposit.paymentId ? rec.deposit.method : "manual"; // la dueña la dio por recibida
            await removeHold(stores, id, rec.created); // ya no hay que liberar este horario
          }
          if (rec.deposit.paid && rec.status === "pendiente") rec.status = "confirmado"; // seña recibida = turno confirmado
          await turnos.setJSON(id, rec);
          return json({ ok: true, turno: { id, ...rec } });
        }
        case "recordado": {
          // La dueña mandó (o desmarca) el recordatorio por WhatsApp: se guarda para no repetirlo
          if (rec.status === "bloqueado") return json({ error: "Un horario bloqueado no tiene recordatorio." }, 400);
          rec.reminderAt = body.done === false ? null : Date.now();
          await turnos.setJSON(id, rec);
          return json({ ok: true, turno: { id, ...rec } });
        }
        case "cancelar": {
          if (rec.status === "bloqueado") {
            await turnos.delete(id); // un bloqueo no se archiva, solo se libera
            return json({ ok: true });
          }
          // Se archiva (para no perder el historial y las métricas) y se libera el horario
          await removeHold(stores, id, rec.created);
          await archivo.setJSON(`${id}_${rec.created || Date.now()}`, { ...rec, status: "cancelado", canceledAt: Date.now() });
          await turnos.delete(id);
          return json({ ok: true });
        }
        case "reprogramar": {
          if (rec.deposit?.method === "mercadopago" && rec.deposit.required && !rec.deposit.paid) {
            return json({ error: "Este turno está esperando el pago de la seña. Esperá el pago o cancelalo." }, 400);
          }
          const date = String(body.date || ""), time = String(body.time || "");
          if (!isSlotOpen(cfg, date, time, now)) return json({ error: "Ese horario no está disponible." }, 400);
          const newId = slotId(date, time);
          if (newId === id) return json({ error: "Elegí un horario distinto al actual." }, 400);
          const moved = {
            ...rec, date, time, movedFrom: id, moves: (rec.moves || 0) + 1, reminderAt: null,
            status: rec.status === "confirmado" ? "confirmado" : "pendiente",
          };
          const res = await turnos.setJSON(newId, moved, { onlyIfNew: true }); // atómico: no pisa otro turno
          if (!res.modified) return json({ error: "Ese horario ya está ocupado." }, 409);
          await turnos.delete(id);
          return json({ ok: true, turno: { id: newId, ...moved } });
        }
        default:
          return json({ error: "Acción inválida." }, 400);
      }
    }

    // ---------- Turno cargado a mano / horario bloqueado ----------
    if (route === "turno-nuevo" && m === "POST") {
      const { body, error: bad } = await readJson(req, 1000);
      if (bad) return bad;
      const id = slotId(String(body?.date || ""), String(body?.time || ""));
      if (body?.bloquear === true) {
        if (!isSlotOpen(cfg, body.date, body.time, now)) return json({ error: "Ese horario no está disponible." }, 400);
        const rec = { name: "Horario bloqueado", phone: "", service: "—", price: 0, date: body.date, time: body.time, created: Date.now(), status: "bloqueado", source: "manual" };
        const res = await turnos.setJSON(id, rec, { onlyIfNew: true });
        if (!res.modified) return json({ error: "Ese horario ya está ocupado." }, 409);
        return json({ ok: true, id }, 201);
      }
      const { error, value } = validateBooking({ ...body, website: "" }, cfg, now);
      if (error) return json({ error }, 400);
      const rec = newRecord(value, cfg, "manual");
      const res = await turnos.setJSON(slotId(value.date, value.time), rec, { onlyIfNew: true });
      if (!res.modified) return json({ error: "Ese horario ya está ocupado." }, 409);
      return json({ ok: true, id: slotId(value.date, value.time) }, 201);
    }

    // ---------- Clientas ----------
    if (route === "clientas" && m === "GET") return json({ clientas: await buildClients(stores, cfg, now) });
    if (route === "clienta-nota" && m === "POST") {
      const { body, error: bad } = await readJson(req, 1000);
      if (bad) return bad;
      const key = String(body?.key || "");
      if (!/^\+?\d{6,20}$/.test(key)) return json({ error: "Clienta inválida." }, 400);
      const note = String(body?.notes ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 500);
      await saveClientNote(stores, key, note);
      return json({ ok: true });
    }

    // ---------- Métricas ----------
    if (route === "metricas" && m === "GET") {
      const days = new URL(req.url).searchParams.get("dias") === "90" ? 90 : 30;
      const records = await readRange(stores, cfg, addDays(hoy, -CLIENT_WINDOW_DAYS));
      return json({ metricas: computeMetrics(records, cfg, days, now) });
    }

    // ---------- Ajustes ----------
    const origin = (siteUrl || new URL(req.url).origin).replace(/\/$/, "");
    const mpInfo = {
      configured: !!mp?.configured,
      source: mp?.source ?? (mp?.configured ? "token" : null), // "oauth" = cuenta conectada · "token" = clave cargada en Netlify
      userId: mp?.userId || "",
      needsReconnect: !!mp?.needsReconnect,
      webhookUrl: origin + "/api/mp/webhook",
      oauth: { available: !!oauth?.configured, redirectUri: origin + CALLBACK_PATH },
    };
    if (route === "mp-conectar" && m === "POST") {
      if (!oauth?.configured) return json({ error: "Falta cargar MP_CLIENT_ID y MP_CLIENT_SECRET en Netlify." }, 400);
      return json({ url: await startConnect(stores, oauth, origin + CALLBACK_PATH) });
    }
    if (route === "mp-desconectar" && m === "POST") {
      await deleteConnection(stores);
      return json({ ok: true });
    }
    const mailInfo = { configured: !!mailer?.configured };
    if (route === "config" && m === "GET") return json({ config: cfg, mp: mpInfo, mail: mailInfo });
    if (route === "recordatorio-prueba" && m === "POST") {
      if (!mailer?.configured) return json({ error: MAIL_ERRORS.sin_clave }, 400);
      if (!cfg.reminders.email) return json({ error: "Guardá primero el correo del aviso diario." }, 400);
      const date = addDays(hoy, 1);
      const turnos = confirmadosDe(await readRange(stores, cfg, date, date), date);
      try {
        await mailer.send({ to: cfg.reminders.email, ...buildReminderEmail({ cfg, date, turnos, panelUrl: origin + "/admin/#/inicio", prueba: true }) });
      } catch (e) {
        return json({ error: MAIL_ERRORS[e.code] || MAIL_ERRORS.envio }, 502);
      }
      return json({ ok: true, to: cfg.reminders.email });
    }
    if (route === "pago-huerfano" && m === "POST") {
      const { body, error: bad } = await readJson(req, 300);
      if (bad) return bad;
      if (!/^\d{3,20}$/.test(String(body?.paymentId ?? ""))) return json({ error: "Pago inválido." }, 400);
      await dismissOrphan(stores, String(body.paymentId));
      return json({ ok: true });
    }
    if (route === "config" && m === "PUT") {
      const { body, error: bad } = await readJson(req, 12000);
      if (bad) return bad;
      const { config, errors } = normalizeConfig(body, { strict: true });
      if (errors.length) return json({ error: errors[0], errors }, 400);
      if (config.deposit.enabled && config.deposit.method === "mercadopago" && !mp?.configured) {
        return json({ error: "Mercado Pago todavía no está conectado: conectá tu cuenta desde Ajustes." }, 400);
      }
      await saveConfig(stores, config);
      return json({ ok: true, config, mp: mpInfo, mail: mailInfo });
    }

    return json({ error: "No encontrado." }, 404);
  };
}
