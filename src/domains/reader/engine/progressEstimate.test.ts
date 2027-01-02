import { describe, it, expect } from 'vitest';
import { estimatePercentage } from './progressEstimate';

const sections = [{ href: 'cover' }, { href: 'one' }, { href: 'two' }, { href: 'three' }];
const lengths = new Map([['cover', 1_000], ['one', 9_000], ['two', 20_000], ['three', 10_000]]);

describe('estimatePercentage', () => {
  it('counts the text before the page, by section length and by page within the section', () => {
    expect(estimatePercentage(sections, lengths, { sectionIndex: 1, displayed: { page: 1, total: 8 } })).toBe(0.025);
    expect(estimatePercentage(sections, lengths, { sectionIndex: 2, displayed: { page: 1, total: 8 } })).toBe(0.25);
    expect(estimatePercentage(sections, lengths, { sectionIndex: 2, displayed: { page: 5, total: 8 } })).toBe(0.5);
    expect(estimatePercentage(sections, lengths, { sectionIndex: 3 })).toBe(0.75);
  });

  it('is 0 on the opening page, so a book just opened does not count as started', () => {
    expect(estimatePercentage(sections, lengths, { sectionIndex: 0, displayed: { page: 1, total: 1 } })).toBe(0);
  });

  it('gives a section at least one location, with little text or none, as the registry does', () => {
    const short = new Map([['cover', 0], ['one', 12], ['two', 2_000], ['three', 0]]);
    expect(estimatePercentage(sections, short, { sectionIndex: 2 })).toBe(0.4);
  });

  it('moves through a book of nothing but pictures', () => {
    const pictures = new Map(sections.map(({ href }) => [href, 0]));
    expect(estimatePercentage(sections, pictures, { sectionIndex: 2 })).toBe(0.5);
  });

  it('stops where a book would count as read', () => {
    expect(estimatePercentage(sections, lengths, { sectionIndex: 3, displayed: { page: 91, total: 100 } })).toBeCloseTo(0.975);
    expect(estimatePercentage(sections, lengths, { sectionIndex: 3, displayed: { page: 100, total: 100 } })).toBe(0.98);
    expect(estimatePercentage(sections, lengths, { sectionIndex: 3, displayed: { page: 12, total: 8 } })).toBe(0.98);
  });

  it('leaves out sections outside the main flow', () => {
    const notes = [{ href: 'one' }, { href: 'two', linear: false }, { href: 'three' }];
    expect(estimatePercentage(notes, lengths, { sectionIndex: 2 })).toBeCloseTo(9 / 19);
  });

  it('takes sections as equally long when no length is known', () => {
    expect(estimatePercentage(sections, new Map(), { sectionIndex: 2, displayed: { page: 1, total: 3 } })).toBe(0.5);
    expect(estimatePercentage([], new Map(), { sectionIndex: 0 })).toBe(0);
  });
});
