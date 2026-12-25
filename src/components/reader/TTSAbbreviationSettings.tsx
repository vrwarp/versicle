import React, { useState, useRef, useId, useMemo } from 'react';
import { useTTSSettingsStore } from '@store/useTTSSettingsStore';
import { useShallow } from 'zustand/react/shallow';
import { DEFAULT_ALWAYS_MERGE, DEFAULT_SENTENCE_STARTERS } from '@lib/tts/TextSegmenter';
import { X, Plus, RotateCcw, Download, Upload } from 'lucide-react';
import { SimpleListCSV, decodeCsvBytes } from '@lib/tts/CsvUtils';
import { exportFile, isExportCancelled } from '@lib/export';
import { formatNumber } from '@kernel/locale/format';
import { Button } from '../ui/Button';
import { useConfirm } from '../ui/ConfirmDialog';
import { useToastStore } from '@store/useToastStore';

interface StringListManagerProps {
    /** Title of the list section. */
    title: string;
    /** Description/Help text. */
    description: string;
    /** The list of string items. */
    items: string[];
    /** Callback to update the list. */
    onItemsChange: (items: string[]) => void;
    /** Default list for reset. */
    defaults: string[];
    /** Placeholder for the input field. */
    placeholder: string;
    /** Header used for CSV import/export. */
    importHeader: string;
    /** Filename for export. */
    exportFilename: string;
    /** Optional validation function for new items. Returns error message or null. */
    validateItem?: (item: string) => string | null;
}

const countEntries = (count: number) => `${formatNumber(count)} ${count === 1 ? 'entry' : 'entries'}`;

/**
 * A generic component to manage a list of strings (add, remove, reset, import/export).
 */
const StringListManager: React.FC<StringListManagerProps> = ({
    title, description, items, onItemsChange, defaults, placeholder, importHeader, exportFilename, validateItem
}) => {
    const [newItem, setNewItem] = useState('');
    const [error, setError] = useState<string | null>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const newItemRef = useRef<HTMLInputElement>(null);
    const errorId = useId();
    const confirm = useConfirm();
    const showToast = useToastStore((state) => state.showToast);

    const handleAdd = () => {
        setError(null);
        if (!newItem.trim()) return;

        if (validateItem) {
            const validationError = validateItem(newItem.trim());
            if (validationError) {
                setError(validationError);
                return;
            }
        }

        if (items.includes(newItem.trim())) {
            setError(`“${newItem.trim()}” is already in the list.`);
            return;
        }

        onItemsChange([...items, newItem.trim()]);
        setNewItem('');
    };

    // Memoized: the add field re-renders this component on every keystroke, and
    // an imported list can hold hundreds of items.
    const chips = useMemo(() => {
        const handleRemove = (item: string, button: HTMLElement) => {
            onItemsChange(items.filter(i => i !== item));
            // The pressed button is gone; keep keyboard focus in the list, or at
            // the field above it once the list is empty.
            const row = button.parentElement;
            const next = (row?.nextElementSibling ?? row?.previousElementSibling)?.querySelector('button');
            (next ?? newItemRef.current)?.focus();
        };
        return items.map((item) => (
            <div key={item} className="flex max-w-full items-center gap-1 bg-background border border-border px-2 py-1 rounded text-xs">
                <span className="min-w-0 break-words">{item}</span>
                <Button
                    variant="ghost"
                    size="icon"
                    onClick={(e) => handleRemove(item, e.currentTarget)}
                    className="h-4 w-4 pointer-coarse:h-9 pointer-coarse:w-9 shrink-0 text-muted-foreground hover:text-destructive hover:bg-transparent"
                    aria-label={`Remove ${item}`}
                >
                    <X className="w-3 h-3" />
                </Button>
            </div>
        ));
    }, [items, onItemsChange]);

    const isDefault = items.length === defaults.length && items.every((item, index) => item === defaults[index]);

    const handleReset = async () => {
        if (!(await confirm({
            titleKey: 'abbrev.reset.title',
            bodyKey: 'abbrev.reset.body',
            params: { list: title },
            confirmKey: 'abbrev.reset.confirm',
            danger: true,
        }))) return;
        setError(null);
        onItemsChange(defaults);
    };

    const handleDownload = async () => {
        const csv = SimpleListCSV.generate(items, importHeader);
        try {
            await exportFile({
                filename: exportFilename,
                // Excel reads a BOM-less CSV in the system code page (GBK/Big5 on
                // Chinese Windows), so non-ASCII lists need one. Import strips it.
                data: /\P{ASCII}/u.test(csv) ? `\uFEFF${csv}` : csv,
                mimeType: 'text/csv;charset=utf-8',
            });
        } catch (error) {
            // Closing the share sheet is a choice, not a failure.
            if (!isExportCancelled(error)) showToast('abbrev.export.failed', 'error');
        }
    };

    const handleUploadClick = () => {
        fileInputRef.current?.click();
    };

    const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
        setError(null);
        const input = event.target;
        const file = input.files?.[0];
        if (!file) return;
        // Cleared up front so that every outcome lets the same file be picked again.
        input.value = '';

        const reader = new FileReader();
        reader.onerror = () => {
            showToast('abbrev.import.failed', 'error');
        };
        reader.onload = async (e) => {
            // By its bytes: Excel on a Chinese Windows saves CSV as GBK, not UTF-8.
            const data = e.target?.result as ArrayBuffer | null | undefined;
            const lines = [...new Set(SimpleListCSV.parse(data ? decodeCsvBytes(data) : '', importHeader))];
            const validLines = validateItem ? lines.filter(item => validateItem(item) === null) : lines;
            const skipped = lines.length - validLines.length;

            if (validLines.length === 0) {
                // Going on would replace the list with nothing.
                showToast({ key: 'abbrev.import.empty', params: { list: title } }, 'error');
                return;
            }

            if (await confirm({
                titleKey: skipped > 0 ? 'abbrev.import.replaceValid.title' : 'abbrev.import.replace.title',
                bodyKey: skipped > 0 ? 'abbrev.import.replaceValid.body' : 'abbrev.import.replace.body',
                params: { list: title, entries: countEntries(validLines.length), skipped: countEntries(skipped) },
                confirmKey: 'abbrev.replace.confirm',
            })) {
                onItemsChange(validLines);
                showToast(
                    { key: 'abbrev.import.done', params: { list: title, entries: countEntries(validLines.length) } },
                    'success',
                );
            }
        };
        reader.readAsArrayBuffer(file);
    };

    return (
        <div className="mb-6 last:mb-0">
            <div>
                <h4 className="text-xs font-semibold text-muted-foreground mb-1 uppercase">{title}</h4>
                <p className="text-xs text-muted-foreground mb-2">
                    {description}
                </p>

                <div className="flex flex-col gap-1 mb-2">
                    <div className="flex gap-2">
                        <input
                            ref={newItemRef}
                            type="text"
                            autoCapitalize="none"
                            autoComplete="off"
                            autoCorrect="off"
                            spellCheck={false}
                            enterKeyHint="done"
                            aria-invalid={!!error}
                            aria-describedby={error ? errorId : undefined}
                            value={newItem}
                            aria-label={`New ${title.toLowerCase()}`}
                            onChange={(e) => {
                                setNewItem(e.target.value);
                                setError(null);
                            }}
                            onKeyDown={(e) => {
                                // The Enter that commits an IME candidate belongs
                                // to the IME (Safari only marks it as keyCode 229).
                                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                                if (e.key === 'Enter') handleAdd();
                            }}
                            placeholder={placeholder}
                            className={`flex-1 min-w-0 text-xs p-1 pointer-coarse:p-2 pointer-coarse:text-base border rounded bg-background text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${error ? 'border-destructive' : 'border-border'}`}
                        />
                        <Button
                            size="icon"
                            onClick={handleAdd}
                            disabled={!newItem.trim()}
                            className="h-7 w-7 pointer-coarse:h-11 pointer-coarse:w-11"
                            aria-label={`Add to ${title}`}
                        >
                            <Plus className="w-4 h-4" />
                        </Button>
                    </div>
                    {error && <span id={errorId} role="alert" className="text-xs text-destructive">{error}</span>}
                </div>

                <div className="flex flex-wrap gap-2 max-h-32 pointer-coarse:max-h-64 overflow-y-auto p-1 border border-border rounded bg-muted/20 mb-2">
                    {items.length === 0 && (
                         <span className="text-xs text-muted-foreground p-1">Nothing in this list. Add an entry above, or use Reset to bring back the defaults.</span>
                    )}
                    {chips}
                </div>
            </div>

            <div className="flex justify-between items-center">
                <Button
                    variant="ghost"
                    size="sm"
                    onClick={handleReset}
                    disabled={isDefault}
                    title={isDefault ? 'Already the default list' : undefined}
                    aria-label={`Reset ${title}`}
                    className="h-6 pointer-coarse:h-11 px-2 text-xs text-muted-foreground hover:text-foreground"
                >
                    <RotateCcw className="w-3 h-3 mr-1" />
                    Reset
                </Button>

                <div className="flex gap-2">
                     <Button
                        variant="ghost"
                        size="sm"
                        onClick={handleDownload}
                        className="h-6 pointer-coarse:h-11 px-2 text-xs text-muted-foreground hover:text-foreground"
                        title="Download CSV"
                        aria-label={`Export ${title}`}
                    >
                        <Download className="w-3 h-3 mr-1" />
                        Export
                    </Button>
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={handleUploadClick}
                        className="h-6 pointer-coarse:h-11 px-2 text-xs text-muted-foreground hover:text-foreground"
                        title="Upload CSV"
                        aria-label={`Import ${title}`}
                    >
                        <Upload className="w-3 h-3 mr-1" />
                        Import
                    </Button>
                    <input
                        type="file"
                        accept=".csv"
                        ref={fileInputRef}
                        style={{ display: 'none' }}
                        onChange={handleFileChange}
                        data-testid={`csv-upload-${title.toLowerCase().replace(/\s+/g, '-')}`}
                        aria-label={`Upload CSV for ${title}`}
                    />
                </div>
            </div>
        </div>
    );
};

/**
 * Settings component for configuring TTS text segmentation rules.
 * Manages abbreviations, merge rules, and sentence starters.
 */
export const TTSAbbreviationSettings: React.FC = () => {
    const {
        customAbbreviations, setCustomAbbreviations,
        alwaysMerge, setAlwaysMerge,
        sentenceStarters, setSentenceStarters
    } = useTTSSettingsStore(useShallow(state => ({
        // Optimization: Prevent re-renders on TTS playback ticks
        customAbbreviations: state.customAbbreviations,
        setCustomAbbreviations: state.setCustomAbbreviations,
        alwaysMerge: state.alwaysMerge,
        setAlwaysMerge: state.setAlwaysMerge,
        sentenceStarters: state.sentenceStarters,
        setSentenceStarters: state.setSentenceStarters
    })));

    const { isBibleLexiconEnabled, setBibleLexiconEnabled } = useTTSSettingsStore(useShallow(state => ({
        isBibleLexiconEnabled: state.isBibleLexiconEnabled,
        setBibleLexiconEnabled: state.setBibleLexiconEnabled
    })));

    const defaultAbbreviations = [
        'Mr.', 'Mrs.', 'Ms.', 'Dr.', 'Prof.', 'Gen.', 'Rep.', 'Sen.', 'St.', 'vs.', 'Jr.', 'Sr.',
        'e.g.', 'i.e.'
    ];

    const validateAbbreviation = (item: string) => {
        // Allow max 2 words
        if (item.trim().split(/\s+/).length > 2) {
            return "Abbreviations cannot exceed 2 words.";
        }
        return null;
    };

    return (
        <div className="space-y-4">
             <div className="flex items-center justify-between gap-3 p-2 rounded bg-muted/20">
                <div className="space-y-0.5 min-w-0">
                    <label htmlFor="bible-lexicon-toggle" className="text-sm font-medium">Enable Bible Abbreviations & Lexicon</label>
                    <p id="bible-lexicon-description" className="text-xs text-muted-foreground">
                        Expands 80+ biblical abbreviations (e.g., "Gen. 1:1" → "Genesis 1:1") and prevents pauses.
                        Applies automatically to books that cite scripture. To force it on or off for one book,
                        open that book's pronunciation rules and use the This Book tab.
                    </p>
                </div>
                <div className="flex items-center space-x-2">
                    <input
                        id="bible-lexicon-toggle"
                        type="checkbox"
                        aria-describedby="bible-lexicon-description"
                        checked={isBibleLexiconEnabled}
                        onChange={(e) => setBibleLexiconEnabled(e.target.checked)}
                        className="h-4 w-4 pointer-coarse:h-6 pointer-coarse:w-6 rounded border-input text-primary focus-visible:ring-primary"
                    />
                </div>
            </div>

            <StringListManager
                title="Abbreviations"
                description="These abbreviations will not trigger a new sentence when followed by a period. Include the period when you add one."
                items={customAbbreviations}
                onItemsChange={setCustomAbbreviations}
                defaults={defaultAbbreviations}
                placeholder="e.g. Dr."
                importHeader="Abbreviation"
                exportFilename="abbreviations.csv"
                validateItem={validateAbbreviation}
            />

            <StringListManager
                title="Always Merge"
                description="Words that ALWAYS merge with the next sentence (e.g. titles)."
                items={alwaysMerge}
                onItemsChange={setAlwaysMerge}
                defaults={DEFAULT_ALWAYS_MERGE}
                placeholder="e.g. Mr."
                importHeader="AlwaysMerge"
                exportFilename="always_merge.csv"
                validateItem={validateAbbreviation}
            />

            <StringListManager
                title="Sentence Starters"
                description="Words that force a split (start new sentence) if they follow an abbreviation."
                items={sentenceStarters}
                onItemsChange={setSentenceStarters}
                defaults={DEFAULT_SENTENCE_STARTERS}
                placeholder="e.g. He"
                importHeader="SentenceStarter"
                exportFilename="sentence_starters.csv"
            />
        </div>
    );
};
