import express from 'express';
import http from 'http';
import https from 'https';
import fs from 'fs';
import { Server } from 'socket.io';
import mediasoup from 'mediasoup';
import path from 'path';
import { fileURLToPath } from 'url';

process.on('unhandledRejection', (reason) => { console.error('[FATAL] rejection:', reason); });
process.on('uncaughtException',  (err)    => { console.error('[FATAL] exception:', err.message); });

const MEDIASOUP_IP = process.env.MEDIASOUP_IP || '127.0.0.1';
const HTTP_PORT    = parseInt(process.env.PORT || '3000', 10);
const HTTPS_PORT   = parseInt(process.env.HTTPS_PORT || '3443', 10);
const __dirname    = path.dirname(fileURLToPath(import.meta.url));

const app        = express();

// HTTPS con certificado autofirmado (para getUserMedia en HTTP)
let httpsServer = null;
const certPath  = path.join(__dirname, 'certs', 'server.crt');
const keyPath   = path.join(__dirname, 'certs', 'server.key');
if (fs.existsSync(certPath) && fs.existsSync(keyPath)) {
  const opts = { cert: fs.readFileSync(certPath), key: fs.readFileSync(keyPath) };
  httpsServer = https.createServer(opts, app);
  console.log(`[HTTPS] certificado cargado desde ${certPath}`);
}

// HTTP — redirige a HTTPS si el certificado está disponible, o sirve contenido normal si no
const httpServer = http.createServer(httpsServer
  ? (req, res) => {
      const host = req.headers.host?.split(':')[0] || 'localhost';
      res.writeHead(302, { Location: `https://${host}:${HTTPS_PORT}${req.url}` });
      res.end();
    }
  : app
);

const io = new Server(httpsServer || httpServer, { cors: { origin: '*' } });

app.use(express.json());
app.use(express.static(__dirname));
app.use(express.static(path.join(__dirname, 'public')));

// ── Estado global ─────────────────────────────────────────────────────────────
let worker = null;
let router = null;
let producerTransport = null;
let producer          = null;
const consumerTransports = new Map();
const consumers          = new Map();
const confConsumerTransports = new Map(); // socketId → Set<transport> (conference consumers)
const broadcastRoom = { active: false, listenerCount: 0, startedAt: null, listenerUrl: null, broadcasterAgentId: null };

const agents       = new Map();
const agentSockets = new Map();

const AGENTES_FIJOS = [
  { id: '6001', name: 'Agente 6001' },
  { id: '6002', name: 'Agente 6002' },
  { id: '6003', name: 'Agente 6003' },
];
for (const a of AGENTES_FIJOS) {
  agents.set(a.id, { ...a, status: 'desconectado', loggedIn: false, socketId: null });
}

const conferences  = new Map();
const callSessions = new Map();
const callConsumers = new Map(); // consumerId -> { consumer, callId }
let callIdCounter  = 1;

// ── mediasoup ─────────────────────────────────────────────────────────────────
(async () => {
  try {
    worker = await mediasoup.createWorker({ rtcMinPort: 40000, rtcMaxPort: 40050, logLevel: 'warn' });
    worker.on('died', () => { console.error('[mediasoup] worker murio'); setTimeout(() => process.exit(1), 2000); });
    console.log('[mediasoup] worker listo (pid:', worker.pid, ')');
    router = await worker.createRouter({
      mediaCodecs: [
        { kind: 'audio', mimeType: 'audio/opus', clockRate: 48000, channels: 2 },
        { kind: 'audio', mimeType: 'audio/PCMU', clockRate: 8000,  channels: 1 },
      ]
    });
    console.log('[mediasoup] router listo');
  } catch (err) {
    console.error('[mediasoup] error:', err.message);
    process.exit(1);
  }
})();

function isReady() { return worker && router; }
function checkReady(cb) { if (!isReady()) { cb({ error: 'Servidor no listo' }); return false; } return true; }

// ── Helpers ───────────────────────────────────────────────────────────────────
async function createWebRtcTransport() {
  if (!router) throw new Error('Router no disponible');
  return router.createWebRtcTransport({
    listenIps: [{ ip: '0.0.0.0', announcedIp: MEDIASOUP_IP }],
    enableUdp: true, enableTcp: true, preferUdp: true
  });
}

function transportParams(t) {
  return { id: t.id, iceParameters: t.iceParameters, iceCandidates: t.iceCandidates, dtlsParameters: t.dtlsParameters };
}

function getAgentList() {
  return Array.from(agents.values()).map(a => ({ id: a.id, name: a.name, status: a.status, loggedIn: a.loggedIn }));
}

function updateListenerCount() {
  broadcastRoom.listenerCount = consumers.size;
  io.emit('broadcastStatus', { ...broadcastRoom });
}

function stopBroadcast() {
  if (producer)          { try { producer.close();          } catch (_) {} producer = null; }
  if (producerTransport) { try { producerTransport.close(); } catch (_) {} producerTransport = null; }
  // Auto-status: broadcaster vuelve a 'disponible'
  if (broadcastRoom.broadcasterAgentId) {
    const bcAgent = agents.get(broadcastRoom.broadcasterAgentId);
    if (bcAgent) { bcAgent.status = 'disponible'; io.emit('agentsUpdate', getAgentList()); }
  }
  Object.assign(broadcastRoom, { active: false, listenerCount: 0, startedAt: null, listenerUrl: null, broadcasterAgentId: null });
  io.emit('broadcastStatus', { active: false, listenerCount: 0, listenerUrl: null });
}

function log(msg) {
  io.emit('systemEvent', { msg, timestamp: new Date().toISOString() });
}

function leaveConferenceRoom(socket, roomId) {
  const room = conferences.get(roomId);
  if (!room) return;
  const participant = room.participants.get(socket.id);
  if (participant) {
    if (participant.producerId) {
      socket.to(`conf:${roomId}`).emit('conference:producerRemoved', { roomId, socketId: socket.id, producerId: participant.producerId });
    }
    try { participant.transport.close(); } catch (_) {}
    room.participants.delete(socket.id);
  }
  socket.leave(`conf:${roomId}`);
  io.emit('conferenceEvent', { type: 'left', roomId, participant: socket.id, size: room.participants.size });
  if (room.participants.size === 0 && !room._cleanupTimer) {
    // Limpiar sala vacía tras 10 min (los mensajes persisten hasta entonces)
    room._cleanupTimer = setTimeout(() => {
      if (room.participants.size === 0) {
        conferences.delete(roomId);
        io.emit('conferenceEvent', { type: 'destroyed', roomId });
      }
    }, 10 * 60 * 1000);
  }
}

function findSocket(socketId) {
  return Array.from(io.sockets.sockets.values()).find(s => s.id === socketId);
}

// ── Socket.IO ─────────────────────────────────────────────────────────────────
io.on('connection', socket => {
  console.log('[io] conectado:', socket.id);

  // ── mediasoup broadcast ───────────────────────────────────────────────────
  socket.on('getRtpCapabilities', cb => {
    if (!router) return void cb({ error: 'Router no disponible' });
    try { cb(router.rtpCapabilities); } catch (e) { cb({ error: e.message }); }
  });

  socket.on('createProducerTransport', async (_d, cb) => {
    if (typeof _d === 'function') cb = _d;
    try {
      if (producerTransport) { try { producerTransport.close(); } catch (_) {} }
      producerTransport = await createWebRtcTransport();
      cb(transportParams(producerTransport));
    } catch (e) { cb({ error: e.message }); }
  });

  socket.on('connectProducerTransport', async ({ dtlsParameters }, cb) => {
    try { if (producerTransport) await producerTransport.connect({ dtlsParameters }); cb({}); }
    catch (e) { cb({ error: e.message }); }
  });

  socket.on('conf:connectProducerTransport', async ({ dtlsParameters, roomId }, cb) => {
    try {
      const room = conferences.get(roomId);
      if (!room) return cb({ error: 'Sala no existe' });
      const participant = room.participants.get(socket.id);
      if (!participant) return cb({ error: 'No estas en la sala' });
      await participant.transport.connect({ dtlsParameters });
      cb({});
    } catch (e) { cb({ error: e.message }); }
  });

  socket.on('conf:connectConsumerTransport', async ({ dtlsParameters, transportId }, cb) => {
    try {
      const transports = confConsumerTransports.get(socket.id);
      if (!transports) return cb({ error: 'Sin transports de consumo' });
      const t = Array.from(transports).find(t => t.id === transportId);
      if (!t) return cb({ error: 'Transport de consumo no encontrado' });
      await t.connect({ dtlsParameters });
      cb({});
    } catch (e) { cb({ error: e.message }); }
  });

  socket.on('produce', async ({ kind, rtpParameters }, cb) => {
    try {
      if (producer) { try { producer.close(); } catch (_) {} }
      producer = await producerTransport.produce({ kind, rtpParameters });
      producer.on('transportclose', () => { producer = null; });
      const bcAgentId = agentSockets.get(socket.id);
      Object.assign(broadcastRoom, {
        active: true, startedAt: new Date(),
        listenerUrl: `${httpsServer ? 'https' : 'http'}://${MEDIASOUP_IP}:${httpsServer ? HTTPS_PORT : HTTP_PORT}/listener.html`,
        broadcasterAgentId: bcAgentId || null
      });
      // Auto-status: broadcaster a 'pausa'
      if (bcAgentId) {
        const bcAgent = agents.get(bcAgentId);
        if (bcAgent) { bcAgent.status = 'pausa'; io.emit('agentsUpdate', getAgentList()); }
      }
      io.emit('broadcastStatus', { ...broadcastRoom });
      console.log('[mediasoup] broadcast iniciado');
      cb({ id: producer.id });
    } catch (e) { cb({ error: e.message }); }
  });

  socket.on('createConsumerTransport', async (_d, cb) => {
    if (typeof _d === 'function') cb = _d;
    try {
      const t = await createWebRtcTransport();
      consumerTransports.set(socket.id, t);
      cb(transportParams(t));
    } catch (e) { cb({ error: e.message }); }
  });

  socket.on('connectConsumerTransport', async ({ dtlsParameters }, cb) => {
    try { const t = consumerTransports.get(socket.id); if (t) await t.connect({ dtlsParameters }); cb({}); }
    catch (e) { cb({ error: e.message }); }
  });

  socket.on('consume', async ({ rtpCapabilities }, cb) => {
    try {
      if (!producer) return cb({ error: 'No hay broadcast activo' });
      if (!router.canConsume({ producerId: producer.id, rtpCapabilities })) return cb({ error: 'No se puede consumir' });
      const t = consumerTransports.get(socket.id);
      if (!t) return cb({ error: 'Sin transport de consumo' });
      const c = await t.consume({ producerId: producer.id, rtpCapabilities, paused: true });
      consumers.set(socket.id, c);
      c.on('transportclose', () => { consumers.delete(socket.id); updateListenerCount(); });
      updateListenerCount();
      cb({ producerId: producer.id, id: c.id, kind: c.kind, rtpParameters: c.rtpParameters, error: null });
    } catch (e) { cb({ error: e.message }); }
  });

  socket.on('resume', async cb => {
    try {
      const c = consumers.get(socket.id);
      console.log('[BC] resume solicitado para socket', socket.id, 'consumer existe:', !!c);
      if (c) await c.resume();
      cb({});
    } catch (e) { cb({ error: e.message }); }
  });

  socket.on('stopBroadcast',      ()  => stopBroadcast());
  socket.on('getBroadcastStatus', cb  => cb({ ...broadcastRoom }));

  // ── Agentes ───────────────────────────────────────────────────────────────
  socket.on('agentLogin', ({ id, name }) => {
    const existing = agents.get(id);
    if (!existing) { socket.emit('callResult', { success: false, error: 'Agente no reconocido' }); return; }
    if (existing.socketId && existing.socketId !== socket.id) agentSockets.delete(existing.socketId);
    agents.set(id, { ...existing, name, status: 'disponible', loggedIn: true, socketId: socket.id });
    agentSockets.set(socket.id, id);
    io.emit('agentsUpdate', getAgentList());
    console.log(`[Agente] ${name} (${id}) conectado`);
  });

  socket.on('agentSetStatus', ({ id, status }) => {
    const agent = agents.get(id);
    if (agent) { agent.status = status; io.emit('agentsUpdate', getAgentList()); }
  });

  socket.on('getAgents', cb => { cb({ web: getAgentList() }); });

  // ── Llamadas P2P ──────────────────────────────────────────────────────────
  socket.on('agentCall', async ({ agentId, number }) => {
    console.log(`[Agente] ${agentId} llamando a ${number}`);
    const caller = agents.get(agentId);
    if (!caller || !caller.loggedIn) {
      socket.emit('callResult', { success: false, error: 'No estas conectado' });
      return;
    }
    const callee = agents.get(number);
    if (!callee || !callee.loggedIn) {
      socket.emit('callResult', { success: false, error: `Agente ${number} no conectado` });
      return;
    }
    if (callee.status === 'ocupado') {
      socket.emit('callResult', { success: false, error: `Agente ${number} está ocupado` });
      return;
    }
    const calleeSocket = findSocket(callee.socketId);
    if (!calleeSocket) {
      socket.emit('callResult', { success: false, error: `Agente ${number} no tiene socket activo` });
      return;
    }
    const callId = String(callIdCounter++);
    callSessions.set(callId, {
      callId,
      callerId:            agentId,
      calleeId:            number,
      callerSocketId:      socket.id,
      calleeSocketId:      callee.socketId,
      callerProducerId:    null,
      calleeProducerId:    null,
      callerTransport:     null,
      calleeTransport:     null,
      callerRecvTransport: null,
      calleeRecvTransport: null,
      state:               'ringing'
    });
    calleeSocket.emit('incomingCall', { callId, from: agentId, fromName: caller.name || ('Agente ' + agentId) });
    console.log('[DEBUG] incomingCall enviado a socket', callee.socketId, 'para agente', number);
    console.log('[DEBUG] caller socket.id:', socket.id, 'callee socket.id:', callee.socketId);
    socket.emit('callResult', { success: true, number, callId });
    log(`Llamada iniciada de ${agentId} a ${number}`);
  });

  socket.on('acceptCall', async ({ callId }) => {
    const call = callSessions.get(callId);
    console.log('[DEBUG] acceptCall recibido:', callId, 'de socket', socket.id);
    if (!call || call.state !== 'ringing') return;
    if (call.calleeSocketId !== socket.id) return;
    call.state = 'connecting';
    const callerSocket = findSocket(call.callerSocketId);
    console.log('[DEBUG] callerSocket existe:', !!callerSocket);
    const callee = agents.get(call.calleeId);
    // Auto-status: ambos agentes a 'ocupado'
    const callerAgent = agents.get(call.callerId);
    if (callerAgent) { callerAgent.status = 'ocupado'; }
    if (callee)      { callee.status      = 'ocupado'; }
    io.emit('agentsUpdate', getAgentList());
    if (callerSocket) {
      callerSocket.emit('callAccepted', { callId, to: call.calleeId, toName: callee ? callee.name : ('Agente ' + call.calleeId) });
    }
    socket.emit('callAccepted', { callId, to: call.callerId, toName: '' });
  });

  socket.on('rejectCall', async ({ callId }) => {
    const call = callSessions.get(callId);
    if (!call || call.state !== 'ringing') return;
    if (call.calleeSocketId !== socket.id) return;
    call.state = 'ended';
    const callerSocket = findSocket(call.callerSocketId);
    if (callerSocket) callerSocket.emit('callRejected', { callId, from: call.calleeId });
    callSessions.delete(callId);
  });

  function cleanupCallConsumers(callId) {
    for (const [consumerId, entry] of callConsumers) {
      if (entry.callId === callId) {
        try { entry.consumer.close(); } catch (_) {}
        callConsumers.delete(consumerId);
      }
    }
  }

  socket.on('callEnded', async ({ callId }) => {
    const call = callSessions.get(callId);
    if (!call) return;
    // Auto-status: ambos agentes vuelven a 'disponible'
    const callerAg = agents.get(call.callerId);
    const calleeAg = agents.get(call.calleeId);
    if (callerAg) { callerAg.status = 'disponible'; }
    if (calleeAg) { calleeAg.status = 'disponible'; }
    io.emit('agentsUpdate', getAgentList());
    const otherSocketId = (socket.id === call.callerSocketId) ? call.calleeSocketId : call.callerSocketId;
    const otherSocket   = findSocket(otherSocketId);
    if (otherSocket) otherSocket.emit('callEnded', { callId });
    if (call.callerTransport) { try { call.callerTransport.close(); } catch (_) {} }
    if (call.calleeTransport) { try { call.calleeTransport.close(); } catch (_) {} }
    if (call.callerRecvTransport) { try { call.callerRecvTransport.close(); } catch (_) {} }
    if (call.calleeRecvTransport) { try { call.calleeRecvTransport.close(); } catch (_) {} }
    cleanupCallConsumers(callId);
    callSessions.delete(callId);
    log('Llamada ' + callId + ' finalizada');
  });

  socket.on('call:createSendTransport', async ({ callId }, cb) => {
    try {
      const call = callSessions.get(callId);
      if (!call) return cb({ error: 'Llamada no existe' });
      const transport = await createWebRtcTransport();
      if (socket.id === call.callerSocketId) {
        if (call.callerTransport) { try { call.callerTransport.close(); } catch (_) {} }
        call.callerTransport = transport;
      } else {
        if (call.calleeTransport) { try { call.calleeTransport.close(); } catch (_) {} }
        call.calleeTransport = transport;
      }
      cb(transportParams(transport));
    } catch (e) { cb({ error: e.message }); }
  });

  socket.on('call:connectSendTransport', async ({ callId, dtlsParameters }, cb) => {
    try {
      const call = callSessions.get(callId);
      if (!call) return cb({ error: 'Llamada no existe' });
      const transport = socket.id === call.callerSocketId ? call.callerTransport : call.calleeTransport;
      if (transport) await transport.connect({ dtlsParameters });
      cb({});
    } catch (e) { cb({ error: e.message }); }
  });

  socket.on('call:produce', async ({ callId, kind, rtpParameters }, cb) => {
    try {
      const call = callSessions.get(callId);
      if (!call) return cb({ error: 'Llamada no existe' });
      const transport = socket.id === call.callerSocketId ? call.callerTransport : call.calleeTransport;
      if (!transport) return cb({ error: 'No hay transport' });
      const prod = await transport.produce({ kind, rtpParameters });
      console.log('[DEBUG] call:produce de socket', socket.id, 'producerId:', prod.id);
      if (socket.id === call.callerSocketId) { call.callerProducerId = prod.id; }
      else                                   { call.calleeProducerId = prod.id; }
      // Notificar al otro extremo que hay un producer listo
      const otherSocketId = (socket.id === call.callerSocketId) ? call.calleeSocketId : call.callerSocketId;
      const otherSocket   = findSocket(otherSocketId);
      if (otherSocket) otherSocket.emit('call:producerReady', { callId, producerId: prod.id });
      cb({ id: prod.id });
    } catch (e) { cb({ error: e.message }); }
  });

  socket.on('call:createRecvTransport', async ({ callId }, cb) => {
    try {
      const call = callSessions.get(callId);
      if (!call) return cb({ error: 'Llamada no existe' });
      const transport = await createWebRtcTransport();
      if (socket.id === call.callerSocketId) {
        call.callerRecvTransport = transport;
      } else {
        call.calleeRecvTransport = transport;
      }
      cb(transportParams(transport));
    } catch (e) { cb({ error: e.message }); }
  });

  socket.on('call:connectRecvTransport', async ({ callId, dtlsParameters }, cb) => {
    try {
      const call = callSessions.get(callId);
      if (!call) return cb({ error: 'Llamada no existe' });
      const transport = socket.id === call.callerSocketId
        ? call.callerRecvTransport
        : call.calleeRecvTransport;
      if (transport) await transport.connect({ dtlsParameters });
      cb({});
    } catch (e) { cb({ error: e.message }); }
  });

  socket.on('call:consume', async ({ callId, producerId, rtpCapabilities }, cb) => {
    try {
      const call = callSessions.get(callId);
      if (!call) return cb({ error: 'Llamada no existe' });
      if (!router.canConsume({ producerId, rtpCapabilities })) return cb({ error: 'No se puede consumir' });
      let transport = socket.id === call.callerSocketId ? call.callerRecvTransport : call.calleeRecvTransport;
      if (!transport) {
        transport = await createWebRtcTransport();
        if (socket.id === call.callerSocketId) {
          call.callerRecvTransport = transport;
        } else {
          call.calleeRecvTransport = transport;
        }
      }
      const consumer = await transport.consume({ producerId, rtpCapabilities, paused: false });
      callConsumers.set(consumer.id, { consumer, callId });
      consumer.on('transportclose', () => { callConsumers.delete(consumer.id); });
      console.log('[DEBUG] call:consume exitoso, consumerId:', consumer.id, 'producerId:', producerId);
      cb({
        id:            consumer.id,
        kind:          consumer.kind,
        rtpParameters: consumer.rtpParameters,
        producerId:    consumer.producerId
      });
    } catch (e) { cb({ error: e.message }); }
  });

  socket.on('call:resume', async ({ consumerId }, cb) => {
    try {
      const entry = callConsumers.get(consumerId);
      if (entry) { await entry.consumer.resume(); console.log('[DEBUG] consumer reanudado:', consumerId); }
      cb({});
    } catch (e) { cb({ error: e.message }); }
  });

  // ── Conferencias mediasoup ────────────────────────────────────────────────
  socket.on('conference:join', async ({ roomId }, cb) => {
    try {
      let room = conferences.get(roomId);
      if (!room) {
        room = { participants: new Map(), messages: [] };
        conferences.set(roomId, room);
        io.emit('conferenceEvent', { type: 'created', roomId, size: 0 });
      }
      // Si alguien se une a una sala vacía, cancelar el timer de limpieza
      if (room._cleanupTimer) { clearTimeout(room._cleanupTimer); room._cleanupTimer = null; }
      if (room.participants.has(socket.id)) return cb?.({ error: 'Ya estas en esta sala' });
      const transport = await createWebRtcTransport();
      room.participants.set(socket.id, { transport, producerId: null });
      socket.join(`conf:${roomId}`);
      io.emit('conferenceEvent', { type: 'joined', roomId, participant: socket.id, size: room.participants.size });
      const otherProducers = [];
      for (const [sid, p] of room.participants) {
        if (sid !== socket.id && p.producerId) otherProducers.push({ socketId: sid, producerId: p.producerId });
      }
      cb?.({ transportParams: transportParams(transport), otherProducers, participants: Array.from(room.participants.keys()), messages: room.messages || [] });
    } catch (e) { cb?.({ error: e.message }); }
  });

  socket.on('conference:produce', async ({ roomId, kind, rtpParameters }, cb) => {
    try {
      const room = conferences.get(roomId);
      if (!room) return cb?.({ error: 'Sala no existe' });
      const participant = room.participants.get(socket.id);
      if (!participant) return cb?.({ error: 'No estas en la sala' });
      if (participant.producerId) { try { participant.transport.close(); } catch (_) {} participant.transport = await createWebRtcTransport(); }
      const prod = await participant.transport.produce({ kind, rtpParameters });
      participant.producerId = prod.id;
      socket.to(`conf:${roomId}`).emit('conference:producerAdded', { roomId, socketId: socket.id, producerId: prod.id });
      cb?.({ id: prod.id });
    } catch (e) { cb?.({ error: e.message }); }
  });

  socket.on('conference:consume', async ({ roomId, producerId, rtpCapabilities }, cb) => {
    try {
      if (!router.canConsume({ producerId, rtpCapabilities })) return cb?.({ error: 'No se puede consumir' });
      const transport = await createWebRtcTransport();
      if (!confConsumerTransports.has(socket.id)) confConsumerTransports.set(socket.id, new Set());
      confConsumerTransports.get(socket.id).add(transport);
      transport.on('close', () => {
        const s = confConsumerTransports.get(socket.id);
        if (s) { s.delete(transport); if (!s.size) confConsumerTransports.delete(socket.id); }
      });
      const consumer  = await transport.consume({ producerId, rtpCapabilities, paused: false });
      cb?.({
        transportParams: transportParams(transport),
        id:            consumer.id,
        kind:          consumer.kind,
        rtpParameters: consumer.rtpParameters,
        producerId:    consumer.producerId
      });
    } catch (e) { cb?.({ error: e.message }); }
  });

  socket.on('conference:leave', ({ roomId }) => { leaveConferenceRoom(socket, roomId); });

  // ── Chat en conferencias ──────────────────────────────────────────────────
  socket.on('conference:message', ({ roomId, message }) => {
    const agentId = agentSockets.get(socket.id);
    const agent   = agents.get(agentId);
    const name    = agent ? agent.name : (agentId || 'Desconocido');
    const room = conferences.get(roomId);
    if (room) {
      room.messages = room.messages || [];
      room.messages.push({ from: agentId, fromName: name, message, timestamp: Date.now() });
    }
    console.log('[DEBUG] conference:message de', agentId, 'en sala', roomId, 'participantes:', io.sockets.adapter.rooms.get('conf:' + roomId)?.size || 0);
    io.to(`conf:${roomId}`).emit('conference:message', {
      roomId, from: agentId, fromName: name, message, timestamp: Date.now()
    });
  });

  socket.on('getConferences', cb => {
    cb(Array.from(conferences.entries()).map(([roomId, room]) => ({ roomId, size: room.participants.size })));
  });

  // ── Desconexion ───────────────────────────────────────────────────────────
  socket.on('disconnect', () => {
    // Limpiar agente
    const agentId = agentSockets.get(socket.id);
    if (agentId) {
      const a = agents.get(agentId);
      if (a) { a.status = 'desconectado'; a.loggedIn = false; io.emit('agentsUpdate', getAgentList()); }
      agentSockets.delete(socket.id);
    }
    // Limpiar broadcast consumers
    const c = consumers.get(socket.id);
    const t = consumerTransports.get(socket.id);
    if (c) { try { c.close(); } catch (_) {} consumers.delete(socket.id); }
    if (t) { try { t.close(); } catch (_) {} consumerTransports.delete(socket.id); }
    updateListenerCount();
    // Si el broadcaster se desconecta, detener broadcast
    if (broadcastRoom.broadcasterAgentId === agentId) stopBroadcast();
    // Limpiar conferencias
    for (const [roomId, room] of conferences) {
      if (room.participants.has(socket.id)) leaveConferenceRoom(socket, roomId);
    }
    // Limpiar conference consumer transports
    const confTransports = confConsumerTransports.get(socket.id);
    if (confTransports) {
      for (const ct of confTransports) { try { ct.close(); } catch (_) {} }
      confConsumerTransports.delete(socket.id);
    }
    // Limpiar llamadas P2P
    for (const [callId, call] of callSessions) {
      if (call.callerSocketId === socket.id || call.calleeSocketId === socket.id) {
        const otherSocketId = (socket.id === call.callerSocketId) ? call.calleeSocketId : call.callerSocketId;
        const otherSocket   = findSocket(otherSocketId);
        if (otherSocket) otherSocket.emit('callEnded', { callId });
        if (call.callerTransport)     { try { call.callerTransport.close();     } catch (_) {} }
        if (call.calleeTransport)     { try { call.calleeTransport.close();     } catch (_) {} }
        if (call.callerRecvTransport) { try { call.callerRecvTransport.close(); } catch (_) {} }
        if (call.calleeRecvTransport) { try { call.calleeRecvTransport.close(); } catch (_) {} }
        cleanupCallConsumers(callId);
        callSessions.delete(callId);
      }
    }
    console.log('[io] desconectado:', socket.id);
  });
});

// ── REST API ──────────────────────────────────────────────────────────────────
app.get('/api/status', (req, res) => res.json({
  mediasoup: !!worker, broadcast: broadcastRoom,
  agents: getAgentList(), conferences: Array.from(conferences.keys()),
  clients: io.engine.clientsCount
}));
app.get('/api/agents',      (req, res) => res.json({ web: getAgentList() }));
app.get('/api/conferences', (req, res) => res.json(Array.from(conferences.entries()).map(([r, c]) => ({ roomId: r, size: c.participants.size }))));
app.delete('/api/broadcast', (req, res) => { stopBroadcast(); res.json({ success: true }); });

// ── Arranque ──────────────────────────────────────────────────────────────────
httpServer.listen(HTTP_PORT, () => {
  if (httpsServer) {
    console.log(`[Server] HTTP ${HTTP_PORT} → redirige a HTTPS ${HTTPS_PORT}`);
  } else {
    console.log(`[Server] HTTP en puerto ${HTTP_PORT} — http://${MEDIASOUP_IP}:${HTTP_PORT}/agent.html`);
  }
});
if (httpsServer) {
  httpsServer.listen(HTTPS_PORT, () => {
    console.log(`[Server] HTTPS en puerto ${HTTPS_PORT} — https://${MEDIASOUP_IP}:${HTTPS_PORT}/agent.html`);
  });
}
