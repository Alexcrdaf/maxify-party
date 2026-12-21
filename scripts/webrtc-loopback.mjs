// Rebuild the real PeerJS transport with the same early-ICE plugin as production.
// Only replace browser APIs and signaling endpoints. ICE, DTLS, SCTP and payload
// serialization run for real between independent peers on the loopback interface.
import { strict as assert } from 'node:assert';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { build } from 'vite';
import { installPolyfill } from 'werift/polyfill';
import { WebSocket, WebSocketServer } from 'ws';

const outDir = await mkdtemp(join(tmpdir(), 'maxify-rtc-'));
await build({
  logLevel: 'error',
  build: {
    lib: { entry: 'src/services/RoomManager.ts', formats: ['es'], fileName: () => 'test.mjs' },
    outDir,
    emptyOutDir: true,
    minify: false,
  },
});

const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
await new Promise((resolve) => server.once('listening', resolve));
const sockets = new Map();
server.on('connection', (socket, request) => {
  const id = new URL(request.url, 'http://localhost').searchParams.get('id');
  sockets.set(id, socket);
  socket.on('message', (bytes) => {
    const message = JSON.parse(bytes);
    if (!message.dst) return;
    const other = sockets.get(message.dst);
    if (other) other.send(JSON.stringify({ ...message, src: id }));
    else if (message.type === 'OFFER')
      socket.send(JSON.stringify({ type: 'EXPIRE', src: message.dst, payload: {} }));
  });
  socket.on('close', () => {
    if (sockets.get(id) === socket) sockets.delete(id);
  });
  socket.send(JSON.stringify({ type: 'OPEN' }));
});

globalThis.window = globalThis;
const events = new EventTarget();
globalThis.addEventListener = events.addEventListener.bind(events);
globalThis.removeEventListener = events.removeEventListener.bind(events);
globalThis.WebSocket = class extends WebSocket {
  constructor(url) {
    super('ws://127.0.0.1:' + server.address().port + new URL(url).search);
  }
};
installPolyfill({
  mediaRegister: [],
  peerConnectionConfig: {
    iceUseDefaultStunServer: false,
    iceUseIpv6: false,
    iceInterfaceAddresses: { udp4: '127.0.0.1' },
  },
});
let connections = 0;
globalThis.RTCPeerConnection = class extends globalThis.RTCPeerConnection {
  constructor(config) {
    super({ ...config, iceServers: [], iceCandidatePoolSize: 0 });
    connections++;
  }
};
const { RoomManager } = await import(pathToFileURL(join(outDir, 'test.mjs')));
await rm(outDir, { recursive: true });

function client(name, host = false) {
  const results = { messages: [], status: [], participants: new Set(), movies: [] };
  const manager = new RoomManager(
    {
      id: '',
      name,
      role: host ? 'host' : 'viewer',
      avatarSeed: name,
      isAudioMuted: true,
      isSpeaking: false,
      connectedAt: Date.now(),
    },
    {
      onParticipantJoined: (p) => results.participants.add(p.id),
      onParticipantLeft: (id) => results.participants.delete(id),
      onParticipantUpdated: () => {},
      onChatMessage: (message) => {
        results.messages.push(message.text);
        if (message.file) results.attachment = message.file.dataUrl;
      },
      onPlaybackSync: (state) => results.movies.push(state),
      onKicked: () => {
        results.kicked = true;
      },
      onHostTransferred: (id) => {
        results.host = id;
      },
      onIncomingStream: () => {},
      onConnectionStatusChange: (s) => results.status.push(s),
      onLatencyChange: (ms) => {
        results.latency = ms;
      },
      onError: (msg) => {
        throw new Error(msg);
      },
    }
  );
  return Object.assign(manager, { results });
}

async function until(condition) {
  const end = Date.now() + 10000;
  while (!condition()) {
    if (Date.now() > end) throw new Error('Timed out waiting for ' + condition);
    await sleep(30);
  }
}
const host = client('Кира', true),
  a = client('Марк'),
  b = client('Ника');
const deadline = setTimeout(() => {
  throw new Error('Room test timed out');
}, 40000);
try {
  await host.initHost('ABCD23');
  await a.joinRoom('ABCD23');
  a.sendChatMessage('Привет!');
  await until(() => host.results.messages.includes('Привет!') && a.results.latency >= 0);

  assert.deepEqual(host.results.messages, ['Привет!']);
  const before = connections;
  sockets.get(a.myId).close();
  await until(() => a.results.status.includes('reconnecting') && a.results.status.at(-1) === 'connected');
  assert.equal(connections, before, 'signaling recovery must reuse a healthy channel');
  host.sendChatMessage('На связи');
  await until(() => a.results.messages.includes('На связи'));

  const dataUrl = 'data:text/plain;base64,' + 'YWFh'.repeat(15000);
  a.sendChatMessage('Файл', { name: 'test.txt', size: 45000, type: 'text/plain', dataUrl });
  await until(() => host.results.attachment === dataUrl);
  assert.equal(host.results.messages.filter((t) => t === 'Файл').length, 1);
  await b.joinRoom('ABCD23');
  await until(() => host.results.participants.size === 2 && a.results.participants.has(b.myId));
  host.transferHost(a.myId);
  await until(() => a.isHost && b.results.host === a.myId);
  a.sendPlaybackSync({
    sourceUrl: 'https://example.com/a.mp4',
    sourceType: 'direct_video',
    lastUpdated: Date.now(),
    currentTime: 3,
    isPlaying: false,
    playbackRate: 1,
    sentBy: a.myId,
  });
  await until(() => b.results.movies.at(-1)?.currentTime === 3);

  assert.equal(b.results.movies.length, 1);
  b.link.connections.get(b.link.hub).close();
  await until(() => b.results.status.includes('reconnecting') && b.results.status.at(-1) === 'connected');
  assert.equal(host.results.participants.size, 2);
  assert.equal(b.results.movies.at(-1).currentTime, 3);
  assert.ok(b.results.movies.length >= 2, 'fresh snapshot after reconnect');
  b.sendChatMessage('Вернулась');
  await until(() => a.results.messages.includes('Вернулась'));
  assert.equal(a.results.messages.filter((t) => t === 'Вернулась').length, 1);
  a.kickParticipant(b.myId);
  await until(() => b.results.kicked && !host.results.participants.has(b.myId));
  a.destroy();
  await until(() => host.isHost);
  console.log(
    'PASS: 3 WebRTC peers, chat, chunked attachment, latency, WebSocket and data channel recovery, playback, transfer, kick and return of control.'
  );
} finally {
  clearTimeout(deadline);
  a.destroy();
  b.destroy();
  host.destroy();
  server.close();
}
