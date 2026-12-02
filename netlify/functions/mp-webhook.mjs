import { getStore } from "@netlify/blobs";
import { createWebhookHandler } from "../lib/mp-webhook.mjs";
import { mpFromEnv } from "../lib/mp-oauth.mjs";
import { makeStores } from "../lib/stores.mjs";

export const config = {
  path: "/api/mp/webhook",
  rateLimit: { windowLimit: 120, windowSize: 60, aggregateBy: ["ip", "domain"] },
};

export default async (req) => {
  const stores = makeStores(getStore);
  const { mp } = await mpFromEnv(stores, Netlify.env);
  return createWebhookHandler(stores, { mp })(req);
};
