import { describe, it, expect } from 'vitest';
import { exportReadingListToCSV, parseReadingListCSV } from './csv';
import type { ReadingListEntry } from '~types/user-data';

describe('CSV Util', () => {
    const entries: ReadingListEntry[] = [
        {
            filename: 'book1.epub',
            title: 'Book One',
            author: 'Author One',
            isbn: '1234567890',
            percentage: 0.5,
            lastUpdated: 1672531200000, // 2023-01-01
            status: 'currently-reading',
            rating: 4
        },
        {
            filename: 'book2.epub',
            title: 'Book Two, The Sequel',
            author: 'Author Two',
            percentage: 1.0,
            lastUpdated: 1672617600000, // 2023-01-02
            status: 'read'
        }
    ];

    it('exports correctly', () => {
        const csv = exportReadingListToCSV(entries);
        expect(csv).toContain('Book One');
        expect(csv).toContain('"Book Two, The Sequel"');
        expect(csv).toContain('book1.epub');
        expect(csv).toContain('0.5000');
    });

    it('imports correctly', () => {
        const csv = exportReadingListToCSV(entries);
        const imported = parseReadingListCSV(csv);

        expect(imported.length).toBe(2);
        expect(imported[0].title).toBe('Book One');
        expect(imported[1].title).toBe('Book Two, The Sequel');
        expect(imported[0].filename).toBe('book1.epub');
        expect(imported[0].percentage).toBeCloseTo(0.5);
        expect(imported[1].status).toBe('read');
    });

    it('imports Goodreads style CSV', () => {
        const gdCsv = `Title,Author,ISBN,My Rating,Average Rating,Publisher,Binding,Year Published,Original Publication Year,Date Read,Date Added,Bookshelves,Bookshelves with positions,Exclusive Shelf,My Review,Spoiler,Private Notes,Read Count,Owned Copies
"Ender's Game","Orson Scott Card","0812550706","5","4.30","Tor Science Fiction","Mass Market Paperback","1994","1985","2013/05/25","2013/05/20","read","read (#5)","read","","","","1","0"`;

        const imported = parseReadingListCSV(gdCsv);
        expect(imported.length).toBe(1);
        expect(imported[0].title).toBe("Ender's Game");
        expect(imported[0].author).toBe("Orson Scott Card");
        expect(imported[0].isbn).toBe("0812550706");
        expect(imported[0].status).toBe('read');
        expect(imported[0].percentage).toBe(1.0);
        // Filename should be generated from ISBN or title-author
        expect(imported[0].filename).toBe('isbn-0812550706');
    });

    describe('regression: non-Latin titles without ISBN or Filename stay distinct', () => {
        it('keeps three Chinese classics as three entries', () => {
            const csv = 'Title,Author,ISBN\n红楼梦,曹雪芹,\n西游记,吴承恩,\n水浒传,施耐庵,';
            const keys = parseReadingListCSV(csv).map((e) => e.filename);
            expect(new Set(keys).size).toBe(3);
        });

        it('keeps titles apart that share only an ASCII digit', () => {
            const csv = 'Title,Author\n活着1,余华\n家春1,巴金';
            const keys = parseReadingListCSV(csv).map((e) => e.filename);
            expect(new Set(keys).size).toBe(2);
        });

        it('leaves the key of a Latin title unchanged', () => {
            const [entry] = parseReadingListCSV('Title,Author\nJane Eyre,Charlotte Brontë');
            expect(entry.filename).toBe('jane_eyre_charlotte_bront_');
        });
    });

    describe('regression: a finish date survives a round trip in the local time zone', () => {
        it('exports and re-imports the same local calendar day', () => {
            // 23:30 local: the UTC date is already "tomorrow" west of Greenwich.
            const finished = new Date(2024, 0, 15, 23, 30).getTime();
            const csv = exportReadingListToCSV([
                { filename: 'a.epub', title: 'A', author: 'B', percentage: 1, lastUpdated: finished, status: 'read' },
            ]);
            expect(csv).toContain('2024-01-15');

            const [entry] = parseReadingListCSV(csv);
            const back = new Date(entry.lastUpdated);
            expect([back.getFullYear(), back.getMonth(), back.getDate()]).toEqual([2024, 0, 15]);
        });
    });

    describe('regression: Date Read is the finish date, not the last-read date', () => {
        it('exports finishedAt and reads it back, leaving lastUpdated out of it', () => {
            const finishedAt = new Date(2024, 0, 15, 12).getTime();
            const reopened = new Date(2025, 5, 1, 12).getTime();
            const csv = exportReadingListToCSV([
                { filename: 'a.epub', title: 'A', author: 'B', percentage: 0.02, lastUpdated: reopened, finishedAt, status: 'read' },
            ]);
            expect(csv).toContain('2024-01-15');
            expect(csv).not.toContain('2025-06-01');

            const [entry] = parseReadingListCSV(csv);
            const back = new Date(entry.finishedAt!);
            expect([back.getFullYear(), back.getMonth(), back.getDate()]).toEqual([2024, 0, 15]);
        });

        it('falls back to lastUpdated for a Read entry from before finish dates existed', () => {
            const csv = exportReadingListToCSV([
                { filename: 'a.epub', title: 'A', author: 'B', percentage: 1, lastUpdated: new Date(2023, 2, 3, 12).getTime(), status: 'read' },
            ]);
            expect(csv).toContain('2023-03-03');
        });

        it('keeps a Read row with no Date Read as finished, date unknown — and exports it without a date', () => {
            const [entry] = parseReadingListCSV('Title,Author,Exclusive Shelf,Date Read\nA,B,read,');
            expect(entry.status).toBe('read');
            expect(entry.finishedAt).toBe(0);

            const csv = exportReadingListToCSV([entry]);
            expect(csv.split('\n')[1]).toMatch(/,read,,/);
        });

        it('gives no finish date to a row that is not Read', () => {
            const [entry] = parseReadingListCSV('Title,Author,Exclusive Shelf,Date Read\nA,B,currently-reading,2024-01-15');
            expect(entry.finishedAt).toBeUndefined();
        });
    });

    describe('regression: unparseable numeric/date cells never produce NaN', () => {
        const header = 'Title,Author,ISBN,My Rating,Exclusive Shelf,Date Read,Filename,Percentage';

        it('falls back for an invalid percentage, date and rating', () => {
            const before = Date.now();
            const [entry] = parseReadingListCSV(`${header}\nT,A,,abc,read,not-a-date,f.epub,n/a`);

            expect(entry.percentage).toBe(1.0); // inferred from the "read" shelf
            expect(Number.isNaN(entry.lastUpdated)).toBe(false);
            expect(entry.lastUpdated).toBeGreaterThanOrEqual(before);
            expect(entry.rating).toBeUndefined();
        });

        it('infers 0 for an invalid percentage on a non-read shelf', () => {
            const [entry] = parseReadingListCSV(`${header}\nT,A,,,to-read,,f.epub,n/a`);
            expect(entry.percentage).toBe(0);
        });

        it('does not throw when exporting an entry with an invalid lastUpdated', () => {
            const csv = exportReadingListToCSV([{
                filename: 'f.epub', title: 'T', author: 'A', percentage: 1,
                lastUpdated: NaN, status: 'read'
            }]);
            expect(csv).toContain('f.epub');
        });
    });
});

describe('regression: Chinese titles opened in Excel', () => {
    it('leaves a plain English list without one', () => {
        expect(exportReadingListToCSV([{ filename: 'a.epub', title: 'Alice', author: 'Carroll', percentage: 0, lastUpdated: 0 }])).toMatch(/^Title,/);
    });

    it('writes a UTF-8 byte-order mark, and reads its own file back', () => {
        const csv = exportReadingListToCSV([{
            filename: 'hlm.epub', title: '红楼梦', author: '曹雪芹', percentage: 0.5,
            lastUpdated: 0, status: 'currently-reading'
        }]);
        expect(csv.charCodeAt(0)).toBe(0xfeff);
        expect(parseReadingListCSV(csv)[0]).toMatchObject({ title: '红楼梦', author: '曹雪芹' });
    });
});

describe('regression: a finish date re-saved by Chinese Excel', () => {
    it('reads 年月日 dates', () => {
        const [entry] = parseReadingListCSV('Title,Author,Exclusive Shelf,Date Read\n活着,余华,read,2024年3月5日');
        expect(entry.finishedAt).toBe(new Date(2024, 2, 5).getTime());
    });
});

describe('regression: a Latin title by different Chinese authors', () => {
    it('keeps two entries', () => {
        const [a, b] = parseReadingListCSV('Title,Author\nPython,张伟\nPython,王芳');
        expect(a.filename).not.toBe(b.filename);
    });
});

describe('regression: numbers typed with a Chinese input method', () => {
    it('reads full-width rating, percentage and date', () => {
        const [entry] = parseReadingListCSV(
            'Title,Author,My Rating,Percentage,Date Read\n活着,余华,５,５０％,２０２４－０３－０５');
        expect(entry).toMatchObject({ rating: 5, percentage: 0.5, lastUpdated: new Date(2024, 2, 5).getTime() });
    });
});

describe('regression: a CSV with Chinese column names', () => {
    it('keeps every row apart, with its rating and shelf', () => {
        const entries = parseReadingListCSV(
            '书名,作者,我的评分,状态,读完日期\n活着,余华,5,读过,2024年1月15日\n三体,刘慈欣,4,在读,\n围城,钱锺书,,想读,\n',
        );
        expect(entries.map((e) => [e.title, e.author, e.rating, e.status])).toEqual([
            ['活着', '余华', 5, 'read'],
            ['三体', '刘慈欣', 4, 'currently-reading'],
            ['围城', '钱锺书', undefined, 'to-read'],
        ]);
        expect(new Set(entries.map((e) => e.filename)).size).toBe(3);
        expect(entries[0].finishedAt).toBe(new Date(2024, 0, 15).getTime());
    });

    it('reads Traditional names, and prefers an exact English column', () => {
        const [entry] = parseReadingListCSV('書名,Title,作者\n別名,紅樓夢,曹雪芹\n');
        expect(entry).toMatchObject({ title: '紅樓夢', author: '曹雪芹' });
    });
});
