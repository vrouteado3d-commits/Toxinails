// Mensajes de WhatsApp listos para enviar. La manicura los ve armados y toca "Enviar": no escribe nada a mano.
import { waDigits, money } from "../../shared/rules.mjs";
import { fechaLarga } from "./ui.js";

const first = (name) => String(name || "").split(" ")[0];

export function waUrl(phone, text) {
  const d = waDigits(phone);
  return d ? `https://wa.me/${d}?text=${encodeURIComponent(text)}` : null;
}

export const mensajes = {
  recordatorio: (t, salon) =>
    `Hola ${first(t.name)}! Te recuerdo tu turno de ${t.service} el ${fechaLarga(t.date)} a las ${t.time} hs en ${salon}. ¿Me confirmás que venís? ¡Gracias!`,
  confirmacion: (t, salon) =>
    `Hola ${first(t.name)}! Tu turno de ${t.service} quedó confirmado para el ${fechaLarga(t.date)} a las ${t.time} hs. ¡Te espero! — ${salon}`,
  sena: (t, cfg) => {
    const d = cfg.deposit;
    const cuenta = [d.alias && `alias ${d.alias}`, d.cbu && `CBU ${d.cbu}`].filter(Boolean).join(" · ");
    return `Hola ${first(t.name)}! Para confirmar tu turno del ${fechaLarga(t.date)} a las ${t.time} hs necesito la seña de ${money(t.deposit?.amount || 0)}. Podés transferir a ${cuenta}${d.holder ? " (" + d.holder + ")" : ""} y mandarme el comprobante por acá. ¡Gracias!`;
  },
  pago: (t, url) =>
    `Hola ${first(t.name)}! Para confirmar tu turno del ${fechaLarga(t.date)} a las ${t.time} hs falta la seña de ${money(t.deposit?.amount || 0)}. Podés pagarla acá con Mercado Pago: ${url} ¡Gracias!`,
  pagoHuerfano: (p, nombre) =>
    `Hola ${first(nombre)}! Recibí tu pago de ${money(p.amount)} pero tu turno ya no estaba disponible. Te lo devuelvo y buscamos otro horario, ¿te parece?`,
  reprogramado: (t, salon) =>
    `Hola ${first(t.name)}! Te cambié el turno de ${t.service}: ahora es el ${fechaLarga(t.date)} a las ${t.time} hs. ¿Te queda bien? — ${salon}`,
  noVino: (t) =>
    `Hola ${first(t.name)}! Hoy no pudimos vernos en tu turno de ${t.service}. ¿Querés que te busque otro día y horario?`,
  retoque: (c, salon) =>
    `Hola ${first(c.name)}! Pasaron unas semanas desde tu último ${c.last?.service || "turno"}. ¿Te reservo un lugar para el próximo? — ${salon}`,
};
