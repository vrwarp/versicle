/**
 * noteTail unit suite. Every section here is synthetic; each models a markup
 * habit of real publishers (what extraction leaves of it, not the markup).
 */
import { describe, it, expect, vi } from 'vitest';
import { findNoteTail, findNumberedTail, hasNoteTraces } from './noteTail';

const SECTION = 'OEBPS/Text/chapter_3.xhtml';

interface Mark { t: string; lead?: boolean; href?: string }
/** Text as grouping hands it over: every sentence followed by ". ", the last one too. */
const grouped = (text: string) => ({ fullText: `${text}. ` });
/** A section written as [text, markers-in-that-paragraph] rows. */
function section(rows: Array<string | [string, Mark[]]>) {
    const groups = rows.map(row => grouped(typeof row === 'string' ? row : row[0]));
    const markers: { markerText: string; leading: boolean; super: boolean; targetHref?: string }[] = [];
    const index: number[] = [];
    rows.forEach((row, group) => {
        if (typeof row === 'string') return;
        for (const m of row[1]) {
            markers.push({ markerText: m.t, leading: !!m.lead, super: true, targetHref: m.href });
            index.push(group);
        }
    });
    return { groups, markers, index };
}
const locate = (rows: Array<string | [string, Mark[]]>, id = SECTION) => {
    const { groups, markers, index } = section(rows);
    return findNoteTail(groups, markers, index, id);
};
const ref = (t: string | number, href = `#n${t}`): Mark => ({ t: String(t), href });
const head = (t: string | number, href = `#r${t}`): Mark => ({ t: String(t), lead: true, href });
const body = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `The harbor kept its own hours, part ${i + from}.`);

describe('findNoteTail', () => {
    it('cuts at the first entry that answers a reference in the text', () => {
        const tail = locate([
            ...body(3), ['The tide turned early.', [ref(1)]], ['No one remarked on it.', [ref(2)]], 'They sailed at dawn.',
            ['Harbor Records, 12.', [head(1)]], ['Ibid., 14.', [head(2)]],
        ]);
        expect(tail).toEqual({ start: 6, evidence: 'paired', pairs: 2 });
    });

    it('has no position floor: the notes may outnumber the text', () => {
        const refs = Array.from({ length: 9 }, (_, i) => ref(i + 1));
        const tail = locate([
            ['A short essay.', refs.slice(0, 5)], ['In two paragraphs.', refs.slice(5)],
            ...refs.map((r): [string, Mark[]] => [`Entry ${r.t}.`, [head(r.t)]]),
        ]);
        expect(tail?.start).toBe(2);
    });

    it('reaches over notes that run to several paragraphs or lost their marker', () => {
        const tail = locate([
            ...body(4), ['One.', [ref(1), ref(2)]], ['Two.', [ref(3), ref(4)]],
            ['A long note opens.', [head(1)]], 'It goes on.', 'And on, quoting verse.', 'And closes.',
            'A note whose number was not captured.', ['Third.', [head(3)]], ['Fourth.', [head(4)]], 'Its last paragraph.',
        ]);
        expect(tail).toMatchObject({ start: 6, evidence: 'paired' });
    });

    it('recognizes links that spell out the section\'s own file name', () => {
        const own = (id: string) => `../Text/chapter%5F3.xhtml#${id}`;
        const tail = locate([
            ...body(2), ['Cited.', [ref(1, own('n1'))]], ...body(2, 2), ['Source.', [head(1, own('r1'))]],
        ]);
        expect(tail).toMatchObject({ start: 5, evidence: 'paired' });
    });

    it('takes in the heading above the entries', () => {
        for (const heading of ['Notes', 'NOTES.', 'Endnotes', 'Chapter 3: Notes', 'Notes to Chapter 3', '注释', 'Anmerkungen']) {
            const tail = locate([...body(3), ['Cited.', [ref(1)]], heading, ['Source.', [head(1)]]]);
            expect(tail?.start, heading).toBe(4);
        }
        expect(locate([...body(3), ['Cited.', [ref(1)]], 'She made a note', ['Source.', [head(1)]]])?.start).toBe(5);
    });

    it('starts at entry 1 even when the first references were never captured', () => {
        const tail = locate([
            ...body(4), ['Later text.', [ref(3)]], ['First.', [head(1)]], ['Second.', [head(2)]], ['Third.', [head(3)]],
        ]);
        expect(tail?.start).toBe(5);
    });

    it('prefers entries that link back over a numbered list in the text', () => {
        const tail = locate([
            ['We aim for two things.', [ref(1)]], '1. To begin.', '2. To finish.', ...body(3), ['On beginnings.', [head(1)]],
        ]);
        expect(tail).toMatchObject({ start: 6, evidence: 'paired' });
    });

    describe('entries whose number is still in the text', () => {
        /** One paragraph per reference: notes are cited from all over a chapter. */
        const citing = (n: number, mark: (t: number) => Mark = ref): Array<[string, Mark[]]> =>
            Array.from({ length: n }, (_, i) => [`Paragraph ${i} was discussed at length.`, [mark(i + 1)]]);

        it('answers linked references with the LAST matching list, not the study questions before it', () => {
            const tail = locate([
                ...body(3), ...citing(3), 'Review questions', '1. What is a harbor?', '2. Who keeps it?', '3. Why?',
                '1 Harbor Records, 12.', '2 Ibid., 14.', '3 Ibid., 15.',
            ]);
            expect(tail).toMatchObject({ start: 10, evidence: 'paired' });
        });

        it('ignores an entry that counts ahead because a note lost its number', () => {
            const tail = locate([
                ...body(3), ...citing(4), '1. What?', '2. Who?', '3. Why?', '4. When?', ...body(2),
                '1 Records, 12.', '2 Ibid.', 'It is a long note.', '3 Ibid.', '4The number ran into the text.',
            ]);
            expect(tail?.start).toBe(13);
        });

        it('keeps counting past references that extraction missed', () => {
            const entries = Array.from({ length: 12 }, (_, i) => `${i + 1}. Records, ${i + 40}.`);
            expect(locate([...body(4), ...citing(3), ...entries])).toMatchObject({ start: 7, pairs: 3 });
        });

        it('reads "7 Peter Lowe" as note 7 but "1 Cor. 3:2" as a book of the Bible', () => {
            const people = locate([...body(3), ...citing(3), '1 Cora Hale, Letters.', '2 Peter Lowe, Maps.', '3 John Ames, Tides.']);
            expect(people?.start).toBe(6);
            expect(findNumberedTail([...body(8), '1 Cor. 3:2 (1990).', '2 Tim. 1:9 (1991).'].map(grouped))).toBe(-1);
        });

        it('without links on either side, needs entries that answer most references and name sources', () => {
            const plain = (t: number): Mark => ({ t: String(t) });
            const sources = ['1. Hale, Letters (1931).', '2. Ibid.', '3. Lowe, vol. 2.', '4. Ibid.'];
            expect(locate([...body(3), ...citing(4, plain), ...sources])).toMatchObject({ start: 7, evidence: 'paired', pairs: 4 });
            // The first four of eighteen notes printed at the back of the book.
            expect(locate([...body(3), ...citing(18, plain), ...sources])).toBeNull();
            expect(locate([...body(3), ...citing(4, plain), '1. How so?', '2. Why?', '3. When?', '4. Where?'])).toBeNull();
            expect(locate([...body(3), ...citing(4, plain), '1. Read Psalm 22:1 aloud.', '2. Pray.', '3. Rest.', '4. Return.'])).toBeNull();
        });
    });

    describe('regression: text after the notes is never skipped with them', () => {
        const note = (n: number): [string, Mark[]] => [`Harbor Records, ${n}.`, [head(n)]];
        const cited: Array<string | [string, Mark[]]> = [...body(6), ['Cited.', [ref(1)]], ['Again.', [ref(2)]]];

        it('a new part of the chapter follows', () => {
            expect(locate([...cited, note(1), note(2)])?.start).toBe(8);
            expect(locate([...cited, note(1), note(2), 'Response', ...body(2)])).toBeNull();
            expect(locate([...cited, note(1), note(2), 'The tide returned that evening, and with it the boats.'])).toBeNull();
            // Even where earlier notes run long enough to make room for it.
            expect(locate([...cited, note(1), ...body(3), note(2), 'Study Questions', 'What did they see?'])).toBeNull();
        });

        it('the last note may run as long as the longest one above it', () => {
            expect(locate([...cited, note(1), 'Its second paragraph runs on, 12.', note(2), 'So does this one, 14.'])?.start).toBe(8);
        });

        it('the page’s own box for its notes says what belongs to the last one', () => {
            const { groups, markers, index } = section([...cited, note(1), note(2), 'It goes on to say where the boats were kept.']);
            const boxed = (inside: (i: number) => boolean) => findNoteTail(
                groups.map((g, i) => ({ ...g, rootCfi: `epubcfi(/6/8!/4/${inside(i) ? 4 : 2}/${2 * i + 2},,)` })), markers, index, SECTION,
            );
            expect(boxed((i) => i >= 8)).toMatchObject({ start: 8, evidence: 'paired' });
            expect(boxed((i) => i === 8 || i === 9)).toBeNull();
            expect(boxed(() => false)).toBeNull();
        });

        it('a link back to the text is no new part', () => {
            for (const line of ['Return to chapter 3', 'Back to text', '← Back', 'Return', '↩︎', '***']) {
                expect(locate([...cited, note(1), note(2), line])?.start, line).toBe(8);
            }
            expect(locate([...cited, note(1), note(2), 'Back in the village, nobody spoke.'])).toBeNull();
        });

        it('text in any script counts as text', () => {
            const samples = ['港口有自己的钟点。船在黎明时起航。', '港には独自の時間があった。', '항구에는 저마다의 시간이 있었다.', 'Гавань жила по своим часам.', 'Το λιμάνι είχε τις δικές του ώρες.', 'לנמל היו שעות משלו.', 'كان للميناء ساعاته الخاصة.'];
            for (const text of samples) {
                const prose = Array<string>(12).fill(text);
                expect(locate([text, [text, [ref(1)]], text, [text, [head(1)]], ...prose]), text).toBeNull();
                expect(locate([...prose, [text, [ref(1)]], [text, [head(1)]]])?.start, text).toBe(13);
            }
        });

        it('a new part may carry a number, unlike the last line of a note', () => {
            const box = (rows: Array<string | [string, Mark[]]>) => {
                const { groups, markers, index } = section([...cited, note(1), note(2), ...rows]);
                const boxed = groups.map((g, i) => ({ ...g, rootCfi: `epubcfi(/6/8!/4/${i >= 8 ? 4 : 2}/${2 * i + 2},,)` }));
                return findNoteTail(boxed, markers, index, SECTION);
            };
            for (const heading of ['Appendix 1', 'Part 2', 'Week 3: Letting Go', '7', 'For Further Thought (15 minutes)']) {
                expect(box([heading, ...body(3)]), heading).toBeNull();
            }
            for (const line of ['Ibid., 33.', 'Luke 3:16', 'Lowe, Maps, 12', 'See Part 2']) {
                expect(box([line, 'It goes on to say where the boats were kept.'])?.start, line).toBe(8);
            }
        });

        it('text between two blocks of notes stays, and so do the notes above it', () => {
            const notes = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => note(from + i));
            const refs = Array.from({ length: 20 }, (_, i): [string, Mark[]] => [`Paragraph ${i}.`, [ref(i + 1)]]);
            const paragraph = 'The wells failed one after another that summer, and the harbor filled with boats that had nowhere left to go.';
            expect(locate([...refs, ...notes(1, 10), 'The Drought', ...Array<string>(12).fill(paragraph), ...notes(11, 20)])?.start).toBe(43);
            // A paragraph that refers to a later note is not part of the note above it.
            expect(locate([...refs.slice(0, 12), ...notes(1, 12), 'The wells failed.', ['And the river.', [ref(13)]], note(13)])?.start).toBe(26);
            // One that repeats a reference made above, inside a note, is.
            const seeNine: [string, Mark[]] = ['Its second paragraph points to another note.', [ref(9)]];
            expect(locate([...refs, ...notes(1, 5), seeNine, ...notes(6, 20)])?.start).toBe(20);
            // Headings among the notes, and notes in several paragraphs, are neither.
            expect(locate([...refs, ...notes(1, 10), 'Chapter Two', ...notes(11, 14), 'A second paragraph.', 'And a third.', ...notes(15, 20)])?.start).toBe(20);
        });
    });

    it('regression: a label used again is answered by the entry its link names', () => {
        const at = (i: number, id = '') => `epubcfi(/6/8!/4/${2 * i + 2}${id && `[${id}]`},,)`;
        const rows: Array<string | [string, Mark[]]> = [...body(6),
            ['One.', [ref('*', '#a')]], ['Two.', [ref('*', '#b')]], ['Three.', [ref('*', '#c')]],
            ['First.', [head('*', '#x')]], ['Second.', [head('*', '#y')]], ['Third.', [head('*', '#z')]]];
        const { groups, markers, index } = section(rows);
        const ids = ['a', 'b', 'c'];
        const placed = groups.map((g, i) => ({ ...g, rootCfi: at(i, ids[i - 9]) }));
        expect(findNoteTail(placed, markers, index, SECTION)).toEqual({ start: 9, evidence: 'paired', pairs: 3 });
        // Where the places are not known, as many entries as references answer them in order.
        expect(locate(rows)).toEqual({ start: 9, evidence: 'paired', pairs: 3 });
    });

    it('regression: an edition number raised inside a note does not take the next note’s place', () => {
        const tail = locate([
            ...body(4), ['Cited.', [ref(1)]], ['Again.', [ref(2)]], ['And again.', [ref(3)]],
            ['Hale, Letters, in Works, 7:122.', [head(1), { t: '2' }]], ['Lowe, Maps, 14.', [head(2)]], ['Ames, Tides, 9.', [head(3)]],
        ]);
        expect(tail).toMatchObject({ start: 7, pairs: 3 });
    });

    describe('regression: links that navigate are not references', () => {
        const row = (n: number): [string, Mark[]] => ['Go to', Array.from({ length: n }, (_, i) => ref(i + 1, `#c${i + 1}`))];

        it('a row of chapter numbers does not make the chapters its notes', () => {
            const chapters = Array.from({ length: 12 }, (_, i): Array<string | [string, Mark[]]> => [['The Harbor', [head(i + 1, '#top')]], ...body(4)]).flat();
            expect(locate([row(12), ...chapters])).toBeNull();
            const verses = Array.from({ length: 12 }, () => Array.from({ length: 12 }, (_, i) => `${i + 1} Verse text.`)).flat();
            expect(locate([row(12), ...verses])).toBeNull();
        });

        it('a passage whose verse numbers lead to the commentary below it', () => {
            const comments = Array.from({ length: 8 }, (_, i): [string, Mark[]] => [`On this verse, part ${i}.`, [head(i + 1)]]);
            expect(locate([row(8), ...comments])).toBeNull();
        });

        it('a road map of numbered sections, or one step pointing to another', () => {
            const plan: Array<[string, Mark[]]> = [['Section reviews.', [ref(2)]], ['Section concludes.', [ref(3)]]];
            expect(locate([...plan, ...body(3), '2 Earlier Work', ...body(4), '3 Conclusion', ...body(3)])).toBeNull();
            expect(locate([['Rinse as in step', [ref(3)]], '1. Soak.', '2. Drain.', '3. Rinse well.'])).toBeNull();
        });

        it('a link known to land elsewhere is not answered by a paragraph with the same number', () => {
            const { groups, markers, index } = section([
                ['Chapter opens with a list.', [ref(1, '#c1')]], ['And goes on.', [ref(2, '#c2')]], 'CHAPTER 1', ...body(3), 'CHAPTER 2', ...body(3),
                '1. Hale, Letters (1931).', '2. Lowe, Maps (1940).',
            ]);
            const at = (id: string, i: number) => `epubcfi(/6/8!/4/${2 * i + 2}[${id}],,)`;
            const placed = groups.map((g, i) => ({ ...g, rootCfi: at(i === 2 ? 'c1' : i === 6 ? 'c2' : `p${i}`, i) }));
            expect(findNoteTail(placed, markers, index, SECTION)).toBeNull();
            const answered = groups.map((g, i) => ({ ...g, rootCfi: at(i === 10 ? 'c1' : i === 11 ? 'c2' : `p${i}`, i) }));
            expect(findNoteTail(answered, markers, index, SECTION)?.start).toBe(10);
        });

        it('answers linked to their questions', () => {
            const qa = (href: string) => Array.from({ length: 6 }, (_, i): [string, Mark[]] => ['Harbor lights?', [head(i + 1, `#${href}${i}`)]]);
            expect(locate([...qa('a'), 'Answers', ...qa('q')])).toBeNull();
        });
    });

    describe('regression: numbered paragraphs that refer forward to one another are not notes', () => {
        const rules = (cited: Record<number, number>, count = 60): Array<string | [string, Mark[]]> =>
            Array.from({ length: count }, (_, i): string | [string, Mark[]] => {
                const text = `${i + 1}. The council shall keep the harbor in good order at all times.`;
                return cited[i + 1] ? [text, [ref(cited[i + 1], `#p${cited[i + 1]}`)]] : text;
            });

        it('leaves a code of rules whole, however many of them point forward', () => {
            expect(locate(rules({ 3: 20, 10: 31, 18: 44 }))).toBeNull();
            expect(locate(rules({ 3: 20, 5: 22, 8: 25, 10: 31, 14: 38, 18: 44, 30: 2 }))).toBeNull();
        });

        it('also where the rule before the first one cited has a list or a heading of its own', () => {
            const code = rules({ 3: 20, 10: 31, 18: 44 });
            for (const between of [['(a) lamps;', '(b) ropes;', '(c) buoys;', '(d) nets;', '(e) oars'], ['(1) lamps;', '(2) ropes;', '(3) buoys;', '(4) nets;', '(5) oars'], ['Chapter Two', 'Of the Quays', 'Adopted in Winter', 'With Changes']]) {
                expect(locate([...code.slice(0, 19), ...between, ...code.slice(19)]), between[0]).toBeNull();
            }
        });

        it('also below a table of contents or a list of questions with their numbers', () => {
            for (const line of ['The Lamps', 'The Lamps . . . . .', 'The lamps,', 'Who lit the lamps?', 'The Quay \u2013']) {
                const contents = Array.from({ length: 8 }, (_, i): [string, Mark[]] => [line, [ref(3 + 7 * i, `#p${3 + 7 * i}`)]]);
                expect(locate(['Contents', ...contents, ...rules({})]), line).toBeNull();
            }
        });

        it('also below lines or an introduction that point to them in any other form', () => {
            const at = [2, 9, 17, 30];
            const link = (n: number) => ref(n, `#p${n}`);
            const long = 'Of the lamps on the quay, the oil they burn, the keeper who lights them and the hours at which it is done';
            for (const [name, opening] of Object.entries({
                'full stops': at.map((n): [string, Mark[]] => ['Of the Lamps.', [link(n)]]),
                'brackets': at.map((n): [string, Mark[]] => ['Of the Lamps ().', [link(n)]]),
                'a line above each': at.flatMap((n): Array<string | [string, Mark[]]> => ['Chapter One', ['Of the Lamps', [link(n)]]]),
                'long lines': at.map((n): [string, Mark[]] => [long, [link(n)]]),
                'prose': at.map((n): [string, Mark[]] => ['The council first turns to the lamps, and then to those who keep them ().', [link(n)]]),
            })) {
                expect(locate([...opening, ...rules({}, 45)]), name).toBeNull();
            }
        });

        it('still finds notes that take up most of a section, if they have a heading or name sources', () => {
            const text = [1, 2, 3, 4].map((n): [string, Mark[]] => [`The harbor kept its own hours, part ${n}.`, [ref(n)]]);
            const entries = (entry: (n: number) => string) => [1, 2, 3, 4].flatMap((n) => [`${n}. ${entry(n)}`, 'It goes on.']);
            expect(locate([...text, 'Notes', ...entries(() => 'A lamp of the older kind.')])?.start).toBe(4);
            expect(locate([...text, ...entries((n) => `Harbor Records, vol. ${n}, 1${n}2.`)])?.start).toBe(4);
        });

        it('still finds the notes below numbered paragraphs, which count from 1 again', () => {
            const tail = locate([
                ...rules({ 3: 1, 10: 2, 18: 3, 22: 4 }, 24),
                ...[1, 2, 3, 4].map((n) => `${n}. Harbor Records, vol. ${n}, 1${n}2.`),
            ]);
            expect(tail).toMatchObject({ start: 24, evidence: 'paired' });
        });
    });

    describe('a bibliography', () => {
        const sources = ['Primary Sources', 'Hale, Cora. Letters. Boston: Quay Press, 1931.', 'Lowe, Peter. Maps. London, 1940.', 'Ames, John. Tides. 2 vols.'];

        it('is part of the tail when it stands directly above the notes, or closes the section itself', () => {
            const cited: Array<string | [string, Mark[]]> = [...body(5), ['Cited.', [ref(1)]]];
            expect(locate([...cited, 'Select Bibliography', ...sources, ['Records, 12.', [head(1)]]])).toMatchObject({ start: 6, evidence: 'paired' });
            expect(locate([...body(6), 'Recommended Resources', ...sources])).toEqual({ start: 6, evidence: 'bibliography', pairs: 0 });
        });

        it('does not take in text that follows the list or only carries its name', () => {
            const cited: Array<string | [string, Mark[]]> = [...body(5), ['Cited.', [ref(1)]]];
            const hymn = ['A passage to learn by heart this week.', 'The harbor lamp is burning still.', 'It burns for those at sea tonight.'];
            expect(locate([...cited, 'Bibliography', ...sources, ...hymn, ['Records, 12.', [head(1)]]])?.start).toBe(14);
            expect(locate([...body(3), 'Sources', ...body(6)])).toBeNull();
        });

        it('regression: is made of sources, not of sentences that name a year', () => {
            const history = ['In 1874 the company owned eleven mines and a railway.', 'By 1880 it owned the town, the school and the press.', 'The strike of 1892 ended all that within a single winter.'];
            for (const heading of ['Sources', 'Resources', 'Reading', 'Bibliography']) {
                expect(locate([...body(6), heading, ...history]), heading).toBeNull();
            }
            expect(locate([...body(6), 'Sources', ...sources, 'She closed the book and went down to the water again.'])).toBeNull();
            expect(locate([...body(6), 'Sources', ...sources, ...sources, 'Zell, Ada. “Lamps at Night.” Harbor Quarterly: 41-42.'])?.start).toBe(6);
        });

        it('regression: ends where another part begins', () => {
            const parts = [
                ['About the Author', 'Cora Hale lives in Boston with two dogs. Visit her at www.corahale.com.'],
                ['Acknowledgments', 'This book would not exist without the harbor crew. Boston, 2014.'],
                ['后记', '这本书写于海边，献给所有的水手和他们的家人，愿他们平安归来。波士顿，2014年。'],
            ];
            for (const [heading, text] of parts) {
                expect(locate([...body(6), 'Bibliography', ...sources, ...sources, heading, text]), heading).toBeNull();
            }
            expect(locate([...body(6), 'Bibliography', ...sources, 'Online', 'Zell, Ada. Lamps. www.lamps.org.'])?.start).toBe(6);
        });

        it('regression: people and events with their dates are not sources', () => {
            const lives = ['Cora Hale (1820–1890) kept the harbor books for forty years.', 'On May 3, 1931, Peter Lowe rang the bell for the last time.', 'John Ames (1844–1901) built the first lamp on the north wall.'];
            const people = ['黑尔（1820–1890）管理港口账簿四十年，从未离开过小镇。', '洛，1931年，最后一次敲响了那座钟，然后回到了山里。', '艾姆斯（1844–1901）在北墙上建造了第一盏灯，照亮归途。'];
            for (const list of [lives, people]) {
                expect(locate([...body(6), 'Sources', ...list])).toBeNull();
                expect(findNumberedTail([...body(6), ...list.map((t, i) => `${i + 1}. ${t}`)].map(grouped))).toBe(-1);
            }
        });

        it('leaves out the paragraphs that introduce it', () => {
            const intro = ['The literature on harbors is larger than any reader needs.', 'What follows is what I kept within reach while writing.'];
            expect(locate([...body(6), 'Bibliography', ...intro, ...sources])).toMatchObject({ start: 9, evidence: 'bibliography' });
        });
    });

    describe('regression: scripture is never mistaken for notes', () => {
        const verse = (n: number): [string, Mark[]] => [`Verse text number ${n}.`, [{ t: String(n), lead: true }]];

        it('keeps a closing chapter whose verse numbers match a few cross-references', () => {
            const rows: Array<string | [string, Mark[]]> = [];
            for (let chapter = 0; chapter < 4; chapter++) {
                rows.push(`Chapter ${chapter}`);
                for (let v = 1; v <= 20; v++) rows.push(verse(v));
            }
            rows[9] = ['As it is written.', [ref(17), ref(3)]];
            expect(locate(rows)).toBeNull();
        });

        it('keeps verses whose numbers link to a separate notes file', () => {
            const rows = Array.from({ length: 20 }, (_, i): [string, Mark[]] =>
                [`Verse ${i}.`, [head(i + 1, `study_notes.xhtml#v${i + 1}`)]]);
            expect(locate(rows)).toBeNull();
        });

        it('keeps a section whose every verse opens with a link inside it', () => {
            expect(locate(Array.from({ length: 20 }, (_, i): [string, Mark[]] => [`Verse ${i}.`, [head(i + 1)]]))).toBeNull();
        });
    });

    it('does not silence text that follows notes placed mid-section', () => {
        expect(locate([['Cited.', [ref(1)]], ['Source.', [head(1)]], ...body(12)])).toBeNull();
    });

    it('accepts a notes heading over citing entries nothing refers to', () => {
        const entries = ['1. Hale, Letters, 12.', '2. See Lowe.', '3. On hours.'];
        expect(locate([...body(6), 'Endnotes', ...entries, 'Return to chapter'])).toEqual({ start: 6, evidence: 'heading', pairs: 0 });
        expect(locate([...body(6), 'Endnotes', ...entries, 'Afterword', ...body(2)])).toBeNull();
        expect(locate([...body(6), 'Notes', 'The committee met twice.', 'It adjourned.'])).toBeNull();
    });

    it('takes a whole notes chapter, whose numbering restarts for every chapter', () => {
        const rows = ['Notes', 'Chapter 1', '1. Hale, 12.', '2. Ibid.', '3. C.', 'Chapter 2', '1. Lowe, 1940.', '2. E.', 'Chapter 3', '1. F.', '2. Ibid.'];
        expect(locate(rows)).toMatchObject({ start: 0, evidence: 'heading' });
        // Its numbers link back into the chapters.
        const linked = rows.map((row): string | [string, Mark[]] => {
            const m = /^(\d)\. (.*)/.exec(row);
            return m ? [m[2], [head(m[1], `chapter_${m[1]}.xhtml#r${m[1]}`)]] : row;
        });
        expect(locate(linked)).toMatchObject({ start: 0, evidence: 'heading' });
        // Its numbers stand on lines of their own.
        const apart = rows.flatMap(row => /^\d\. /.test(row) ? [row.slice(0, 2), row.slice(3)] : [row]);
        expect(locate(apart)).toMatchObject({ start: 0, evidence: 'heading' });
    });

    it('regression: text after the notes of a notes chapter is not skipped with them', () => {
        const notes = Array.from({ length: 10 }, (_, i) => `${i + 1}. Hale, Letters, ${i + 12}.`);
        expect(locate(['Notes', ...notes])?.start).toBe(0);
        for (const heading of ['Acknowledgments', 'About the Author', 'A Conversation with the Author', 'Nachwort']) {
            expect(locate(['Notes', ...notes, heading, ...body(4)]), heading).toBeNull();
        }
    });

    it('regression: an essay written as numbered notes is text', () => {
        const years = Array.from({ length: 12 }, (_, i) => `${i + 1}. In ${1950 + i} the boats came back late, as shown on p. 4.`);
        expect(locate(['Notes', ...years])).toBeNull();
        const verses = Array.from({ length: 10 }, (_, i) => `${i + 1}. Read Mark ${i + 1}:3 aloud, then wait until 7:30 for the horn.`);
        for (const heading of ['Notes for Leaders', 'Notes to Self', 'Notes on First John']) {
            expect(locate([heading, ...verses]), heading).toBeNull();
        }
        expect(locate(['Notes on Harbors', ...Array.from({ length: 30 }, (_, i) => `${i + 1}. A harbor is a promise.`)])).toBeNull();
        expect(locate(['Notes for a Voyage', ...Array.from({ length: 20 }, (_, i) => `${i + 1} March. We sailed at dawn.`)])).toBeNull();
    });

    it('falls back to an unbroken run of back-links in the second half', () => {
        const rows = [...body(6), ['A.', [head('*')]], ['B.', [head('†')]]] as Array<string | [string, Mark[]]>;
        expect(locate(rows)).toEqual({ start: 6, evidence: 'linked-run', pairs: 0 });
    });

    it('stays fast on hostile text', () => {
        const started = performance.now();
        for (const text of [' '.repeat(50_000), `chapter 1${' '.repeat(3000)}x`, '1'.repeat(50_000), `Notes ${'- '.repeat(20_000)}`, ', '.repeat(30_000)]) {
            locate([...body(6), text, text]);
            findNumberedTail([grouped(text), grouped(text)]);
            hasNoteTraces([grouped(text)], [], SECTION);
        }
        expect(performance.now() - started).toBeLessThan(2000);
    });

    it('stays fast on a section with thousands of notes', () => {
        const refs = Array.from({ length: 4000 }, (_, i): [string, Mark[]] => [`Paragraph ${i}.`, [ref(i + 1)]]);
        const notes = refs.map((_, i): [string, Mark[]] => [`Entry ${i}.`, [head(i + 1)]]);
        const started = performance.now();
        expect(locate([...refs, ...notes])?.start).toBe(4000);
        expect(performance.now() - started).toBeLessThan(2000);
    });
});

describe('regression: a notes chapter divided by "Notes to …" subheadings is skipped whole', () => {
    const entries = [
        'Hale, The Coast (Boston: Quay Press, 1931), 12.',
        'Lowe, Tides (London: Mast, 1940), 4.',
    ].map((text, i): [string, Mark[]] => [text, [head(i + 1, `chapter_1.xhtml#r${i}`)]]);

    it('starts at the heading that opens the section, not at the last subheading', () => {
        const rows = ['Notes', 'Notes to Chapter 1', ...entries, 'Notes to Chapter 2', ...entries];
        expect(locate(rows)).toMatchObject({ start: 0, evidence: 'heading' });
    });

    it('does so when the first subheading is the only opening heading', () => {
        const rows = ['Notes to Chapter 1', ...entries, 'Notes to Chapter 2', ...entries];
        expect(locate(rows)).toMatchObject({ start: 0, evidence: 'heading' });
    });

    it('leaves an essay titled "Notes on …" to be read above its own notes', () => {
        const essay = ['Cited in passing, Hale (1931).', 'And again, Lowe (1940).'].map((t, i) => `${i + 1}. ${t}`);
        const rows = ['Notes on Harbors', ...essay, 'Notes to Chapter 2', ...entries];
        expect(locate(rows)?.start).toBe(3);
    });
});

describe('regression: a decimal that opens a paragraph is not a note number', () => {
    it('does not continue the notes into a paragraph opening "3.5 million"', () => {
        const rows: Array<string | [string, Mark[]]> = [
            ...body(6), ['Cited.', [ref(1)]], ['Again.', [ref(2)]],
            ['Harbor Records, 1.', [head(1)]], ['Harbor Records, 2.', [head(2)]],
            '3.5 million people lived on the coast by then',
        ];
        expect(locate(rows)).toBeNull();
    });

    it('does not read section numbers as a closing list of sources', () => {
        const rows = [...body(7), '1.5 million boats sailed, by one count (Hale, 1931)', '2.5 million returned (Lowe, 1940)'];
        expect(findNumberedTail(rows.map(grouped))).toBe(-1);
    });
});

describe('findNumberedTail', () => {
    const at = (rows: string[]) => findNumberedTail(rows.map(grouped));

    it('finds a closing run in the bracketed style, or one that cites', () => {
        expect(at([...body(7), '[1] Smith, A Source.', '[2] Jones, Another.'])).toBe(7);
        expect(at([...body(7), '1. Smith, A Source (1998).', '2. Jones, Another, 45.'])).toBe(7);
    });

    it('rejects questions, steps, contents pages, early runs and lone entries', () => {
        expect(at([...body(7), '1) What does Psalm 22:1 ask?', '2) Which hope is offered?'])).toBe(-1);
        expect(at([...body(7), '1. Read the letter aloud.', '2. Mark each command.'])).toBe(-1);
        expect(at([...body(7), '10 The Long Way Home', '11 The Short Way Back'])).toBe(-1);
        expect(at([...body(7), '1. See Romans 3:2, 4.', '2. So he argues in 5:1.'])).toBe(-1);
        expect(at([...body(7), '1. Hale (1931).', '2. Lowe (1940).', 'The tide went out.'])).toBe(-1);
        expect(at(['[1] Early.', '[2] Early.', ...body(8)])).toBe(-1);
        expect(at([...body(9), '[1] Lone citation.'])).toBe(-1);
    });
});

describe('hasNoteTraces', () => {
    const traces = (rows: Array<string | [string, Mark[]]>) => {
        const { groups, markers } = section(rows);
        return hasNoteTraces(groups, markers, SECTION);
    };

    it('is false for plain narrative, whatever is linked elsewhere', () => {
        expect(traces([...body(12), '* * *'])).toBe(false);
        expect(traces([...body(6), ['Cited at the back.', [ref(4, 'endnotes.xhtml#n4')]], ...body(6)])).toBe(false);
    });

    it('is true for anything a reference block could be made of', () => {
        expect(traces([...body(8), ['Unexplained.', [{ t: '3' }]]])).toBe(true);
        expect(traces([['Opens with a link.', [head(1)]], ...body(8)])).toBe(true);
        for (const heading of ['For Further Reading', 'Suggestions for Further Reading', 'Bibliographie', '参考文献', 'Notes de bas de page']) {
            expect(traces([...body(8), heading, ...body(4)]), heading).toBe(true);
        }
        expect(traces([...body(8), '*1 Hale says otherwise.'])).toBe(true);
        expect(traces([...body(8), 'Hale, Cora. Letters. Boston: Quay Press, 1931.'])).toBe(true);
        expect(traces([...body(8), 'Hale, Letters, 45.'])).toBe(true);
        expect(traces([...body(8), '1. First.', '2. Second.'])).toBe(true);
    });
});

describe('regression: numbered Chinese study questions are not references', () => {
    it('reads the fullwidth question mark', () => {
        const rows = (tail: string[]) => section([...body(6), ...tail]).groups;
        expect(findNumberedTail(rows([
            '1．《红楼梦》的作者是谁？', '2．《西游记》写于哪个朝代？', '3．你最喜欢《水浒传》中的哪个人物？',
        ]))).toBe(-1);
    });
});

describe('regression: note numbers in Chinese typography', () => {
    const zh = (n: number) => Array.from({ length: n }, (_, i) => `他沿着河岸慢慢地走，想起了第${i + 1}次来这里的情形。`);
    const entries = [
        '鲁迅：《呐喊》，北京：人民文学出版社，1979年，第12页。',
        '钱穆：《国史大纲》，北京：商务印书馆，1996年，第34页。',
        '陈寅恪：《柳如是别传》，上海：上海古籍出版社，1980年，第5页。',
    ];

    it.each([
        ['circled', ['①', '②', '③']],
        ['tortoise-shell brackets', ['〔1〕', '〔2〕', '〔3〕']],
        ['fullwidth brackets', ['［1］', '［2］', '［3］']],
        ['fullwidth parentheses and digits', ['（１）', '（２）', '（３）']],
        ['lenticular brackets', ['【1】', '【2】', '【3】']],
    ])('pairs superscripts with entries numbered in %s', (_style, labels) => {
        const tail = locate([
            ...zh(4),
            ...labels.map((t): [string, Mark[]] => ['这一点学者早有论述。', [{ t }]]),
            ...entries.map((e, i) => `${labels[i]}${e}`),
        ]);
        expect(tail).toEqual({ start: 7, evidence: 'paired', pairs: 3 });
    });

    it('matches a bare superscript with an entry numbered in another style', () => {
        const tail = locate([
            ...zh(4),
            ...[1, 2, 3].map((n): [string, Mark[]] => ['这一点学者早有论述。', [{ t: String(n) }]]),
            ...entries.map((e, i) => `${'①②③'[i]}${e}`),
        ]);
        expect(tail?.start).toBe(7);
    });

    it('finds a closing run nothing refers to', () => {
        const run = (labels: string[], texts = entries) => section([...zh(6), ...texts.map((e, i) => `${labels[i]}${e}`)]).groups;
        expect(findNumberedTail(run(['〔1〕', '〔2〕', '〔3〕']))).toBe(6);
        expect(findNumberedTail(run(['①', '②', '③']))).toBe(6);
        // Numbered points of the text itself stay.
        expect(findNumberedTail(run(['①', '②', '③'], ['先把水烧开。', '再把茶叶放进去。', '最后静置三分钟。']))).toBe(-1);
        expect(findNumberedTail(run(['【1】', '【2】', '【3】'], ['先把水烧开。', '再把茶叶放进去。', '最后静置三分钟。']))).toBe(-1);
    });
});

describe('regression: Chinese headings over notes and sources', () => {
    const text = Array.from({ length: 5 }, (_, i) => `他沿着河岸慢慢地走，想起了第${i + 1}次来这里的情形。`);

    it.each([
        '注　释', '註　釋', '尾 注', '本章注释', '本章註釋', '第三章 注释', '第12章註釋', '译注', '譯註', '译者注', '編者註',
        '原注', '校注', '注释与参考文献', '註釋及參考書目', '【注释】',
    ])('takes "%s" for the heading of the notes', (heading) => {
        expect(locate([...text, heading, '1. 见《史记·项羽本纪》。', '2. 见《汉书·高帝纪》。', '3. 同上，第15页。']))
            .toEqual({ start: 5, evidence: 'heading', pairs: 0 });
    });

    it.each([
        '参考书目', '參考書目', '引用书目', '引用文獻', '徵引書目', '主要参考文献', '本章参考文献', '参　考　文　献', '参考资料',
        '书目', '書目', '附录：参考文献', '附錄一 參考書目', '延伸閱讀', '资料来源',
    ])('takes "%s" for the heading of a bibliography', (heading) => {
        expect(locate([
            ...text, heading,
            '鲁迅：《呐喊》，北京：人民文学出版社，1979年第二版，平装本。',
            '钱穆：《国史大纲》修订本，北京：商务印书馆，1996年第三版。',
            '陈寅恪：《柳如是别传》，上海：上海古籍出版社，1980年第一版。',
        ])).toEqual({ start: 5, evidence: 'bibliography', pairs: 0 });
    });

    it.each(['注意', '注释的历史', '书目推荐的由来', '第三章 注定', '参考'])('leaves the title "%s" alone', (heading) => {
        expect(locate([...text, heading, '1. 见《史记·项羽本纪》。', '2. 见《汉书·高帝纪》。', '3. 同上，第15页。'])).toBeNull();
    });
});

describe('regression: a Chinese bibliography has short entries', () => {
    const text = Array.from({ length: 5 }, (_, i) => `他沿着河岸慢慢地走，想起了第${i + 1}次来这里的情形。`);
    const sources = [
        '鲁迅：《呐喊》，人民文学出版社，1979年。', '钱穆：《国史大纲》，商务印书馆，1996年。',
        '费孝通：《乡土中国》，三联书店，1985年。', '钱锺书：《谈艺录》，中华书局，1984年。',
    ];

    it('counts them, and passes over the subheadings', () => {
        expect(locate([...text, '参考文献', ...sources])).toEqual({ start: 5, evidence: 'bibliography', pairs: 0 });
        expect(locate([...text, '參考文獻', '一、专著', ...sources])?.start).toBe(5);
    });

    it('sees a short closing line that is no source', () => {
        expect(locate([...text, '参考文献', ...sources, '谨以此书献给我的父亲和母亲，愿他们安息。'])).toBeNull();
    });
});

describe('regression: numbered Chinese points about books are text', () => {
    const run = (tail: string[]) => findNumberedTail(section([...body(6), ...tail]).groups);

    it('keeps the points of an essay that names the books it discusses', () => {
        expect(run([
            '1．《红楼梦》写的是一个大家族由盛转衰的过程。', '2．《西游记》借神魔故事讽刺了当时的社会。', '3．《水浒传》歌颂了梁山好汉的反抗精神。',
        ])).toBe(-1);
        expect(run(['一是读原著。', '1、先读《三國演義》再看電視劇。', '2、把《論語》當作床頭書來讀。'])).toBe(-1);
    });

    it('still finds the entries that cite them', () => {
        expect(run(['1．參見《史記》卷七。', '2．司馬遷：《史記·項羽本紀》。', '3．见《汉书·高帝纪》。'])).toBe(6);
        expect(run(['1. 《论语·为政》', '2. 《孟子》，卷三', '3. 《红楼梦》第十二回'])).toBe(6);
    });
});

describe('regression: a Chinese part between two blocks of notes is text', () => {
    const paragraph = '那年冬天他回到了故乡，老屋还在，院子里的枣树却已经枯死了，邻居们站在门口看着他，谁也没有先开口说话，只有风从巷子的另一头吹过来。';

    it.each(['后记', '尾聲 二十年之後'])('keeps what stands under "%s"', (heading) => {
        const tail = locate([
            [paragraph, [ref(1)]], [paragraph, [ref(2)]], paragraph, [paragraph, [ref(3)]],
            ['见《史记》卷七。', [head(1)]], ['见《汉书》卷一。', [head(2)]],
            heading, paragraph,
            ['见《后汉书》卷三。', [head(3)]],
        ]);
        expect(tail?.start).toBe(8);
    });

    it('does not take a point ending in a remark on a title for a citation', () => {
        expect(findNumberedTail(section([...body(6), '1．他终于读完《论语》了。', '2．她从不谈《孟子》的。']).groups)).toBe(-1);
    });
});

describe('regression: Chinese sources without a book title in brackets', () => {
    const text = Array.from({ length: 6 }, (_, i) => `他沿着河岸慢慢地走，想起了第${i + 1}次来这里的情形。`);

    it('reads publishers, pages in Han numerals, article titles and 同上 as sources', () => {
        const run = (tail: string[]) => findNumberedTail(section([...text, ...tail]).groups);
        expect(run(['1．錢穆，國史大綱，臺灣商務印書館，民國六十三年。', '2．同上，頁一二。', '3．前揭書，頁三十五。'])).toBe(6);
        expect(run(['1. 余英時：〈反智論與中國政治傳統〉', '2. 同上书，第十二页。', '3. 参见本书第三章。'])).toBe(6);
        // The same words in running text cite nothing.
        expect(run(['1．他在書局裡工作了三年。', '2．她把那一頁撕了下來。', '3．兩人從此不再見面。'])).toBe(-1);
    });

    it('does not call a section free of notes when its closing lines cite', () => {
        const closing = (line: string) => hasNoteTraces(section([...text, line]).groups, [], SECTION);
        expect(closing('参见钱穆的国史大纲。')).toBe(true);
        expect(closing('錢穆，國史大綱，頁一二。')).toBe(true);
        expect(closing('魯迅，吶喊，人民文學出版社。')).toBe(true);
        expect(closing('她合上了書，再也沒有翻開那一頁。')).toBe(false);
    });
});

describe('regression: a Chinese link back to the text is no new part', () => {
    const zh = Array.from({ length: 4 }, (_, i) => `他沿着河岸慢慢地走，想起了第${i + 1}次来这里的情形。`);
    const rows = (last: string) => [
        ...zh, ['这一点早有论述。', [ref(1)]], ['另一点也是。', [ref(2)]],
        ['见《史记》卷七。', [head(1)]], ['见《汉书》卷一。', [head(2)]], last,
    ] satisfies Array<string | [string, Mark[]]>;

    it.each(['返回正文', '↑ 返回', '【返回目錄】', '点击返回顶部'])('%s', (last) => {
        expect(locate(rows(last))?.start).toBe(6);
    });

    it('any other closing line stays', () => {
        expect(locate(rows('返回故乡的路很长'))).toBeNull();
    });
});

describe('regression: a heading per chapter does not re-read every entry below it', () => {
    /** Pattern tests run on a notes chapter whose entries are prose, so that no heading is accepted. */
    function patternTests(chapters: number): number {
        const rows = Array.from({ length: chapters }, (_, c) => [
            `Notes to Chapter ${c + 1}`,
            ...Array.from({ length: 20 }, (_, i) => `${i + 1}. The keeper wrote it down and nobody believed him.`),
        ]).flat();
        const test = vi.spyOn(RegExp.prototype, 'test');
        try {
            expect(locate([...body(4), ...rows])).toBeNull();
            return test.mock.calls.length;
        } finally {
            test.mockRestore();
        }
    }

    it('grows with the section, not with headings times entries', () => {
        expect(patternTests(20)).toBeLessThan(patternTests(10) * 2.5);
    });
});

describe('regression: one label shared by many notes', () => {
    it('pairs each reference with the entry before its next use', () => {
        const rows = Array.from({ length: 300 }, (_, i): Array<string | [string, Mark[]]> => [
            [`Page ${i} of the text.`, [{ t: '*' }]], [`Hale, Quay Press, 19${10 + (i % 80)}.`, [{ t: '*', lead: true }]],
        ]).flat();
        // Notes under every paragraph are no block at the end of the section.
        expect(locate(rows)).toBeNull();
        const refs = Array.from({ length: 300 }, (_, i) => i);
        expect(locate([
            ...refs.map((i): [string, Mark[]] => [`Page ${i} of the text.`, [ref('*', `#n${i}`)]]),
            ...refs.map((i): [string, Mark[]] => [`Hale, ${i}.`, [head('*', `#r${i}`)]]),
        ])).toEqual({ start: 300, evidence: 'paired', pairs: 300 });
    });
});
