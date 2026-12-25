import { useState, useRef, useMemo, useEffect, useLayoutEffect, useCallback, memo, type ReactNode, type KeyboardEvent } from 'react';
import { LexiconService } from '@lib/tts/LexiconService';
import { effectiveBiblePreference, resolveBiblePreference, type BiblePreference } from '@lib/tts/biblePreference';
import { citesScripture, type ScriptureProfile } from '@lib/tts/scriptureProfile';
import { useLexiconStore } from '@store/useLexiconStore';
import { useTTSSettingsStore } from '@store/useTTSSettingsStore';
import { useAudioCommands } from '@app/tts/useAudioCommands';
import { formatNumber } from '@kernel/locale/format';
import type { LexiconRule } from '~types/user-data';
import { Plus, Trash2, Save, X, Download, Upload, ArrowUp, ArrowDown, Play, RefreshCw, CornerDownRight } from 'lucide-react';
import { Button } from '../ui/Button';
import { Dialog as UiDialog } from '../ui/Dialog';
import { useReaderUIStore } from '@store/useReaderUIStore';
import { useBookStore } from '@store/useBookStore';
import { LEXICON_SAMPLE_CSV } from '@lib/tts/lexiconSample';
import { LexiconCSV, decodeCsvBytes } from '@lib/tts/CsvUtils';
import { lexiconLanguageKey } from '@lib/tts/LexiconApplier';
import { exportFile, isExportCancelled } from '@lib/export';
import { useConfirm } from '../ui/ConfirmDialog';
import { useToastStore } from '@store/useToastStore';

/** What the "Auto" Bible-lexicon state resolves to for a book, and why. */
interface AutoBibleState {
    /** Whether Auto turns the lexicon on; `undefined` while the scan is still being fetched. */
    on: boolean | undefined;
    /** The finding behind it, as a sentence fragment. */
    reason: string;
}

/**
 * Resolves "Auto" for a book: the global switch, narrowed by the scripture
 * scan. `profile` is `undefined` while the scan is still being fetched and
 * `null` when the book could not be scanned.
 */
function resolveAutoBibleState(globalEnabled: boolean, profile: ScriptureProfile | null | undefined): AutoBibleState {
    let finding: string | undefined;
    let cites: boolean | undefined;
    if (profile === null) {
        finding = 'this book could not be checked for scripture references';
    } else if (profile) {
        cites = citesScripture(profile);
        const references = `${formatNumber(profile.references)} scripture reference${profile.references === 1 ? '' : 's'}`;
        if (cites) finding = `${references} found in this book`;
        else if (profile.references === 0) finding = 'no scripture references found in this book';
        else finding = `only ${references} found in this book`;
    }

    if (!globalEnabled) {
        // The switch settles it, but what the scan found is still worth saying.
        const off = 'Bible abbreviations are turned off in Settings';
        return { on: false, reason: finding ? `${off} (${finding})` : off };
    }
    if (!finding) return { on: undefined, reason: 'checking this book for scripture references…' };
    return { on: resolveBiblePreference(effectiveBiblePreference('default', cites), globalEnabled), reason: finding };
}

/**
 * One line telling the reader whether the Bible lexicon is active for this
 * book and why. What Auto resolves to is reported whichever option is
 * selected, so an explicit On/Off never hides what the scan found.
 */
function describeBibleLexiconState(preference: BiblePreference, globalEnabled: boolean, auto: AutoBibleState): string {
    const autoState = auto.on ? 'on' : 'off';
    if (preference === 'default') {
        return auto.on === undefined ? `Auto: ${auto.reason}` : `Auto: ${autoState} — ${auto.reason}.`;
    }
    const chosen = resolveBiblePreference(preference, globalEnabled) ? 'On for this book.' : 'Off for this book.';
    return auto.on === undefined ? chosen : `${chosen} Auto would be ${autoState} — ${auto.reason}.`;
}

type MatchType = 'ignore_case' | 'match_case' | 'regex';

const matchTypeOf = (rule: Partial<LexiconRule>): MatchType =>
    rule.matchType || (rule.isRegex ? 'regex' : 'ignore_case');

const countRules = (count: number) => `${formatNumber(count)} ${count === 1 ? 'rule' : 'rules'}`;

function isValidRegex(source: string): boolean {
    try {
        new RegExp(source.normalize('NFKD'), 'gi');
        return true;
    } catch {
        return false;
    }
}

/** Why the draft cannot be used yet, in words for the reader; `null` when it can. */
function draftProblem(draft: Partial<LexiconRule>): string | null {
    if (!draft.original?.trim()) return 'Enter the text to replace.';
    if (!draft.replacement?.trim()) return 'Enter what should be read instead.';
    if (matchTypeOf(draft) === 'regex' && !isValidRegex(draft.original)) {
        return 'This regular expression is not valid. Check for unclosed brackets, or choose Ignore Case to match the text as typed.';
    }
    return null;
}

/**
 * Phone keyboards leave a space after a suggested word, and "Hello " would
 * then miss "Hello,". Spaces beside punctuation (" - ") can be deliberate.
 */
const trimWordEdges = (text: string) =>
    text.replace(/^\s+(?=[\p{L}\p{N}])/u, '').replace(/([\p{L}\p{N}])\s+$/u, '$1');

const FIELD_CLASS = 'border p-1 pointer-coarse:p-2 rounded flex-1 min-w-0 text-sm pointer-coarse:text-base bg-background border-input text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
const SELECT_CLASS = 'h-7 pointer-coarse:h-11 text-xs rounded border border-input bg-background text-foreground px-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
const ICON_BUTTON_CLASS = 'h-7 w-7 pointer-coarse:h-11 pointer-coarse:w-11';

interface RuleFormProps {
    draft: Partial<LexiconRule>;
    onChange: (draft: Partial<LexiconRule>) => void;
    onSave: () => void;
    onCancel: () => void;
    cancelLabel: string;
    showPriority: boolean;
    error: string | null;
    isSaving: boolean;
}

/** The fields of one rule, used both for a new rule and in place of the row being edited. */
function RuleForm({ draft, onChange, onSave, onCancel, cancelLabel, showPriority, error, isSaving }: RuleFormProps) {
    return (
        <form
            className="flex flex-1 min-w-0 flex-col gap-2"
            onSubmit={e => {
                e.preventDefault();
                onSave();
            }}
        >
            <input
                data-testid="lexicon-input-original"
                aria-label="Original text"
                aria-describedby={error ? 'lexicon-rule-error' : undefined}
                className={`${FIELD_CLASS} font-mono`}
                value={draft.original || ''}
                onChange={e => onChange({ ...draft, original: e.target.value })}
                placeholder="Original"
                autoCapitalize="none"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                enterKeyHint="done"
                autoFocus={!draft.original}
            />
            <div className="flex items-center gap-2">
                <CornerDownRight size={16} className="text-muted-foreground shrink-0" aria-hidden="true" />
                <input
                    data-testid="lexicon-input-replacement"
                    aria-label="Replacement text"
                    aria-describedby={error ? 'lexicon-rule-error' : undefined}
                    className={FIELD_CLASS}
                    value={draft.replacement || ''}
                    onChange={e => onChange({ ...draft, replacement: e.target.value })}
                    placeholder="Replacement"
                    autoCapitalize="none"
                    autoComplete="off"
                    autoCorrect="off"
                    spellCheck={false}
                    enterKeyHint="done"
                    autoFocus={!!draft.original}
                />
            </div>
            {error && <p id="lexicon-rule-error" data-testid="lexicon-rule-error" role="alert" className="text-xs text-destructive">{error}</p>}
            <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-x-4 gap-y-2 flex-wrap">
                    <label className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                        Language:
                        <select
                            aria-label="Rule language"
                            data-testid="lexicon-rule-language-select"
                            className={SELECT_CLASS}
                            value={draft.language || ''}
                            onChange={e => onChange({ ...draft, language: e.target.value || undefined })}
                        >
                            <option value="">All</option>
                            <option value="en">English</option>
                            <option value="zh">Chinese</option>
                        </select>
                    </label>
                    <select
                        aria-label="How to match"
                        data-testid="lexicon-match-type-select"
                        value={matchTypeOf(draft)}
                        onChange={e => {
                            const matchType = e.target.value as MatchType;
                            onChange({ ...draft, matchType, isRegex: matchType === 'regex' });
                        }}
                        className={SELECT_CLASS}
                    >
                        <option value="ignore_case">Ignore Case</option>
                        <option value="match_case">Match Case</option>
                        <option value="regex">Regular Expression</option>
                    </select>
                    {showPriority && (
                        <label className="flex items-center gap-2 text-xs text-muted-foreground pointer-coarse:min-h-11" title="Apply this rule before global rules">
                            <input
                                data-testid="lexicon-priority-checkbox"
                                aria-label="Apply this rule before global rules"
                                type="checkbox"
                                checked={draft.applyBeforeGlobal || false}
                                onChange={e => onChange({ ...draft, applyBeforeGlobal: e.target.checked })}
                                className="rounded border-input"
                            />
                            Apply before global rules
                        </label>
                    )}
                </div>
                <div className="flex gap-2 ml-auto">
                    <Button type="submit" variant="ghost" size="icon" aria-label="Save rule" title="Save rule" data-testid="lexicon-save-rule-btn" disabled={isSaving} className={`${ICON_BUTTON_CLASS} text-success hover:bg-success/10 hover:text-success`}><Save size={18} /></Button>
                    <Button type="button" variant="ghost" size="icon" aria-label={cancelLabel} title={cancelLabel} data-testid="lexicon-cancel-rule-btn" onClick={onCancel} className={`${ICON_BUTTON_CLASS} text-destructive hover:bg-destructive/10 hover:text-destructive`}><X size={18} /></Button>
                </div>
            </div>
        </form>
    );
}

/** A short mark on a rule; the letters alone mean nothing read aloud, so `meaning` is spoken. */
function RuleBadge({ testId, meaning, children }: { testId: string; meaning: string; children: ReactNode }) {
    return (
        <>
            <span data-testid={testId} title={meaning} aria-hidden="true" className="text-[10px] uppercase font-bold text-foreground border border-border bg-muted px-1 rounded shrink-0">{children}</span>
            <span className="sr-only">{meaning}</span>
        </>
    );
}

interface RuleRowProps {
    rule: LexiconRule;
    index: number;
    isLast: boolean;
    onMove: (index: number, direction: 'up' | 'down') => void;
    onEdit: (rule: LexiconRule) => void;
    onDelete: (rule: LexiconRule, index: number) => void;
}

/**
 * A saved rule's row. Memoized: the dialog re-renders on every keystroke in
 * its forms, and a lexicon can hold thousands of rules.
 */
const RuleRow = memo(function RuleRow({ rule, index, isLast, onMove, onEdit, onDelete }: RuleRowProps) {
    return (
        <>
            <div className="basis-full sm:basis-0 grow flex flex-col gap-1 min-w-0 py-1">
                {/* No flex-wrap: a long original (a regex) wraps inside its own
                    column, beside the badges, instead of dropping below them. */}
                <div className="flex items-baseline gap-2">
                    {matchTypeOf(rule) === 'regex' && <RuleBadge testId="lexicon-regex-badge" meaning="Regular expression">Re</RuleBadge>}
                    {rule.matchType === 'match_case' && <RuleBadge testId="lexicon-match-case-badge" meaning="Matches case">Aa</RuleBadge>}
                    {rule.applyBeforeGlobal && <RuleBadge testId="lexicon-priority-badge" meaning="Applied before global rules">Pre</RuleBadge>}
                    <span data-testid="lexicon-rule-original" className="font-mono text-sm break-all text-foreground min-w-0">{rule.original}</span>
                </div>
                <div className="flex items-center gap-2 pl-1">
                    <CornerDownRight size={14} className="text-muted-foreground shrink-0" />
                    <span className="font-semibold text-foreground/80 text-sm break-words min-w-0">{rule.replacement}</span>
                </div>
            </div>
            <div className="flex gap-2 items-center ml-auto">
                <div className="flex flex-col pointer-coarse:flex-row mr-2">
                    <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Move rule up: ${rule.original}`}
                        data-move-rule={`up:${rule.id}`}
                        data-testid={`lexicon-move-up-${index}`}
                        onClick={() => onMove(index, 'up')}
                        disabled={index === 0}
                        className="h-5 w-5 pointer-coarse:h-11 pointer-coarse:w-11 text-muted-foreground hover:text-foreground"
                    >
                        <ArrowUp size={12} />
                    </Button>
                    <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Move rule down: ${rule.original}`}
                        data-move-rule={`down:${rule.id}`}
                        data-testid={`lexicon-move-down-${index}`}
                        onClick={() => onMove(index, 'down')}
                        disabled={isLast}
                        className="h-5 w-5 pointer-coarse:h-11 pointer-coarse:w-11 text-muted-foreground hover:text-foreground"
                    >
                        <ArrowDown size={12} />
                    </Button>
                </div>
                <Button variant="ghost" size="sm" aria-label={`Edit rule: ${rule.original}`} data-edit-rule={rule.id} onClick={() => onEdit(rule)} className="h-7 pointer-coarse:h-11 px-2 text-xs text-primary hover:text-primary hover:bg-primary/10">Edit</Button>
                <Button variant="ghost" size="icon" aria-label={`Delete rule: ${rule.original}`} title="Delete rule" onClick={() => onDelete(rule, index)} className={`${ICON_BUTTON_CLASS} text-destructive hover:bg-destructive/10 hover:text-destructive`}><Trash2 size={16} /></Button>
            </div>
        </>
    );
});

interface LexiconManagerProps {
    /** Whether the dialog is open. */
    open: boolean;
    /** Callback to change the open state. */
    onOpenChange: (open: boolean) => void;
    /** Initial term to populate the form (e.g. from context menu). */
    initialTerm?: string;
}

/**
 * Dialog for managing pronunciation lexicon rules.
 * Supports adding, editing, deleting, importing/exporting rules, and testing pronunciation.
 *
 * @param props - Component props.
 * Memoized: it stays mounted while closed in panels that re-render during
 * playback, and builds one row per rule on each render.
 *
 * @returns The LexiconManager dialog component.
 */
export const LexiconManager = memo(function LexiconManager({ open, onOpenChange, initialTerm }: LexiconManagerProps) {
    const [editingRule, setEditingRule] = useState<Partial<LexiconRule> | null>(null);
    const [isAdding, setIsAdding] = useState(false);
    const lexiconService = LexiconService.getInstance();
    const audio = useAudioCommands();

    const currentBookId = useReaderUIStore(state => state.currentBookId);
    const inventory = useBookStore(state => currentBookId ? state.books[currentBookId] : undefined);
    const bookLanguage = inventory?.language || 'en';
    const [scope, setScope] = useState<'global' | 'book'>('global');
    const [languageFilter, setLanguageFilter] = useState<string>(lexiconLanguageKey(bookLanguage));

    const [testInput, setTestInput] = useState('');
    const [testOutput, setTestOutput] = useState('');
    // Which test button the user pressed last, so Play re-runs the same one.
    const lastTestUsedAllRef = useRef(true);
    const [testTrace, setTestTrace] = useState<{ rule: LexiconRule, before: string, after: string }[]>([]);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const listRef = useRef<HTMLDivElement>(null);
    // Selector for the control to focus once the pending list change has rendered.
    const focusNext = useRef<string | null>(null);
    const [formError, setFormError] = useState<string | null>(null);
    const [isSaving, setIsSaving] = useState(false);
    const [isImporting, setIsImporting] = useState(false);
    const confirm = useConfirm();
    const showToast = useToastStore(state => state.showToast);

    // Subscribe to store
    const rulesMap = useLexiconStore(state => state.rules);
    const settings = useLexiconStore(state => state.settings);

    const { rules, scopeCount } = useMemo(() => {
        const list = Object.values(rulesMap || {}).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
        let filtered = list;
        if (scope === 'global') {
            filtered = list.filter(r => !r.bookId || r.bookId === 'global');
        } else if (currentBookId) {
            filtered = list.filter(r => r.bookId === currentBookId);
        } else {
            filtered = [];
        }
        const scopeCount = filtered.length;

        if (languageFilter && languageFilter !== 'all') {
            if (languageFilter === 'unscoped') {
                filtered = filtered.filter(r => !r.language);
            } else {
                filtered = filtered.filter(r => !r.language || lexiconLanguageKey(r.language) === languageFilter);
            }
        }
        return { rules: filtered, scopeCount };
    }, [rulesMap, scope, currentBookId, languageFilter]);

    const biblePreference = currentBookId ? (settings[currentBookId]?.bibleLexiconEnabled || 'default') : 'default';
    const isBibleLexiconEnabled = useTTSSettingsStore(state => state.isBibleLexiconEnabled);

    // The book's scripture scan explains what "Auto" currently means for it.
    // Tagged with the bookId so a stale answer is never shown for another book.
    const [scannedBook, setScannedBook] = useState<{ bookId: string; profile: ScriptureProfile | null } | null>(null);
    useEffect(() => {
        if (!open || scope !== 'book' || !currentBookId) return;
        let cancelled = false;
        void lexiconService.getScriptureProfile(currentBookId).then((profile) => {
            if (!cancelled) setScannedBook({ bookId: currentBookId, profile: profile ?? null });
        });
        return () => { cancelled = true; };
    }, [open, scope, currentBookId, lexiconService]);
    const scriptureProfile = scannedBook?.bookId === currentBookId ? scannedBook.profile : undefined;
    const autoBibleState = resolveAutoBibleState(isBibleLexiconEnabled, scriptureProfile);

    const [initializedTerm, setInitializedTerm] = useState<string | null>(null);

    // Reset initialization tracker when closed
    if (!open && initializedTerm !== null) {
        setInitializedTerm(null);
    }

    // Initialize state when opening with a term
    if (open && initialTerm && initializedTerm !== initialTerm) {
        setIsAdding(true);
        setEditingRule({ original: initialTerm, replacement: '' });
        setTestInput(initialTerm);
        setInitializedTerm(initialTerm);
    }

    const handleBiblePreferenceChange = async (pref: BiblePreference) => {
        if (currentBookId) {
            await lexiconService.setBibleLexiconPreference(currentBookId, pref)
                .catch(() => showToast('lexicon.change.failed', 'error'));
        }
    };

    // Saving, cancelling, deleting and moving all remove or move the focused
    // button; without this, keyboard focus would fall back to the dialog.
    useEffect(() => {
        if (!focusNext.current) return;
        const target = listRef.current?.querySelector<HTMLElement>(focusNext.current);
        if (target) {
            focusNext.current = null;
            target.focus();
        }
    }, [rules, editingRule, isAdding]);

    // A result describes one sentence under one set of rules. Left on screen
    // after either changes it is wrong, and Play would speak it.
    const clearTestResult = useCallback(() => {
        setTestOutput('');
        setTestTrace([]);
    }, []);

    const updateDraft = (draft: Partial<LexiconRule>) => {
        setEditingRule(draft);
        setFormError(null);
        clearTestResult();
    };

    const closeForm = () => {
        focusNext.current = isAdding || !editingRule?.id
            ? '[data-testid="lexicon-add-rule-btn"]'
            : `[data-edit-rule="${editingRule.id}"]`;
        setIsAdding(false);
        setEditingRule(null);
        setFormError(null);
    };

    const savedRule = editingRule?.id ? rulesMap[editingRule.id] : undefined;
    const hasUnsavedDraft = !!editingRule && (savedRule
        ? editingRule.original !== savedRule.original
            || editingRule.replacement !== savedRule.replacement
            || matchTypeOf(editingRule) !== matchTypeOf(savedRule)
            || !!editingRule.applyBeforeGlobal !== !!savedRule.applyBeforeGlobal
            || (editingRule.language || '') !== (savedRule.language || '')
        : !!editingRule.replacement?.trim()
            || (!!editingRule.original?.trim() && editingRule.original !== initialTerm));

    const confirmDiscard = () => confirm({
        titleKey: 'lexicon.discard.title',
        bodyKey: 'lexicon.discard.body',
        params: { original: editingRule?.original || editingRule?.replacement || '' },
        confirmKey: 'lexicon.discard.confirm',
        cancelKey: 'lexicon.discard.keep',
        danger: true,
    });

    const handleClose = async () => {
        if (hasUnsavedDraft && !(await confirmDiscard())) return;
        setIsAdding(false);
        setEditingRule(null);
        setFormError(null);
        onOpenChange(false);
    };

    const startAdding = async () => {
        if (hasUnsavedDraft && !(await confirmDiscard())) return;
        setIsAdding(true);
        updateDraft({});
    };

    const startEditing = async (rule: LexiconRule) => {
        if (editingRule?.id === rule.id) return;
        if (hasUnsavedDraft && !(await confirmDiscard())) return;
        // Without this the open "add" form would show the same rule a second time.
        setIsAdding(false);
        updateDraft({ ...rule, matchType: matchTypeOf(rule) });
        // The rule may belong to the other tab or be hidden by the language filter.
        if (!rules.some(r => r.id === rule.id)) {
            setScope(rule.bookId && rule.bookId !== 'global' ? 'book' : 'global');
            setLanguageFilter('all');
        }
    };

    // Starting an edit depends on the open draft, which changes on every
    // keystroke; the memoized rows get one stable handler.
    const startEditingRef = useRef(startEditing);
    useLayoutEffect(() => {
        startEditingRef.current = startEditing;
    });
    const editRule = useCallback((rule: LexiconRule) => void startEditingRef.current(rule), []);

    /** Changes which rules are listed. A row being edited may leave the list, taking its form with it. */
    const changeView = async (apply: () => void) => {
        if (editingRule && !isAdding) {
            if (hasUnsavedDraft && !(await confirmDiscard())) return;
            setEditingRule(null);
            setFormError(null);
        }
        clearTestResult();
        apply();
    };

    const handleSave = async () => {
        if (!editingRule || isSaving) return;
        const problem = draftProblem(editingRule);
        setFormError(problem);
        if (problem || !editingRule.original || !editingRule.replacement) return;

        const matchType = matchTypeOf(editingRule);
        const original = matchType === 'regex' ? editingRule.original : trimWordEdges(editingRule.original);
        setIsSaving(true);
        try {
            await lexiconService.saveRule({
                id: editingRule.id,
                original,
                replacement: original === editingRule.original ? editingRule.replacement : trimWordEdges(editingRule.replacement),
                isRegex: editingRule.isRegex,
                matchType,
                bookId: scope === 'book' ? (currentBookId || undefined) : undefined,
                applyBeforeGlobal: editingRule.applyBeforeGlobal,
                language: editingRule.language
            });
        } catch (error) {
            console.error('Failed to save lexicon rule', error);
            setFormError('The rule could not be saved. Try again.');
            return;
        } finally {
            setIsSaving(false);
        }

        // A rule saved for a language the filter hides would seem to have vanished.
        if (editingRule.language && editingRule.language !== languageFilter) setLanguageFilter('all');
        closeForm();
    };

    const moveRule = useCallback(async (index: number, direction: 'up' | 'down') => {
        const newRules = [...rules];
        const targetIndex = direction === 'up' ? index - 1 : index + 1;

        if (targetIndex < 0 || targetIndex >= newRules.length) return;

        const temp = newRules[index];
        newRules[index] = newRules[targetIndex];
        newRules[targetIndex] = temp;

        // The pressed button is disabled once the rule reaches an end of the list.
        const atEnd = targetIndex === 0 || targetIndex === newRules.length - 1;
        const opposite = direction === 'up' ? 'down' : 'up';
        focusNext.current = `[data-move-rule="${atEnd ? opposite : direction}:${temp.id}"]`;

        // Renumber the whole scope, not just the rows the language filter shows,
        // so hidden rules keep their slots and never tie with a moved one.
        const inScope = (r: LexiconRule) => scope === 'global'
            ? !r.bookId || r.bookId === 'global'
            : r.bookId === currentBookId;
        const visible = new Set(rules.map(r => r.id));
        let next = 0;
        const updates = Object.values(rulesMap)
            .filter(inScope)
            .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
            .map((r, idx) => ({ id: visible.has(r.id) ? newRules[next++].id : r.id, order: idx }));
        await lexiconService.reorderRules(updates)
            .catch(() => showToast('lexicon.change.failed', 'error'));
    }, [rules, rulesMap, scope, currentBookId, lexiconService, showToast]);

    const handleDelete = useCallback(async (rule: LexiconRule, index: number) => {
        const proceed = await confirm({
            titleKey: 'lexicon.delete.title',
            bodyKey: rule.bookId && rule.bookId !== 'global' ? 'lexicon.delete.bodyBook' : 'lexicon.delete.bodyGlobal',
            params: { original: rule.original, replacement: rule.replacement },
            danger: true,
        });
        if (!proceed) return;
        const neighbour = rules[index + 1] ?? rules[index - 1];
        focusNext.current = neighbour ? `[data-edit-rule="${neighbour.id}"]` : '[data-testid="lexicon-add-rule-btn"]';
        clearTestResult();
        await lexiconService.deleteRule(rule.id)
            .catch(() => showToast('lexicon.change.failed', 'error'));
    }, [rules, lexiconService, confirm, clearTestResult, showToast]);

    const performReplacement = async (useAllRules: boolean) => {
        let rulesToApply: LexiconRule[] = [];

        if (!useAllRules) {
            // Only use the current rule being edited
            if (editingRule && editingRule.original && editingRule.replacement) {
                rulesToApply = [{
                    id: editingRule.id || 'temp',
                    original: editingRule.original,
                    replacement: editingRule.replacement,
                    isRegex: editingRule.isRegex,
                    matchType: editingRule.matchType || (editingRule.isRegex ? 'regex' : 'ignore_case'),
                    bookId: scope === 'book' ? (currentBookId || undefined) : undefined,
                    applyBeforeGlobal: editingRule.applyBeforeGlobal,
                    language: editingRule.language,
                    created: 0,
                    order: 0
                } as LexiconRule];
            }
        } else {
            // Use all rules (including global/bible if applicable), merging edits
            let baseRules: LexiconRule[] = [];

            if (scope === 'global') {
                baseRules = await lexiconService.getRules();
            } else if (currentBookId) {
                baseRules = await lexiconService.getRules(currentBookId, bookLanguage);
            }

            rulesToApply = [...baseRules];

            // Apply editing rule override
            if (editingRule && editingRule.original && editingRule.replacement) {
                const idx = rulesToApply.findIndex(r => r.id === editingRule.id);
                const r = {
                    id: editingRule.id || 'temp',
                    original: editingRule.original,
                    replacement: editingRule.replacement,
                    isRegex: editingRule.isRegex,
                    matchType: editingRule.matchType || (editingRule.isRegex ? 'regex' : 'ignore_case'),
                    bookId: scope === 'book' ? (currentBookId || undefined) : undefined,
                    applyBeforeGlobal: editingRule.applyBeforeGlobal,
                    language: editingRule.language,
                    created: 0,
                    // Preserve order if replacing, else append (simplified)
                    order: idx >= 0 ? rulesToApply[idx].order : rulesToApply.length
                } as LexiconRule;

                if (idx >= 0) {
                    rulesToApply[idx] = r;
                } else {
                    // Append new rules to the end for testing purposes.
                    // In production, LexiconService handles sorting/priority.
                    rulesToApply.push(r);
                }
            }
        }

        const { final, trace } = lexiconService.applyLexiconWithTrace(testInput, rulesToApply);
        setTestOutput(final);
        setTestTrace(trace);
        return final;
    };

    const handleReplaceCurrent = async () => {
        const problem = editingRule && draftProblem(editingRule);
        setFormError(problem);
        if (problem) return;
        lastTestUsedAllRef.current = false;
        await performReplacement(false);
    };
    const handleReplaceAll = async () => {
        lastTestUsedAllRef.current = true;
        await performReplacement(true);
    };

    const handlePlay = async () => {
        // Always process afresh: the sentence or the rules may have changed
        // since the output on screen was produced.
        const textToPlay = await performReplacement(lastTestUsedAllRef.current || !editingRule);

        if (textToPlay) {
            audio.preview(textToPlay);
        }
    };

    // Left and right arrows move between the two scope tabs.
    const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        const tab = event.currentTarget;
        const other = (tab.nextElementSibling ?? tab.previousElementSibling) as HTMLButtonElement | null;
        if (!other) return;
        event.preventDefault();
        other.focus();
        other.click();
    };

    const saveFile = async (file: Parameters<typeof exportFile>[0]) => {
        try {
            await exportFile(file);
        } catch (error) {
            // Closing the share sheet is a choice, not a failure.
            if (!isExportCancelled(error)) showToast('lexicon.export.failed', 'error');
        }
    };

    const handleDownloadSample = async () => {
        await saveFile({
            filename: 'lexicon_sample.csv',
            data: LEXICON_SAMPLE_CSV,
            mimeType: 'text/csv'
        });
    };

    const handleExport = async () => {
        const csv = LexiconCSV.generate(rules);
        const bookName = (inventory?.customTitle || inventory?.title || '')
            .replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_|_$/g, '').slice(0, 60);
        const filename = `lexicon_${scope}${scope === 'book' ? '_' + (bookName || currentBookId) : ''}.csv`;
        await saveFile({
            filename,
            // Without a byte-order mark Excel on Chinese Windows opens UTF-8 as
            // GBK and shows mojibake. The importer ignores the mark.
            data: /\p{Script=Han}/u.test(csv) ? `\uFEFF${csv}` : csv,
            mimeType: 'text/csv'
        });
    };

    const handleImport = (e: React.ChangeEvent<HTMLInputElement>) => {
        const input = e.target;
        const file = input.files?.[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onerror = () => {
            showToast('lexicon.import.failed', 'error');
            input.value = '';
        };
        reader.onload = async (evt) => {
            // Cleared first, so choosing the same file again is still a change.
            input.value = '';
            // By its bytes: Excel on a Chinese Windows saves CSV as GBK, not UTF-8.
            const data = evt.target?.result as ArrayBuffer | null | undefined;
            const parsed = LexiconCSV.parse(data ? decodeCsvBytes(data) : '');
            const newRules = parsed.filter(r => r.original.trim() && r.replacement && (matchTypeOf(r) !== 'regex' || isValidRegex(r.original)));
            const skipped = parsed.length - newRules.length;
            if (newRules.length === 0) {
                // Going on would delete the current rules and add nothing.
                showToast('lexicon.import.empty', 'error');
                return;
            }

            // Replace exactly the rules this view is showing: the user's own
            // rules for the scope AND language filter. Asking the service
            // instead returned the compiled set, which counted the built-in
            // Bible rules as "to be replaced" and deleted every other
            // language's rules along with the filtered one.
            const rulesToDelete: LexiconRule[] = rules;

            const proceed = await confirm({
                titleKey: rulesToDelete.length > 0 ? 'lexicon.import.replace.title' : 'lexicon.import.add.title',
                bodyKey: rulesToDelete.length > 0 ? 'lexicon.import.replace.body' : 'lexicon.import.add.body',
                params: { oldRules: countRules(rulesToDelete.length), newRules: countRules(newRules.length) },
                confirmKey: rulesToDelete.length > 0 ? 'lexicon.import.replace.confirm' : 'lexicon.import.add.confirm',
            });
            if (!proceed) return;

            setIsImporting(true);
            try {
                // Added before the old ones go, so a failure part-way loses nothing.
                await lexiconService.addRules(newRules.map((r) => ({
                    original: r.original,
                    replacement: r.replacement,
                    isRegex: r.isRegex,
                    matchType: r.matchType,
                    bookId: scope === 'book' ? (currentBookId || undefined) : undefined,
                    applyBeforeGlobal: r.applyBeforeGlobal,
                    language: r.language
                })));
                if (rulesToDelete.length > 0) {
                    await lexiconService.deleteRules(rulesToDelete.map(r => r.id));
                }
                // Imported rules the language filter hides would seem to be missing.
                if (newRules.some(r => r.language && r.language !== languageFilter)) setLanguageFilter('all');
                clearTestResult();
                showToast(
                    skipped > 0
                        ? { key: 'lexicon.import.doneSkipped', params: { newRules: countRules(newRules.length), skippedRules: countRules(skipped) } }
                        : { key: 'lexicon.import.done', params: { newRules: countRules(newRules.length) } },
                    'success',
                );
            } catch (error) {
                console.error('Failed to import lexicon rules', error);
                showToast('lexicon.import.failed', 'error');
            } finally {
                setIsImporting(false);
            }
        };
        reader.readAsArrayBuffer(file);
    };

    return (
        <UiDialog
            isOpen={open}
            onClose={handleClose}
            title="Pronunciation Lexicon"
            description="Define custom pronunciation rules for specific words or names."
            // The shared Dialog defaults to a confirmation-prompt width (28rem);
            // a rule list with regex originals and an editing form needs room.
            // Narrower viewports are unaffected (the dialog is full-width there).
            className="max-w-3xl"
            footer={
                <Button data-testid="lexicon-close-btn" variant="ghost" onClick={handleClose}>Close</Button>
            }
        >
            <div className="flex flex-wrap justify-between items-center mb-4 border-b border-border pb-2 gap-x-4 gap-y-2">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <div className="flex space-x-4" role="tablist" aria-label="Lexicon Scope">
                    <button
                        role="tab"
                        aria-selected={scope === 'global'}
                        onKeyDown={handleTabKeyDown}
                        onClick={() => changeView(() => setScope('global'))}
                        className={`pb-1 px-2 pointer-coarse:min-h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 rounded ${scope === 'global' ? 'border-b-2 border-primary font-bold text-primary' : 'text-muted-foreground hover:text-foreground'}`}
                    >
                        Global
                    </button>
                    {currentBookId && (
                        <button
                            role="tab"
                            aria-selected={scope === 'book'}
                            onKeyDown={handleTabKeyDown}
                            onClick={() => changeView(() => setScope('book'))}
                            className={`pb-1 px-2 pointer-coarse:min-h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 rounded ${scope === 'book' ? 'border-b-2 border-primary font-bold text-primary' : 'text-muted-foreground hover:text-foreground'}`}
                        >
                            This Book
                        </button>
                    )}
                    </div>
                    <select
                        className="h-8 pointer-coarse:h-11 rounded-md border border-input bg-background text-foreground px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                        value={languageFilter}
                        onChange={(e) => {
                            const next = e.target.value;
                            void changeView(() => setLanguageFilter(next));
                        }}
                        aria-label="Filter by Language"
                    >
                        <option value="all">All Languages</option>
                        <option value="en">English</option>
                        <option value="zh">Chinese</option>
                        {/* The filter starts on the book's language, which needs an option to be shown. */}
                        {bookLanguage !== 'en' && bookLanguage !== 'zh' && (
                            <option value={bookLanguage}>This book ({bookLanguage})</option>
                        )}
                        <option value="unscoped">No language set</option>
                    </select>
                </div>

                <div className="flex flex-wrap gap-x-2">
                    <Button data-testid="lexicon-download-sample" variant="ghost" size="sm" onClick={handleDownloadSample} title="Download Sample CSV">
                        <Download size={14} className="mr-1" /> Sample
                    </Button>
                    <Button data-testid="lexicon-export" variant="ghost" size="sm" onClick={handleExport} title="Export to CSV">
                        <Download size={14} className="mr-1" /> Export
                    </Button>
                    <Button data-testid="lexicon-import-btn" variant="ghost" size="sm" onClick={() => fileInputRef.current?.click()} disabled={isImporting} title="Import from CSV">
                        <Upload size={14} className="mr-1" /> {isImporting ? 'Importing…' : 'Import'}
                    </Button>
                    <input data-testid="lexicon-import-input" ref={fileInputRef} type="file" className="hidden" aria-label="Import from CSV" accept=".csv" onChange={handleImport} />
                </div>
            </div>

            <div ref={listRef} data-testid="lexicon-list-container" className="space-y-4 max-h-[50dvh] overflow-y-auto pr-2">
                {scope === 'book' && currentBookId && (
                    <div className="mb-4 p-3 bg-muted/20 border rounded flex flex-col gap-2">
                        {/* The control sits beside the heading when there is room and
                            drops below it on a narrow dialog; the status line always
                            gets the full width. */}
                        <div className="flex flex-wrap justify-between items-center gap-x-3 gap-y-2">
                            <h4 className="text-sm font-semibold flex-1 min-w-[10rem]">Bible Abbreviations & Lexicon</h4>
                            <div className="flex bg-muted rounded p-1 shrink-0" role="group" aria-label="Bible Lexicon Preference">
                                <button
                                    type="button"
                                    aria-pressed={biblePreference === 'default'}
                                    data-testid="lexicon-pref-default"
                                    onClick={() => handleBiblePreferenceChange('default')}
                                    title="On when this book cites scripture and Bible abbreviations are enabled in Settings"
                                    className={`px-3 py-1 pointer-coarse:min-h-11 text-xs rounded transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ${biblePreference === 'default' ? 'bg-background shadow-sm font-medium' : 'hover:bg-background/50 text-muted-foreground'}`}
                                >
                                    Auto
                                    {/* What Auto resolves to for this book — shown whichever option is selected. */}
                                    {autoBibleState.on !== undefined && (
                                        <>
                                            {' '}
                                            <span
                                                data-testid="lexicon-pref-auto-state"
                                                className={biblePreference !== 'default' ? undefined : autoBibleState.on ? 'text-success' : 'text-destructive'}
                                            >
                                                · {autoBibleState.on ? 'On' : 'Off'}
                                            </span>
                                        </>
                                    )}
                                </button>
                                <button
                                    type="button"
                                    aria-pressed={biblePreference === 'on'}
                                    data-testid="lexicon-pref-on"
                                    onClick={() => handleBiblePreferenceChange('on')}
                                    className={`px-3 py-1 pointer-coarse:min-h-11 text-xs rounded transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ${biblePreference === 'on' ? 'bg-background shadow-sm font-medium text-success' : 'hover:bg-background/50 text-muted-foreground'}`}
                                >
                                    On
                                </button>
                                <button
                                    type="button"
                                    aria-pressed={biblePreference === 'off'}
                                    data-testid="lexicon-pref-off"
                                    onClick={() => handleBiblePreferenceChange('off')}
                                    className={`px-3 py-1 pointer-coarse:min-h-11 text-xs rounded transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ${biblePreference === 'off' ? 'bg-background shadow-sm font-medium text-destructive' : 'hover:bg-background/50 text-muted-foreground'}`}
                                >
                                    Off
                                </button>
                            </div>
                        </div>
                        <p data-testid="lexicon-pref-status" className="text-xs text-muted-foreground" aria-live="polite">
                            {describeBibleLexiconState(biblePreference, isBibleLexiconEnabled, autoBibleState)}
                        </p>
                    </div>
                )}

                {/* List */}
                <div data-testid="lexicon-rules-list" className="space-y-2">
                    {rules.map((rule, index) => (
                        <div key={rule.id} className="flex flex-wrap sm:flex-nowrap items-center justify-between p-2 bg-card rounded border border-border">
                            {editingRule && editingRule.id === rule.id ? (
                                <RuleForm
                                    draft={editingRule}
                                    onChange={updateDraft}
                                    onSave={handleSave}
                                    onCancel={closeForm}
                                    cancelLabel="Cancel editing"
                                    showPriority={scope === 'book'}
                                    error={formError}
                                    isSaving={isSaving}
                                />
                            ) : (
                                <RuleRow
                                    rule={rule}
                                    index={index}
                                    isLast={index === rules.length - 1}
                                    onMove={moveRule}
                                    onEdit={editRule}
                                    onDelete={handleDelete}
                                />
                            )}
                        </div>
                    ))}

                    {rules.length === 0 && !isAdding && (
                        <div className="text-center py-8 text-muted-foreground text-sm">
                            {scopeCount > 0 ? (
                                <>
                                    <p>No rules for this language. {countRules(scopeCount)} hidden by the language filter.</p>
                                    <Button variant="link" size="sm" onClick={() => setLanguageFilter('all')}>Show all languages</Button>
                                </>
                            ) : scope === 'book'
                                ? 'No rules for this book yet. Rules added here apply only to this book.'
                                : 'No pronunciation rules yet. Add one to change how a word or name is read aloud.'}
                        </div>
                    )}
                </div>

                {/* Add New */}
                {isAdding ? (
                    <div className="flex flex-col p-2 border rounded bg-card border-border">
                        <RuleForm
                            draft={editingRule ?? {}}
                            onChange={updateDraft}
                            onSave={handleSave}
                            onCancel={closeForm}
                            cancelLabel="Cancel adding"
                            showPriority={scope === 'book'}
                            error={formError}
                            isSaving={isSaving}
                        />
                    </div>
                ) : (
                    <Button data-testid="lexicon-add-rule-btn" onClick={startAdding} variant="outline" className="w-full flex items-center justify-center gap-2 text-sm">
                        <Plus size={16} /> Add Rule
                    </Button>
                )}

                {/* Test Area */}
                <div className="mt-8 pt-4 border-t border-border">
                    <h4 className="text-xs font-semibold mb-2 text-muted-foreground uppercase">Test Pronunciation</h4>
                    <div className="flex flex-col gap-2">
                        <input
                            data-testid="lexicon-test-input"
                            aria-label="Test sentence"
                            className="w-full border p-2 rounded text-sm pointer-coarse:text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring bg-background border-input text-foreground"
                            placeholder="Type a sentence containing your words..."
                            value={testInput}
                            onChange={e => {
                                setTestInput(e.target.value);
                                clearTestResult();
                            }}
                            onKeyDown={e => {
                                if (e.key === 'Enter' && !e.nativeEvent.isComposing && testInput.trim()) void handleReplaceAll();
                            }}
                            enterKeyHint="go"
                        />
                        <div className="flex flex-wrap gap-2">
                            <Button
                                data-testid="lexicon-test-current-btn"
                                onClick={handleReplaceCurrent}
                                variant="outline"
                                size="sm"
                                disabled={!editingRule || !testInput.trim()}
                                title="Replace using only the current rule being edited"
                            >
                                <RefreshCw size={14} className="mr-2" /> Current
                            </Button>
                            <Button
                                data-testid="lexicon-test-all-btn"
                                onClick={handleReplaceAll}
                                disabled={!testInput.trim()}
                                variant="outline"
                                size="sm"
                                title="Replace using all rules (including current edits)"
                            >
                                <RefreshCw size={14} className="mr-2" /> All Rules
                            </Button>
                            <Button
                                data-testid="lexicon-play-btn"
                                onClick={handlePlay}
                                disabled={!testInput.trim()}
                                variant="outline"
                                size="sm"
                                title="Play the processed text"
                            >
                                <Play size={14} className="mr-2" /> Play
                            </Button>
                        </div>
                    </div>
                    <div role="status" className="mt-2 text-sm text-muted-foreground break-words">
                        {testOutput && (
                            <>
                                <div>Processed: <span className="italic text-foreground">{testOutput}</span></div>
                                {testTrace.length === 0 && <div className="text-xs">No rule matched this text.</div>}
                            </>
                        )}
                    </div>

                    {testTrace.length > 0 && (
                        <div className="mt-4 flex flex-col gap-2">
                            <h5 className="text-xs font-semibold text-muted-foreground uppercase">Transformation Steps</h5>
                            <div className="border rounded border-border bg-muted/30 divide-y divide-border text-xs max-h-[200px] overflow-y-auto">
                                {testTrace.map((item, idx) => {
                                    const isBible = item.rule.id.startsWith('bible-');
                                    return (
                                        <div key={idx} className="p-2 flex flex-col gap-1">
                                            <div className="flex items-center gap-2">
                                                {isBible ? (
                                                    <span className="bg-primary/10 text-primary px-1 rounded text-[10px] uppercase font-bold shrink-0">Bible</span>
                                                ) : (
                                                    <span className="bg-muted text-muted-foreground px-1 rounded text-[10px] uppercase font-bold shrink-0">Rule</span>
                                                )}

                                                {isBible || !rulesMap[item.rule.id] ? (
                                                    <span className="font-mono text-muted-foreground truncate" title={`${item.rule.original} → ${item.rule.replacement}`}>
                                                        {item.rule.original} &rarr; {item.rule.replacement}
                                                    </span>
                                                ) : (
                                                    <button
                                                        onClick={() => startEditing(rulesMap[item.rule.id])}
                                                        className="font-mono font-semibold text-primary hover:underline truncate text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 rounded"
                                                        title="Click to edit rule"
                                                    >
                                                        {item.rule.original} &rarr; {item.rule.replacement}
                                                    </button>
                                                )}
                                            </div>
                                            <div className="pl-2 border-l-2 border-border ml-1">
                                                <div className="text-muted-foreground break-words">
                                                    <span className="italic text-foreground/90">{item.after}</span>
                                                </div>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}
                </div>
            </div>
        </UiDialog>
    );
});
