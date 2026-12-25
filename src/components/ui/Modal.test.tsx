import { useState } from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { Modal, ModalContent, ModalTitle } from './Modal';
import { Dialog } from './Dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from './DropdownMenu';

function Host({ autoFocusInput = false }: { autoFocusInput?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>Open</button>
      <DropdownMenu>
        <DropdownMenuTrigger>More</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem onSelect={() => setOpen(true)}>Rename</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog isOpen={open} onClose={() => setOpen(false)} title="Rename book">
        <input aria-label="Name" autoFocus={autoFocusInput} />
      </Dialog>
    </>
  );
}

describe('Modal', () => {
  describe('regression: closing a dialog dropped keyboard focus on the page body', () => {
    it.each([false, true])('returns focus to the button that opened it (autofocused input: %s)', async (autoFocusInput) => {
      render(<Host autoFocusInput={autoFocusInput} />);
      const opener = screen.getByRole('button', { name: 'Open' });
      opener.focus();
      fireEvent.click(opener);
      const dialog = await screen.findByRole('dialog');
      await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement));

      fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
      await waitFor(() => expect(opener).toHaveFocus());
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('returns focus to the menu trigger when opened from a menu item', async () => {
      render(<Host />);
      const trigger = screen.getByRole('button', { name: 'More' });
      trigger.focus();
      fireEvent.keyDown(trigger, { key: 'Enter' });
      const item = await screen.findByRole('menuitem', { name: 'Rename' });
      item.focus();
      fireEvent.click(item);
      const dialog = await screen.findByRole('dialog');
      await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement));

      fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
      await waitFor(() => expect(trigger).toHaveFocus());
    });

    it.each([false, true])('returns focus past a dialog that opened it and closed at the same moment (button blurred: %s)', async (blurs) => {
      function TwoStep() {
        const [step, setStep] = useState<'none' | 'preview' | 'replace'>('none');
        return (
          <>
            <button onClick={() => setStep('preview')}>Card</button>
            <Dialog isOpen={step === 'preview'} onClose={() => setStep('none')} title="Preview">
              <button
                onClick={(e) => {
                  // Some browsers drop focus as the button is disabled on the way out.
                  if (blurs) e.currentTarget.blur();
                  setStep('replace');
                }}
              >
                Replace
              </button>
            </Dialog>
            <Dialog isOpen={step === 'replace'} onClose={() => setStep('none')} title="Replace Book?" />
          </>
        );
      }
      render(<TwoStep />);
      const card = screen.getByRole('button', { name: 'Card' });
      card.focus();
      fireEvent.click(card);
      const replace = await screen.findByRole('button', { name: 'Replace' });
      replace.focus();
      fireEvent.click(replace);
      const dialog = await screen.findByRole('dialog', { name: 'Replace Book?' });
      await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement));

      fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
      await waitFor(() => expect(card).toHaveFocus());
    });
  });
});

describe('regression: Escape during IME composition closing the Modal', () => {
  const open = (onOpenChange: (next: boolean) => void) =>
    render(
      <Modal open onOpenChange={onOpenChange}>
        <ModalContent aria-describedby={undefined}>
          <ModalTitle>Edit note</ModalTitle>
          <input aria-label="note" />
        </ModalContent>
      </Modal>,
    );

  it('stays open while pinyin is being composed', () => {
    const onOpenChange = vi.fn();
    open(onOpenChange);

    fireEvent.keyDown(screen.getByLabelText('note'), { key: 'Escape', isComposing: true });

    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('still closes on a plain Escape', () => {
    const onOpenChange = vi.fn();
    open(onOpenChange);

    fireEvent.keyDown(screen.getByLabelText('note'), { key: 'Escape' });

    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
