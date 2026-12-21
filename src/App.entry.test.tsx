// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { App } from './App';
import type { Participant } from './types';
import type { RoomCallbacks } from './services/RoomManager';

const api = vi.hoisted(() => ({ guest: vi.fn(), leave: vi.fn() }));
vi.mock('./services/RoomManager', () => ({
  RoomManager: class {
    myId = 'fixture-viewer';
    cb: RoomCallbacks;
    constructor(_profile: Participant, cb: RoomCallbacks) {
      this.cb = cb;
    }
    async joinRoom(code: string) {
      await api.guest(code);
      this.cb.onConnectionStatusChange('connected');
      return this.myId;
    }
    destroy() {
      api.leave();
    }
    stopVoiceStream() {}
    updateMyProfile() {}
  },
}));
describe('invitation to a screening (transport boundary isolated)', () => {
  beforeEach(() => {
    api.guest.mockReset();
    api.leave.mockClear();
    window.history.replaceState({}, '', '/maxify-party/?room=K7MX42');
    window.localStorage.clear();
    HTMLElement.prototype.scrollIntoView = vi.fn();
  });
  afterEach(cleanup);
  it('enters only after the guest connection succeeds, remembers it, and can leave', async () => {
    api.guest.mockResolvedValue(undefined);
    render(<App />);
    expect((screen.getByLabelText('Код или ссылка') as HTMLInputElement).value).toBe('K7MX42');
    fireEvent.click(screen.getByRole('button', { name: 'Войти в зал' }));
    expect(await screen.findByText('Ждём начала показа')).toBeTruthy();
    expect(api.guest).toHaveBeenCalledExactlyOnceWith('K7MX42');
    expect(JSON.parse(localStorage.getItem('maxify_saved_rooms')!)[0].code).toBe('K7MX42');
    fireEvent.click(screen.getByTitle('Выйти из зала'));
    expect(await screen.findByRole('heading', { name: /Смотрите.*вместе/ })).toBeTruthy();
    expect(window.location.search).toBe('');
  });
  it('does not remember unopened rooms and allows a new manual attempt with the same code', async () => {
    api.guest
      .mockRejectedValueOnce(Object.assign(new Error('Зал не найден'), { type: 'peer-unavailable' }))
      .mockResolvedValueOnce(undefined);
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Войти в зал' }));
    expect((await screen.findByRole('alert')).textContent).toContain('не найден');
    expect(localStorage.getItem('maxify_saved_rooms')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Попробовать снова' }));
    expect(await screen.findByText('Ждём начала показа')).toBeTruthy();
    expect(api.guest).toHaveBeenCalledTimes(2);
  });
});
