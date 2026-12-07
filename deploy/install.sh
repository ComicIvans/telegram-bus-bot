#!/usr/bin/env bash
# Instala (o actualiza) los servicios de systemd del bot:
#   - telegram-bus-bot.service: el bot.
#   - telegram-bus-bot-backup.timer: copia diaria de la base de datos.
# Además añade el usuario del bot al grupo systemd-journal para que pueda
# leer los registros sin sudo.
#
# Uso, desde la carpeta del bot:  sudo deploy/install.sh
# Variables opcionales: APP_USER (por defecto, el dueño de la carpeta) y
# NODE (por defecto, el node del PATH).
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
  echo "Hay que ejecutarlo con sudo: sudo $0" >&2
  exit 1
fi

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
APP_USER="${APP_USER:-$(stat -c %U "$APP_DIR")}"
NODE="${NODE:-$(command -v node || true)}"
UNIT_DIR=/etc/systemd/system
SERVICE=telegram-bus-bot.service
UNITS=(telegram-bus-bot.service telegram-bus-bot-backup.service telegram-bus-bot-backup.timer)

if [[ "$APP_USER" == root ]]; then
  echo "La carpeta $APP_DIR es de root: el bot no debe ejecutarse como root." >&2
  echo "Cambia su dueño o indica otro usuario con APP_USER=usuario." >&2
  exit 1
fi
if [[ -z "$NODE" || ! -x "$NODE" ]]; then
  echo "No encuentro node. Indica su ruta con NODE=/ruta/a/node." >&2
  exit 1
fi
if ! "$NODE" -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 18) ? 0 : 1)'; then
  echo "Hace falta Node 22.18 o superior; $NODE es $("$NODE" -v)." >&2
  exit 1
fi
if [[ ! -f "$APP_DIR/.env" ]]; then
  echo "Falta $APP_DIR/.env (tienes un ejemplo en .env.example)." >&2
  exit 1
fi

echo "Carpeta: $APP_DIR"
echo "Usuario: $APP_USER"
echo "Node:    $NODE ($("$NODE" -v))"

# El bot solo puede escribir en private/: tiene que existir y ser suyo, con
# todo lo de dentro (si antes se ejecutó como root, la base de datos o sus
# copias pueden ser de root).
install -d -m 700 -o "$APP_USER" -g "$APP_USER" "$APP_DIR/private"
chown -R "$APP_USER:$APP_USER" "$APP_DIR/private"

# Se preparan y comprueban en una carpeta temporal; solo si están bien se
# copian a $UNIT_DIR. La primera vez se guarda el servicio anterior como .bak.
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
for unit in "${UNITS[@]}"; do
  sed -e "s#@APP_DIR@#$APP_DIR#g" \
    -e "s#@USER@#$APP_USER#g" \
    -e "s#@NODE@#$NODE#g" \
    "$APP_DIR/deploy/$unit" >"$tmp/$unit"
done
systemd-analyze verify "${UNITS[@]/#/$tmp/}"
for unit in "${UNITS[@]}"; do
  if [[ -f "$UNIT_DIR/$unit" && ! -e "$UNIT_DIR/$unit.bak" ]] && ! cmp -s "$tmp/$unit" "$UNIT_DIR/$unit"; then
    cp -p "$UNIT_DIR/$unit" "$UNIT_DIR/$unit.bak"
    echo "Guardado el $unit anterior en $UNIT_DIR/$unit.bak"
  fi
  install -m 644 "$tmp/$unit" "$UNIT_DIR/$unit"
done

systemctl daemon-reload
systemctl enable "$SERVICE" telegram-bus-bot-backup.timer
systemctl restart "$SERVICE"
systemctl restart telegram-bus-bot-backup.timer

if ! id -nG "$APP_USER" | tr ' ' '\n' | grep -qx systemd-journal; then
  usermod -aG systemd-journal "$APP_USER"
  echo "Añadido $APP_USER al grupo systemd-journal (vuelve a iniciar sesión para que surta efecto)."
fi

sleep 3
if systemctl is-active --quiet "$SERVICE"; then
  echo "✅ Bot en marcha."
else
  echo "❌ El bot no ha arrancado. Últimos registros:" >&2
  journalctl -u "$SERVICE" -n 30 --no-pager >&2
  exit 1
fi
systemctl list-timers telegram-bus-bot-backup.timer --no-pager
