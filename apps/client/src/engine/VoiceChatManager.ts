/**
 * WebRTC Native Voice Chat Engine for AtelierSync Multi-User Drawing Rooms
 * Implements low-latency peer-to-peer audio mesh, voice activity detection (VAD), and mic controls.
 */

import { Socket } from 'socket.io-client';
import { buildRtcConfiguration, getP2PNetworkSettings } from './p2p/p2pSettings';
import type { P2PStarSession } from './p2p/P2PStarSession';
import type { P2PVoicePacket } from './p2p/p2pStarProtocol';
import { currentTranslations } from '../locales';

export interface VoiceSignalingAdapter {
  readonly mode: 'socket' | 'p2p';
  isConnected(): boolean;
  getSelfPeerId(): string | undefined;
  emitJoin(canvasId: string, userId: string, displayName: string): void;
  emitLeave(canvasId: string, userId: string): void;
  emitState(canvasId: string, userId: string, isMuted: boolean, isSpeaking: boolean): void;
  emitSignal(params: {
    canvasId: string;
    targetPeerId: string;
    fromUserId: string;
    fromDisplayName: string;
    signalType: 'offer' | 'answer' | 'candidate';
    signalData: unknown;
  }): void;
}

interface VoicePeer {
  socketId: string;
  userId: string;
  displayName: string;
  isMuted: boolean;
  isSpeaking: boolean;
  audioElement?: HTMLAudioElement;
  connection?: RTCPeerConnection;
}

interface VoiceParticipant {
  userId: string;
  displayName: string;
  socketIds: string[];
  isMuted: boolean;
  isSpeaking: boolean;
}

type VoicePresence = Pick<VoicePeer, 'socketId' | 'userId' | 'displayName'> &
  Partial<Pick<VoicePeer, 'isMuted' | 'isSpeaking'>>;

export interface VoiceChatState {
  isInVoice: boolean;
  isMuted: boolean;
  isSpeaking: boolean;
  activePeers: VoiceParticipant[];
  inputDeviceId?: string;
  outputDeviceId?: string;
  error?: string | null;
}

type SinkSelectable = { setSinkId?: (id: string) => Promise<void> };
const CUE_NOTES = { join: [523, 784], leave: [784, 392], mute: [440, 330], unmute: [440, 660] } as const;
const ICE_DISCONNECTED_TIMEOUT_MS = 6000;

export class VoiceChatManager {
  private socket: Socket | null = null;
  private p2pSession: P2PStarSession | null = null;
  private unsubP2PVoice: (() => void) | null = null;
  private unsubP2PSnapshot: (() => void) | null = null;
  private activeTransportMode: 'socket' | 'p2p' | null = null;
  private canvasId: string | null = null;
  private localStream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private vadInterval: number | null = null;
  private cueContext: AudioContext | null = null;
  private inputDeviceId = localStorage.getItem('atelier_voice_input') ?? '';
  private outputDeviceId = localStorage.getItem('atelier_voice_output') ?? '';
  private joining = false;
  private selfUserId: string | undefined;
  private selfDisplayName = 'Painter';
  private errorMessage: string | null = null;
  private iceTimers = new Map<string, ReturnType<typeof setTimeout>>();

  private peers = new Map<string, VoicePeer>(); // socketId or peerId -> VoicePeer
  private isInVoice = false;
  private isMuted = false;
  private isSpeaking = false;

  private listeners = new Set<(state: VoiceChatState) => void>();

  constructor() {}

  public init(socket: Socket) {
    if (this.socket === socket) return;
    if (this.activeTransportMode === 'socket') {
      this.leaveVoice();
    }
    this.socket = socket;
    this.setupSocketListeners();
    socket.on('disconnect', () => {
      if (this.socket === socket && this.activeTransportMode === 'socket') this.leaveVoice();
    });
  }

  public setP2PSession(session: P2PStarSession | null) {
    if (this.p2pSession === session) return;
    this.unsubP2PVoice?.();
    this.unsubP2PVoice = null;
    this.unsubP2PSnapshot?.();
    this.unsubP2PSnapshot = null;
    if (this.activeTransportMode === 'p2p') {
      this.leaveVoice();
    }
    this.p2pSession = session;
    if (session) {
      this.unsubP2PVoice = session.onVoicePacket((pkt) => {
        void this.handleP2PVoicePacket(pkt);
      });
      this.unsubP2PSnapshot = session.subscribe((snap) => {
        if (!snap.active && this.activeTransportMode === 'p2p' && this.isInVoice) {
          this.leaveVoice();
        }
      });
    }
  }

  public clearError() {
    if (!this.errorMessage) return;
    this.errorMessage = null;
    this.notify();
  }

  private resolveAdapter(): VoiceSignalingAdapter | null {
    const p2p = this.p2pSession;
    if (p2p && p2p.getSnapshot().active) {
      return {
        mode: 'p2p',
        isConnected: () => p2p.getSnapshot().active,
        getSelfPeerId: () => p2p.getSnapshot().localPeerId || undefined,
        emitJoin: (_canvasId, userId, displayName) => {
          p2p.sendVoicePacket({
            type: 'VOICE_JOIN',
            peerId: p2p.getSnapshot().localPeerId,
            userId,
            displayName,
          });
        },
        emitLeave: (_canvasId, userId) => {
          p2p.sendVoicePacket({
            type: 'VOICE_LEAVE',
            peerId: p2p.getSnapshot().localPeerId,
            userId,
          });
        },
        emitState: (_canvasId, userId, isMuted, isSpeaking) => {
          p2p.sendVoicePacket({
            type: 'VOICE_STATE',
            peerId: p2p.getSnapshot().localPeerId,
            userId,
            isMuted,
            isSpeaking,
          });
        },
        emitSignal: ({ targetPeerId, fromUserId, fromDisplayName, signalType, signalData }) => {
          p2p.sendVoicePacket({
            type: 'VOICE_SIGNAL',
            fromPeerId: p2p.getSnapshot().localPeerId,
            fromUserId,
            fromDisplayName,
            targetPeerId,
            signalType,
            signalData,
          });
        },
      };
    }

    const socket = this.socket;
    if (socket?.connected) {
      return {
        mode: 'socket',
        isConnected: () => Boolean(socket.connected),
        getSelfPeerId: () => socket.id,
        emitJoin: (canvasId) => {
          socket.emit('voice_join', { canvasId });
        },
        emitLeave: (canvasId) => {
          socket.emit('voice_leave', { canvasId });
        },
        emitState: (canvasId, _userId, isMuted, isSpeaking) => {
          socket.emit('voice_state', { canvasId, isMuted, isSpeaking });
        },
        emitSignal: ({ canvasId, targetPeerId, signalType, signalData }) => {
          socket.emit('voice_signal', {
            canvasId,
            targetSocketId: targetPeerId,
            signalType,
            signalData,
          });
        },
      };
    }

    return null;
  }

  public setCanvasId(canvasId: string | null) {
    if (this.canvasId !== canvasId) {
      if (this.isInVoice) {
        this.leaveVoice();
      }
      this.canvasId = canvasId;
    }
  }

  public getState(): VoiceChatState {
    const participants = new Map<string, VoiceParticipant>();
    for (const peer of this.peers.values()) {
      const participant = participants.get(peer.userId);
      if (participant) {
        participant.socketIds.push(peer.socketId);
        participant.isMuted &&= peer.isMuted;
        participant.isSpeaking ||= !peer.isMuted && peer.isSpeaking;
      } else {
        participants.set(peer.userId, {
          userId: peer.userId,
          displayName: peer.displayName,
          socketIds: [peer.socketId],
          isMuted: peer.isMuted,
          isSpeaking: !peer.isMuted && peer.isSpeaking,
        });
      }
    }
    return {
      isInVoice: this.isInVoice,
      isMuted: this.isMuted,
      isSpeaking: this.isSpeaking,
      activePeers: Array.from(participants.values()),
      inputDeviceId: this.inputDeviceId,
      outputDeviceId: this.outputDeviceId,
      error: this.errorMessage,
    };
  }

  public subscribe(cb: (state: VoiceChatState) => void): () => void {
    this.listeners.add(cb);
    cb(this.getState());
    return () => this.listeners.delete(cb);
  }

  private notify() {
    const s = this.getState();
    for (const cb of this.listeners) {
      cb(s);
    }
  }

  private capture(deviceId: string) {
    return navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      },
    });
  }

  public async setInputDevice(deviceId: string) {
    const oldStream = this.localStream;
    if (oldStream && deviceId !== this.inputDeviceId) {
      const stream = await this.capture(deviceId);
      const track = stream.getAudioTracks()[0];
      const previousTrack = oldStream.getAudioTracks()[0];
      if (oldStream !== this.localStream) {
        track.stop();
        return;
      }
      track.enabled = !this.isMuted;
      const replaced: RTCRtpSender[] = [];
      try {
        for (const peer of this.peers.values()) {
          const sender = peer.connection?.getSenders().find((s) => s.track === previousTrack);
          if (!sender) continue;
          await sender.replaceTrack(track);
          replaced.push(sender);
        }
        if (oldStream !== this.localStream) {
          track.stop();
          return;
        }
      } catch (err) {
        await Promise.allSettled(replaced.map((sender) => sender.replaceTrack(previousTrack)));
        track.stop();
        throw err;
      }
      track.enabled = !this.isMuted;
      this.localStream = stream;
      previousTrack.stop();
      this.stopAudioAnalysis();
      this.setupAudioAnalysis(stream);
    }
    this.inputDeviceId = deviceId;
    localStorage.setItem('atelier_voice_input', deviceId);
    this.notify();
  }

  public async setOutputDevice(deviceId: string) {
    const tester: SinkSelectable = document.createElement('audio');
    if (!tester.setSinkId) return;
    await tester.setSinkId(deviceId);
    const outputs = Array.from(this.peers.values(), (peer) => peer.audioElement).filter((audio) => audio !== undefined);
    const changes = await Promise.allSettled(outputs.map((audio) => (audio as SinkSelectable).setSinkId?.(deviceId)));
    if (changes.some((change) => change.status === 'rejected')) {
      await Promise.allSettled(outputs.map((audio) => (audio as SinkSelectable).setSinkId?.(this.outputDeviceId)));
      throw new Error('Failed to set audio output');
    }
    this.outputDeviceId = deviceId;
    localStorage.setItem('atelier_voice_output', deviceId);
    await (this.cueContext as (AudioContext & SinkSelectable) | null)?.setSinkId?.(deviceId).catch(() => {});
    this.notify();
  }

  private prepareCues() {
    try {
      this.cueContext ??= new AudioContext();
      void this.cueContext.resume().catch(() => {});
      if (this.outputDeviceId) {
        void (this.cueContext as AudioContext & SinkSelectable).setSinkId?.(this.outputDeviceId).catch(() => {});
      }
    } catch {
      // Voice still works when Web Audio playback is unavailable.
    }
  }

  private playCue(cue: keyof typeof CUE_NOTES) {
    const context = this.cueContext;
    if (!context) return;
    CUE_NOTES[cue].forEach((frequency, i) => {
      const start = context.currentTime + i * 0.065;
      const tone = context.createOscillator();
      const volume = context.createGain();
      tone.frequency.value = frequency;
      volume.gain.setValueAtTime(0, start);
      volume.gain.linearRampToValueAtTime(0.085, start + 0.014);
      volume.gain.exponentialRampToValueAtTime(0.001, start + 0.1);
      tone.connect(volume).connect(context.destination);
      tone.onended = () => { tone.disconnect(); volume.disconnect(); };
      tone.start(start);
      tone.stop(start + 0.105);
    });
  }

  public async joinVoice(userId?: string, displayName?: string): Promise<void> {
    if (typeof window !== 'undefined' && !window.isSecureContext) {
      const msg = currentTranslations().collab.voiceInsecureContext;
      this.errorMessage = msg;
      this.notify();
      throw new Error(msg);
    }
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      const msg = currentTranslations().collab.voiceInsecureContext;
      this.errorMessage = msg;
      this.notify();
      throw new Error(msg);
    }

    const adapter = this.resolveAdapter();
    const canvasId = this.canvasId ?? this.p2pSession?.getSnapshot().canvasId ?? (adapter?.mode === 'p2p' ? 'p2p-room' : null);
    if (!adapter || !adapter.isConnected() || !canvasId || this.isInVoice || this.joining) return;
    this.joining = true;
    this.errorMessage = null;
    this.prepareCues();

    try {
      const stream = await this.capture(this.inputDeviceId).catch(async (err: unknown) => {
        if (!this.inputDeviceId || !(err instanceof DOMException) || !['NotFoundError', 'OverconstrainedError'].includes(err.name)) throw err;
        await this.setInputDevice('');
        return this.capture('');
      });
      if (!adapter.isConnected() || (adapter.mode === 'socket' && this.canvasId !== canvasId)) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      this.localStream = stream;
      this.selfUserId = userId || 'local-artist';
      this.selfDisplayName = displayName || 'Painter';
      this.activeTransportMode = adapter.mode;
      this.isInVoice = true;
      this.isMuted = false;

      // 2. Setup VAD (Voice Activity Detection)
      this.setupAudioAnalysis(stream);

      // 3. Announce to room via active signaling adapter (Socket.IO or P2P)
      adapter.emitJoin(canvasId, this.selfUserId, this.selfDisplayName);
      this.playCue('join');
      this.notify();
    } catch (err: any) {
      console.error('[Voice] Failed to get mic audio:', err);
      this.isInVoice = false;
      this.activeTransportMode = null;
      const msg = err instanceof Error && err.message ? err.message : '無法取得麥克風權限，請確認瀏覽器麥克風設定';
      this.errorMessage = msg;
      this.notify();
      throw new Error(msg);
    } finally {
      this.joining = false;
    }
  }

  public leaveVoice() {
    if (!this.isInVoice) return;

    for (const timer of this.iceTimers.values()) clearTimeout(timer);
    this.iceTimers.clear();

    // 1. Close all peer connections
    for (const peer of this.peers.values()) {
      if (peer.connection) {
        peer.connection.close();
      }
      if (peer.audioElement) {
        peer.audioElement.srcObject = null;
        peer.audioElement.remove();
      }
    }
    this.peers.clear();

    // 2. Stop microphone tracks
    if (this.localStream) {
      this.localStream.getTracks().forEach((track) => track.stop());
      this.localStream = null;
    }

    this.stopAudioAnalysis();

    const prevMode = this.activeTransportMode;
    this.isInVoice = false;
    this.isSpeaking = false;
    this.activeTransportMode = null;

    // 4. Notify room peers
    const adapter = this.resolveAdapter();
    if (adapter && adapter.mode === prevMode && adapter.isConnected()) {
      adapter.emitLeave(this.canvasId || 'p2p-room', this.selfUserId || 'local-artist');
    } else if (prevMode === 'socket' && this.socket?.connected && this.canvasId) {
      this.socket.emit('voice_leave', { canvasId: this.canvasId });
    }

    this.playCue('leave');
    this.notify();
  }

  private stopAudioAnalysis() {
    if (this.vadInterval) {
      window.clearInterval(this.vadInterval);
      this.vadInterval = null;
    }
    if (this.audioContext) {
      this.audioContext.close().catch(() => {});
      this.audioContext = null;
    }
  }

  public toggleMute(): boolean {
    if (!this.isInVoice || !this.localStream) return this.isMuted;

    this.isMuted = !this.isMuted;
    if (this.isMuted) this.isSpeaking = false;
    this.localStream.getAudioTracks().forEach((track) => {
      track.enabled = !this.isMuted;
    });

    this.emitVoiceState();

    this.playCue(this.isMuted ? 'mute' : 'unmute');
    this.notify();
    return this.isMuted;
  }

  private setupAudioAnalysis(stream: MediaStream) {
    try {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtx) return;

      const context = this.audioContext = new AudioCtx();
      const source = context.createMediaStreamSource(stream);
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(analyser);
      void context.resume().catch(() => {});

      const samples = new Float32Array(analyser.fftSize);
      let lastSpeech = -Infinity;
      this.vadInterval = window.setInterval(() => {
        if (this.isMuted || context.state !== 'running') {
          lastSpeech = -Infinity;
          this.setSpeaking(false);
          return;
        }

        analyser.getFloatTimeDomainData(samples);
        let power = 0;
        for (const sample of samples) power += sample * sample;
        const rms = Math.sqrt(power / samples.length);
        const now = performance.now();
        // Use a lower threshold while speaking and hold the indicator through short pauses.
        if (rms >= (this.isSpeaking ? 0.012 : 0.018)) lastSpeech = now;
        this.setSpeaking(now - lastSpeech < 300);
      }, 100);
    } catch (e) {
      console.warn('[Voice] AudioContext setup failed:', e);
    }
  }

  private setSpeaking(val: boolean) {
    if (this.isSpeaking === val) return;
    this.isSpeaking = val;
    this.emitVoiceState();
    this.notify();
  }

  private emitVoiceState() {
    const adapter = this.resolveAdapter();
    if (adapter && adapter.mode === this.activeTransportMode && adapter.isConnected()) {
      adapter.emitState(
        this.canvasId || 'p2p-room',
        this.selfUserId || 'local-artist',
        this.isMuted,
        this.isSpeaking
      );
    }
  }

  private isOwnConnection(socketId: string, userId: string) {
    const selfId = this.activeTransportMode === 'p2p'
      ? this.p2pSession?.getSnapshot().localPeerId
      : this.socket?.id;
    return socketId === selfId || (this.selfUserId !== undefined && userId === this.selfUserId);
  }

  private async handleP2PVoicePacket(packet: P2PVoicePacket): Promise<void> {
    if (this.activeTransportMode !== 'p2p' || !this.isInVoice) return;
    if (packet.type === 'VOICE_ROOM_USERS') {
      for (const u of packet.users) {
        await this.createPeerConnection(
          {
            socketId: u.peerId,
            userId: u.userId,
            displayName: u.displayName,
            isMuted: u.isMuted,
            isSpeaking: u.isSpeaking,
          },
          true
        );
      }
      return;
    }
    if (packet.type === 'VOICE_JOIN') {
      await this.createPeerConnection(
        {
          socketId: packet.peerId,
          userId: packet.userId,
          displayName: packet.displayName,
        },
        false
      );
      return;
    }
    if (packet.type === 'VOICE_LEAVE') {
      this.removePeerById(packet.peerId);
      return;
    }
    if (packet.type === 'VOICE_STATE') {
      let changed = false;
      for (const peer of this.peers.values()) {
        if (peer.socketId === packet.peerId || peer.userId === packet.userId) {
          peer.isMuted = packet.isMuted;
          peer.isSpeaking = !packet.isMuted && packet.isSpeaking;
          changed = true;
        }
      }
      if (changed) this.notify();
      return;
    }
    if (packet.type === 'VOICE_SIGNAL') {
      await this.handleIncomingSignal({
        fromSocketId: packet.fromPeerId,
        fromUserId: packet.fromUserId,
        fromDisplayName: packet.fromDisplayName,
        signalType: packet.signalType,
        signalData: packet.signalData,
      });
    }
  }

  private removePeerById(peerId: string) {
    const timer = this.iceTimers.get(peerId);
    if (timer) {
      clearTimeout(timer);
      this.iceTimers.delete(peerId);
    }
    const peer = this.peers.get(peerId);
    if (peer) {
      if (peer.connection) peer.connection.close();
      if (peer.audioElement) {
        peer.audioElement.srcObject = null;
        peer.audioElement.remove();
      }
      this.peers.delete(peerId);
      this.notify();
    }
  }

  private async handleIncomingSignal(data: {
    fromSocketId: string;
    fromUserId: string;
    fromDisplayName: string;
    signalType: string;
    signalData: any;
  }) {
    let peer = this.peers.get(data.fromSocketId);
    if (!peer) {
      peer = await this.createPeerConnection(
        {
          socketId: data.fromSocketId,
          userId: data.fromUserId,
          displayName: data.fromDisplayName,
        },
        false
      );
    }
    const pc = peer?.connection;
    if (!pc) return;
    try {
      if (data.signalType === 'offer') {
        await pc.setRemoteDescription(new RTCSessionDescription(data.signalData));
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        this.emitSignalToPeer(data.fromSocketId, 'answer', answer);
      } else if (data.signalType === 'answer') {
        await pc.setRemoteDescription(new RTCSessionDescription(data.signalData));
      } else if (data.signalType === 'candidate' && data.signalData) {
        await pc.addIceCandidate(new RTCIceCandidate(data.signalData));
      }
    } catch (sigErr) {
      console.warn('[Voice] Signal handle error:', sigErr);
    }
  }

  private emitSignalToPeer(
    targetPeerId: string,
    signalType: 'offer' | 'answer' | 'candidate',
    signalData: unknown
  ) {
    const adapter = this.resolveAdapter();
    if (!adapter || adapter.mode !== this.activeTransportMode || !adapter.isConnected()) return;
    adapter.emitSignal({
      canvasId: this.canvasId || 'p2p-room',
      targetPeerId,
      fromUserId: this.selfUserId || 'local-artist',
      fromDisplayName: this.selfDisplayName,
      signalType,
      signalData,
    });
  }

  private reportIceFailure() {
    const hasTurn = getP2PNetworkSettings().turnServers.length > 0;
    const t = currentTranslations().collab;
    this.errorMessage = hasTurn ? t.voiceNatTurnFailed : t.voiceNatNeedTurn;
    this.notify();
  }

  private setupSocketListeners() {
    if (!this.socket) return;

    // Users already in the room when we join
    this.socket.on(
      'voice_room_users',
      (data: { canvasId: string; users: VoicePresence[] }) => {
        if (data.canvasId !== this.canvasId || !this.isInVoice) return;

        for (const u of data.users) {
          void this.createPeerConnection(u, true);
        }
      }
    );

    // Another user joined voice
    this.socket.on(
      'voice_user_joined',
      (data: VoicePresence & { canvasId: string }) => {
        if (data.canvasId !== this.canvasId || !this.isInVoice) return;
        void this.createPeerConnection(data, false);
      }
    );

    // User left voice
    this.socket.on('voice_user_left', (data: { canvasId: string; socketId: string; userId: string }) => {
      if (data.canvasId !== this.canvasId || this.activeTransportMode !== 'socket') return;
      this.removePeerById(data.socketId);
    });

    // WebRTC signaling
    this.socket.on(
      'voice_signal',
      async (data: {
        canvasId: string;
        fromSocketId: string;
        fromUserId: string;
        fromDisplayName: string;
        signalType: string;
        signalData: any;
      }) => {
        if (data.canvasId !== this.canvasId || !this.isInVoice || this.activeTransportMode !== 'socket') return;
        await this.handleIncomingSignal(data);
      }
    );

    // Voice speaking/mute state
    this.socket.on(
      'voice_state',
      (data: { canvasId: string; socketId?: string; userId: string; isMuted: boolean; isSpeaking: boolean; inVoice?: boolean }) => {
        if (data.canvasId !== this.canvasId || !this.isInVoice || data.inVoice === false) return;
        let changed = false;
        for (const peer of this.peers.values()) {
          if (data.socketId ? peer.socketId === data.socketId : peer.userId === data.userId) {
            peer.isMuted = data.isMuted;
            peer.isSpeaking = !data.isMuted && data.isSpeaking;
            changed = true;
          }
        }
        if (changed) this.notify();
      }
    );

    // Admin force-muted notification
    this.socket.on('voice_force_muted', (data: { canvasId: string; byDisplayName: string }) => {
      if (data.canvasId !== this.canvasId || !this.isInVoice) return;
      if (!this.isMuted) {
        this.toggleMute();
      }
      this.notify();
    });

    // Admin kicked notification
    this.socket.on('voice_kicked', (data: { canvasId: string; byDisplayName: string }) => {
      if (data.canvasId !== this.canvasId) return;
      this.leaveVoice();
    });
  }

  private async createPeerConnection(
    presence: VoicePresence,
    isInitiator: boolean
  ): Promise<VoicePeer | undefined> {
    const { socketId, userId, displayName, isMuted = false, isSpeaking = false } = presence;
    if (this.isOwnConnection(socketId, userId)) return;
    const existing = this.peers.get(socketId);
    if (existing) return existing;
    // Share p2pSettings STUN (incl. Cloudflare STUN) + user custom TURN configuration
    const pc = new RTCPeerConnection(buildRtcConfiguration());

    // Audio element to play remote stream
    const audio = document.createElement('audio');
    audio.autoplay = true;
    (audio as any).playsInline = true;

    const peer: VoicePeer = {
      socketId,
      userId,
      displayName,
      connection: pc,
      audioElement: audio,
      isMuted,
      isSpeaking,
    };

    this.peers.set(socketId, peer);
    this.notify();

    // Attach local mic tracks to peer connection
    if (this.localStream) {
      this.localStream.getTracks().forEach((track) => {
        pc.addTrack(track, this.localStream!);
      });
    }

    // Remote audio track received
    pc.ontrack = async (event) => {
      if (event.streams && event.streams[0]) {
        if (this.outputDeviceId) {
          await (audio as SinkSelectable).setSinkId?.(this.outputDeviceId).catch(() => {});
        }
        if (this.peers.get(socketId) !== peer) return;
        audio.srcObject = event.streams[0];
        audio.play().catch(() => {});
      }
    };

    // Monitor ICE connectivity for NAT/TURN diagnosis
    pc.oniceconnectionstatechange = () => {
      const state = pc.iceConnectionState;
      const existingTimer = this.iceTimers.get(socketId);
      if (state === 'connected' || state === 'completed') {
        if (existingTimer) {
          clearTimeout(existingTimer);
          this.iceTimers.delete(socketId);
        }
        if (this.errorMessage) {
          this.errorMessage = null;
          this.notify();
        }
        return;
      }
      if (state === 'failed') {
        if (existingTimer) {
          clearTimeout(existingTimer);
          this.iceTimers.delete(socketId);
        }
        this.reportIceFailure();
        return;
      }
      if (state === 'disconnected' && !existingTimer) {
        const timer = setTimeout(() => {
          this.iceTimers.delete(socketId);
          if (pc.iceConnectionState === 'disconnected' || pc.iceConnectionState === 'failed') {
            this.reportIceFailure();
          }
        }, ICE_DISCONNECTED_TIMEOUT_MS);
        this.iceTimers.set(socketId, timer);
      }
    };

    // Forward ICE candidates
    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.emitSignalToPeer(socketId, 'candidate', event.candidate);
      }
    };

    // If initiator, create and send SDP offer
    if (isInitiator) {
      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        if (this.peers.get(socketId) !== peer) return;

        this.emitSignalToPeer(socketId, 'offer', offer);
      } catch (err) {
        console.error('[Voice] Failed to create offer for peer:', err);
      }
    }

    return peer;
  }
}
