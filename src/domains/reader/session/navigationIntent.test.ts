import { describe, it, expect, beforeEach } from 'vitest';
import { arrivedByJump, markNavigationJump, resetNavigationIntentForTests } from './navigationIntent';

describe('navigationIntent', () => {
  beforeEach(() => resetNavigationIntentForTests());

  it('reads as reading until a jump is marked', () => {
    expect(arrivedByJump(1_000)).toBe(false);
  });

  it('a relocation right after a jump was caused by it', () => {
    markNavigationJump(10_000);
    expect(arrivedByJump(10_200)).toBe(true);
  });

  it('a later page turn is reading again', () => {
    markNavigationJump(10_000);
    expect(arrivedByJump(12_000)).toBe(false);
  });
});
