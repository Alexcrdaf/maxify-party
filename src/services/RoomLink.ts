import { Peer, util } from 'peerjs';
import type { DataConnection, MediaConnection } from 'peerjs';
import { APP_CONFIG } from '../config';
import type { Participant, SignalingMessage } from '../types';

export type LinkStatus = 'connecting' | 'connected' | 'disconnected' | 'reconnecting';

interface LinkOptions {
  room: string;
  owner: boolean;
  freshIce: boolean;
  profile: () => Participant;
  onIdentity: (id: string) => void;
  onStatus: (status: LinkStatus) => void;
  onLatency: (ms: number | null) => void;
  onData: (msg: SignalingMessage, connection: DataConnection) => void;
  onLeave: (id: string) => void;
  onCall: (call: MediaConnection) => void;
}

const RETRY_DELAYS = [450, 1000, 2000, 4000, 8000];
const HANDSHAKE_MS = 10_000;

// Supplying a config replaces PeerJS defaults entirely. Keep its public TURN
// relays alongside our STUN servers unless the deployment supplies its own.
function iceServers() {
  const servers = APP_CONFIG.iceServers;
  const relay = (server: RTCIceServer) => [server.urls].flat().some((url) => /^turns?:/.test(url));
  if (APP_CONFIG.peerJsHost || servers.some(relay)) return servers;
  return [...servers, ...util.defaultConfig.iceServers.filter(relay)];
}

function guestSuffix() {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function reason(type: string, code: string) {
  switch (type) {
    case 'peer-unavailable':
      return 'Зал «' + code + '» не найден. Уточните код у ведущего.';
    case 'unavailable-id':
      return 'Этот код уже занят. Попробуйте создать зал ещё раз.';
    case 'browser-incompatible':
      return 'Браузер не поддерживает WebRTC. Откройте сайт в другом браузере.';
    case 'offline':
      return 'Нет подключения к интернету. Проверьте сеть и попробуйте снова.';
    case 'webrtc':
      return 'Не удалось установить прямое соединение с залом. Попробуйте другую сеть.';
    default:
      return 'Сервер подключения недоступен. Проверьте сеть и повторите попытку.';
  }
}

// The room creator remains the routing peer when playback control changes hands.
// PeerServer registration and the data channel have independent lifetimes.
export class RoomLink {
  readonly hub: string;
  readonly id: string;
  readonly connections = new Map<string, DataConnection>();
  peer: Peer | null = null;
  private options: LinkOptions;
  private pending: DataConnection | null = null;
  private inbound = new Map<DataConnection, ReturnType<typeof setTimeout>>();
  private missed = new Map<DataConnection, number>();
  private blocked = new Set<string>();
  private rejected = new WeakSet<DataConnection>();
  private heartbeat?: ReturnType<typeof setInterval>;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private deadline?: ReturnType<typeof setTimeout>;
  private attempts = 0;
  private admitted = false;
  private closed = false;
  private resolve?: (id: string) => void;
  private reject?: (error: Error) => void;

  constructor(options: LinkOptions) {
    this.options = options;
    this.hub = 'syncwave-room-' + options.room;
    this.id = options.owner ? this.hub : 'syncwave-guest-' + options.room + '-' + guestSuffix();
  }

  start(): Promise<string> {
    const { owner, freshIce, onIdentity, onStatus, onCall } = this.options;
    return new Promise((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
      onStatus('connecting');
      if (navigator.onLine === false) return this.fail('offline');
      const peer = new Peer(this.id, {
        config: {
          iceServers: iceServers(),
          iceCandidatePoolSize: freshIce ? 0 : APP_CONFIG.iceCandidatePoolSize,
        },
        ...(APP_CONFIG.peerJsHost
          ? {
              host: APP_CONFIG.peerJsHost,
              port: APP_CONFIG.peerJsPort ?? (APP_CONFIG.peerJsSecure ? 443 : 80),
              path: APP_CONFIG.peerJsPath,
              secure: APP_CONFIG.peerJsSecure,
            }
          : {}),
      });
      this.peer = peer;
      peer.on('open', (id) => {
        if (this.closed) return;
        if (!this.admitted) onIdentity(id);
        if (owner || this.connections.get(this.hub)?.open) this.ready();
        else this.dial();
      });
      peer.on('disconnected', () => this.fail('network'));
      peer.on('error', (error) => {
        // PeerJS also emits peer-unavailable for a failed media call to a viewer.
        if (
          !this.admitted ||
          (error.type === 'peer-unavailable' && this.pending && error.message.includes(this.hub))
        ) {
          this.fail(error.type);
        }
      });
      peer.on('connection', (connection) => {
        if (owner && !this.closed) this.accept(connection);
        else connection.close();
      });
      peer.on('call', onCall);
      window.addEventListener('online', this.retryNow);
      window.addEventListener('offline', this.offline);
    });
  }

  private ready() {
    this.cancelRetry();
    this.attempts = 0;
    if (!this.admitted) {
      this.admitted = true;
      this.heartbeat = setInterval(() => this.checkLinks(), APP_CONFIG.heartbeatIntervalMs);
      this.resolve?.(this.id);
      this.resolve = this.reject = undefined;
    }
    this.options.onStatus('connected');
  }

  private fail(type: string, message = reason(type, this.options.room)) {
    if (this.closed) return;
    if (!this.admitted) {
      this.reject?.(Object.assign(new Error(message), { type }));
      return;
    }
    this.dropPending();
    this.scheduleRetry();
  }

  private cancelRetry() {
    clearTimeout(this.retryTimer);
    clearTimeout(this.deadline);
    this.retryTimer = this.deadline = undefined;
  }

  private offline = () => {
    if (this.closed) return;
    if (!this.admitted) return this.fail('offline');
    this.cancelRetry();
    this.dropPending();
    this.options.onStatus('disconnected');
    // Keep working WebRTC channels, refresh the WebSocket once the network returns.
    if (this.peer && !this.peer.disconnected) this.peer.disconnect();
  };

  retryNow = () => {
    if (this.closed || !this.admitted || navigator.onLine === false) return;
    this.cancelRetry();
    this.attempts = 0;
    this.dropPending();
    this.recover();
  };

  private scheduleRetry() {
    if (this.retryTimer || this.closed) return;
    clearTimeout(this.deadline);
    this.deadline = undefined;
    if (navigator.onLine === false || this.attempts >= RETRY_DELAYS.length) {
      this.options.onStatus('disconnected');
      return;
    }
    this.options.onStatus('reconnecting');
    const delay = RETRY_DELAYS[this.attempts] + Math.random() * 200;
    this.retryTimer = setTimeout(this.recover, delay);
  }

  private recover = () => {
    this.retryTimer = undefined;
    const peer = this.peer;
    if (!peer || this.closed || peer.destroyed) return;
    if (navigator.onLine === false) return this.offline();
    this.options.onStatus('reconnecting');
    this.attempts++;
    this.deadline = setTimeout(() => {
      if (!peer.open && !peer.disconnected) peer.disconnect();
      this.fail('network');
    }, HANDSHAKE_MS);
    try {
      if (peer.disconnected) peer.reconnect();
      else if (peer.open) {
        if (this.options.owner || this.connections.get(this.hub)?.open) this.ready();
        else this.dial();
      }
    } catch {
      this.fail('network');
    }
  };

  private dropPending() {
    const old = this.pending;
    this.pending = null;
    old?.close();
  }

  private dial() {
    if (!this.peer || this.pending || this.closed) return;
    const profile = this.options.profile();
    const conn = this.peer.connect(this.hub, { reliable: true, metadata: { profile } });
    if (!conn) return this.fail('network');
    this.pending = conn;
    conn.on('open', () => {
      if (this.pending === conn) conn.send(this.packet('join_request', this.options.profile()));
    });
    const lost = () => {
      if (this.closed) return;
      if (this.pending === conn) {
        this.pending = null;
        conn.close();
        this.fail('webrtc');
      } else this.remove(conn);
    };
    conn.on('close', lost);
    conn.on('error', lost);
    conn.on('data', (data) => {
      if (this.closed) return;
      const msg = data as SignalingMessage;
      if (msg?.roomId !== this.options.room) return;
      if (this.pending === conn) {
        if (msg.senderId !== this.hub) return;
        if (msg.type === 'kick' && msg.payload?.targetId === this.id) {
          if (this.admitted) this.options.onData(msg, conn);
          else this.fail('rejected', String(msg.payload.reason || 'Зал недоступен.'));
          return;
        }
        // An open SCTP channel alone does not mean we were admitted.
        if (
          msg.type !== 'room_state' ||
          !Array.isArray(msg.payload?.participants) ||
          !msg.payload.participants.some((p: Participant) => p?.id === this.id)
        )
          return;
        this.pending = null;
        this.install(conn);
        this.options.onData(msg, conn);
        this.ready();
        this.ping(conn);
        return;
      }
      if (this.connections.get(this.hub) === conn && msg.type !== 'room_state') this.receive(conn, msg);
    });
  }

  private accept(conn: DataConnection) {
    this.inbound.set(
      conn,
      setTimeout(() => this.remove(conn), HANDSHAKE_MS)
    );
    const lost = () => this.remove(conn);
    conn.on('close', lost);
    conn.on('error', lost);
    conn.on('data', (data) => {
      if (this.closed) return;
      const msg = data as SignalingMessage;
      if (msg?.roomId !== this.options.room || msg.senderId !== conn.peer) return;
      if (this.inbound.has(conn)) {
        if (this.rejected.has(conn)) return;
        if (msg.type !== 'join_request' || typeof msg.payload?.name !== 'string') return;
        clearTimeout(this.inbound.get(conn));
        this.inbound.delete(conn);
        const full =
          !this.connections.has(conn.peer) && this.connections.size + 1 >= APP_CONFIG.maxParticipants;
        if (full || this.blocked.has(conn.peer)) {
          this.rejectViewer(
            conn,
            full ? 'Зал заполнен. Попробуйте войти позже.' : 'Ведущий закрыл вам доступ.'
          );
          return;
        }
        this.install(conn);
        this.options.onData(msg, conn);
        return;
      }
      if (this.connections.get(conn.peer) === conn && msg.type !== 'join_request') this.receive(conn, msg);
    });
  }

  private install(conn: DataConnection) {
    const previous = this.connections.get(conn.peer);
    this.connections.set(conn.peer, conn);
    if (previous && previous !== conn) {
      this.missed.delete(previous);
      previous.close();
    }
    this.missed.set(conn, 0);
  }

  private remove(conn: DataConnection) {
    if (this.closed) return;
    if (this.inbound.has(conn)) {
      clearTimeout(this.inbound.get(conn));
      this.inbound.delete(conn);
      conn.close();
      return;
    }
    if (this.connections.get(conn.peer) !== conn) return;
    this.connections.delete(conn.peer);
    this.missed.delete(conn);
    conn.close();
    if (this.options.owner) this.options.onLeave(conn.peer);
    else {
      this.options.onLatency(null);
      this.scheduleRetry();
    }
  }

  private packet(type: SignalingMessage['type'], payload: unknown): SignalingMessage {
    return { type, payload, roomId: this.options.room, senderId: this.id, timestamp: Date.now() };
  }

  private receive(conn: DataConnection, msg: SignalingMessage) {
    this.missed.set(conn, 0);
    if (msg.type === 'ping') conn.send(this.packet('pong', msg.timestamp));
    else if (msg.type === 'pong') {
      if (!this.options.owner && typeof msg.payload === 'number') {
        this.options.onLatency(Math.max(0, Date.now() - msg.payload));
      }
    } else this.options.onData(msg, conn);
  }

  private ping(conn: DataConnection) {
    const missed = this.missed.get(conn) || 0;
    // Count unanswered probes, not elapsed time, to tolerate suspended mobile tabs.
    if (!conn.open || missed >= 4) return this.remove(conn);
    this.missed.set(conn, missed + 1);
    conn.send(this.packet('ping', null));
  }

  private checkLinks() {
    if (navigator.onLine === false) return;
    this.connections.forEach((conn) => this.ping(conn));
  }

  private rejectViewer(conn: DataConnection, reason: string) {
    this.rejected.add(conn);
    // Give PeerJS time to flush its buffered message before closing.
    this.inbound.set(
      conn,
      setTimeout(() => this.remove(conn), 350)
    );
    if (conn.open) conn.send(this.packet('kick', { targetId: conn.peer, reason }));
  }

  kick(id: string) {
    const conn = this.connections.get(id);
    if (!this.options.owner || !conn) return;
    this.blocked.add(id);
    this.connections.delete(id);
    this.missed.delete(conn);
    this.options.onLeave(id);
    this.rejectViewer(conn, 'Ведущий исключил вас из зала.');
  }

  destroy() {
    if (this.closed) return;
    this.closed = true;
    this.cancelRetry();
    clearInterval(this.heartbeat);
    window.removeEventListener('online', this.retryNow);
    window.removeEventListener('offline', this.offline);
    this.dropPending();
    this.inbound.forEach((timer, conn) => {
      clearTimeout(timer);
      conn.close();
    });
    this.inbound.clear();
    this.connections.forEach((conn) => conn.close());
    this.connections.clear();
    this.missed.clear();
    this.peer?.removeAllListeners();
    this.peer?.destroy();
    this.peer = null;
    this.resolve = this.reject = undefined;
  }
}
