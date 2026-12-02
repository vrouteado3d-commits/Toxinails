import { api } from "./api.js";
import { h, toast } from "./ui.js";

const $ = (id) => document.getElementById(id);

const ICONOS = {
  inicio: "M3 11l9-8 9 8M5 10v10h5v-6h4v6h5V10",
  agenda: "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4",
  clientas: "M9 11a4 4 0 100-8 4 4 0 000 8zM2 21v-1a6 6 0 0112 0v1M17 11a3 3 0 100-6M22 21v-1a5 5 0 00-4-4.9",
  metricas: "M4 20V10M10 20V4M16 20v-7M22 20H2",
  ajustes: "M12 15a3 3 0 100-6 3 3 0 000 6zM19 12l2-1-2-4-2 .8-1.5-1L15 5h-4l-.5 1.8-1.5 1-2-.8-2 4 2 1v2l-2 1 2 4 2-.8 1.5 1L11 21h4l.5-1.8 1.5-1 2 .8 2-4-2-1z",
};
const RUTAS = [
  ["inicio", "Inicio", () => import("./views/inicio.js")],
  ["agenda", "Agenda", () => import("./views/agenda.js")],
  ["clientas", "Clientas", () => import("./views/clientas.js")],
  ["metricas", "Métricas", () => import("./views/metricas.js")],
  ["ajustes", "Ajustes", () => import("./views/ajustes.js")],
];

function icono(path) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
  p.setAttribute("d", path);
  svg.append(p);
  return svg;
}

const tabs = $("tabs");
for (const [id, label] of RUTAS) tabs.append(h("a", { href: "#/" + id, "data-r": id }, icono(ICONOS[id]), h("span", { text: label })));

const actual = () => {
  const id = location.hash.replace(/^#\//, "");
  return RUTAS.some((r) => r[0] === id) ? id : "inicio";
};

let token = 0; // evita que una vista lenta pise a la que se abrió después
async function mostrar() {
  const id = actual();
  const mine = ++token;
  for (const a of tabs.children) a.removeAttribute("aria-current");
  for (const a of tabs.children) if (a.dataset.r === id) a.setAttribute("aria-current", "page");
  const view = $("view");
  try {
    const mod = await RUTAS.find((r) => r[0] === id)[2]();
    const fresh = document.createElement("div");
    await mod.render(fresh, { refresh: mostrar });
    if (mine !== token) return;
    view.replaceChildren(...fresh.childNodes);
    document.title = RUTAS.find((r) => r[0] === id)[1] + " · Toxi.nails";
  } catch (e) {
    if (mine !== token) return;
    view.replaceChildren(
      h("h1", { text: "No pudimos cargar esta sección" }),
      h("p", { class: "err", text: e.message }),
      h("button", { class: "btn btn--primary", type: "button", text: "Reintentar", onclick: mostrar })
    );
  }
}

$("logout").addEventListener("click", async () => {
  try { await api.logout(); } catch { /* igual salimos */ }
  location.replace("/admin/login.html");
});

window.addEventListener("hashchange", () => { window.scrollTo(0, 0); $("view").scrollTo?.(0, 0); mostrar(); });

// Entrar al panel exige una sesión válida; si no la hay, api.js manda al login
api.me().then(mostrar).catch(() => {});
window.addEventListener("online", () => toast("Volvió la conexión"));
