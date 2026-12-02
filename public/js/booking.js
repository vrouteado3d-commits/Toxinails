import {
  TZ, bookableDays, parseKey, dowOf, timesForDow, slotMs, slotId, pad, money, depositAmount,
} from "../shared/rules.mjs";

const $ = (id) => document.getElementById(id);
const DN = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];
const MN = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

let cfg = null, svc = null, day = null, time = null, taken = new Set();

function mk(txt, sub) {
  const b = document.createElement("button");
  b.className = "opt";
  b.type = "button";
  b.textContent = txt;
  b.setAttribute("aria-pressed", "false");
  if (sub) {
    const s = document.createElement("small");
    s.textContent = sub;
    b.appendChild(s);
  }
  return b;
}

function choose(container, btn) {
  for (const c of container.children) {
    c.classList.remove("on");
    c.setAttribute("aria-pressed", "false");
  }
  btn.classList.add("on");
  btn.setAttribute("aria-pressed", "true");
}

function drawServices() {
  for (const s of cfg.services) {
    const b = mk(s.n, s.price > 0 ? money(s.price) : "");
    b.onclick = () => { svc = s; choose($("svc"), b); payNote(); };
    $("svc").appendChild(b);
  }
}

function drawDays() {
  for (const k of bookableDays(cfg)) {
    const { d, m } = parseKey(k);
    const b = mk(DN[dowOf(k)], d + " " + MN[m - 1]);
    b.onclick = () => { day = k; time = null; choose($("days"), b); drawTimes(); };
    $("days").appendChild(b);
  }
}

function drawTimes() {
  const box = $("times");
  box.replaceChildren();
  $("hint").classList.toggle("hide", !!day);
  if (!day) return;
  for (const t of timesForDow(cfg, dowOf(day))) {
    const b = mk(t);
    b.disabled = taken.has(slotId(day, t)) || slotMs(day, t) <= Date.now();
    if (t === time && !b.disabled) { b.classList.add("on"); b.setAttribute("aria-pressed", "true"); }
    b.onclick = () => { time = t; choose(box, b); };
    box.appendChild(b);
  }
  if (time && taken.has(slotId(day, time))) time = null;
}

// Horarios ocupados: se consultan al abrir, cada minuto y al volver a la pestaña
async function loadTaken() {
  try {
    const r = await fetch("/api/turnos", { cache: "no-store" });
    if (!r.ok) throw new Error();
    taken = new Set((await r.json()).taken);
  } catch { /* si falla, el servidor igual impide el doble turno al reservar */ }
  drawTimes();
}

async function init() {
  try {
    const r = await fetch("/api/turnos?config", { cache: "no-store" });
    if (!r.ok) throw new Error();
    cfg = await r.json();
  } catch {
    $("err").textContent = "No pudimos cargar los servicios. Recargá la página o escribinos por WhatsApp.";
    $("go").disabled = true;
    return;
  }
  const q = new URLSearchParams(location.search);
  if (q.get("pago") && q.get("ref")) return volver(q); // la clienta vuelve de Mercado Pago
  drawServices();
  drawDays();
  loadTaken();
  setInterval(loadTaken, 60000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) loadTaken(); });
}
init();
// Si vuelve con el botón "atrás" desde Mercado Pago, se recarga para no dejar el botón trabado
window.addEventListener("pageshow", (e) => { if (e.persisted) location.reload(); });

// ---------- Cobro con Mercado Pago ----------
const conMp = () => cfg?.deposit?.enabled && cfg.deposit.method === "mercadopago";
const montoSena = () => (conMp() && svc ? depositAmount(cfg, svc.price) : 0);
const labelGo = () => (montoSena() > 0 ? "Reservar y pagar seña" : "Reservar turno");

function payNote() {
  const monto = montoSena();
  $("pay-note").classList.toggle("hide", !(monto > 0));
  if (monto > 0) {
    $("pay-note").textContent = `Para confirmar tu turno se paga una seña de ${money(monto)} con Mercado Pago. Te guardamos el horario ${cfg.deposit.holdMinutes} minutos.`;
  }
  $("go").textContent = labelGo();
}

// Solo se redirige a Mercado Pago (nunca a otro sitio, aunque la respuesta dijera otra cosa)
const urlMp = (u) => {
  try { return /(^|\.)mercadopago\.com(\.ar)?$/.test(new URL(u).hostname) ? u : null; } catch { return null; }
};

const setErr = (msg) => { $("err").textContent = msg; };
let redirigiendo = false;

$("go").onclick = async () => {
  const name = $("name").value.trim(), phone = $("phone").value.trim();
  setErr("");
  if (!svc) return setErr("Elegí un servicio.");
  if (!day) return setErr("Elegí un día.");
  if (!time) return setErr("Elegí un horario.");
  if (name.length < 2) return setErr("Escribí tu nombre.");
  if (phone.replace(/\D/g, "").length < 8) return setErr("Escribí tu WhatsApp para avisarte de tu turno.");

  const btn = $("go");
  btn.disabled = true;
  btn.textContent = "Reservando…";
  try {
    const r = await fetch("/api/turnos", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ service: svc.n, date: day, time, name, phone, website: $("website").value }),
    });
    const j = await r.json().catch(() => ({}));
    if (r.status === 429) return setErr(j.error || "Demasiados intentos seguidos. Esperá un minuto y probá de nuevo.");
    if (r.status === 409) {
      taken.add(slotId(day, time)); time = null; drawTimes();
      return setErr(j.error || "Ese horario ya fue reservado, elegí otro.");
    }
    if (!r.ok) return setErr(j.error || "No pudimos reservar. Probá de nuevo en un momento.");
    if (j.pay) {
      const destino = urlMp(j.pay.url);
      if (!destino) return setErr("No pudimos abrir el pago. Escribinos por WhatsApp para confirmar tu turno.");
      redirigiendo = true;
      btn.textContent = "Te llevamos a Mercado Pago…";
      return location.assign(destino);
    }
    finish(name, phone, j.deposit);
  } catch {
    setErr("Sin conexión. Revisá tu internet y probá de nuevo.");
  } finally {
    if (!redirigiendo) {
      btn.disabled = false;
      btn.textContent = labelGo();
    }
  }
};

const waLink = (text) => "https://wa.me/" + cfg.waNumber + "?text=" + encodeURIComponent(text);

function copyRow(label, value) {
  const row = document.createElement("div");
  row.className = "fila";
  const txt = document.createElement("div");
  const l = document.createElement("span");
  l.className = "lbl";
  l.textContent = label;
  const b = document.createElement("b");
  b.textContent = value;
  txt.append(l, b);
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "copy";
  btn.textContent = "Copiar";
  btn.onclick = async () => {
    try { await navigator.clipboard.writeText(value); btn.textContent = "Copiado"; }
    catch { btn.textContent = "Copiá a mano"; }
    setTimeout(() => (btn.textContent = "Copiar"), 1800);
  };
  row.append(txt, btn);
  return row;
}

function showDeposit(dep, name, fecha) {
  $("sena").classList.remove("hide");
  $("sena-txt").textContent = "Tu turno queda reservado y se confirma cuando recibimos la seña." + (dep.note ? " " + dep.note : "");
  const btn = $("sena-btn");
  btn.textContent = "Señar turno · " + money(dep.amount);
  const box = $("sena-datos");
  box.replaceChildren();
  const intro = document.createElement("p");
  intro.textContent = "Transferí " + money(dep.amount) + " a esta cuenta:";
  box.appendChild(intro);
  if (dep.alias) box.appendChild(copyRow("Alias", dep.alias));
  if (dep.cbu) box.appendChild(copyRow("CBU / CVU", dep.cbu));
  if (dep.holder) {
    const t = document.createElement("p");
    t.textContent = "Titular: " + dep.holder;
    box.appendChild(t);
  }
  const msg = `Hola! Soy ${name}. Te envío el comprobante de la seña de ${money(dep.amount)} para mi turno de ${svc.n} del ${fecha} a las ${time} hs.`;
  $("comprobante").href = waLink(msg);
  btn.onclick = () => {
    const open = box.classList.toggle("hide") === false;
    $("comprobante").classList.toggle("hide", !open);
    btn.setAttribute("aria-expanded", String(open));
  };
}

// Calendario en hora de Argentina (ctz), sin depender de la zona del celular
function calUrl(date, hora, servicio, min) {
  const [h, mi] = hora.split(":").map(Number);
  const f = (mins) => date.replaceAll("-", "") + "T" + pad(Math.floor(mins / 60)) + pad(mins % 60) + "00";
  const start = h * 60 + mi;
  return (
    "https://calendar.google.com/calendar/render?action=TEMPLATE" +
    "&text=" + encodeURIComponent("💅 Turno de uñas: " + servicio) +
    "&dates=" + f(start) + "/" + f(start + min) +
    "&ctz=" + encodeURIComponent(TZ) +
    "&details=" + encodeURIComponent("Servicio: " + servicio + "\nTurno en " + cfg.salon) +
    "&location=" + encodeURIComponent(cfg.salon)
  );
}

function finish(name, phone, deposit) {
  const { d, m } = parseKey(day);
  const fecha = DN[dowOf(day)] + " " + d + " de " + MN[m - 1];
  $("sum").textContent = `${name}, tu turno de ${svc.n} es el ${fecha} a las ${time} hs.`;

  $("wa").href = waLink(`Hola! Soy ${name} (${phone}). Reservé turno de ${svc.n} para el ${fecha} a las ${time} hs. ¡Gracias!`);

  $("cal").href = calUrl(day, time, svc.n, svc.min);

  if (deposit && deposit.amount > 0) showDeposit(deposit, name, fecha);

  $("form").classList.add("hide");
  $("done").classList.remove("hide");
  window.scrollTo(0, 0);
}

$("again").onclick = () => location.reload();

// ---------- Pantalla a la que vuelve la clienta después de pagar ----------
async function volver(q) {
  $("form").classList.add("hide");
  const box = $("retorno");
  box.classList.remove("hide");
  const ref = q.get("ref");
  const paymentId = q.get("payment_id") || q.get("collection_id") || "";
  const fallo = q.get("pago") === "error";
  const mostrar = (titulo, texto, ...acciones) => {
    $("r-titulo").textContent = titulo;
    $("r-texto").textContent = texto;
    $("r-acciones").replaceChildren(...acciones.filter(Boolean));
  };
  const boton = (txt, cls, onclick, href) => {
    const el = document.createElement(href ? "a" : "button");
    el.className = "btn " + cls;
    el.textContent = txt;
    if (href) { el.href = href; if (href.startsWith("http")) { el.target = "_blank"; el.rel = "noopener noreferrer"; } }
    else { el.type = "button"; el.onclick = onclick; }
    return el;
  };
  const otra = boton("Reservar otro turno", "soft", () => location.replace("/"));
  const wa = (texto) => boton("Escribinos por WhatsApp", "wa", null, waLink(texto));

  mostrar("Verificando tu pago…", "Un momento, estamos confirmando con Mercado Pago.");
  let st = { estado: "desconocido" };
  for (let i = 0; i < 10; i++) {
    try {
      const r = await fetch("/api/turnos?ref=" + encodeURIComponent(ref) + (paymentId ? "&payment_id=" + encodeURIComponent(paymentId) : ""), { cache: "no-store" });
      st = await r.json();
    } catch { /* se reintenta */ }
    if (st.estado !== "pendiente_pago" || fallo) break; // el aviso de Mercado Pago puede demorar unos segundos
    await new Promise((ok) => setTimeout(ok, 3000));
  }

  const cuando = st.date ? `${DN[dowOf(st.date)]} ${parseKey(st.date).d} de ${MN[parseKey(st.date).m - 1]} a las ${st.time} hs` : "";
  const resumen = `${st.firstName}, tu turno de ${st.service} es el ${cuando}.`;

  if (st.estado === "confirmado") {
    const svcCfg = cfg.services.find((x) => x.n === st.service);
    $("r-titulo").textContent = "✅ ¡Turno confirmado!";
    $("r-texto").textContent = `${resumen} Recibimos tu seña de ${money(st.amount)}.`;
    $("r-acciones").replaceChildren(
      boton("📅 Agregar recordatorio al calendario", "cal", null, calUrl(st.date, st.time, st.service, svcCfg?.min || 60)),
      boton("Avisar por WhatsApp", "wa", null, waLink(`Hola! Reservé turno de ${st.service} para el ${cuando}. Ya pagué la seña. ¡Gracias!`)),
      otra
    );
  } else if (st.estado === "pendiente_pago") {
    const url = st.payUrl && urlMp(st.payUrl);
    const hasta = st.holdUntil ? new Date(st.holdUntil).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit", timeZone: TZ }) : "";
    mostrar(
      fallo ? "El pago no se completó" : "Todavía no vemos tu pago",
      `${resumen} Para confirmarlo falta la seña de ${money(st.amount)}.${hasta ? " Te guardamos el horario hasta las " + hasta + "." : ""}`,
      url && boton("Pagar seña · " + money(st.amount), "", null, url),
      wa(`Hola! Tengo un turno de ${st.service} para el ${cuando} y no veo confirmado el pago de la seña.`),
      otra
    );
  } else if (st.estado === "revision") {
    mostrar("Recibimos tu pago", `${resumen} Lo estamos revisando y te escribimos por WhatsApp para confirmarlo.`, wa(`Hola! Pagué la seña de mi turno de ${st.service} del ${cuando}.`), otra);
  } else if (st.estado === "vencido") {
    mostrar("Se terminó el tiempo para pagar", "Liberamos ese horario para otras personas. Si ya pagaste, escribinos por WhatsApp y lo resolvemos. Si no, podés reservar de nuevo.", wa("Hola! Pagué la seña pero mi turno figura vencido."), otra);
  } else {
    mostrar("No encontramos esa reserva", "Revisá el enlace o reservá de nuevo.", wa("Hola! Tengo una consulta sobre mi turno."), otra);
  }
  window.scrollTo(0, 0);
}
