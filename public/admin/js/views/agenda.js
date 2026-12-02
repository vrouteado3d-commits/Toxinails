import { bookableDays, timesForDow, dowOf, slotId, parseKey } from "../../../shared/rules.mjs";
import { api } from "../api.js";
import { h, DN, MN, emptyState, freeTimes, fechaLarga, openDialog, toast } from "../ui.js";
import { turnoItem } from "./turno-item.js";
import { openTurno } from "./turno-dialog.js";

let selected = null; // el día elegido se recuerda al volver a la agenda

export async function render(root, ctx) {
  const { turnos, config: cfg, hoy } = await api.agenda();
  const dias = bookableDays(cfg);
  if (!selected || !dias.includes(selected)) selected = dias[0];

  const reload = () => ctx.refresh();
  const abrir = (t) => openTurno(t, { cfg, onChange: reload });

  const strip = h("div", { class: "daystrip", role: "group", "aria-label": "Días" },
    dias.map((d) => {
      const { d: n, m } = parseKey(d);
      const cant = turnos.filter((t) => t.date === d && t.status !== "bloqueado").length;
      return h("button", {
        class: "day", type: "button", "aria-pressed": String(d === selected),
        onclick: () => { selected = d; ctx.refresh(false); },
      }, h("small", { text: d === hoy ? "Hoy" : DN[dowOf(d)] }), h("b", { text: String(n) }), h("small", { text: MN[m - 1] }), cant ? h("span", { class: "n", text: cant + (cant === 1 ? " turno" : " turnos") }) : null);
    })
  );

  const del = turnos.filter((t) => t.date === selected);
  const filas = timesForDow(cfg, dowOf(selected)).map((hora) => {
    const t = del.find((x) => x.id === slotId(selected, hora));
    if (t) return turnoItem(t, abrir);
    if (!freeTimes(cfg, turnos, selected).includes(hora)) return null; // horario que ya pasó
    return h("li", {}, h("div", { class: "item item--libre" },
      h("span", { class: "hora", text: hora }),
      h("span", { class: "quien" }, h("small", { text: "Libre" })),
      h("span", { class: "der" },
        h("button", { class: "btn btn--primary btn--sm", type: "button", text: "Agendar", onclick: () => nuevoTurno(cfg, selected, hora, reload) }),
        h("button", { class: "btn btn--ghost btn--sm", type: "button", text: "Bloquear", onclick: () => bloquear(selected, hora, reload) })
      )
    ));
  }).filter(Boolean);

  root.replaceChildren(
    h("h1", { text: "Agenda" }),
    h("p", { class: "lead", text: "Tocá un turno para cambiarlo, avisarle a la clienta o cobrar la seña." }),
    strip,
    h("h2", { class: "sr", text: fechaLarga(selected) }),
    filas.length ? h("ul", { class: "list" }, filas) : emptyState("No quedan horarios para este día.")
  );
}

async function bloquear(date, time, onDone) {
  try {
    await api.turnoNuevo({ bloquear: true, date, time });
    toast("Horario bloqueado");
    onDone();
  } catch (e) { toast(e.message, true); }
}

// Cargar un turno a mano (clienta que escribió por WhatsApp o vino sin reservar)
function nuevoTurno(cfg, date, time, onDone) {
  openDialog("Agendar turno", (close) => {
    const svc = h("select", { id: "n-svc" }, cfg.services.map((s) => h("option", { value: s.n, text: s.n })));
    const name = h("input", { id: "n-name", autocomplete: "off", maxlength: "60" });
    const phone = h("input", { id: "n-phone", inputmode: "tel", maxlength: "20", placeholder: "Ej: 2944 123456" });
    const err = h("div", { class: "err", role: "alert" });
    const go = h("button", {
      class: "btn btn--primary", type: "button", text: "Guardar turno",
      onclick: async () => {
        go.disabled = true; err.textContent = "";
        try {
          await api.turnoNuevo({ service: svc.value, name: name.value, phone: phone.value, date, time });
          toast("Turno guardado");
          close(); onDone();
        } catch (e) { err.textContent = e.message; go.disabled = false; }
      },
    });
    return h("div", { class: "dlg-inner" },
      h("p", { text: `${fechaLarga(date)} a las ${time} hs` }),
      h("label", { class: "field" }, h("span", { text: "Servicio" }), svc),
      h("label", { class: "field" }, h("span", { text: "Nombre" }), name),
      h("label", { class: "field" }, h("span", { text: "WhatsApp" }), phone),
      err, go
    );
  });
}
