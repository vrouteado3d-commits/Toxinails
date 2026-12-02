// Utilidades HTTP compartidas por las funciones.
export const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });

// Lee el cuerpo JSON con tope de tamaño. Devuelve { body } o { error: Response }.
export async function readJson(req, max = 4000) {
  const text = await req.text();
  if (text.length > max) return { error: json({ error: "Datos inválidos." }, 413) };
  try {
    return { body: JSON.parse(text) };
  } catch {
    return { error: json({ error: "Datos inválidos." }, 400) };
  }
}
