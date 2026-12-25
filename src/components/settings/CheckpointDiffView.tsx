import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { DiffResult } from '@domains/sync/checkpoints/CheckpointInspector';
import { ChevronDown, ChevronRight, Plus, Minus, RefreshCw, Maximize2, Download } from 'lucide-react';
import { Button } from '../ui/Button';
import { Modal, ModalContent, ModalHeader, ModalTitle, ModalDescription } from '../ui/Modal';
import { JsonDiffViewer } from './JsonDiffViewer';

/** What a backup or restore is doing, or how it ended. */
export interface RecoveryStatus {
  text: string;
  failed?: boolean;
}

interface CheckpointDiffViewProps {
  diffData: Record<string, DiffResult>;
  onConfirm: () => void;
  onCancel: () => void;
  onBackup: () => void;
  isRestoring: boolean;
  /** Sync is on: the restore goes into a new cloud library — say so. */
  usesNewCloudLibrary?: boolean;
  /** The restore or backup started from this view. */
  status?: RecoveryStatus | null;
}

/** "readingState" -> "Reading state" */
const storeLabel = (name: string) => {
  const words = name.replace(/([a-z0-9])([A-Z])/g, (_, a: string, b: string) => `${a} ${b.toLowerCase()}`);
  return words.charAt(0).toUpperCase() + words.slice(1);
};

const preview = (value: unknown) => {
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  return text.length > 50 ? `${text.substring(0, 50)}…` : text;
};

/**
 * What a person would call this record: a book's or list entry's title, a
 * device's name, the highlighted words. Record keys are mostly generated ids.
 */
const recordName = (value: unknown): string | null => {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  for (const field of ['title', 'name', 'text', 'original']) {
    const name = record[field];
    if (typeof name === 'string' && name.trim() !== '') return name.trim();
  }
  return null;
};

type SelectedDiff = { title: string; old: unknown; new: unknown };

/** A one-line, ellipsized preview: the full value belongs to the detail dialog. */
const PREVIEW_CHARS = 500;
const previewJson = (value: unknown) => JSON.stringify(value)?.slice(0, PREVIEW_CHARS);

const renderDiffSection = (title: string, data: Record<string, unknown>, colorClass: string, icon: React.ReactNode) => {
  if (Object.keys(data).length === 0) return null;
  return (
    <div className={`mt-2 p-2 rounded border ${colorClass} bg-opacity-10 text-xs`}>
      <div className="flex items-center gap-2 font-medium mb-1">
        {icon} {title} ({Object.keys(data).length})
      </div>
      <div className="pl-6 space-y-1">
        {Object.entries(data).map(([key, value]) => {
          const name = recordName(value);
          return (
            <div key={key} className="truncate">
              {name !== null ? (
                <>
                  <span className="font-medium">{name}</span> <span className="font-mono opacity-70">{key}</span>
                </>
              ) : (
                <>
                  <span className="font-mono opacity-70">{key}:</span> {preview(value)}
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};

const renderModifiedSection = (
  data: Record<string, { old: unknown; new: unknown }>,
  setSelectedDiff: (diff: SelectedDiff) => void,
) => {
  if (Object.keys(data).length === 0) return null;
  return (
    <div className="mt-2 p-2 rounded border border-primary/20 bg-primary/10 text-xs">
      <div className="flex items-center gap-2 font-medium mb-1 text-primary">
        <RefreshCw className="w-3 h-3" /> Modified ({Object.keys(data).length})
      </div>
      <div className="pl-6 space-y-2">
        {Object.entries(data).map(([key, value]) => {
          const name = recordName(value.new) ?? recordName(value.old) ?? key;
          const openDetails = () => setSelectedDiff({ title: name, old: value.old, new: value.new });
          return (
          <div key={key} className="group relative">
            <div className="font-mono opacity-70 mb-0.5 flex items-center gap-2">
              <span className="min-w-0 break-all">{name}:</span>
              <Button
                variant="ghost"
                size="icon"
                className="h-5 w-5 shrink-0 [@media(hover:none)]:h-11 [@media(hover:none)]:w-11 opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none transition-opacity hover:bg-primary/20 rounded"
                onClick={openDetails}
                title="View detailed diff"
                aria-label={`View detailed diff for ${name}`}
              >
                <Maximize2 className="w-3 h-3 text-primary" />
              </Button>
            </div>
            <div
              className="grid grid-cols-2 gap-2 text-[10px] cursor-pointer hover:opacity-80 transition-opacity"
              onClick={openDetails}
            >
              <div className="bg-destructive/10 p-1 rounded text-destructive truncate">
                - {previewJson(value.old)}
              </div>
              <div className="bg-success/10 p-1 rounded text-success truncate">
                + {previewJson(value.new)}
              </div>
            </div>
          </div>
          );
        })}
      </div>
    </div>
  );
};

export const CheckpointDiffView: React.FC<CheckpointDiffViewProps> = ({
  diffData,
  onConfirm,
  onCancel,
  onBackup,
  usesNewCloudLibrary = false,
  isRestoring,
  status
}) => {
  const headingRef = useRef<HTMLHeadingElement>(null);
  // The button that opened this view is gone; start reading from its heading.
  useEffect(() => {
    headingRef.current?.focus();
  }, []);
  const hasAnyChange = Object.values(diffData).some((result) =>
    [result.added, result.removed, result.modified].some((group) => Object.keys(group).length > 0));
  const [expandedStores, setExpandedStores] = useState<Set<string>>(new Set());
  const [selectedDiff, setSelectedDiff] = useState<SelectedDiff | null>(null);

  // Every entry of every store is stringified here: opening or closing the
  // detail dialog, or a restore starting, must not redo it.
  const storeSections = useMemo(
    () => Object.entries(diffData).map(([storeName, result]) => {
      const hasChanges = Object.keys(result.added).length > 0 ||
        Object.keys(result.removed).length > 0 ||
        Object.keys(result.modified).length > 0;

      if (!hasChanges) {
        return (
          <div key={storeName} className="p-2 border rounded bg-muted/20 opacity-60">
            <div className="flex items-center justify-between">
              <span className="font-medium break-all">{storeLabel(storeName)}</span>
              <span className="text-xs text-muted-foreground">No changes</span>
            </div>
          </div>
        );
      }

      const isExpanded = expandedStores.has(storeName);

      return (
        <div key={storeName} className="border rounded-lg overflow-hidden">
          <button
            className="w-full flex items-center justify-between p-3 bg-muted/30 hover:bg-muted/50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset"
            onClick={() => setExpandedStores((prev) => {
              const next = new Set(prev);
              if (!next.delete(storeName)) next.add(storeName);
              return next;
            })}
            aria-expanded={isExpanded}
            aria-controls={`diff-section-${storeName}`}
            aria-label={`${storeLabel(storeName)}: ${Object.keys(result.added).length} added, ${Object.keys(result.removed).length} removed, ${Object.keys(result.modified).length} modified`}
          >
            <div className="flex items-center gap-2">
              {isExpanded ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
              <span className="font-medium break-all">{storeLabel(storeName)}</span>
            </div>
            <div className="flex items-center gap-2 text-xs">
              {Object.keys(result.added).length > 0 && <span className="text-success font-bold">+{Object.keys(result.added).length}</span>}
              {Object.keys(result.removed).length > 0 && <span className="text-destructive font-bold">-{Object.keys(result.removed).length}</span>}
              {Object.keys(result.modified).length > 0 && <span className="text-primary font-bold">~{Object.keys(result.modified).length}</span>}
            </div>
          </button>

          {isExpanded && (
            <div id={`diff-section-${storeName}`} className="p-3 border-t space-y-2">
              {renderDiffSection('To Be Recovered (Added)', result.added, 'border-success/20 bg-success/10 text-success', <Plus className="w-3 h-3" />)}
              {renderDiffSection('To Be Lost (Removed)', result.removed, 'border-destructive/20 bg-destructive/10 text-destructive', <Minus className="w-3 h-3" />)}
              {renderModifiedSection(result.modified, setSelectedDiff)}
            </div>
          )}
        </div>
      );
    }),
    [diffData, expandedStores],
  );

  return (
    <>
      <div className="flex flex-col h-full min-h-0">
        <div className="p-4 border-b">
          <h3 ref={headingRef} tabIndex={-1} className="text-lg font-semibold focus:outline-none">Checkpoint Inspection</h3>
          <p className="text-sm text-muted-foreground">
            Review changes before restoring. This action will overwrite your current library.
            {usesNewCloudLibrary && (
              <>
                {' '}Because cloud sync is on, the restored library goes into a new cloud library. Your
                current one is left as it is, and your other devices keep using it until you switch them
                in Sync &amp; Cloud.
              </>
            )}
          </p>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {!hasAnyChange && (
            <p className="text-sm font-medium">
              This checkpoint matches your current library. Restoring it would change nothing.
            </p>
          )}
          {storeSections}
        </div>

        {status && (
          <p role={status.failed ? 'alert' : 'status'} className={`px-4 py-2 border-t text-sm ${status.failed ? 'text-destructive' : ''}`}>
            {status.text}
          </p>
        )}

        <div className="p-4 border-t bg-muted/10 flex flex-col-reverse sm:flex-row justify-between gap-3">
          <Button variant="outline" className="w-full sm:w-auto" onClick={onBackup} disabled={isRestoring}>
            <Download className="w-4 h-4 mr-2" />
            Backup Current State
          </Button>
          <div className="flex flex-col-reverse sm:flex-row gap-2 w-full sm:w-auto">
            <Button variant="ghost" className="w-full sm:w-auto" onClick={onCancel} disabled={isRestoring}>
                Cancel
            </Button>
            <Button variant="destructive" className="w-full sm:w-auto" onClick={onConfirm} disabled={isRestoring}>
                {isRestoring ? 'Restoring...' : 'Confirm Restore'}
            </Button>
          </div>
        </div>
      </div>

      <Modal open={!!selectedDiff} onOpenChange={(open) => !open && setSelectedDiff(null)}>
        <ModalContent className="max-w-4xl max-h-[85vh] flex flex-col">
          <ModalHeader>
            <ModalTitle>Diff: {selectedDiff?.title}</ModalTitle>
            <ModalDescription className="sr-only">Detailed comparison of changes</ModalDescription>
          </ModalHeader>

          {selectedDiff && (
            <div className="flex-1 min-h-0 overflow-hidden">
              <JsonDiffViewer oldValue={selectedDiff.old} newValue={selectedDiff.new} className="h-full border-none shadow-none" />
            </div>
          )}

          <div className="flex justify-end gap-2 mt-4">
            <Button variant="outline" onClick={() => setSelectedDiff(null)}>
              Close
            </Button>
          </div>
        </ModalContent>
      </Modal>
    </>
  );
};
