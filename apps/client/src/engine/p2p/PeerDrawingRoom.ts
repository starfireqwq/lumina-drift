import { decodeOfflineSignal, encodeOfflineSignal } from './offlineSdpCodec';
import { P2PChunkReassembler, sendChunkedWithBackpressure } from './p2pChunker';
import { buildRtcConfiguration } from './p2pSettings';

export interface DrawingOperation {
  author: string;
  clock: number;
  from: [number, number];
  to: [number, number];
  color: string;
  width: number;
}

interface Link {
  pc: RTCPeerConnection;
  channel: RTCDataChannel | null;
  outgoing: DrawingOperation[];
  flushing: boolean;
  flushTimer?: ReturnType<typeof setTimeout>;
  handshakeTimer?: ReturnType<typeof setTimeout>;
}

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const BATCH_SIZE = 128;
const BATCH_WINDOW_MS = 8;
const MIN_LINKS_FOR_BATCHING = 6;

function isPoint(value: unknown): value is [number, number] {
  return Array.isArray(value) && value.length === 2 &&
    value.every((coordinate) => Number.isFinite(coordinate) && coordinate >= 0 && coordinate <= 1);
}

function isOperation(value: unknown): value is DrawingOperation {
  if (!value || typeof value !== 'object') return false;
  const op = value as Partial<DrawingOperation>;
  return typeof op.author === 'string' && UUID.test(op.author) &&
    typeof op.clock === 'number' && Number.isSafeInteger(op.clock) && op.clock > 0 &&
    isPoint(op.from) && isPoint(op.to) &&
    typeof op.color === 'string' && /^#[a-fA-F0-9]{6}$/.test(op.color) &&
    typeof op.width === 'number' && Number.isFinite(op.width) && op.width >= 1 && op.width <= 32;
}

export function compareDrawingOperations(a: DrawingOperation, b: DrawingOperation): number {
  return a.clock - b.clock || (a.author < b.author ? -1 : Number(a.author !== b.author));
}

export class PeerDrawingRoom {
  private readonly peerId = crypto.randomUUID();
  private readonly links = new Set<Link>();
  private readonly operations = new Map<string, DrawingOperation>();
  private clock = 0;
  private messageId = 0;
  private pendingOffer: Link | null = null;
  private roomId = '';
  private openConnections = 0;

  constructor(
    private readonly onOperations: (operations: DrawingOperation[]) => void,
    private readonly onConnections: (count: number) => void,
    private readonly onConnectionError: () => void = () => {},
  ) {}

  async invite(relayOnly = false): Promise<string> {
    if (this.pendingOffer) this.closeLink(this.pendingOffer);
    this.roomId ||= crypto.randomUUID().toUpperCase();
    const link = this.createLink(relayOnly);
    this.pendingOffer = link;
    this.attach(link, link.pc.createDataChannel('lumina-peer-drawing-v1'));
    try {
      await link.pc.setLocalDescription(await link.pc.createOffer());
      return await this.encodeSignal(link, 'offer');
    } catch (error) {
      this.closeLink(link);
      throw error;
    }
  }

  async join(code: string, relayOnly = false): Promise<string> {
    const offer = decodeOfflineSignal(code, 'offer');
    if (!UUID.test(offer.roomCode) || offer.peerId === this.peerId ||
        (this.roomId && this.roomId !== offer.roomCode)) {
      throw new Error('This invitation belongs to another drawing room.');
    }
    const previousRoom = this.roomId;
    const link = this.createLink(relayOnly);
    this.roomId = offer.roomCode;
    try {
      await link.pc.setRemoteDescription({ type: 'offer', sdp: offer.sdp });
      await link.pc.setLocalDescription(await link.pc.createAnswer());
      return await this.encodeSignal(link, 'answer');
    } catch (error) {
      this.closeLink(link);
      this.roomId = previousRoom;
      throw error;
    }
  }

  async accept(code: string): Promise<void> {
    const link = this.pendingOffer;
    if (!link) throw new Error('Create an invitation first.');
    const answer = decodeOfflineSignal(code, 'answer');
    if (answer.roomCode !== this.roomId || answer.peerId === this.peerId) {
      throw new Error('This answer belongs to another drawing room.');
    }
    await link.pc.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
    this.pendingOffer = null;
    if (this.links.has(link) && link.channel?.readyState !== 'open') {
      link.handshakeTimer = setTimeout(() => this.failLink(link), 20_000);
    }
  }

  draw(operation: Omit<DrawingOperation, 'author' | 'clock'>): void {
    const op = { ...operation, author: this.peerId, clock: this.clock + 1 };
    this.merge([op]);
  }

  close(): void {
    for (const link of this.links) this.closeLink(link);
  }

  private merge(operations: readonly unknown[], source?: Link): void {
    const added: DrawingOperation[] = [];
    for (const op of operations) {
      if (!isOperation(op)) continue;
      const key = `${op.author}:${op.clock}`;
      if (this.operations.has(key)) continue;
      this.operations.set(key, op);
      this.clock = Math.max(this.clock, op.clock);
      added.push(op);
    }
    if (!added.length) return;
    this.onOperations(added);
    for (const link of this.links) {
      if (link !== source) this.send(link, added);
    }
  }

  private createLink(relayOnly: boolean): Link {
    const config = buildRtcConfiguration();
    if (relayOnly) {
      config.iceServers = config.iceServers?.flatMap((server) => {
        const urls = [server.urls].flat().filter((url) => /^turns?:/i.test(url));
        return urls.length ? [{ ...server, urls }] : [];
      });
      if (!config.iceServers?.length) throw new Error('TURN_REQUIRED');
      config.iceTransportPolicy = 'relay';
    }
    const pc = new RTCPeerConnection(config);
    const link: Link = { pc, channel: null, outgoing: [], flushing: false };
    this.links.add(link);
    pc.ondatachannel = ({ channel }) => this.attach(link, channel);
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') this.failLink(link);
      if (pc.connectionState === 'closed') this.closeLink(link);
    };
    return link;
  }

  private attach(link: Link, channel: RTCDataChannel): void {
    if (channel.label !== 'lumina-peer-drawing-v1' || link.channel) {
      channel.close();
      return;
    }
    link.channel = channel;
    channel.binaryType = 'arraybuffer';
    const reassembler = new P2PChunkReassembler();
    const onOpen = () => {
      clearTimeout(link.handshakeTimer);
      this.notifyConnections();
      let batch: DrawingOperation[] = [];
      for (const operation of this.operations.values()) {
        batch.push(operation);
        if (batch.length === BATCH_SIZE) {
          this.send(link, batch);
          batch = [];
        }
      }
      if (batch.length) this.send(link, batch);
    };
    channel.onopen = onOpen;
    channel.onclose = () => this.closeLink(link);
    channel.onmessage = ({ data }) => {
      if (!(data instanceof ArrayBuffer)) return;
      try {
        const message = reassembler.pushChunk<unknown>(new Uint8Array(data))?.payload;
        if (Array.isArray(message) && message.length <= BATCH_SIZE) this.merge(message, link);
      } catch {
        this.closeLink(link);
      }
    };
    if (channel.readyState === 'open') onOpen();
  }

  private send(link: Link, batch: DrawingOperation[]): void {
    if (link.channel?.readyState !== 'open') return;
    link.outgoing.push(...batch);
    if (link.flushing || link.flushTimer !== undefined) return;
    if (this.openConnections < MIN_LINKS_FOR_BATCHING) {
      void this.flushOutgoing(link);
      return;
    }
    link.flushTimer = setTimeout(() => {
      link.flushTimer = undefined;
      void this.flushOutgoing(link);
    }, BATCH_WINDOW_MS);
  }

  private async flushOutgoing(link: Link): Promise<void> {
    const channel = link.channel;
    if (!channel || !this.links.has(link)) return;
    link.flushing = true;
    try {
      while (link.outgoing.length) {
        const batch = link.outgoing.splice(0, BATCH_SIZE);
        await sendChunkedWithBackpressure(channel, ++this.messageId, batch);
      }
    } catch {
      this.failLink(link);
    } finally {
      link.flushing = false;
    }
  }

  private closeLink(link: Link): void {
    if (!this.links.delete(link)) return;
    clearTimeout(link.flushTimer);
    clearTimeout(link.handshakeTimer);
    link.outgoing.length = 0;
    if (this.pendingOffer === link) this.pendingOffer = null;
    link.channel?.close();
    link.pc.close();
    this.notifyConnections();
  }

  private failLink(link: Link): void {
    if (!this.links.has(link)) return;
    this.closeLink(link);
    this.onConnectionError();
  }

  private notifyConnections(): void {
    this.openConnections = [...this.links].filter((link) => link.channel?.readyState === 'open').length;
    this.onConnections(this.openConnections);
  }

  private async encodeSignal(link: Link, kind: 'offer' | 'answer'): Promise<string> {
    const { pc } = link;
    if (pc.iceGatheringState !== 'complete') {
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          pc.removeEventListener('icegatheringstatechange', onChange);
          resolve();
        };
        const onChange = () => {
          if (pc.iceGatheringState === 'complete') finish();
        };
        const timer = setTimeout(finish, 4000);
        pc.addEventListener('icegatheringstatechange', onChange);
      });
    }
    const sdp = pc.localDescription?.sdp;
    if (!sdp || !this.links.has(link)) throw new Error('The connection closed during setup.');
    if (pc.getConfiguration().iceTransportPolicy === 'relay' && !/^a=candidate:.*\btyp relay\b/m.test(sdp)) {
      throw new Error('TURN_UNAVAILABLE');
    }
    return encodeOfflineSignal({ kind, roomCode: this.roomId, peerId: this.peerId, sdp });
  }
}
