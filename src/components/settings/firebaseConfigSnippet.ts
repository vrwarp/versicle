/**
 * Reads the values out of the `firebaseConfig` snippet the Firebase Console
 * shows (Project settings → Your apps). People paste it in many shapes: the
 * whole `<script>` block, only the object, JSON, single or template quotes,
 * with old values commented out, or with the "smart" quotes a notes app or a
 * phone keyboard put in.
 */
const FIREBASE_CONFIG_KEYS = [
    'apiKey',
    'authDomain',
    'projectId',
    'storageBucket',
    'messagingSenderId',
    'appId',
    'measurementId',
] as const;

export type FirebaseConfigKey = (typeof FIREBASE_CONFIG_KEYS)[number];

/** What sign-in cannot work without, with the label its input carries. */
export const REQUIRED_FIREBASE_FIELDS: ReadonlyArray<{ key: FirebaseConfigKey; label: string }> = [
    { key: 'apiKey', label: 'API Key' },
    { key: 'authDomain', label: 'Auth Domain' },
    { key: 'projectId', label: 'Project ID' },
    { key: 'appId', label: 'App ID' },
];

/**
 * A string literal or a comment, whichever starts first — so the `//` of a
 * URL inside quotes is not taken for a comment.
 */
const STRING_OR_COMMENT =
    /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g;

/** The settings found in `text`; empty when it holds none. */
export function parseFirebaseConfigSnippet(text: string): Partial<Record<FirebaseConfigKey, string>> {
    const code = text
        .replace(/[\u201C\u201D\u201E]/g, '"')
        .replace(/[\u2018\u2019]/g, "'")
        // A commented-out value must never win over the live one below it.
        .replace(STRING_OR_COMMENT, (match) => (match.startsWith('/') ? ' ' : match));

    const found: Partial<Record<FirebaseConfigKey, string>> = {};
    for (const key of FIREBASE_CONFIG_KEYS) {
        const match = code.match(
            new RegExp(`(?:^|[^\\w$])${key}["'\`]?\\s*[:=]\\s*(["'\`])((?:(?!\\1)[^\\n])+)\\1`)
        );
        const value = match?.[2].trim();
        if (value) found[key] = value;
    }
    return found;
}
