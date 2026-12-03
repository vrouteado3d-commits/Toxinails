# Toxi.nails · Reservas y panel de turnos (beta)

Página pública para reservar turnos de uñas y un panel privado para la manicura: agenda, clientas, métricas, seña y avisos por WhatsApp. Todo se guarda en el servidor (Netlify Blobs), así que dos personas no pueden reservar el mismo horario.

## Estructura

```
public/
  index.html            reserva pública (clientas)
  css/                  tokens.css (paleta original), base.css, booking.css (reserva), admin.css (panel)
  js/booking.js         lógica de la reserva
  shared/rules.mjs      reglas compartidas: horarios, validación, seña, fechas (navegador y servidor)
  admin/
    login.html          ingreso con clave
    index.html          panel (carga una sección por pantalla)
    js/                 main (rutas), api, ui, messages (textos de WhatsApp)
    js/views/           inicio, agenda, clientas, métricas, ajustes, ventana de turno
netlify/
  functions/turnos.mjs  API pública:  /api/turnos
  functions/admin.mjs   API del panel: /api/admin/*
  functions/mp-webhook.mjs  aviso de pagos de Mercado Pago: /api/mp/webhook
  functions/mp-oauth.mjs    vuelta de Mercado Pago al conectar una cuenta: /api/mp/oauth/callback
  lib/                  handler (reserva), admin-handler, mp (cobro y verificación), mp-oauth (conexión de cuentas), mp-webhook, auth (sesión y bloqueo), data, metrics, stores, http
test/                   pruebas automáticas (npm test)
netlify.toml            configuración y cabeceras de seguridad
```

## Qué hace el panel

- **Ingreso real:** la clave abre una sesión y lleva a `/admin/`. Los turnos ya no aparecen debajo del campo de clave.
- **Inicio:** turnos de hoy, por confirmar, señas pendientes, no-shows, ingresos estimados, ocupación y clientas para escribirles.
- **Agenda:** días con su cantidad de turnos y los horarios libres. Se puede agendar a mano, bloquear un horario y abrir cada turno para:
  - marcar la seña como recibida (el turno pasa a *Confirmado*),
  - cambiar el estado (*Pendiente, Confirmado, Asistió, No vino*),
  - reprogramar a otro horario libre,
  - cancelar (el horario se libera y el turno queda en el historial),
  - avisar por WhatsApp (recordatorio, confirmación, pedir la seña, aviso de cambio, ofrecer otro día). Los mensajes salen armados.
- **Clientas:** historial por número de WhatsApp (últimos 6 meses), visitas, faltas, notas y filtro de quienes hace más de 3 semanas que no vienen.
- **Métricas (30 o 90 días):** ingresos estimados, ticket promedio, no-show, cancelaciones, servicios, días y horarios más pedidos, clientas nuevas vs. recurrentes, ocupación próxima.
- **Recordatorios de mañana:** en **Inicio** aparece la lista de turnos confirmados de mañana con un botón *Recordar* por cada uno (abre WhatsApp con el mensaje armado y deja marcado «recordatorio enviado»). Ver *Aviso diario por correo*.
- **Ajustes:** trabajos con duración y precio, seña, horarios, días cerrados, días de anticipación, nombre y WhatsApp del local. Todo se refleja enseguida en la reserva.

## Seña

En **Ajustes → Seña** se activa con una casilla, se elige el porcentaje y **cómo se cobra**:

### Mercado Pago (automático)

1. La clienta elige trabajo, día y horario, y ve el aviso *“Para confirmar tu turno se paga una seña de $X”*. El monto es el porcentaje del precio del trabajo, redondeado a $100.
2. Al tocar **Reservar y pagar seña** el horario queda guardado y se la lleva a Mercado Pago.
3. Cuando paga, Mercado Pago avisa al sistema (webhook). El sistema **consulta el pago a Mercado Pago con tu clave** y, si está aprobado, es en pesos y el monto es exactamente la seña, el turno pasa solo a *Confirmado* con la seña *recibida*. Al volver a la página la clienta ve “¡Turno confirmado!”. No hay comprobantes ni confirmación manual.
4. Si **no paga** en el tiempo configurado (30 minutos por defecto), el horario se libera solo para otras clientas.

Casos que quedan cubiertos:

- **Monto distinto** al de la seña: no se confirma. El turno queda marcado *Revisar pago* con el detalle; vos decidís si lo marcás como recibido o devolvés el pago.
- **Pago tardío** (después de liberado el horario): si el horario sigue libre, el turno vuelve confirmado. Si otra persona ya lo tomó, aparece en Inicio como **Pagos para devolver** (con el número de operación) hasta que lo descartes. La devolución se hace desde tu cuenta de Mercado Pago; no es automática.
- **Pago devuelto o contracargado**: la seña deja de figurar como cobrada y el turno queda para revisar.
- Un turno esperando el pago no se puede reprogramar; desde el turno podés reenviar el link de pago por WhatsApp o marcar que ya pagó por otro medio.
- El aviso de Mercado Pago puede repetirse o llegar desordenado: cada pago se procesa una sola vez.

**Cómo conectarlo** (hay dos formas; con una alcanza)

*A. Una aplicación compartida para varios sitios (recomendada si administrás varios negocios)*

La aplicación de Mercado Pago se crea **una sola vez**. Cada negocio conecta su propia cuenta con un botón y la plata de las señas entra directo a esa cuenta.

1. En Mercado Pago Developers creá **una** aplicación de Checkout Pro con tu cuenta.
2. En la aplicación, registrá como **URL de redireccionamiento** la de cada sitio: `https://SITIO/api/mp/oauth/callback` (una por sitio; el panel la muestra en Ajustes → Seña → *Datos para quien administra la aplicación*).
3. Copiá el **Client ID** (número de la aplicación) y el **Client Secret**, y cargalos en cada sitio de Netlify como `MP_CLIENT_ID` y `MP_CLIENT_SECRET`. Volvé a publicar.
4. En cada negocio: **Ajustes → Seña → Conectar con Mercado Pago**, iniciar sesión y autorizar. Después elegir *Mercado Pago*, activar la seña y guardar.

El token de cada cuenta se guarda cifrado en el servidor de ese sitio (nunca llega al navegador) y se renueva solo antes de vencer (dura 180 días). Si la renovación falla y vence, el panel pide volver a conectar. **Desconectar** borra el token. No hace falta configurar webhooks en Mercado Pago: cada cobro lleva la dirección del aviso de su propio sitio.

*B. Una cuenta propia, sin conexión*

1. En Mercado Pago Developers creá una aplicación de Checkout Pro y copiá el *Access Token* de producción.
2. En Netlify cargá `MP_ACCESS_TOKEN` (y, si usás dominio propio, `SITE_URL`). Volvé a publicar.
3. Opcional: en Webhooks de la aplicación cargá `https://TU-SITIO/api/mp/webhook` con el evento **Pagos**.
4. En Ajustes elegí *Mercado Pago*, activá la seña y guardá.

Si hay cuenta conectada (A) y también `MP_ACCESS_TOKEN` (B), se usa la cuenta conectada. En ambos casos, probá con una reserva real de monto chico antes de abrirlo a clientas.

El sistema **no depende de la firma del aviso**: nunca confía en lo que dice el aviso, siempre vuelve a preguntarle a Mercado Pago por el pago (estado, moneda, monto y referencia del turno). Un aviso falso no puede confirmar nada.

### Transferencia (manual)

1. Se cargan alias, CBU/CVU (opcional), titular y un mensaje.
2. La clienta ve **Señar turno · $X**, el alias con botón *Copiar* y **Enviar comprobante por WhatsApp**.
3. Cuando llega la transferencia, en el panel tocás el turno y **Marcar como recibida**. Con este método el turno **no se libera solo**.

El alias/CBU no se publica en la página: se entrega recién cuando la clienta reserva. Si un trabajo no tiene precio cargado, no se sugiere seña para ese trabajo.

## Aviso diario por correo (opcional)

Cada día, a la hora que elijas, la web te manda **un correo a vos** (la persona que usa el panel) con los turnos confirmados de mañana. Después mandás los recordatorios a las clientas **vos, a mano**, con el botón *Recordar* de **Inicio** (o *Recordatorio* dentro de cada turno). **La web no envía ningún mensaje de WhatsApp por su cuenta.**

Cómo activarlo:

1. Creá una cuenta gratis en [resend.com](https://resend.com) (3000 correos por mes, 100 por día) y generá una *API key*.
2. En Netlify cargá `RESEND_API_KEY` y volvé a publicar. Opcional: `MAIL_FROM` (por ejemplo `Toxi.nails <avisos@tudominio.com>`, requiere verificar tu dominio en Resend).
3. En **Ajustes → Aviso diario por correo** tildá la casilla, poné tu correo y la hora, y guardá. Con **Enviar correo de prueba** comprobás que llega.

Para saber:

- Sin dominio verificado, Resend solo entrega al correo con el que te registraste en Resend: usá ese mismo correo en Ajustes.
- La tarea corre cada hora (`netlify/functions/recordatorio-diario.mjs`) y envía una sola vez por día, cuando la hora de Argentina llega a la elegida. Netlify solo ejecuta tareas programadas en el sitio publicado (no en vistas previas de deploy).
- Si no hay turnos confirmados para mañana, no se manda nada.
- Si se reprograma un turno, la marca de recordatorio enviado se borra.

## Publicar en GitHub + Netlify

1. Subí **todo el contenido de esta carpeta** a un repositorio de GitHub.
2. En Netlify: **Add new project → Import a Git repository**. La configuración sale de `netlify.toml`.
3. Variables de entorno (**Project configuration → Environment variables**):
   - `ADMIN_TOKEN` = clave larga y única (mínimo 16 caracteres). Es la clave del panel.
   - `SESSION_SECRET` (opcional) = otro texto largo para firmar las sesiones. Si no está, se usa la clave del panel.
   - `MP_CLIENT_ID` y `MP_CLIENT_SECRET` (aplicación compartida de Mercado Pago, cada negocio conecta su cuenta) **o** `MP_ACCESS_TOKEN` (cuenta propia). Ver *Seña*.
   - `SITE_URL` (opcional) = dirección pública del sitio, si usás dominio propio.
   - `RESEND_API_KEY` (opcional) y `MAIL_FROM` (opcional) = para el aviso diario por correo. Ver *Aviso diario por correo*.
4. Deploy. La reserva queda en `https://TU-SITIO.netlify.app` y el panel en `https://TU-SITIO.netlify.app/admin/`.

> Sin `ADMIN_TOKEN` (o con menos de 16 caracteres) el panel queda bloqueado y nadie puede entrar. La reserva pública funciona igual.

### Si ya estaba publicada la versión anterior

- Los turnos ya guardados se siguen viendo: los que no tienen estado figuran como *Pendiente*.
- Los trabajos y horarios que estaban en `rules.mjs` pasaron a `DEFAULT_CONFIG` y ahora se editan desde **Ajustes**. Entrá una vez, cargá los **precios** y guardá.
- `/admin.html` redirige a `/admin/`.

## Probar en tu compu

```
npm install
npm test
npx netlify dev
```

Para el panel local definí `ADMIN_TOKEN` (en un archivo `.env` o al ejecutar el comando).

## Seguridad incluida

- **Sesión real:** cookie `HttpOnly`, `Secure`, `SameSite=Strict`, válida 12 horas y solo enviada a `/api/admin`. Cambiar la clave cierra todas las sesiones.
- **Bloqueo por intentos:** tras 5 claves incorrectas, 15 minutos de bloqueo que se duplican en cada nueva tanda (máximo 24 h). Es por red/dispositivo, no por cuenta, para que nadie pueda dejar afuera a la dueña. Mensaje de error genérico.
- **Protección CSRF:** los cambios exigen un encabezado propio además de la cookie `SameSite`.
- El servidor valida todo (servicio, día, horario, nombre, WhatsApp, ajustes); el navegador no es de confiar.
- Reserva atómica: si dos personas eligen el mismo horario a la vez, una sola gana. Lo mismo al reprogramar.
- La web pública solo recibe qué horarios están ocupados, nunca nombres ni teléfonos.
- Todo el texto de clientas se muestra como texto (nunca como HTML) y la CSP bloquea scripts y estilos externos.
- Cabeceras: CSP estricta, anti-clickjacking, HSTS, sin permisos de cámara/ubicación, panel sin indexar y sin caché.
- Campo trampa anti-bots, límite de tamaño en las peticiones y 40 peticiones por minuto por visitante.
- Tope de 4 turnos por día desde la misma red/dispositivo (se guarda un hash, no la IP). Se cambia con `MAX_PER_IP_PER_DAY` en `netlify/lib/handler.mjs`.
- Horarios en hora de Argentina, sin depender del reloj del celular.

## Límites conocidos de la beta

- Una sola persona usa el panel (una clave, sin usuarios).
- Las devoluciones de señas no son automáticas: se hacen desde Mercado Pago.
- Mercado Pago (cobro y conexión de cuentas) está probado con una simulación de su API; falta una prueba con credenciales reales de tu cuenta (ver *Cómo conectarlo*).
- La grilla de horarios es fija: la duración del trabajo no bloquea los horarios siguientes.
- Los avisos por WhatsApp se envían tocando el botón (se abre WhatsApp con el mensaje armado); no hay envío automático. El único aviso automático es el correo diario para vos.
- El correo diario se probó con una simulación de Resend; falta una prueba con tu `RESEND_API_KEY` real (usá *Enviar correo de prueba*).
- Las clientas y las métricas se calculan con los últimos 180 días de turnos.
- Para vacaciones o feriados se bloquean los horarios o se cambia el día en *Días que no atendés*.

## Próximas etapas sugeridas

1. Recordatorios y confirmación automáticos por WhatsApp (API de WhatsApp Business, se paga por mensaje).
2. Devoluciones automáticas desde el panel.
3. Link único por turno para que la clienta confirme, reprograme o cancele sola.
4. Lista de espera, bloqueo de varios días y reservas recurrentes.
