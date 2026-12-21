/// <reference types="node" />
// @vitest-environment jsdom
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RoomLink } from './RoomLink';
import { APP_CONFIG } from '../config';

const { makePeer } = vi.hoisted(() => ({ makePeer: vi.fn() }));
vi.mock('peerjs', () => ({
  Peer: function (id: string, options: unknown) {
    return makePeer(id, options);
  },
  util: { defaultConfig: { iceServers: [{ urls: ['turn:relay.test:3478'] }] } },
}));

class Channel extends EventEmitter {
  peer = 'syncwave-room-ABCD23';
  open = false;
  send = vi.fn();
  start() {
    this.open = true;
    this.emit('open');
  }
  close() {
    if (this.open) {
      this.open = false;
      this.emit('close');
    }
  }
  packet(type: string, payload: unknown) {
    this.emit('data', { type, roomId: 'ABCD23', senderId: this.peer, timestamp: Date.now(), payload });
  }
}
class Broker extends EventEmitter {
  open = false;
  disconnected = false;
  destroyed = false;
  connect = vi.fn(() => new Channel());
  reconnect = vi.fn(() => {
    this.disconnected = false;
  });
  disconnect() {
    this.open = false;
    this.disconnected = true;
    this.emit('disconnected');
  }
  destroy() {
    this.destroyed = true;
  }
}

let link: RoomLink;
function fixture(owner = false) {
  const peer = new Broker();
  makePeer.mockReturnValue(peer);
  const onStatus = vi.fn(),
    onLeave = vi.fn(),
    onData = vi.fn();
  link = new RoomLink({
    room: 'ABCD23',
    owner,
    freshIce: false,
    profile: () => ({
      id: link.id,
      name: 'Алекс',
      role: 'viewer',
      connectedAt: 0,
      avatarSeed: 'a',
      isAudioMuted: true,
      isSpeaking: false,
    }),
    onIdentity: vi.fn(),
    onLatency: vi.fn(),
    onLeave,
    onData,
    onStatus,
    onCall: vi.fn(),
  });
  const result = link.start();
  const open = () => {
    peer.open = true;
    peer.emit('open', link.id);
  };
  open();
  const channel = () => peer.connect.mock.results.at(-1)?.value as Channel;
  const admit = () => {
    channel().start();
    channel().packet('room_state', { participants: [{ id: link.id }], hostId: link.hub });
  };
  return { peer, onStatus, onLeave, onData, result, channel, open, admit };
}

describe('room transport and recovery', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    makePeer.mockClear();
  });
  afterEach(() => {
    link.destroy();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('waits for admission, ignores a stale snapshot and preserves a working data channel on signaling reconnect', async () => {
    const t = fixture();
    const ch = t.channel();
    ch.start();
    expect(ch.send.mock.calls[0]?.[0].type).toBe('join_request');
    ch.packet('room_state', { participants: [{ id: 'another' }] });
    expect(t.onStatus).not.toHaveBeenCalledWith('connected');
    ch.packet('room_state', { participants: [{ id: link.id }] });
    await t.result;
    t.peer.disconnect();
    await vi.advanceTimersByTimeAsync(700);
    expect(t.peer.reconnect).toHaveBeenCalledOnce();
    t.open();
    expect(t.peer.connect).toHaveBeenCalledOnce();
    expect(ch.open).toBe(true);
    expect(t.onStatus).toHaveBeenLastCalledWith('connected');
  });

  it('stops automatically after five failed redials, supports manual retry and ignores late data', async () => {
    const t = fixture();
    t.admit();
    await t.result;
    const old = t.channel();
    old.close();
    await vi.advanceTimersByTimeAsync(75_000);
    expect(t.peer.connect).toHaveBeenCalledTimes(6);
    expect(t.onStatus).toHaveBeenLastCalledWith('disconnected');
    link.retryNow();
    t.admit();
    old.packet('chat_message', {});
    expect(t.onData).toHaveBeenCalledTimes(2);
    expect(t.onStatus).toHaveBeenLastCalledWith('connected');
    link.destroy();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not wait forever on a silently broken data channel', async () => {
    const t = fixture();
    t.admit();
    await t.result;
    await vi.advanceTimersByTimeAsync(5 * APP_CONFIG.heartbeatIntervalMs + 700);
    expect(t.peer.connect).toHaveBeenCalledTimes(2);
    t.admit();
    expect(t.onStatus).toHaveBeenLastCalledWith('connected');
  });

  it('defers recovery while offline, resumes on online and removes listeners on exit', async () => {
    const t = fixture();
    t.admit();
    await t.result;
    const state = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    window.dispatchEvent(new Event('offline'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.peer.reconnect).not.toHaveBeenCalled();
    state.mockReturnValue(true);
    window.dispatchEvent(new Event('online'));
    expect(t.peer.reconnect).toHaveBeenCalledOnce();
    t.open();
    link.destroy();
    window.dispatchEvent(new Event('online'));
    expect(t.peer.reconnect).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects a full room before marking the viewer connected', async () => {
    const t = fixture();
    t.channel().start();
    t.channel().packet('kick', { targetId: link.id, reason: 'Зал заполнен' });
    await expect(t.result).rejects.toMatchObject({ type: 'rejected', message: 'Зал заполнен' });
    expect(t.onStatus).not.toHaveBeenCalledWith('connected');
  });

  it('keeps the replacement if an old channel closes after the same viewer re-enters', async () => {
    const t = fixture(true);
    await t.result;
    function viewer() {
      const ch = new Channel();
      ch.peer = 'viewer';
      t.peer.emit('connection', ch);
      ch.start();
      ch.packet('join_request', { name: 'Гость' });
      return ch;
    }
    const old = viewer(),
      next = viewer();
    old.emit('close');
    expect(link.connections.get('viewer')).toBe(next);
    expect(t.onLeave).not.toHaveBeenCalled();
    next.close();
    expect(t.onLeave).toHaveBeenCalledOnce();
  });

  it('preserves provider TURN relays in the public default configuration', () => {
    fixture();
    const options = makePeer.mock.calls[0]![1];
    expect(options.config.iceServers).toContainEqual({ urls: ['turn:relay.test:3478'] });
  });
});
