import { useState } from 'react';
import {
  Mic,
  MicOff,
  ScreenShare,
  ScreenShareOff,
  Link,
  ChevronRight,
  PanelRightClose,
  PanelRightOpen,
  Maximize,
  Play,
  LoaderCircle,
} from 'lucide-react';
import { VoiceChatService } from '../services/VoiceChatService';
import { Dialog } from './Dialog';
import { analyzeMediaUrl } from '../utils/mediaDetector';

interface RoomControlsProps {
  isHost: boolean;
  isScreenSharing: boolean;
  hasActiveScreenStream: boolean;
  onStartScreenShare: () => Promise<void>;
  onStopScreenShare: () => void;
  onDirectUrlSubmit: (url: string) => void;
  voiceService: VoiceChatService;
  onVoiceStreamReady: (stream: MediaStream) => void;
  onMicMuteChange: (isMuted: boolean) => void;
  onSpeakingChange: (isSpeaking: boolean) => void;
  onNotify: (message: string) => void;
  isChatVisible: boolean;
  unreadCount: number;
  onToggleChat: () => void;
  onEnterCinemaMode: () => void;
  enabled: boolean;
}

const demos = [
  ['Big Buck Bunny', 'BigBuckBunny'],
  ['Elephants Dream', 'ElephantsDream'],
  ['Sintel', 'Sintel'],
  ['Tears of Steel', 'TearsOfSteel'],
];

export function RoomControls({
  isHost,
  isScreenSharing,
  hasActiveScreenStream,
  onStartScreenShare,
  onStopScreenShare,
  onDirectUrlSubmit,
  voiceService,
  onVoiceStreamReady,
  onMicMuteChange,
  onSpeakingChange,
  onNotify,
  isChatVisible,
  unreadCount,
  onToggleChat,
  onEnterCinemaMode,
  enabled,
}: RoomControlsProps) {
  const [isMicActive, setIsMicActive] = useState(() => !voiceService.isMuted());
  const [busyMic, setBusyMic] = useState(false);
  const [busyShare, setBusyShare] = useState(false);
  const [sourceOpen, setSourceOpen] = useState(false);
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');

  async function toggleMic() {
    if (isMicActive) {
      voiceService.mute(true);
      setIsMicActive(false);
      onMicMuteChange(true);
      onSpeakingChange(false);
      return;
    }
    setBusyMic(true);
    try {
      const reuse = voiceService.hasActiveStream();
      const stream = await voiceService.startMicrophone(undefined, onSpeakingChange);
      voiceService.mute(false);
      setIsMicActive(true);
      onMicMuteChange(false);
      if (!reuse) onVoiceStreamReady(stream);
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        onNotify(err instanceof Error ? err.message : 'Микрофон недоступен.');
      }
    } finally {
      setBusyMic(false);
    }
  }

  async function share() {
    if (isScreenSharing) return onStopScreenShare();
    setBusyShare(true);
    try {
      await onStartScreenShare();
    } finally {
      setBusyShare(false);
    }
  }
  function openVideo(value: string) {
    const media = analyzeMediaUrl(value);
    if (media.type !== 'direct_video') {
      setError(
        media.type === 'invalid'
          ? 'Проверьте адрес файла.'
          : 'Это ссылка на страницу. Чтобы показать её, закройте окно и выберите «Показать экран».'
      );
      return;
    }
    onDirectUrlSubmit(media.url);
    setSourceOpen(false);
    setUrl('');
    setError('');
  }

  return (
    <div className="room-tools" role="group" aria-label="Управление залом">
      {isHost && (
        <button
          className="source-btn"
          onClick={() => {
            setSourceOpen(true);
            setError('');
          }}
          title="Вставить прямую ссылку на видео"
          disabled={!enabled || hasActiveScreenStream}
        >
          <Link />
          <span>Видео по ссылке</span>
        </button>
      )}
      <button
        className={isScreenSharing ? 'sharing' : ''}
        onClick={share}
        disabled={busyShare || (!enabled && !isScreenSharing)}
        title={isScreenSharing ? 'Остановить демонстрацию' : 'Поделиться вкладкой или экраном'}
      >
        {busyShare ? (
          <LoaderCircle className="spin" />
        ) : isScreenSharing ? (
          <ScreenShareOff />
        ) : (
          <ScreenShare />
        )}
        <span>{isScreenSharing ? 'Завершить' : 'Показать экран'}</span>
      </button>
      <div className="tool-gap" />
      <button
        onClick={toggleMic}
        disabled={busyMic || (!enabled && !isMicActive)}
        title={isMicActive ? 'Выключить микрофон' : 'Включить микрофон'}
        aria-pressed={isMicActive}
      >
        {busyMic ? <LoaderCircle className="spin" /> : isMicActive ? <Mic /> : <MicOff />}
        <span>Микрофон</span>
      </button>
      <button onClick={onEnterCinemaMode} title="Режим кино (H)">
        <Maximize />
        <span>Режим кино</span>
      </button>
      <button
        onClick={onToggleChat}
        title={isChatVisible ? 'Свернуть боковую панель' : 'Открыть боковую панель'}
        aria-expanded={isChatVisible}
      >
        {isChatVisible ? <PanelRightClose /> : <PanelRightOpen />}
        {!isChatVisible && unreadCount > 0 && <small>{unreadCount}</small>}
      </button>
      {sourceOpen && (
        <Dialog title="Видео по ссылке" onClose={() => setSourceOpen(false)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              openVideo(url);
            }}
            noValidate
          >
            <label htmlFor="movie-url">Прямая ссылка на видео в формате MP4, WebM или OGG</label>
            <input
              className="dialog-input"
              id="movie-url"
              type="url"
              placeholder="https://example.com/movie.mp4"
              value={url}
              onChange={(e) => {
                setUrl(e.target.value);
                setError('');
              }}
            />
            {error && (
              <p className="url-error" role="alert">
                {error}
              </p>
            )}
            <button className="action primary" type="submit" disabled={!url.trim() || !enabled}>
              Открыть видео
            </button>
          </form>
          <p className="demo-heading">Или выберите короткометражку</p>
          <ul className="demo-list">
            {demos.map(([label, file]) => (
              <li key={file}>
                <button
                  disabled={!enabled}
                  onClick={() =>
                    openVideo(
                      'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/' + file + '.mp4'
                    )
                  }
                >
                  <Play size={15} />
                  {label}
                  <ChevronRight size={15} />
                </button>
              </li>
            ))}
          </ul>
        </Dialog>
      )}
    </div>
  );
}
