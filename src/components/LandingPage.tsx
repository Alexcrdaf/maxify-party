import { useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  Clapperboard,
  Dices,
  History,
  LoaderCircle,
  MessageCircle,
  Play,
  Ticket,
  UserRound,
  Users,
  X,
} from 'lucide-react';
import { extractRoomCode, isValidRoomCode } from '../config';
import { Brand } from './Navbar';
import { Dialog } from './Dialog';
import rooftop from '../assets/rooftop.webp';
import small from '../assets/rooftop-small.webp';
import orbit from '../assets/orbit.webp';
import lake from '../assets/cinema.webp';

const scenes = [
  { name: 'Кино на крыше', src: rooftop },
  { name: 'На орбите', src: orbit },
  { name: 'Ночное озеро', src: lake },
];
interface SavedRoom {
  code: string;
  isHost: boolean;
  lastJoined: number;
}
function recent(): SavedRoom[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem('maxify_saved_rooms') || '[]');
    return Array.isArray(value)
      ? value
          .filter((r): r is SavedRoom => !!r && typeof r.code === 'string' && isValidRoomCode(r.code))
          .slice(0, 8)
      : [];
  } catch {
    return [];
  }
}
function readName() {
  try {
    return localStorage.getItem('maxify_user_name')?.slice(0, 20) || '';
  } catch {
    return '';
  }
}

interface Props {
  initialRoomCode: string;
  onCreateRoom: (name: string) => void;
  onJoinRoom: (code: string, name: string) => void;
  isConnecting: boolean;
  entryMessage: string;
  entryError: string;
  onCancel: () => void;
  onClearError: () => void;
}

export function LandingPage({
  initialRoomCode,
  onCreateRoom,
  onJoinRoom,
  isConnecting,
  entryMessage,
  entryError,
  onCancel,
  onClearError,
}: Props) {
  const [joining, setJoining] = useState(!!initialRoomCode);
  const [name, setName] = useState(readName);
  const [code, setCode] = useState(initialRoomCode);
  const [validation, setValidation] = useState('');
  const [rooms, setRooms] = useState(recent);
  const [modal, setModal] = useState<'history' | 'help' | null>(null);
  const [scene, setScene] = useState(0);
  const codeInput = useRef<HTMLInputElement>(null);
  const error = validation || entryError;

  function changeMode(next: boolean) {
    setJoining(next);
    setValidation('');
    onClearError();
    if (next) requestAnimationFrame(() => codeInput.current?.focus());
  }
  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (isConnecting) return;
    const clean = name.trim() || 'Зритель';
    if (joining && !isValidRoomCode(code)) {
      setValidation('Введите код зала из приглашения или вставьте ссылку целиком.');
      codeInput.current?.focus();
      return;
    }
    setValidation('');
    onClearError();
    try {
      localStorage.setItem('maxify_user_name', clean);
    } catch {
      /* optional */
    }
    if (joining) onJoinRoom(extractRoomCode(code), clean);
    else onCreateRoom(clean);
  }
  function removeRoom(id: string) {
    const left = rooms.filter((r) => r.code !== id);
    setRooms(left);
    try {
      localStorage.setItem('maxify_saved_rooms', JSON.stringify(left));
    } catch {
      /* optional */
    }
  }
  function chooseName() {
    const names = ['Алекс', 'София', 'Кира', 'Марк', 'Лев', 'Мира', 'Ника', 'Макс'].filter((n) => n !== name);
    setName(names[Math.floor(Math.random() * names.length)]);
  }
  const background = scenes[scene]!;
  return (
    <div className={'lobby scene-' + scene}>
      <figure className="sky" aria-hidden="true">
        <img
          key={scene}
          src={background.src}
          alt=""
          fetchPriority="high"
          width="1672"
          height="941"
          srcSet={scene === 0 ? small + ' 960w, ' + rooftop + ' 1672w' : undefined}
          sizes="(max-width: 740px) 145vw, 100vw"
        />
      </figure>
      <header className="lobby-nav">
        <Brand />
        <nav>
          {rooms.length > 0 && (
            <button
              disabled={isConnecting}
              className="nav-link"
              title="Недавние залы"
              onClick={() => setModal('history')}
            >
              <History size={18} />
              <span>Недавние залы</span>
            </button>
          )}
          <button className="nav-link" onClick={() => setModal('help')} title="Как это работает">
            <CircleHelp size={18} />
            <span>Как это работает</span>
          </button>
        </nav>
      </header>
      <section className={'entrance' + (joining ? ' joining' : '')} aria-labelledby="lobby-title">
        <h1 id="lobby-title">
          {joining ? (
            <>
              Войти <em>в зал</em>
            </>
          ) : (
            <>
              Смотрите
              <br />
              <em>вместе.</em>
            </>
          )}
        </h1>
        <p>
          {joining
            ? 'Укажите своё имя и вставьте приглашение от друга.'
            : 'Запустите фильм для друзей и обсуждайте его голосом или в чате.'}
        </p>
        <form onSubmit={submit} noValidate>
          <div className="entry-field">
            <UserRound size={19} />
            <input
              id="screen-name"
              aria-label="Ваше имя"
              placeholder="Ваше имя"
              autoComplete="nickname"
              maxLength={20}
              value={name}
              disabled={isConnecting}
              onChange={(e) => setName(e.target.value)}
            />
            <button
              type="button"
              className="icon-button shuffle"
              disabled={isConnecting}
              aria-label="Подобрать имя"
              title="Подобрать имя"
              onClick={chooseName}
            >
              <Dices size={20} />
            </button>
          </div>
          {joining && (
            <div className="entry-field">
              <Ticket size={19} />
              <input
                id="screen-code"
                ref={codeInput}
                aria-label="Код или ссылка"
                autoCapitalize="characters"
                autoCorrect="off"
                autoComplete="off"
                spellCheck={false}
                placeholder="Код или ссылка"
                aria-invalid={!!validation}
                aria-describedby={error ? 'entry-error' : undefined}
                disabled={isConnecting}
                value={code}
                onChange={(e) => {
                  setCode(extractRoomCode(e.target.value));
                  setValidation('');
                  onClearError();
                }}
              />
            </div>
          )}
          {error && (
            <p className="entry-error" id="entry-error" role="alert">
              {error}
            </p>
          )}
          <button className="action primary" type="submit" disabled={isConnecting}>
            {isConnecting ? (
              <LoaderCircle className="spin" size={19} />
            ) : joining || entryError ? (
              <ArrowRight size={20} />
            ) : (
              <Play size={18} fill="currentColor" />
            )}
            {isConnecting
              ? entryMessage
              : entryError
                ? 'Попробовать снова'
                : joining
                  ? 'Войти в зал'
                  : 'Создать зал'}
          </button>
          <span className="sr-only" role="status">
            {isConnecting ? entryMessage : ''}
          </span>
          {isConnecting ? (
            <button type="button" className="action glass" onClick={onCancel}>
              Отменить подключение
            </button>
          ) : (
            <button type="button" className="action glass" onClick={() => changeMode(!joining)}>
              {joining ? (
                <>
                  <ArrowLeft size={18} />
                  Назад
                </>
              ) : (
                <>
                  <Ticket size={20} />
                  Войти по коду
                </>
              )}
            </button>
          )}
        </form>
      </section>
      <div className="scene-picker" role="group" aria-label="Фон главной страницы">
        <button
          aria-label="Предыдущий фон"
          onClick={() => setScene((scene + scenes.length - 1) % scenes.length)}
        >
          <ChevronLeft size={18} />
        </button>
        {scenes.map((s, i) => (
          <button
            key={s.src}
            className="scene-dot"
            title={s.name}
            aria-label={s.name}
            aria-pressed={scene === i}
            onClick={() => setScene(i)}
          >
            <i />
          </button>
        ))}
        <button aria-label="Следующий фон" onClick={() => setScene((scene + 1) % scenes.length)}>
          <ChevronRight size={18} />
        </button>
      </div>
      {modal === 'help' && (
        <Dialog title="Как смотреть вместе" onClose={() => setModal(null)}>
          <ul className="guide">
            <li>
              <Users />
              <div>
                <strong>Соберите друзей</strong>
                <p>
                  Создайте зал и нажмите «Пригласить». Друзья могут открыть ссылку или ввести код на главной.
                </p>
              </div>
            </li>
            <li>
              <Clapperboard />
              <div>
                <strong>Выберите видео</strong>
                <p>
                  Ведущий может вставить прямую ссылку на видео. Для просмотра сайта покажите вкладку и
                  включите передачу звука.
                </p>
              </div>
            </li>
            <li>
              <MessageCircle />
              <div>
                <strong>Смотрите и общайтесь</strong>
                <p>
                  Плеер повторяет действия ведущего. Микрофон изначально выключен. Пока идёт сеанс, создателю
                  зала нужно держать вкладку открытой.
                </p>
              </div>
            </li>
          </ul>
          <button className="action primary" onClick={() => setModal(null)}>
            Понятно
          </button>
        </Dialog>
      )}
      {modal === 'history' && (
        <Dialog title="Недавние залы" onClose={() => setModal(null)}>
          <p>Войти можно, пока создатель держит зал открытым.</p>
          <ul className="history-list">
            {rooms.map((r) => (
              <li key={r.code}>
                <button
                  onClick={() => {
                    setCode(r.code);
                    changeMode(true);
                    setModal(null);
                  }}
                  aria-label={'Выбрать зал ' + r.code}
                >
                  <Ticket size={18} />
                  {r.code}
                  <small>{r.isHost ? 'Создан вами' : 'По приглашению'}</small>
                </button>
                <button
                  className="icon-button"
                  aria-label={'Убрать зал ' + r.code}
                  onClick={() => removeRoom(r.code)}
                >
                  <X size={17} />
                </button>
              </li>
            ))}
          </ul>
          {!rooms.length && <p>История пуста.</p>}
        </Dialog>
      )}
    </div>
  );
}
