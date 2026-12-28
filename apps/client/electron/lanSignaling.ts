import * as http from 'node:http';
import { createHash } from 'node:crypto';
import * as dgram from 'node:dgram';
import { networkInterfaces } from 'node:os';

export interface LanSignalingRoomMeta {
  roomCode: string;
  title: string;
  hostName: string;
  onlineCount?: number;
  maxMembers?: number;
  hasPassword?: boolean;
}

export interface LanSignalingStatus {
  running: boolean;
  port: number;
  urls: string[];
  primaryUrl: string | null;
  room: LanSignalingRoomMeta | null;
}

export interface LanDiscoveredRoom extends Required<LanSignalingRoomMeta> {
  signalingUrl: string;
  discoveredAt: number;
  source: 'udp' | 'mdns';
}

interface Options {
  host?: string;
  port?: number;
  discoveryPort?: number;
  enableDiscovery?: boolean;
}

const MAX_BYTES = 32 * 1024;
const MAX_PEERS = 6;
const cors = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };
type Socket = http.IncomingMessage['socket'];
type Peer = { socket: Socket; peerId: string; role: string; displayName: string };

function metadata(value: LanSignalingRoomMeta): LanSignalingRoomMeta {
  if (typeof value?.roomCode !== 'string' || !/^[a-z0-9]{6}$/i.test(value.roomCode) ||
      typeof value.title !== 'string' || typeof value.hostName !== 'string') {
    throw new Error('Invalid LAN room');
  }
  // Only public fields may reach HTTP or UDP, even if IPC supplied extra keys.
  const room: LanSignalingRoomMeta = {
    roomCode: value.roomCode.toUpperCase(), title: value.title.slice(0, 128),
    hostName: value.hostName.slice(0, 32),
  };
  if (Number.isInteger(value.onlineCount)) room.onlineCount = value.onlineCount;
  if (Number.isInteger(value.maxMembers)) room.maxMembers = value.maxMembers;
  if (typeof value.hasPassword === 'boolean') room.hasPassword = value.hasPassword;
  return room;
}

const PRIVATE_LAN_IP = /^(192\.168|10|172\.(1[6-9]|2\d|3[01]))\./;
const LINK_LOCAL_IP = /^169\.254\./;

function interfaces() {
  try {
    return Object.values(networkInterfaces()).flatMap(list => list ?? [])
      .filter(info => !info.internal && info.family === 'IPv4' && !LINK_LOCAL_IP.test(info.address))
      .sort((a, b) => Number(PRIVATE_LAN_IP.test(b.address)) - Number(PRIVATE_LAN_IP.test(a.address)));
  } catch { return []; }
}

function frame(op: number, data: Uint8Array) {
  const header = Buffer.alloc(data.length < 126 ? 2 : data.length <= 65535 ? 4 : 10);
  header[0] = 0x80 | op;
  header[1] = header.length === 2 ? data.length : header.length === 4 ? 126 : 127;
  if (header.length === 4) header.writeUInt16BE(data.length, 2);
  if (header.length === 10) header.writeBigUInt64BE(BigInt(data.length), 2);
  return Buffer.concat([header, data]);
}

function send(socket: Socket, message: unknown) {
  if (socket.writable && !socket.writableEnded) socket.write(frame(1, Buffer.from(JSON.stringify(message))));
}

function receive(socket: Socket, onText: (text: string) => void, leave: () => void) {
  let pending: Buffer = Buffer.alloc(0);
  let skip = 0;
  let fragmented = false;
  let rejected = false;
  let size = 0;
  const parts: Buffer[] = [];
  const decoder = new TextDecoder('utf-8', { fatal: true });

  function close(payload: Uint8Array = Buffer.from([3, 234])) { // 1002 protocol error
    leave();
    socket.end(frame(8, payload));
    socket.setTimeout(1000, () => socket.destroy());
  }

  return (chunk: Buffer) => {
    if (socket.writableEnded) return;
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    while (pending.length) {
      if (skip) {
        const n = Math.min(skip, pending.length);
        skip -= n;
        pending = pending.subarray(n);
        continue;
      }
      if (pending.length < 2) return;
      const first = pending[0], op = first & 15, fin = !!(first & 128);
      const len = pending[1] & 127;
      const mask = len === 127 ? 10 : len === 126 ? 4 : 2;
      const offset = mask + 4;
      if ((first & 112) || !(pending[1] & 128) || ![0, 1, 2, 8, 9, 10].includes(op) ||
          (op >= 8 && (!fin || len > 125)) || (op < 8 && (op === 0) !== fragmented)) return close();
      if (pending.length < offset) return;
      const length = len === 127 ? Number(pending.readBigUInt64BE(2)) :
        len === 126 ? pending.readUInt16BE(2) : len;
      if (!Number.isSafeInteger(length) || (len === 126 && length < 126) ||
          (len === 127 && length < 65536)) return close();

      // Drain oversized messages without allocating their declared length.
      if (op < 8 && (rejected || op === 2 || size + length > MAX_BYTES)) {
        if (!rejected) send(socket, {
          type: 'room_error', code: 'PAYLOAD_TOO_LARGE',
          message: 'Only small text SDP/ICE signaling messages are allowed',
        });
        rejected = fragmented = !fin;
        size = parts.length = 0;
        pending = pending.subarray(offset);
        skip = length;
        continue;
      }
      if (pending.length < offset + length) return;
      const data = pending.subarray(offset, offset + length);
      for (let i = 0; i < length; i++) data[i] ^= pending[mask + (i & 3)];
      pending = pending.subarray(offset + length);
      if (op === 8) {
        if (length === 1) return close();
        if (length >= 2) {
          const code = data.readUInt16BE();
          if (code < 1000 || code >= 5000 || [1004, 1005, 1006].includes(code) ||
              (code > 1014 && code < 3000)) return close();
          try { decoder.decode(data.subarray(2)); } catch { return close(Buffer.from([3, 239])); }
        }
        return close(data);
      }
      if (op === 9) socket.write(frame(10, data));
      if (op >= 8) continue;
      fragmented = !fin;
      if (length) parts.push(Buffer.from(data));
      size += length;
      if (fin) {
        let text: string;
        try { text = decoder.decode(Buffer.concat(parts, size)); }
        catch { return close(Buffer.from([3, 239])); }
        size = parts.length = 0;
        onText(text);
      }
    }
  };
}

function upgrade(req: http.IncomingMessage, socket: Socket, head: Buffer, rooms: Map<string, Set<Peer>>) {
  function reject(status: number) {
    socket.end('HTTP/1.1 ' + status + ' ' + http.STATUS_CODES[status] +
      '\r\nConnection: close\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: no-store\r\nContent-Length: 0\r\n\r\n');
  }
  const [path, query] = (req.url ?? '').split(/\?(.*)/);
  const roomCode = /^\/room\/([a-z0-9]{6})$/i.exec(path)?.[1].toUpperCase();
  if (req.method !== 'GET' || !roomCode) return reject(404);
  const params = new URLSearchParams(query);
  const peerId = params.get('peerId'), role = params.get('role');
  const displayName = (params.get('name') || 'Painter').slice(0, 32);
  const key = req.headers['sec-websocket-key'];
  if (!peerId || peerId.length > 64 || (role !== 'host' && role !== 'guest') ||
      req.headers.upgrade?.toLowerCase() !== 'websocket' || req.headers['sec-websocket-version'] !== '13' ||
      !key || !/^[A-Za-z0-9+/]{22}==$/.test(key) || Buffer.from(key, 'base64').toString('base64') !== key)
    return reject(400);
  const peers = rooms.get(roomCode) ?? new Set<Peer>();
  if (peers.size >= MAX_PEERS) return reject(409);
  if (!peers.size && role === 'guest') return reject(404);
  const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  const peer = { socket, peerId, role, displayName };
  function joined(p: Peer) {
    return { type: 'peer_joined', roomCode, peerId: p.peerId, role: p.role, displayName: p.displayName };
  }
  for (const other of peers) {
    send(other.socket, joined(peer));
    send(socket, joined(other));
  }
  peers.add(peer);
  rooms.set(roomCode, peers);
  const leave = () => {
    if (!peers.delete(peer)) return;
    if (!peers.size) rooms.delete(roomCode);
    for (const other of peers) send(other.socket, { type: 'peer_left', peerId });
  };
  socket.once('error', leave);
  socket.once('close', leave);
  socket.once('end', () => { leave(); socket.end(); });
  const read = receive(socket, text => {
    try {
      const msg = JSON.parse(text);
      if (msg?.type === 'ping') send(socket, { type: 'pong' });
      if (msg?.type === 'signal' && typeof msg.toPeerId === 'string') {
        for (const target of peers) {
          if (target.peerId === msg.toPeerId) {
            send(target.socket, { ...msg, fromPeerId: peerId });
            break;
          }
        }
      }
    } catch { /* Ignore malformed signaling JSON. */ }
  }, leave);
  socket.on('data', read);
  if (head.length) read(head);
}

function closeUdp(socket: dgram.Socket) {
  try { socket.close(); } catch { /* Already closed or never bound. */ }
}

function datagram(socket: dgram.Socket, data: string, port: number, address: string) {
  try { socket.send(data, port, address, () => {}); } catch { /* Discovery is optional. */ }
}

export class LanSignalingService {
  private readonly options: Options;
  private server?: http.Server;
  private udp?: dgram.Socket;
  private readonly scans = new Set<() => void>();
  private readonly sockets = new Set<Socket>();
  private room: LanSignalingRoomMeta | null = null;
  private port = 0;
  private lifecycle = Promise.resolve();

  constructor(options: Options = {}) {
    this.options = { ...options };
    if (options.port === 3000 || options.discoveryPort === 3000) throw new Error('Reserved port');
  }

  getStatus(): LanSignalingStatus {
    const host = this.options.host;
    const ips = host && host !== '0.0.0.0' ? [host] : interfaces().map(info => info.address);
    const urls = this.port ? [...new Set(ips)].map(ip => 'http://' + ip + ':' + this.port) : [];
    return { running: !!this.port, port: this.port, urls, primaryUrl: urls[0] ?? null,
      room: this.room && { ...this.room } };
  }

  updateRoom(meta: Partial<LanSignalingRoomMeta>) {
    if (this.room) this.room = metadata({ ...this.room, ...meta });
    return this.getStatus();
  }

  start(meta: LanSignalingRoomMeta): Promise<LanSignalingStatus> {
    const task = this.lifecycle.then(async () => {
      const room = metadata(meta);
      if (this.server) {
        this.room = room;
        return this.getStatus();
      }
      const rooms = new Map<string, Set<Peer>>();
      const server = http.createServer((req, res) => {
        const path = req.url?.split('?')[0];
        if (req.method === 'OPTIONS') {
          res.writeHead(204, { ...cors, 'Access-Control-Allow-Methods': 'GET, OPTIONS',
            'Access-Control-Allow-Headers': '*' }).end();
        } else if (req.method === 'GET' && (path === '/health' || path === '/lan-info')) {
          const info = path === '/health' ? { service: 'lumina-lan-signaling' } : { urls: this.getStatus().urls };
          res.writeHead(200, { ...cors, 'Content-Type': 'application/json; charset=utf-8' })
            .end(JSON.stringify({ ok: true, room: this.room, ...info }));
        } else res.writeHead(404, cors).end();
      });
      server.on('connection', socket => {
        this.sockets.add(socket);
        socket.once('close', () => this.sockets.delete(socket));
        socket.on('error', () => socket.destroy());
      });
      server.on('upgrade', (req, socket, head) => upgrade(req, socket as Socket, head, rooms));
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(this.options.port ?? 0, this.options.host ?? '0.0.0.0', () => {
          server.off('error', reject);
          resolve();
        });
      });
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        throw new Error('No TCP address');
      }
      this.server = server;
      this.port = address.port;
      this.room = room;
      if (this.options.enableDiscovery !== false) await this.respond();
      return this.getStatus();
    });
    this.lifecycle = task.then(() => {}, () => {});
    return task;
  }

  stop(): Promise<void> {
    this.lifecycle = this.lifecycle.then(async () => {
      for (const finish of this.scans) finish();
      if (this.udp) closeUdp(this.udp);
      this.udp = undefined;
      this.room = null;
      this.port = 0;
      const server = this.server;
      this.server = undefined;
      if (server) {
        await new Promise<void>(resolve => {
          server.close(() => resolve());
          for (const socket of this.sockets) socket.destroy();
        });
      }
    });
    return this.lifecycle;
  }

  private respond(): Promise<void> {
    return new Promise(resolve => {
      try {
        const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
        this.udp = socket;
        socket.on('error', () => { closeUdp(socket); resolve(); });
        socket.on('message', (data, remote) => {
          if (!this.room || !this.port || data.length > 512 || remote.port === 3000) return;
          try {
            if (JSON.parse(data.toString())?.type !== 'lumina-lan-discover') return;
            datagram(socket, JSON.stringify({ type: 'lumina-lan-room', ...this.room, port: this.port }),
              remote.port, remote.address);
          } catch { /* Ignore unrelated LAN traffic. */ }
        });
        socket.bind(this.options.discoveryPort ?? 41234, this.options.host ?? '0.0.0.0', resolve);
      } catch {
        if (this.udp) closeUdp(this.udp);
        resolve();
      }
    });
  }

  // Guests scan from an ephemeral socket without starting a TCP server.
  discover(timeoutMs = 1200): Promise<LanDiscoveredRoom[]> {
    if (this.options.enableDiscovery === false) return Promise.resolve([]);
    return new Promise(resolve => {
      const found = new Map<string, LanDiscoveredRoom>();
      let socket: dgram.Socket;
      const finish = () => {
        if (!this.scans.delete(finish)) return;
        clearTimeout(timer);
        if (socket) closeUdp(socket);
        resolve([...found.values()]);
      };
      this.scans.add(finish);
      const timer = setTimeout(finish, Math.max(1, Math.min(10000, timeoutMs)));
      try {
        socket = dgram.createSocket('udp4');
        socket.on('error', finish);
        socket.on('message', (data, remote) => {
          if (data.length > 2048) return;
          try {
            const msg = JSON.parse(data.toString());
            if (msg?.type !== 'lumina-lan-room' || !Number.isInteger(msg.port) ||
                msg.port < 1 || msg.port > 65535 || msg.port === 3000) return;
            if (LINK_LOCAL_IP.test(remote.address)) return;
            const room = metadata(msg);
            const signalingUrl = 'http://' + remote.address + ':' + msg.port;
            const existing = found.get(room.roomCode);
            const existingPreferred = existing ? PRIVATE_LAN_IP.test(existing.signalingUrl.slice(7)) : false;
            const nextPreferred = PRIVATE_LAN_IP.test(remote.address);
            if (!existing || (!existingPreferred && nextPreferred)) {
              found.set(room.roomCode, {
                ...room, signalingUrl, onlineCount: room.onlineCount ?? 1,
                maxMembers: room.maxMembers ?? MAX_PEERS, hasPassword: room.hasPassword ?? false,
                source: 'udp', discoveredAt: Date.now(),
              });
            }
          } catch { /* Invalid announcement. */ }
        });
        socket.bind(0, this.options.host ?? '0.0.0.0', () => {
          if (!this.scans.has(finish)) return;
          const addresses = new Set<string>();
          if (this.options.host === '127.0.0.1') addresses.add('127.0.0.1');
          else {
            try { socket.setBroadcast(true); } catch { return finish(); }
            addresses.add('255.255.255.255');
            for (const { address, netmask } of interfaces()) {
              const mask = netmask.split('.').map(Number);
              addresses.add(address.split('.').map((v, i) => Number(v) | (255 ^ mask[i])).join('.'));
            }
          }
          for (const address of addresses) {
            datagram(socket, '{"type":"lumina-lan-discover"}', this.options.discoveryPort ?? 41234, address);
          }
        });
      } catch { finish(); }
    });
  }
}
