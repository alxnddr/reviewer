export type Debouncer<T = void> = {
  notify(value: T): void;
  flush(): void;
  cancel(): void;
};

export type DebouncerOptions<T> = {
  delayMs: number;
  onFire: (value: T) => void;
  unref?: boolean;
};

export function createDebouncer<T = void>({
  delayMs,
  onFire,
  unref,
}: DebouncerOptions<T>): Debouncer<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: { value: T } | null = null;

  function fire(): void {
    timer = null;
    if (pending !== null) {
      const { value } = pending;
      pending = null;
      onFire(value);
    }
  }

  return {
    notify(value) {
      pending = { value };
      if (timer !== null) {
        return;
      }
      timer = setTimeout(fire, delayMs);
      if (unref) {
        // Node timers have unref(); the DOM's numeric handle does not.
        const maybeNodeTimer: unknown = timer;
        if (
          typeof maybeNodeTimer === "object" &&
          maybeNodeTimer !== null &&
          "unref" in maybeNodeTimer &&
          typeof maybeNodeTimer.unref === "function"
        ) {
          maybeNodeTimer.unref();
        }
      }
    },
    flush() {
      if (timer !== null) {
        clearTimeout(timer);
        fire();
      }
    },
    cancel() {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      pending = null;
    },
  };
}

export type KeyedDebouncer<K, T = void> = {
  notify(key: K, value: T): void;
  flush(key: K): void;
  flushAll(): void;
  cancelAll(): void;
};

export function createKeyedDebouncer<K, T = void>({
  delayMs,
  onFire,
}: {
  delayMs: number;
  onFire: (key: K, value: T) => void;
}): KeyedDebouncer<K, T> {
  const debouncers = new Map<K, Debouncer<T>>();

  function debouncerFor(key: K): Debouncer<T> {
    const existing = debouncers.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const created = createDebouncer<T>({
      delayMs,
      onFire: (value) => {
        // Cleared before the call so a notify from inside onFire arms a new window.
        debouncers.delete(key);
        onFire(key, value);
      },
    });
    debouncers.set(key, created);
    return created;
  }

  return {
    notify(key, value) {
      debouncerFor(key).notify(value);
    },
    flush(key) {
      debouncers.get(key)?.flush();
    },
    flushAll() {
      for (const key of Array.from(debouncers.keys())) {
        debouncers.get(key)?.flush();
      }
    },
    cancelAll() {
      for (const debouncer of debouncers.values()) {
        debouncer.cancel();
      }
      debouncers.clear();
    },
  };
}
