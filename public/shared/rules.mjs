// Reglas del negocio compartidas entre el navegador y el servidor (funciones de Netlify).
// Los valores editables (servicios, precios, seña, horarios) viven en DEFAULT_CONFIG y se
// cambian desde el panel (Ajustes). Lo que se guarda en el panel pisa estos valores.

export const TZ = "America/Argentina/Buenos_Aires";
export const TZ_OFFSET = "-03:00"; // Argentina no usa horario de verano

export const STATUSES = ["pendiente", "confirmado", "asistio", "no_vino", "cancelado"];
export const STATUS_LABEL = {
  pendiente: "Pendiente",
  confirmado: "Confirmado",
  asistio: "Asistió",
  no_vino: "No vino",
  cancelado: "Cancelado",
  bloqueado: "Bloqueado",
};

export const DEFAULT_CONFIG = {
  salon: "Toxi.nails",
  waNumber: "5492944392562", // WhatsApp de la manicura, con código de país, sin + ni espacios
  daysAhead: 14, // cuántos días hacia adelante se puede reservar
  closedDays: [0], // 0 = domingo ... 6 = sábado
  hoursWeek: ["09:00", "11:00", "13:00", "15:00", "17:30", "19:30"],
  hoursSat: ["09:00", "11:30", "13:00", "15:00", "17:30", "19:30"],
  services: [
    { n: "Esculpidas en acrílico", min: 120, price: 0 },
    { n: "Semi permanente", min: 60, price: 0 },
    { n: "Kapping", min: 90, price: 0 },
    { n: "Service", min: 90, price: 0 },
  ],
  deposit: { enabled: false, method: "transferencia", percent: 30, holdMinutes: 30, alias: "", cbu: "", holder: "", note: "" },
  // Aviso diario por correo a la dueña con los turnos confirmados de mañana (los recordatorios los manda ella desde el panel)
  reminders: { enabled: false, email: "", hour: 20 },
};

// ---------- Normalización de la configuración (se usa al guardar y al leer) ----------
const EMAIL_RE = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]{2,}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const int = (v, min, max, fallback) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
};
const text = (v, max) =>
  String(v ?? "")
    .replace(/[\u0000-\u001f\u007f<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

function cleanHours(list, fallback) {
  const arr = Array.isArray(list) ? list : String(list ?? "").split(/[,\s]+/);
  const ok = [...new Set(arr.map((t) => String(t).trim()).filter((t) => TIME_RE.test(t)))].sort();
  return ok.length ? ok : fallback;
}

// Devuelve { config, errors }. Con `strict` los datos inválidos generan errores en vez de corregirse en silencio.
export function normalizeConfig(raw, { strict = false } = {}) {
  const d = DEFAULT_CONFIG;
  const r = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const errors = [];

  const services = [];
  const seen = new Set();
  for (const s of Array.isArray(r.services) ? r.services.slice(0, 30) : []) {
    const n = text(s?.n, 50);
    if (n.length < 2) {
      if (strict) errors.push("Cada servicio necesita un nombre de al menos 2 letras.");
      continue;
    }
    if (seen.has(n.toLowerCase())) {
      if (strict) errors.push(`El servicio "${n}" está repetido.`);
      continue;
    }
    seen.add(n.toLowerCase());
    services.push({ n, min: int(s.min, 15, 480, 60), price: int(s.price, 0, 10_000_000, 0) });
  }
  if (!services.length) {
    if (strict) errors.push("Tiene que haber al menos un servicio.");
    services.push(...d.services);
  }

  const dep = r.deposit && typeof r.deposit === "object" ? r.deposit : {};
  const alias = text(dep.alias, 20);
  const cbu = String(dep.cbu ?? "").replace(/\D/g, "");
  const deposit = {
    enabled: dep.enabled === true,
    // "mercadopago": cobro automático y el turno se confirma solo. "transferencia": alias/CBU y confirma la manicura.
    method: dep.method === "mercadopago" ? "mercadopago" : "transferencia",
    percent: int(dep.percent, 5, 100, d.deposit.percent),
    // minutos que se guarda el horario mientras la clienta paga (solo Mercado Pago)
    holdMinutes: int(dep.holdMinutes, 10, 120, d.deposit.holdMinutes),
    alias,
    cbu,
    holder: text(dep.holder, 60),
    note: text(dep.note, 160),
  };
  if (alias && !/^[A-Za-z0-9._-]{6,20}$/.test(alias)) {
    if (strict) errors.push("El alias debe tener entre 6 y 20 caracteres (letras, números, punto o guion).");
    deposit.alias = "";
  }
  if (cbu && cbu.length !== 22) {
    if (strict) errors.push("El CBU/CVU debe tener 22 números.");
    deposit.cbu = "";
  }
  if (deposit.enabled && deposit.method === "transferencia" && !deposit.alias && !deposit.cbu) {
    if (strict) errors.push("Para activar la seña por transferencia cargá un alias o un CBU.");
    deposit.enabled = false;
  }

  const rem = r.reminders && typeof r.reminders === "object" ? r.reminders : {};
  const email = String(rem.email ?? "").trim().toLowerCase().slice(0, 120);
  const reminders = {
    enabled: rem.enabled === true,
    email: EMAIL_RE.test(email) ? email : "",
    hour: int(rem.hour, 6, 23, d.reminders.hour), // hora de Argentina a partir de la cual se manda el aviso
  };
  if (email && !reminders.email && strict) errors.push("El correo del aviso diario no parece válido.");
  if (reminders.enabled && !reminders.email) {
    if (strict && !email) errors.push("Para activar el aviso diario cargá el correo donde querés recibirlo.");
    reminders.enabled = false;
  }

  const closed = Array.isArray(r.closedDays)
    ? [...new Set(r.closedDays.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6))]
    : d.closedDays;

  const wa = String(r.waNumber ?? d.waNumber).replace(/\D/g, "");
  if (strict && (wa.length < 8 || wa.length > 15)) errors.push("El WhatsApp del local no parece válido.");

  const config = {
    salon: text(r.salon, 40) || d.salon,
    waNumber: wa.length >= 8 && wa.length <= 15 ? wa : d.waNumber,
    daysAhead: int(r.daysAhead, 1, 60, d.daysAhead),
    closedDays: closed.length >= 7 ? d.closedDays : closed,
    hoursWeek: cleanHours(r.hoursWeek, d.hoursWeek),
    hoursSat: cleanHours(r.hoursSat, d.hoursSat),
    services,
    deposit,
    reminders,
  };
  return { config, errors };
}

// ---------- Seña ----------
// Monto sugerido: porcentaje del precio del servicio, redondeado a los $100 más cercanos (mínimo $100).
export function depositAmount(cfg, price) {
  if (!cfg.deposit.enabled || !(price > 0)) return 0;
  const raw = (price * cfg.deposit.percent) / 100;
  return Math.max(100, Math.round(raw / 100) * 100);
}

export const money = (n) => "$" + Math.round(n).toLocaleString("es-AR");

// ---------- Fechas (siempre en hora de Argentina, sin depender del reloj/zona del celular) ----------
export const pad = (n) => String(n).padStart(2, "0");

export function todayAR(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export const parseKey = (k) => {
  const [y, m, d] = k.split("-").map(Number);
  return { y, m, d };
};

export const addDays = (key, n) => {
  const { y, m, d } = parseKey(key);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};

export const dowOf = (key) => {
  const { y, m, d } = parseKey(key);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};

export const slotMs = (key, time) => Date.parse(`${key}T${time}:00${TZ_OFFSET}`);
export const slotId = (key, time) => `${key}_${time.replace(":", "")}`;
export const timesForDow = (cfg, dow) => (dow === 6 ? cfg.hoursSat : cfg.hoursWeek);

export function bookableDays(cfg = DEFAULT_CONFIG, now = new Date()) {
  const t = todayAR(now);
  return Array.from({ length: cfg.daysAhead + 1 }, (_, i) => addDays(t, i)).filter(
    (k) => !cfg.closedDays.includes(dowOf(k))
  );
}

export function isSlotOpen(cfg, key, time, now = new Date()) {
  return (
    bookableDays(cfg, now).includes(key) &&
    timesForDow(cfg, dowOf(key)).includes(time) &&
    slotMs(key, time) > now.getTime()
  );
}

// ---------- Teléfonos ----------
// Devuelve los dígitos listos para wa.me (Argentina: celulares con 549).
export function waDigits(phone) {
  let d = String(phone ?? "").replace(/\D/g, "");
  if (!d) return "";
  if (String(phone).trim().startsWith("+")) return d;
  d = d.replace(/^0+/, "");
  if (d.startsWith("54")) return d.startsWith("549") || d.length < 12 ? d : "549" + d.slice(2);
  if (d.length === 10) return "549" + d;
  return d;
}

// ---------- Validación de una reserva (el servidor es la autoridad; el navegador solo avisa rápido) ----------
export function validateBooking(b, cfg = DEFAULT_CONFIG, now = new Date()) {
  if (!b || typeof b !== "object" || Array.isArray(b)) return { error: "Datos inválidos." };
  if (b.website) return { error: "Datos inválidos." }; // campo trampa anti-bots

  const service = cfg.services.find((s) => s.n === b.service);
  if (!service) return { error: "Servicio inválido." };

  const name = text(b.name, 60);
  if (name.length < 2) return { error: "Escribí tu nombre (entre 2 y 60 letras)." };

  // El WhatsApp es obligatorio: sirve para recordatorios, cambios de turno y la seña.
  const phoneRaw = String(b.phone ?? "").trim();
  const phone = phoneRaw.replace(/[^\d+]/g, "");
  if (phone.replace(/\D/g, "").length < 8 || phone.length > 20) {
    return { error: "Escribí un WhatsApp válido para avisarte de tu turno." };
  }

  if (typeof b.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(b.date)) return { error: "Día inválido." };
  if (typeof b.time !== "string" || !/^\d{2}:\d{2}$/.test(b.time)) return { error: "Horario inválido." };
  if (!isSlotOpen(cfg, b.date, b.time, now)) return { error: "Ese horario no está disponible." };

  return {
    value: { name, phone, service: service.n, price: service.price, min: service.min, date: b.date, time: b.time },
  };
}
