import { describe, expect, it, vi } from 'vitest';
import { SearchEngine } from '@lib/search-engine';
import { scoreSentences } from './sentenceScores';

const TRADITIONAL = [
  '他沿著河邊慢慢走回村子。',
  '戰爭結束後，許多士兵沒有回家。',
  '今天天氣很好，我們去學校。',
  '媽媽買了雞蛋和麵包。',
  '鐵路工人罷工了三天。',
];

describe('regression: the sentence of a Chinese hit', () => {
  it.each([
    ['战争', 1],
    ['戰爭', 1],
    ['今天的天气', 2],
    ['铁路罢工', 4],
  ])('%s picks the sentence that is about it, in either script', async (query, expected) => {
    const [best] = await scoreSentences(new SearchEngine(), query, [TRADITIONAL]);
    expect(best.index).toBe(expected);
  });

  it('picks no sentence when none shares a word with the query', async () => {
    const [best] = await scoreSentences(new SearchEngine(), '他们为什么孤独', [TRADITIONAL]);
    expect(best).toEqual({ index: -1, scores: [] });
    // An English query over a Chinese passage has nothing to compare either.
    const [english] = await scoreSentences(new SearchEngine(), 'war', [TRADITIONAL]);
    expect(english.index).toBe(-1);
  });

  it('leaves English passages to the model and keeps results aligned by passage', async () => {
    const findBestSentences = vi.fn(async () => [{ index: 1, cosine: 0.9, scores: [0.1, 0.9] }]);
    const english = ['The sea was calm.', 'The whale (鲸) rose.'];
    const out = await scoreSentences({ findBestSentences }, 'whale', [TRADITIONAL, english]);
    expect(findBestSentences).toHaveBeenCalledWith('whale', [english]);
    expect(out.map((s) => s.index)).toEqual([-1, 1]);
  });
});
