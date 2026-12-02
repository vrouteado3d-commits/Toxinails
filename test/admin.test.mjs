import { test } from "node:test";
import assert from "node:assert/strict";
import { createAdminHandler } from "../netlify/lib/admin-handler.mjs";
import { createHandler } from "../netlify/lib/handler.mjs";
import { hasSession, makeCookie } from "../netlify/lib/auth.mjs";
import { DEFAULT_CONFIG, addDays, bookableDays, todayAR } from "../public/shared/rules.mjs";
import { fakeStores } from "./helpers.mjs";

const PASS = "clave-super-larga-1234";
const DAYS = bookableDays();
const FUT = DAYS.at(-1), FUT2 = DAYS.at(-2);

async function setup({ token = PASS } = {}) {
  const stores = fakeStores();
  await stores.config.setJSON("settings", {
    ...DEFAULT_CONFIG,
    services: [{ n: "Kapping", min: 90, price: 20000 }],
    deposit: { enabled: true, percent: 30, alias: "toxi.nails.ok" },
  });
  const admin = createAdminHandler(stores, { adminToken: token });
  const pub = createHandler(stores);
  const call = (method, route, { body, cookie, ip = "1.1.1.1", csrf = true } = {}) =>
    admin(
      new Request("http://x/api/admin/" + route, {
        method,
        body: body ? JSON.stringify(body) : undefined,
        headers: { ...(cookie ? { cookie } : {}), ...(csrf ? { "x-requested-with": "toxi" } : {}) },
      }),
      { ip }
    );
  const login = async (password = PASS, ip) => call("POST", "login", { body: { password }, ip });
  const session = async () => (await login()).headers.get("set-cookie").split(";")[0];
  const book = (date, time, extra = {}) =>
    pub(new Request("http://x/api/turnos", { method: "POST", body: JSON.stringify({ service: "Kapping", name: "Ana Pérez", phone: "2944123456", date, time, ...extra }) }), { ip: Math.random() + "" });
  return { stores, call, login, session, book };
}

// ---------- Login y sesión ----------
test("login correcto: cookie HttpOnly + Secure + SameSite=Strict, y /me entra", async () => {
  const { login, call } = await setup();
  const r = await login();
  assert.equal(r.status, 200);
  const c = r.headers.get("set-cookie");
  assert.match(c, /HttpOnly/); assert.match(c, /Secure/); assert.match(c, /SameSite=Strict/); assert.match(c, /Path=\/api\/admin/);
  assert.equal((await call("GET", "me", { cookie: c.split(";")[0] })).status, 200);
});

test("sin sesión o con cookie falsa: 401 en todo", async () => {
  const { call } = await setup();
  for (const route of ["me", "resumen", "agenda", "clientas", "metricas", "config"]) {
    assert.equal((await call("GET", route)).status, 401, route);
    assert.equal((await call("GET", route, { cookie: "tx_session=9999999999.firmafalsa" })).status, 401, route);
  }
});

test("clave incorrecta: 401 con mensaje genérico, y avisa antes del bloqueo", async () => {
  const { login } = await setup();
  const r = await login("mala-mala-mala-mala");
  assert.equal(r.status, 401);
  assert.equal((await r.json()).error, "Clave incorrecta.");
  assert.equal((await login("")).status, 401);
});

test("bloqueo tras 5 intentos fallidos, aunque la clave después sea correcta; otra red no se ve afectada", async () => {
  const { login } = await setup();
  for (let i = 0; i < 5; i++) assert.equal((await login("incorrecta-" + i, "7.7.7.7")).status, 401);
  const bloqueada = await login(PASS, "7.7.7.7");
  assert.equal(bloqueada.status, 429);
  assert.ok(Number(bloqueada.headers.get("retry-after")) > 0);
  assert.equal((await login(PASS, "8.8.8.8")).status, 200);
});

test("un login correcto reinicia el contador de fallos", async () => {
  const { login } = await setup();
  for (let i = 0; i < 4; i++) await login("mala-" + i, "6.6.6.6");
  assert.equal((await login(PASS, "6.6.6.6")).status, 200);
  for (let i = 0; i < 4; i++) assert.equal((await login("mala-" + i, "6.6.6.6")).status, 401);
});

test("panel sin ADMIN_TOKEN o con clave corta: nadie entra", async () => {
  for (const t of ["", "corta"]) {
    const { login } = await setup({ token: t });
    assert.equal((await login(t)).status, 401);
  }
});

test("la cookie vence y no sirve con otra clave", () => {
  const cookie = makeCookie(PASS, "", Date.now()).split(";")[0];
  const req = (c) => new Request("http://x", { headers: { cookie: c } });
  assert.equal(hasSession(req(cookie), PASS, ""), true);
  assert.equal(hasSession(req(cookie), PASS, "", Date.now() + 13 * 3600 * 1000), false); // pasaron 13 h
  assert.equal(hasSession(req(cookie), "otra-clave-larguisima-99", ""), false); // cambiar la clave cierra sesiones
});

test("logout borra la cookie", async () => {
  const { call } = await setup();
  const r = await call("POST", "logout");
  assert.match(r.headers.get("set-cookie"), /Max-Age=0/);
});

test("los cambios exigen el encabezado anti-CSRF", async () => {
  const { session, call } = await setup();
  const cookie = await session();
  assert.equal((await call("POST", "turno-nuevo", { cookie, csrf: false, body: {} })).status, 403);
  assert.equal((await call("POST", "login", { csrf: false, body: { password: PASS } })).status, 403);
});

// ---------- Acciones sobre turnos ----------
test("agenda: devuelve los turnos con datos completos solo con sesión", async () => {
  const { session, call, book } = await setup();
  await book(FUT, "09:00");
  const j = await (await call("GET", "agenda", { cookie: await session() })).json();
  assert.equal(j.turnos[0].name, "Ana Pérez");
  assert.equal(j.turnos[0].status, "pendiente");
  assert.equal(j.config.services[0].price, 20000);
});

test("seña recibida confirma el turno; se puede deshacer", async () => {
  const { session, call, book } = await setup();
  const cookie = await session();
  await book(FUT, "09:00");
  const id = `${FUT}_0900`;
  const r = await (await call("POST", "turno", { cookie, body: { id, action: "sena", paid: true } })).json();
  assert.equal(r.turno.status, "confirmado");
  assert.equal(r.turno.deposit.paid, true);
  const u = await (await call("POST", "turno", { cookie, body: { id, action: "sena", paid: false } })).json();
  assert.equal(u.turno.deposit.paid, false);
});

test("cancelar archiva el turno y libera el horario", async () => {
  const { session, call, book, stores } = await setup();
  const cookie = await session();
  await book(FUT, "09:00");
  const id = `${FUT}_0900`;
  assert.equal((await call("POST", "turno", { cookie, body: { id, action: "cancelar" } })).status, 200);
  assert.equal(await stores.turnos.get(id, { type: "json" }), null);
  const arch = [...stores.archivo.m.values()];
  assert.equal(arch.length, 1);
  assert.equal(arch[0].status, "cancelado");
  assert.equal((await book(FUT, "09:00")).status, 201); // otra clienta puede tomarlo
});

test("reprogramar mueve el turno, no pisa uno ocupado y no sirve a horarios inválidos", async () => {
  const { session, call, book, stores } = await setup();
  const cookie = await session();
  await book(FUT, "09:00");
  await book(FUT, "13:00");
  const id = `${FUT}_0900`;
  const mover = (date, time) => call("POST", "turno", { cookie, body: { id, action: "reprogramar", date, time } });
  assert.equal((await mover(FUT, "13:00")).status, 409); // ocupado
  assert.equal((await mover(FUT, "10:15")).status, 400); // no es un horario
  assert.equal((await mover(FUT, "09:00")).status, 400); // el mismo
  const ok = await mover(FUT2, "15:00");
  assert.equal(ok.status, 200);
  assert.equal(await stores.turnos.get(id, { type: "json" }), null);
  const nuevo = await stores.turnos.get(`${FUT2}_1500`, { type: "json" });
  assert.equal(nuevo.name, "Ana Pérez");
  assert.equal(nuevo.moves, 1);
});

test("asistió / no vino solo cuando ya llegó la hora del turno", async () => {
  const { session, call, stores } = await setup();
  const cookie = await session();
  const hoy = todayAR(), ayer = addDays(hoy, -1);
  await stores.turnos.setJSON(`${ayer}_0900`, { name: "Luz", phone: "2944000111", service: "Kapping", price: 20000, date: ayer, time: "09:00", created: 1 });
  await stores.turnos.setJSON(`${FUT}_0900`, { name: "Eva", phone: "2944000222", service: "Kapping", price: 20000, date: FUT, time: "09:00", created: 2 });
  const est = (id, estado) => call("POST", "turno", { cookie, body: { id, action: "estado", estado } });
  assert.equal((await est(`${ayer}_0900`, "asistio")).status, 200);
  assert.equal((await est(`${FUT}_0900`, "asistio")).status, 400);
  assert.equal((await est(`${FUT}_0900`, "confirmado")).status, 200);
  assert.equal((await est(`${FUT}_0900`, "inventado")).status, 400);
});

test("carga manual y bloqueo de horario: ocupan el cupo y no cuentan como clientas", async () => {
  const { session, call, book, stores } = await setup();
  const cookie = await session();
  const man = await call("POST", "turno-nuevo", { cookie, body: { service: "Kapping", name: "Sofi", phone: "2944999888", date: FUT, time: "11:00" } });
  assert.equal(man.status, 201);
  assert.equal((await call("POST", "turno-nuevo", { cookie, body: { bloquear: true, date: FUT, time: "13:00" } })).status, 201);
  assert.equal((await book(FUT, "13:00")).status, 409); // bloqueado para el público
  assert.equal((await call("POST", "turno-nuevo", { cookie, body: { bloquear: true, date: FUT, time: "13:00" } })).status, 409);
  const { clientas } = await (await call("GET", "clientas", { cookie })).json();
  assert.deepEqual(clientas.map((c) => c.name), ["Sofi"]);
  // liberar un bloqueo no lo archiva
  await call("POST", "turno", { cookie, body: { id: `${FUT}_1300`, action: "cancelar" } });
  assert.equal(stores.archivo.m.size, 0);
  assert.equal((await book(FUT, "13:00")).status, 201);
});

test("id inválido y turno inexistente", async () => {
  const { session, call } = await setup();
  const cookie = await session();
  assert.equal((await call("POST", "turno", { cookie, body: { id: "../etc", action: "cancelar" } })).status, 400);
  assert.equal((await call("POST", "turno", { cookie, body: { id: `${FUT}_0900`, action: "cancelar" } })).status, 404);
});

// ---------- Clientas, métricas, ajustes ----------
test("clientas: historial, no-shows, notas y recontacto después de 21 días", async () => {
  const { session, call, stores } = await setup();
  const cookie = await session();
  const hoy = todayAR();
  const hace30 = addDays(hoy, -30), hace50 = addDays(hoy, -50);
  const mk = (date, status, extra = {}) => ({ name: "Mica", phone: "2944555666", service: "Kapping", price: 20000, date, time: "09:00", created: 1, status, ...extra });
  await stores.turnos.setJSON(`${hace50}_0900`, mk(hace50, "asistio"));
  await stores.turnos.setJSON(`${hace30}_0900`, mk(hace30, "asistio"));
  await stores.turnos.setJSON(`${addDays(hoy, -40)}_0900`, mk(addDays(hoy, -40), "no_vino"));
  const { clientas } = await (await call("GET", "clientas", { cookie })).json();
  assert.equal(clientas.length, 1);
  assert.equal(clientas[0].visits, 2);
  assert.equal(clientas[0].noShows, 1);
  assert.equal(clientas[0].recontact, true);
  const key = clientas[0].key;
  assert.equal((await call("POST", "clienta-nota", { cookie, body: { key, notes: "Alérgica al gel X" } })).status, 200);
  assert.equal((await (await call("GET", "clientas", { cookie })).json()).clientas[0].notes, "Alérgica al gel X");
  assert.equal((await call("POST", "clienta-nota", { cookie, body: { key: "<script>", notes: "x" } })).status, 400);
});

test("métricas: no-show, ingresos, servicios y clientas nuevas", async () => {
  const { session, call, stores } = await setup();
  const cookie = await session();
  const d = (n) => addDays(todayAR(), -n);
  const put = (n, time, v) => stores.turnos.setJSON(`${d(n)}_${time}`, { service: "Kapping", price: 20000, date: d(n), time: time.replace(/(\d\d)(\d\d)/, "$1:$2"), created: n, ...v });
  await put(2, "0900", { name: "A", phone: "2944000001", status: "asistio" });
  await put(3, "0900", { name: "B", phone: "2944000002", status: "asistio" });
  await put(4, "0900", { name: "C", phone: "2944000003", status: "no_vino" });
  await put(5, "0900", { name: "D", phone: "2944000004", status: "pendiente" });
  await stores.archivo.setJSON(`${d(6)}_0900_1`, { name: "E", phone: "2944000005", service: "Kapping", price: 20000, date: d(6), time: "09:00", status: "cancelado" });
  await put(7, "0900", { name: "F", phone: "2944000006", status: "bloqueado", price: 0, service: "—" });
  const { metricas: m } = await (await call("GET", "metricas?dias=30", { cookie })).json();
  assert.equal(m.asistio, 2);
  assert.equal(m.noVino, 1);
  assert.equal(m.cancelado, 1);
  assert.equal(m.sinEstado, 1);
  assert.equal(m.tasaNoShow, 33); // 1 de 3 (asistió + no vino)
  assert.equal(m.ingresos, 40000);
  assert.equal(m.ticketPromedio, 20000);
  assert.equal(m.porServicio[0].servicio, "Kapping");
  assert.equal(m.clientas.nuevas, 4); // A, B, C, D (sin bloqueos ni canceladas)
  assert.equal(m.turnos, 4);
});

test("resumen de inicio: turnos de hoy, seña pendiente y por confirmar", async () => {
  const { session, call, book, stores } = await setup();
  const cookie = await session();
  await book(FUT, "09:00");
  const hoy = todayAR();
  await stores.turnos.setJSON(`${hoy}_2359`, { name: "Hoy", phone: "2944123000", service: "Kapping", price: 20000, date: hoy, time: "23:59", created: 1 });
  const r = await (await call("GET", "resumen", { cookie })).json();
  assert.equal(r.turnosHoy.length, 1);
  assert.equal(r.porConfirmar, 2);
  assert.equal(r.sena.n, 1); // solo el reservado por la web tiene seña exigida
  assert.equal(r.sena.monto, 6000);
});

test("ajustes: guarda, valida y se refleja en la reserva pública", async () => {
  const { session, call, book } = await setup();
  const cookie = await session();
  const cur = (await (await call("GET", "config", { cookie })).json()).config;
  const malo = await call("PUT", "config", { cookie, body: { ...cur, deposit: { enabled: true } } });
  assert.equal(malo.status, 400);
  assert.match((await malo.json()).error, /alias|CBU/);
  const nuevo = { ...cur, services: [{ n: "Kapping", min: 90, price: 25000 }], deposit: { enabled: true, percent: 50, alias: "mi.alias.nuevo" } };
  assert.equal((await call("PUT", "config", { cookie, body: nuevo })).status, 200);
  const j = await (await book(FUT, "09:00")).json();
  assert.equal(j.deposit.amount, 12500);
  assert.equal(j.deposit.alias, "mi.alias.nuevo");
});

test("rutas desconocidas dan 404 con sesión", async () => {
  const { session, call } = await setup();
  assert.equal((await call("GET", "nada", { cookie: await session() })).status, 404);
});
