/**
 * Dictionary settings panel: pronunciation lexicon +
 * segmentation/abbreviation rules.
 */
import React, { useState } from 'react';
import { Button } from '@components/ui/Button';
import { LexiconManager } from '@components/reader/LexiconManager';
import { useReaderUIStore } from '@store/useReaderUIStore';
import { TTSAbbreviationSettings } from '@components/reader/TTSAbbreviationSettings';

const DictionaryPanel: React.FC = () => {
  const [isLexiconOpen, setIsLexiconOpen] = useState(false);
  const hasOpenBook = useReaderUIStore((state) => !!state.currentBookId);

  return (
    <div className="space-y-8">
      <div className="space-y-4">
        <h3 className="text-lg font-medium">Pronunciation Lexicon</h3>
        <p className="text-sm text-muted-foreground">
          {hasOpenBook
            ? 'Choose how words and names are read aloud, in every book or only in this one.'
            : 'Choose how words and names are read aloud in every book. For rules that apply to one book, open that book and come back to these settings.'}
        </p>
        <Button onClick={() => setIsLexiconOpen(true)}>Manage Rules</Button>
        <LexiconManager open={isLexiconOpen} onOpenChange={setIsLexiconOpen} />
      </div>

      <div className="border-t pt-4 space-y-4">
        <h3 className="text-lg font-medium">Text Segmentation &amp; Abbreviations</h3>
        <p className="text-sm text-muted-foreground">
          Define abbreviations that should not trigger a sentence break, and enable built-in lexicon packs.
        </p>
        <TTSAbbreviationSettings />
      </div>
    </div>
  );
};

export default DictionaryPanel;
