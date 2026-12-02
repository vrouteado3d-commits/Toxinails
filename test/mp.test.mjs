import { test } from "node:test";
import assert from "node:assert/strict";
import { createHandler } from "../netlify/lib/handler.mjs";
import { createWebhookHandler } from "../netlify/lib/mp-webhook.mjs";
import { createAdminHandler } from "../netlify/lib/admin-handler.mjs";
import { applyPayment, buildPreference, makeMp, makeRef, parseRef, releaseExpired } from "../netlify/lib/mp.mjs";
import { DEFAULT_CONFIG, bookableDays } from "../public/shared/rules.mjs";
import { fakeStores } from "./helpers.mjs";

const PASS = "clave-super-larga-1234";
const DAY = bookableDays().at(-1);
const DAY2 = bookableDays().at(-2);
const ORIGIN = "https://toxi.example";

// Mercado Pago simulado: guarda los pagos "que existen" y las preferencias que se le piden
function fakeMp({ payments = {}, failPreference = false, down = false } = {}) {
  const mp = {
    configured: true, preferences: [], payments,
    async createPreference(p) {
      if (failPreference) throw new Error("mp_preference_500");
      mp.preferences.push(p);
      return { id: "pref-" + mp.preferences.length, url: "https://www.mercadopago.com.ar/checkout/v1/redirect?pref_id=pref-" + mp.preferences.length };
    },
    async getPayment(id) {
      if (down) throw new Error("mp_payment_503");
      return mp.payments[id] ?? null;
    },
  };
  return mp;
}

async function setup(mpOpts, deposit = {}) {
  const stores = fakeStores();
  await stores.config.setJSON("settings", {
    ...DEFAULT_CONFIG,
    services: [{ n: "Kapping", min: 90, price: 20000 }],
    deposit: { enabled: true, method: "mercadopago", percent: 30, holdMinutes: 30, ...deposit },
  });
  const mp = fakeMp(mpOpts);
  const pub = createHandler(stores, { mp, siteUrl: ORIGIN });
  const hook = createWebhookHandler(stores, { mp });
  const admin = createAdminHandler(stores, { adminToken: PASS, mp, siteUrl: ORIGIN });
  const book = async (date = DAY, time = "09:00", ip = Math.random() + "") => {
    const r = await pub(new Request(ORIGIN + "/api/turnos", { method: "POST", body: JSON.stringify({ service: "Kapping", name: "Ana Pérez", phone: "2944123456", date, time }) }), { ip });
    return { status: r.status, body: await r.json() };
  };
  const notify = async (id, extra = {}) => {
    const r = await hook(new Request(ORIGIN + "/api/mp/webhook", { method: "POST", body: JSON.stringify({ type: "payment", data: { id: String(id) }, ...extra }) }));
    return { status: r.status, body: await r.json() };
  };
  const state = async (qs) => (await pub(new Request(ORIGIN + "/api/turnos?" + qs))).json();
  const cookieOf = async () => (await admin(new Request(ORIGIN + "/api/admin/login", { method: "POST", headers: { "x-requested-with": "toxi" }, body: JSON.stringify({ password: PASS }) }), { ip: "1.1.1.1" })).headers.get("set-cookie").split(";")[0];
  const adm = async (method, route, body) => {
    const r = await admin(new Request(ORIGIN + "/api/admin/" + route, { method, body: body ? JSON.stringify(body) : undefined, headers: { cookie: await cookieOf(), "x-requested-with": "toxi" } }), { ip: "1.1.1.1" });
    return { status: r.status, body: await r.json() };
  };
  const pay = (ref, extra = {}) => ({ id: 5550001, status: "approved", transaction_amount: 6000, currency_id: "ARS", external_reference: ref, ...extra });
  return { stores, mp, pub, hook, book, notify, state, adm, pay };
}

// ---------- Crear el cobro ----------
test("al reservar se crea el cobro por el monto de la seña y se guarda el horario mientras se paga", async () => {
  const { book, mp, stores } = await setup();
  const { status, body } = await book();
  assert.equal(status, 201);
  assert.match(body.pay.url, /^https:\/\/www\.mercadopago\.com\.ar\//);
  assert.equal(body.pay.amount, 6000);
  assert.equal(body.pay.minutes, 30);
  assert.equal(body.deposit, null); // no se muestran datos de transferencia

  const pref = mp.preferences[0];
  assert.equal(pref.items[0].unit_price, 6000);
  assert.equal(pref.items[0].currency_id, "ARS");
  assert.equal(pref.external_reference, body.pay.ref);
  assert.ok(parseRef(pref.external_reference));
  assert.equal(pref.notification_url, ORIGIN + "/api/mp/webhook");
  assert.match(pref.back_urls.success, /^https:\/\/toxi\.example\/\?pago=ok&ref=/);
  assert.equal(pref.auto_return, "approved");
  assert.match(pref.expiration_date_to, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}-03:00$/);
  assert.deepEqual(pref.payment_methods.excluded_payment_types.map((t) => t.id).sort(), ["atm", "ticket"]);

  const rec = await stores.turnos.get(body.id, { type: "json" });
  assert.equal(rec.status, "pendiente");
  assert.equal(rec.deposit.method, "mercadopago");
  assert.equal(rec.deposit.paid, false);
  assert.ok(rec.deposit.holdUntil > Date.now());
  assert.equal(rec.deposit.payUrl, body.pay.url);
  assert.equal((await stores.limites.list({ prefix: "hold_" })).blobs.length, 1);
});

test("si no se puede armar el cobro, el horario se libera y se avisa", async () => {
  const { book, stores } = await setup({ failPreference: true });
  const r = await book();
  assert.equal(r.status, 502);
  assert.equal(await stores.turnos.get(`${DAY}_0900`, { type: "json" }), null);
  const again = await setup(); // y se puede volver a reservar ese horario
  assert.equal((await again.book()).status, 201);
});

test("con Mercado Pago sin conectar la reserva sigue andando y la seña queda a mano", async () => {
  const stores = fakeStores();
  await stores.config.setJSON("settings", { ...DEFAULT_CONFIG, services: [{ n: "Kapping", min: 90, price: 20000 }], deposit: { enabled: true, method: "mercadopago", percent: 30, holdMinutes: 30 } });
  const h = createHandler(stores, { mp: { configured: false } });
  const r = await h(new Request(ORIGIN + "/api/turnos", { method: "POST", body: JSON.stringify({ service: "Kapping", name: "Ana", phone: "2944123456", date: DAY, time: "09:00" }) }), { ip: "9.9.9.9" });
  const j = await r.json();
  assert.equal(r.status, 201);
  assert.equal(j.pay, null);
  assert.equal((await stores.turnos.get(`${DAY}_0900`, { type: "json" })).deposit.method, "manual");
  const cfg = await (await h(new Request(ORIGIN + "/api/turnos?config"))).json();
  assert.equal(cfg.deposit.method, "transferencia"); // la página no promete un pago que no existe
});

test("sin precio no hay seña ni cobro", async () => {
  const { stores, pub, mp } = await setup();
  await stores.config.setJSON("settings", { ...DEFAULT_CONFIG, services: [{ n: "Kapping", min: 90, price: 0 }], deposit: { enabled: true, method: "mercadopago", percent: 30, holdMinutes: 30 } });
  const r = await pub(new Request(ORIGIN + "/api/turnos", { method: "POST", body: JSON.stringify({ service: "Kapping", name: "Ana", phone: "2944123456", date: DAY, time: "09:00" }) }), { ip: "5.5.5.5" });
  assert.equal(r.status, 201);
  assert.equal((await r.json()).pay, null);
  assert.equal(mp.preferences.length, 0);
});

// ---------- Confirmar con el pago ----------
test("pago aprobado por el monto correcto: el turno se confirma solo", async () => {
  const { book, notify, mp, stores, pay } = await setup();
  const { body } = await book();
  mp.payments["5550001"] = pay(body.pay.ref);
  const r = await notify(5550001);
  assert.deepEqual(r, { status: 200, body: { ok: true, outcome: "confirmed" } });
  const rec = await stores.turnos.get(body.id, { type: "json" });
  assert.equal(rec.status, "confirmado");
  assert.equal(rec.deposit.paid, true);
  assert.equal(rec.deposit.paymentId, "5550001");
  assert.equal(rec.deposit.method, "mercadopago");
  assert.equal((await stores.limites.list({ prefix: "hold_" })).blobs.length, 0); // ya no hay nada que liberar
});

test("el mismo aviso repetido no duplica nada", async () => {
  const { book, notify, mp, pay } = await setup();
  const { body } = await book();
  mp.payments["5550001"] = pay(body.pay.ref);
  await notify(5550001);
  assert.equal((await notify(5550001)).body.outcome, "already");
});

test("monto distinto o moneda distinta: NO se confirma, queda para revisar", async () => {
  for (const extra of [{ transaction_amount: 3000 }, { transaction_amount: 9000 }, { currency_id: "USD" }]) {
    const { book, notify, mp, stores, pay } = await setup();
    const { body } = await book();
    mp.payments["5550001"] = pay(body.pay.ref, extra);
    assert.equal((await notify(5550001)).body.outcome, "review", JSON.stringify(extra));
    const rec = await stores.turnos.get(body.id, { type: "json" });
    assert.equal(rec.deposit.paid, false);
    assert.equal(rec.status, "pendiente");
    assert.equal(rec.deposit.review.reason, "monto");
  }
});

test("pagos pendientes o rechazados no confirman", async () => {
  for (const status of ["pending", "in_process", "rejected", "cancelled"]) {
    const { book, notify, mp, stores, pay } = await setup();
    const { body } = await book();
    mp.payments["5550001"] = pay(body.pay.ref, { status });
    const r = await notify(5550001);
    assert.ok(["pending", "failed"].includes(r.body.outcome), status);
    assert.equal((await stores.turnos.get(body.id, { type: "json" })).deposit.paid, false);
  }
});

test("la devolución de un pago confirmado marca el turno para revisar", async () => {
  const { book, notify, mp, stores, pay } = await setup();
  const { body } = await book();
  mp.payments["5550001"] = pay(body.pay.ref);
  await notify(5550001);
  mp.payments["5550001"] = pay(body.pay.ref, { status: "refunded" });
  assert.equal((await notify(5550001)).body.outcome, "refunded");
  const rec = await stores.turnos.get(body.id, { type: "json" });
  assert.equal(rec.deposit.paid, false);
  assert.equal(rec.deposit.review.reason, "devuelto");
});

// ---------- Seguridad del aviso ----------
test("avisos falsos o raros no confirman nada", async () => {
  const { book, notify, hook, mp, stores, pay } = await setup();
  const { body } = await book();
  // un aviso para un pago que no existe en Mercado Pago
  assert.equal((await notify(999999)).body.ignored, true);
  // un pago real pero de OTRA referencia
  mp.payments["777"] = pay("2030-01-01_0900.1700000000000", { id: 777 });
  assert.equal((await notify(777)).body.outcome, "orphan"); // no encaja con ningún turno: queda registrado, no confirma nada
  assert.equal((await stores.turnos.get(body.id, { type: "json" })).deposit.paid, false);
  // un pago real con referencia mal formada
  mp.payments["778"] = pay("cualquier-cosa", { id: 778 });
  assert.equal((await notify(778)).body.outcome, "ignored");
  // el cuerpo dice "approved" pero lo que vale es lo que responde Mercado Pago
  const r = await hook(new Request(ORIGIN + "/api/mp/webhook", { method: "POST", body: JSON.stringify({ type: "payment", status: "approved", data: { id: "424242", status: "approved", transaction_amount: 6000, external_reference: body.pay.ref } }) }));
  assert.equal((await r.json()).ignored, true);
  assert.equal((await stores.turnos.get(body.id, { type: "json" })).deposit.paid, false);
});

test("tópicos ajenos, ids raros y métodos no válidos se ignoran", async () => {
  const { hook, notify } = await setup();
  const post = (body, qs = "") => hook(new Request(ORIGIN + "/api/mp/webhook" + qs, { method: "POST", body: JSON.stringify(body) }));
  assert.equal((await (await post({ type: "merchant_order", data: { id: "123456" } })).json()).ignored, true);
  assert.equal((await (await post({ type: "payment", data: { id: "../../x" } })).json()).ignored, true);
  assert.equal((await (await post({})).json()).ignored, true);
  assert.equal((await hook(new Request(ORIGIN + "/api/mp/webhook"))).status, 405);
  assert.equal((await hook(new Request(ORIGIN + "/api/mp/webhook", { method: "POST", body: "x".repeat(6000) }))).status, 413);
  // formato antiguo (IPN): topic e id por la URL
  assert.equal((await (await post({}, "?topic=payment&id=424242")).json()).ignored, true); // llega hasta consultar y no existe
  assert.equal((await notify(1)).status, 200); // id demasiado corto: se ignora
});

test("si Mercado Pago no responde, el aviso falla para que se reintente", async () => {
  const { book, notify, mp, pay } = await setup({ down: true });
  const { body } = await book();
  mp.payments["5550001"] = pay(body.pay.ref);
  assert.equal((await notify(5550001)).status, 500);
});

// ---------- Liberar turnos sin pagar ----------
const vencer = async (stores, id, minutosAtras = 60) => {
  const rec = await stores.turnos.get(id, { type: "json" });
  rec.deposit.holdUntil = Date.now() - minutosAtras * 60000;
  await stores.turnos.setJSON(id, rec);
  const [key] = (await stores.limites.list({ prefix: "hold_" })).blobs.map((b) => b.key);
  await stores.limites.setJSON(key, { id, created: rec.created, until: rec.deposit.holdUntil });
};

test("el turno sin pagar se libera pasado el tiempo y queda en el historial", async () => {
  const { book, stores, state } = await setup();
  const { body } = await book();
  assert.equal(await releaseExpired(stores), 0); // todavía no venció
  await vencer(stores, body.id);
  assert.equal(await releaseExpired(stores), 1);
  assert.equal(await stores.turnos.get(body.id, { type: "json" }), null);
  const arch = [...stores.archivo.m.values()][0];
  assert.equal(arch.status, "cancelado");
  assert.equal(arch.cancelReason, "sin_pago");
  assert.equal((await state("ref=" + encodeURIComponent(body.pay.ref))).estado, "vencido");
  assert.equal((await book()).status, 201); // otra clienta puede tomar el horario
});

test("mirar los horarios libera los vencidos (sin tareas programadas)", async () => {
  const { book, stores, pub } = await setup();
  const { body } = await book();
  await vencer(stores, body.id);
  const j = await (await pub(new Request(ORIGIN + "/api/turnos"))).json();
  assert.ok(!j.taken.includes(body.id));
});

test("un turno pagado o con pago en revisión nunca se libera", async () => {
  const a = await setup();
  const r1 = await a.book();
  a.mp.payments["5550001"] = a.pay(r1.body.pay.ref);
  await a.notify(5550001);
  const pagado = await a.stores.turnos.get(r1.body.id, { type: "json" });
  pagado.deposit.holdUntil = Date.now() - 3600 * 1000; // aunque su plazo ya haya pasado
  await a.stores.turnos.setJSON(r1.body.id, pagado);
  assert.equal(await releaseExpired(a.stores), 0);
  assert.ok(await a.stores.turnos.get(r1.body.id, { type: "json" }));

  const b = await setup();
  const r2 = await b.book();
  b.mp.payments["5550001"] = b.pay(r2.body.pay.ref, { transaction_amount: 100 });
  await b.notify(5550001);
  await vencer(b.stores, r2.body.id);
  assert.equal(await releaseExpired(b.stores), 0);
  assert.ok(await b.stores.turnos.get(r2.body.id, { type: "json" }));
});

test("pago tardío: si el horario sigue libre el turno vuelve confirmado", async () => {
  const { book, stores, notify, mp, pay } = await setup();
  const { body } = await book();
  await vencer(stores, body.id);
  await releaseExpired(stores);
  mp.payments["5550001"] = pay(body.pay.ref);
  assert.equal((await notify(5550001)).body.outcome, "revived");
  const rec = await stores.turnos.get(body.id, { type: "json" });
  assert.equal(rec.status, "confirmado");
  assert.equal(rec.deposit.paid, true);
  assert.equal(stores.archivo.m.size, 0);
  assert.equal(rec.cancelReason, undefined);
});

test("pago tardío con el horario ya ocupado: queda aparte para devolverlo y se ve en el panel", async () => {
  const { book, stores, notify, mp, pay, adm } = await setup();
  const first = await book();
  await vencer(stores, first.body.id);
  await releaseExpired(stores);
  await new Promise((ok) => setTimeout(ok, 5)); // la referencia lleva la hora de creación en ms
  await book(); // otra clienta toma el horario
  mp.payments["5550001"] = pay(first.body.pay.ref);
  assert.equal((await notify(5550001)).body.outcome, "orphan");
  const { body } = await adm("GET", "resumen");
  assert.equal(body.pagosSinTurno.length, 1);
  assert.equal(body.pagosSinTurno[0].amount, 6000);
  assert.equal(body.pagosSinTurno[0].reason, "horario_ocupado");
  assert.equal((await adm("POST", "pago-huerfano", { paymentId: "5550001" })).status, 200);
  assert.equal((await adm("GET", "resumen")).body.pagosSinTurno.length, 0);
});

// ---------- Pantalla de retorno de la clienta ----------
test("al volver de Mercado Pago el pago se verifica contra la API y se confirma", async () => {
  const { book, state, mp, pay, stores } = await setup();
  const { body } = await book();
  const ref = encodeURIComponent(body.pay.ref);
  const antes = await state("ref=" + ref);
  assert.equal(antes.estado, "pendiente_pago");
  assert.ok(antes.payUrl);
  mp.payments["5550001"] = pay(body.pay.ref);
  const despues = await state(`ref=${ref}&payment_id=5550001&status=approved`);
  assert.equal(despues.estado, "confirmado");
  assert.equal(despues.firstName, "Ana");
  assert.equal(JSON.stringify(despues).includes("2944"), false); // sin teléfono ni apellido
  assert.equal((await stores.turnos.get(body.id, { type: "json" })).deposit.paid, true);
});

test("la URL de retorno por sí sola no confirma nada ni sirve para otro pago", async () => {
  const { book, state, mp, pay, stores } = await setup();
  const a = await book(DAY, "09:00");
  const b = await book(DAY2, "09:00");
  // "status=approved" en la URL, pero Mercado Pago no conoce ese pago
  assert.equal((await state(`ref=${encodeURIComponent(a.body.pay.ref)}&payment_id=123456&status=approved`)).estado, "pendiente_pago");
  // pago real de la reserva B usado para intentar confirmar la A
  mp.payments["5550002"] = pay(b.body.pay.ref, { id: 5550002 });
  assert.equal((await state(`ref=${encodeURIComponent(a.body.pay.ref)}&payment_id=5550002`)).estado, "pendiente_pago");
  assert.equal((await stores.turnos.get(a.body.id, { type: "json" })).deposit.paid, false);
  assert.equal((await state("ref=basura")).estado, "desconocido");
});

// ---------- Panel ----------
test("un turno con pago en curso no se puede reprogramar; cancelarlo borra lo guardado", async () => {
  const { book, adm, stores } = await setup();
  const { body } = await book();
  const mover = await adm("POST", "turno", { id: body.id, action: "reprogramar", date: DAY2, time: "13:00" });
  assert.equal(mover.status, 400);
  assert.match(mover.body.error, /pago/);
  assert.equal((await adm("POST", "turno", { id: body.id, action: "cancelar" })).status, 200);
  assert.equal((await stores.limites.list({ prefix: "hold_" })).blobs.length, 0);
});

test("marcar la seña a mano sigue funcionando y evita que se libere el horario", async () => {
  const { book, adm, stores } = await setup();
  const { body } = await book();
  const r = await adm("POST", "turno", { id: body.id, action: "sena", paid: true });
  assert.equal(r.body.turno.status, "confirmado");
  assert.equal(r.body.turno.deposit.method, "manual");
  assert.equal((await stores.limites.list({ prefix: "hold_" })).blobs.length, 0);
});

test("ajustes: no deja activar Mercado Pago si no está conectado, y muestra cómo conectarlo", async () => {
  const { adm } = await setup();
  const cur = (await adm("GET", "config")).body;
  assert.equal(cur.mp.configured, true);
  assert.equal(cur.mp.webhookUrl, ORIGIN + "/api/mp/webhook");

  const stores = fakeStores();
  const sinMp = createAdminHandler(stores, { adminToken: PASS, mp: { configured: false }, siteUrl: ORIGIN });
  const cookie = (await sinMp(new Request(ORIGIN + "/api/admin/login", { method: "POST", headers: { "x-requested-with": "toxi" }, body: JSON.stringify({ password: PASS }) }), { ip: "2.2.2.2" })).headers.get("set-cookie").split(";")[0];
  const put = (deposit) => sinMp(new Request(ORIGIN + "/api/admin/config", { method: "PUT", headers: { cookie, "x-requested-with": "toxi" }, body: JSON.stringify({ ...DEFAULT_CONFIG, deposit }) }), { ip: "2.2.2.2" });
  const malo = await put({ enabled: true, method: "mercadopago", percent: 30, holdMinutes: 30 });
  assert.equal(malo.status, 400);
  assert.match((await malo.json()).error, /conectá tu cuenta/);
  assert.equal((await put({ enabled: true, method: "transferencia", percent: 30, alias: "toxi.nails.ok" })).status, 200);
});

test("ajustes: minutos de espera y método se validan", async () => {
  const { adm } = await setup();
  const cur = (await adm("GET", "config")).body.config;
  const r = await adm("PUT", "config", { ...cur, deposit: { ...cur.deposit, holdMinutes: 5000, method: "cripto", alias: "toxi.nails.ok" } });
  assert.equal(r.status, 200);
  assert.equal(r.body.config.deposit.holdMinutes, 30); // fuera de rango: vuelve al valor por defecto
  assert.equal(r.body.config.deposit.method, "transferencia"); // método desconocido: transferencia
});

// ---------- Piezas sueltas ----------
test("referencias: ida y vuelta y rechazo de formatos raros", () => {
  const ref = makeRef("2026-12-05_0900", 1764547200000);
  assert.deepEqual(parseRef(ref), { id: "2026-12-05_0900", created: 1764547200000 });
  for (const bad of ["", null, "x", "2026-12-05_0900", "2026-12-05_0900.abc", "../2026-12-05_0900.1764547200000"]) assert.equal(parseRef(bad), null, String(bad));
});

test("makeMp: autentica, interpreta respuestas y distingue 'no existe' de 'no responde'", async () => {
  const seen = [];
  const mkFetch = (status, body) => async (url, opts) => { seen.push({ url, opts }); return new Response(JSON.stringify(body), { status }); };
  const TOKEN = "APP_USR-0000000000000000-aaaa";

  const ok = makeMp(TOKEN, mkFetch(201, { id: "p1", init_point: "https://mp/x" }));
  assert.deepEqual(await ok.createPreference({ a: 1 }), { id: "p1", url: "https://mp/x" });
  assert.equal(seen[0].url, "https://api.mercadopago.com/checkout/preferences");
  assert.equal(seen[0].opts.headers.authorization, "Bearer " + TOKEN);

  await assert.rejects(makeMp(TOKEN, mkFetch(201, { id: "p1" })).createPreference({}), /mp_preference/); // sin link de pago
  await assert.rejects(makeMp(TOKEN, mkFetch(401, {})).createPreference({}), /mp_preference_401/);

  assert.equal(await makeMp(TOKEN, mkFetch(404, {})).getPayment("1"), null);
  assert.deepEqual(await makeMp(TOKEN, mkFetch(200, { id: 1, status: "approved" })).getPayment("1"), { id: 1, status: "approved" });
  await assert.rejects(makeMp(TOKEN, mkFetch(503, {})).getPayment("1"), /mp_payment_503/);
  assert.equal(seen.at(-1).url.includes("/v1/payments/"), true);

  assert.equal(makeMp("", mkFetch(200, {})).configured, false);
  assert.equal(makeMp("corto", mkFetch(200, {})).configured, false);
});

test("applyPayment ignora pagos sin referencia nuestra", async () => {
  const { stores } = await setup();
  assert.equal((await applyPayment(stores, { id: 1, status: "approved", external_reference: null })).outcome, "ignored");
});

test("buildPreference: la expiración respeta los minutos configurados", () => {
  const now = Date.parse("2026-12-01T12:00:00Z");
  const p = buildPreference({ cfg: { deposit: { holdMinutes: 45 } }, rec: { service: "Kapping", deposit: { amount: 6000 } }, ref: "2026-12-05_0900.1764547200000", origin: ORIGIN, now });
  assert.equal(p.expiration_date_from, "2026-12-01T09:00:00.000-03:00");
  assert.equal(p.expiration_date_to, "2026-12-01T09:45:00.000-03:00");
});
