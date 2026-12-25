import React, { useState, useRef } from 'react';
import { useTTSSettingsStore } from '@store/useTTSSettingsStore';
import { useShallow } from 'zustand/react/shallow';
import { DEFAULT_ALWAYS_MERGE, DEFAULT_SENTENCE_STARTERS } from '@lib/tts/TextSegmenter';
import { X, Plus, RotateCcw, Download, Upload } from 'lucide-react';
import { SimpleListCSV, decodeCsvBytes } from '@lib/tts/CsvUtils';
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

/**
 * A generic component to manage a list of strings (add, remove, reset, import/export).
 */
const StringListManager: React.FC<StringListManagerProps> = ({
    title, description, items, onItemsChange, defaults, placeholder, importHeader, exportFilename, validateItem
}) => {
    const [newItem, setNewItem] = useState('');
    const [error, setError] = useState<string | null>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);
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
            setNewItem('');
            return;
        }

        onItemsChange([...items, newItem.trim()]);
        setNewItem('');
    };

    const handleRemove = (item: string) => {
        onItemsChange(items.filter(i => i !== item));
    };

    const handleReset = () => {
        setError(null);
        onItemsChange(defaults);
    };

    const handleDownload = () => {
        const csvContent = SimpleListCSV.generate(items, importHeader);
        // Excel reads a BOM-less CSV in the system code page (GBK/Big5 on
        // Chinese Windows), so non-ASCII lists need one. Import strips it.
        const bom = /[^\u0000-\u007f]/.test(csvContent) ? '\uFEFF' : '';
        const blob = new Blob([bom, csvContent], { type: 'text/csv;charset=utf-8;' });
        const link = document.createElement('a');
        if (link.download !== undefined) {
            const url = URL.createObjectURL(blob);
            link.setAttribute('href', url);
            link.setAttribute('download', exportFilename);
            link.style.visibility = 'hidden';
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
            URL.revokeObjectURL(url);
        }
    };

    const handleUploadClick = () => {
        fileInputRef.current?.click();
    };

    const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
        setError(null);
        const file = event.target.files?.[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onload = async (e) => {
            // By its bytes: Excel on a Chinese Windows saves CSV as GBK, not UTF-8.
            const text = decodeCsvBytes(e.target?.result as ArrayBuffer);
            if (!text) return;

            const lines = SimpleListCSV.parse(text, importHeader);

            if (lines.length === 0) {
                showToast('abbrev.import.empty', 'info');
                return;
            }

            if (validateItem) {
                const invalidItems = lines.filter(item => validateItem(item) !== null);
                if (invalidItems.length > 0) {
                    showToast({ key: 'abbrev.import.skippedInvalid', params: { count: invalidItems.length } }, 'info');
                    // Drop the invalid items and offer to import only the valid ones
                    const validLines = lines.filter(item => validateItem(item) === null);
                    if (await confirm({
                        titleKey: 'abbrev.import.replaceValid.title',
                        bodyKey: 'abbrev.import.replaceValid.body',
                        params: { validCount: validLines.length, invalidCount: invalidItems.length },
                    })) {
                        onItemsChange(validLines);
                    }
                    if (fileInputRef.current) {
                        fileInputRef.current.value = '';
                    }
                    return;
                }
            }

            if (await confirm({
                titleKey: 'abbrev.import.replace.title',
                bodyKey: 'abbrev.import.replace.body',
                params: { count: lines.length },
            })) {
                onItemsChange(lines);
            }

            // Reset input
            if (fileInputRef.current) {
                fileInputRef.current.value = '';
            }
        };
        reader.readAsArrayBuffer(file);
    };

    return (
        <div className="mb-6 last:mb-0">
            <div>
                <h4 className="text-xs font-semibold text-muted-foreground mb-1 uppercase">{title}</h4>
                <p className="text-[10px] text-muted-foreground mb-2">
                    {description}
                </p>

                <div className="flex flex-col gap-1 mb-2">
                    <div className="flex gap-2">
                        <input
                            type="text"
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
                            className={`flex-1 text-xs p-1 border rounded bg-background text-foreground ${error ? 'border-red-500' : 'border-border'}`}
                        />
                        <Button
                            size="icon"
                            onClick={handleAdd}
                            disabled={!newItem.trim()}
                            className="h-7 w-7"
                            aria-label={`Add to ${title}`}
                        >
                            <Plus className="w-4 h-4" />
                        </Button>
                    </div>
                    {error && <span className="text-[10px] text-red-500">{error}</span>}
                </div>

                <div className="flex flex-wrap gap-2 max-h-32 overflow-y-auto p-1 border border-border rounded bg-muted/20 mb-2">
                    {items.length === 0 && (
                         <span className="text-[10px] text-muted-foreground p-1">No items set.</span>
                    )}
                    {items.map((item) => (
                        <div key={item} className="flex items-center gap-1 bg-background border border-border px-2 py-1 rounded text-xs">
                            <span>{item}</span>
                            <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => handleRemove(item)}
                                className="h-4 w-4 text-muted-foreground hover:text-red-500 hover:bg-transparent"
                                aria-label={`Remove ${item}`}
                            >
                                <X className="w-3 h-3" />
                            </Button>
                        </div>
                    ))}
                </div>
            </div>

            <div className="flex justify-between items-center">
                <Button
                    variant="ghost"
                    size="sm"
                    onClick={handleReset}
                    className="h-6 px-2 text-[10px] text-muted-foreground hover:text-foreground"
                >
                    <RotateCcw className="w-3 h-3 mr-1" />
                    Reset
                </Button>

                <div className="flex gap-2">
                     <Button
                        variant="ghost"
                        size="sm"
                        onClick={handleDownload}
                        className="h-6 px-2 text-[10px] text-muted-foreground hover:text-foreground"
                        title="Download CSV"
                    >
                        <Download className="w-3 h-3 mr-1" />
                        Export
                    </Button>
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={handleUploadClick}
                        className="h-6 px-2 text-[10px] text-muted-foreground hover:text-foreground"
                        title="Upload CSV"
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
             <div className="flex items-center justify-between p-2 rounded bg-muted/20">
                <div className="space-y-0.5">
                    <label htmlFor="bible-lexicon-toggle" className="text-sm font-medium">Enable Bible Abbreviations & Lexicon</label>
                    <p className="text-xs text-muted-foreground">
                        Expands 80+ biblical abbreviations (e.g., "Gen. 1:1" → "Genesis 1:1") and prevents pauses.
                        Applies automatically to books that cite scripture. To force it on or off for one book,
                        open that book's pronunciation rules and use the This Book tab.
                    </p>
                </div>
                <div className="flex items-center space-x-2">
                    <input
                        id="bible-lexicon-toggle"
                        type="checkbox"
                        checked={isBibleLexiconEnabled}
                        onChange={(e) => setBibleLexiconEnabled(e.target.checked)}
                        className="h-4 w-4 rounded border-gray-300 text-primary focus-visible:ring-primary"
                    />
                </div>
            </div>

            <StringListManager
                title="Abbreviations"
                description="These abbreviations will not trigger a new sentence when followed by a period."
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
