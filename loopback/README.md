# mediasoup Audio Loopback

Fase 1 del Contact Center: loopback de audio con mediasoup SFU.
Un productor envía audio → el servidor lo enruta → el consumidor lo recibe.

## Estructura

```
loopback/
├── Vagrantfile       ← define la VM
├── package.json      ← dependencias
├── vite.config.js    ← proxy Vite → Node
├── server.js         ← servidor Node (mediasoup + Socket.IO)
├── main.js           ← cliente JS (mediasoup-client)
├── index.html        ← interfaz web
└── public/
    └── sample.mp3    ← audio de prueba (debes copiarlo tú)
```

## Pasos para ejecutar

### 1. Agregar un MP3 de prueba
Copia cualquier archivo MP3 a:
```
loopback/public/sample.mp3
```

### 2. Levantar la VM (desde Windows, en esta carpeta)
```cmd
vagrant up
```
La primera vez tarda ~5 minutos (instala Node, compila mediasoup).

### 3. Conectarse a la VM
```cmd
vagrant ssh
cd ~/project
```

### 4. Terminal 1 — arrancar el servidor
```bash
npm run server
```
Debes ver:
```
✅ mediasoup worker listo (pid: XXXX)
✅ mediasoup router listo
🚀 servidor en puerto 3000
```

### 5. Terminal 2 — arrancar el cliente Vite
Abre una segunda sesión SSH:
```cmd
vagrant ssh
cd ~/project
npm run client
```
Debes ver:
```
VITE v8.x ready
  ➜  Local:   http://localhost:5173/
  ➜  Network: http://192.168.56.10:5173/
```

### 6. Abrir el navegador (desde Windows)
```
http://192.168.56.10:5173
```

### 7. Probar
Pulsa **Iniciar** y abre F12 → Consola.  
Si todo funciona verás en el log de la página:
```
✅ mp3 decodificado
✅ audio track obtenida
✅ RTP capabilities recibidas
✅ device cargado
✅ producer transport creado
🎵 producer creado
✅ consumer transport creado
🔊 consumer creado
🔥 LOOPBACK FUNCIONANDO
```

## Comandos útiles

```bash
# Ver logs del servidor en tiempo real
# (en la terminal donde corre npm run server)

# Apagar la VM
vagrant halt

# Volver a encender (sin reprovisionar)
vagrant up

# Destruir y recrear desde cero
vagrant destroy -f && vagrant up
```

## Siguiente fase
Una vez el loopback funciona, el siguiente paso es:
- 1 Productor → 10 Consumidores (radio online)
- Luego: integración con Asterisk ARI
