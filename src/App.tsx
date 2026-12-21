import { useState, useRef, useCallback, useEffect } from 'react';
import { MessageSquare, Users } from 'lucide-react';
import { Navbar, LandingPage, VideoPlayer, ParticipantList, ChatPanel, RoomControls } from './components';
import { RoomManager, ScreenCaptureService, VoiceChatService } from './services';
import { openSession } from './services/roomEntry';
import { extractRoomCode, generateRoomCode, isValidRoomCode } from './config';
import type { Participant, PlaybackState, ChatMessage } from './types';

function getInitialRoomCode(): string {
  try {
    const url = new URL(window.location.href);
    let roomParam = url.searchParams.get('room');
    if (!roomParam && window.location.hash.includes('room=')) {
      const match = window.location.hash.match(/[#?&]room=([^&]+)/);
      if (match) roomParam = match[1];
    }
    return roomParam ? extractRoomCode(roomParam) : '';
  } catch {
    return '';
  }
}

const EMPTY_PLAYBACK: PlaybackState = {
  sourceUrl: '',
  sourceType: 'direct_video',
  isPlaying: false,
  currentTime: 0,
  playbackRate: 1,
  lastUpdated: 0,
  sentBy: '',
};

let sysMsgCounter = 0;
function nextSysId(prefix = 'sys'): string {
  sysMsgCounter += 1;
  return `${prefix}-${Date.now()}-${sysMsgCounter}`;
}

export function App() {
  const [inRoom, setInRoom] = useState(false);
  const [isJoining, setIsJoining] = useState(false);
  const entry = useRef<AbortController | null>(null);
  const [entryMessage, setEntryMessage] = useState('');
  const [entryError, setEntryError] = useState('');
  const [roomCode, setRoomCode] = useState(getInitialRoomCode);
  const [isHost, setIsHost] = useState(false);
  const [hasChannel, setHasChannel] = useState(false);
  const [latency, setLatency] = useState<number | null>(null);
  const [myId, setMyId] = useState('');
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [connectionStatus, setConnectionStatus] = useState<
    'connecting' | 'connected' | 'disconnected' | 'reconnecting'
  >('disconnected');
  const [screenStream, setScreenStream] = useState<MediaStream | null>(null);
  const [isScreenSharing, setIsScreenSharing] = useState(false);
  const [activeStreamerId, setActiveStreamerId] = useState<string | null>(null);
  const [activeStreamerName, setActiveStreamerName] = useState<string | null>(null);

  const [isChatVisible, setIsChatVisible] = useState(true);
  const [sidebarTab, setSidebarTab] = useState<'chat' | 'participants'>('chat');
  const [unreadCount, setUnreadCount] = useState(0);
  const [isCinemaMode, setIsCinemaMode] = useState(false);

  const [toastMessage, setToastMessage] = useState<{ text: string; tone: 'info' | 'error' } | null>(null);

  const [playbackState, setPlaybackState] = useState<PlaybackState>(EMPTY_PLAYBACK);

  const [screenService] = useState(() => new ScreenCaptureService());
  const [voiceService] = useState(() => new VoiceChatService());

  const roomManagerRef = useRef<RoomManager | null>(null);
  const playbackStateRef = useRef<PlaybackState>(playbackState);
  const sidebarTabRef = useRef<'chat' | 'participants'>(sidebarTab);
  const isChatVisibleRef = useRef<boolean>(isChatVisible);
  const remoteAudioElementsRef = useRef<Map<string, HTMLAudioElement>>(new Map());
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const speakingThrottleRef = useRef<{ value: boolean; lastSent: number }>({ value: false, lastSent: 0 });

  useEffect(() => {
    sidebarTabRef.current = sidebarTab;
  }, [sidebarTab]);

  useEffect(() => {
    isChatVisibleRef.current = isChatVisible;
  }, [isChatVisible]);

  // Global keyboard shortcut H (or Esc) to toggle/exit Cinema (Lights-Off) Mode when in room
  useEffect(() => {
    if (!inRoom) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]') || e.ctrlKey || e.altKey || e.metaKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }

      if (e.key === 'Escape' && isCinemaMode && !document.fullscreenElement) {
        setIsCinemaMode(false);
      } else if (e.key.toLowerCase() === 'h' || e.key.toLowerCase() === 'р') {
        setIsCinemaMode((prev) => !prev);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [inRoom, isCinemaMode]);

  const showToast = useCallback((text: string, tone: 'info' | 'error' = 'info') => {
    setToastMessage({ text, tone });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      setToastMessage(null);
    }, 4000);
  }, []);

  const saveRoomToStorage = (code: string, isHostRole: boolean) => {
    try {
      const stored = localStorage.getItem('maxify_saved_rooms');
      const list: Array<{ code: string; isHost: boolean; lastJoined: number }> = stored
        ? JSON.parse(stored)
        : [];
      const filtered = (Array.isArray(list) ? list : []).filter(
        (item) => item && typeof item.code === 'string' && item.code !== code
      );
      filtered.unshift({ code, isHost: isHostRole, lastJoined: Date.now() });
      localStorage.setItem('maxify_saved_rooms', JSON.stringify(filtered.slice(0, 8)));
    } catch {}
  };

  const attachRemoteVoiceAudio = (peerId: string, stream: MediaStream) => {
    let audioEl = remoteAudioElementsRef.current.get(peerId);
    if (!audioEl) {
      audioEl = document.createElement('audio');
      audioEl.autoplay = true;
      (audioEl as any).playsInline = true;
      audioEl.style.display = 'none';
      document.body.appendChild(audioEl);
      remoteAudioElementsRef.current.set(peerId, audioEl);
    }
    audioEl.srcObject = stream;
    audioEl.play().catch((err) => {
      console.warn('Voice autoplay prevented:', err);
    });
  };

  const detachRemoteVoiceAudio = (peerId: string) => {
    const audioEl = remoteAudioElementsRef.current.get(peerId);
    if (audioEl) {
      audioEl.pause();
      audioEl.srcObject = null;
      audioEl.remove();
      remoteAudioElementsRef.current.delete(peerId);
    }
  };

  useEffect(
    () => () => {
      entry.current?.abort();
      roomManagerRef.current?.destroy();
      screenService.stopCapture();
      voiceService.stop();
      remoteAudioElementsRef.current.forEach((audio) => audio.remove());
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    },
    [screenService, voiceService]
  );

  const handleLeaveRoom = useCallback(() => {
    entry.current?.abort();
    setRoomCode('');
    setEntryMessage('');
    setEntryError('');
    roomManagerRef.current?.destroy();
    roomManagerRef.current = null;
    screenService.stopCapture();
    voiceService.stop();
    remoteAudioElementsRef.current.forEach((audioEl) => {
      audioEl.pause();
      audioEl.srcObject = null;
      audioEl.remove();
    });
    remoteAudioElementsRef.current.clear();
    setInRoom(false);
    setIsJoining(false);
    setIsCinemaMode(false);
    setScreenStream(null);
    setIsScreenSharing(false);
    setActiveStreamerId(null);
    setActiveStreamerName(null);
    setParticipants([]);
    setChatMessages([]);
    setUnreadCount(0);
    setLatency(null);
    setSidebarTab('chat');
    setIsChatVisible(true);
    setMyId('');
    setHasChannel(false);
    setIsHost(false);
    playbackStateRef.current = EMPTY_PLAYBACK;
    setPlaybackState(EMPTY_PLAYBACK);
    setConnectionStatus('disconnected');
    window.history.replaceState({}, document.title, window.location.pathname);
  }, [screenService, voiceService]);

  const buildRoomCallbacks = (managerRefGetter: () => RoomManager | null, announceJoinLeave: boolean) => ({
    onParticipantJoined: (p: Participant) => {
      setParticipants((prev) => {
        const exists = prev.some((x) => x.id === p.id);
        if (exists) {
          return prev.map((x) => (x.id === p.id ? { ...x, ...p } : x));
        }
        return [...prev, p];
      });
      if (announceJoinLeave) {
        setChatMessages((prev) => [
          ...prev,
          {
            id: nextSysId('join'),
            senderId: 'system',
            senderName: 'Система',
            text: `${p.name} вошёл в зал`,
            timestamp: Date.now(),
            isSystem: true,
          },
        ]);
      }
    },
    onParticipantLeft: (pId: string, name?: string) => {
      detachRemoteVoiceAudio(pId);
      setParticipants((prev) => prev.filter((p) => p.id !== pId));
      if (name && announceJoinLeave) {
        const message = {
          id: nextSysId('leave'),
          senderId: 'system',
          senderName: 'Система',
          text: name + ' покинул зал',
          timestamp: Date.now(),
          isSystem: true,
        };
        setChatMessages((prev) => [...prev, message]);
      }
    },
    onParticipantUpdated: (p: Participant) => {
      setParticipants((prev) => prev.map((x) => (x.id === p.id ? p : x)));
    },
    onPlaybackSync: (incomingState: PlaybackState) => {
      playbackStateRef.current = incomingState;
      setPlaybackState(incomingState);
    },
    onChatMessage: (msg: ChatMessage) => {
      setChatMessages((prev) => [...prev, msg]);
      const mgr = managerRefGetter();
      if (msg.senderId !== mgr?.myId && (!isChatVisibleRef.current || sidebarTabRef.current !== 'chat')) {
        setUnreadCount((c) => c + 1);
      }
    },
    onHostTransferred: (newHostId: string) => {
      const mgr = managerRefGetter();
      setIsHost(newHostId === mgr?.myId);
      setParticipants((prev) =>
        prev.map((p) => ({
          ...p,
          role: p.id === newHostId ? 'host' : 'viewer',
        }))
      );
    },
    onKicked: () => {
      showToast('Вы были исключены из зала ведущим.', 'error');
      handleLeaveRoom();
    },
    onError: (err: string) => {
      showToast(err, 'error');
    },
    onConnectionStatusChange: (status: 'connecting' | 'connected' | 'disconnected' | 'reconnecting') => {
      setConnectionStatus(status);
    },
    onLatencyChange: setLatency,
    onChannelAvailability: setHasChannel,
    onActiveStreamerChanged: (streamerId: string | null, streamerName?: string) => {
      setActiveStreamerId(streamerId);
      setActiveStreamerName(streamerName || null);
      const mgr = managerRefGetter();
      if (streamerId && mgr && streamerId !== mgr.myId) {
        // Another participant started sharing screen -> stop local capture cleanly if active
        if (screenService.hasActiveStream()) {
          screenService.stopCapture();
        }
        setIsScreenSharing(false);
      }
    },
    onIncomingStream: (stream: MediaStream, senderId: string, isScreen: boolean) => {
      if (isScreen) {
        // VideoPlayer renders both video & audio tracks directly (no duplicate hidden <audio> echo!)
        setScreenStream(stream);
      } else {
        attachRemoteVoiceAudio(senderId, stream);
      }
    },
    onStreamStopped: (senderId: string, isScreen: boolean) => {
      if (isScreen) {
        if (!screenService.hasActiveStream()) {
          setScreenStream(null);
        }
      } else {
        detachRemoteVoiceAudio(senderId);
      }
    },
  });

  async function enter(code: string, name: string, host: boolean) {
    if (entry.current || !isValidRoomCode(code)) return;
    const controller = new AbortController();
    entry.current = controller;
    setIsJoining(true);
    setParticipants([]);
    setChatMessages([]);
    setLatency(null);
    setEntryError('');
    setEntryMessage(host ? 'Связываемся с сервером…' : 'Ищем ведущего…');
    const profile: Participant = {
      id: host ? `syncwave-room-${code}` : '',
      name,
      avatarSeed: name,
      role: host ? 'host' : 'viewer',
      isAudioMuted: true,
      isSpeaking: false,
      connectedAt: Date.now(),
    };
    try {
      const id = await openSession({
        signal: controller.signal,
        timeout: host ? 9000 : 14000,
        onRetry: () => setEntryMessage('Повторная попытка подключения…'),
        startAttempt(retry) {
          let detail = '';
          const cb = buildRoomCallbacks(() => roomManagerRef.current, host);
          const manager = new RoomManager(
            profile,
            {
              ...cb,
              onError(message) {
                if (roomManagerRef.current !== manager) return;
                if (entry.current === controller) detail = message;
                else cb.onError(message);
              },
            },
            retry
          );
          roomManagerRef.current = manager;
          return {
            start: () => (host ? manager.initHost(code) : manager.joinRoom(code)),
            reason: () => detail,
            close() {
              if (roomManagerRef.current === manager) roomManagerRef.current = null;
              manager.destroy();
            },
          };
        },
      });
      controller.signal.throwIfAborted();
      setRoomCode(code);
      setIsHost(roomManagerRef.current?.isHost ?? host);
      setMyId(id);
      setParticipants((prev) =>
        host ? [{ ...profile, id }] : [...prev.filter((p) => p.id !== id), { ...profile, id }]
      );
      saveRoomToStorage(code, host);
      const url = new URL(window.location.href);
      url.searchParams.set('room', code);
      url.hash = '';
      window.history.replaceState({}, document.title, url);
      setInRoom(true);
    } catch (error) {
      if (!controller.signal.aborted)
        setEntryError(error instanceof Error ? error.message : 'Не удалось открыть зал. Попробуйте ещё раз.');
    } finally {
      if (entry.current === controller) {
        entry.current = null;
        setIsJoining(false);
        setEntryMessage('');
      }
    }
  }

  const handleUpdatePlaybackState = (partial: Partial<PlaybackState>) => {
    if (!isHost) return;
    const nextState: PlaybackState = {
      ...playbackStateRef.current,
      ...partial,
      lastUpdated: Date.now(),
      sentBy: myId,
    };
    playbackStateRef.current = nextState;
    setPlaybackState(nextState);
    roomManagerRef.current?.sendPlaybackSync(nextState);
  };

  const handleDirectUrlSubmit = (sourceUrl: string) => {
    handleUpdatePlaybackState({ ...EMPTY_PLAYBACK, sourceUrl });
  };

  const handleStopScreenShare = () => {
    screenService.stopCapture();
    roomManagerRef.current?.stopScreenStream();
    setScreenStream(null);
    setIsScreenSharing(false);
  };

  const handleStartScreenShare = async () => {
    try {
      const stream = await screenService.startCapture({ withAudio: true }, () => {
        handleStopScreenShare();
      });
      if (!roomManagerRef.current) {
        screenService.stopCapture();
        return;
      }
      if (playbackStateRef.current.isPlaying && isHost) {
        const video = document.querySelector('video');
        handleUpdatePlaybackState({
          isPlaying: false,
          currentTime: video?.currentTime ?? playbackStateRef.current.currentTime,
        });
      }
      setScreenStream(stream);
      setIsScreenSharing(true);
      roomManagerRef.current?.sendScreenStream(stream);

      const audioTracks = stream.getAudioTracks();
      setChatMessages((prev) => [
        ...prev,
        {
          id: nextSysId(audioTracks.length === 0 ? 'audio-warn' : 'audio-ok'),
          senderId: 'system',
          senderName: 'Система',
          text:
            audioTracks.length === 0
              ? 'Эфир запущен без звука вкладки. Чтобы зрители слышали фильм, выберите вкладку браузера и отметьте «Также предоставлять доступ к аудио вкладки».'
              : 'Эфир со звуком активен и транслируется всем участникам зала.',
          timestamp: Date.now(),
          isSystem: true,
        },
      ]);
    } catch (err: any) {
      if (err.name !== 'AbortError') showToast(err.message || 'Ошибка захвата экрана', 'error');
    }
  };

  const handleMicMuteChange = (muted: boolean) => {
    roomManagerRef.current?.updateMyProfile({ isAudioMuted: muted, isSpeaking: false });
  };

  const handleSpeakingChange = (speaking: boolean) => {
    const now = Date.now();
    const prev = speakingThrottleRef.current;
    if (prev.value !== speaking && now - prev.lastSent > 180) {
      speakingThrottleRef.current = { value: speaking, lastSent: now };
      roomManagerRef.current?.updateMyProfile({ isSpeaking: speaking });
    }
  };

  const connected = connectionStatus === 'connected' || hasChannel;
  const chat = (
    <ChatPanel
      messages={chatMessages}
      currentUserId={myId}
      disabled={!connected}
      onSendMessage={(text, file) => roomManagerRef.current?.sendChatMessage(text, file)}
      hideHeader
    />
  );

  return (
    <div className="party-app text-[#FAFAFA] flex flex-col relative">
      <a href="#main-content" className="skip-link">
        Перейти к основному содержимому
      </a>

      {/* Toast Notification */}
      {toastMessage && (
        <div className="fixed top-3 left-1/2 -translate-x-1/2 z-[100] pointer-events-none px-4 w-full max-w-md flex justify-center">
          <div
            className={`animate-toast-in pointer-events-auto flex items-center gap-2.5 px-4 py-2.5 rounded-xl studio-hud text-xs font-medium ${
              toastMessage.tone === 'error' ? 'border-rose-500/40 text-rose-300' : 'text-zinc-100'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                toastMessage.tone === 'error' ? 'bg-rose-500' : 'bg-emerald-400'
              }`}
            />
            <span role="status" className="break-words">
              {toastMessage.text}
            </span>
          </div>
        </div>
      )}

      {/* Hide Top Navbar completely in Cinema / Lights-Off Mode */}
      {inRoom && !isCinemaMode && (
        <Navbar
          onGoHome={handleLeaveRoom}
          roomCode={roomCode}
          isHost={isHost}
          participantCount={participants.length}
          connectionStatus={connectionStatus}
          latency={latency}
          onRetry={() => roomManagerRef.current?.retryConnection()}
        />
      )}

      {!inRoom ? (
        <main id="main-content" className="flex-1 flex flex-col">
          <LandingPage
            initialRoomCode={roomCode}
            onCreateRoom={(name) => enter(generateRoomCode(), name, true)}
            onJoinRoom={(code, name) => enter(extractRoomCode(code), name, false)}
            entryMessage={entryMessage}
            entryError={entryError}
            onCancel={() => entry.current?.abort()}
            onClearError={() => setEntryError('')}
            isConnecting={isJoining}
          />
        </main>
      ) : (
        <main
          id="main-content"
          className={isCinemaMode ? 'cinema-mode' : 'cinema-room' + (isChatVisible ? '' : ' solo')}
        >
          <section className="stage" aria-label="Кинозал">
            <VideoPlayer
              playbackState={playbackState}
              onUpdateState={handleUpdatePlaybackState}
              isHost={isHost && connected}
              isLocalSharing={isScreenSharing}
              screenStream={screenStream}
              activeStreamerName={activeStreamerName}
              onStopScreenShare={isScreenSharing ? handleStopScreenShare : undefined}
              onRequestScreenStream={() => roomManagerRef.current?.requestScreenStream()}
              isCinemaMode={isCinemaMode}
              onToggleCinemaMode={() => setIsCinemaMode((prev) => !prev)}
            >
              {chat}
            </VideoPlayer>
            {!isCinemaMode && (
              <RoomControls
                isHost={isHost}
                enabled={connected}
                isScreenSharing={isScreenSharing}
                hasActiveScreenStream={Boolean(screenStream)}
                onStartScreenShare={handleStartScreenShare}
                onStopScreenShare={handleStopScreenShare}
                onDirectUrlSubmit={handleDirectUrlSubmit}
                voiceService={voiceService}
                onVoiceStreamReady={(stream) => roomManagerRef.current?.sendVoiceStream(stream)}
                onMicMuteChange={handleMicMuteChange}
                onSpeakingChange={handleSpeakingChange}
                onNotify={(msg) => showToast(msg, 'error')}
                isChatVisible={isChatVisible}
                unreadCount={unreadCount}
                onToggleChat={() => {
                  if (!isChatVisible && sidebarTab === 'chat') setUnreadCount(0);
                  setIsChatVisible(!isChatVisible);
                }}
                onEnterCinemaMode={() => setIsCinemaMode(true)}
              />
            )}
          </section>
          {!isCinemaMode && isChatVisible && (
            <aside className="room-side animate-panel-in">
              <div className="room-tabs" role="group" aria-label="Общение">
                <button
                  aria-pressed={sidebarTab === 'chat'}
                  onClick={() => {
                    setSidebarTab('chat');
                    setUnreadCount(0);
                  }}
                >
                  <MessageSquare size={16} />
                  Чат
                  {unreadCount > 0 && sidebarTab !== 'chat' && <small>{unreadCount}</small>}
                </button>
                <button
                  aria-pressed={sidebarTab === 'participants'}
                  onClick={() => setSidebarTab('participants')}
                >
                  <Users size={16} />
                  Зрители <small>{participants.length}</small>
                </button>
              </div>
              <div className="side-content" hidden={sidebarTab !== 'chat'}>
                {chat}
              </div>
              {sidebarTab === 'participants' && (
                <div className="side-content">
                  <ParticipantList
                    participants={participants}
                    currentUserId={myId}
                    isHost={isHost && connected}
                    activeStreamerId={activeStreamerId}
                    onTransferHost={(id) => roomManagerRef.current?.transferHost(id)}
                    onKickParticipant={(id) => roomManagerRef.current?.kickParticipant(id)}
                    embedded
                  />
                </div>
              )}
            </aside>
          )}
        </main>
      )}
    </div>
  );
}

export default App;
