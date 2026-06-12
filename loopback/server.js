import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import mediasoup from 'mediasoup';

const app        = express();
const httpServer = http.createServer(app);
const io         = new Server(httpServer, { cors: { origin: '*' } });

app.use(express.static('.'));
app.use(express.static('public'));

// ── Configuración de IP ───────────────────────────────────────────────────────
// Cambia este valor por la IP de tu VM: hostname -I
const ANNOUNCED_IP = process.env.MEDIASOUP_IP || '127.0.0.1';
const PORT         = 3000;

// ── Estado mediasoup ──────────────────────────────────────────────────────────
let worker;
let router;
let producerTransport;
let producer;
let consumerTransport;
let consumer;

// ── Inicializar mediasoup ─────────────────────────────────────────────────────
(async () => {
  // 1. Crear worker (proceso nativo C++)
  worker = await mediasoup.createWorker({
    rtcMinPort: 40000,
    rtcMaxPort: 40010
  });
  console.log('✅ mediasoup worker listo (pid:', worker.pid, ')');

  // 2. Crear router con codecs de audio
  router = await worker.createRouter({
    mediaCodecs: [
      {
        kind:      'audio',
        mimeType:  'audio/opus',
        clockRate: 48000,
        channels:  2
      }
    ]
  });
  console.log('✅ mediasoup router listo');

  httpServer.listen(PORT, () => {
    console.log('🚀 servidor en puerto', PORT);
    console.log('   Abre: http://' + ANNOUNCED_IP + ':' + PORT);
  });
})();

// ── Socket.IO signaling ───────────────────────────────────────────────────────
io.on('connection', socket => {
  console.log('cliente conectado:', socket.id);

  // ── 1. El cliente pide las capacidades del router ─────────────────────────
  socket.on('getRtpCapabilities', callback => {
    callback(router.rtpCapabilities);
  });

  // ── 2. Crear transport para el productor (quien envía audio) ──────────────
  socket.on('createProducerTransport', async (data, callback) => {
    if (typeof data === 'function') { callback = data; }
    producerTransport = await router.createWebRtcTransport({
      listenIps: [{ ip: '0.0.0.0', announcedIp: ANNOUNCED_IP }],
      enableUdp: true,
      enableTcp: true,
      preferUdp: true
    });
    console.log('✅ producer transport creado');
    callback({
      id:             producerTransport.id,
      iceParameters:  producerTransport.iceParameters,
      iceCandidates:  producerTransport.iceCandidates,
      dtlsParameters: producerTransport.dtlsParameters
    });
  });

  // ── 3. Conectar el transport del productor ────────────────────────────────
  socket.on('connectProducerTransport', async ({ dtlsParameters }, callback) => {
    await producerTransport.connect({ dtlsParameters });
    callback();
  });

  // ── 4. El productor empieza a enviar audio ────────────────────────────────
  socket.on('produce', async ({ kind, rtpParameters }, callback) => {
    producer = await producerTransport.produce({ kind, rtpParameters });
    console.log('🎵 producer creado, id:', producer.id);
    callback({ id: producer.id });
  });

  // ── 5. Crear transport para el consumidor (quien recibe audio) ────────────
  socket.on('createConsumerTransport', async (data, callback) => {
    if (typeof data === 'function') { callback = data; }
    consumerTransport = await router.createWebRtcTransport({
      listenIps: [{ ip: '0.0.0.0', announcedIp: ANNOUNCED_IP }],
      enableUdp: true,
      enableTcp: true,
      preferUdp: true
    });
    console.log('✅ consumer transport creado');
    callback({
      id:             consumerTransport.id,
      iceParameters:  consumerTransport.iceParameters,
      iceCandidates:  consumerTransport.iceCandidates,
      dtlsParameters: consumerTransport.dtlsParameters
    });
  });

  // ── 6. Conectar el transport del consumidor ───────────────────────────────
  socket.on('connectConsumerTransport', async ({ dtlsParameters }, callback) => {
    await consumerTransport.connect({ dtlsParameters });
    callback();
  });

  // ── 7. El consumidor empieza a recibir el audio del producer ──────────────
  socket.on('consume', async ({ rtpCapabilities }, callback) => {
    if (!producer) {
      return callback({ error: 'No hay producer activo todavía' });
    }
    if (!router.canConsume({ producerId: producer.id, rtpCapabilities })) {
      return callback({ error: 'No se puede consumir con estas capacidades' });
    }

    consumer = await consumerTransport.consume({
      producerId:     producer.id,
      rtpCapabilities,
      paused:         true   // se reanuda explícitamente
    });
    console.log('🔊 consumer creado, id:', consumer.id);

    callback({
      id:            consumer.id,
      producerId:    producer.id,
      kind:          consumer.kind,
      rtpParameters: consumer.rtpParameters
    });
  });

  // ── 8. Reanudar el consumer (necesario tras crearlo en pausa) ─────────────
  socket.on('resume', async callback => {
    await consumer.resume();
    console.log('🔥 LOOPBACK FUNCIONANDO');
    callback();
  });

  socket.on('disconnect', () => {
    console.log('cliente desconectado:', socket.id);
  });
});
