/**
 * scoreSentences — which sentence of a semantic hit answers the query.
 *
 * The on-device sentence model is trained on English; over Chinese its scores
 * are noise ("战争" ranks a sentence about eggs and bread above one about the
 * war), and the read path moves the hit onto the winning sentence. Passages
 * and queries in Han script are therefore scored here by the character pairs
 * they share with the query, and everything else goes to the model.
 */
import { canonicalizeChar } from '@domains/chinese/vocabulary/canonicalize';
import type { SearchEngineProtocol } from './protocol';

const HAN = /\p{Script=Han}/u;
const HAN_ALL = /\p{Script=Han}/gu;
const HAN_RUNS = /\p{Script=Han}+/gu;

/** Grammatical characters: a pair made only of these says nothing about the topic. */
const FUNCTION_CHARS = new Set('的了是在和与吗呢吧啊着过地得把被就都也很有什么怎为哪谁我你他她它们这那个');

interface SentenceScores {
  /** The best sentence, or -1 when none stands out. */
  index: number;
  /** One score per sentence, or empty when none stands out. */
  scores: number[];
}

const NO_BEST: SentenceScores = { index: -1, scores: [] };

/** The Simplified character pairs of every Han run (a lone character stands for itself). */
function hanTerms(text: string): Set<string> {
  const terms = new Set<string>();
  for (const [run] of text.matchAll(HAN_RUNS)) {
    const chars = Array.from(run, canonicalizeChar);
    if (chars.length === 1) terms.add(chars[0]);
    for (let i = 0; i + 1 < chars.length; i++) {
      if (FUNCTION_CHARS.has(chars[i]) && FUNCTION_CHARS.has(chars[i + 1])) continue;
      terms.add(chars[i] + chars[i + 1]);
    }
  }
  return terms;
}

function scoreByHanTerms(query: string, sentences: string[]): SentenceScores {
  const terms = hanTerms(query);
  if (terms.size === 0) return NO_BEST;
  const scores = sentences.map((sentence) => {
    const text = Array.from(sentence, canonicalizeChar).join('');
    let shared = 0;
    for (const term of terms) if (text.includes(term)) shared += 1;
    return shared / terms.size;
  });
  const top = Math.max(0, ...scores);
  return top > 0 ? { index: scores.indexOf(top), scores } : NO_BEST;
}

/** Whether Han makes up a good part of the passage, as opposed to a quoted word. */
function isHanText(sentences: string[]): boolean {
  const text = sentences.join('');
  return (text.match(HAN_ALL)?.length ?? 0) > text.length / 4;
}

/** Score each passage's sentences against `query`, one entry per passage. */
export async function scoreSentences(
  engine: Pick<SearchEngineProtocol, 'findBestSentences'>,
  query: string,
  passages: string[][],
): Promise<SentenceScores[]> {
  const byTerms = passages.map((sentences) => HAN.test(query) || isHanText(sentences));
  const forModel = passages.filter((_sentences, i) => !byTerms[i]);
  const modelScores = forModel.length > 0 ? await engine.findBestSentences(query, forModel) : [];
  let next = 0;
  return passages.map((sentences, i) =>
    byTerms[i] ? scoreByHanTerms(query, sentences) : (modelScores[next++] ?? NO_BEST),
  );
}
