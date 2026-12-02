import { getStore } from "@netlify/blobs";
import { createAdminHandler } from "../lib/admin-handler.mjs";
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
    siteUrl: Netlify.env.get("SITE_URL") || "",
  })(req, context);
};
