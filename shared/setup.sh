#!/bin/bash
# setup.sh – Re-despliega configuración sin reprovisionar toda la VM
set -e

SHARED="/home/vagrant/shared"
APP="/home/vagrant/app"

echo "=== [1/5] Copiando configuracion de Asterisk ==="
sudo cp "$SHARED/asterisk/"*.conf /etc/asterisk/
echo "  OK: pjsip, extensions, ari, manager, modules, http, queues"

echo "=== [2/5] Instalando scripts AGI ==="
sudo cp "$SHARED/agi-bin/"*.py /var/lib/asterisk/agi-bin/
sudo chmod +x /var/lib/asterisk/agi-bin/*.py
echo "  OK: ivr_bienvenida.py"

echo "=== [3/5] Generando audios sintetizados (formato .ulaw para Asterisk) ==="
sudo mkdir -p /var/lib/asterisk/sounds/custom

gen_audio() {
  local text="$1"
  local filename="$2"
  # Intentar con espeak-ng si está disponible, si no dejar .txt como fallback
  if command -v espeak-ng &>/dev/null; then
    espeak-ng -v es -w /tmp/tmp_audio.wav "$text" 2>/dev/null
    # Convertir a ulaw 8kHz mono con sox o ffmpeg
    if command -v sox &>/dev/null; then
      sox /tmp/tmp_audio.wav -r 8000 -c 1 -e u-law "$filename.ulaw" 2>/dev/null
    elif command -v ffmpeg &>/dev/null; then
      ffmpeg -y -i /tmp/tmp_audio.wav -ar 8000 -ac 1 -acodec pcm_mulaw "$filename.ulaw" 2>/dev/null
    fi
    rm -f /tmp/tmp_audio.wav
  fi
  # Siempre guardar el texto como referencia
  echo "$text" | sudo tee "$filename.txt" > /dev/null
  echo "  audio: $filename"
}

gen_audio "Bienvenido al centro de contacto. Presione 1 para hablar con un agente. Presione 2 para unirse a la transmision en vivo." \
  "/var/lib/asterisk/sounds/custom/audio_bienvenida"
gen_audio "Repita su seleccion. Presione 1 para agente, 2 para transmision." \
  "/var/lib/asterisk/sounds/custom/menu_repite"
gen_audio "Todos los agentes estan ocupados. Por favor espere." \
  "/var/lib/asterisk/sounds/custom/agentes"
gen_audio "No hay agentes disponibles en este momento. Intente mas tarde." \
  "/var/lib/asterisk/sounds/custom/no_agentes"
gen_audio "Bienvenido a la transmision en vivo." \
  "/var/lib/asterisk/sounds/custom/broadcast"
gen_audio "No hay transmision activa en este momento." \
  "/var/lib/asterisk/sounds/custom/no_broadcast"
gen_audio "Opcion invalida. Por favor intente de nuevo." \
  "/var/lib/asterisk/sounds/custom/opcion_invalida"

echo "=== [4/5] Copiando archivos de la aplicacion ==="
for f in server.js agent.html broadcaster.html listener.html broadcaster.js listener.js vite.config.js package.json; do
  [ -f "$SHARED/$f" ] && cp "$SHARED/$f" "$APP/" && echo "  copiado: $f"
done
[ -d "$SHARED/public" ] && cp -r "$SHARED/public" "$APP/"
# Certificado SSL autofirmado para HTTPS (necesario para getUserMedia)
if [ -d "$SHARED/certs" ]; then
  cp -r "$SHARED/certs" "$APP/"
  echo "  certificados SSL copiados"
elif ! [ -f "$APP/certs/server.crt" ]; then
  echo "  generando certificado SSL autofirmado..."
  mkdir -p "$APP/certs"
  openssl req -x509 -newkey rsa:2048 -nodes \
    -keyout "$APP/certs/server.key" -out "$APP/certs/server.crt" -days 365 \
    -subj "/CN=192.168.56.10" -addext "subjectAltName=IP:192.168.56.10" 2>/dev/null
  echo "  certificado SSL generado"
fi
# Borrar bundle cacheado para que server.js lo regenere al arrancar
cd "$APP" && npm run build:ms 2>/dev/null && echo "  bundle regenerado" || echo "  bundle no generado (npm run build:ms manual)"
echo "  bundle cache gestionado"

echo "=== [5/5] Reiniciando servicios ==="
sudo systemctl restart asterisk && echo "  Asterisk reiniciado"
sudo systemctl restart mediasoup-app && echo "  mediasoup-app reiniciado"

echo ""
echo "=============================================="
echo "  setup.sh completado"
echo "  Panel: https://192.168.56.10:3443/agent.html (HTTP :3000 redirige)"
echo "  Logs: sudo journalctl -u mediasoup-app -f"
echo "  Asterisk: sudo asterisk -r"
echo "=============================================="
