# Revisión completa — telegram-bus-bot

> **Estado (2026-12-07):** todo lo de este informe está aplicado en la rama `mejoras-revision`, con la reescritura a Node 24 + pnpm.
>
> Este informe se escribió sobre el código anterior. Al comprobarlo contra la web en vivo apareció un fallo más grave que cualquiera de los de aquí: la web había cambiado de HTML. El parser antiguo no encontraba ni el nombre de la parada (`.mainhead .subtit`) ni la línea (`.form_lle`), así que las suscripciones se guardaban con parada vacía y los avisos nunca coincidían con ninguna línea. Por eso los hallazgos de la sección 4 sobre el parser ya no aplican tal cual: el parser es nuevo y se prueba con copias reales de la web (`test/fixtures/`).
>
> **Segunda ronda:** una revisión adversarial del código reescrito encontró 27 puntos, y están todos aplicados. Los principales:
>
> - avisos sin repetir por autobús (oscilaciones, autobuses parados y autobuses seguidos), con la migración 2;
> - una línea que no existe ya no se toma por un cambio de la web;
> - la alerta de caída solo salta por fallos reales del comprobador, con espera entre reintentos y aviso de recuperación;
> - envíos con tiempo límite, y los chats que bloquean al bot no se reintentan;
> - errores completos en el registro;
> - franjas nocturnas;
> - el asistente caduca contando desde la última respuesta.

Fecha: 2026-12-07. Alcance: todo `src/`, la configuración (`package.json`, tsconfigs, ESLint, `.gitignore`) y el README.

## Método

- Lectura completa del código, unas 700 líneas.
- Pruebas empíricas con Node 24:
  - la regex del destino;
  - los validadores `parseDays` y `parseTimeSlots`;
  - una consulta de solo lectura a `private/db.sqlite`, que está vacía.
- Cuatro revisores en paralelo, uno por área: notificaciones, Telegraf/wizards, scraping/datos y tooling/operaciones.
  - Las afirmaciones sobre librerías se contrastaron con su documentación y con su código fuente en las versiones bloqueadas: telegraf 4.16.3, node-cron 4.0.5, dayjs 1.11.13 y sequelize 6.37.7.
  - Un verificador escéptico intentó refutar cada hallazgo, y uno quedó refutado (ver al final).
  - Un crítico final buscó lo que faltaba.

Leyenda de severidad: 🔴 crítico · 🟠 alto · 🟡 medio · ⚪ bajo.
Leyenda de estado: **[C]** confirmado (leyendo el código, la fuente de la librería o una prueba) · **[P]** plausible (hace falta la web real o el bot en marcha para demostrarlo).

No se ha modificado ningún archivo del proyecto salvo este informe.

---

## 1. Estabilidad del proceso (hacer primero)

### 1.1 🔴 [C] Cualquier excepción en un handler tumba el bot

[src/bot.ts:34](src/bot.ts:34), [src/main.ts:14](src/main.ts:14)

**Problema.** No hay `bot.catch`. En Telegraf 4.16 el manejador por defecto registra el error y lo vuelve a lanzar. Eso para el polling, rechaza `bot.launch()`, salta `main().catch` y se ejecuta `process.exit(1)`.

**Disparadores realistas:**

- un error de BD;
- `JSON.parse` en `/misparadas` ([listStops.ts:13](src/commands/listStops.ts:13));
- un `ctx.reply` que falla (por ejemplo, la respuesta a un desconocido en un grupo).

Además no hay supervisor que reinicie el proceso.

**Solución.**

- Añadir `bot.catch((err, ctx) => logger.error(...))` sin relanzar.
- Ejecutar el bot bajo systemd, pm2 o Docker con `restart: unless-stopped`.

### 1.2 ⚪ [C] Las señales de apagado nunca se registran mientras el bot corre

[src/main.ts:14-18](src/main.ts:14)

**Problema.**

- En Telegraf 4.16, `await bot.launch()` no resuelve hasta que el polling termina. Por eso los `process.once('SIGINT'/'SIGTERM')` de después solo se registran cuando ya da igual.
- El cron no se para nunca.

**Solución.** Registrar las señales antes de `bot.launch`. Hacer que `startScheduler()` devuelva la tarea y, en el apagado, ejecutar `task.stop()`, después `bot.stop(signal)` y por último `await sequelize.close()`.

### 1.3 🟡 [C] Un fallo en una suscripción aborta la comprobación de todas las demás

[src/services/notification/checker.ts:25-55](src/services/notification/checker.ts:25)

**Problema.**

- No hay try/catch. Un timeout o un 5xx en `getNextBuses` ([línea 35](src/services/notification/checker.ts:35)) o un JSON corrupto ([líneas 26](src/services/notification/checker.ts:26) y [29](src/services/notification/checker.ts:29)) corta el bucle de ese minuto.
- node-cron 4.0.5 captura el rechazo con su propio logger de consola, así que winston no lo ve nunca.

**Solución.** Un try/catch por suscripción con `logger.error`, y además un envoltorio de nivel superior que nunca rechace.

> Ojo: en node-cron 4.0.5 una ejecución que rechaza deja su promesa interna pendiente. Si después se activa `noOverlap: true` sin este envoltorio, el cron se bloquea para siempre.

---

## 2. Motor de notificaciones (rediseño coordinado)

Estos puntos dependen unos de otros. Arreglarlos por separado introduce regresiones. Orden recomendado:

1. Helper de zona horaria (2.1).
2. try/catch por suscripción y envoltorio que nunca rechace (1.3).
3. Nueva clave de deduplicación (2.2) y su índice único.
4. Disparo por cruce de umbral `<=`, solo después del paso 3 (2.3).
5. Filtrar por la hora de llegada del bus, no por la hora actual (2.4).
6. Cambiar las filas falsas de `/pausar` por `pausedUntil` (2.6).
7. `noOverlap: true` en el cron, solo después del paso 2 (2.8).

### 2.1 🟠 (si el servidor no está en hora de Madrid) [C] `dayjs.tz.setDefault` no afecta a `dayjs()`

[src/services/notification/checker.ts:11-22](src/services/notification/checker.ts:11), [src/commands/pause.ts:19](src/commands/pause.ts:19)

**Problema.**

- `setDefault` solo actúa sobre `dayjs.tz()`. Lo he comprobado en el código fuente del plugin.
- En un VPS o contenedor en UTC, las franjas se desplazan 1 h en invierno y 2 h en verano.
- Entre las 00:00 y las 01:00/02:00 de Madrid, el día de la semana y la fecha corresponden al día anterior. Un `/pausar` hecho a esa hora pausa el día equivocado.
- La opción `timezone` del cron ([scheduler.ts:9](src/services/scheduler.ts:9)) solo controla cuándo se dispara la tarea, no el reloj que lee `checkAndNotify`.
- `pause.ts` solo funciona porque `checker.ts` registra los plugins de dayjs de forma global.

**Solución.**

- Crear `src/utils/time.ts`, que registre los plugins `utc` y `timezone` y exporte `now = () => dayjs().tz(config.timeZone)`.
- Usar ese helper en `checker.ts` y en `pause.ts`.
- Opcionalmente, poner también `TZ=Europe/Madrid` en el entorno.

### 2.2 🟠 [C] Como máximo 3 avisos por suscripción y día: la segunda franja y los siguientes buses nunca avisan

[src/services/notification/checker.ts:39-52](src/services/notification/checker.ts:39), [src/db/models.ts:57-64](src/db/models.ts:57)

**Problema.** La clave de deduplicación es `(subscriptionId, date, threshold)`. Con las franjas `06:30-09:00,16:30-18:00`, en cuanto el primer bus de la mañana dispara los avisos de 15, 10 y 5 minutos:

- el siguiente bus de esa misma franja no avisa;
- la franja de la tarde no avisa nunca.

**Solución.** Deduplicar por bus. Tienes dos opciones:

- **Opción A (recomendada): cubo de llegada.** Calcula la hora estimada `now + minutes` redondeada a unos 3 minutos y usa la clave `(subscriptionId, date, threshold, arrivalBucket)`. Distingue buses separados por más de unos 5 minutos, y tolera que la estimación oscile ±1 min.
- **Opción B: cooldown por `(subscriptionId, threshold)`.** Es más sencilla, pero con un cooldown de 12-15 minutos se pierde el segundo bus cuando las frecuencias son menores, que es lo normal en líneas urbanas. Solo vale con cooldowns cortos, de unos 4-5 minutos.

Sea cual sea la clave, añade un índice único sobre ella.

> No pongas el índice único sobre la clave actual: eso volvería permanente el bug.

### 2.3 🟡 [P] La igualdad exacta `bus.minutes === th` pierde avisos

[src/services/notification/checker.ts:37-38](src/services/notification/checker.ts:37)

**Problema.** Si la estimación salta (17 → 14 → 11 → 9 → 6 → 4), o si se pierde un tick, ningún tick ve exactamente 15, 10 o 5, y el aviso se pierde sin rastro. Es plausible: depende de cómo actualice la web, y las estimaciones por GPS suelen saltar.

**Solución.**

- Disparar con `minutes <= th`, solo después de 2.2. Con la clave actual, un bus a 3 minutos agotaría el umbral de 5 para todo el día.
- En el mensaje, mostrar `bus.minutes` real en lugar de `th`.

### 2.4 🟡 [C] La franja se compara con la hora actual, no con la llegada del bus

[src/services/notification/checker.ts:30-33](src/services/notification/checker.ts:30)

**Problema.** Con la franja 07:30-08:30, el bus de las 07:35 nunca recibe el aviso de 15 ni el de 10 minutos, porque a las 07:20 y a las 07:25 todavía no estás "en franja".

**Solución.**

- Empezar a consultar `max(umbral)` minutos antes de `from`.
- Para cada bus, comprobar que `now + bus.minutes` cae dentro de `[from, to]`.
- Dejarlo en una función pura y testeable.

### 2.5 🟡 [C] Un fallo de envío se registra como enviado

[src/services/notification/sender.ts:13-18](src/services/notification/sender.ts:13)

**Problema.** `sendNotification` traga el error, y después [checker.ts:48](src/services/notification/checker.ts:48) crea la fila igualmente, así que ese aviso no se reintenta nunca.

**Solución.** Que `sendNotification` devuelva un booleano y persistir solo si es `true`. Registrar los 403 (bot bloqueado) como `warn`.

### 2.6 ⚪ [C] `/pausar` inserta filas falsas de "ya enviado"

[src/commands/pause.ts:20-27](src/commands/pause.ts:20)

**Problema.**

- Depende de la clave defectuosa de 2.2, así que deja de funcionar en cuanto la cambies.
- No hay forma de deshacerlo.
- Solo pausa el día de hoy.
- Los umbrales `[15, 10, 5]` están duplicados aquí y en `checker.ts`.

**Solución.**

- Añadir una columna `pausedUntil` (DATEONLY) en `Subscription`, y que el checker la respete.
- Añadir `/pausar [n días]` y `/reanudar`.
- Definir los umbrales como una constante compartida.

### 2.7 ⚪ [C] Peticiones duplicadas y trabajo inútil cada minuto

[src/services/stopService.ts:79-99](src/services/stopService.ts:79)

**Problema.**

- Cada suscripción hace su propio POST y su propio `Stop.upsert` cada minuto, aunque compartan parada.
- También se consulta para suscripciones pausadas o que ya han recibido todos sus avisos.

**Solución.**

- Agrupar por `stopId`, con una caché de 30-60 s.
- Saltarse antes de hacer el fetch las suscripciones pausadas o ya completas.
- No hacer `upsert` desde el checker.

### 2.8 ⚪ [P] Ejecuciones solapadas pueden enviar avisos duplicados

[src/services/scheduler.ts:9](src/services/scheduler.ts:9)

**Problema.** Si un tick tarda más de un minuto, por ejemplo por un timeout de 10 s en varias paradas, dos ejecuciones pueden coincidir. La secuencia `findOne → send → create` no es atómica.

**Solución.** `{ timezone, noOverlap: true }`, siempre junto con el envoltorio de 1.3 y el índice único de 2.2.

### 2.9 ⚪ [C] Franjas que cruzan medianoche

[src/services/notification/checker.ts:30-32](src/services/notification/checker.ts:30)

**Problema.** El validador acepta `22:00-01:00`, pero el checker no puede cumplirla nunca (ver 4.4).

**Solución.** Rechazar `from >= to` y pedir al usuario que la divida en dos franjas.

### 2.10 ⚪ [C] La tabla `DailyNotifications` crece sin límite

[src/db/models.ts:57-64](src/db/models.ts:57)

**Problema.** No tiene índice ni se limpia nunca.

**Solución.** Crear el índice compuesto de 2.2 y una limpieza diaria de las filas anteriores a hoy.

---

## 3. Telegraf, wizards y UX

### 3.1 🟡 [C] Dentro de un wizard no se puede cancelar y los comandos cuentan como respuestas

[src/commands/subscribe.ts:46](src/commands/subscribe.ts:46), [src/bot.ts:36](src/bot.ts:36)

**Problema.**

- Si escribes `/parada` en el paso "¿Qué línea?", se guarda `"/parada"` como línea.
- No existe `/cancelar` ni TTL de escena.

**Solución.**

- Crear el stage con TTL: `new Scenes.Stage([...], { ttl: 600 })`.
- Añadir `stage.command('cancelar', ctx => ctx.scene.leave())`.
- En cada paso, rechazar los textos que empiezan por `/`.

### 3.2 🟡 [C] Cada error de validación expulsa del wizard

[src/commands/subscribe.ts:33-36](src/commands/subscribe.ts:33), [71-74](src/commands/subscribe.ts:71), [110-112](src/commands/subscribe.ts:110)

**Problema.** Una errata en el último paso hace perder la parada, la línea y los días ya introducidos.

**Solución.** Responder con el error y un ejemplo y hacer `return;` sin llamar a `wizard.next()`. El wizard se queda en el mismo paso y el siguiente mensaje se vuelve a validar.

### 3.3 🟡 [C] Los errores de red o de BD se presentan como errores del usuario

[src/commands/subscribe.ts:33](src/commands/subscribe.ts:33), [110](src/commands/subscribe.ts:110)

**Problema.**

- Un timeout de la web aparece como "Número de parada no válido".
- Un fallo en `Subscription.create` aparece como "Formato de franjas inválido".
- No se registra nada en el log.

**Solución.** Validar en un try/catch y hacer la E/S en otro distinto, con `logger.error` y el mensaje "No he podido consultar/guardar, inténtalo más tarde".

### 3.4 🟡 [P] Una parada inexistente se guarda con id y nombre vacíos

[src/services/stopService.ts:47-52](src/services/stopService.ts:47), [src/commands/subscribe.ts:25](src/commands/subscribe.ts:25)

**Problema.** El `stopId` que se guarda es el leído de la cabecera HTML, no el que ha validado el usuario. Si la web no devuelve la cabecera, se hace `upsert` de un `Stop` con id `''` y se crea una suscripción con `stopId: ''`.

**Solución.**

- Usar siempre el `stopId` validado.
- En `fetchStopInfo`, lanzar `StopNotFoundError` cuando `stopName` está vacío, antes de cualquier `upsert`.
- En `replyStopInfo`, responder "Parada no encontrada".

### 3.5 🟡 [C] La línea se compara literalmente y distingue mayúsculas

[src/commands/subscribe.ts:46](src/commands/subscribe.ts:46), [src/services/stopService.ts:98](src/services/stopService.ts:98)

**Problema.** Si te suscribes a `c1` y la web devuelve `C1`, el aviso no se dispara nunca. Tampoco se valida que la línea pase por esa parada.

**Solución.**

- Normalizar en los dos sitios con `trim().toUpperCase().replace(/\s+/g, '')`.
- En el paso 2, ofrecer como botones (`Markup.keyboard`) las líneas obtenidas en el paso 1.

### 3.6 🟡 [C] No hay forma de ver ni borrar suscripciones

[src/bot.ts:49-68](src/bot.ts:49)

**Problema.** `active` nunca pasa a `false`. Para darse de baja hay que editar la base de datos a mano. Además, nada impide crear suscripciones idénticas, y cada una duplica los avisos ([subscribe.ts:90](src/commands/subscribe.ts:90)).

**Solución.**

- `/missuscripciones` con botones inline "Eliminar" (`bot.action(/^del:(\d+)$/)`, comprobando que `sub.userId === ctx.from.id`).
- `/reanudar`.
- Comprobar duplicados antes de crear una suscripción.

### 3.7 🟡 [C] Autorización por un username fijado en el código

[src/bot.ts:11-19](src/bot.ts:11)

**Problema.** Los usernames se pueden cambiar o liberar, y alguien podría quedarse con el tuyo.

**Solución.**

- Usar `ALLOWED_USER_IDS` en `.env`, parseado en `config.ts` como `Set<number>`, y comprobarlo contra `ctx.from.id`.
- Registrar el `from.id` de los usuarios rechazados.
- Responder solo en chats privados (`ctx.chat?.type === 'private' && ctx.message`). Ahora mismo responde a cualquier update de un desconocido, también en grupos, y esa respuesta puede fallar y tumbar el bot (1.1).

### 3.8 ⚪ [C] Orden de los middlewares

[src/bot.ts:38-46](src/bot.ts:38)

**Problema.** El orden actual es session → stage → allowedUsers → logging. Por eso:

- los rechazos nunca se registran;
- cada desconocido recibe una sesión en memoria;
- el logging va después de la autorización.

**Solución.** Usar el orden logging mínimo → allowedUsers → session → stage → comandos.

### 3.9 ⚪ [C] Datos del wizard en `ctx.session` que no se limpian

[src/bot.ts:21-26](src/bot.ts:21)

**Problema.** Los datos del wizard se guardan en `ctx.session` y no se borran al salir.

**Solución.** Usar `ctx.wizard.state`, que se limpia al salir de la escena, con una interfaz tipada y un cast.

### 3.10 ⚪ [C] Pequeñas mejoras de comandos

- **`/parada 1234` ignora el argumento** ([bot.ts:51](src/bot.ts:51)). Usar `ctx.payload` y abrir el wizard solo si viene vacío.
- **`/1234` tiene un catch inútil** ([bot.ts:55-65](src/bot.ts:55)). El atajo funciona, pero ese catch es inalcanzable para la validación y su mensaje engaña. Un `bot.hears(/^\/?(\d{1,6})$/)` aceptaría también `1234` sin barra.
- **Mensajes sin respuesta.** El texto libre y los comandos desconocidos no reciben respuesta. Añadir al final un `bot.on('message', …)` que conteste "No te entiendo, usa /help".
- **Menú de comandos vacío.** Falta llamar a `bot.telegram.setMyCommands([...])` al arrancar. Usar la misma lista para generar `/help`.
- **`/misparadas` es global** ([listStops.ts:6](src/commands/listStops.ts:6)). Lista todas las paradas de la BD, incluidas las que consulta el scheduler, no las del usuario. Añadir una tabla `UserStop(userId, stopId, lastQueriedAt)` o quitar el comando.

---

## 4. Scraping, datos y validación

### 4.1 ⚪ [C] La regex del destino nunca quita el número de línea

[src/services/stopService.ts:63](src/services/stopService.ts:63)

**Problema.** `new RegExp('^${line}\\s*')` usa comillas simples, así que `${line}` es texto literal y nunca se sustituye. Comprobado: `"4 Destino"` sigue siendo `"4 Destino"`.

**Solución.** Usar `rawDest.startsWith(line + ' ') ? rawDest.slice(line.length).trimStart() : rawDest`. Así se evita además que la línea `4` se coma el principio de un destino como `40 Viviendas`. Activar la regla de ESLint `no-template-curly-in-string`.

### 4.2 🟡 [C] Cambios en la web rompen el bot en silencio

[src/services/stopService.ts:43-74](src/services/stopService.ts:43)

**Problema.** Si cambia el HTML, `parseHTML` devuelve listas vacías, `/parada` dice "No hay salidas" y los avisos dejan de llegar sin ningún error.

**Solución.**

- Si falta `.mainhead`, lanzar `ScrapeFormatError` con un fragmento del HTML en el log.
- Llevar un contador de fallos consecutivos y avisar al propietario por Telegram como mucho una vez al día.

### 4.3 ⚪ [P] Filas raras en la tabla

- **Minutos no numéricos** ([stopService.ts:66](src/services/stopService.ts:66)). Si la web muestra texto como "Llegando", `parseInt` da `NaN`, y el bot muestra "NaN min".
- **Filas de cabecera o separadoras** ([stopService.ts:56](src/services/stopService.ts:56)). Si `.tf .tfr` incluye alguna, se convierte en un bus falso.

**Solución.**

- Usar `minutes: number | null` y mostrar el texto crudo cuando no sea un número.
- Añadir `if (!line) return;` dentro del `each`.
- Guardar un HTML real como fixture antes de tocar los selectores.

### 4.4 🟡 [C] `parseTimeSlots` acepta franjas imposibles y rechaza entradas naturales

[src/utils/validation.ts:42-50](src/utils/validation.ts:42)

**Problema.**

- Acepta `25:99-26:00`, `09:00-08:00` y `22:00-01:00`.
- Rechaza `9:00-10:00`, `06:30 - 09:00` y `06:30–09:00` (con guion largo).

**Solución.**

- Separar con `/\s*[-–—]\s*/`.
- Aceptar `H:MM` y normalizar a `HH:MM`, porque el checker compara cadenas.
- Validar los rangos de hora y minuto y que `from < to`.
- Poner ejemplos en el mensaje de error.

### 4.5 ⚪ [C] `parseDays` y `validateStopId`

[src/utils/validation.ts:7-28](src/utils/validation.ts:7)

**Problemas.**

- `parseDays` acepta duplicados (`l,l,l`).
- Rechaza separadores habituales (`L M X`) y una coma final (`L,M,`).
- La comprobación `days.length === 0` nunca se cumple.
- `validateStopId` acepta `0` y longitudes arbitrarias.

**Solución.**

- Separar con `/[\s,;]+/`, eliminar duplicados y aceptar rangos como `L-V`.
- Validar el número de parada con `^\d{1,6}$` y normalizarlo.

### 4.6 ⚪ [C] `Stop.lines` se sobrescribe en cada consulta

[src/services/stopService.ts:82-86](src/services/stopService.ts:82)

**Problema.** Solo guarda las líneas que llegan en ese momento, y además con duplicados.

**Solución.** Fusionar con lo guardado usando `[...new Set(...)]`, o eliminar la columna.

### 4.7 ⚪ [C] Petición HTTP mejorable

[src/services/stopService.ts:28-31](src/services/stopService.ts:28)

**Problema.** No envía un User-Agent identificable, no tiene reintentos y no limita el tamaño de la respuesta.

**Solución.** Con Bun se puede cambiar `axios` por `fetch` con `AbortSignal.timeout` y comprobar `resp.ok`. Así sobra una dependencia.

### 4.8 ⚪ [C] Esquema y persistencia

- **Sin migraciones** ([db/index.ts:6](src/db/index.ts:6)). `sequelize.sync()` no aplica columnas ni índices nuevos a una BD existente, así que los cambios de 2.2 y 2.6 lo necesitan. Opciones: Umzug, un `sync({ alter: true })` puntual o, como la BD local está vacía, borrarla.
- **Ruta relativa al directorio de trabajo** ([models.ts:5](src/db/models.ts:5)). `./private/db.sqlite` depende de desde dónde se arranque el proceso. Arrancado desde otro sitio, crea en silencio una BD vacía. Usar `process.env.DB_PATH ?? path.join(import.meta.dir, '../../private/db.sqlite')` y registrar la ruta absoluta al arrancar.
- **JSON guardado como TEXT** ([models.ts:45-46](src/db/models.ts:45)). Con el try/catch de 1.3 basta. Los getters y setters tipados son opcionales.
- **Simplificación opcional.** Sequelize con el addon nativo `sqlite3` pesa mucho para tres tablas en Bun. `bun:sqlite` directamente, o Drizzle con `bun:sqlite`, también da migraciones y tipos.

---

## 5. Configuración, seguridad y operaciones

### 5.1 ⚪ [C] Variables de entorno sin validar

[src/config.ts:4-6](src/config.ts:4)

**Problema.**

- `TG_TOKEN!` y `URL!` usan aserciones no nulas, así que si faltan el fallo aparece tarde y con un error confuso.
- El nombre `URL` es demasiado genérico y otra variable del entorno puede pisarlo.

**Solución.**

- Renombrar a `BUS_STOP_URL`.
- Validar al arrancar, con zod o a mano, y terminar con un mensaje claro si falta algo.
- Con Bun, `import 'dotenv/config'` sobra, porque Bun carga `.env` solo.

### 5.2 ⚪ [C] Logs con datos personales y demasiado ruido

[src/bot.ts:43-46](src/bot.ts:43), [src/services/stopService.ts:24-36](src/services/stopService.ts:24)

**Problema.**

- Se registra el update completo de Telegram en nivel `info`, con nombres y textos.
- Cada scrape escribe dos líneas `info` por minuto.

**Solución.**

- Registrar solo `{updateId, type, fromId}` en nivel `debug`.
- Registrar los rechazos en `warn`.
- Pasar los logs del scraper a `debug`.

### 5.3 ⚪ [C] El token y la BD están en una carpeta sincronizada por Nextcloud, y no hay repositorio git

[.gitignore:21](.gitignore:21)

**Problema.** Como no es un repositorio git, `.gitignore` no protege nada. El token real del bot se sincroniza a todos los dispositivos de Nextcloud.

**Solución.**

- Ejecutar `git init`.
- Añadir `.env.example`.
- Excluir `.env` y `private/` en `.sync-exclude.lst`, o sacar la BD fuera con `DB_PATH`.
- Rotar el token en BotFather si la carpeta de Nextcloud está compartida.

### 5.4 ⚪ [C] Patrones de `.gitignore` rotos

[.gitignore:7](.gitignore:7), [17-18](.gitignore:17)

**Problema.**

- `_.log` y `report.[0-9]_.[0-9]_…` son versiones de `*.log` y `report.[0-9]*…` que quedaron rotas al copiarlas desde markdown.
- `/!dist/` no hace nada.

**Solución.** Corregir los dos patrones, borrar la línea 7 y añadir `*.sqlite*`.

---

## 6. Tooling, dependencias y tests

### 6.1 ⚪ [C] El paso de build sobra con Bun y diverge del tsconfig principal

[package.json:8-9](package.json:8), `tsconfig.build.json`, `dist/`

**Problema.**

- `tsconfig.build.json` compila a CommonJS con reglas más laxas (sin `noUncheckedIndexedAccess`).
- `start` ejecuta un `dist/` que puede estar desactualizado: es de mayo de 2025.

**Solución.**

- Usar `"start": "bun src/main.ts"` y `"typecheck": "tsc --noEmit"`.
- Borrar `tsconfig.build.json` y `dist/`.

### 6.2 ⚪ [C] Restos en `package.json`

[package.json:3](package.json:3), [16](package.json:16), [28-29](package.json:28)

- `"module": "index.ts"` apunta a un archivo que no existe.
- `eslint-config-prettier` y `eslint-plugin-prettier` están en `dependencies`; deberían estar en `devDependencies`.
- `@types/bun` está como `"latest"`; conviene fijarlo.
- Falta `"engines": { "bun": ">=1.2" }`.

### 6.3 ⚪ [C] El lockfile tiene unos 19 meses

Hay versiones antiguas de axios y otras dependencias, aunque el riesgo es bajo porque la URL viene de `.env`.

**Solución.** Ejecutar `bun update`, volver a probar y hacer una auditoría periódica, con Renovate o Dependabot en cuanto haya repositorio.

### 6.4 ⚪ [P] ESLint sin reglas con información de tipos

[eslint.config.js:17](eslint.config.js:17)

**Problema.** No se detectan las promesas sin `await`.

**Solución.** Usar `recommendedTypeChecked` con `projectService: true` y activar `no-floating-promises` y `no-misused-promises`.

### 6.5 🟡 [C] No hay ningún test

Lo más valioso, `parseHTML` y la decisión de cuándo avisar, no está exportado o no es una función pura.

**Solución.** Usar `bun test` con `"test": "bun test"`, en este orden:

1. Tablas de casos para `validateStopId`, `parseDays` y `parseTimeSlots`, con los casos ya mencionados arriba.
2. Exportar `parseHTML` y probarlo con un HTML real guardado en `test/fixtures/`.
3. Extraer la decisión de avisar a una función pura, `shouldNotify(now, sub, bus, sent)`, y probar las franjas, los umbrales, los saltos de la estimación y la zona horaria.

### 6.6 ⚪ [C] README incompleto

[README.md](README.md)

Falta documentar:

- el despliegue (servicio y reinicio);
- `ALLOWED_USER_IDS`;
- la ubicación de la BD;
- la lista de comandos;
- cómo funcionan los avisos;
- `.env.example`.

---

## Hallazgo refutado

**"Un clon limpio falla al arrancar porque `private/` no existe."** Es falso: sequelize 6.37.7 crea el directorio con `fs.mkdirSync(..., { recursive: true })`. El problema real de esa línea es la ruta relativa al directorio de trabajo (4.8).

## Orden sugerido

1. **Estabilidad (1.1-1.3).** Unas 20 líneas; evita las caídas.
2. **Motor de notificaciones (2.x)** en el orden indicado, con los tests de 6.5 escritos a la vez.
3. **UX de los wizards** (3.1-3.6).
4. **Autorización y configuración** (3.7, 5.1-5.4).
5. **Tooling** (6.1-6.4) y README.
