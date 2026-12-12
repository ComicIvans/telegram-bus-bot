# 🚍 Bot Autobús Granada

[![CI](https://github.com/ComicIvans/telegram-bus-bot/actions/workflows/ci.yml/badge.svg)](https://github.com/ComicIvans/telegram-bus-bot/actions/workflows/ci.yml)

Bot de Telegram para consultar cuándo pasan los próximos autobuses urbanos de Granada y recibir avisos antes de que lleguen a tu parada.

**AVISO:** Este proyecto solo usa datos públicos de la web [Flota en Movimiento](https://www.transportesrober.com/flotamovimiento/paradas.htm). El autor no se responsabiliza de cambios en la web de origen ni de usos indebidos de la información.

## Qué hace

- **Menú con botones**: debajo del cuadro de texto hay un menú fijo (🚏 Parada, ⭐ Mis paradas, 🔔 Mis avisos, ➕ Nuevo aviso, 🗺️ Líneas, ⏸️ Pausar) para no tener que usar comandos. Los comandos siguen funcionando, y tocar un botón del menú a mitad de un asistente lo deja y hace lo que pide el botón. Si no lo ves, envía `/start`.
- **Consultar una parada**: escríbele el número (`1512`) o usa `/parada 1512`. Cada respuesta tiene los botones **🔄 Actualizar**, **⏱️ Avisar ahora** y **🔔 Crear aviso fijo**.
- **Buscar paradas por nombre**: escribe parte del nombre (`catedral`) o usa `/buscar catedral`. Si solo hay una coincidencia, la muestra directamente; si hay pocas, salen como botones, y si hay muchas, como enlaces `/1512`. Cada línea de la respuesta enlaza a sus paradas (`/linea_4`).
- **Líneas**: `/lineas` lista todas las líneas y `/linea 4` (o tocar `/linea_4`) muestra sus paradas en orden, con los transbordos.
- **Paradas recientes**: `/misparadas` muestra tus últimas paradas consultadas como botones.
- **Avisos**: **➕ Nuevo aviso** (o `/suscribir`) te guía para elegir parada, línea, días y franjas horarias. La línea y los días se eligen con botones: los atajos L-V, Finde y Todos, o los días sueltos marcados y **Listo**. Las horas se escriben. El bot te avisa 15, 10 y 5 minutos antes de que llegue cada autobús de esa línea dentro de tus franjas, una sola vez por umbral aunque la estimación oscile o el autobús se quede parado. Una franja puede cruzar la medianoche (`23:00-01:00`): la parte de después de las 00:00 cuenta como la noche del día en que empezó.
  - Lo normal es dar unos días y unas franjas para todos ellos (`L-V` y `07:30-08:30, 14:00-15:00`).
  - Cada día puede tener sus propias franjas. Al guardar el aviso salen los botones **➕ Otros días con otras horas** y **✅ Así está bien**. Con ➕ eliges otros días y sus horas; los demás se quedan como estaban, y **🚫 Quitar estos días** deja de avisar esos días. También puedes escribir el horario de una vez en la pregunta de los días, una línea por grupo de días:
    ```
    L-V 07:30-08:30, 14:00-15:00
    S 10:00-12:00
    ```
  - Puedes tener varios avisos para la misma parada y línea (por ejemplo, para pausarlos o borrarlos por separado). Si sus horarios coinciden, solo te avisa una vez de cada autobús.
  - Cada aviso trae un botón **🔕 No avisar más hoy**, que silencia el resto del día los avisos de esa línea en esa parada (y cancela el aviso temporal que hubiera para ellas).
  - **Avisos temporales**: en una parada, **⏱️ Avisar ahora** vigila una línea solo durante un rato (15 min, 30 min, 1 h o 2 h). Avisa de los autobuses que lleguen en ese rato, con los mismos umbrales, y después se borra solo. No le afectan las pausas; su aviso trae un botón **🔕 Dejar de avisar** que lo cancela. Si creas otro para la misma parada y línea, sustituye al anterior.
  - **🔔 Mis avisos** (`/missuscripciones`): ver avisos, **✏️ cambiar** todo su horario, **➕** añadir o cambiar algunos días, o **🗑️** borrarlos.
  - **⏸️ Pausar**: pausa todos los avisos hoy, 3 días o una semana, o los reanuda. También con `/pausar 3` y `/reanudar`.
  - `/cancelar` sale de cualquier asistente a medias.
- **Acceso restringido** a los usuarios de `ALLOWED_USER_IDS`. A cualquier otra persona le responde con su ID de Telegram, para que puedas añadirlo.

## Requisitos

- **Node.js 22.18 o superior** (recomendado 24). Node ejecuta TypeScript directamente y trae SQLite integrado (`node:sqlite`): no hay paso de compilación.
- **pnpm**.

## Puesta en marcha

1. Instala las dependencias:

   ```bash
   pnpm install
   ```

2. Copia `.env.example` a `.env` y rellénalo:

   ```env
   TG_TOKEN=token_que_te_da_BotFather
   ALLOWED_USER_IDS=123456789
   LOG_LEVEL=info
   ```

   Si no sabes tu ID de Telegram, arranca el bot sin `ALLOWED_USER_IDS` y escríbele: te contestará con tu ID.

3. Arranca el bot:

   ```bash
   pnpm start      # producción
   pnpm dev        # desarrollo, se reinicia al guardar
   ```

### Variables de entorno

| Variable            | Obligatoria | Por defecto                                        | Descripción                                                                                                                   |
| ------------------- | ----------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `TG_TOKEN`          | Sí          |                                                    | Token del bot.                                                                                                                |
| `ALLOWED_USER_IDS`  | Recomendada |                                                    | IDs numéricos autorizados, separados por comas.                                                                               |
| `ALLOWED_USERNAMES` | No          |                                                    | Alternativa por nombre de usuario (se puede cambiar; menos segura).                                                           |
| `LOG_LEVEL`         | No          | `info`                                             | `error`, `warn`, `info`, `debug` o `silent`.                                                                                  |
| `DB_PATH`           | No          | `private/db.sqlite`                                | Ruta de la base de datos (relativa a la carpeta del proyecto). Con el servicio de `deploy/`, debe estar dentro de `private/`. |
| `BACKUP_DIR`        | No          | `private/backups`                                  | Carpeta de las copias de seguridad. Con el servicio de `deploy/`, debe estar dentro de `private/`.                            |
| `BACKUP_KEEP`       | No          | `14`                                               | Copias diarias que se conservan.                                                                                              |
| `NOTIFY_THRESHOLDS` | No          | `15,10,5`                                          | Minutos de antelación de los avisos.                                                                                          |
| `TRANSIT_BASE_URL`  | No          | `https://www.transportesrober.com/flotamovimiento` | Base de la web de origen.                                                                                                     |
| `TRANSIT_STOP_URL`  | No          | `<TRANSIT_BASE_URL>/paradas.htm`                   | Formulario de consulta de paradas. Sustituye a la antigua `URL`.                                                              |

## Despliegue

En el servidor, con el usuario que va a ejecutar el bot (no root):

```bash
git clone https://github.com/ComicIvans/telegram-bus-bot.git
cd telegram-bus-bot
pnpm install --prod --frozen-lockfile
cp .env.example .env   # y rellénalo
sudo deploy/install.sh
```

`deploy/install.sh` instala en systemd, a partir de las plantillas de `deploy/`:

- **`telegram-bus-bot.service`**: el bot. Arranca con el sistema y se reinicia si se cae. Está aislado: solo puede escribir en `private/` y no puede ganar privilegios.
- **`telegram-bus-bot-backup.timer`**: copia de seguridad diaria de la base de datos a las 04:30 en `private/backups/db-AAAA-MM-DD.sqlite`. Se conservan las 14 últimas (`BACKUP_KEEP`, en el `.env`). Si el servidor estaba apagado a esa hora, la hace al arrancar.

También añade el usuario del bot al grupo `systemd-journal`, para leer los registros sin sudo:

```bash
journalctl -u telegram-bus-bot -f
```

### Actualizar

```bash
deploy/deploy.sh                              # en el servidor
ssh -t server telegram-bus-bot/deploy/deploy.sh   # desde tu equipo
```

Trae la última versión de `main`, instala las dependencias y reinicia el bot (pide la contraseña de sudo). Si han cambiado los servicios de `deploy/`, los reinstala. Con `--force` reinstala los servicios y reinicia aunque no haya cambios (por ejemplo, si falló una instalación anterior).

### Copias de seguridad

- Hacer una a mano: `pnpm backup`. Se guarda aparte (`db-AAAA-MM-DD-HHMMSS-manual.sqlite`): no sustituye la copia diaria y no se borra sola.
- Restaurar una: para el bot (`sudo systemctl stop telegram-bus-bot`), copia la que quieras encima de `private/db.sqlite`, borra `private/db.sqlite-wal` y `private/db.sqlite-shm` si existen, y arráncalo.
- Las copias están en el mismo disco que la base de datos. Para tener una fuera del servidor, descárgalas de vez en cuando, por ejemplo con `scp server:telegram-bus-bot/private/backups/db-*.sqlite .`.

Al arrancar, el bot migra la base de datos si hace falta, y antes guarda una copia (`db.sqlite.bak-vN`). La base de datos de la versión anterior, la que usaba Sequelize, se importa sola. Si había suscripciones duplicadas (misma parada y línea), se queda la última que se modificó; el registro dice cuántas se han importado.

## Desarrollo

```bash
pnpm check       # typecheck + lint + tests
pnpm test        # solo tests (node:test)
pnpm format      # Prettier
pnpm backup      # copia de seguridad de la base de datos
```

GitHub Actions ejecuta `pnpm check` en cada push y pull request, con Node 22 y 24.

- `src/transit/`: cliente y parser de la web de origen. Los tests usan copias reales de sus páginas en `test/fixtures/`.
- `src/notifications/`: decide y envía los avisos. La lógica está en funciones puras (`logic.ts`) para poder probarla.
- `src/db/`: SQLite con migraciones (`PRAGMA user_version`).
- `src/bot/`: comandos, asistentes y botones de Telegram.

### Sobre la web de origen

- El bot solo usa los formularios POST que usa la propia web (`paradas.htm` y `linea_paradas.php`), con un User-Agent identificable y caché: unos 20 s por parada, y las búsquedas y líneas más tiempo.
- La web protege sus páginas GET con un reto anti-bots. El bot no intenta saltárselo. Por eso la lista de líneas está en `src/transit/lines.ts` y se mantiene a mano.
- Si la web deja de responder o cambia de formato durante varias comprobaciones seguidas, el bot avisa a los usuarios (como mucho una vez al día) y vuelve a avisar cuando se recupera.
