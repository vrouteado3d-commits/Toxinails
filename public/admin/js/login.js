const $ = (id) => document.getElementById(id);

// Si ya hay una sesión abierta, directo al panel
fetch("/api/admin/me", { credentials: "same-origin", cache: "no-store" })
  .then((r) => { if (r.ok) location.replace("/admin/"); })
  .catch(() => {});

$("f").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = $("go"), err = $("err");
  err.textContent = "";
  btn.disabled = true;
  btn.textContent = "Entrando…";
  try {
    const r = await fetch("/api/admin/login", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json", "x-requested-with": "toxi" },
      body: JSON.stringify({ password: $("pw").value }),
    });
    const j = await r.json().catch(() => ({}));
    if (r.ok) return location.replace("/admin/"); // entra de verdad al panel
    if (r.status === 429) {
      const min = Math.max(1, Math.ceil((j.retryAfter || 900) / 60));
      err.textContent = `Demasiados intentos. Esperá ${min} minuto${min > 1 ? "s" : ""} y probá de nuevo.`;
    } else {
      err.textContent = (j.error || "No pudimos entrar.") + (j.warn ? " " + j.warn : "");
    }
    $("pw").value = "";
    $("pw").focus();
  } catch {
    err.textContent = "Sin conexión. Revisá tu internet y probá de nuevo.";
  } finally {
    btn.disabled = false;
    btn.textContent = "Entrar";
  }
});
