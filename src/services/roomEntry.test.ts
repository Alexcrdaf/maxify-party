import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openSession } from './roomEntry';
const never = () => new Promise<string>(() => {});
function scenario(starts: (() => Promise<string>)[], reason = '') {
  const signal = new AbortController(), close = vi.fn(), onRetry = vi.fn();
  const startAttempt = vi.fn((retry: boolean) => ({start: starts[retry ? 1 : 0]!, close, reason: () => reason}));
  return {signal, close, onRetry, startAttempt, result: openSession({signal: signal.signal, timeout:100, onRetry, startAttempt})};
}
describe('entering the cinema', () => {
  beforeEach(() => vi.useFakeTimers()); afterEach(() => vi.useRealTimers());
  it('does not tear down a healthy connection', async () => {
    const t = scenario([async () => 'host']); expect(await t.result).toBe('host'); expect(t.close).not.toHaveBeenCalled();
  });
  it('recreates silent transport once and uses fresh settings', async () => {
    const t = scenario([never, async () => 'viewer']); await vi.advanceTimersByTimeAsync(101);
    expect(await t.result).toBe('viewer'); expect(t.close).toHaveBeenCalledTimes(1); expect(t.startAttempt.mock.calls).toEqual([[false],[true]]);
  });
  it('returns an actionable failure even if both peers never emit anything', async () => {
    const t = scenario([never,never]); const assertion = expect(t.result).rejects.toThrow('вовремя');
    await vi.advanceTimersByTimeAsync(202); await assertion; expect(t.close).toHaveBeenCalledTimes(2); expect(vi.getTimerCount()).toBe(0);
  });
  it('missing room returns without pointless retries', async () => {
    const t = scenario([async () => {throw Object.assign(new Error('missing'),{type:'peer-unavailable'});}], 'Зал закрыт');
    await expect(t.result).rejects.toThrow('Зал закрыт'); expect(t.onRetry).not.toHaveBeenCalled(); expect(t.close).toHaveBeenCalledOnce();
  });
  it('caller can cancel even a permanently stalled peer; late resolution is ignored', async () => {
    let finish!: (value: string) => void; const t = scenario([() => new Promise(resolve => {finish=resolve;})]);
    const assertion = expect(t.result).rejects.toMatchObject({name:'AbortError'});
    t.signal.abort(); finish('late'); await assertion; expect(t.onRetry).not.toHaveBeenCalled(); expect(t.close).toHaveBeenCalledOnce(); expect(vi.getTimerCount()).toBe(0);
  });
});
