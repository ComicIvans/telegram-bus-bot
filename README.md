# 🚍 Bot Autobús Granada

Bot de Telegram para consultar cuándo pasan los próximos autobuses urbanos de Granada y recibir avisos antes de que lleguen a tu parada.

**AVISO:** Este proyecto solo usa datos públicos de la web [Flota en Movimiento](https://www.transportesrober.com/flotamovimiento/paradas.htm). El autor no se responsabiliza de cambios en la web de origen ni de usos indebidos de la información.

## Qué hace

- **Consultar una parada**: escríbele el número (`1512`) o usa `/parada 1512`. Cada respuesta tiene un botón **🔄 Actualizar** y otro **🔔 Crear aviso**.
- **Buscar paradas por nombre**: escribe parte del nombre (`catedral`) o usa `/buscar catedral`. Si solo hay una coincidencia, la muestra directamente; si hay pocas, salen como botones, y si hay muchas, como enlaces `/1512`. Cada línea de la respuesta enlaza a sus paradas (`/linea_4`).
- **Líneas**: `/lineas` lista todas las líneas y `/linea 4` (o tocar `/linea_4`) muestra sus paradas en orden, con los transbordos.
- **Paradas recientes**: `/misparadas` muestra tus últimas paradas consultadas como botones.
- **Avisos**: `/suscribir` te guía para elegir parada, línea, días y franjas horarias. El bot te avisa 15, 10 y 5 minutos antes de que llegue cada autobús de esa línea dentro de tus franjas, una sola vez por umbral aunque la estimación oscile o el autobús se quede parado. Una franja puede cruzar la medianoche (`23:00-01:00`): la parte de después de las 00:00 cuenta como la noche del día en que empezó.
  - `/missuscripciones`: ver y borrar avisos.
  - `/pausar` (solo hoy) o `/pausar 3` (3 días); `/reanudar` para reactivarlos.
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

| Variable            | Obligatoria | Por defecto                                        | Descripción                                                         |
| ------------------- | ----------- | -------------------------------------------------- | ------------------------------------------------------------------- |
| `TG_TOKEN`          | Sí          |                                                    | Token del bot.                                                      |
| `ALLOWED_USER_IDS`  | Recomendada |                                                    | IDs numéricos autorizados, separados por comas.                     |
| `ALLOWED_USERNAMES` | No          |                                                    | Alternativa por nombre de usuario (se puede cambiar; menos segura). |
| `LOG_LEVEL`         | No          | `info`                                             | `error`, `warn`, `info`, `debug` o `silent`.                        |
| `DB_PATH`           | No          | `private/db.sqlite`                                | Ruta de la base de datos (relativa a la carpeta del proyecto).      |
| `NOTIFY_THRESHOLDS` | No          | `15,10,5`                                          | Minutos de antelación de los avisos.                                |
| `TRANSIT_BASE_URL`  | No          | `https://www.transportesrober.com/flotamovimiento` | Base de la web de origen.                                           |
| `TRANSIT_STOP_URL`  | No          | `<TRANSIT_BASE_URL>/paradas.htm`                   | Formulario de consulta de paradas. Sustituye a la antigua `URL`.    |

## Despliegue

El bot debe ejecutarse bajo un gestor que lo reinicie si se cae. Ejemplo con systemd (`/etc/systemd/system/telegram-bus-bot.service`):

```ini
[Unit]
Description=Bot de autobuses de Granada
After=network-online.target

[Service]
WorkingDirectory=/opt/telegram-bus-bot
ExecStart=/usr/bin/node --env-file-if-exists=.env src/main.ts
Restart=always
RestartSec=5
User=telegram-bus-bot

[Install]
WantedBy=multi-user.target
```

Al arrancar, el bot migra la base de datos si hace falta. La base de datos de la versión anterior, la que usaba Sequelize, se importa sola, y antes se guarda una copia (`db.sqlite.bak-v0`). Si había suscripciones duplicadas (misma parada y línea), se queda la última que se modificó; el registro dice cuántas se han importado.

## Desarrollo

```bash
pnpm check       # typecheck + lint + tests
pnpm test        # solo tests (node:test)
pnpm format      # Prettier
```

- `src/transit/`: cliente y parser de la web de origen. Los tests usan copias reales de sus páginas en `test/fixtures/`.
- `src/notifications/`: decide y envía los avisos. La lógica está en funciones puras (`logic.ts`) para poder probarla.
- `src/db/`: SQLite con migraciones (`PRAGMA user_version`).
- `src/bot/`: comandos, asistentes y botones de Telegram.

### Sobre la web de origen

- El bot solo usa los formularios POST que usa la propia web (`paradas.htm` y `linea_paradas.php`), con un User-Agent identificable y caché: unos 20 s por parada, y las búsquedas y líneas más tiempo.
- La web protege sus páginas GET con un reto anti-bots. El bot no intenta saltárselo. Por eso la lista de líneas está en `src/transit/lines.ts` y se mantiene a mano.
- Si la web deja de responder o cambia de formato durante varias comprobaciones seguidas, el bot avisa a los usuarios (como mucho una vez al día) y vuelve a avisar cuando se recupera.
