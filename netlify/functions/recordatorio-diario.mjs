import { getStore } from "@netlify/blobs";
import { makeMailer } from "../lib/mail.mjs";
import { runDailyReminder } from "../lib/reminders.mjs";
import { makeStores } from "../lib/stores.mjs";

// Corre cada hora (hora UTC). La hora real del aviso se elige en Ajustes; acá solo se revisa si ya corresponde.
export const config = { schedule: "0 * * * *" };

export default async () => {
  const mailer = makeMailer({ apiKey: Netlify.env.get("RESEND_API_KEY") || "", from: Netlify.env.get("MAIL_FROM") || "" });
  const siteUrl = Netlify.env.get("SITE_URL") || Netlify.env.get("URL") || "";
  const r = await runDailyReminder(makeStores(getStore), { mailer, siteUrl });
  console.log("aviso diario:", JSON.stringify(r));
};
