import { STATUS_LABEL } from "../../../shared/rules.mjs";
import { api } from "../api.js";
import { h, emptyState, fechaCorta, fechaLarga, openDialog, toast, chip } from "../ui.js";
import { mensajes, waUrl } from "../messages.js";

let filtro = "todas";
let busqueda = "";

export async function render(root, ctx) {
  const { clientas } = await api.clientas();
  const cfg = (await api.getConfig()).config;

  const lista = h("ul", { class: "list" });
  const dibujar = () => {
    const q = busqueda.trim().toLowerCase();
    const filas = clientas.filter(
      (c) => (filtro === "todas" || c.recontact) && (!q || c.name.toLowerCase().includes(q) || c.phone.replace(/\D/g, "").includes(q.replace(/\D/g, "") || "§"))
    );
    lista.replaceChildren(
      ...(filas.length
        ? filas.map((c) =>
            h("li", {}, h("button", { class: "item", type: "button", onclick: () => ficha(c, cfg, ctx) },
              h("span", { class: "hora", text: (c.name[0] || "").toUpperCase() }),
              h("span", { class: "quien" }, h("b", { text: c.name }),
                h("small", { text: c.upcoming ? `Próximo: ${fechaCorta(c.upcoming.date)} ${c.upcoming.time}` : c.last ? `Última vez: ${fechaCorta(c.last.date)}` : "Sin visitas todavía" })),
              h("span", { class: "der" },
                c.recontact ? h("span", { class: "chip chip--pendiente", text: "Escribirle" }) : null,
                c.noShows ? h("span", { class: "chip chip--no_vino", text: c.noShows + (c.noShows === 1 ? " falta" : " faltas") }) : null,
                h("span", { class: "chip chip--sena", text: c.visits + (c.visits === 1 ? " visita" : " visitas") })
              )
            ))
          )
        : [h("li", {}, emptyState(clientas.length ? "No hay clientas con ese filtro." : "Cuando lleguen las primeras reservas, las clientas aparecen acá."))])
    );
  };

  const buscar = h("input", { type: "search", placeholder: "Buscar por nombre o teléfono", "aria-label": "Buscar clienta", value: busqueda, oninput: (e) => { busqueda = e.target.value; dibujar(); } });
  const seg = h("div", { class: "seg", role: "group", "aria-label": "Filtro" });
  const pintarSeg = () => seg.replaceChildren(
    ...[["todas", "Todas"], ["recontactar", "Para escribirles"]].map(([k, txt]) =>
      h("button", { type: "button", "aria-pressed": String(filtro === k), text: txt, onclick: () => { filtro = k; pintarSeg(); dibujar(); } })
    )
  );
  pintarSeg();
  dibujar();

  root.replaceChildren(
    h("h1", { text: "Clientas" }),
    h("p", { class: "lead", text: "Historial de los últimos 6 meses, armado con los turnos de cada número de WhatsApp." }),
    h("div", { class: "form-grid" }, buscar, seg),
    h("div", { class: "section" }, lista)
  );
}

function ficha(c, cfg, ctx) {
  openDialog(c.name, (close) => {
    const notas = h("textarea", { id: "c-notas", maxlength: "500", placeholder: "Gustos, alergias, diseños que le gustan…" });
    notas.value = c.notes || "";
    const guardar = h("button", {
      class: "btn btn--primary btn--sm", type: "button", text: "Guardar nota",
      onclick: async () => {
        try { await api.nota(c.key, notas.value); toast("Nota guardada"); c.notes = notas.value; }
        catch (e) { toast(e.message, true); }
      },
    });
    const href = waUrl(c.phone, c.recontact ? mensajes.retoque(c, cfg.salon) : `Hola ${c.name.split(" ")[0]}! `);
    return h("div", { class: "dlg-inner" },
      h("dl", { class: "facts" },
        h("dt", { text: "WhatsApp" }), h("dd", { text: c.phone }),
        h("dt", { text: "Visitas" }), h("dd", { text: String(c.visits) }),
        h("dt", { text: "Faltas" }), h("dd", { text: String(c.noShows) }),
        c.upcoming ? [h("dt", { text: "Próximo" }), h("dd", { text: `${fechaLarga(c.upcoming.date)} · ${c.upcoming.time} hs` })] : null
      ),
      href ? h("a", { class: "btn btn--wa", href, target: "_blank", rel: "noopener noreferrer", text: c.recontact ? "Escribirle para un retoque" : "Escribirle por WhatsApp" }) : null,
      h("section", {}, h("h3", { text: "Notas" }), h("label", { class: "field" }, h("span", { class: "vh", text: "Notas de la clienta" }), notas), h("div", { class: "btn-row" }, guardar)),
      h("section", {}, h("h3", { text: "Historial" }),
        h("ul", { class: "list" }, c.history.map((x) =>
          h("li", {}, h("div", { class: "item" },
            h("span", { class: "hora", text: x.time }),
            h("span", { class: "quien" }, h("b", { text: x.service }), h("small", { text: fechaCorta(x.date) })),
            h("span", { class: "der" }, chip(x.status))
          ))
        ))
      )
    );
  });
}
