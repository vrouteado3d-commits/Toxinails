import { getStore } from "@netlify/blobs";
import { createAdminHandler } from "../lib/admin-handler.mjs";
import { makeMailer } from "../lib/mail.mjs";
import { mpFromEnv } from "../lib/mp-oauth.mjs";
import { makeStores } from "../lib/stores.mjs";

export const config = {
  path: "/api/admin/*",
  rateLimit: { windowLimit: 120, windowSize: 60, aggregateBy: ["ip", "domain"] },
};

export default async (req, context) => {
  const stores = makeStores(getStore);
  const { mp, oauth } = await mpFromEnv(stores, Netlify.env);
  return createAdminHandler(stores, {
    adminToken: Netlify.env.get("ADMIN_TOKEN") || "",
    sessionSecret: Netlify.env.get("SESSION_SECRET") || "",
    mp,
    oauth,
    mailer: makeMailer({ apiKey: Netlify.env.get("RESEND_API_KEY") || "", from: Netlify.env.get("MAIL_FROM") || "" }),
    siteUrl: Netlify.env.get("SITE_URL") || Netlify.env.get("URL") || "",
  })(req, context);
};
