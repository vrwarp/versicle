import { describe, it, expect, beforeEach } from 'vitest';
import {
  arrivedByJump,
  markNavigationJump,
  markNavigationReading,
  resetNavigationIntentForTests,
} from './navigationIntent';

describe('navigationIntent', () => {
  beforeEach(() => resetNavigationIntentForTests());

  it('reads as reading until a jump is marked', () => {
    expect(arrivedByJump(1_000)).toBe(false);
  });

  it('the relocation a jump causes is a jump, and a later page turn is reading again', () => {
    markNavigationJump(10_000);
    expect(arrivedByJump(10_200)).toBe(true);
    expect(arrivedByJump(15_000)).toBe(false);
  });

  describe('regression: a jump stays a jump however long the page takes to load', () => {
    it('still counts when the page lands seconds later', () => {
      markNavigationJump(10_000);
      expect(arrivedByJump(14_000)).toBe(true);
    });

    it('covers the extra relocations of one jump settling', () => {
      markNavigationJump(10_000);
      expect(arrivedByJump(14_000)).toBe(true);
      expect(arrivedByJump(14_400)).toBe(true);
    });

    it('a jump that never landed does not taint a page turn much later', () => {
      markNavigationJump(10_000);
      expect(arrivedByJump(100_000)).toBe(false);
    });
  });

  it('a page turn (or audio moving the page) cancels a pending or settling jump', () => {
    markNavigationJump(10_000);
    markNavigationReading();
    expect(arrivedByJump(10_100)).toBe(false);

    markNavigationJump(20_000);
    expect(arrivedByJump(20_100)).toBe(true);
    markNavigationReading();
    expect(arrivedByJump(20_300)).toBe(false);
  });
});
