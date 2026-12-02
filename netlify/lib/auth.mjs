import { createHmac, createHash, timingSafeEqual } from "node:crypto";

export const COOKIE = "tx_session";
export const SESSION_SECONDS = 12 * 60 * 60; // la sesión dura 12 horas
export const MAX_FAILS = 5; // intentos fallidos antes de bloquear
const BASE_LOCK_MS = 15 * 60 * 1000; // 15 minutos, se duplica en cada nueva tanda de fallos
const MAX_LOCK_MS = 24 * 60 * 60 * 1000;

const b64 = (buf) => Buffer.from(buf).toString("base64url");
const safeEq = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

// Sin ADMIN_TOKEN (o con menos de 16 caracteres) el panel queda bloqueado.
export const panelEnabled = (adminToken) => typeof adminToken === "string" && adminToken.length >= 16;
export const checkPassword = (adminToken, given) => panelEnabled(adminToken) && safeEq(given ?? "", adminToken);

// La clave de firma sale de SESSION_SECRET o, si no existe, de la propia clave del panel:
// cambiar la clave cierra todas las sesiones abiertas.
function secretFor(adminToken, sessionSecret) {
  return sessionSecret && sessionSecret.length >= 16
    ? sessionSecret
    : createHmac("sha256", adminToken).update("toxi-session-key").digest("hex");
}
const sign = (secret, exp) => b64(createHmac("sha256", secret).update(`v1.${exp}`).digest());

export function makeCookie(adminToken, sessionSecret, now = Date.now()) {
  const exp = Math.floor(now / 1000) + SESSION_SECONDS;
  const value = `${exp}.${sign(secretFor(adminToken, sessionSecret), exp)}`;
  return `${COOKIE}=${value}; HttpOnly; Secure; SameSite=Strict; Path=/api/admin; Max-Age=${SESSION_SECONDS}`;
}
export const clearCookie = () => `${COOKIE}=; HttpOnly; Secure; SameSite=Strict; Path=/api/admin; Max-Age=0`;

export function hasSession(req, adminToken, sessionSecret, now = Date.now()) {
  if (!panelEnabled(adminToken)) return false;
  const raw = (req.headers.get("cookie") || "")
    .split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(COOKIE + "="));
  if (!raw) return false;
  const [exp, sig] = raw.slice(COOKIE.length + 1).split(".");
  if (!/^\d+$/.test(exp || "") || !sig) return false;
  if (Number(exp) * 1000 < now) return false;
  return safeEq(sig, sign(secretFor(adminToken, sessionSecret), exp));
}

// ---------- Bloqueo por intentos fallidos (por dispositivo/red, no por cuenta: así nadie puede dejar afuera a la dueña) ----------
const lockKey = (ip) => "login_" + createHash("sha256").update(String(ip || "noip")).digest("hex").slice(0, 32);

export async function lockState(limites, ip, now = Date.now()) {
  const rec = (await limites.get(lockKey(ip), { type: "json" })) || { fails: 0, until: 0 };
  return { ...rec, locked: rec.until > now, retryAfter: Math.max(0, Math.ceil((rec.until - now) / 1000)) };
}

export async function registerFail(limites, ip, now = Date.now()) {
  const rec = (await limites.get(lockKey(ip), { type: "json" })) || { fails: 0, until: 0 };
  const fails = rec.fails + 1;
  let until = rec.until;
  if (fails % MAX_FAILS === 0) {
    const tanda = fails / MAX_FAILS; // 1, 2, 3...
    until = now + Math.min(BASE_LOCK_MS * 2 ** (tanda - 1), MAX_LOCK_MS);
  }
  await limites.setJSON(lockKey(ip), { fails, until, last: now });
  return { fails, until };
}

export const clearFails = (limites, ip) => limites.delete(lockKey(ip));
