/**
 * Scripture-detector suite: the book tables derived from the lexicon data
 * and the citation scan (what counts, what must not), then whole passages
 * through scan + decision. Real lexicon data throughout — the detector's
 * whole contract is "recognises the books the shipped lexicon acts on".
 * The decision thresholds on their own: scriptureProfile.test.ts.
 */
import { describe, it, expect } from 'vitest';
import { loadBibleLexicon } from './bible-lexicon';
import { countDerivedBooks, createScriptureScanner } from './scriptureDetector';
import { SCRIPTURE_PROFILE_VERSION, citesScripture } from './scriptureProfile';

async function scan(...chunks: string[]) {
    const scanner = createScriptureScanner(await loadBibleLexicon());
    chunks.forEach((chunk) => scanner.scan(chunk));
    return scanner.profile();
}

describe('book tables derived from bible-lexicon.json', () => {
    // Guards the regex-shape parsing: a reshaped rule would silently blind
    // the detector to that book (and, at the limit, to every book).
    it('yields all 66 books for both Latin and CJK scripts', async () => {
        expect(countDerivedBooks(await loadBibleLexicon())).toEqual({ latin: 66, cjk: 66 });
    });
});

describe('createScriptureScanner', () => {
    it('counts abbreviated, full-name and numbered-book citations', async () => {
        const profile = await scan(
            'As Paul writes in Rom. 8:28, all things work together. See also 1 Cor. 13:4–7; Gal. 3:28 ' +
            'and John 3:16 (cf. Gen 1:1; Ps 23:1; Isa. 53:5). In Matthew 5:3 Jesus blesses the poor in spirit. ' +
            '2 Tim. 3:16, II Cor. 5:17, First John 4:8, Song of Solomon 2:1, Psalm 119:105 and Rev 21:4 agree.',
        );
        // Ps and Psalm are one book; 1 Cor / II Cor and John / First John are not.
        expect(profile).toMatchObject({ references: 14, books: 13 });
    });

    it.each([
        ['a period separator (British style)', 'John 3.16, Romans 8.28 and Mark 1.15', 3],
        ['roman-numeral chapters (older editions)', 'Rom. viii. 28; John iii. 16; 1 Cor. xiii. 4; Ps. xxiii. 1', 4],
        ['non-breaking spaces and no space at all', 'John\u00a03:16, Rom.\u00a08:28 and Gen.1:1', 3],
        ['two-letter consonant abbreviations', 'Mt 5:3; Mk 1:15; Lk 2:11; Jn 1:1', 4],
        ['a citation opening the text or a parenthesis', 'Hebrews 11:1 says so (James 2:17).', 2],
    ])('reads %s', async (_style, text, references) => {
        expect((await scan(text)).references).toBe(references);
    });

    it('counts Chinese citations — abbreviated and full-name, simplified and traditional', async () => {
        const profile = await scan('（太5:3）耶稣说。约3:16；罗8:28；林前13:4。创世记1:1，約翰福音3：16，詩篇23:1。');
        expect(profile.references).toBe(7);
        // 约 and 約翰福音 are the same book (John) across scripts.
        expect(profile.books).toBe(6);
    });

    it('allows one space (of any kind) between a Chinese book name and its chapter', async () => {
        expect((await scan('（太 5:3）；约翰福音\u30003:16')).references).toBe(2);
    });

    it('applies the lexicon rule\'s own guard to Chinese abbreviations', async () => {
        // 大约 = "approximately"; the rule's lookbehind refuses a CJK character
        // before the abbreviation, and so does the detector.
        expect((await scan('大约3:16到。')).references).toBe(0);
        // A full book name needs no such guard.
        expect((await scan('参看约翰福音3:16')).references).toBe(1);
    });

    it('ignores clock times, ratios, decimals and version numbers', async () => {
        const profile = await scan(
            'We met at 10:30 and again at 7:05. The ratio was 3:1 and the score 2:0. ' +
            'Upgrade to version 2.5; pi is 3.14. Tell John 10:30 am works, or Ruth 6:30 p.m. ' +
            'The train leaves at 23:59 on 2023:12.',
        );
        expect(profile.references).toBe(0);
    });

    it('ignores the lexicon abbreviations that double as ordinary words', async () => {
        // Is / Am / So / He / Co are Isaiah / Amos / Song / Hebrews / Colossians
        // to the lexicon; none is distinctive enough to count as evidence.
        expect((await scan('Is 5:30 fine? I Am 3:1 sure. So 2:15 it was. He 4:12 said. Co 3:16 Ltd.')).references).toBe(0);
    });

    it('is case-sensitive: shouted and lower-case names are not citations', async () => {
        expect((await scan('JOHN 3:16 and john 3:16 and mark 1:15')).references).toBe(0);
    });

    it('rejects impossible chapter and verse numbers', async () => {
        // No chapter 0 or 151+, no verse 0 or 177+, no leading zeros.
        expect((await scan('John 0:5, John 151:1, John 3:0, John 3:177, John 3:05')).references).toBe(0);
    });

    it('accumulates across chunks and stamps the detector version', async () => {
        const profile = await scan('John 3:16', 'Romans 8:28 and John 1:1');
        expect(profile).toEqual({
            version: SCRIPTURE_PROFILE_VERSION,
            references: 3,
            books: 2,
            chars: 'John 3:16'.length + 'Romans 8:28 and John 1:1'.length,
        });
    });
});

describe('end to end: realistic passages', () => {
    const THEOLOGY = [
        'The doctrine of adoption gathers up much of what Paul says about salvation. Those who are led by the Spirit ',
        'are children of God (Rom. 8:14), and because we are children God has sent the Spirit of his Son into our ',
        'hearts (Gal. 4:6). John makes the same point from another angle: to all who received him he gave the right ',
        'to become children of God (John 1:12; cf. 1 John 3:1). None of this is earned. It rests on the grace ',
        'described in Eph. 1:5 and on the promise first made to Abraham in Genesis 12:3, which Peter applies to ',
        'the church in Acts 3:25. The practical consequence is confidence in prayer (Heb. 4:16) and a settled ',
        'hope that does not disappoint (Rom. 5:5).',
    ].join('');

    const SECULAR = [
        'The 9:15 from Paddington was late again, so Mark took the 10:30 instead and reached the office by noon. ',
        'Is 42 the answer? He was 3 years into the job and so 2 of his colleagues had already left. The company, ',
        'Hart & Co 2 doors down, had shipped v2 of the product at a 3:1 margin; chapter 4 of the report puts ',
        'CO2 output at 1.5 tonnes. Job 1 was to fix the build. John arrived at 6:45 pm and stayed until 11:00.',
    ].join('');

    it('a page of theology qualifies on its own', async () => {
        const profile = await scan(THEOLOGY);
        expect(profile.references).toBe(9);
        expect(profile.books).toBe(8);
        expect(citesScripture(profile)).toBe(true);
    });

    it('a secular page full of times, ratios and Bible-shaped words finds nothing', async () => {
        const profile = await scan(SECULAR);
        expect(profile.references).toBe(0);
        expect(citesScripture(profile)).toBe(false);
    });

    it('a secular book stays off even with a few genuine citations in it', async () => {
        // ~300k characters of prose with three real citations: fewer than the
        // six-citation floor, and far below two per 100k characters.
        const book = [SECULAR.repeat(800), 'The epigraph is Eccl. 1:9; later a preacher quotes John 3:16 and Rom. 6:23.'];
        const profile = await scan(...book);
        expect(profile.chars).toBeGreaterThan(300_000);
        expect(profile.references).toBe(3);
        expect(citesScripture(profile)).toBe(false);
    });
});

describe('regression: Chinese times and scores are not verses', () => {
    it.each([
        '第二天，约10:30左右，他们到了车站。', '次日，約9:15出發，中午抵達。', '主队全场压制，但3:1的比分并不稳妥。',
        '他说：约7:45开始。', '客隊反擊，但2:1領先後就收縮防守。', '两种溶液，约3:1的比例混合。',
    ])('%s', async (text) => {
        expect((await scan(text)).references).toBe(0);
    });

    it('still counts the verses of the same books', async () => {
        expect((await scan('（约10:30）、但3:16；太5:3的教导，约3:16说，約 3：16-18。')).references).toBe(5);
    });
});

describe('regression: a verse followed by a word that starts like a time', () => {
    it('counts 约3:16分享, 上下文 and 前后文 as citations', async () => {
        expect((await scan('约3:16分享了神的爱；太5:3上下文；罗8:28前后文。')).references).toBe(3);
    });
});

describe('regression: printed variants of the Chinese abbreviations are counted', () => {
    it('counts 约壹, 約貳, 約參 and 啓, which the lexicon expands', async () => {
        expect(await scan('约壹1:9；約貳1:5；約參1:4；啓3:20。')).toMatchObject({ references: 4, books: 4 });
    });
});

describe('regression: Chinese citations written with 章 and 节', () => {
    it('counts them in both scripts', async () => {
        expect(await scan('太5章3节，約3章16節；诗23篇1节。约翰福音3章16节；林前 13 章 4 節。')).toMatchObject({ references: 5, books: 4 });
    });

    it('takes 创世纪 and 創世紀 for Genesis', async () => {
        expect(await scan('创世纪1:1，創世紀3:15，创1:27，創世記2章7節')).toMatchObject({ references: 4, books: 1 });
    });

    it('needs both numbers and the name of a book', async () => {
        expect((await scan('但3章之后，本书3章16节，合同5章3节，约3章的篇幅，第3章16节')).references).toBe(0);
    });
});
