import { render, screen, fireEvent } from '@testing-library/react';
import { Sheet, SheetContent, SheetTitle } from './Sheet';
import { describe, it, expect, vi } from 'vitest';

describe('regression: Escape during IME composition closing the Sheet', () => {
  const open = (onOpenChange: (next: boolean) => void) =>
    render(
      <Sheet open onOpenChange={onOpenChange}>
        <SheetContent aria-describedby={undefined}>
          <SheetTitle>Edit note</SheetTitle>
          <input aria-label="note" />
        </SheetContent>
      </Sheet>,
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
