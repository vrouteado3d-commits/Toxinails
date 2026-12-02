// Métricas del panel, calculadas a partir de los turnos. Todo en hora de Argentina.
import { addDays, dowOf, bookableDays, timesForDow, todayAR, waDigits } from "../../public/shared/rules.mjs";

const live = (r) => r.status !== "cancelado" && r.status !== "bloqueado";
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 100) : null);

function tally(rows, keyFn, valueFn = () => 1) {
  const m = new Map();
  for (const r of rows) m.set(keyFn(r), (m.get(keyFn(r)) || 0) + valueFn(r));
  return m;
}

// records: lo leído con readRange desde (hoy - ventana). days: 30 o 90.
export function computeMetrics(records, cfg, days = 30, now = new Date()) {
  const hoy = todayAR(now);
  const desde = addDays(hoy, -(days - 1));
  const periodo = records.filter((r) => r.date >= desde && r.date <= hoy);
  const reales = periodo.filter((r) => r.status !== "bloqueado");
  const count = (s) => reales.filter((r) => r.status === s).length;

  const asistio = count("asistio"), noVino = count("no_vino"), cancelado = count("cancelado");
  const sinEstado = reales.filter((r) => r.status === "pendiente" || r.status === "confirmado").length;

  const atendidas = reales.filter((r) => r.status === "asistio");
  const ingresos = atendidas.reduce((s, r) => s + (r.price || 0), 0);

  const porServicio = [...tally(atendidas, (r) => r.service).entries()]
    .map(([servicio, n]) => ({
      servicio,
      n,
      ingresos: atendidas.filter((r) => r.service === servicio).reduce((s, r) => s + (r.price || 0), 0),
    }))
    .sort((a, b) => b.n - a.n);

  // Demanda: turnos no cancelados (incluye los de hoy y los futuros ya agendados en la ventana)
  const demanda = records.filter((r) => live(r) && r.date >= desde);
  const DN = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];
  const porDia = [1, 2, 3, 4, 5, 6, 0].map((d) => ({ dia: DN[d], n: demanda.filter((r) => dowOf(r.date) === d).length }));
  const porHora = [...tally(demanda, (r) => r.time).entries()].map(([hora, n]) => ({ hora, n })).sort((a, b) => a.hora.localeCompare(b.hora));

  // Clientas nuevas vs. recurrentes (según el historial disponible)
  const primera = new Map();
  for (const r of records.filter(live)) {
    const k = waDigits(r.phone) || r.phone;
    if (!primera.has(k) || r.date < primera.get(k)) primera.set(k, r.date);
  }
  const enPeriodo = new Set(reales.filter(live).map((r) => waDigits(r.phone) || r.phone));
  let nuevas = 0;
  for (const k of enPeriodo) if (primera.get(k) >= desde) nuevas++;

  // Ocupación de los próximos días reservables
  const dias = bookableDays(cfg, now);
  let cupos = 0;
  for (const d of dias) cupos += timesForDow(cfg, dowOf(d)).length;
  const ocupados = records.filter((r) => r.status !== "cancelado" && !r.archived && dias.includes(r.date)).length;

  return {
    dias: days,
    turnos: reales.length - cancelado,
    asistio, noVino, cancelado, sinEstado,
    tasaNoShow: pct(noVino, asistio + noVino),
    tasaCancelacion: pct(cancelado, reales.length),
    ingresos,
    ticketPromedio: asistio ? Math.round(ingresos / asistio) : 0,
    porServicio, porDia, porHora,
    clientas: { total: enPeriodo.size, nuevas, recurrentes: enPeriodo.size - nuevas },
    ocupacionProxima: { cupos, ocupados, pct: pct(ocupados, cupos) },
  };
}

// Seña pendiente: turnos futuros con seña exigida que todavía no se marcó como recibida.
export function pendingDeposits(records, now = new Date()) {
  const hoy = todayAR(now);
  const rows = records.filter(
    (r) => !r.archived && r.date >= hoy && r.deposit?.required && !r.deposit.paid && (r.status === "pendiente" || r.status === "confirmado")
  );
  return { n: rows.length, monto: rows.reduce((s, r) => s + (r.deposit.amount || 0), 0) };
}
