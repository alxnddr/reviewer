export type Queue = <T>(keys: readonly string[], task: () => Promise<T>) => Promise<T>;

export function createKeyedQueue(): Queue {
  const tails = new Map<string, Promise<unknown>>();
  return (keys, task) => {
    const before = Promise.all(keys.map((key) => tails.get(key) ?? Promise.resolve()));
    const run = before.then(task, task);
    const tail = run.catch(() => {});
    for (const key of keys) {
      tails.set(key, tail);
    }
    void tail.then(() => {
      for (const key of keys) {
        if (tails.get(key) === tail) {
          tails.delete(key);
        }
      }
    });
    return run;
  };
}
