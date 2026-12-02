import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_CONFIG as CFG, validateBooking, bookableDays, isSlotOpen, slotId, normalizeConfig, depositAmount, waDigits,
} from "../public/shared/rules.mjs";

// Sábado 28/11/2026, 12:00 hora Argentina (15:00 UTC)
const NOW = new Date("2026-11-28T15:00:00Z");
const ok = { service: "Kapping", name: "Ana Pérez", phone: "+54 9 2944 123456", date: "2026-11-30", time: "09:00" };

test("reserva válida", () => {
  const r = validateBooking(ok, CFG, NOW);
  assert.ok(r.value, r.error);
  assert.equal(r.value.phone, "+5492944123456");
  assert.equal(slotId(r.value.date, r.value.time), "2026-11-30_0900");
});

test("domingo cerrado", () => {
  assert.equal(isSlotOpen(CFG, "2026-11-29", "09:00", NOW), false);
  assert.ok(!bookableDays(CFG, NOW).includes("2026-11-29"));
});

test("horarios pasados de hoy no se pueden reservar", () => {
  assert.equal(isSlotOpen(CFG, "2026-11-28", "09:00", NOW), false);
  assert.equal(isSlotOpen(CFG, "2026-11-28", "11:30", NOW), false);
  assert.equal(isSlotOpen(CFG, "2026-11-28", "13:00", NOW), true);
});

test("sábado usa 11:30 y semana usa 11:00", () => {
  assert.equal(isSlotOpen(CFG, "2026-11-28", "17:30", NOW), true);
  assert.equal(isSlotOpen(CFG, "2026-11-30", "11:30", NOW), false);
  assert.equal(isSlotOpen(CFG, "2026-11-30", "11:00", NOW), true);
});

test("ventana de 14 días", () => {
  assert.equal(isSlotOpen(CFG, "2026-12-12", "09:00", NOW), true);
  assert.equal(isSlotOpen(CFG, "2026-12-14", "09:00", NOW), false);
});

test("rechaza datos inválidos", () => {
  for (const bad of [
    { service: "Otro" }, { name: "A" }, { phone: "123" }, { phone: "" }, { date: "2026-13-99" }, { time: "10:15" },
    { website: "http://spam" },
  ]) assert.ok(validateBooking({ ...ok, ...bad }, CFG, NOW).error, JSON.stringify(bad));
  assert.ok(validateBooking(null, CFG, NOW).error);
  assert.ok(validateBooking([], CFG, NOW).error);
});

test("el WhatsApp ahora es obligatorio", () => {
  const { phone, ...sin } = ok;
  assert.ok(validateBooking(sin, CFG, NOW).error);
});

test("limpia caracteres peligrosos del nombre", () => {
  assert.equal(validateBooking({ ...ok, name: "  <b>Ana</b>\n  Pérez " }, CFG, NOW).value.name, "bAna/b Pérez");
});

test("la reserva trae el precio del servicio configurado", () => {
  const cfg = normalizeConfig({ ...CFG, services: [{ n: "Kapping", min: 90, price: 18000 }] }).config;
  assert.equal(validateBooking(ok, cfg, NOW).value.price, 18000);
});

test("seña: porcentaje del precio, redondeada a $100, solo si está activa", () => {
  const on = normalizeConfig({ ...CFG, deposit: { enabled: true, percent: 30, alias: "toxi.nails.ok" } }).config;
  assert.equal(depositAmount(on, 18000), 5400);
  assert.equal(depositAmount(on, 17550), 5300);
  assert.equal(depositAmount(on, 0), 0); // sin precio no hay seña sugerida
  assert.equal(depositAmount(CFG, 18000), 0); // desactivada
});

test("config: valida alias, CBU y exige datos para activar la seña", () => {
  const e = (deposit) => normalizeConfig({ ...CFG, deposit }, { strict: true }).errors;
  assert.ok(e({ enabled: true }).length); // sin alias ni CBU
  assert.ok(e({ enabled: true, alias: "a b" }).length);
  assert.ok(e({ enabled: true, cbu: "123" }).length);
  assert.equal(e({ enabled: true, alias: "toxi.nails.ok", cbu: "0123456789012345678901" }).length, 0);
});

test("config: servicios repetidos o vacíos, horarios y días", () => {
  const r = normalizeConfig({ ...CFG, services: [{ n: "A1", price: 1 }, { n: "a1" }, { n: "" }], hoursWeek: "9:00, 25:00" }, { strict: true });
  assert.equal(r.config.services.length, 1);
  assert.ok(r.errors.length >= 2);
  assert.deepEqual(r.config.hoursWeek, CFG.hoursWeek); // ningún horario válido: vuelve a los de antes
  assert.deepEqual(normalizeConfig({ ...CFG, closedDays: [0, 1, 2, 3, 4, 5, 6] }).config.closedDays, [0]); // no se puede cerrar todo
});

test("waDigits arma el número para wa.me", () => {
  assert.equal(waDigits("2944123456"), "5492944123456");
  assert.equal(waDigits("02944 12-3456"), "5492944123456");
  assert.equal(waDigits("+54 9 2944 123456"), "5492944123456");
  assert.equal(waDigits("+34 600 000 000"), "34600000000");
  assert.equal(waDigits(""), "");
});
