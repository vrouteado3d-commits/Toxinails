// Capa de datos: configuración, turnos (activos y archivados) y clientas.
// stores = { turnos, archivo, limites, config, clientas } (Netlify Blobs, o un reemplazo igual en los tests).
import { DEFAULT_CONFIG, normalizeConfig, depositAmount, addDays, todayAR, waDigits } from "../../public/shared/rules.mjs";

export async function loadConfig(stores) {
  const raw = await stores.config.get("settings", { type: "json" });
  return normalizeConfig(raw ?? DEFAULT_CONFIG).config;
}
export const saveConfig = (stores, cfg) => stores.config.setJSON("settings", cfg);

// Los turnos viejos (de antes del panel nuevo) no tienen estado ni precio: se completan al leerlos.
export function hydrate(id, v, cfg, archived = false) {
  const price = Number.isFinite(v.price) ? v.price : cfg.services.find((s) => s.n === v.service)?.price ?? 0;
  return {
    id,
    ...v,
    price,
    status: v.status || "pendiente",
    deposit: v.deposit || { required: false, amount: 0, paid: false },
    ...(archived ? { archived: true } : {}),
  };
}

// Lee de a tandas para no abrir cientos de conexiones juntas.
async function mapChunks(items, size, fn) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
  return out;
}

// Todos los turnos (activos + archivados) con fecha dentro de [from, to]. Las claves empiezan con la fecha,
// así se filtra por clave antes de leer cada turno.
export async function readRange(stores, cfg, from, to = "9999-12-31") {
  const inRange = ({ key }) => key.slice(0, 10) >= from && key.slice(0, 10) <= to;
  const [act, arc] = await Promise.all([stores.turnos.list(), stores.archivo.list()]);
  const rows = await mapChunks(
    [
      ...act.blobs.filter(inRange).map((b) => ({ key: b.key, store: stores.turnos, archived: false })),
      ...arc.blobs.filter(inRange).map((b) => ({ key: b.key, store: stores.archivo, archived: true })),
    ],
    25,
    async ({ key, store, archived }) => {
      const v = await store.get(key, { type: "json" });
      return v ? hydrate(key, v, cfg, archived) : null;
    }
  );
  return rows.filter(Boolean).sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
}

// Clientas: se arman a partir de los últimos 180 días + turnos futuros, más las notas guardadas.
export const CLIENT_WINDOW_DAYS = 180;
export const RECONTACT_AFTER_DAYS = 21; // un service/retoque se repite cada 3 a 4 semanas

export async function buildClients(stores, cfg, now = new Date()) {
  const hoy = todayAR(now);
  const records = await readRange(stores, cfg, addDays(hoy, -CLIENT_WINDOW_DAYS));
  const notes = await stores.clientas.get("notas", { type: "json" });
  const map = new Map();
  for (const r of records) {
    if (r.status === "bloqueado" || !r.phone) continue;
    const key = waDigits(r.phone) || r.phone;
    const c = map.get(key) || {
      key, name: r.name, phone: r.phone, visits: 0, noShows: 0, cancelled: 0, upcoming: null, last: null, history: [],
    };
    c.name = r.name; // el nombre más reciente
    c.phone = r.phone;
    c.history.push({ id: r.id, date: r.date, time: r.time, service: r.service, status: r.status, price: r.price });
    if (r.status === "asistio") { c.visits++; c.last = { date: r.date, service: r.service }; }
    if (r.status === "no_vino") c.noShows++;
    if (r.status === "cancelado") c.cancelled++;
    if (!r.archived && r.date >= hoy && (r.status === "pendiente" || r.status === "confirmado") && !c.upcoming) {
      c.upcoming = { date: r.date, time: r.time, service: r.service };
    }
    map.set(key, c);
  }
  const limite = addDays(hoy, -RECONTACT_AFTER_DAYS);
  return [...map.values()]
    .map((c) => ({
      ...c,
      notes: notes?.[c.key] || "",
      recontact: !c.upcoming && !!c.last && c.last.date <= limite,
      history: c.history.slice(-12).reverse(),
    }))
    .sort((a, b) => (b.upcoming?.date || b.last?.date || "").localeCompare(a.upcoming?.date || a.last?.date || ""));
}

export async function saveClientNote(stores, key, note) {
  const all = (await stores.clientas.get("notas", { type: "json" })) || {};
  if (note) all[key] = note;
  else delete all[key];
  await stores.clientas.setJSON("notas", all);
}

// Arma el registro de un turno nuevo (lo usan la reserva pública y la carga manual del panel).
export function newRecord(value, cfg, source = "web", now = Date.now()) {
  const amount = depositAmount(cfg, value.price);
  return {
    ...value,
    created: now,
    status: "pendiente",
    source,
    // method: cómo se cobra. Lo cargado a mano desde el panel lo gestiona la manicura ("manual").
    deposit: { required: amount > 0, amount, paid: false, method: source === "web" ? cfg.deposit.method : "manual" },
  };
}
