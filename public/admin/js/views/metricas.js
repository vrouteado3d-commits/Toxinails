import { api } from "../api.js";
import { h, emptyState, pesos, pctText } from "../ui.js";

let dias = 30;

const tile = (valor, etiqueta, nota) => h("div", { class: "tile" }, h("b", { text: valor }), h("span", { text: etiqueta }), nota ? h("small", { text: nota }) : null);

// Barras con CSS: el ancho se asigna por CSSOM (permitido por la política de seguridad del sitio)
function barras(filas, fmt = (v) => String(v)) {
  const max = Math.max(1, ...filas.map((f) => f.valor));
  return h("ul", { class: "bars" }, filas.map((f) => {
    const span = h("span", {});
    span.style.setProperty("--w", Math.round((f.valor / max) * 100) + "%");
    return h("li", {}, h("span", { class: "lbl", text: f.etiqueta }), h("span", { class: "bar", role: "presentation" }, span), h("span", { class: "val", text: fmt(f.valor) }));
  }));
}

export async function render(root, ctx) {
  const { metricas: m } = await api.metricas(dias);

  const seg = h("div", { class: "seg", role: "group", "aria-label": "Período" },
    [30, 90].map((d) => h("button", { type: "button", "aria-pressed": String(dias === d), text: `${d} días`, onclick: () => { dias = d; ctx.refresh(); } }))
  );

  const vacio = m.turnos === 0 && m.cancelado === 0;
  root.replaceChildren(
    h("div", { class: "row-head" }, h("h1", { text: "Métricas" }), seg),
    h("p", { class: "lead", text: `Lo que pasó en los últimos ${m.dias} días. Los ingresos cuentan solo los turnos marcados como “Asistió”.` }),
    h("div", { class: "tiles" },
      tile(pesos(m.ingresos), "ingresos estimados", m.asistio ? `ticket promedio ${pesos(m.ticketPromedio)}` : null),
      tile(String(m.turnos), "turnos", `${m.asistio} atendidos`),
      tile(pctText(m.tasaNoShow), "no vinieron", `${m.noVino} de ${m.asistio + m.noVino} que debían venir`),
      tile(pctText(m.tasaCancelacion), "cancelados", `${m.cancelado} turnos`)
    ),
    ...(m.sinEstado ? [h("p", { class: "lead", text: `Tenés ${m.sinEstado} turno${m.sinEstado > 1 ? "s" : ""} sin marcar si vino o no. Marcarlos mantiene las métricas al día.` })] : []),
    vacio ? emptyState("Todavía no hay turnos en este período.") :
    h("div", { class: "cols" },
      h("section", { class: "card" }, h("h2", { text: "Servicios más pedidos" }),
        m.porServicio.length ? barras(m.porServicio.map((s) => ({ etiqueta: s.servicio, valor: s.n })), (v) => v + (v === 1 ? " turno" : " turnos")) : h("p", { class: "sub", text: "Se completa cuando marcás turnos como “Asistió”." })),
      h("section", { class: "card" }, h("h2", { text: "Ingresos por servicio" }),
        m.porServicio.length ? barras(m.porServicio.map((s) => ({ etiqueta: s.servicio, valor: s.ingresos })), pesos) : h("p", { class: "sub", text: "Se completa cuando marcás turnos como “Asistió”." })),
      h("section", { class: "card" }, h("h2", { text: "Días con más turnos" }), barras(m.porDia.map((d) => ({ etiqueta: d.dia, valor: d.n })))),
      h("section", { class: "card" }, h("h2", { text: "Horarios más pedidos" }), barras(m.porHora.map((x) => ({ etiqueta: x.hora + " hs", valor: x.n })))),
      h("section", { class: "card" }, h("h2", { text: "Clientas" }),
        h("div", { class: "tiles" }, tile(String(m.clientas.nuevas), "nuevas"), tile(String(m.clientas.recurrentes), "recurrentes"))),
      h("section", { class: "card" }, h("h2", { text: "Agenda de los próximos días" }),
        h("div", { class: "tiles" }, tile(pctText(m.ocupacionProxima.pct), "ocupación", `${m.ocupacionProxima.ocupados} de ${m.ocupacionProxima.cupos} horarios`)))
    )
  );
}
