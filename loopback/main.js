import * as mediasoupClient from 'mediasoup-client';
import { io } from 'socket.io-client';

// ── Conexión al servidor ──────────────────────────────────────────────────────
// Cambia la IP si no usas la dirección por defecto
const SERVER_URL = `http://${window.location.hostname}:3000`;
const socket = io(SERVER_URL);

// ── Referencias al DOM ────────────────────────────────────────────────────────
const startBtn    = document.getElementById('startBtn');
const statusEl    = document.getElementById('status');
const logEl       = document.getElementById('log');
const audioEl     = document.getElementById('remoteAudio');

function addLog(msg) {
  const line = document.createElement('div');
  line.textContent = msg;
  logEl.appendChild(line);
  logEl.scrollTop = logEl.scrollHeight;
  console.log(msg);
}

function setStatus(msg, color) {
  statusEl.textContent = msg;
  statusEl.style.color = color || '#e2e8f0';
}

// ── Lógica principal ──────────────────────────────────────────────────────────
startBtn.onclick = async () => {
  startBtn.disabled = true;
  setStatus('Iniciando…', '#f59e0b');

  try {
    // ── Paso 1: Cargar el MP3 desde /public/sample.mp3 ────────────────────
    addLog('⏳ Cargando sample.mp3…');
    const audioContext = new AudioContext();
    const response     = await fetch('/sample.mp3');
    if (!response.ok) throw new Error('No se encontró /sample.mp3 en public/');
    const arrayBuffer  = await response.arrayBuffer();
    const audioBuffer  = await audioContext.decodeAudioData(arrayBuffer);
    addLog('✅ mp3 decodificado');

    // Crear un stream de audio desde el buffer
    const destination = audioContext.createMediaStreamDestination();
    const source       = audioContext.createBufferSource();
    source.buffer = audioBuffer;
    source.loop   = true;
    source.connect(destination);
    source.start();
    const track = destination.stream.getAudioTracks()[0];
    addLog('✅ audio track obtenida');

    // ── Paso 2: Obtener capacidades del router ────────────────────────────
    const rtpCapabilities = await new Promise(resolve => {
      socket.emit('getRtpCapabilities', resolve);
    });
    addLog('✅ RTP capabilities recibidas');

    // ── Paso 3: Crear device mediasoup-client ─────────────────────────────
    const device = new mediasoupClient.Device();
    await device.load({ routerRtpCapabilities: rtpCapabilities });
    addLog('✅ device cargado');

    // ── Paso 4: Crear transport del productor ─────────────────────────────
    const producerTransportData = await new Promise(resolve => {
      socket.emit('createProducerTransport', resolve);
    });
    const producerTransport = device.createSendTransport(producerTransportData);
    addLog('✅ producer transport creado');

    // Evento: conectar transport
    producerTransport.on('connect', async ({ dtlsParameters }, callback) => {
      socket.emit('connectProducerTransport', { dtlsParameters }, callback);
    });

    // Evento: enviar parámetros del producer al servidor
    producerTransport.on('produce', async ({ kind, rtpParameters }, callback) => {
      socket.emit('produce', { kind, rtpParameters }, ({ id }) => {
        callback({ id });
      });
    });

    // ── Paso 5: Producir el audio ─────────────────────────────────────────
    await producerTransport.produce({ track });
    addLog('🎵 producer creado');

    // ── Paso 6: Crear transport del consumidor ────────────────────────────
    const consumerTransportData = await new Promise(resolve => {
      socket.emit('createConsumerTransport', resolve);
    });
    const consumerTransport = device.createRecvTransport(consumerTransportData);
    addLog('✅ consumer transport creado');

    // Evento: conectar transport
    consumerTransport.on('connect', async ({ dtlsParameters }, callback) => {
      socket.emit('connectConsumerTransport', { dtlsParameters }, callback);
    });

    // ── Paso 7: Consumir el audio ─────────────────────────────────────────
    const consumerData = await new Promise(resolve => {
      socket.emit('consume', { rtpCapabilities: device.rtpCapabilities }, resolve);
    });
    if (consumerData.error) throw new Error(consumerData.error);

    const consumer = await consumerTransport.consume({
      id:            consumerData.id,
      producerId:    consumerData.producerId,
      kind:          consumerData.kind,
      rtpParameters: consumerData.rtpParameters
    });
    addLog('🔊 consumer creado');

    // ── Paso 8: Reproducir el audio recibido ──────────────────────────────
    const stream = new MediaStream([consumer.track]);
    audioEl.srcObject = stream;
    await audioEl.play();

    // ── Paso 9: Reanudar el consumer ──────────────────────────────────────
    await new Promise(resolve => {
      socket.emit('resume', resolve);
    });

    addLog('🔥 LOOPBACK FUNCIONANDO');
    setStatus('✅ Audio reproduciéndose', '#22c55e');
    startBtn.textContent = 'Funcionando';

  } catch (err) {
    addLog('❌ Error: ' + err.message);
    setStatus('Error: ' + err.message, '#ef4444');
    startBtn.disabled = false;
    startBtn.textContent = 'Reintentar';
    console.error(err);
  }
};
