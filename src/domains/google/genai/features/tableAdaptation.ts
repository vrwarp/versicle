/**
 * Table-image → teleprompter-narration adaptation (GenAI feature module).
 *
 * Membership clamp (GG-5): echoed `cfi` values must come from the input
 * set — hallucinated CFIs are dropped; shape breaches throw
 * GENAI_INVALID_RESPONSE.
 * NOTE the prompt embeds full-resolution table screenshots as inlineData —
 * the client REDACTS those from the activity log (logging.ts).
 *
 * `isTable`: the ingest-side table detector can hand this feature images that
 * are not tables (portrait illustrations, a full index page, a strip of
 * social-media icons), and a prompt that forces a narration would narrate
 * whatever it got. The model therefore says whether the image IS a data
 * table; a non-table comes back as a skipped entry (empty adaptation) that the
 * processor persists so the image is never sent again and never narrated.
 */
import { z } from 'zod';
import { GenAIInvalidResponseError } from '../errors';
import { SchemaType, type GenAIClient, type GenAIPromptPart } from '../contract';

export interface TableAdaptationNode {
  rootCfi: string;
  imageBlob: Blob;
}

export interface TableAdaptationResult {
  cfi: string;
  /** Empty for a skipped (non-table) image. */
  adaptation: string;
  /** False when the model judged the image not to be a data table. */
  isTable: boolean;
}

const responseZod = z.array(
  z.object({
    cfi: z.string(),
    // Optional for tolerance: a model that omits the flag is treated as a table.
    isTable: z.boolean().optional(),
    adaptation: z.string(),
  }),
);

const responseSchema = {
  type: SchemaType.ARRAY,
  items: {
    type: SchemaType.OBJECT,
    properties: {
      cfi: { type: SchemaType.STRING },
      isTable: { type: SchemaType.BOOLEAN },
      adaptation: { type: SchemaType.STRING },
    },
    required: ['cfi', 'isTable', 'adaptation'],
  },
};

const INSTRUCTION_PROMPT = `ACT AS: An expert accessibility specialist and audiobook narrator.
TASK: Convert each of the above table images into a "teleprompter adaptation" for Text-to-Speech playback.

CORE RULES:
  1. NARRATIVE FLOW: Do not say "Row 1, Column 1." Instead, create natural sentences that a person would say when explaining the data to a friend (e.g., "In the category of 'Demographics,' the 'Under 18' group accounts for 22% of the population").
  2. HEADER ANCHORING: Always anchor cell data to its column and row headers so the listener doesn't lose context.
  3. NO PLACEHOLDERS: Do not use phrases like "This is a placeholder" or describe the technical identifiers (CFIs).
  4. ACCURACY: If a cell is unreadable, skip it rather than hallucinating a value.
  5. NOT A TABLE: If an image is not a data table — an illustration, photograph, portrait, decorative graphic, icon row, cover, or a page of running text or an index — set "isTable" to false and return an empty "adaptation" for it. Never narrate or summarize a non-table.
  6. LANGUAGE: Write each "adaptation" in the language of the table itself, whatever language these instructions are in. For a Chinese table write Chinese sentences, in the same script (Simplified or Traditional) as the table, and never translate its terms.
  7. JSON FORMAT: Return exactly a JSON array of objects: { "cfi": string, "isTable": boolean, "adaptation": string }.

PROCESS:
  - Step 1: Decide whether the image is a data table (rows and columns of values).
  - Step 2: Transcribe the headers and data.
  - Step 3: Synthesize into a narrative.
  - Step 4: Match the 'cfi' identifier provided before each image exactly.
    `;

async function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      // loadend also fires after a failed read (result === null); onerror has
      // already rejected, so don't throw a second time from this handler.
      if (reader.error || typeof reader.result !== 'string') return;
      const base64data = reader.result;
      // Remove data URL prefix (e.g., "data:image/png;base64,")
      resolve(base64data.split(',')[1]);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

export function validateTableAdaptations(
  raw: unknown,
  inputCfis: ReadonlySet<string>,
): TableAdaptationResult[] {
  const parsed = responseZod.safeParse(raw);
  if (!parsed.success) {
    throw new GenAIInvalidResponseError(
      'Table-adaptation response failed schema validation',
      { issues: parsed.error.issues.slice(0, 5).map((i) => i.message) },
    );
  }
  const results: TableAdaptationResult[] = [];
  for (const entry of parsed.data) {
    if (!inputCfis.has(entry.cfi)) continue;
    const isTable = entry.isTable ?? true;
    if (!isTable) {
      // A skipped image is still a RESULT: the processor persists it with an
      // empty adaptation so the image is not re-sent on every visit.
      results.push({ cfi: entry.cfi, adaptation: '', isTable: false });
    } else if (entry.adaptation.trim() !== '') {
      results.push({ cfi: entry.cfi, adaptation: entry.adaptation, isTable: true });
    }
  }
  return results;
}

export async function generateTableAdaptations(
  client: GenAIClient,
  nodes: TableAdaptationNode[],
  thinkingBudget: number = 512,
  context?: { bookId?: string; bookTitle?: string; sectionTitle?: string },
): Promise<TableAdaptationResult[]> {
  if (nodes.length === 0) return [];

  const parts: GenAIPromptPart[] = [];
  for (const node of nodes) {
    const base64 = await blobToBase64(node.imageBlob);
    // Anchor the image to its unique key in the prompt stream. The key goes
    // BEFORE its image, as the instruction says: a key that trailed its image
    // sat right before the NEXT one, inviting an off-by-one pairing.
    parts.push({ text: `Table Image CFI: ${node.rootCfi}` });
    // Blobs rehydrated from IDB ArrayBuffers can arrive with type "" — the API
    // rejects an empty inlineData mimeType, so default to the capture format.
    parts.push({ inlineData: { data: base64, mimeType: node.imageBlob.type || 'image/webp' } });
  }
  parts.push({ text: INSTRUCTION_PROMPT });

  const inputCfis = new Set(nodes.map((n) => n.rootCfi));
  return client.generateStructured<TableAdaptationResult[]>({
    method: 'generateTableAdaptations',
    prompt: { contents: [{ role: 'user', parts }] },
    responseSchema,
    validate: (raw) => validateTableAdaptations(raw, inputCfis),
    generationConfig: {
      thinkingConfig: { includeThoughts: false, thinkingBudget },
    },
    context,
  });
}
