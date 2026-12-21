// The lobby owns each attempt. A failed/aborted peer must be destroyed before a retry.
export interface EntryAttempt {
  start(): Promise<string>;
  close(): void;
  reason(): string;
}
export async function openSession(options: {
  signal: AbortSignal;
  startAttempt: (retry: boolean) => EntryAttempt;
  onRetry: () => void;
  timeout: number;
}): Promise<string> {
  const { signal, timeout, startAttempt } = options;
  for (let index = 0; ; index++) {
    signal.throwIfAborted();
    const attempt = startAttempt(index > 0);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancel: (() => void) | undefined;
    try {
      const limit = new Promise<never>((_, reject) => {
        cancel = () => reject(signal.reason);
        signal.addEventListener('abort', cancel, { once: true });
        timer = setTimeout(
          () =>
            reject(
              new Error('Сервер или ведущий не ответил вовремя. Проверьте сеть и убедитесь, что зал открыт.')
            ),
          timeout
        );
      });
      return await Promise.race([attempt.start(), limit]);
    } catch (error) {
      const detail = attempt.reason();
      attempt.close();
      signal.throwIfAborted();
      const type = (error as { type?: string } | null)?.type;
      if (
        index ||
        (type &&
          [
            'offline',
            'rejected',
            'peer-unavailable',
            'invalid-id',
            'unavailable-id',
            'invalid-key',
            'browser-incompatible',
          ].includes(type))
      ) {
        throw new Error(
          detail || (error instanceof Error ? error.message : 'Не удалось войти. Попробуйте ещё раз.')
        );
      }
      options.onRetry();
    } finally {
      clearTimeout(timer);
      if (cancel) signal.removeEventListener('abort', cancel);
    }
  }
}
