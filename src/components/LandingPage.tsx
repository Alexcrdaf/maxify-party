import { useState } from 'react';
import { ArrowRight, ArrowUpRight, Film, Shuffle, X } from 'lucide-react';
import { extractRoomCode, isValidRoomCode } from '../config';
import poster from '../assets/screening-room.webp';
import posterSmall from '../assets/screening-room-small.webp';

interface SavedRoom { code: string; isHost: boolean; lastJoined: number }
function recent(): SavedRoom[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem('maxify_saved_rooms') || '[]');
    return Array.isArray(value) ? value.filter((r): r is SavedRoom => !!r && typeof r.code === 'string' && isValidRoomCode(r.code)).slice(0, 8) : [];
  } catch { return []; }
}
function readName() { try { return localStorage.getItem('maxify_user_name') || ''; } catch { return ''; } }
interface Props {
  initialRoomCode: string; onCreateRoom: (name: string) => void; onJoinRoom: (code: string, name: string) => void;
  isConnecting: boolean; entryMessage: string; entryError: string; onCancel: () => void; onClearError: () => void;
}
export function LandingPage({initialRoomCode, onCreateRoom, onJoinRoom, isConnecting, entryMessage, entryError, onCancel, onClearError}: Props) {
  const [mode, setMode] = useState<'create' | 'join'>(initialRoomCode ? 'join' : 'create');
  const [name, setName] = useState(readName);
  const [code, setCode] = useState(initialRoomCode);
  const [validation, setValidation] = useState('');
  const [rooms, setRooms] = useState(recent);
  const error = validation || entryError;
  function change(next: typeof mode) { setMode(next); setValidation(''); onClearError(); }
  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (isConnecting) return;
    const clean = name.trim() || 'Зритель';
    if (mode === 'join' && !isValidRoomCode(code)) {
      setValidation('Проверьте код: от 4 до 10 букв и цифр. Можно вставить ссылку целиком.');
      return;
    }
    setValidation(''); onClearError();
    try { localStorage.setItem('maxify_user_name', clean); } catch { /* storage can be unavailable */ }
    if (mode === 'create') onCreateRoom(clean); else onJoinRoom(code, clean);
  }
  function removeRoom(id: string) {
    const left = rooms.filter(r => r.code !== id); setRooms(left);
    try { localStorage.setItem('maxify_saved_rooms', JSON.stringify(left)); } catch { /* optional */ }
  }
  return (
    <div className="screening-lobby">
      <div className="screening-grid">
        <section className="marquee" aria-labelledby="lobby-title">
          <div className="marquee-caption"><span className="accent-line"/> ЧАСТНЫЙ КИНОЗАЛ</div>
          <h1 id="lobby-title">Кино<span>.</span><br/>Вместе<span>.</span></h1>
          <p>Один фильм на всех. Включайте видео или делитесь экраном и смотрите в своём кругу.</p>
          <figure className="film-still">
            <img src={poster} srcSet={posterSmall + ' 540w, ' + poster + ' 1100w'} sizes="(max-width: 740px) 100vw, 54vw" width="1100" height="733" alt="" fetchPriority="high"/>
            <figcaption><span><i/> MAXIFY CINEMA</span><span>КАДР 01 / 01</span></figcaption>
          </figure>
        </section>
        <section className="ticket" aria-labelledby="ticket-title">
          <div className="ticket-head"><span className="ticket-film"><Film size={17}/></span><span>БИЛЕТ В ЗАЛ</span></div>
          <h2 id="ticket-title">Ваш сеанс</h2>
          <p className="ticket-intro">Соберите друзей или присоединитесь по коду.</p>
          <div className="ticket-switch" role="group" aria-label="Что сделать с залом">
            <button type="button" aria-pressed={mode === 'create'} disabled={isConnecting} onClick={() => change('create')}>Создать зал</button>
            <button type="button" aria-pressed={mode === 'join'} disabled={isConnecting} onClick={() => change('join')}>Войти по коду</button>
          </div>
          <form onSubmit={submit} noValidate>
            <label htmlFor="screen-name">Ваше имя <small>необязательно</small></label>
            <div className="field-wrap"><input id="screen-name" placeholder="Например, Алекс" autoComplete="nickname" maxLength={20} value={name} disabled={isConnecting} onChange={e => setName(e.target.value)}/>
              <button type="button" className="dice" disabled={isConnecting} aria-label="Подобрать имя" title="Подобрать имя" onClick={() => { const names = ['Алекс','София','Кира','Марк','Лев','Мира'].filter(n => n !== name); setName(names[Math.floor(Math.random()*names.length)]); }}><Shuffle size={16}/></button>
            </div>
            {mode === 'join' ? <div className="code-field"><label htmlFor="screen-code">Код или ссылка</label><input id="screen-code" autoCapitalize="characters" autoCorrect="off" autoComplete="off" spellCheck={false} placeholder="K7MX42" aria-invalid={!!validation} aria-describedby={error ? 'entry-error' : undefined} disabled={isConnecting} value={code} onChange={e => { setCode(extractRoomCode(e.target.value)); setValidation(''); onClearError(); }}/></div> :
            <p className="ticket-hint">Ссылка-приглашение появится, когда зал откроется.</p>}
            {error && <p className="ticket-error" id="entry-error" role="alert">{error}</p>}
            <button className="ticket-submit" type="submit" disabled={isConnecting}>
              {isConnecting ? entryMessage : entryError ? 'Попробовать снова' : mode === 'create' ? 'Открыть новый зал' : 'Войти в зал'} {!isConnecting && <ArrowRight size={18}/>}
            </button>
            <span className="sr-only" role="status">{isConnecting ? entryMessage : ''}</span>
            {isConnecting && <button type="button" className="ticket-cancel" onClick={onCancel}>Отменить подключение</button>}
          </form>
          {rooms.length > 0 && <div className="recent"><h3>Недавние залы</h3><ul>{rooms.map(r => <li key={r.code}><button type="button" disabled={isConnecting} onClick={() => { change('join'); setCode(r.code); }} aria-label={'Выбрать зал ' + r.code}>{r.code}<ArrowUpRight size={12}/></button><button type="button" aria-label={'Убрать зал ' + r.code} onClick={() => removeRoom(r.code)}><X size={13}/></button></li>)}</ul></div>}
        </section>
      </div>
      <footer className="lobby-footer"><span><span aria-hidden="true">◉</span> Maxify Party</span><span>Видео и звук напрямую между зрителями</span></footer>
    </div>
  );
}
