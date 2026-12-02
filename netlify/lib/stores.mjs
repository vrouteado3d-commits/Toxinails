// Los almacenes de Netlify Blobs que usa la app.
export const makeStores = (getStore) => ({
  turnos: getStore({ name: "turnos", consistency: "strong" }), // turnos activos (clave = horario, garantiza no duplicar)
  archivo: getStore({ name: "archivo", consistency: "strong" }), // turnos cancelados (historial)
  limites: getStore({ name: "limites", consistency: "strong" }), // topes por dispositivo e intentos de login
  config: getStore({ name: "config", consistency: "strong" }), // ajustes editables desde el panel
  clientas: getStore({ name: "clientas", consistency: "strong" }), // notas por clienta
});
