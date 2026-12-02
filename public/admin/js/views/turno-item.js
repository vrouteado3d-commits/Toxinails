import { h, chip, senaChip } from "../ui.js";

// Una fila de turno (se toca para abrir la ventana del turno)
export function turnoItem(t, onOpen, { showDay = false } = {}) {
  if (t.status === "bloqueado") {
    return h("li", {}, h("button", { class: "item item--bloq", type: "button", onclick: () => onOpen(t) },
      h("span", { class: "hora", text: t.time }),
      h("span", { class: "quien" }, h("b", { text: "Horario bloqueado" })),
      h("span", { class: "der" }, chip("bloqueado"))
    ));
  }
  return h("li", {}, h("button", { class: "item", type: "button", onclick: () => onOpen(t) },
    h("span", { class: "hora", text: t.time }),
    h("span", { class: "quien" }, h("b", { text: t.name }), h("small", { text: t.service })),
    h("span", { class: "der" }, chip(t.status), senaChip(t))
  ));
}
