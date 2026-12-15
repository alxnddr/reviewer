// A call while one is out runs once more after it: a change event may postdate the answer in flight.
export function oneAtATime(ask: () => Promise<void>): () => Promise<void> {
  let out: Promise<void> | null = null;
  let again: Promise<void> | null = null;
  const run = (): Promise<void> => {
    if (out === null) {
      out = ask().finally(() => {
        out = null;
      });
      return out;
    }
    again ??= out.then(() => {
      again = null;
      return run();
    });
    return again;
  };
  return run;
}
