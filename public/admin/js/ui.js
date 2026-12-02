// Piezas de interfaz compartidas. Todo el texto entra como textContent (nunca innerHTML): los datos de las clientas no pueden inyectar código.
import { STATUS_LABEL, parseKey, dowOf, isSlotOpen, timesForDow, slotId } from "../../shared/rules.mjs";

export const DN = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];
export const MN = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "text") el.textContent = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "value" || k === "checked" || k === "disabled" || k === "selected") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
}

export const fechaCorta = (key) => {
  const { d, m } = parseKey(key);
  return `${DN[dowOf(key)]} ${d} ${MN[m - 1]}`;
};
export const fechaLarga = (key) => {
  const { d, m } = parseKey(key);
  return `${DN[dowOf(key)]} ${d} de ${MN[m - 1]}`;
};

export const chip = (status) => h("span", { class: "chip chip--" + status, text: STATUS_LABEL[status] || status });
export const senaChip = (t) => {
  const d = t.deposit;
  if (!d?.required) return null;
  if (d.review) return h("span", { class: "chip chip--sena-rev", text: "Revisar pago" });
  if (d.paid) return h("span", { class: "chip chip--sena-ok", text: d.method === "mercadopago" ? "Seña pagada (MP)" : "Seña recibida" });
  return h("span", { class: "chip chip--sena", text: d.method === "mercadopago" ? "Esperando pago" : "Seña pendiente" });
};

let toastTimer;
export function toast(msg, error = false) {
  document.querySelector(".toast")?.remove();
  const t = h("div", { class: "toast" + (error ? " toast--error" : ""), role: "status", text: msg });
  document.body.append(t);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.remove(), error ? 5000 : 2800);
}

// Ventana modal con <dialog>: el foco queda adentro y Esc cierra.
export function openDialog(title, build) {
  const dlg = h("dialog", { "aria-labelledby": "dlg-title" });
  const close = () => { dlg.close(); dlg.remove(); };
  const body = h("div", { class: "dlg" },
    h("div", { class: "dlg-head" },
      h("h2", { id: "dlg-title", text: title }),
      h("button", { class: "btn btn--ghost close", type: "button", "aria-label": "Cerrar", text: "×", onclick: close })
    ),
    build(close)
  );
  dlg.append(body);
  dlg.addEventListener("click", (e) => { if (e.target === dlg) close(); });
  dlg.addEventListener("cancel", () => setTimeout(() => dlg.remove()));
  document.body.append(dlg);
  dlg.showModal();
  return close;
}

export function emptyState(text, action) {
  return h("div", { class: "empty" }, h("p", { text }), action);
}

// Horarios libres (y reservables) de un día, según los turnos ya cargados
export function freeTimes(cfg, turnos, day) {
  const ocupados = new Set(turnos.map((t) => t.id));
  return timesForDow(cfg, dowOf(day)).filter((t) => !ocupados.has(slotId(day, t)) && isSlotOpen(cfg, day, t));
}

export const pesos = (n) => "$" + Math.round(n).toLocaleString("es-AR");
export const pctText = (n) => (n == null ? "—" : n + "%");
