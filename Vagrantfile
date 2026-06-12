# -*- mode: ruby -*-
# vi: set ft=ruby :

Vagrant.configure("2") do |config|

  config.vm.box      = "ubuntu/jammy64"
  config.vm.hostname = "mediasoup-vm"

  # IP privada fija (para Zoiper / softphones en la LAN)
  config.vm.network "private_network", ip: "192.168.56.10"

  # Puertos TCP
  config.vm.network "forwarded_port", guest: 3000, host: 3000   # App Node.js (HTTP → redirige a HTTPS)
  config.vm.network "forwarded_port", guest: 3443, host: 3443   # App Node.js (HTTPS — micrófono)
  config.vm.network "forwarded_port", guest: 8088, host: 8088   # ARI / HTTP
  config.vm.network "forwarded_port", guest: 8089, host: 8089   # PJSIP WebSocket

  # SIP UDP
  config.vm.network "forwarded_port", guest: 5060, host: 5060, protocol: "udp"

  # RTP UDP para mediasoup WebRTC
  (40000..40050).each do |p|
    config.vm.network "forwarded_port", guest: p, host: p, protocol: "udp"
  end

  config.vm.provider "virtualbox" do |vb|
    vb.name   = "mediasoup-vm"
    vb.memory = 4096
    vb.cpus   = 4
  end

  # Carpeta compartida: todo el código fuente
  config.vm.synced_folder "./shared", "/home/vagrant/shared", create: true

  $script = <<-SCRIPT
    set -e
    export DEBIAN_FRONTEND=noninteractive

    echo "=== [1/10] Actualizando paquetes ==="
    sudo apt-get update -y -qq

    echo "=== [2/10] Instalando dependencias base ==="
    sudo apt-get install -y \
      git curl wget build-essential \
      software-properties-common \
      python3 python3-pip \
      libssl-dev libncurses5-dev \
      libxml2-dev libsqlite3-dev \
      uuid-dev libjansson-dev \
      libedit-dev pkg-config \
      libasound2-dev \
      espeak-ng sox \
      2>&1 | tail -3

    echo "=== [3/10] Instalando Node.js 22.x ==="
    curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - > /dev/null 2>&1
    sudo apt-get install -y nodejs 2>&1 | tail -3
    echo "  Node: $(node --version) | npm: $(npm --version)"

    echo "=== [4/10] Descargando e instalando Asterisk 20 ==="
    if ! command -v asterisk &>/dev/null; then
      cd /usr/src
      sudo rm -rf asterisk-20.*/ asterisk-20-current.tar.gz
      sudo wget -q https://downloads.asterisk.org/pub/telephony/asterisk/asterisk-20-current.tar.gz
      sudo tar -xzf asterisk-20-current.tar.gz
      cd asterisk-20.*/
      sudo ./configure --with-jansson-bundled --with-crypto --with-ssl > /dev/null 2>&1
      sudo make -j$(nproc) > /dev/null 2>&1
      sudo make install > /dev/null 2>&1
      sudo make samples > /dev/null 2>&1
      sudo make config > /dev/null 2>&1
      sudo ldconfig
      echo "  Asterisk: $(asterisk -V 2>&1)"
    else
      echo "  Asterisk ya instalado: $(asterisk -V 2>&1)"
    fi

    echo "=== [5/10] Creando carpetas del proyecto ==="
    sudo mkdir -p /etc/asterisk
    sudo mkdir -p /var/lib/asterisk/agi-bin
    sudo mkdir -p /var/lib/asterisk/sounds/custom
    mkdir -p /home/vagrant/app

    echo "=== [6/10] Instalando dependencias npm ==="
    cp /home/vagrant/shared/package.json /home/vagrant/app/
    cd /home/vagrant/app
    npm install 2>&1 | tail -5
    # Borrar bundle cacheado para que se regenere con la versión correcta
    rm -f /home/vagrant/app/public/mediasoup-client.js

    echo "=== [7/10] Configurando Asterisk ==="
    sudo cp /home/vagrant/shared/asterisk/*.conf /etc/asterisk/
    sudo cp /home/vagrant/shared/agi-bin/*.py /var/lib/asterisk/agi-bin/
    sudo chmod +x /var/lib/asterisk/agi-bin/*.py

    # Generar audios sintetizados en formato ulaw (8kHz mono)
    gen_audio() {
      local text="$1"
      local outbase="$2"
      espeak-ng -v es -w /tmp/tmp_audio.wav "$text" 2>/dev/null || true
      if [ -f /tmp/tmp_audio.wav ]; then
        sox /tmp/tmp_audio.wav -r 8000 -c 1 -e u-law "${outbase}.ulaw" 2>/dev/null || true
        rm -f /tmp/tmp_audio.wav
      fi
      echo "$text" | sudo tee "${outbase}.txt" > /dev/null
    }

    gen_audio "Bienvenido al centro de contacto. Presione 1 para hablar con un agente. Presione 2 para unirse a la transmision en vivo." \
      "/var/lib/asterisk/sounds/custom/audio_bienvenida"
    gen_audio "Repita su seleccion. Presione 1 para agente, 2 para transmision." \
      "/var/lib/asterisk/sounds/custom/menu_repite"
    gen_audio "Todos los agentes estan ocupados. Por favor espere." \
      "/var/lib/asterisk/sounds/custom/agentes"
    gen_audio "No hay agentes disponibles en este momento." \
      "/var/lib/asterisk/sounds/custom/no_agentes"
    gen_audio "Bienvenido a la transmision en vivo." \
      "/var/lib/asterisk/sounds/custom/broadcast"
    gen_audio "No hay transmision activa en este momento." \
      "/var/lib/asterisk/sounds/custom/no_broadcast"
    gen_audio "Opcion invalida. Por favor intente de nuevo." \
      "/var/lib/asterisk/sounds/custom/opcion_invalida"

    echo "=== [8/10] Copiando archivos de la aplicacion ==="
    cd /home/vagrant/shared
    for f in server.js agent.html broadcaster.html listener.html broadcaster.js listener.js start.sh mediasoup-app.service vite.config.js; do
      [ -f "$f" ] && cp "$f" /home/vagrant/app/
    done
    [ -d public ] && cp -r public /home/vagrant/app/
    chmod +x /home/vagrant/app/start.sh

    echo "=== [9/10] Habilitando Asterisk ==="
    sudo systemctl enable asterisk 2>/dev/null || true
    sudo systemctl restart asterisk && echo "  Asterisk iniciado" || echo "  Asterisk: error al iniciar (revisar logs)"

    echo "=== [10/10] Instalando y arrancando servicio mediasoup-app ==="
    sudo cp /home/vagrant/shared/mediasoup-app.service /etc/systemd/system/
    sudo systemctl daemon-reload
    sudo systemctl enable mediasoup-app
    sudo systemctl restart mediasoup-app || echo "  App: error al iniciar (usa start.sh manualmente)"

    echo ""
    echo "========================================================"
    echo "  Provisionamiento completado"
    echo "========================================================"
    echo "  Panel de Agente : http://192.168.56.10:3000/agent.html"
    echo "  Broadcaster     : http://192.168.56.10:3000/broadcaster.html"
    echo "  Listener        : http://192.168.56.10:3000/listener.html"
    echo "  Estado app      : sudo systemctl status mediasoup-app"
    echo "  Logs app        : sudo journalctl -u mediasoup-app -f"
    echo "  Consola Asterisk: sudo asterisk -r"
    echo "  Re-desplegar    : cd /home/vagrant/shared && bash setup.sh"
    echo "========================================================"
  SCRIPT

  config.vm.provision "shell", inline: $script

end
