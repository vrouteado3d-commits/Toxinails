// Envío de correos con Resend (https://resend.com). Solo se usa para avisarle a la dueña: el texto va siempre plano.
const API = "https://api.resend.com/emails";
const DEFAULT_FROM = "Toxi.nails <onboarding@resend.dev>";

export function makeMailer({ apiKey = "", from = "", fetchImpl = globalThis.fetch } = {}) {
  const configured = String(apiKey).length >= 10;
  return {
    configured,
    // Con el remitente de prueba (onboarding@resend.dev) Resend solo entrega al correo de la propia cuenta de Resend.
    async send({ to, subject, text }) {
      if (!configured) throw Object.assign(new Error("mail_sin_clave"), { code: "sin_clave" });
      const r = await fetchImpl(API, {
        method: "POST",
        headers: { authorization: "Bearer " + apiKey, "content-type": "application/json" },
        body: JSON.stringify({ from: from || DEFAULT_FROM, to: [to], subject, text }),
        signal: AbortSignal.timeout(8000),
      });
      if (r.ok) return true;
      let msg = "";
      try { msg = String((await r.json())?.message || ""); } catch { /* sin cuerpo */ }
      const code = r.status === 403 && /own email/i.test(msg) ? "solo_propio" : r.status === 401 || r.status === 403 ? "clave" : "envio";
      throw Object.assign(new Error("mail_" + r.status), { code });
    },
  };
}

export const MAIL_ERRORS = {
  sin_clave: "Falta cargar RESEND_API_KEY en Netlify.",
  solo_propio: "Con el remitente de prueba, Resend solo envía al correo con el que creaste tu cuenta de Resend. Usá ese correo o verificá un dominio en Resend.",
  clave: "Resend rechazó la clave. Revisá RESEND_API_KEY en Netlify.",
  envio: "No pudimos enviar el correo ahora. Probá de nuevo en un rato.",
};
