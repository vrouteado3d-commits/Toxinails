import { getStore } from "@netlify/blobs";
import { CALLBACK_PATH, createOauthCallbackHandler, makeOAuth } from "../lib/mp-oauth.mjs";
import { makeStores } from "../lib/stores.mjs";

export const config = {
  path: "/api/mp/oauth/callback", // debe coincidir con CALLBACK_PATH
  rateLimit: { windowLimit: 30, windowSize: 60, aggregateBy: ["ip", "domain"] },
};

export default (req) => {
  const clientSecret = Netlify.env.get("MP_CLIENT_SECRET") || "";
  const oauth = makeOAuth({ clientId: Netlify.env.get("MP_CLIENT_ID") || "", clientSecret });
  return createOauthCallbackHandler(makeStores(getStore), { oauth, secret: clientSecret, siteUrl: Netlify.env.get("SITE_URL") || "" })(req);
};
