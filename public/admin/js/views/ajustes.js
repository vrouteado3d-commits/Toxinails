import { DEFAULT_CONFIG, depositAmount, money } from "../../../shared/rules.mjs";
import { api } from "../api.js";
import { h, toast } from "../ui.js";

const DIAS = [["1", "Lun"], ["2", "Mar"], ["3", "Mié"], ["4", "Jue"], ["5", "Vie"], ["6", "Sáb"], ["0", "Dom"]];

const MP_AVISOS = {
  ok: ["Cuenta de Mercado Pago conectada. Ahora tildá la seña y tocá Guardar cambios", false],
  cancelado: ["Cancelaste la conexión con Mercado Pago", true],
  estado: ["El enlace de conexión venció. Probá de nuevo", true],
  error: ["No pudimos conectar Mercado Pago. Probá de nuevo", true],
};
// Solo se viaja a Mercado Pago (nunca a otro sitio, aunque la respuesta dijera otra cosa)
const urlAuthMp = (u) => { try { return /^auth\.mercadopago\.com(\.ar)?$/.test(new URL(u).hostname) ? u : null; } catch { return null; } };

export async function render(root, ctx) {
  const { config: cfg, mp, mail } = await api.getConfig();
  // Mensaje al volver de Mercado Pago después de conectar la cuenta
  const volvio = new URLSearchParams(location.search).get("mp");
  if (volvio && MP_AVISOS[volvio]) {
    toast(...MP_AVISOS[volvio]);
    history.replaceState(null, "", location.pathname + location.hash);
  }
  const draft = structuredClone(cfg);

  // ---------- Servicios y precios ----------
  const tabla = h("div", { class: "svc-table" });
  let refreshers = []; // funciones que recalculan la seña sugerida de cada fila (fuera de los datos, que se guardan)
  const pintarServicios = () => {
    refreshers = [];
    tabla.replaceChildren(
      ...draft.services.map((s, i) => {
        const sug = h("p", { class: "sug" });
        const actualizarSug = () => {
          const monto = depositAmount({ deposit: draft.deposit }, s.price);
          sug.textContent = !draft.deposit.enabled ? "" : s.price > 0 ? `Seña sugerida: ${money(monto)} (${draft.deposit.percent}%)` : "Cargá un precio para sugerir la seña.";
        };
        actualizarSug();
        refreshers.push(actualizarSug);
        return h("div", { class: "svc-row" },
          h("label", { class: "field" }, h("span", { text: "Trabajo" }), h("input", { value: s.n, maxlength: "50", oninput: (e) => (s.n = e.target.value) })),
          h("label", { class: "field" }, h("span", { text: "Minutos" }), h("input", { type: "number", inputmode: "numeric", min: "15", max: "480", step: "5", value: s.min, oninput: (e) => (s.min = Number(e.target.value)) })),
          h("label", { class: "field" }, h("span", { text: "Precio ($)" }), h("input", { type: "number", inputmode: "numeric", min: "0", step: "500", value: s.price, oninput: (e) => { s.price = Number(e.target.value); actualizarSug(); } })),
          h("button", { class: "btn btn--danger btn--sm", type: "button", "aria-label": "Quitar " + (s.n || "servicio"), text: "Quitar", disabled: draft.services.length <= 1, onclick: () => { draft.services.splice(i, 1); pintarServicios(); } }),
          sug
        );
      })
    );
  };
  pintarServicios();
  const agregar = h("button", { class: "btn btn--ghost btn--sm", type: "button", text: "Agregar trabajo", onclick: () => { draft.services.push({ n: "", min: 60, price: 0 }); pintarServicios(); } });

  // ---------- Seña ----------
  const d = draft.deposit;
  const refrescarSug = () => refreshers.forEach((f) => f());
  // Datos de transferencia: solo se piden si el método es transferencia
  const camposTransf = h("div", { class: "form-grid two" },
    h("label", { class: "field" }, h("span", { text: "Alias" }), h("input", { value: d.alias, maxlength: "20", autocapitalize: "none", oninput: (e) => (d.alias = e.target.value) })),
    h("label", { class: "field" }, h("span", { text: "CBU / CVU (opcional)" }), h("input", { value: d.cbu, inputmode: "numeric", maxlength: "22", oninput: (e) => (d.cbu = e.target.value) })),
    h("label", { class: "field" }, h("span", { text: "Titular de la cuenta" }), h("input", { value: d.holder, maxlength: "60", oninput: (e) => (d.holder = e.target.value) }))
  );
  // Datos de Mercado Pago: estado de la conexión y tiempo de espera
  const botonConectar = (texto) => {
    const b = h("button", { class: "btn btn--primary", type: "button", text: texto, onclick: async () => {
      b.disabled = true;
      try {
        const { url } = await api.mpConectar();
        const destino = urlAuthMp(url);
        if (!destino) throw new Error("No pudimos abrir Mercado Pago.");
        location.assign(destino);
      } catch (e) { toast(e.message, true); b.disabled = false; }
    } });
    return b;
  };
  const desconectar = h("button", { class: "btn btn--ghost btn--sm", type: "button", text: "Desconectar", onclick: async () => {
    if (!confirm("¿Desconectar Mercado Pago? Las nuevas reservas dejan de cobrar seña hasta que vuelvas a conectar.")) return;
    try { await api.mpDesconectar(); toast("Mercado Pago desconectado"); ctx.refresh(); } catch (e) { toast(e.message, true); }
  } });
  let estadoMp;
  if (mp?.source === "oauth") {
    estadoMp = h("div", {}, h("p", { class: "ok-note", text: `✅ Cuenta de Mercado Pago conectada${mp.userId ? " (usuario " + mp.userId + ")" : ""}. Las señas se cobran en esa cuenta y el turno se confirma solo.` }), desconectar);
  } else if (mp?.source === "token") {
    estadoMp = h("p", { class: "ok-note", text: "✅ Mercado Pago conectado con la clave cargada en Netlify. Las señas se cobran y confirman solas." });
  } else if (mp?.oauth?.available) {
    estadoMp = h("div", { class: "alert" },
      h("b", { text: mp.needsReconnect ? "La conexión con Mercado Pago venció" : "Falta conectar tu cuenta de Mercado Pago" }),
      h("p", { text: "Vas a iniciar sesión en Mercado Pago y autorizar el cobro de señas en tu cuenta. No se comparte tu contraseña." }),
      botonConectar(mp.needsReconnect ? "Volver a conectar" : "Conectar con Mercado Pago"));
  } else {
    estadoMp = h("div", { class: "alert" },
      h("b", { text: "Falta conectar Mercado Pago" }),
      h("p", { text: "En Netlify cargá MP_CLIENT_ID y MP_CLIENT_SECRET (aplicación compartida) o, si es una cuenta propia, MP_ACCESS_TOKEN, y volvé a publicar." }));
  }
  const conectada = mp?.source === "oauth";
  const camposMp = h("div", {},
    estadoMp,
    h("div", { class: "form-grid two" },
      h("label", { class: "field" }, h("span", { text: "Minutos para pagar" }), h("input", { type: "number", min: "10", max: "120", step: "5", value: d.holdMinutes, oninput: (e) => (d.holdMinutes = Number(e.target.value)) }), h("small", { text: "Mientras la clienta paga, el horario queda guardado. Si no paga, se libera solo." }))
    ),
    // Cada cobro ya lleva la dirección del aviso: con la cuenta conectada no hay que configurar nada más en Mercado Pago
    conectada ? null : h("p", { class: "sub", text: "Aviso de pagos (webhook), opcional: en Mercado Pago → Tu aplicación → Webhooks, cargá esta dirección y marcá el evento “Pagos”:" }),
    conectada ? null : h("code", { class: "copy-code", text: mp?.webhookUrl || "" }),
    mp?.oauth?.available && !conectada
      ? h("details", { class: "sub" }, h("summary", { text: "Datos para quien administra la aplicación" }),
          h("p", { text: "Dirección de redirección que debe estar registrada en la aplicación de Mercado Pago:" }),
          h("code", { class: "copy-code", text: mp.oauth.redirectUri }))
      : null
  );
  const metodo = h("select", { id: "sena-metodo", onchange: (e) => { d.method = e.target.value; pintarMetodo(); } },
    h("option", { value: "mercadopago", text: "Mercado Pago (se confirma solo)" }),
    h("option", { value: "transferencia", text: "Transferencia (confirmás vos)" })
  );
  metodo.value = d.method;
  const pintarMetodo = () => { camposMp.hidden = d.method !== "mercadopago"; camposTransf.hidden = d.method !== "transferencia"; };
  const camposSena = h("div", { class: "form-grid two" },
    h("label", { class: "field" }, h("span", { text: "Cómo cobrás la seña" }), metodo),
    h("label", { class: "field" }, h("span", { text: "Porcentaje del precio" }), h("input", { type: "number", min: "5", max: "100", step: "5", value: d.percent, oninput: (e) => { d.percent = Number(e.target.value); refrescarSug(); } }), h("small", { text: "La seña sugerida se calcula con este porcentaje y el precio de cada trabajo." })),
    h("label", { class: "field" }, h("span", { text: "Mensaje para la clienta (opcional)" }), h("input", { value: d.note, maxlength: "160", placeholder: "Ej: La seña no se devuelve si cancelás el mismo día.", oninput: (e) => (d.note = e.target.value) }))
  );
  const toggleSena = h("input", { type: "checkbox", checked: d.enabled, id: "sena-on", onchange: (e) => { d.enabled = e.target.checked; bloqueSena.hidden = !d.enabled; refrescarSug(); } });
  const bloqueSena = h("div", {}, camposSena, camposMp, camposTransf);
  pintarMetodo();
  bloqueSena.hidden = !d.enabled;

  // ---------- Horarios ----------
  const horas = (clave) => h("input", { value: draft[clave].join(", "), oninput: (e) => (draft[clave] = e.target.value.split(/[,\s]+/).filter(Boolean)) });
  const diasCerrados = h("div", { class: "days-check", role: "group", "aria-label": "Días que no atendés" },
    DIAS.map(([n, txt]) => h("label", {}, h("input", { type: "checkbox", checked: draft.closedDays.includes(Number(n)), onchange: (e) => {
      const v = Number(n);
      draft.closedDays = e.target.checked ? [...new Set([...draft.closedDays, v])] : draft.closedDays.filter((x) => x !== v);
    } }), txt))
  );

  // ---------- Aviso diario por correo ----------
  const r = draft.reminders;
  const estadoMail = mail?.configured
    ? h("p", { class: "ok-note", text: "✅ Servicio de correo conectado." })
    : h("div", { class: "alert" },
        h("b", { text: "Falta conectar el servicio de correo" }),
        h("p", { text: "Creá una cuenta gratis en resend.com con el mismo correo donde querés recibir el aviso, copiá la API key y cargala en Netlify como RESEND_API_KEY. Después volvé a publicar." }));
  const probar = h("button", { class: "btn btn--ghost btn--sm", type: "button", text: "Enviar correo de prueba", disabled: !mail?.configured || !cfg.reminders.email, onclick: async () => {
    probar.disabled = true;
    try { const j = await api.recordatorioPrueba(); toast("Te mandamos un correo de prueba a " + j.to); } catch (e) { toast(e.message, true); }
    probar.disabled = false;
  } });
  const selHora = h("select", { id: "aviso-hora", onchange: (e) => (r.hour = Number(e.target.value)) },
    ...Array.from({ length: 12 }, (_, i) => 12 + i).map((n) => h("option", { value: String(n), text: `${n}:00 hs` })));
  selHora.value = String(r.hour);
  const bloqueAviso = h("div", {},
    estadoMail,
    h("div", { class: "form-grid two" },
      h("label", { class: "field" }, h("span", { text: "Correo donde te llega el aviso" }), h("input", { type: "email", value: r.email, maxlength: "120", autocomplete: "email", oninput: (e) => (r.email = e.target.value) })),
      h("label", { class: "field" }, h("span", { text: "Mandarlo a partir de" }), selHora, h("small", { text: "Hora de Argentina. Se manda una vez por día." }))),
    h("div", { class: "btn-row" }, probar),
    h("p", { class: "sub", text: "La prueba se envía al correo ya guardado. Con el remitente de prueba de Resend, el aviso solo llega al correo con el que creaste la cuenta de Resend." })
  );
  bloqueAviso.hidden = !r.enabled;
  const toggleAviso = h("input", { type: "checkbox", checked: r.enabled, id: "aviso-on", onchange: (e) => { r.enabled = e.target.checked; bloqueAviso.hidden = !r.enabled; } });

  const guardar = h("button", {
    class: "btn btn--primary", type: "button", text: "Guardar cambios",
    onclick: async () => {
      guardar.disabled = true;
      try {
        const limpio = structuredClone(draft);
        await api.putConfig(limpio);
        toast("Cambios guardados");
        ctx.refresh();
      } catch (e) { toast(e.message, true); }
      guardar.disabled = false;
    },
  });

  root.replaceChildren(
    h("h1", { text: "Ajustes" }),
    h("p", { class: "lead", text: "Lo que cambies acá se ve enseguida en la página de reservas." }),

    h("section", { class: "card" }, h("h2", { text: "Trabajos y precios" }), tabla, h("div", { class: "btn-row" }, agregar)),

    h("section", { class: "card" }, h("h2", { text: "Seña" }),
      h("label", { class: "check", for: "sena-on" }, toggleSena, "Pedir seña al reservar"),
      h("p", { class: "lead", text: "Con Mercado Pago, la clienta paga la seña al reservar y el turno se confirma solo cuando el pago coincide con el monto. Con transferencia, ve tu alias y vos marcás la seña como recibida." }),
      bloqueSena),

    h("section", { class: "card" }, h("h2", { text: "Aviso diario por correo" }),
      h("label", { class: "check", for: "aviso-on" }, toggleAviso, "Recibir cada día un correo con los turnos de mañana"),
      h("p", { class: "lead", text: "Te llega la lista de turnos confirmados de mañana. Después tocás Recordar en cada uno desde Inicio y se abre WhatsApp con el mensaje armado. El sistema no escribe a tus clientas por su cuenta." }),
      bloqueAviso),

    h("section", { class: "card" }, h("h2", { text: "Horarios" }),
      h("div", { class: "form-grid" },
        h("label", { class: "field" }, h("span", { text: "Lunes a viernes" }), horas("hoursWeek"), h("small", { text: "Horas separadas por coma, en formato 09:00, 11:00, 13:00" })),
        h("label", { class: "field" }, h("span", { text: "Sábados" }), horas("hoursSat")),
        h("div", { class: "field" }, h("span", { text: "Días que no atendés" }), diasCerrados),
        h("label", { class: "field" }, h("span", { text: "Cuántos días adelante se puede reservar" }), h("input", { type: "number", min: "1", max: "60", value: draft.daysAhead, oninput: (e) => (draft.daysAhead = Number(e.target.value)) }))
      )),

    h("section", { class: "card" }, h("h2", { text: "Tu local" }),
      h("div", { class: "form-grid two" },
        h("label", { class: "field" }, h("span", { text: "Nombre" }), h("input", { value: draft.salon, maxlength: "40", oninput: (e) => (draft.salon = e.target.value) })),
        h("label", { class: "field" }, h("span", { text: "Tu WhatsApp (con código de país)" }), h("input", { value: draft.waNumber, inputmode: "numeric", maxlength: "15", oninput: (e) => (draft.waNumber = e.target.value) }), h("small", { text: "Ej: 5492944392562. A este número llegan los avisos de las clientas." })))),

    h("div", { class: "savebar" }, guardar)
  );
}
