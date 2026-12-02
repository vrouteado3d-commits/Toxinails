import { test } from "node:test";
import assert from "node:assert/strict";
import { createAdminHandler } from "../netlify/lib/admin-handler.mjs";
import { makeMp } from "../netlify/lib/mp.mjs";
import {
  CONN_KEY, CALLBACK_PATH, createOauthCallbackHandler, loadConnection, makeOAuth, resolveMp, saveConnection, startConnect,
} from "../netlify/lib/mp-oauth.mjs";
import { fakeStores } from "./helpers.mjs";

const SECRET = "secreto-de-la-app-1234567890";
const TOKEN = "APP_USR-token-del-vendedor-123456";
const DAY = 24 * 3600 * 1000;

// Mercado Pago falso: responde /oauth/token y recuerda cada pedido
function fakeFetch({ fail = false } = {}) {
  const calls = [];
  const f = async (url, opts) => {
    const body = JSON.parse(opts.body);
    calls.push({ url, body });
    if (fail) return new Response("{}", { status: 400 });
    const n = calls.length;
    return new Response(JSON.stringify({
      access_token: `APP_USR-acceso-${body.grant_type}-${n}-xxxxxxxx`, refresh_token: "TG-refresco-" + n, expires_in: 15552000, user_id: 998877,
    }), { status: 200 });
  };
  f.calls = calls;
  return f;
}
const mkOauth = (fetchImpl) => makeOAuth({ clientId: "1234567890", clientSecret: SECRET, fetchImpl });

test("makeOAuth: configuración y dirección de autorización", () => {
  assert.equal(makeOAuth({}).configured, false);
  assert.equal(makeOAuth({ clientId: "abc", clientSecret: SECRET }).configured, false);
  const o = mkOauth(fakeFetch());
  assert.equal(o.configured, true);
  const u = new URL(o.authUrl("https://sitio.ar/api/mp/oauth/callback", "estado123"));
  assert.equal(u.origin + u.pathname, "https://auth.mercadopago.com/authorization");
  assert.equal(u.searchParams.get("client_id"), "1234567890");
  assert.equal(u.searchParams.get("response_type"), "code");
  assert.equal(u.searchParams.get("state"), "estado123");
  assert.equal(u.searchParams.get("redirect_uri"), "https://sitio.ar/api/mp/oauth/callback");
  assert.ok(!u.toString().includes(SECRET)); // el secreto nunca viaja por la dirección
});

test("el token se guarda cifrado: no aparece en claro en el almacén", async () => {
  const stores = fakeStores();
  await saveConnection(stores, SECRET, { accessToken: TOKEN, refreshToken: "TG-1", expiresAt: Date.now() + DAY, userId: "5" });
  const raw = JSON.stringify(stores.config.m.get(CONN_KEY));
  assert.ok(!raw.includes(TOKEN) && !raw.includes("TG-1"));
  assert.equal((await loadConnection(stores, SECRET)).accessToken, TOKEN);
  assert.equal(await loadConnection(stores, "otro-secreto-distinto-123456"), null); // otra clave no lo abre
});

test("conectar: el panel pide la dirección, Mercado Pago vuelve con el código y queda guardado", async () => {
  const stores = fakeStores(); const f = fakeFetch(); const oauth = mkOauth(f);
  const url = new URL(await startConnect(stores, oauth, "https://sitio.ar" + CALLBACK_PATH));
  const state = url.searchParams.get("state");
  const cb = createOauthCallbackHandler(stores, { oauth, secret: SECRET });
  const r = await cb(new Request(`https://sitio.ar${CALLBACK_PATH}?code=TG-abc&state=${state}`));
  assert.equal(r.status, 302);
  assert.equal(r.headers.get("location"), "https://sitio.ar/admin/?mp=ok#/ajustes");
  assert.deepEqual(f.calls[0].body, {
    client_id: "1234567890", client_secret: SECRET, grant_type: "authorization_code", code: "TG-abc", redirect_uri: "https://sitio.ar" + CALLBACK_PATH,
  });
  const mp = await resolveMp({ stores, oauth, secret: SECRET });
  assert.equal(mp.configured, true);
  assert.equal(mp.source, "oauth");
  assert.equal(mp.userId, "998877");
});

test("conectar: state desconocido, repetido o vencido no intercambia nada", async () => {
  const stores = fakeStores(); const f = fakeFetch(); const oauth = mkOauth(f);
  const cb = createOauthCallbackHandler(stores, { oauth, secret: SECRET });
  const go = (state, code = "TG-x") => cb(new Request(`https://sitio.ar${CALLBACK_PATH}?code=${code}&state=${state}`));
  assert.match((await go("inventado-inventado-inventado")).headers.get("location"), /mp=estado/);
  assert.match((await go("../../etc")).headers.get("location"), /mp=estado/);
  assert.match((await cb(new Request(`https://sitio.ar${CALLBACK_PATH}?code=TG-x`))).headers.get("location"), /mp=estado/);
  // un state válido sirve una sola vez
  const state = new URL(await startConnect(stores, oauth, "https://sitio.ar" + CALLBACK_PATH)).searchParams.get("state");
  assert.match((await go(state)).headers.get("location"), /mp=ok/);
  assert.match((await go(state)).headers.get("location"), /mp=estado/);
  // vencido
  const viejo = new URL(await startConnect(stores, oauth, "x", Date.now() - 11 * 60000)).searchParams.get("state");
  assert.match((await go(viejo)).headers.get("location"), /mp=estado/);
  assert.equal(f.calls.length, 1);
});

test("conectar: si la persona cancela o Mercado Pago falla, no queda conectado", async () => {
  const stores = fakeStores(); const oauth = mkOauth(fakeFetch({ fail: true }));
  const cb = createOauthCallbackHandler(stores, { oauth, secret: SECRET });
  const s1 = new URL(await startConnect(stores, oauth, "x")).searchParams.get("state");
  assert.match((await cb(new Request(`https://sitio.ar${CALLBACK_PATH}?error=access_denied&state=${s1}`))).headers.get("location"), /mp=cancelado/);
  const s2 = new URL(await startConnect(stores, oauth, "x")).searchParams.get("state");
  assert.match((await cb(new Request(`https://sitio.ar${CALLBACK_PATH}?code=TG-x&state=${s2}`))).headers.get("location"), /mp=error/);
  assert.equal(await loadConnection(stores, SECRET), null);
  assert.equal((await cb(new Request(`https://sitio.ar${CALLBACK_PATH}`, { method: "POST" }))).status, 405);
});

test("resolveMp: renueva el token cuando faltan menos de 7 días; si falta mucho, no toca nada", async () => {
  const stores = fakeStores(); const f = fakeFetch(); const oauth = mkOauth(f);
  await saveConnection(stores, SECRET, { accessToken: TOKEN, refreshToken: "TG-viejo", expiresAt: Date.now() + 100 * DAY, userId: "5" });
  await resolveMp({ stores, oauth, secret: SECRET });
  assert.equal(f.calls.length, 0);
  await saveConnection(stores, SECRET, { accessToken: TOKEN, refreshToken: "TG-viejo", expiresAt: Date.now() + 3 * DAY, userId: "5" });
  const mp = await resolveMp({ stores, oauth, secret: SECRET });
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].body.grant_type, "refresh_token");
  assert.equal(f.calls[0].body.refresh_token, "TG-viejo");
  const c = await loadConnection(stores, SECRET);
  assert.ok(c.accessToken.includes("refresh_token") && c.expiresAt > Date.now() + 100 * DAY);
  assert.equal(c.userId, "998877");
  assert.equal(mp.source, "oauth");
});

test("resolveMp: si la renovación falla sigue con el token vigente y no insiste en cada pedido", async () => {
  const stores = fakeStores(); const f = fakeFetch({ fail: true }); const oauth = mkOauth(f);
  await saveConnection(stores, SECRET, { accessToken: TOKEN, refreshToken: "TG-viejo", expiresAt: Date.now() + 3 * DAY, userId: "5" });
  const a = await resolveMp({ stores, oauth, secret: SECRET });
  const b = await resolveMp({ stores, oauth, secret: SECRET });
  assert.equal(a.configured && b.configured, true);
  assert.equal(f.calls.length, 1);
});

test("resolveMp: token vencido sin renovar → pide reconectar; usa MP_ACCESS_TOKEN si existe", async () => {
  const stores = fakeStores(); const oauth = mkOauth(fakeFetch({ fail: true }));
  await saveConnection(stores, SECRET, { accessToken: TOKEN, refreshToken: "TG", expiresAt: Date.now() - DAY, userId: "5" });
  const a = await resolveMp({ stores, oauth, secret: SECRET });
  assert.equal(a.configured, false);
  assert.equal(a.needsReconnect, true);
  const b = await resolveMp({ stores, oauth, secret: SECRET, envToken: "APP_USR-token-propio-1234567890" });
  assert.equal(b.source, "token");
  assert.equal(b.configured, true);
});

test("resolveMp: sin conexión usa la clave de Netlify; sin nada, no está configurado", async () => {
  const stores = fakeStores();
  assert.equal((await resolveMp({ stores, oauth: makeOAuth({}), envToken: "APP_USR-token-propio-1234567890" })).source, "token");
  const vacio = await resolveMp({ stores, oauth: makeOAuth({}) });
  assert.equal(vacio.configured, false);
  assert.equal(vacio.needsReconnect, false);
});

// ---------- Panel ----------
const PASS = "clave-super-larga-1234";
async function panel({ oauth = mkOauth(fakeFetch()), mp = makeMp("") } = {}) {
  const stores = fakeStores();
  const admin = createAdminHandler(stores, { adminToken: PASS, mp, oauth, siteUrl: "https://sitio.ar" });
  const call = (method, route, cookie, csrf = true) =>
    admin(new Request("http://x/api/admin/" + route, { method, headers: { ...(cookie ? { cookie } : {}), ...(csrf ? { "x-requested-with": "toxi" } : {}) } }), { ip: "9.9.9.9" });
  const login = await admin(new Request("http://x/api/admin/login", { method: "POST", body: JSON.stringify({ password: PASS }), headers: { "x-requested-with": "toxi" } }), { ip: "9.9.9.9" });
  return { stores, call, cookie: login.headers.get("set-cookie").split(";")[0] };
}

test("panel: conectar y desconectar exigen sesión y pedido propio", async () => {
  const { call, cookie } = await panel();
  assert.equal((await call("POST", "mp-conectar")).status, 401);
  assert.equal((await call("POST", "mp-conectar", cookie, false)).status, 403);
  assert.equal((await call("POST", "mp-desconectar", cookie, false)).status, 403);
  const r = await (await call("POST", "mp-conectar", cookie)).json();
  const u = new URL(r.url);
  assert.equal(u.hostname, "auth.mercadopago.com");
  assert.equal(u.searchParams.get("redirect_uri"), "https://sitio.ar" + CALLBACK_PATH);
});

test("panel: sin MP_CLIENT_ID/SECRET no se puede conectar y lo avisa", async () => {
  const { call, cookie } = await panel({ oauth: makeOAuth({}) });
  const r = await call("POST", "mp-conectar", cookie);
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /MP_CLIENT_ID/);
  const cfg = await (await call("GET", "config", cookie)).json();
  assert.equal(cfg.mp.oauth.available, false);
});

test("panel: informa la cuenta conectada y la dirección de redirección; desconectar borra el token", async () => {
  const f = fakeFetch(); const oauth = mkOauth(f);
  const { stores, call, cookie } = await panel({ oauth });
  await saveConnection(stores, SECRET, { accessToken: TOKEN, refreshToken: "TG", expiresAt: Date.now() + 100 * DAY, userId: "998877" });
  const mp = await resolveMp({ stores, oauth, secret: SECRET });
  const admin = createAdminHandler(stores, { adminToken: PASS, mp, oauth, siteUrl: "https://sitio.ar" });
  const ck = (await admin(new Request("http://x/api/admin/login", { method: "POST", body: JSON.stringify({ password: PASS }), headers: { "x-requested-with": "toxi" } }), { ip: "8.8.8.8" })).headers.get("set-cookie").split(";")[0];
  const info = (await (await admin(new Request("http://x/api/admin/config", { headers: { cookie: ck } }), { ip: "8.8.8.8" })).json()).mp;
  assert.deepEqual({ c: info.configured, s: info.source, u: info.userId, a: info.oauth.available, r: info.oauth.redirectUri },
    { c: true, s: "oauth", u: "998877", a: true, r: "https://sitio.ar" + CALLBACK_PATH });
  assert.ok(!JSON.stringify(info).includes(TOKEN)); // el token nunca sale al navegador
  assert.equal((await call("POST", "mp-desconectar", cookie)).status, 200);
  assert.equal(await loadConnection(stores, SECRET), null);
});
