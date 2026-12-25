import React, { useState } from 'react';
import { Button } from './ui/Button';
import { DataRecoveryView } from './settings/DataRecoveryView';

interface SafeModeViewProps {
  /** The error that caused safe mode. */
  error: unknown;
  /** Callback to reset the database (destructive). */
  onReset: () => void;
  /** Callback to retry initialization. */
  onRetry: () => void;
  /** Further ways out, shown under the buttons. */
  children?: React.ReactNode;
}

/**
 * A fallback view displayed when critical initialization fails (e.g. Database error).
 * Offers options to retry, to save the raw library data first, or to perform a
 * destructive reset. (The library itself lives in a database of its own, so it
 * is usually still readable when the one that failed here is not.)
 *
 * @param props - Component props.
 * @returns The Safe Mode UI.
 */
export const SafeModeView: React.FC<SafeModeViewProps> = ({ error, onReset, onRetry, children }) => {
  const [showRecovery, setShowRecovery] = useState(false);

  if (showRecovery) {
    return (
      <div className="flex flex-col items-center justify-center min-h-screen bg-background text-foreground p-4">
        <div className="w-full max-w-4xl h-[80vh] flex flex-col items-stretch gap-4">
          <Button onClick={() => setShowRecovery(false)} variant="outline" className="self-start">
            Back to Safe Mode
          </Button>
          <div className="flex-1 min-h-0 overflow-hidden">
            <DataRecoveryView />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center justify-center min-h-screen bg-background text-foreground p-6 text-center">
      <h1 className="text-3xl font-bold text-destructive mb-4">Safe Mode</h1>
      <p className="text-lg text-muted-foreground mb-6 max-w-md">
        The application failed to initialize the database. This might be due to corruption or a storage error.
      </p>

      <div className="bg-card border border-border p-4 rounded-md mb-8 max-w-lg w-full text-left overflow-auto max-h-48">
        <p className="text-sm font-mono text-destructive">
          {error instanceof Error ? error.message : String(error)}
        </p>
        {error instanceof Error && error.stack && (
          <pre className="text-xs text-muted-foreground mt-2 whitespace-pre-wrap">
            {error.stack}
          </pre>
        )}
      </div>

      <div className="flex flex-col gap-4 sm:flex-row">
        <Button onClick={onRetry} variant="secondary">
          Try Again
        </Button>
        <Button onClick={() => setShowRecovery(true)} variant="outline">
          Open Recovery Tool
        </Button>
        <Button onClick={onReset} variant="destructive">
          Reset Database (Data Loss)
        </Button>
      </div>
      {children}
    </div>
  );
};
