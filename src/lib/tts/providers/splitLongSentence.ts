/** Han in any plane; rare characters live outside the basic block. */
export const HAN = /\p{Script=Han}/u;

/** Clause marks for non-Chinese text. A comma or colon between digits belongs to a number or a time ("12,500", "10:30"). */
const CLAUSE_MARK = /(?<!\d)[,:]|[,:](?!\d)|[;—–，；：、。！？]/g;
/**
 * Clause marks for Chinese text. A closing quote or bracket belongs to the
 * clause it closes (alone in a chunk it has no sound to synthesize), and an
 * ASCII mark between digits is part of the number (1,500,000 or 12:30).
 */
const CHINESE_CLAUSE_MARK = /(?:[，；：、。！？…—–!?]+|[,;:](?!\d))[”’」』）》】〉]*/g;

/** Cut text into chunks of about `maxLen` characters, at a pause where there is one. */
export function splitLongSentence(text: string, maxLen: number): string[] {
    if (text.length <= maxLen) return [text];

    const chunks: string[] = [];
    let currentText = text;

    while (currentText.length > maxLen) {
        let splitIndex = -1;

        // 1. Clause Boundary Scan
        const clauseMark = HAN.test(text) ? CHINESE_CLAUSE_MARK : CLAUSE_MARK;
        for (const match of currentText.matchAll(clauseMark)) {
            if (match.index >= maxLen) break;
            splitIndex = match.index + match[0].length; // Inclusive of punctuation
        }

        // 2. Lexical Boundary Scan
        if (splitIndex === -1) {
            splitIndex = currentText.lastIndexOf(' ', maxLen);
        }

        // 3. Pathological Hard Split
        if (splitIndex <= 0) {
            splitIndex = maxLen;
            // Never through the middle of a surrogate pair.
            if (/[\uD800-\uDBFF]/.test(currentText[splitIndex - 1])) splitIndex--;
        }

        chunks.push(currentText.substring(0, splitIndex).trim());
        currentText = currentText.substring(splitIndex).trim();
    }

    if (currentText) {
        chunks.push(currentText);
    }

    return chunks;
}
