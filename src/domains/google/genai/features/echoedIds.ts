/**
 * Matching the ids a model echoes back to the ids it was given.
 *
 * Models tend to rewrite fullwidth punctuation and digits as ASCII, so a
 * reading-list file called `三体（全集）.epub` can come back as
 * `三体(全集).epub`. Such an echo still names its input as long as no other
 * input reads the same; anything else is hallucinated and resolves to nothing.
 */
export function echoedIdResolver(inputIds: ReadonlySet<string>): (echoed: string) => string | undefined {
  const byWidth = new Map<string, string | undefined>();
  for (const id of inputIds) {
    const key = id.normalize('NFKC');
    byWidth.set(key, byWidth.has(key) ? undefined : id);
  }
  return (echoed) => (inputIds.has(echoed) ? echoed : byWidth.get(echoed.normalize('NFKC')));
}
