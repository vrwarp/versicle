import * as Y from 'yjs';

/** Xml roots are not represented — see {@link readRoot}. */
function isXmlType(type: unknown): boolean {
  return (
    type instanceof Y.XmlElement || type instanceof Y.XmlText || type instanceof Y.XmlFragment
  );
}

/**
 * Every root type of `doc` as plain JSON, keyed by root name.
 *
 * Works on the live doc and on one hydrated from an update alike. Reading a
 * hydrated root with its own `toJSON()` does not: it is still a bare
 * `AbstractType`, whose `toJSON()` returns undefined — see {@link readRoot}.
 */
export function docToJson(doc: Y.Doc): Record<string, unknown> {
  const json: Record<string, unknown> = {};

  // doc.share holds every top-level type (Map, Array, Text, …).
  for (const key of Array.from(doc.share.keys())) {
    const value = readRoot(doc, key);
    if (value !== undefined) json[key] = value;
  }

  return json;
}

/**
 * One root type as JSON.
 *
 * The LIVE doc holds concrete types, but a doc hydrated from a checkpoint
 * blob holds `AbstractType` roots — and `Doc.get` COERCES those into
 * whichever constructor it is asked for rather than throwing. So a
 * try/catch ladder (getMap → getArray → getText) would never fall
 * through on the checkpoint side: an Array or Text root would come back
 * as an empty map, and that store would then diff as "everything
 * removed" — the worst possible answer from a screen whose whole job is
 * to say what a destructive restore would cost. Infer from the STRUCTURE
 * instead, so both sides of the diff read the same root the same way.
 *
 * Xml roots are deliberately absent, on both sides of a diff — symmetry is
 * what stops a skipped root reading as a change. Versicle stores none today:
 * every root of the replicated doc is a Map.
 *
 * A Text root reads correctly here but still does not SHOW a change in the
 * checkpoint diff: `CheckpointInspector.deepDiff` walks object keys, and a
 * string has none. Surfacing a scalar root would mean changing
 * `DiffResult`'s UI-facing shape, so it is left alone and pinned as a known
 * limitation in the suite.
 */
function readRoot(doc: Y.Doc, key: string): unknown {
  const shared = doc.share.get(key);
  if (!shared) return undefined;

  // Live doc: the root already is the type it will stay. (YXmlElement
  // extends YXmlFragment, so this covers both.)
  if (shared instanceof Y.XmlFragment) return undefined;
  if (shared instanceof Y.Map || shared instanceof Y.Array || shared instanceof Y.Text) {
    return shared.toJSON();
  }

  // Hydrated doc: an AbstractType carrying the content but not the class.
  const start = (shared as unknown as { _start: Y.Item | null })._start;
  if (start === null) {
    // No sequence content, so map-like. A wholly empty root reads as {}
    // under either interpretation, which makes the choice immaterial.
    return doc.getMap(key).toJSON();
  }

  const content = start.content;
  if (content instanceof Y.ContentString || content instanceof Y.ContentFormat) {
    return doc.getText(key).toJSON();
  }
  if (content instanceof Y.ContentType && isXmlType(content.type)) {
    return undefined;
  }
  return doc.getArray(key).toJSON();
}
