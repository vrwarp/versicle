/**
 * Reading-list ↔ library fuzzy mapping (GenAI feature module).
 *
 * Membership clamp (GG-5): every echoed pair must reference a real input
 * entry AND a real input book; hallucinated ids are dropped here so EVERY
 * consumer inherits the defense (SmartLinkDialog's own filter remains as
 * belt-and-braces).
 */
import { z } from 'zod';
import { GenAIInvalidResponseError } from '../errors';
import { SchemaType, type GenAIClient } from '../contract';
import { echoedIdResolver } from './echoedIds';

export interface UnmappedEntry {
  filename: string;
  title: string;
  author: string;
}

export interface UnmappedBook {
  bookId: string;
  title: string;
  author: string;
  sourceFilename?: string;
}

export interface LibraryMapping {
  readingListFilename: string;
  libraryBookId: string;
}

const responseZod = z.object({
  mappings: z
    .array(z.object({ readingListFilename: z.string(), libraryBookId: z.string() }))
    .optional(),
});

const responseSchema = {
  type: SchemaType.OBJECT,
  properties: {
    mappings: {
      type: SchemaType.ARRAY,
      items: {
        type: SchemaType.OBJECT,
        properties: {
          readingListFilename: { type: SchemaType.STRING },
          libraryBookId: { type: SchemaType.STRING },
        },
        required: ['readingListFilename', 'libraryBookId'],
      },
    },
  },
  required: ['mappings'],
};

const HAN_TEXT = /\p{Script=Han}/u;

/** The ways one Chinese book is written down, which a model told to be confident takes for different books. */
const HAN_NOTE = `Chinese titles and authors are the same when they differ only in Simplified and Traditional characters (三体 = 三體), in fullwidth and ASCII characters, in book-title marks (《活着》 = 活着), or when one is in pinyin (Liu Cixin = 刘慈欣).
`;

function buildPrompt(entries: UnmappedEntry[], books: UnmappedBook[]): string {
  const named = [...entries, ...books].map(({ title, author }) => title + author).join('');
  return `
You are a helpful assistant that maps orphan reading list entries to unmapped library books based on their titles and authors.

Here are the unmapped reading list entries:
${entries.map((e) => `- ID: ${e.filename}, Title: "${e.title}", Author: "${e.author}"`).join('\n')}

Here are the unmapped library books:
${books.map((b) => `- ID: ${b.bookId}, Title: "${b.title}", Author: "${b.author}", Filename: "${b.sourceFilename || 'N/A'}"`).join('\n')}

Find all pairs where the reading list entry matches the library book. Return a JSON object with a 'mappings' array containing the pairs.
Only include matches you are highly confident about.
${HAN_TEXT.test(named) ? HAN_NOTE : ''}`;
}

export function validateLibraryMappings(
  raw: unknown,
  entryIds: ReadonlySet<string>,
  bookIds: ReadonlySet<string>,
): LibraryMapping[] {
  const parsed = responseZod.safeParse(raw);
  if (!parsed.success) {
    throw new GenAIInvalidResponseError(
      'Library-mapping response failed schema validation',
      { issues: parsed.error.issues.slice(0, 5).map((i) => i.message) },
    );
  }
  // A missing `mappings` array means "no matches".
  const entryId = echoedIdResolver(entryIds);
  return (parsed.data.mappings ?? []).flatMap((m) => {
    const readingListFilename = entryId(m.readingListFilename);
    return readingListFilename !== undefined && bookIds.has(m.libraryBookId)
      ? [{ readingListFilename, libraryBookId: m.libraryBookId }]
      : [];
  });
}

export async function mapReadingListToLibrary(
  client: GenAIClient,
  unmappedEntries: UnmappedEntry[],
  unmappedBooks: UnmappedBook[],
): Promise<LibraryMapping[]> {
  const entryIds = new Set(unmappedEntries.map((e) => e.filename));
  const bookIds = new Set(unmappedBooks.map((b) => b.bookId));
  return client.generateStructured<LibraryMapping[]>({
    method: 'mapReadingListToLibrary',
    prompt: buildPrompt(unmappedEntries, unmappedBooks),
    responseSchema,
    validate: (raw) => validateLibraryMappings(raw, entryIds, bookIds),
    // User-initiated (SmartLinkDialog).
    context: { interactive: true },
  });
}
