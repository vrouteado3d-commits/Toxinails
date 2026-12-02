import { test } from "node:test";
import assert from "node:assert/strict";
import { createHandler, MAX_PER_IP_PER_DAY } from "../netlify/lib/handler.mjs";
import { DEFAULT_CONFIG, bookableDays } from "../public/shared/rules.mjs";
import { fakeStores } from "./helpers.mjs";

const setup = async (deposit) => {
  const stores = fakeStores();
  if (deposit) {
    await stores.config.setJSON("settings", {
      ...DEFAULT_CONFIG,
      services: [{ n: "Kapping", min: 90, price: 20000 }, { n: "Service", min: 90, price: 12000 }],
      deposit,
    });
  }
  return { stores, h: createHandler(stores) };
};

const DAY = bookableDays().at(-1); // último día reservable: siempre futuro
const body = (time, extra = {}) => ({ service: "Kapping", name: "Ana Pérez", phone: "2944123456", date: DAY, time, ...extra });
const post = (h, b, ip = "1.1.1.1") => h(new Request("http://x/api/turnos", { method: "POST", body: JSON.stringify(b) }), { ip });
const get = (h, qs = "") => h(new Request("http://x/api/turnos" + qs));

test("reserva y aparece como ocupada, sin filtrar datos personales", async () => {
  const { h } = await setup();
  assert.equal((await post(h, body("09:00"))).status, 201);
  const raw = await (await get(h)).text();
  assert.deepEqual(JSON.parse(raw).taken, [`${DAY}_0900`]);
  assert.ok(!raw.includes("Ana") && !raw.includes("2944"));
});

test("el turno se guarda con estado pendiente y precio", async () => {
  const { h, stores } = await setup({ enabled: true, percent: 30, alias: "toxi.nails.ok" });
  await post(h, body("09:00"));
  const rec = await stores.turnos.get(`${DAY}_0900`, { type: "json" });
  assert.equal(rec.status, "pendiente");
  assert.equal(rec.price, 20000);
  assert.deepEqual(rec.deposit, { required: true, amount: 6000, paid: false, method: "transferencia" });
});

test("con seña activa la respuesta trae alias y monto; sin seña no", async () => {
  const on = await setup({ enabled: true, percent: 30, alias: "toxi.nails.ok", holder: "Toxi" });
  const j = await (await post(on.h, body("09:00"))).json();
  assert.deepEqual(j.deposit, { amount: 6000, alias: "toxi.nails.ok", cbu: "", holder: "Toxi", note: "" });
  const off = await setup();
  assert.equal((await (await post(off.h, body("09:00"))).json()).deposit, null);
});

test("la config pública no publica alias ni CBU", async () => {
  const { h } = await setup({ enabled: true, percent: 30, alias: "toxi.nails.ok", cbu: "0123456789012345678901" });
  const raw = await (await get(h, "?config")).text();
  assert.ok(!raw.includes("toxi.nails.ok") && !raw.includes("0123456789"));
  assert.equal(JSON.parse(raw).deposit.enabled, true);
  assert.ok(JSON.parse(raw).services.length);
});

test("dos reservas simultáneas del mismo horario: una gana, otra recibe 409", async () => {
  const { h } = await setup();
  const r = await Promise.all([post(h, body("13:00"), "1.1.1.1"), post(h, body("13:00"), "2.2.2.2")]);
  assert.deepEqual(r.map((x) => x.status).sort(), [201, 409]);
});

test("tope por dispositivo: a la quinta reserva responde 429", async () => {
  const { h } = await setup();
  const horas = ["09:00", "13:00", "15:00", "17:30", "19:30"];
  assert.equal(MAX_PER_IP_PER_DAY, 4);
  const st = [];
  for (const t of horas) st.push((await post(h, body(t), "9.9.9.9")).status);
  assert.deepEqual(st, [201, 201, 201, 201, 429]);
  assert.equal((await post(h, body("19:30"), "8.8.8.8")).status, 201);
});

test("no guarda la IP en claro", async () => {
  const { h, stores } = await setup();
  await post(h, body("09:00"), "203.0.113.7");
  assert.ok([...stores.limites.m.keys()].every((k) => !k.includes("203.0.113.7")));
});

test("rechaza datos inválidos, bots y reservas sin WhatsApp", async () => {
  const { h } = await setup();
  assert.equal((await post(h, body("10:15"))).status, 400);
  assert.equal((await post(h, body("09:00", { website: "spam" }))).status, 400);
  assert.equal((await post(h, body("09:00", { service: "Otro" }))).status, 400);
  assert.equal((await post(h, body("09:00", { phone: "" }))).status, 400);
  assert.equal((await h(new Request("http://x/api/turnos", { method: "POST", body: "no-json" }), {})).status, 400);
  assert.equal((await h(new Request("http://x/api/turnos", { method: "POST", body: "x".repeat(3000) }), {})).status, 413);
});

test("la API pública ya no acepta cancelar ni listar el panel", async () => {
  const { h } = await setup();
  await post(h, body("09:00"));
  assert.equal((await h(new Request(`http://x/api/turnos?id=${DAY}_0900`, { method: "DELETE" }))).status, 405);
  const raw = await (await get(h, "?admin=1")).text();
  assert.ok(!raw.includes("Ana"));
});

test("métodos no permitidos", async () => {
  const { h } = await setup();
  assert.equal((await h(new Request("http://x/api/turnos", { method: "PUT" }), {})).status, 405);
});
