export async function orFallback<T, F>(
  failed: string,
  ask: () => Promise<T>,
  fallback: F,
): Promise<T | F> {
  try {
    return await ask();
  } catch (error) {
    console.error(failed, error);
    return fallback;
  }
}
