// Store falso con la misma interfaz que Netlify Blobs (la escritura onlyIfNew es atómica, como la real)
export function fakeStore() {
  const m = new Map();
  return {
    m,
    // Como Netlify Blobs: sin { type: "json" } devuelve texto, no el objeto
    async get(k, o = {}) {
      if (!m.has(k)) return null;
      return o.type === "json" ? structuredClone(m.get(k)) : JSON.stringify(m.get(k));
    },
    async setJSON(k, v, o = {}) {
      if (o.onlyIfNew && m.has(k)) return { modified: false };
      m.set(k, structuredClone(v));
      return { modified: true };
    },
    async list(o = {}) { return { blobs: [...m.keys()].filter((k) => !o.prefix || k.startsWith(o.prefix)).map((key) => ({ key })) }; },
    async delete(k) { m.delete(k); },
  };
}
export const fakeStores = () => ({
  turnos: fakeStore(), archivo: fakeStore(), limites: fakeStore(), config: fakeStore(), clientas: fakeStore(),
});
