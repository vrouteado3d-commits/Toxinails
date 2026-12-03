import { api } from "../api.js";
import { h, emptyState, pesos, pctText, fechaLarga, toast } from "../ui.js";
import { turnoItem } from "./turno-item.js";
import { openTurno } from "./turno-dialog.js";
import { mensajes, waUrl } from "../messages.js";
import { money } from "../../../shared/rules.mjs";

const tile = (valor, etiqueta, nota, alerta) =>
  h("div", { class: "tile" + (alerta ? " tile--alert" : "") }, h("b", { text: valor }), h("span", { text: etiqueta }), nota ? h("small", { text: nota }) : null);

export async function render(root, ctx) {
  const r = await api.resumen();
  const cfg = (await api.getConfig()).config;
  const m = r.metricas;
  const reload = () => ctx.refresh();
  const abrir = (t) => openTurno(t, { cfg, onChange: reload });

  const hora = new Date().getHours();
  const saludo = hora < 12 ? "Buen día" : hora < 20 ? "Buenas tardes" : "Buenas noches";

  const tiles = h("div", { class: "tiles" },
    tile(String(r.turnosHoy.filter((t) => t.status !== "bloqueado" && t.status !== "cancelado").length), "turnos hoy", `${r.proximos7} en los próximos 7 días`),
    tile(String(r.porConfirmar), "por confirmar", "turnos pendientes", r.porConfirmar > 0),
    r.sena
      ? tile(String(r.sena.n), "señas pendientes", r.sena.n ? money(r.sena.monto) + " por cobrar" : "todo al día", r.sena.n > 0)
      : tile(pctText(m.ocupacionProxima.pct), "ocupación", "próximos días reservables"),
    tile(pctText(m.tasaNoShow), "no vinieron", `últimos ${m.dias} días`)
  );

  const hoyItems = r.turnosHoy.filter((t) => t.status !== "cancelado");
  const hoy = h("section", { class: "section" },
    h("div", { class: "row-head" }, h("h2", { text: "Hoy · " + fechaLarga(r.hoy) }), h("a", { href: "#/agenda", class: "btn btn--ghost btn--sm", text: "Ver agenda" })),
    hoyItems.length
      ? h("ul", { class: "list" }, hoyItems.map((t) => turnoItem(t, abrir)))
      : emptyState("No tenés turnos para hoy.", h("a", { href: "#/agenda", class: "btn btn--primary btn--sm", text: "Agendar un turno" }))
  );

  // Turnos confirmados de mañana: el aviso por correo llega acá. Un toque abre WhatsApp con el recordatorio armado.
  const manana = r.manana?.turnos || [];
  const recordados = new Set(manana.filter((t) => t.reminderAt).map((t) => t.id));
  const tarjetaManana = manana.length
    ? h("section", { class: "section" },
        h("div", { class: "row-head" }, h("h2", { text: "Recordar los turnos de mañana" }), h("a", { href: "#/agenda", class: "btn btn--ghost btn--sm", text: "Ver agenda" })),
        h("p", { class: "lead", text: `${fechaLarga(r.manana.date)} · ${manana.length} turno${manana.length === 1 ? "" : "s"} confirmado${manana.length === 1 ? "" : "s"}.` }),
        h("ul", { class: "list" }, manana.map((t) => {
          const href = waUrl(t.phone, mensajes.recordatorio(t, cfg.salon));
          const estado = h("small", { text: `${t.service} · ${t.phone}` });
          const marca = () => { estado.textContent = `${t.service} · recordatorio enviado`; };
          if (recordados.has(t.id)) marca();
          return h("li", {}, h("div", { class: "item" },
            h("span", { class: "hora", text: t.time }),
            h("span", { class: "quien" }, h("b", { text: t.name }), estado),
            href ? h("a", { class: "btn btn--wa btn--sm", href, target: "_blank", rel: "noopener noreferrer", text: recordados.has(t.id) ? "Recordar otra vez" : "Recordar",
              onclick: () => { api.turno(t.id, "recordado").then(marca).catch(() => {}); } }) : null
          ));
        }))
      )
    : null;

  const mes = h("section", { class: "section" },
    h("div", { class: "row-head" }, h("h2", { text: `Últimos ${m.dias} días` }), h("a", { href: "#/metricas", class: "btn btn--ghost btn--sm", text: "Ver métricas" })),
    h("div", { class: "tiles" },
      tile(String(m.turnos), "turnos", `${m.asistio} atendidos`),
      tile(pesos(m.ingresos), "ingresos estimados", "turnos con “Asistió”"),
      tile(String(m.clientas.nuevas), "clientas nuevas", `${m.clientas.recurrentes} recurrentes`),
      tile(pctText(m.ocupacionProxima.pct), "ocupación próxima", `${m.ocupacionProxima.ocupados} de ${m.ocupacionProxima.cupos} horarios`)
    )
  );

  const recontactar = r.recontactar.length
    ? h("section", { class: "section" },
        h("div", { class: "row-head" }, h("h2", { text: "Para escribirles" }), h("a", { href: "#/clientas", class: "btn btn--ghost btn--sm", text: "Ver clientas" })),
        h("p", { class: "lead", text: "Hace más de 3 semanas que no vienen y no tienen turno. Es buen momento para ofrecerles un retoque." }),
        h("ul", { class: "list" }, r.recontactar.map((c) => {
          const href = waUrl(c.phone, mensajes.retoque(c, cfg.salon));
          return h("li", {}, h("div", { class: "item" },
            h("span", { class: "hora", text: (c.name[0] || "").toUpperCase() }),
            h("span", { class: "quien" }, h("b", { text: c.name }), h("small", { text: `Último: ${c.last.service} · ${fechaLarga(c.last.date)}` })),
            href ? h("a", { class: "btn btn--wa btn--sm", href, target: "_blank", rel: "noopener noreferrer", text: "Escribirle" }) : null
          ));
        }))
      )
    : null;

  // Pagos de seña que no encajan con ningún turno (horario ocupado, turno cancelado): hay que devolverlos
  const motivo = { horario_ocupado: "el horario ya lo había tomado otra persona", turno_cancelado: "el turno estaba cancelado", sin_turno: "no encontramos el turno" };
  const huerfanos = (r.pagosSinTurno || []).length
    ? h("section", { class: "section" },
        h("h2", { text: "Pagos para devolver" }),
        h("p", { class: "lead", text: "Mercado Pago cobró estas señas pero no pudimos confirmar el turno. Devolvé el dinero desde tu cuenta de Mercado Pago y después descartá el aviso." }),
        h("ul", { class: "list" }, r.pagosSinTurno.map((p) => {
          const descartar = h("button", { class: "btn btn--ghost btn--sm", type: "button", text: "Ya lo devolví", onclick: async () => {
            descartar.disabled = true;
            try { await api.descartarPago(p.paymentId); toast("Aviso descartado"); reload(); } catch (e) { toast(e.message, true); descartar.disabled = false; }
          } });
          return h("li", {}, h("div", { class: "item" },
            h("span", { class: "quien" },
              h("b", { text: `${money(p.amount)}${p.name ? " · " + p.name : ""}` }),
              h("small", { text: `Operación ${p.paymentId} · ${p.service ? p.service + " · " : ""}${motivo[p.reason] || motivo.sin_turno}` })),
            descartar
          ));
        }))
      )
    : null;

  root.replaceChildren(
    h("h1", { text: saludo }),
    h("p", { class: "lead", text: "Esto es lo que pasa en " + r.salon + " hoy." }),
    ...[huerfanos, tiles, tarjetaManana, hoy, mes, recontactar].filter(Boolean)
  );
}
