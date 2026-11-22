import crypto from 'crypto';
import { ipcMain } from 'electron';
import http from 'http';
import os from 'os';
import { URL } from 'url';

import { safeEqualStrings } from '../utils/security';

export const DEFAULT_PARTY_PORT = 31890;
const MAX_JSON_BODY_BYTES = 256 * 1024;
const MAX_QUEUE_ENTRIES = 3000;
const MAX_CHAT_HISTORY = 200;
const MAX_CHAT_LENGTH = 500;
const MAX_REACTION_LENGTH = 8;
const MAX_TEXT_LENGTH = 120;
const SSE_HEARTBEAT_INTERVAL_MS = 20000;

export type PartyRole = 'host' | 'admin' | 'guest';

export interface PartyQueueEntry {
  id: number;
  addedBy: number;
  ytId: string | null;
  fingerprint: number | null;
  title: string;
  artist: string;
  album: string;
  durationSec: number;
  fallbackYtId?: string | null;
  fallbackApproximate?: boolean;
}

export interface PartyPlaybackState {
  currentEntryId: number | null;
  isPlaying: boolean;
  positionSec: number;
  hostTimestampMs: number;
  playbackRate: number;
  durationSec?: number;
  repeatMode: 'none' | 'one' | 'all';
  crossfadeMs: number;
}

export interface PartyChatEntry {
  id: string;
  memberId: number;
  memberName: string;
  text: string;
  timestampMs: number;
}

export interface PartyMemberInfo {
  memberId: number;
  name: string;
  role: PartyRole;
  listening: boolean;
  joinedAtMs: number;
}

export interface PartyRoomSnapshot {
  roomId: string;
  roomName: string;
  rev: number;
  createdAtMs: number;
  playback: PartyPlaybackState;
  queue: PartyQueueEntry[];
  members: PartyMemberInfo[];
  chat: PartyChatEntry[];
}

export interface PartyServerStatus {
  running: boolean;
  host: string;
  port: number;
  addresses: string[];
  roomCount: number;
  clientCount: number;
}

interface SseClient {
  id: string;
  memberId: number;
  res: http.ServerResponse;
}

interface PartyRoomRecord {
  roomId: string;
  roomName: string;
  pin: string;
  hostToken: string;
  createdAtMs: number;
  rev: number;
  nextMemberId: number;
  nextEntryId: number;
  playback: PartyPlaybackState;
  queue: PartyQueueEntry[];
  members: Map<number, PartyMemberInfo>;
  memberTokens: Map<number, string>;
  chat: PartyChatEntry[];
  clients: Map<string, SseClient>;
}

let httpServer: http.Server | null = null;
let heartbeatTimer: NodeJS.Timeout | null = null;
let boundPort = DEFAULT_PARTY_PORT;
const boundHost = '0.0.0.0';
const rooms = new Map<string, PartyRoomRecord>();
let ipcInitialized = false;

function generateRoomId(): string {
  return crypto.randomBytes(4).toString('hex');
}

function generateRoomPin(): string {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
}

function generateRoomToken(): string {
  return crypto.randomBytes(24).toString('hex');
}

function clampText(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

function getLocalIpv4Addresses(): string[] {
  const interfaces = os.networkInterfaces();
  const addresses: string[] = [];
  for (const key of Object.keys(interfaces)) {
    const entries = interfaces[key];
    if (!entries) continue;
    for (const alias of entries) {
      if (alias.family === 'IPv4' && !alias.internal) {
        addresses.push(alias.address);
      }
    }
  }
  return addresses;
}

function toRoomSnapshot(room: PartyRoomRecord): PartyRoomSnapshot {
  return {
    roomId: room.roomId,
    roomName: room.roomName,
    rev: room.rev,
    createdAtMs: room.createdAtMs,
    playback: { ...room.playback },
    queue: room.queue.map((entry) => ({ ...entry })),
    members: Array.from(room.members.values()).map((member) => ({ ...member })),
    chat: room.chat.map((msg) => ({ ...msg }))
  };
}

function writeJson(res: http.ServerResponse, statusCode: number, payload: unknown): void {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function sendSseEvent(res: http.ServerResponse, event: string, data: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function broadcastRoomEvent(room: PartyRoomRecord, event: string, data: unknown): void {
  for (const [clientId, client] of room.clients.entries()) {
    try {
      sendSseEvent(client.res, event, data);
    } catch {
      room.clients.delete(clientId);
    }
  }
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    req.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_JSON_BODY_BYTES) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          resolve(parsed as Record<string, unknown>);
        } else {
          reject(new Error('INVALID_JSON'));
        }
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });

    req.on('error', (err) => reject(err));
  });
}

function extractRequestToken(
  req: http.IncomingMessage,
  url: URL,
  body?: Record<string, unknown>
): string {
  const authHeader = String(req.headers['authorization'] || '').trim();
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }

  const headerToken = String(req.headers['x-party-token'] || '').trim();
  if (headerToken) return headerToken;

  const queryToken = String(url.searchParams.get('token') || '').trim();
  if (queryToken) return queryToken;

  if (body && typeof body.token === 'string' && body.token.trim()) {
    return body.token.trim();
  }

  return '';
}

function authenticateMember(
  room: PartyRoomRecord,
  token: string
): { member: PartyMemberInfo; isHost: boolean } | null {
  if (!token) return null;

  if (safeEqualStrings(token, room.hostToken)) {
    const hostMember = room.members.get(1);
    if (hostMember) {
      return { member: hostMember, isHost: true };
    }
  }

  for (const [memberId, expectedToken] of room.memberTokens.entries()) {
    if (safeEqualStrings(token, expectedToken)) {
      const member = room.members.get(memberId);
      if (member) {
        return { member, isHost: member.role === 'host' };
      }
    }
  }

  return null;
}

function sanitizeQueueEntries(
  rawQueue: unknown,
  room: PartyRoomRecord,
  addedBy: number
): PartyQueueEntry[] {
  if (!Array.isArray(rawQueue)) return room.queue;
  const sanitized: PartyQueueEntry[] = [];
  for (const item of rawQueue.slice(0, MAX_QUEUE_ENTRIES)) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const ytId =
      typeof obj.ytId === 'string' && obj.ytId.trim().length > 0 && obj.ytId.trim().length <= 16
        ? obj.ytId.trim()
        : null;
    const fingerprint =
      typeof obj.fingerprint === 'number' && Number.isSafeInteger(obj.fingerprint)
        ? obj.fingerprint
        : null;
    if (ytId === null && fingerprint === null) continue;

    const existingId =
      typeof obj.id === 'number' && Number.isInteger(obj.id) && obj.id > 0
        ? obj.id
        : room.nextEntryId++;
    if (existingId >= room.nextEntryId) {
      room.nextEntryId = existingId + 1;
    }

    const durationSec =
      typeof obj.durationSec === 'number' && Number.isFinite(obj.durationSec) && obj.durationSec >= 0
        ? obj.durationSec
        : 0;

    const fallbackYtId =
      typeof obj.fallbackYtId === 'string' &&
      obj.fallbackYtId.trim().length > 0 &&
      obj.fallbackYtId.trim().length <= 16
        ? obj.fallbackYtId.trim()
        : null;

    sanitized.push({
      id: existingId,
      addedBy: typeof obj.addedBy === 'number' && Number.isInteger(obj.addedBy) ? obj.addedBy : addedBy,
      ytId,
      fingerprint: ytId === null ? fingerprint : null,
      title: clampText(obj.title, MAX_TEXT_LENGTH),
      artist: clampText(obj.artist, MAX_TEXT_LENGTH),
      album: clampText(obj.album, MAX_TEXT_LENGTH),
      durationSec,
      fallbackYtId,
      fallbackApproximate: Boolean(obj.fallbackApproximate)
    });
  }
  return sanitized;
}

function handleCreateOrListRooms(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  body?: Record<string, unknown>
): void {
  if (req.method === 'GET') {
    const summary = Array.from(rooms.values()).map((room) => ({
      roomId: room.roomId,
      roomName: room.roomName,
      memberCount: room.members.size,
      isPlaying: room.playback.isPlaying,
      createdAtMs: room.createdAtMs
    }));
    writeJson(res, 200, { rooms: summary });
    return;
  }

  if (req.method !== 'POST') {
    writeJson(res, 405, { error: 'Method not allowed' });
    return;
  }

  const nowMs = Date.now();
  const roomId = generateRoomId();
  const requestedPin = typeof body?.pin === 'string' ? body.pin.trim() : '';
  const pin = requestedPin.length >= 4 && requestedPin.length <= 16 ? requestedPin : generateRoomPin();
  const roomName = clampText(body?.roomName, MAX_TEXT_LENGTH) || `Party ${roomId.slice(0, 4)}`;
  const hostName = clampText(body?.hostName, MAX_TEXT_LENGTH) || 'Host';
  const hostToken = generateRoomToken();

  const hostMember: PartyMemberInfo = {
    memberId: 1,
    name: hostName,
    role: 'host',
    listening: body?.listening !== false,
    joinedAtMs: nowMs
  };

  const room: PartyRoomRecord = {
    roomId,
    roomName,
    pin,
    hostToken,
    createdAtMs: nowMs,
    rev: 1,
    nextMemberId: 2,
    nextEntryId: 1,
    playback: {
      currentEntryId: null,
      isPlaying: false,
      positionSec: 0,
      hostTimestampMs: nowMs,
      playbackRate: 1.0,
      repeatMode: 'all',
      crossfadeMs: 0
    },
    queue: [],
    members: new Map([[1, hostMember]]),
    memberTokens: new Map([[1, hostToken]]),
    chat: [],
    clients: new Map()
  };

  if (Array.isArray(body?.queue)) {
    room.queue = sanitizeQueueEntries(body.queue, room, 1);
  }

  rooms.set(roomId, room);

  writeJson(res, 201, {
    roomId,
    pin,
    memberId: 1,
    role: 'host' as PartyRole,
    token: hostToken,
    state: toRoomSnapshot(room)
  });
}

function handleJoinRoom(res: http.ServerResponse, body: Record<string, unknown>): void {
  const roomId = typeof body.roomId === 'string' ? body.roomId.trim() : '';
  const pin = typeof body.pin === 'string' ? body.pin.trim() : '';
  const room = rooms.get(roomId);

  if (!room) {
    writeJson(res, 404, { error: 'Room not found' });
    return;
  }

  if (!pin || !safeEqualStrings(pin, room.pin)) {
    writeJson(res, 401, { error: 'Invalid room PIN' });
    return;
  }

  const memberId = room.nextMemberId++;
  const memberName = clampText(body.memberName, MAX_TEXT_LENGTH) || `Guest ${memberId}`;
  const memberToken = generateRoomToken();
  const member: PartyMemberInfo = {
    memberId,
    name: memberName,
    role: 'guest',
    listening: body.listening !== false,
    joinedAtMs: Date.now()
  };

  room.members.set(memberId, member);
  room.memberTokens.set(memberId, memberToken);
  room.rev += 1;

  broadcastRoomEvent(room, 'member', { rev: room.rev, member });

  writeJson(res, 200, {
    roomId: room.roomId,
    memberId,
    role: member.role,
    token: memberToken,
    state: toRoomSnapshot(room)
  });
}

function handleStateEndpoint(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  body?: Record<string, unknown>
): void {
  const roomId =
    (typeof body?.roomId === 'string' ? body.roomId.trim() : '') ||
    String(url.searchParams.get('roomId') || '').trim();
  const room = rooms.get(roomId);
  if (!room) {
    writeJson(res, 404, { error: 'Room not found' });
    return;
  }

  const token = extractRequestToken(req, url, body);
  const auth = authenticateMember(room, token);
  if (!auth) {
    writeJson(res, 401, { error: 'Unauthorized: valid room token required' });
    return;
  }

  if (req.method === 'GET') {
    writeJson(res, 200, { state: toRoomSnapshot(room) });
    return;
  }

  if (req.method !== 'POST') {
    writeJson(res, 405, { error: 'Method not allowed' });
    return;
  }

  if (!auth.isHost && auth.member.role !== 'admin') {
    writeJson(res, 403, { error: 'Forbidden: host or admin privileges required to update state' });
    return;
  }

  const nowMs = Date.now();
  const playbackPatch =
    body?.playback && typeof body.playback === 'object'
      ? (body.playback as Record<string, unknown>)
      : (body ?? {});

  if (playbackPatch.currentEntryId === null || typeof playbackPatch.currentEntryId === 'number') {
    room.playback.currentEntryId = playbackPatch.currentEntryId as number | null;
  }
  if (typeof playbackPatch.isPlaying === 'boolean') {
    room.playback.isPlaying = playbackPatch.isPlaying;
  }
  if (
    typeof playbackPatch.positionSec === 'number' &&
    Number.isFinite(playbackPatch.positionSec) &&
    playbackPatch.positionSec >= 0
  ) {
    room.playback.positionSec = playbackPatch.positionSec;
  }
  if (
    typeof playbackPatch.playbackRate === 'number' &&
    Number.isFinite(playbackPatch.playbackRate) &&
    playbackPatch.playbackRate > 0 &&
    playbackPatch.playbackRate <= 4
  ) {
    room.playback.playbackRate = playbackPatch.playbackRate;
  }
  if (
    typeof playbackPatch.durationSec === 'number' &&
    Number.isFinite(playbackPatch.durationSec) &&
    playbackPatch.durationSec >= 0
  ) {
    room.playback.durationSec = playbackPatch.durationSec;
  }
  if (
    playbackPatch.repeatMode === 'none' ||
    playbackPatch.repeatMode === 'one' ||
    playbackPatch.repeatMode === 'all'
  ) {
    room.playback.repeatMode = playbackPatch.repeatMode;
  }
  if (
    typeof playbackPatch.crossfadeMs === 'number' &&
    Number.isFinite(playbackPatch.crossfadeMs) &&
    playbackPatch.crossfadeMs >= 0
  ) {
    room.playback.crossfadeMs = Math.round(playbackPatch.crossfadeMs);
  }

  room.playback.hostTimestampMs =
    typeof playbackPatch.hostTimestampMs === 'number' &&
    Number.isFinite(playbackPatch.hostTimestampMs)
      ? Math.round(playbackPatch.hostTimestampMs)
      : nowMs;

  if (Array.isArray(body?.queue)) {
    room.queue = sanitizeQueueEntries(body.queue, room, auth.member.memberId);
  }

  room.rev += 1;
  const snapshot = toRoomSnapshot(room);
  broadcastRoomEvent(room, 'state', {
    rev: room.rev,
    playback: snapshot.playback,
    queue: snapshot.queue
  });

  writeJson(res, 200, { ok: true, state: snapshot });
}

function handleEventsEndpoint(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  body?: Record<string, unknown>
): void {
  const roomId =
    (typeof body?.roomId === 'string' ? body.roomId.trim() : '') ||
    String(url.searchParams.get('roomId') || '').trim();
  const room = rooms.get(roomId);
  if (!room) {
    writeJson(res, 404, { error: 'Room not found' });
    return;
  }

  const token = extractRequestToken(req, url, body);
  const auth = authenticateMember(room, token);
  if (!auth) {
    writeJson(res, 401, { error: 'Unauthorized: valid room token required' });
    return;
  }

  if (req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.flushHeaders?.();

    const clientId = crypto.randomBytes(8).toString('hex');
    room.clients.set(clientId, {
      id: clientId,
      memberId: auth.member.memberId,
      res
    });

    sendSseEvent(res, 'snapshot', toRoomSnapshot(room));

    req.on('close', () => {
      room.clients.delete(clientId);
    });
    return;
  }

  if (req.method === 'POST') {
    const eventType = clampText(body?.type, 32) || 'reaction';
    if (eventType === 'reaction') {
      const emoji = clampText(body?.emoji, MAX_REACTION_LENGTH);
      if (!emoji) {
        writeJson(res, 400, { error: 'Reaction emoji is required' });
        return;
      }
      const payload = {
        memberId: auth.member.memberId,
        memberName: auth.member.name,
        emoji,
        timestampMs: Date.now()
      };
      broadcastRoomEvent(room, 'reaction', payload);
      writeJson(res, 200, { ok: true, reaction: payload });
      return;
    }

    if (eventType === 'listening' && typeof body?.listening === 'boolean') {
      auth.member.listening = body.listening;
      room.rev += 1;
      broadcastRoomEvent(room, 'member', { rev: room.rev, member: { ...auth.member } });
      writeJson(res, 200, { ok: true, member: { ...auth.member } });
      return;
    }

    writeJson(res, 400, { error: `Unsupported event type: ${eventType}` });
    return;
  }

  writeJson(res, 405, { error: 'Method not allowed' });
}

function handleChatEndpoint(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  body: Record<string, unknown>
): void {
  if (req.method !== 'POST') {
    writeJson(res, 405, { error: 'Method not allowed' });
    return;
  }

  const roomId =
    (typeof body.roomId === 'string' ? body.roomId.trim() : '') ||
    String(url.searchParams.get('roomId') || '').trim();
  const room = rooms.get(roomId);
  if (!room) {
    writeJson(res, 404, { error: 'Room not found' });
    return;
  }

  const token = extractRequestToken(req, url, body);
  const auth = authenticateMember(room, token);
  if (!auth) {
    writeJson(res, 401, { error: 'Unauthorized: valid room token required' });
    return;
  }

  if (typeof body.emoji === 'string' && body.emoji.trim()) {
    const emoji = clampText(body.emoji, MAX_REACTION_LENGTH);
    const reaction = {
      memberId: auth.member.memberId,
      memberName: auth.member.name,
      emoji,
      timestampMs: Date.now()
    };
    broadcastRoomEvent(room, 'reaction', reaction);
    writeJson(res, 200, { ok: true, reaction });
    return;
  }

  const text = clampText(body.text, MAX_CHAT_LENGTH);
  if (!text) {
    writeJson(res, 400, { error: 'Chat message text is required' });
    return;
  }

  const message: PartyChatEntry = {
    id: crypto.randomBytes(6).toString('hex'),
    memberId: auth.member.memberId,
    memberName: auth.member.name,
    text,
    timestampMs: Date.now()
  };

  room.chat.push(message);
  if (room.chat.length > MAX_CHAT_HISTORY) {
    room.chat.shift();
  }
  room.rev += 1;

  broadcastRoomEvent(room, 'chat', { rev: room.rev, message });
  writeJson(res, 200, { ok: true, message });
}

async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
  const pathname = url.pathname.replace(/\/+$/, '') || '/';

  let body: Record<string, unknown> | undefined;
  if (req.method === 'POST') {
    try {
      body = await readJsonBody(req);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'PAYLOAD_TOO_LARGE') {
        writeJson(res, 413, { error: 'Request payload too large' });
      } else {
        writeJson(res, 400, { error: 'Invalid JSON request body' });
      }
      return;
    }
  }

  switch (pathname) {
    case '/party/rooms':
      handleCreateOrListRooms(req, res, body);
      return;
    case '/party/join':
      if (req.method !== 'POST') {
        writeJson(res, 405, { error: 'Method not allowed' });
        return;
      }
      handleJoinRoom(res, body ?? {});
      return;
    case '/party/state':
      handleStateEndpoint(req, res, url, body);
      return;
    case '/party/events':
      handleEventsEndpoint(req, res, url, body);
      return;
    case '/party/chat':
      handleChatEndpoint(req, res, url, body ?? {});
      return;
    default:
      writeJson(res, 404, { error: 'Not found' });
  }
}

export function getPartyServerStatus(): PartyServerStatus {
  let clientCount = 0;
  for (const room of rooms.values()) {
    clientCount += room.clients.size;
  }
  return {
    running: httpServer !== null && httpServer.listening,
    host: boundHost,
    port: boundPort,
    addresses: getLocalIpv4Addresses(),
    roomCount: rooms.size,
    clientCount
  };
}

export async function startPartyServer(port: number = DEFAULT_PARTY_PORT): Promise<PartyServerStatus> {
  if (httpServer && httpServer.listening) {
    return getPartyServerStatus();
  }

  const targetPort =
    typeof port === 'number' && Number.isInteger(port) && port >= 0 && port <= 65535
      ? port
      : DEFAULT_PARTY_PORT;

  const server = http.createServer((req, res) => {
    void handleRequest(req, res);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(targetPort, boundHost, () => {
      server.removeListener('error', reject);
      const addr = server.address();
      boundPort = typeof addr === 'object' && addr ? addr.port : targetPort;
      resolve();
    });
  });

  httpServer = server;

  heartbeatTimer = setInterval(() => {
    for (const room of rooms.values()) {
      for (const [clientId, client] of room.clients.entries()) {
        try {
          if (!client.res.writableEnded && !client.res.destroyed) {
            client.res.write(': heartbeat\n\n');
          } else {
            room.clients.delete(clientId);
          }
        } catch {
          room.clients.delete(clientId);
        }
      }
    }
  }, SSE_HEARTBEAT_INTERVAL_MS);
  heartbeatTimer.unref?.();

  return getPartyServerStatus();
}

export async function stopPartyServer(): Promise<void> {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }

  for (const room of rooms.values()) {
    for (const client of room.clients.values()) {
      try {
        client.res.end();
      } catch {
        // ignore closed client stream
      }
    }
    room.clients.clear();
  }
  rooms.clear();

  const server = httpServer;
  httpServer = null;
  if (!server) return;

  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
}

export function initializePartyRelay(): void {
  if (ipcInitialized) return;
  ipcInitialized = true;

  ipcMain.removeHandler('party:start');
  ipcMain.removeHandler('party:stop');
  ipcMain.removeHandler('party:status');

  ipcMain.handle('party:start', async (_event, port?: number) => {
    return startPartyServer(port);
  });

  ipcMain.handle('party:stop', async () => {
    await stopPartyServer();
    return getPartyServerStatus();
  });

  ipcMain.handle('party:status', () => {
    return getPartyServerStatus();
  });
}
