import { render, screen, fireEvent } from '@testing-library/react';
import { Modal, ModalContent, ModalTitle } from './Modal';
import { describe, it, expect, vi } from 'vitest';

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
