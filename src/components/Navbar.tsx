import { useEffect, useRef, useState } from 'react';
import { Check, Copy, LogOut, Users, Wifi, WifiOff, RotateCw } from 'lucide-react';
import type { LinkStatus } from '../services/RoomLink';
import { Dialog } from './Dialog';

interface NavbarProps {
  onGoHome: () => void;
  roomCode: string;
  isHost: boolean;
  participantCount: number;
  connectionStatus: LinkStatus;
  latency: number | null;
  onRetry: () => void;
}

export function Brand() {
  return (
    <span className="brand" aria-label="Maxify Party">
      <svg viewBox="0 0 46 40" aria-hidden="true">
        <defs>
          <linearGradient id="brand-glow" x1="0" y1="0" x2="1" y2="1">
            <stop stopColor="#e5d6ff" />
            <stop offset="1" stopColor="#a88bff" />
          </linearGradient>
        </defs>
        <path fill="#8861f7" d="M15 6.5Q15 0 21 3.4L42 15.8Q49 20 42 24.2L21 36.6Q15 40 15 33.5Z" />
        <path fill="url(#brand-glow)" d="M1 6.5Q1 0 7 3.4L28 15.8Q35 20 28 24.2L7 36.6Q1 40 1 33.5Z" />
        <path fill="#bd9cff" d="M15 8.1L28 15.8Q35 20 28 24.2L15 31.9Z" />
      </svg>
      <span>
        Maxify <b>Party</b>
      </span>
    </span>
  );
}

export function Navbar({
  onGoHome,
  roomCode,
  isHost,
  participantCount,
  connectionStatus,
  latency,
  onRetry,
}: NavbarProps) {
  const [copied, setCopied] = useState(false);
  const [manualLink, setManualLink] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const manualField = useRef<HTMLInputElement>(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (manualLink) {
      manualField.current?.focus();
      manualField.current?.select();
    }
  }, [manualLink]);

  async function copyInvite() {
    const url = new URL(window.location.pathname, window.location.origin);
    url.searchParams.set('room', roomCode);
    try {
      await navigator.clipboard.writeText(url.href);
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      setManualLink(url.href);
    }
  }

  const online = connectionStatus === 'connected';
  const retrying = connectionStatus === 'reconnecting';
  const label = online
    ? latency == null
      ? 'В сети'
      : latency + ' мс'
    : retrying
      ? 'Восстанавливаем связь…'
      : 'Связь потеряна';
  return (
    <header className="room-nav">
      <Brand />
      <div className="room-identity">
        <button className="invite" title="Скопировать ссылку-приглашение" onClick={copyInvite}>
          <strong>{roomCode}</strong>
          {copied ? <Check size={15} /> : <Copy size={15} />}
          <span aria-live="polite">{copied ? 'Скопировано' : 'Пригласить'}</span>
        </button>
        <span className="room-count" title="Зрителей в зале">
          <Users size={17} />
          {participantCount}
        </span>
        {isHost && <span className="role-label">Ведущий</span>}
      </div>
      <div className={'connection ' + connectionStatus} role="status" title={label}>
        {online ? (
          <Wifi size={17} />
        ) : retrying ? (
          <RotateCw className="spin" size={16} />
        ) : (
          <WifiOff size={17} />
        )}
        <span>{label}</span>
      </div>
      <button className="leave" title="Выйти из зала" onClick={onGoHome}>
        <LogOut size={17} />
        <span>Выйти</span>
      </button>
      {!online && (
        <div className="recovery" role="alert">
          {retrying
            ? 'Пробуем восстановить соединение…'
            : navigator.onLine === false
              ? 'Нет интернета. Дождёмся возвращения сети.'
              : 'Не удалось восстановить связь с залом.'}
          {!retrying && navigator.onLine !== false && <button onClick={onRetry}>Подключиться снова</button>}
        </div>
      )}
      {manualLink && (
        <Dialog title="Пригласить друзей" onClose={() => setManualLink('')}>
          <label htmlFor="share-url">Скопируйте ссылку для друзей</label>
          <input
            className="dialog-input"
            id="share-url"
            ref={manualField}
            readOnly
            value={manualLink}
            onFocus={(e) => e.currentTarget.select()}
          />
          <button className="action primary" onClick={() => setManualLink('')}>
            Готово
          </button>
        </Dialog>
      )}
    </header>
  );
}
