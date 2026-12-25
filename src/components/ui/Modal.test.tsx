import { useState } from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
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
  });
});
