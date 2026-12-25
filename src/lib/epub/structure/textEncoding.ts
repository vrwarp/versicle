/**
 * The encoding of a book's files and of the names in its archive.
 *
 * Neither can be trusted to be UTF-8, or to be what the file declares: many
 * Chinese books are made from plain text files, and keep the text in GBK or
 * Big5 under a UTF-8 declaration, or under none. Every reader of an archive
 * decodes with {@link decodeText}, so that the package, the table of contents
 * and the pages all read the same.
 */

/** Names of the Chinese encodings that Windows software writes and `TextDecoder` does not know. */
const CHINESE_ALIASES: Record<string, string> = {
  cp936: 'gbk', ms936: 'gbk', 'windows-936': 'gbk', 'euc-cn': 'gbk',
  cp950: 'big5', ms950: 'big5', 'windows-950': 'big5',
};

/** The commonest characters of running text, in both scripts: together over a tenth of any of it. */
const COMMON_HAN = new Set('的一是不了在人有我他这這个個上们們来來到大为為子中你说說国國就那和要她出也里裡后後以会會');
/** How many characters it takes to go by {@link COMMON_HAN}, and the share of them that settles it. */
const RUNNING_TEXT = 40;
const COMMON_SHARE = 0.05;
/** The share of characters from the everyday part of an encoding which shows that a text of any length is in it. */
const EVERYDAY_SHARE = 0.9;

/** Whether a byte pair is among the everyday characters or the punctuation of the encoding. */
const EVERYDAY = {
  // The first level of GB 2312.
  gb18030: (lead: number, trail: number) => trail >= 0xa1 && ((lead >= 0xb0 && lead <= 0xd7) || (lead >= 0xa1 && lead <= 0xa3)),
  big5: (lead: number, trail: number) => lead >= 0xa1 && lead <= 0xc6 && (trail <= 0x7e || trail >= 0xa1) && trail >= 0x40,
};

/** The Chinese encoding of bytes that are not UTF-8, or undefined when they do not read as Chinese. */
function guessChineseEncoding(bytes: Uint8Array): 'gb18030' | 'big5' | undefined {
  let best: { encoding: 'gb18030' | 'big5'; score: number } | undefined;
  for (const encoding of ['gb18030', 'big5'] as const) {
    let pairs = 0;
    let everyday = 0;
    for (let i = 0; i < bytes.length; i++) {
      if (bytes[i] < 0x80) continue;
      pairs++;
      if (EVERYDAY[encoding](bytes[i], bytes[++i] ?? 0)) everyday++;
    }
    if (pairs < 2) return undefined;
    const score = everyday / pairs;
    // Rarer characters, such as traditional ones in GBK, are told by the words
    // around them; everyday ones without any such word are another language.
    const han = new TextDecoder(encoding).decode(bytes).match(/\p{Script=Han}/gu) ?? [];
    const common = han.filter((char) => COMMON_HAN.has(char)).length;
    const isLong = han.length >= RUNNING_TEXT;
    if (score < EVERYDAY_SHARE ? !isLong || common < han.length * COMMON_SHARE : isLong && common === 0) continue;
    if (score > (best?.score ?? 0)) best = { encoding, score };
  }
  return best?.encoding;
}

/** Where a file states its encoding: the XML declaration, a `<meta>`, or the first rule of a stylesheet. */
const DECLARATION = /(?:\b(?:encoding|charset)\s*=|@charset\b)\s*["']?([\w-]+)/i;

/**
 * Whether what reads as UTF-8 is a few words of GBK all the same: the two
 * characters of "table of contents" are also two sound UTF-8 letters. Text
 * that is UTF-8 has Chinese characters, of three bytes, or single accented
 * letters among plain ones.
 */
function isGbkLookalike(text: string, bytes: Uint8Array): boolean {
  if (/[\u0800-\uFFFC\u{10000}-\u{10FFFF}]/u.test(text)) return false;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] < 0x80) continue;
    const start = i;
    for (; bytes[i] >= 0x80; i += 2) if (!EVERYDAY.gb18030(bytes[i], bytes[i + 1] ?? 0)) return false;
    if (i - start < 4) return false;
  }
  return true;
}

/** UTF-16 by the byte order mark, or by a `<` that takes two bytes. */
function wideEncodingOf([first, second]: Uint8Array): string | undefined {
  if ((first === 0xff && second === 0xfe) || (first === 0x3c && second === 0)) return 'utf-16le';
  if ((first === 0xfe && second === 0xff) || (first === 0 && second === 0x3c)) return 'utf-16be';
  return undefined;
}

/**
 * The text of a file. Judged by its bytes, because JSZip's own decoder does not
 * say when they are no UTF-8: it swallows what follows, or makes up characters.
 * A file that is UTF-8, but for a few bad bytes, is read as such even if it
 * declares something else, since old declarations survive a conversion. Text
 * in another encoding has more bad characters than sound ones, unless it is
 * only a few words long.
 */
export function decodeText(bytes: Uint8Array): string {
  const wide = wideEncodingOf(bytes);
  if (wide) return new TextDecoder(wide).decode(bytes);
  const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
  const nonAscii = text.match(/\P{ASCII}/gu)?.length ?? 0;
  if (nonAscii === 0) return text;
  const bad = text.match(/\uFFFD/g)?.length ?? 0;
  const label = DECLARATION.exec(text.slice(0, 1024))?.[1].toLowerCase() ?? '';
  let declared: TextDecoder | undefined;
  try {
    if (label && !/^(?:utf|ucs)/.test(label)) declared = new TextDecoder(CHINESE_ALIASES[label] ?? label);
  } catch {
    // An encoding nobody knows: as good as none.
  }
  const inChinese = !declared || /^(?:gb|big5)/.test(declared.encoding);
  if (nonAscii - bad >= bad) return declared && inChinese && isGbkLookalike(text, bytes) ? declared.decode(bytes) : text;
  // Its decoder would show the UTF-8 byte order mark as three letters.
  const content = text.startsWith('\uFEFF') ? bytes.subarray(3) : bytes;
  const guess = inChinese ? guessChineseEncoding(content) : undefined;
  if (guess) return new TextDecoder(guess).decode(content);
  return declared?.decode(content) ?? text;
}

/**
 * The names of an archive's entries. A zip made by Chinese software on Windows
 * spells them in its own encoding without saying so. They are judged together,
 * since one name alone may be too short to tell.
 */
export function decodeEntryNames(names: readonly Uint8Array[]): string[] {
  const asUtf8 = names.map((name) => new TextDecoder().decode(name));
  const foreign = names.filter((_, i) => asUtf8[i].includes('\uFFFD'));
  if (foreign.length === 0) return asUtf8;
  const encoding = guessChineseEncoding(Uint8Array.from(foreign.flatMap((name) => [...name])));
  if (!encoding) return asUtf8;
  const decoder = new TextDecoder(encoding);
  // Once the archive is known to be in GBK, a name that only happens to be sound UTF-8 is in it too.
  return names.map((name, i) =>
    asUtf8[i].includes('\uFFFD') || (encoding === 'gb18030' && isGbkLookalike(asUtf8[i], name)) ? decoder.decode(name) : asUtf8[i],
  );
}

/**
 * A URL whose percent escapes are the bytes of a Chinese encoding, decoded;
 * undefined when they are not.
 */
export function decodeChineseEscapes(url: string): string | undefined {
  const bytes = url
    .split(/%([\da-f]{2})/i)
    .flatMap((part, i) => (i % 2 ? [parseInt(part, 16)] : Array.from(new TextEncoder().encode(part))));
  const encoding = guessChineseEncoding(Uint8Array.from(bytes));
  return encoding && new TextDecoder(encoding).decode(Uint8Array.from(bytes));
}
