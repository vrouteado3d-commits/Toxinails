// Aviso diario por correo: "estos son los turnos confirmados de mañana". Los recordatorios por WhatsApp los manda la dueña
// desde el panel con un toque; el sistema no escribe a las clientas por su cuenta.
import { TZ, addDays, todayAR } from "../../public/shared/rules.mjs";
import { loadConfig, readRange } from "./data.mjs";

const MARK = "aviso_"; // en "limites": una marca por día para no mandar el correo dos veces

export const arHour = (now = new Date()) =>
  Number(new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", hourCycle: "h23" }).format(now));

const fechaLarga = (key) => {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString("es-AR", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
};

// Turnos confirmados de un día (sin bloqueos, cancelados ni pendientes de pago), por horario
export const confirmadosDe = (rows, date) =>
  rows.filter((r) => !r.archived && r.date === date && r.status === "confirmado").sort((a, b) => a.time.localeCompare(b.time));

export function buildReminderEmail({ cfg, date, turnos, panelUrl = "", prueba = false }) {
  const n = turnos.length;
  const cabecera = n
    ? `Turnos confirmados para mañana, ${fechaLarga(date)}:`
    : `No hay turnos confirmados para mañana, ${fechaLarga(date)}.`;
  const lista = turnos.map((t) => `${t.time} · ${t.name} · ${t.service} · ${t.phone}`).join("\n");
  const pie = n ? "Mandá los recordatorios por WhatsApp desde el panel (botón Recordatorio de cada turno):" : "Cuando haya turnos confirmados vas a recibir la lista acá.";
  return {
    subject: `${prueba ? "[Prueba] " : ""}${n ? `Mañana tenés ${n} turno${n === 1 ? "" : "s"}` : "Mañana no tenés turnos confirmados"} · ${cfg.salon}`,
    text: [prueba ? "Este es un correo de prueba del aviso diario." : "", cabecera, lista, pie, panelUrl].filter((x) => x !== "").join("\n\n"),
  };
}

// Corre cada hora (tarea programada). Manda como mucho un correo por día, pasada la hora elegida en Ajustes.
export async function runDailyReminder(stores, { mailer, siteUrl = "", now = new Date() } = {}) {
  const cfg = await loadConfig(stores);
  const rem = cfg.reminders;
  if (!rem.enabled || !rem.email) return { enviado: false, motivo: "desactivado" };
  if (arHour(now) < rem.hour) return { enviado: false, motivo: "todavía no es la hora" };
  if (!mailer?.configured) return { enviado: false, motivo: "falta RESEND_API_KEY" };

  const date = addDays(todayAR(now), 1);
  const key = MARK + date;
  // Se reserva la marca antes de enviar: dos ejecuciones a la vez no mandan dos correos
  const claim = await stores.limites.setJSON(key, { at: now.getTime() }, { onlyIfNew: true });
  if (claim?.modified === false) return { enviado: false, motivo: "ya enviado" };

  try {
    const turnos = confirmadosDe(await readRange(stores, cfg, date, date), date);
    if (!turnos.length) return { enviado: false, motivo: "sin turnos para mañana" }; // la marca queda: no se vuelve a revisar
    const mail = buildReminderEmail({ cfg, date, turnos, panelUrl: siteUrl ? siteUrl.replace(/\/$/, "") + "/admin/#/inicio" : "" });
    await mailer.send({ to: rem.email, ...mail });
    return { enviado: true, turnos: turnos.length };
  } catch (e) {
    await stores.limites.delete(key); // no salió: la próxima hora lo intenta de nuevo
    throw e;
  }
}
