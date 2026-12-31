#!/usr/bin/env node
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server } from 'socket.io';
import { startTunnel } from 'untun';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

// ---------------------------------------------------------------------------
// CLI Arguments & Environment Config
// ---------------------------------------------------------------------------

function readPackageVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
    return pkg.version || '1.0.0';
  } catch {
    return '1.0.0';
  }
}

function parseCliArgs(argv) {
  const opts = {
    noTunnel: false,
    tunnelProvider: null,
    port: null,
    help: false,
    version: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--no-tunnel') {
      opts.noTunnel = true;
      opts.tunnelProvider = 'none';
    } else if (arg === '--tunnel' && argv[i + 1]) {
      opts.tunnelProvider = argv[++i].toLowerCase().trim();
    } else if (arg.startsWith('--tunnel=')) {
      opts.tunnelProvider = arg.slice('--tunnel='.length).toLowerCase().trim();
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--version' || arg === '-v') {
      opts.version = true;
    } else if (arg === '--port' && argv[i + 1]) {
      const parsed = Number.parseInt(argv[++i], 10);
      if (Number.isFinite(parsed) && parsed > 0 && parsed < 65536) {
        opts.port = parsed;
      }
    } else if (arg.startsWith('--port=')) {
      const parsed = Number.parseInt(arg.slice('--port='.length), 10);
      if (Number.isFinite(parsed) && parsed > 0 && parsed < 65536) {
        opts.port = parsed;
      }
    }
  }
  return opts;
}

const cliArgs = parseCliArgs(process.argv.slice(2));

if (cliArgs.version) {
  console.log(readPackageVersion());
  process.exit(0);
}

if (cliArgs.help) {
  console.log(`SyncCine v${readPackageVersion()} — Local-file watch party with WebRTC video/voice & chat

Usage:
  synccine [options]
  npx synccine [options]

Options:
  --port <number>        Port to listen on (default: 3000 or $PORT)
  --tunnel <provider>    Tunnel provider: cloudflare (default), pinggy, or none
  --no-tunnel            Alias for --tunnel=none (run locally only)
  -v, --version          Show version number
  -h, --help             Show this help message

Environment variables (optional .env supported):
  PORT                   Server port (default: 3000)
  MAX_ROOM_SIZE          Max participants per room (default: 4, range 2-8)
  TUNNEL_PROVIDER        cloudflare (default), pinggy, or none
  NO_TUNNEL              Set to 1 or true to disable automatic tunneling
  STUN_URL               Comma-separated STUN URLs
  TURN_URL               Optional TURN URL for restrictive NATs
  TURN_USERNAME          Optional TURN username
  TURN_CREDENTIAL        Optional TURN credential
`);
  process.exit(0);
}

/**
 * Lightweight zero-dependency .env loader.
 * Values already defined in process.env always take precedence.
 */
function loadDotEnv(envPath) {
  try {
    if (!fs.existsSync(envPath)) return;
    const raw = fs.readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIndex = trimmed.indexOf('=');
      if (eqIndex <= 0) continue;
      const key = trimmed.slice(0, eqIndex).trim();
      let value = trimmed.slice(eqIndex + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (key && process.env[key] === undefined) {
        process.env[key] = value;
      }
    }
  } catch (err) {
    console.warn('[env] Failed to read .env file:', err.message);
  }
}

// Prefer .env in caller's working directory (for npx / global installs), then repo root
loadDotEnv(path.join(process.cwd(), '.env'));
if (path.resolve(process.cwd()) !== ROOT_DIR) {
  loadDotEnv(path.join(ROOT_DIR, '.env'));
}

const PORT = cliArgs.port ?? Number.parseInt(process.env.PORT || '3000', 10);
const MAX_ROOM_SIZE = Math.max(2, Math.min(8, Number.parseInt(process.env.MAX_ROOM_SIZE || '4', 10) || 4));
const RUNNING_ON_CLOUD_HOST = Boolean(
  process.env.RENDER ||
  process.env.RAILWAY_ENVIRONMENT ||
  process.env.FLY_APP_NAME ||
  process.env.HEROKU_APP_NAME ||
  process.env.KOYEB_APP_NAME,
);
const ENV_NO_TUNNEL =
  ['1', 'true', 'yes'].includes((process.env.NO_TUNNEL || '').toLowerCase()) ||
  ['0', 'false', 'no'].includes((process.env.TUNNEL || '').toLowerCase());

const RAW_TUNNEL_PROVIDER = (
  cliArgs.tunnelProvider ||
  (ENV_NO_TUNNEL || RUNNING_ON_CLOUD_HOST ? 'none' : '') ||
  process.env.TUNNEL_PROVIDER ||
  'cloudflare'
).toLowerCase().trim();
const TUNNEL_PROVIDER = ['cloudflare', 'pinggy', 'none'].includes(RAW_TUNNEL_PROVIDER)
  ? RAW_TUNNEL_PROVIDER
  : 'cloudflare';
const SHOULD_START_TUNNEL = TUNNEL_PROVIDER !== 'none';

const MAX_CHAT_LENGTH = 500;
const CHAT_RATE_LIMIT_MS = 250;
const JOIN_RATE_LIMIT_MS = 1200;
const MAX_PENDING_REQUESTS = 8;
const ROOM_ID_LETTERS = 'abcdefghjkmnpqrstuvwxyz';

let activeTunnel = null;
let publicUrl = null;

/** @type {Map<string, object>} */
const rooms = new Map();

// ---------------------------------------------------------------------------
// Sanitization & Validation Helpers
// ---------------------------------------------------------------------------

function stripControlChars(str) {
  // Remove ASCII control characters except space
  return str.replace(/[\u0000-\u001F\u007F]/g, '');
}

function sanitizeRoomId(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
}

function sanitizeDisplayName(raw) {
  if (typeof raw !== 'string') return 'Guest';
  const cleaned = stripControlChars(raw).replace(/\s+/g, ' ').trim().slice(0, 32);
  return cleaned || 'Guest';
}

function sanitizeChatText(raw) {
  if (typeof raw !== 'string') return '';
  return stripControlChars(raw.replace(/[\r\n\t]+/g, ' ')).trim().slice(0, MAX_CHAT_LENGTH);
}

function sanitizeFileMeta(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const name = typeof raw.name === 'string'
    ? stripControlChars(raw.name).trim().slice(0, 200)
    : '';
  const size = Number.isFinite(raw.size) && raw.size >= 0 ? Math.round(raw.size) : 0;
  const duration = Number.isFinite(raw.duration) && raw.duration >= 0 ? raw.duration : null;
  if (!name) return null;
  return { name, size, duration };
}

function generateRoomId() {
  for (let attempt = 0; attempt < 16; attempt++) {
    const bytes = crypto.randomBytes(5);
    const prefix =
      ROOM_ID_LETTERS[bytes[0] % ROOM_ID_LETTERS.length] +
      ROOM_ID_LETTERS[bytes[1] % ROOM_ID_LETTERS.length] +
      ROOM_ID_LETTERS[bytes[2] % ROOM_ID_LETTERS.length];
    const digits = String(((bytes[3] << 8) | bytes[4]) % 9000 + 1000);
    const candidate = `${prefix}-${digits}`;
    if (!rooms.has(candidate)) return candidate;
  }
  return `room-${crypto.randomBytes(3).toString('hex')}`;
}

function formatClock(seconds) {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function clampPlaybackRate(rate) {
  if (!Number.isFinite(rate)) return 1;
  return Math.max(0.25, Math.min(4, Math.round(rate * 100) / 100));
}

function computeCurrentTime(playback, now = Date.now()) {
  if (!playback.isPlaying) return playback.anchorTime;
  const elapsedSec = Math.max(0, (now - playback.anchorServerTimestamp) / 1000);
  return playback.anchorTime + elapsedSec * playback.playbackRate;
}

function createRoom(roomId, hostSocketId = null) {
  const now = Date.now();
  const room = {
    id: roomId,
    createdAt: now,
    hostSocketId,
    hostToken: crypto.randomBytes(16).toString('hex'),
    approvedTokens: new Set(),
    pendingRequests: new Map(),
    participants: new Map(),
    playback: {
      isPlaying: false,
      anchorTime: 0,
      anchorServerTimestamp: now,
      playbackRate: 1,
      version: 0,
      updatedBy: null,
    },
    lastSeekNoticeAt: 0,
  };
  rooms.set(roomId, room);
  return room;
}

function serializeParticipants(room) {
  return Array.from(room.participants.values()).map((p) => ({
    socketId: p.socketId,
    displayName: p.displayName,
    fileMeta: p.fileMeta,
    isReady: p.isReady,
    isHost: p.socketId === room.hostSocketId,
    joinedAt: p.joinedAt,
    inCall: p.inCall,
    camOn: p.camOn,
    micOn: p.micOn,
  }));
}

function serializePendingRequests(room) {
  return Array.from(room.pendingRequests.values()).map((r) => ({
    socketId: r.socketId,
    displayName: r.displayName,
    requestedAt: r.requestedAt,
  }));
}

function emitPendingToHost(room) {
  if (!room || !room.hostSocketId) return;
  io.to(room.hostSocketId).emit('pending-requests-update', {
    requests: serializePendingRequests(room),
  });
}

function serializePlayback(room, now = Date.now()) {
  return {
    isPlaying: room.playback.isPlaying,
    anchorTime: room.playback.anchorTime,
    anchorServerTimestamp: room.playback.anchorServerTimestamp,
    computedTime: computeCurrentTime(room.playback, now),
    playbackRate: room.playback.playbackRate,
    version: room.playback.version,
    updatedBy: room.playback.updatedBy,
    serverTimestamp: now,
  };
}

function buildRoomSnapshot(room) {
  const now = Date.now();
  return {
    roomId: room.id,
    maxRoomSize: MAX_ROOM_SIZE,
    participants: serializeParticipants(room),
    playback: serializePlayback(room, now),
  };
}

function emitSystemMessage(roomId, text) {
  io.to(roomId).emit('system-message', {
    id: crypto.randomUUID(),
    text,
    timestamp: Date.now(),
  });
}

function buildIceServers() {
  const rawStun = process.env.STUN_URL || 'stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302';
  const stunUrls = rawStun
    .split(',')
    .map((u) => u.trim())
    .filter(Boolean);

  const iceServers = [];
  if (stunUrls.length > 0) {
    iceServers.push({ urls: stunUrls.length === 1 ? stunUrls[0] : stunUrls });
  }

  const turnUrl = (process.env.TURN_URL || '').trim();
  const turnUsername = (process.env.TURN_USERNAME || '').trim();
  const turnCredential = (process.env.TURN_CREDENTIAL || '').trim();

  if (turnUrl) {
    const turnUrls = turnUrl
      .split(',')
      .map((u) => u.trim())
      .filter(Boolean);
    const turnConfig = { urls: turnUrls.length === 1 ? turnUrls[0] : turnUrls };
    if (turnUsername) turnConfig.username = turnUsername;
    if (turnCredential) turnConfig.credential = turnCredential;
    iceServers.push(turnConfig);
  }

  return iceServers;
}

// ---------------------------------------------------------------------------
// Express App
// ---------------------------------------------------------------------------

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '64kb' }));

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

let isShuttingDown = false;

app.get('/health', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (isShuttingDown) {
    res.status(503).json({
      status: 'shutting_down',
      rooms: rooms.size,
      uptime: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    });
    return;
  }
  res.json({
    status: 'ok',
    rooms: rooms.size,
    uptime: Math.floor(process.uptime()),
    tunnel: Boolean(publicUrl),
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/config', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    publicUrl,
    maxRoomSize: MAX_ROOM_SIZE,
    tunnelActive: Boolean(publicUrl),
  });
});

app.get('/api/ice-config', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    iceServers: buildIceServers(),
    maxRoomSize: MAX_ROOM_SIZE,
  });
});

app.use(
  express.static(PUBLIC_DIR, {
    etag: true,
    maxAge: '1h',
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('.html') || filePath.endsWith('.js') || filePath.endsWith('.css')) {
        res.setHeader('Cache-Control', 'no-cache');
      }
    },
  }),
);

app.get('*', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

// ---------------------------------------------------------------------------
// HTTP & Socket.io Server
// ---------------------------------------------------------------------------

const server = http.createServer(app);
const io = new Server(server, {
  pingInterval: 10000,
  pingTimeout: 20000,
  maxHttpBufferSize: 1e5, // 100KB max signaling/chat message
});

function cancelPendingRequest(socket) {
  const pendingRoomId = socket.data.pendingRoomId;
  if (!pendingRoomId) return;
  socket.data.pendingRoomId = null;

  const room = rooms.get(pendingRoomId);
  if (!room) return;
  if (room.pendingRequests.delete(socket.id)) {
    emitPendingToHost(room);
  }
}

function leaveCurrentRoom(socket, reason = 'left') {
  cancelPendingRequest(socket);

  const roomId = socket.data.roomId;
  if (!roomId) return;

  socket.leave(roomId);
  socket.data.roomId = null;

  const room = rooms.get(roomId);
  if (!room) return;

  const participant = room.participants.get(socket.id);
  if (!participant) return;

  const wasHost = room.hostSocketId === socket.id;
  room.participants.delete(socket.id);

  if (participant.inCall) {
    socket.to(roomId).emit('call-peer-left', { socketId: socket.id });
  }

  if (room.participants.size === 0) {
    // Inform anyone still waiting in the lobby that the room closed
    for (const [pendingSocketId] of room.pendingRequests) {
      const pendingSocket = io.sockets.sockets.get(pendingSocketId);
      if (pendingSocket) {
        pendingSocket.data.pendingRoomId = null;
        pendingSocket.emit('join-declined', {
          roomId,
          reason: 'The room was closed by the host.',
        });
      }
    }
    room.pendingRequests.clear();
    rooms.delete(roomId);
    return;
  }

  let promotedHost = null;
  if (wasHost) {
    promotedHost = Array.from(room.participants.values())[0];
    room.hostSocketId = promotedHost.socketId;
    emitPendingToHost(room);
  }

  io.to(roomId).emit('participants-update', {
    participants: serializeParticipants(room),
  });
  emitSystemMessage(
    roomId,
    reason === 'disconnect'
      ? `${participant.displayName} disconnected`
      : `${participant.displayName} left the room`,
  );
  if (promotedHost) {
    emitSystemMessage(roomId, `${promotedHost.displayName} is now the host`);
  }
}

function admitParticipant(socket, room, displayName, { isHost = false, sessionToken = null } = {}) {
  cancelPendingRequest(socket);
  leaveCurrentRoom(socket, 'left');

  if (room.participants.size >= MAX_ROOM_SIZE) {
    return {
      ok: false,
      error: `Room ${room.id} is full (max ${MAX_ROOM_SIZE} participants).`,
    };
  }

  const token = sessionToken && room.approvedTokens.has(sessionToken)
    ? sessionToken
    : crypto.randomBytes(16).toString('hex');
  room.approvedTokens.add(token);

  if (isHost || !room.hostSocketId || !room.participants.has(room.hostSocketId)) {
    if (isHost || !room.hostSocketId) {
      room.hostSocketId = socket.id;
    }
  }

  const participant = {
    socketId: socket.id,
    displayName,
    fileMeta: null,
    isReady: false,
    joinedAt: Date.now(),
    inCall: false,
    camOn: false,
    micOn: false,
  };

  room.participants.set(socket.id, participant);
  socket.data.roomId = room.id;
  socket.data.displayName = displayName;
  socket.data.lastChatAt = 0;
  socket.join(room.id);

  const isActualHost = room.hostSocketId === socket.id;

  socket.to(room.id).emit('participants-update', {
    participants: serializeParticipants(room),
  });
  emitSystemMessage(room.id, `${displayName} joined the room`);

  return {
    ok: true,
    roomId: room.id,
    isHost: isActualHost,
    hostToken: isActualHost ? room.hostToken : undefined,
    sessionToken: token,
    participant: { ...participant, isHost: isActualHost },
    snapshot: buildRoomSnapshot(room),
    pendingRequests: isActualHost ? serializePendingRequests(room) : [],
    serverTimestamp: Date.now(),
  };
}

io.on('connection', (socket) => {
  socket.data.roomId = null;
  socket.data.pendingRoomId = null;
  socket.data.displayName = 'Guest';
  socket.data.lastChatAt = 0;
  socket.data.lastJoinAt = 0;

  // RTT clock sync ping/pong
  socket.on('sync-ping', (payload, ack) => {
    const clientSendTime = Number.isFinite(payload?.clientSendTime)
      ? payload.clientSendTime
      : Date.now();
    const response = {
      clientSendTime,
      serverTime: Date.now(),
    };
    if (typeof ack === 'function') {
      ack(response);
    } else {
      socket.emit('sync-pong', response);
    }
  });

  // Create room (creator automatically becomes Host)
  socket.on('create-room', (payload, ack) => {
    const displayName = sanitizeDisplayName(payload?.displayName);
    const roomId = generateRoomId();
    const room = createRoom(roomId, socket.id);
    const result = admitParticipant(socket, room, displayName, { isHost: true });
    if (typeof ack === 'function') ack(result);
  });

  // Join existing room — requires host approval unless reconnecting with a valid sessionToken
  socket.on('join-room', (payload, ack) => {
    const reply = (obj) => {
      if (typeof ack === 'function') ack(obj);
    };

    const roomId = sanitizeRoomId(payload?.roomId);
    if (!roomId || roomId.length < 3) {
      reply({ ok: false, error: 'Please enter a valid room code (e.g. abc-1234).' });
      return;
    }

    const displayName = sanitizeDisplayName(payload?.displayName);
    const room = rooms.get(roomId);
    if (!room) {
      reply({ ok: false, error: `Room "${roomId}" was not found. Double-check the code or create a new room.` });
      return;
    }

    // Reconnect bypass for already-approved participants (e.g., brief Wi-Fi blip or host refresh)
    const providedSession = typeof payload?.sessionToken === 'string' ? payload.sessionToken : '';
    const providedHostToken = typeof payload?.hostToken === 'string' ? payload.hostToken : '';
    if (providedSession && room.approvedTokens.has(providedSession)) {
      const reclaimHost = Boolean(providedHostToken && providedHostToken === room.hostToken);
      const result = admitParticipant(socket, room, displayName, {
        isHost: reclaimHost,
        sessionToken: providedSession,
      });
      if (reclaimHost) {
        emitPendingToHost(room);
      }
      reply(result);
      return;
    }

    // Basic anti-spam rate limit for new join requests
    const now = Date.now();
    if (now - socket.data.lastJoinAt < JOIN_RATE_LIMIT_MS) {
      reply({ ok: false, error: 'Please wait a moment before trying again.' });
      return;
    }
    socket.data.lastJoinAt = now;

    if (room.participants.size >= MAX_ROOM_SIZE) {
      reply({ ok: false, error: `Room ${roomId} is full (max ${MAX_ROOM_SIZE} participants).` });
      return;
    }

    if (room.pendingRequests.size >= MAX_PENDING_REQUESTS && !room.pendingRequests.has(socket.id)) {
      reply({ ok: false, error: 'Too many pending requests for this room right now. Try again shortly.' });
      return;
    }

    // Queue waiting-room approval request
    cancelPendingRequest(socket);
    room.pendingRequests.set(socket.id, {
      socketId: socket.id,
      displayName,
      requestedAt: now,
    });
    socket.data.pendingRoomId = room.id;

    emitPendingToHost(room);
    const host = room.participants.get(room.hostSocketId);
    reply({
      ok: true,
      pending: true,
      roomId: room.id,
      hostName: host?.displayName || 'the host',
    });
  });

  // Guest cancels pending join request
  socket.on('cancel-join-request', (_payload, ack) => {
    cancelPendingRequest(socket);
    if (typeof ack === 'function') ack({ ok: true });
  });

  // Host approves a waiting guest
  socket.on('approve-join-request', (payload, ack) => {
    const reply = (obj) => {
      if (typeof ack === 'function') ack(obj);
    };

    const roomId = socket.data.roomId;
    const room = roomId ? rooms.get(roomId) : null;
    if (!room || room.hostSocketId !== socket.id) {
      reply({ ok: false, error: 'Only the host can approve join requests.' });
      return;
    }

    const targetId = typeof payload?.targetSocketId === 'string' ? payload.targetSocketId : '';
    const req = room.pendingRequests.get(targetId);
    if (!req) {
      emitPendingToHost(room);
      reply({ ok: false, error: 'That request is no longer active.' });
      return;
    }

    const targetSocket = io.sockets.sockets.get(targetId);
    if (!targetSocket) {
      room.pendingRequests.delete(targetId);
      emitPendingToHost(room);
      reply({ ok: false, error: 'That person disconnected.' });
      return;
    }

    if (room.participants.size >= MAX_ROOM_SIZE) {
      reply({ ok: false, error: `Room is full (max ${MAX_ROOM_SIZE} participants).` });
      return;
    }

    room.pendingRequests.delete(targetId);
    targetSocket.data.pendingRoomId = null;
    emitPendingToHost(room);

    const admission = admitParticipant(targetSocket, room, req.displayName, { isHost: false });
    targetSocket.emit('join-approved', admission);
    reply({ ok: true });
  });

  // Host declines a waiting guest
  socket.on('decline-join-request', (payload, ack) => {
    const reply = (obj) => {
      if (typeof ack === 'function') ack(obj);
    };

    const roomId = socket.data.roomId;
    const room = roomId ? rooms.get(roomId) : null;
    if (!room || room.hostSocketId !== socket.id) {
      reply({ ok: false, error: 'Only the host can decline join requests.' });
      return;
    }

    const targetId = typeof payload?.targetSocketId === 'string' ? payload.targetSocketId : '';
    if (!room.pendingRequests.has(targetId)) {
      emitPendingToHost(room);
      reply({ ok: false });
      return;
    }

    room.pendingRequests.delete(targetId);
    emitPendingToHost(room);

    const targetSocket = io.sockets.sockets.get(targetId);
    if (targetSocket) {
      targetSocket.data.pendingRoomId = null;
      targetSocket.emit('join-declined', {
        roomId: room.id,
        reason: 'Your request to join was declined by the host.',
      });
    }
    reply({ ok: true });
  });

  // Explicit leave room
  socket.on('leave-room', (_payload, ack) => {
    leaveCurrentRoom(socket, 'left');
    if (typeof ack === 'function') ack({ ok: true });
  });

  // Request current authoritative playback state (heartbeat / reconnect resync)
  socket.on('request-sync', (_payload, ack) => {
    const roomId = socket.data.roomId;
    const room = roomId ? rooms.get(roomId) : null;
    if (!room) {
      if (typeof ack === 'function') ack({ ok: false });
      return;
    }
    const playback = serializePlayback(room);
    if (typeof ack === 'function') {
      ack({ ok: true, playback });
    } else {
      socket.emit('playback-update', { action: 'heartbeat', ...playback });
    }
  });

  // Authoritative playback control events
  socket.on('playback-event', (payload, ack) => {
    const roomId = socket.data.roomId;
    if (!roomId || (payload?.roomId && sanitizeRoomId(payload.roomId) !== roomId)) {
      if (typeof ack === 'function') ack({ ok: false, error: 'Not in room' });
      return;
    }
    const room = rooms.get(roomId);
    if (!room) {
      if (typeof ack === 'function') ack({ ok: false, error: 'Room not found' });
      return;
    }
    const participant = room.participants.get(socket.id);
    if (!participant) {
      if (typeof ack === 'function') ack({ ok: false, error: 'Participant not found' });
      return;
    }

    const action = payload?.action;
    if (!['play', 'pause', 'seek', 'ratechange'].includes(action)) {
      if (typeof ack === 'function') ack({ ok: false, error: 'Invalid playback action' });
      return;
    }

    const now = Date.now();
    const mediaTime = Number.isFinite(payload?.mediaTime) && payload.mediaTime >= 0
      ? payload.mediaTime
      : computeCurrentTime(room.playback, now);
    const playbackRate = payload?.playbackRate !== undefined
      ? clampPlaybackRate(payload.playbackRate)
      : room.playback.playbackRate;

    room.playback.anchorTime = mediaTime;
    room.playback.anchorServerTimestamp = now;
    room.playback.version += 1;
    room.playback.updatedBy = participant.displayName;

    if (action === 'play') {
      room.playback.isPlaying = true;
      room.playback.playbackRate = playbackRate;
      emitSystemMessage(roomId, `${participant.displayName} played at ${formatClock(mediaTime)}`);
    } else if (action === 'pause') {
      room.playback.isPlaying = false;
      room.playback.playbackRate = playbackRate;
      emitSystemMessage(roomId, `${participant.displayName} paused at ${formatClock(mediaTime)}`);
    } else if (action === 'seek') {
      // Preserve current playing/paused state unless client specifies otherwise
      if (typeof payload?.isPlaying === 'boolean') {
        room.playback.isPlaying = payload.isPlaying;
      }
      if (now - room.lastSeekNoticeAt > 1500) {
        room.lastSeekNoticeAt = now;
        emitSystemMessage(roomId, `${participant.displayName} jumped to ${formatClock(mediaTime)}`);
      }
    } else if (action === 'ratechange') {
      room.playback.playbackRate = playbackRate;
      emitSystemMessage(roomId, `${participant.displayName} set speed to ${playbackRate}x`);
    }

    const serialized = serializePlayback(room, now);
    socket.to(roomId).emit('playback-update', {
      action,
      sourceSocketId: socket.id,
      sourceName: participant.displayName,
      ...serialized,
    });

    if (typeof ack === 'function') {
      ack({ ok: true, playback: serialized });
    }
  });

  // Local video file metadata broadcast
  socket.on('file-meta', (payload) => {
    const roomId = socket.data.roomId;
    const room = roomId ? rooms.get(roomId) : null;
    const participant = room?.participants.get(socket.id);
    if (!room || !participant) return;

    const meta = sanitizeFileMeta(payload);
    const previousName = participant.fileMeta?.name;
    participant.fileMeta = meta;
    // Reset ready status when changing to a completely different file
    if (!meta || (previousName && previousName !== meta.name)) {
      participant.isReady = false;
    }

    io.to(roomId).emit('participants-update', {
      participants: serializeParticipants(room),
    });

    if (meta && meta.name !== previousName) {
      emitSystemMessage(roomId, `${participant.displayName} loaded ${meta.name}`);
    }
  });

  // Ready-to-watch toggle
  socket.on('ready-toggle', (payload) => {
    const roomId = socket.data.roomId;
    const room = roomId ? rooms.get(roomId) : null;
    const participant = room?.participants.get(socket.id);
    if (!room || !participant) return;

    participant.isReady = Boolean(payload?.isReady);
    io.to(roomId).emit('participants-update', {
      participants: serializeParticipants(room),
    });
    emitSystemMessage(
      roomId,
      participant.isReady
        ? `${participant.displayName} is ready to watch`
        : `${participant.displayName} is no longer ready`,
    );
  });

  // Live text chat
  socket.on('chat-message', (payload, ack) => {
    const roomId = socket.data.roomId;
    const room = roomId ? rooms.get(roomId) : null;
    const participant = room?.participants.get(socket.id);
    if (!room || !participant) {
      if (typeof ack === 'function') ack({ ok: false, error: 'Not in room' });
      return;
    }

    const now = Date.now();
    if (now - socket.data.lastChatAt < CHAT_RATE_LIMIT_MS) {
      if (typeof ack === 'function') ack({ ok: false, error: 'Sending too fast' });
      return;
    }

    const text = sanitizeChatText(payload?.text);
    if (!text) {
      if (typeof ack === 'function') ack({ ok: false, error: 'Empty message' });
      return;
    }

    socket.data.lastChatAt = now;
    const message = {
      id: crypto.randomUUID(),
      socketId: socket.id,
      displayName: participant.displayName,
      text,
      timestamp: now,
    };

    io.to(roomId).emit('chat-message', message);
    if (typeof ack === 'function') ack({ ok: true, message });
  });

  // WebRTC call membership & signaling
  socket.on('call-join', (payload, ack) => {
    const roomId = socket.data.roomId;
    const room = roomId ? rooms.get(roomId) : null;
    const participant = room?.participants.get(socket.id);
    if (!room || !participant) {
      if (typeof ack === 'function') ack({ ok: false, error: 'Not in room' });
      return;
    }

    participant.inCall = true;
    participant.camOn = Boolean(payload?.camOn);
    participant.micOn = Boolean(payload?.micOn);

    const existingPeers = Array.from(room.participants.values())
      .filter((p) => p.socketId !== socket.id && p.inCall)
      .map((p) => ({
        socketId: p.socketId,
        displayName: p.displayName,
        camOn: p.camOn,
        micOn: p.micOn,
      }));

    socket.to(roomId).emit('call-peer-joined', {
      socketId: socket.id,
      displayName: participant.displayName,
      camOn: participant.camOn,
      micOn: participant.micOn,
    });

    io.to(roomId).emit('participants-update', {
      participants: serializeParticipants(room),
    });

    if (typeof ack === 'function') {
      ack({ ok: true, peers: existingPeers });
    }
  });

  socket.on('call-leave', () => {
    const roomId = socket.data.roomId;
    const room = roomId ? rooms.get(roomId) : null;
    const participant = room?.participants.get(socket.id);
    if (!room || !participant) return;

    const wasInCall = participant.inCall;
    participant.inCall = false;
    participant.camOn = false;
    participant.micOn = false;

    if (wasInCall) {
      socket.to(roomId).emit('call-peer-left', { socketId: socket.id });
    }
    io.to(roomId).emit('participants-update', {
      participants: serializeParticipants(room),
    });
  });

  socket.on('call-media-state', (payload) => {
    const roomId = socket.data.roomId;
    const room = roomId ? rooms.get(roomId) : null;
    const participant = room?.participants.get(socket.id);
    if (!room || !participant) return;

    participant.camOn = Boolean(payload?.camOn);
    participant.micOn = Boolean(payload?.micOn);

    socket.to(roomId).emit('call-media-state', {
      socketId: socket.id,
      camOn: participant.camOn,
      micOn: participant.micOn,
    });
    io.to(roomId).emit('participants-update', {
      participants: serializeParticipants(room),
    });
  });

  socket.on('webrtc-signal', (payload) => {
    const roomId = socket.data.roomId;
    const room = roomId ? rooms.get(roomId) : null;
    if (!room) return;

    const targetId = typeof payload?.targetId === 'string' ? payload.targetId : '';
    if (!targetId || targetId === socket.id || !room.participants.has(targetId)) {
      return;
    }

    const forward = {
      fromId: socket.id,
    };
    if (payload.description && typeof payload.description === 'object') {
      forward.description = payload.description;
    }
    if (payload.candidate !== undefined) {
      forward.candidate = payload.candidate;
    }

    io.to(targetId).emit('webrtc-signal', forward);
  });

  socket.on('disconnect', () => {
    leaveCurrentRoom(socket, 'disconnect');
  });
});

// Graceful shutdown (Ctrl+C / SIGINT, SIGTERM, SIGBREAK)
const SHUTDOWN_TIMEOUT_MS = 5000;
const openHttpSockets = new Set();

server.on('connection', (tcpSocket) => {
  openHttpSockets.add(tcpSocket);
  tcpSocket.on('close', () => openHttpSockets.delete(tcpSocket));
});

function formatUptime(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}h ${m}m ${rem}s`;
  if (m > 0) return `${m}m ${rem}s`;
  return `${rem}s`;
}

function logShutdown(message) {
  const ts = new Date().toLocaleTimeString([], { hour12: false });
  console.log(`[${ts}] [shutdown] ${message}`);
}

function shutdown(signal) {
  if (isShuttingDown) {
    logShutdown(`Received second ${signal} — forcing immediate exit.`);
    process.exit(130);
  }

  isShuttingDown = true;
  const startedAt = Date.now();
  const roomCount = rooms.size;
  const socketCount = io.engine.clientsCount;
  let participantCount = 0;
  for (const room of rooms.values()) {
    participantCount += room.participants.size;
  }

  console.log('');
  logShutdown(`Received ${signal} — starting graceful shutdown...`);
  logShutdown(
    `State: ${roomCount} active room(s), ${participantCount} participant(s), ${socketCount} socket(s), uptime ${formatUptime(process.uptime())}`,
  );

  // Force exit if cleanup hangs past the deadline
  const forceTimer = setTimeout(() => {
    logShutdown(
      `Graceful shutdown timed out after ${SHUTDOWN_TIMEOUT_MS}ms (${openHttpSockets.size} open connection(s)). Forcing exit.`,
    );
    for (const tcpSocket of openHttpSockets) {
      tcpSocket.destroy();
    }
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceTimer.unref();

  // Notify active rooms before disconnecting sockets
  if (roomCount > 0) {
    logShutdown(`Notifying ${roomCount} active room(s)...`);
    for (const roomId of rooms.keys()) {
      emitSystemMessage(roomId, 'Server is shutting down. Reconnect once it restarts.');
    }
  }

  // Brief tick lets buffered system notices flush before closing sockets
  setTimeout(async () => {
    if (activeTunnel) {
      const label = TUNNEL_PROVIDER === 'pinggy' ? 'Pinggy' : 'Cloudflare Quick';
      logShutdown(`Closing ${label} tunnel...`);
      const tunnelToClose = activeTunnel;
      activeTunnel = null;
      publicUrl = null;
      try {
        await tunnelToClose.close();
        logShutdown('Tunnel closed.');
      } catch (err) {
        logShutdown(`Warning: error closing tunnel (${err.message}).`);
      }
    }

    if (socketCount > 0) {
      logShutdown(`Disconnecting ${socketCount} Socket.io client(s)...`);
      io.disconnectSockets(true);
    }

    const clearedRooms = rooms.size;
    rooms.clear();
    if (clearedRooms > 0) {
      logShutdown(`Cleared ${clearedRooms} room(s) from memory.`);
    }

    logShutdown('Closing Socket.io and HTTP server...');
    // Stop waiting on idle HTTP keep-alive sockets (Node 18.2+)
    server.closeIdleConnections?.();

    io.close(() => {
      const finalize = () => {
        clearTimeout(forceTimer);
        const elapsedMs = Date.now() - startedAt;
        logShutdown(`Shutdown complete in ${elapsedMs}ms. Goodbye!`);
        process.exit(0);
      };

      // Socket.io usually closes the attached HTTP server inside io.close()
      if (server.listening) {
        server.close(finalize);
      } else {
        finalize();
      }
    });

    // Destroy any remaining keep-alive TCP sockets if still open
    for (const tcpSocket of openHttpSockets) {
      tcpSocket.end();
    }
  }, roomCount > 0 ? 150 : 0);
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK']) {
  process.on(signal, () => shutdown(signal));
}

async function waitForTunnelReady(url, timeoutMs = 20000) {
  const healthUrl = `${url}/health`;
  // Brief initial pause avoids poisoning OS negative DNS cache before Cloudflare registers the record
  await new Promise((resolve) => setTimeout(resolve, 3500));
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline && !isShuttingDown) {
    try {
      const res = await fetch(healthUrl, {
        signal: AbortSignal.timeout(4000),
        headers: { 'Cache-Control': 'no-cache' },
      });
      if (res.ok) return true;
    } catch {
      // Edge route or DNS not ready yet — retry shortly
    }
    if (isShuttingDown) return false;
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  return false;
}

function startPinggyTunnel(port) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'ssh',
      [
        '-p', '443',
        '-T',
        '-o', 'StrictHostKeyChecking=accept-new',
        '-o', 'ServerAliveInterval=30',
        '-o', 'ConnectTimeout=10',
        `-R0:127.0.0.1:${port}`,
        'a.pinggy.io',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );

    let settled = false;
    const urlPattern = /https:\/\/[a-z0-9.-]+\.(?:free\.pinggy\.net|pinggy-free\.link)/i;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error('Timed out waiting for Pinggy tunnel URL'));
    }, 15000);

    const handleOutput = (chunk) => {
      if (settled) return;
      const match = chunk.toString().match(urlPattern);
      if (match) {
        settled = true;
        clearTimeout(timer);
        const url = match[0];
        resolve({
          getURL: async () => url,
          close: async () => {
            if (child.exitCode === null && child.signalCode === null) {
              await new Promise((done) => {
                const killTimer = setTimeout(() => {
                  if (child.exitCode === null && child.signalCode === null) {
                    child.kill('SIGKILL');
                  }
                  done();
                }, 2000);
                child.once('exit', () => {
                  clearTimeout(killTimer);
                  done();
                });
                child.kill('SIGTERM');
              });
            }
          },
        });
      }
    };

    child.stdout.on('data', handleOutput);
    child.stderr.on('data', handleOutput);
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`ssh exited unexpectedly (code ${code})`));
    });
  });
}

function printTunnelBanner(url, provider, isReady) {
  const localLine = `Local:  http://localhost:${PORT}`;
  const shareLine = `Share:  ${url}`;
  const innerWidth = Math.max(localLine.length, shareLine.length) + 4;
  const border = '─'.repeat(innerWidth);

  console.log('');
  console.log(`  ┌${border}┐`);
  console.log(`  │  ${localLine.padEnd(innerWidth - 2)}│`);
  console.log(`  │  ${shareLine.padEnd(innerWidth - 2)}│`);
  console.log(`  └${border}┘`);
  if (provider === 'pinggy') {
    console.log('  Provider: Pinggy (instant DNS, 60-min free-tier session limit).');
  } else if (isReady) {
    console.log('  Tunnel verified (HTTP 200). Send the Share link or click Copy Link!');
  } else {
    console.log('  Tunnel is still warming up — wait ~15s and refresh if you see 522/NXDOMAIN.');
    console.log('  Tip: Switch DNS to 1.1.1.1 / 8.8.8.8 or run with --tunnel=pinggy.');
  }
  console.log('  Press Ctrl+C to stop the tunnel and server cleanly.');
  console.log('');
}

async function initAutoTunnel() {
  if (!SHOULD_START_TUNNEL) {
    if (cliArgs.noTunnel || ENV_NO_TUNNEL || cliArgs.tunnelProvider === 'none') {
      console.log('Tunnel disabled (--no-tunnel / --tunnel=none). Running locally only.');
    }
    return;
  }

  if (TUNNEL_PROVIDER === 'pinggy') {
    console.log('Starting Pinggy HTTPS tunnel via built-in ssh (no account required)...');
    try {
      const tunnel = await startPinggyTunnel(PORT);
      activeTunnel = tunnel;

      if (isShuttingDown) {
        activeTunnel = null;
        await tunnel.close().catch(() => {});
        return;
      }

      const candidateUrl = (await tunnel.getURL()).replace(/\/+$/, '');
      if (isShuttingDown) return;

      publicUrl = candidateUrl;
      printTunnelBanner(publicUrl, 'pinggy', true);
    } catch (err) {
      console.warn(`[tunnel] Failed to start Pinggy tunnel: ${err.message}`);
      console.warn('         SyncCine is still running locally — try default Cloudflare or --no-tunnel.');
    }
    return;
  }

  if (RAW_TUNNEL_PROVIDER !== 'cloudflare') {
    console.warn(`[tunnel] Unknown --tunnel provider "${RAW_TUNNEL_PROVIDER}", defaulting to cloudflare.`);
  }

  console.log('Starting Cloudflare Quick Tunnel (no account required)...');
  console.log('  (First run may download cloudflared automatically.)');

  try {
    const tunnel = await startTunnel({
      hostname: '127.0.0.1',
      port: PORT,
      acceptCloudflareNotice: true,
      // Use TCP HTTP/2 instead of UDP QUIC for better reliability across home/mobile ISPs
      extraArgs: ['--protocol', 'http2'],
    });

    if (!tunnel) {
      console.warn('[tunnel] Could not start quick tunnel. Continuing locally.');
      return;
    }

    // Track immediately so Ctrl+C during readiness check still closes cloudflared
    activeTunnel = tunnel;

    if (isShuttingDown) {
      activeTunnel = null;
      await tunnel.close().catch(() => {});
      return;
    }

    const candidateUrl = (await tunnel.getURL()).replace(/\/+$/, '');
    if (isShuttingDown) return;

    console.log('  Waiting for tunnel edge route to become ready...');
    const isReady = await waitForTunnelReady(candidateUrl);
    if (isShuttingDown) return;

    publicUrl = candidateUrl;
    printTunnelBanner(publicUrl, 'cloudflare', isReady);
  } catch (err) {
    console.warn(`[tunnel] Failed to start Cloudflare Quick Tunnel: ${err.message}`);
    console.warn('         SyncCine is still running locally — try --tunnel=pinggy or --no-tunnel.');
  }
}

server.listen(PORT, () => {
  console.log(`SyncCine v${readPackageVersion()} listening on http://localhost:${PORT} (max ${MAX_ROOM_SIZE}/room)`);
  console.log('Press Ctrl+C to shut down gracefully.');
  initAutoTunnel();
});
