// Ventana de un turno: seña, estado, avisos por WhatsApp, reprogramar y cancelar.
import { STATUS_LABEL, bookableDays, money } from "../../../shared/rules.mjs";
import { api } from "../api.js";
import { h, openDialog, toast, chip, senaChip, fechaLarga, fechaCorta, freeTimes } from "../ui.js";
import { mensajes, waUrl } from "../messages.js";

const waBtn = (label, phone, text, onclick) => {
  const href = waUrl(phone, text);
  return href ? h("a", { class: "btn btn--wa btn--sm", href, target: "_blank", rel: "noopener noreferrer", text: label, ...(onclick ? { onclick } : {}) }) : null;
};

export function openTurno(t, { cfg, onChange }) {
  if (t.status === "bloqueado") {
    return openDialog("Horario bloqueado", (close) => [
      h("p", { text: `${fechaLarga(t.date)} a las ${t.time} hs no se puede reservar.` }),
      h("button", { class: "btn btn--primary", type: "button", text: "Liberar horario", onclick: () => run(api.turno(t.id, "cancelar"), "Horario liberado", close, onChange) }),
    ]);
  }

  return openDialog(t.name, (close) => {
    const salon = cfg.salon;
    const send = (p, msg) => run(p, msg, close, onChange);

    const facts = h("dl", { class: "facts" },
      h("dt", { text: "Día" }), h("dd", { text: `${fechaLarga(t.date)} · ${t.time} hs` }),
      h("dt", { text: "Servicio" }), h("dd", { text: t.service + (t.price ? " · " + money(t.price) : "") }),
      h("dt", { text: "WhatsApp" }), h("dd", { text: t.phone }),
      t.reminderAt ? h("dt", { text: "Recordatorio" }) : null, t.reminderAt ? h("dd", { text: "enviado " + new Date(t.reminderAt).toLocaleString("es-AR", { day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "America/Argentina/Buenos_Aires" }) }) : null
    );
    const chips = h("div", { class: "btn-row" }, chip(t.status), senaChip(t));

    // Seña
    const dep = t.deposit;
    const mp = dep?.method === "mercadopago";
    const hora = (ms) => new Date(ms).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Argentina/Buenos_Aires" });
    const esperandoMp = mp && dep?.required && !dep.paid;
    let sena = null;
    if (dep?.required) {
      const estado = dep.paid
        ? mp ? `pagada con Mercado Pago${dep.paymentId ? " · operación " + dep.paymentId : ""}` : "recibida"
        : mp ? `esperando el pago${dep.holdUntil ? " · se libera el horario a las " + hora(dep.holdUntil) : ""}` : "todavía no llegó";
      sena = h("div", { class: "sena-box" },
        h("span", {}, h("b", { text: "Seña " + money(dep.amount) }), " · ", estado),
        // Con Mercado Pago la seña se confirma sola: el botón manual queda como salida de emergencia
        dep.paid && mp ? null : h("button", {
          class: "btn btn--sm " + (dep.paid ? "btn--ghost" : esperandoMp ? "btn--ghost" : "btn--primary"), type: "button",
          text: dep.paid ? "Deshacer" : esperandoMp ? "Ya me pagó por otro medio" : "Marcar como recibida",
          onclick: () => send(api.turno(t.id, "sena", { paid: !dep.paid }), dep.paid ? "Seña desmarcada" : "Seña recibida · turno confirmado"),
        })
      );
    }
    // Pagos que no cerraron bien: se muestran aparte para no pasarlos por alto
    let revision = null;
    if (dep?.review) {
      const r = dep.review;
      revision = h("div", { class: "alert", role: "alert" },
        h("b", { text: "Revisá este pago" }),
        h("p", { text: r.reason === "monto"
          ? `Mercado Pago acreditó ${money(r.paid)} pero la seña era de ${money(r.expected)}. No confirmamos el turno solo. Si te sirve, marcá la seña como recibida; si no, devolvé el pago desde Mercado Pago (operación ${r.paymentId}).`
          : `El pago ${r.paymentId} fue devuelto o contracargado, así que la seña ya no figura como cobrada.` })
      );
    }

    // Estado
    const estados = h("div", { class: "btn-row" },
      ["pendiente", "confirmado", "asistio", "no_vino"].map((e) =>
        h("button", {
          class: "btn btn--sm " + (t.status === e ? "" : "btn--ghost"), type: "button", "aria-pressed": String(t.status === e),
          text: STATUS_LABEL[e], disabled: t.status === e,
          onclick: () => send(api.turno(t.id, "estado", { estado: e }), "Estado: " + STATUS_LABEL[e]),
        })
      )
    );

    // WhatsApp
    const wa = h("div", { class: "btn-row" },
      waBtn("Recordatorio", t.phone, mensajes.recordatorio(t, salon), () => { api.turno(t.id, "recordado").catch(() => {}); }),
      waBtn("Confirmar turno", t.phone, mensajes.confirmacion(t, salon)),
      esperandoMp && dep.payUrl ? waBtn("Reenviar link de pago", t.phone, mensajes.pago(t, dep.payUrl)) : null,
      dep?.required && !dep.paid && !mp ? waBtn("Pedir la seña", t.phone, mensajes.sena(t, cfg)) : null,
      t.status === "no_vino" ? waBtn("Ofrecer otro día", t.phone, mensajes.noVino(t)) : null
    );

    // Reprogramar
    const rep = h("div", {});
    const showRep = h("button", { class: "btn btn--ghost", type: "button", text: "Reprogramar", disabled: esperandoMp, onclick: () => openReprogramar(rep, t, cfg, close, onChange) });
    rep.append(showRep);
    if (esperandoMp) rep.append(h("p", { class: "sub", text: "Se puede reprogramar cuando la seña esté paga." }));

    // Cancelar (con confirmación en dos pasos)
    const cancelBox = h("div", {});
    const cancelBtn = h("button", {
      class: "btn btn--danger", type: "button", text: "Cancelar turno",
      onclick: () => {
        cancelBox.replaceChildren(
          h("p", { text: "¿Cancelar este turno? El horario queda libre para otra clienta." }),
          h("div", { class: "btn-row" },
            h("button", { class: "btn btn--danger", type: "button", text: "Sí, cancelar", onclick: () => send(api.turno(t.id, "cancelar"), "Turno cancelado") }),
            h("button", { class: "btn btn--ghost", type: "button", text: "No, volver", onclick: () => cancelBox.replaceChildren(cancelBtn) })
          )
        );
      },
    });
    cancelBox.append(cancelBtn);

    return h("div", { class: "dlg-inner" },
      facts, chips, sena, revision,
      h("section", {}, h("h3", { text: "Estado del turno" }), estados),
      h("section", {}, h("h3", { text: "Avisar por WhatsApp" }), wa),
      rep, cancelBox
    );
  });
}

function openReprogramar(box, t, cfg, close, onChange) {
  box.replaceChildren(h("p", { class: "sub", text: "Buscando horarios libres…" }));
  api.agenda().then(({ turnos, config }) => {
    const dias = bookableDays(config).filter((d) => freeTimes(config, turnos, d).length);
    if (!dias.length) return box.replaceChildren(h("p", { text: "No hay horarios libres para mover este turno." }));

    const daySel = h("select", { id: "rep-dia" }, dias.map((d) => h("option", { value: d, text: fechaCorta(d) })));
    const timeSel = h("select", { id: "rep-hora" });
    const fillTimes = () => timeSel.replaceChildren(...freeTimes(config, turnos, daySel.value).map((x) => h("option", { value: x, text: x + " hs" })));
    daySel.addEventListener("change", fillTimes);
    fillTimes();

    const ok = h("button", {
      class: "btn btn--primary", type: "button", text: "Mover turno",
      onclick: async () => {
        ok.disabled = true;
        try {
          const r = await api.turno(t.id, "reprogramar", { date: daySel.value, time: timeSel.value });
          toast("Turno movido");
          onChange();
          const href = waUrl(t.phone, mensajes.reprogramado(r.turno, cfg.salon));
          box.replaceChildren(
            h("p", { text: `Listo: ahora es el ${fechaLarga(r.turno.date)} a las ${r.turno.time} hs.` }),
            h("div", { class: "btn-row" },
              href ? h("a", { class: "btn btn--wa", href, target: "_blank", rel: "noopener noreferrer", text: "Avisarle por WhatsApp" }) : null,
              h("button", { class: "btn btn--ghost", type: "button", text: "Cerrar", onclick: close })
            )
          );
        } catch (e) {
          toast(e.message, true);
          ok.disabled = false;
        }
      },
    });
    box.replaceChildren(
      h("h3", { text: "Mover a otro horario" }),
      h("div", { class: "form-grid two" },
        h("label", { class: "field" }, h("span", { text: "Día" }), daySel),
        h("label", { class: "field" }, h("span", { text: "Hora" }), timeSel)
      ),
      h("div", { class: "btn-row" }, ok)
    );
  }).catch((e) => box.replaceChildren(h("p", { class: "err", text: e.message })));
}

async function run(promise, okMsg, close, onChange) {
  try {
    await promise;
    toast(okMsg);
    close();
    onChange();
  } catch (e) {
    toast(e.message, true);
  }
}
