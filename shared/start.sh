#!/bin/bash
# start.sh – Copia archivos actualizados y reinicia el servicio
set -e

APP_DIR="/home/vagrant/app"
SHARED_DIR="/home/vagrant/shared"

echo "=== Copiando archivos actualizados ==="
for f in server.js agent.html broadcaster.html listener.html broadcaster.js listener.js vite.config.js package.json mediasoup-app.service; do
  [ -f "$SHARED_DIR/$f" ] && cp -f "$SHARED_DIR/$f" "$APP_DIR/" && echo "  $f"
done
[ -d "$SHARED_DIR/public" ] && cp -rf "$SHARED_DIR/public" "$APP_DIR/"

echo "=== Copiando configuracion de Asterisk ==="
sudo cp "$SHARED_DIR/asterisk/"*.conf /etc/asterisk/
sudo cp "$SHARED_DIR/agi-bin/"*.py /var/lib/asterisk/agi-bin/
sudo chmod +x /var/lib/asterisk/agi-bin/*.py

echo "=== Instalando dependencias npm ==="
cd "$APP_DIR"
npm install 2>&1 | tail -3

echo "=== Reiniciando servicios ==="
sudo systemctl restart asterisk    && echo "  Asterisk reiniciado"
sudo cp "$APP_DIR/mediasoup-app.service" /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable mediasoup-app
sudo systemctl restart mediasoup-app && echo "  mediasoup-app reiniciado"

echo ""
echo "========================================================"
echo "  Panel: http://192.168.56.10:3000/agent.html"
echo "  Logs : sudo journalctl -u mediasoup-app -f"
echo "========================================================"
