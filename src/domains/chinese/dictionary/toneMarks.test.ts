import { describe, it, expect } from 'vitest';
import { definitionToToneMarks, toToneMarks } from './toneMarks';

describe('toToneMarks', () => {
  it.each([
    ['zhong1 wen2', 'zhōng wén'],
    ['Zhong1 / zhong1 / zhong4', 'Zhōng / zhōng / zhòng'],
    ['ce4 shi4', 'cè shì'],
    ['hao3', 'hǎo'], // a before o
    ['shou3', 'shǒu'], // the o of "ou"
    ['gui4', 'guì'], // last vowel
    ['jiu3', 'jiǔ'],
    ['xue2', 'xué'],
  ])('marks %s as %s', (numbered, marked) => {
    expect(toToneMarks(numbered)).toBe(marked);
  });

  it('writes u: as ü and keeps the mark on it', () => {
    expect(toToneMarks('lu:4')).toBe('lǜ');
    expect(toToneMarks('nu:3 er2')).toBe('nǚ ér');
    expect(toToneMarks('lu:e4')).toBe('lüè');
  });

  it('drops the number of a neutral tone', () => {
    expect(toToneMarks('de5 / di4')).toBe('de / dì');
    expect(toToneMarks('men5')).toBe('men');
    expect(toToneMarks('na3 r5')).toBe('nǎ r');
  });

  it('marks syllabic nasals and capital vowels', () => {
    expect(toToneMarks('ng2')).toBe('ńg');
    expect(toToneMarks('m2')).toBe('ḿ');
    expect(toToneMarks('E2 luo2 si1')).toBe('É luó sī');
  });

  it('leaves text without tone numbers alone', () => {
    expect(toToneMarks('zhōng')).toBe('zhōng');
    expect(toToneMarks('')).toBe('');
  });
});

describe('definitionToToneMarks', () => {
  it('converts the bracketed readings and nothing else', () => {
    expect(definitionToToneMarks('book; CL:本[ben3],冊|册[ce4]; Windows 95')).toBe(
      'book; CL:本[běn],冊|册[cè]; Windows 95',
    );
  });
});
