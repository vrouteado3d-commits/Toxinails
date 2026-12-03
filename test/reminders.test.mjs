import { test } from "node:test";
import assert from "node:assert/strict";
import { createAdminHandler } from "../netlify/lib/admin-handler.mjs";
import { MAIL_ERRORS, makeMailer } from "../netlify/lib/mail.mjs";
import { arHour, buildReminderEmail, runDailyReminder } from "../netlify/lib/reminders.mjs";
import { DEFAULT_CONFIG, addDays, normalizeConfig, todayAR } from "../public/shared/rules.mjs";
import { fakeStores } from "./helpers.mjs";

// Miércoles 2/12/2026, 20:30 hora Argentina (23:30 UTC): mañana es jueves 3/12
const NOW = new Date("2026-12-02T23:30:00Z");
const MANANA = "2026-12-03";

const turno = (time, extra = {}) => ({ name: "Ana Pérez", phone: "2944123456", service: "Kapping", price: 20000, date: MANANA, time, status: "confirmado", created: 1, ...extra });
async function setup(reminders = { enabled: true, email: "duena@correo.com", hour: 20 }) {
  const stores = fakeStores();
  await stores.config.setJSON("settings", { ...DEFAULT_CONFIG, reminders });
  await stores.turnos.setJSON(`${MANANA}_1100`, turno("11:00", { name: "Bea Gómez", service: "Service" }));
  await stores.turnos.setJSON(`${MANANA}_0900`, turno("09:00"));
  await stores.turnos.setJSON(`${MANANA}_1300`, turno("13:00", { status: "pendiente", name: "Sin confirmar" }));
  await stores.turnos.setJSON(`${MANANA}_1500`, turno("15:00", { status: "bloqueado", name: "Bloqueo" }));
  await stores.turnos.setJSON(`${MANANA}_1730`, turno("17:30", { status: "no_vino", name: "Otra" }));
  await stores.turnos.setJSON("2026-12-04_0900", turno("09:00", { date: "2026-12-04", name: "Pasado mañana" }));
  const enviados = [];
  const mailer = { configured: true, async send(m) { enviados.push(m); } };
  return { stores, mailer, enviados };
}

test("config: el aviso diario necesita un correo válido y una hora razonable", () => {
  const e = (reminders) => normalizeConfig({ ...DEFAULT_CONFIG, reminders }, { strict: true });
  assert.ok(e({ enabled: true }).errors.length);
  assert.equal(e({ enabled: true }).config.reminders.enabled, false);
  assert.ok(e({ enabled: true, email: "no-es-un-correo" }).errors.length);
  assert.ok(e({ enabled: true, email: "a b@c.com" }).errors.length);
  const ok = e({ enabled: true, email: " Duena@Correo.com ", hour: 18 });
  assert.equal(ok.errors.length, 0);
  assert.deepEqual(ok.config.reminders, { enabled: true, email: "duena@correo.com", hour: 18 });
  assert.equal(e({ hour: 3 }).config.reminders.hour, 20); // fuera de rango: vuelve a la hora por defecto
  assert.equal(normalizeConfig({}).config.reminders.enabled, false); // configuraciones viejas siguen andando
});

test("hora de Argentina", () => {
  assert.equal(arHour(NOW), 20);
  assert.equal(arHour(new Date("2026-12-02T02:59:00Z")), 23);
});

test("aviso diario: manda un correo con los turnos CONFIRMADOS de mañana, por horario", async () => {
  const { stores, mailer, enviados } = await setup();
  const r = await runDailyReminder(stores, { mailer, siteUrl: "https://toxynails.netlify.app/", now: NOW });
  assert.deepEqual(r, { enviado: true, turnos: 2 });
  assert.equal(enviados.length, 1);
  const m = enviados[0];
  assert.equal(m.to, "duena@correo.com");
  assert.match(m.subject, /Mañana tenés 2 turnos/);
  assert.ok(m.text.indexOf("09:00 · Ana Pérez") < m.text.indexOf("11:00 · Bea Gómez"));
  for (const no of ["Sin confirmar", "Bloqueo", "Otra", "Pasado mañana"]) assert.ok(!m.text.includes(no), no);
  assert.match(m.text, /jueves, 3 de diciembre|jueves 3 de diciembre/);
  assert.match(m.text, /https:\/\/toxynails\.netlify\.app\/admin\/#\/inicio/);
});

test("aviso diario: una sola vez por día, aunque la tarea corra cada hora", async () => {
  const { stores, mailer, enviados } = await setup();
  await runDailyReminder(stores, { mailer, now: NOW });
  const otra = await runDailyReminder(stores, { mailer, now: new Date(NOW.getTime() + 3600_000) });
  assert.equal(otra.motivo, "ya enviado");
  assert.equal(enviados.length, 1);
  // dos ejecuciones simultáneas tampoco duplican
  const b = await setup();
  await Promise.all([runDailyReminder(b.stores, { mailer: b.mailer, now: NOW }), runDailyReminder(b.stores, { mailer: b.mailer, now: NOW })]);
  assert.equal(b.enviados.length, 1);
});

test("aviso diario: no manda si está desactivado, si todavía no es la hora o si falta la clave de correo", async () => {
  const off = await setup({ enabled: false, email: "duena@correo.com", hour: 20 });
  assert.equal((await runDailyReminder(off.stores, { mailer: off.mailer, now: NOW })).motivo, "desactivado");
  const temprano = await setup({ enabled: true, email: "duena@correo.com", hour: 21 });
  assert.equal((await runDailyReminder(temprano.stores, { mailer: temprano.mailer, now: NOW })).motivo, "todavía no es la hora");
  const sinClave = await setup();
  const r = await runDailyReminder(sinClave.stores, { mailer: { configured: false }, now: NOW });
  assert.equal(r.enviado, false);
  // sin clave no se marca el día: cuando la carguen, sale
  assert.equal((await runDailyReminder(sinClave.stores, { mailer: sinClave.mailer, now: NOW })).enviado, true);
  assert.equal(off.enviados.length + temprano.enviados.length, 0);
});

test("aviso diario: sin turnos confirmados no manda correo; si el envío falla, reintenta a la hora siguiente", async () => {
  const vacio = await setup();
  for (const k of [...vacio.stores.turnos.m.keys()]) await vacio.stores.turnos.delete(k);
  assert.equal((await runDailyReminder(vacio.stores, { mailer: vacio.mailer, now: NOW })).motivo, "sin turnos para mañana");
  assert.equal(vacio.enviados.length, 0);

  const { stores, enviados } = await setup();
  let falla = true;
  const mailer = { configured: true, async send(m) { if (falla) throw new Error("caído"); enviados.push(m); } };
  await assert.rejects(runDailyReminder(stores, { mailer, now: NOW }), /caído/);
  falla = false;
  assert.equal((await runDailyReminder(stores, { mailer, now: new Date(NOW.getTime() + 3600_000) })).enviado, true);
  assert.equal(enviados.length, 1);
});

test("texto del correo: singular, vacío y prueba", () => {
  const cfg = { salon: "Toxi.nails" };
  assert.match(buildReminderEmail({ cfg, date: MANANA, turnos: [turno("09:00")] }).subject, /Mañana tenés 1 turno ·/);
  const vacio = buildReminderEmail({ cfg, date: MANANA, turnos: [] });
  assert.match(vacio.subject, /no tenés turnos confirmados/);
  assert.match(buildReminderEmail({ cfg, date: MANANA, turnos: [], prueba: true }).subject, /^\[Prueba\]/);
});

// ---------- Resend ----------
test("mailer: arma el pedido a Resend y traduce los errores", async () => {
  const llamadas = [];
  const resp = (status, body = {}) => async (url, o) => { llamadas.push({ url, o }); return new Response(JSON.stringify(body), { status }); };
  const m = makeMailer({ apiKey: "re_clave_de_prueba_123", fetchImpl: resp(200, { id: "x" }) });
  assert.equal(m.configured, true);
  await m.send({ to: "duena@correo.com", subject: "Hola", text: "Texto" });
  assert.equal(llamadas[0].url, "https://api.resend.com/emails");
  assert.equal(llamadas[0].o.headers.authorization, "Bearer re_clave_de_prueba_123");
  const body = JSON.parse(llamadas[0].o.body);
  assert.deepEqual([body.to, body.subject, body.text], [["duena@correo.com"], "Hola", "Texto"]);
  assert.match(body.from, /onboarding@resend\.dev/);

  const code = async (status, message) => makeMailer({ apiKey: "re_clave_de_prueba_123", fetchImpl: resp(status, { message }) })
    .send({ to: "a@b.co", subject: "s", text: "t" }).then(() => null, (e) => e.code);
  assert.equal(await code(403, "You can only send testing emails to your own email address (x@y.com)"), "solo_propio");
  assert.equal(await code(401, "API key is invalid"), "clave");
  assert.equal(await code(500, "boom"), "envio");
  assert.equal(await makeMailer({}).send({}).then(() => null, (e) => e.code), "sin_clave");
});

// ---------- Panel ----------
const PASS = "clave-super-larga-1234";
async function panel(mailer) {
  const base = await setup();
  const admin = createAdminHandler(base.stores, { adminToken: PASS, mailer, siteUrl: "https://toxynails.netlify.app" });
  const call = (method, route, { body, cookie, csrf = true } = {}) =>
    admin(new Request("http://x/api/admin/" + route, { method, body: body ? JSON.stringify(body) : undefined, headers: { ...(cookie ? { cookie } : {}), ...(csrf ? { "x-requested-with": "toxi" } : {}) } }), { ip: "1.1.1.1" });
  const cookie = (await call("POST", "login", { body: { password: PASS } })).headers.get("set-cookie").split(";")[0];
  return { ...base, call, cookie };
}

test("panel: la prueba del aviso exige sesión y pedido propio, y manda el correo al correo guardado", async () => {
  const enviados = [];
  const { call, cookie } = await panel({ configured: true, async send(m) { enviados.push(m); } });
  assert.equal((await call("POST", "recordatorio-prueba")).status, 401);
  assert.equal((await call("POST", "recordatorio-prueba", { cookie, csrf: false })).status, 403);
  const r = await call("POST", "recordatorio-prueba", { cookie });
  assert.equal(r.status, 200);
  assert.equal(enviados[0].to, "duena@correo.com");
  assert.match(enviados[0].subject, /^\[Prueba\]/);
});

test("panel: la prueba explica por qué falla (sin clave, remitente de prueba, sin correo guardado)", async () => {
  const sin = await panel({ configured: false });
  const r1 = await sin.call("POST", "recordatorio-prueba", { cookie: sin.cookie });
  assert.equal(r1.status, 400);
  assert.equal((await r1.json()).error, MAIL_ERRORS.sin_clave);
  const propio = await panel({ configured: true, async send() { throw Object.assign(new Error("x"), { code: "solo_propio" }); } });
  const r2 = await propio.call("POST", "recordatorio-prueba", { cookie: propio.cookie });
  assert.equal(r2.status, 502);
  assert.equal((await r2.json()).error, MAIL_ERRORS.solo_propio);
  const sinCorreo = await panel({ configured: true, async send() {} });
  await sinCorreo.stores.config.setJSON("settings", { ...DEFAULT_CONFIG });
  assert.match((await (await sinCorreo.call("POST", "recordatorio-prueba", { cookie: sinCorreo.cookie })).json()).error, /correo/);
});

test("panel: el estado de la clave de correo viaja con los ajustes y se guarda el aviso", async () => {
  const { call, cookie } = await panel({ configured: true, async send() {} });
  const g = await (await call("GET", "config", { cookie })).json();
  assert.equal(g.mail.configured, true);
  assert.equal(g.config.reminders.email, "duena@correo.com");
  const mal = await call("PUT", "config", { cookie, body: { ...g.config, reminders: { enabled: true, email: "" } } });
  assert.equal(mal.status, 400);
  const ok = await call("PUT", "config", { cookie, body: { ...g.config, reminders: { enabled: true, email: "otra@correo.com", hour: 19 } } });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).config.reminders.hour, 19);
});

test("panel: Inicio recibe los turnos confirmados de mañana y se puede marcar el recordatorio", async () => {
  const { stores, call, cookie } = await panel({ configured: true, async send() {} });
  const manana = addDays(todayAR(), 1);
  await stores.turnos.setJSON(`${manana}_1100`, turno("11:00", { date: manana, name: "Bea Gómez" }));
  await stores.turnos.setJSON(`${manana}_0900`, turno("09:00", { date: manana, status: "pendiente", name: "Pendiente" }));
  const r = await (await call("GET", "resumen", { cookie })).json();
  assert.equal(r.manana.date, manana);
  assert.deepEqual(r.manana.turnos.map((t) => t.name), ["Bea Gómez"]);

  const id = `${manana}_1100`;
  const marcar = await (await call("POST", "turno", { cookie, body: { id, action: "recordado" } })).json();
  assert.ok(marcar.turno.reminderAt > 0);
  assert.ok((await stores.turnos.get(id, { type: "json" })).reminderAt > 0);
  const quitar = await (await call("POST", "turno", { cookie, body: { id, action: "recordado", done: false } })).json();
  assert.equal(quitar.turno.reminderAt, null);
  // un horario bloqueado no tiene recordatorio
  await stores.turnos.setJSON(`${manana}_1500`, turno("15:00", { date: manana, status: "bloqueado" }));
  assert.equal((await call("POST", "turno", { cookie, body: { id: `${manana}_1500`, action: "recordado" } })).status, 400);
});

test("panel: al reprogramar un turno se borra la marca de recordatorio enviado", async () => {
  const { stores, call, cookie } = await panel({ configured: true, async send() {} });
  const manana = addDays(todayAR(), 2);
  const libre = addDays(todayAR(), 3);
  const id = `${manana}_1100`;
  await stores.turnos.setJSON(id, turno("11:00", { date: manana, name: "Bea Gómez" }));
  await call("POST", "turno", { cookie, body: { id, action: "recordado" } });
  const mover = await call("POST", "turno", { cookie, body: { id, action: "reprogramar", date: libre, time: "15:00" } });
  assert.equal(mover.status, 200);
  const nuevo = await stores.turnos.get(`${libre}_1500`, { type: "json" });
  assert.equal(nuevo.name, "Bea Gómez");
  assert.ok(!nuevo.reminderAt);
});
