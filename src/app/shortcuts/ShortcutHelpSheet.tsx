import React, { useSyncExternalStore } from 'react';
import {
  Modal,
  ModalContent,
  ModalDescription,
  ModalHeader,
  ModalTitle,
} from '@components/ui/Modal';
import { formatMessage } from '@kernel/locale/messages';
import { keyboardShortcutService } from './KeyboardShortcutService';

/** Display label for a `KeyboardEvent.key` value. */
function keyLabel(key: string): string {
  switch (key) {
    case ' ': return 'Space';
    case 'ArrowLeft': return '←';
    case 'ArrowRight': return '→';
    case 'ArrowUp': return '↑';
    case 'ArrowDown': return '↓';
    case 'Escape': return 'Esc';
    default: return key.length === 1 ? key.toUpperCase() : key;
  }
}

/** What a screen reader says for a key shown as a symbol. */
const SPOKEN_KEYS: Record<string, string> = {
  ArrowLeft: 'Left arrow',
  ArrowRight: 'Right arrow',
  ArrowUp: 'Up arrow',
  ArrowDown: 'Down arrow',
  '?': 'Question mark',
};

interface ShortcutHelpSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * The `?` help sheet: GENERATED from the live registrations'
 * descriptionKeys — registering a shortcut documents it; there is no
 * second list to forget.
 */
export const ShortcutHelpSheet: React.FC<ShortcutHelpSheetProps> = ({ open, onOpenChange }) => {
  const registrations = useSyncExternalStore(
    (notify) => keyboardShortcutService.subscribe(notify),
    () => keyboardShortcutService.getRegistrations(),
    () => keyboardShortcutService.getRegistrations(),
  );

  const documented = registrations.filter((r) => r.descriptionKey);

  const inReader = documented.some((r) => r.scope !== 'global');

  return (
    <Modal open={open} onOpenChange={onOpenChange}>
      <ModalContent data-testid="shortcut-help-sheet" className="max-w-md"
        {...(inReader ? { 'aria-describedby': undefined } : {})}
      >
        <ModalHeader>
          <ModalTitle>{formatMessage('shortcuts.help.title')}</ModalTitle>
          {!inReader && (
            <ModalDescription>{formatMessage('shortcuts.help.moreInReader')}</ModalDescription>
          )}
        </ModalHeader>
        <ul className="space-y-2">
          {documented.map((registration) => (
            <li key={registration.id} className="flex items-center justify-between gap-4 text-sm">
              <span>{formatMessage(registration.descriptionKey!)}</span>
              <kbd className="shrink-0 rounded border border-border bg-muted px-2 py-0.5 font-mono text-xs">
                {SPOKEN_KEYS[registration.key] ? (
                  <>
                    <span aria-hidden="true">{keyLabel(registration.key)}</span>
                    <span className="sr-only">{SPOKEN_KEYS[registration.key]}</span>
                  </>
                ) : (
                  keyLabel(registration.key)
                )}
              </kbd>
            </li>
          ))}
        </ul>
      </ModalContent>
    </Modal>
  );
};
