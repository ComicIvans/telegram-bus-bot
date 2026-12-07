#!/usr/bin/env bash
# Actualiza el bot a la última versión de main y lo reinicia.
#
# En el servidor, desde la carpeta del bot:  deploy/deploy.sh
# Desde tu equipo:  ssh -t server telegram-bus-bot/deploy/deploy.sh
#
# Pide la contraseña de sudo para reiniciar el servicio. Si han cambiado los
# servicios de systemd (deploy/*.service, deploy/*.timer), los reinstala.
# Con --force reinstala los servicios y reinicia aunque no haya nada nuevo.
set -euo pipefail

# Todo va dentro de main: bash lee el script entero antes de ejecutarlo, así
# que el git pull puede actualizar este mismo archivo sin problemas.
main() {
  APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
  SERVICE=telegram-bus-bot.service
  cd "$APP_DIR"

  if [[ $EUID -eq 0 ]]; then
    echo "Ejecútalo con el usuario del bot, no como root." >&2
    exit 1
  fi
  if [[ -n "$(git status --porcelain --untracked-files=no)" ]]; then
    echo "Hay cambios sin guardar en $APP_DIR; no actualizo:" >&2
    git status --short --untracked-files=no >&2
    exit 1
  fi

  before="$(git rev-parse HEAD)"
  git pull --ff-only --quiet
  after="$(git rev-parse HEAD)"
  if [[ "$before" == "$after" && "${1:-}" != --force ]]; then
    echo "Ya está en la última versión ($(git log --oneline -1)). Usa --force para reinstalar y reiniciar igualmente."
    exit 0
  fi
  git log --oneline "$before..$after"

  CI=true pnpm install --prod --frozen-lockfile

  if [[ "${1:-}" == --force ]] || {
    [[ "$before" != "$after" ]] &&
      ! git diff --quiet "$before" "$after" -- 'deploy/*.service' 'deploy/*.timer' 'deploy/install.sh'
  }; then
    echo "Reinstalo los servicios de systemd."
    sudo "$APP_DIR/deploy/install.sh"
    exit 0
  fi

  sudo systemctl restart "$SERVICE"
  sleep 3
  if systemctl is-active --quiet "$SERVICE"; then
    echo "✅ Bot actualizado a $(git log --oneline -1)."
  else
    echo "❌ El bot no ha arrancado." >&2
  fi
  journalctl -u "$SERVICE" -n 10 --no-pager -o cat 2>/dev/null ||
    echo "(Para ver los registros: sudo journalctl -u $SERVICE -n 30)"
  systemctl is-active --quiet "$SERVICE"
}

main "$@"
exit
