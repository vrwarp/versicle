import React, { useState } from 'react';
import { Button } from './ui/Button';
import { DataRecoveryView } from './settings/DataRecoveryView';

interface SafeModeViewProps {
  /** The error that caused safe mode. */
  error: unknown;
  /** Callback to reset the database (destructive). */
  onReset: () => void;
  /** The confirmed reset is running. */
  resetting?: boolean;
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
export const SafeModeView: React.FC<SafeModeViewProps> = ({ error, onReset, onRetry, resetting = false, children }) => {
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
      <p role="alert" className="text-lg text-muted-foreground mb-6 max-w-md">
        Versicle could not open your library. Try again first: this is often temporary, for example when
        storage is full or another tab is still open. Resetting deletes the books and notes on this device.
      </p>

      <div className="flex flex-col gap-4 sm:flex-row">
        <Button onClick={onRetry} disabled={resetting}>
          Try Again
        </Button>
        <Button onClick={() => setShowRecovery(true)} disabled={resetting} variant="outline">
          Open Recovery Tool
        </Button>
        <Button onClick={onReset} disabled={resetting} variant="destructive">
          {resetting ? 'Deleting…' : 'Reset Database (Data Loss)'}
        </Button>
      </div>
      {children}

      <div className="bg-card border border-border p-4 rounded-md mt-8 max-w-lg w-full text-left overflow-auto max-h-48">
        <p className="text-sm font-mono text-destructive break-words">
          {error instanceof Error ? error.message : String(error)}
        </p>
        {error instanceof Error && error.stack && (
          <details className="mt-2 text-xs text-muted-foreground">
            <summary className="cursor-pointer py-2">Technical details</summary>
            <pre className="whitespace-pre-wrap break-words">{error.stack}</pre>
          </details>
        )}
      </div>
    </div>
  );
};
