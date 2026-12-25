/**
 * Patterns with lookbehind, which Safari has only had since 16.4. An older one
 * throws when it builds such a pattern, and at import time that takes down
 * every module above it, so the pattern is built on first use. Where it cannot
 * be built, `without` stands in.
 */
export function withLookbehind<T extends object>(build: () => T, without: T): () => T {
  let value: T | undefined;
  return () => {
    if (value === undefined) {
      try {
        value = build();
      } catch {
        value = without;
      }
    }
    return value;
  };
}
