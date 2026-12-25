/**
 * useConfirm / ConfirmHost suite — the accessible replacement for native
 * confirm() (banned at lint ERROR).
 */
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, afterEach } from 'vitest';
import { runAxe } from '@test/harness';
import {
  ConfirmHost,
  confirmDialog,
  resetConfirmQueueForTests,
} from './ConfirmDialog';

describe('ConfirmDialog (useConfirm / confirmDialog)', () => {
  afterEach(() => {
    resetConfirmQueueForTests();
  });

  it('resolves true on confirm, rendering keyed copy with params', async () => {
    render(<ConfirmHost />);

    const promise = confirmDialog({
      titleKey: 'syncSettings.deleteWorkspace.title',
      bodyKey: 'syncSettings.deleteWorkspace.body',
      params: { name: 'My Workspace' },
      danger: true,
    });

    // Keyed title resolves WITH params (i18n ADR §2).
    expect(await screen.findByText('Delete workspace "My Workspace"?')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('confirm-dialog-confirm'));
    await expect(promise).resolves.toBe(true);
    await waitFor(() => expect(screen.queryByTestId('confirm-dialog')).toBeNull());
  });

  it('resolves false on cancel', async () => {
    render(<ConfirmHost />);
    const promise = confirmDialog({ titleKey: 'data.clearAll.title', bodyKey: 'data.clearAll.body' });
    fireEvent.click(await screen.findByTestId('confirm-dialog-cancel'));
    await expect(promise).resolves.toBe(false);
  });

  it('danger requests default the confirm label to Delete; plain ones to Confirm', async () => {
    render(<ConfirmHost />);

    const dangerous = confirmDialog({ titleKey: 'data.clearAll.title', danger: true });
    expect(await screen.findByTestId('confirm-dialog-confirm')).toHaveTextContent('Delete');
    fireEvent.click(screen.getByTestId('confirm-dialog-cancel'));
    await dangerous;

    const plain = confirmDialog({ titleKey: 'data.regenerate.title' });
    await waitFor(() =>
      expect(screen.getByTestId('confirm-dialog-confirm')).toHaveTextContent('Confirm'),
    );
    fireEvent.click(screen.getByTestId('confirm-dialog-cancel'));
    await plain;
  });

  it('queues requests: the second dialog appears after the first settles', async () => {
    render(<ConfirmHost />);

    const first = confirmDialog({ titleKey: 'data.clearAll.title' });
    const second = confirmDialog({ titleKey: 'data.regenerate.title' });

    expect(await screen.findByText('Delete ALL data?')).toBeInTheDocument();
    expect(screen.queryByText('Regenerate metadata?')).toBeNull();

    fireEvent.click(screen.getByTestId('confirm-dialog-confirm'));
    await expect(first).resolves.toBe(true);

    expect(await screen.findByText('Regenerate metadata?')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('confirm-dialog-cancel'));
    await expect(second).resolves.toBe(false);
  });

  it('a request made BEFORE any host mounts renders once a host appears (boot-time parity with the toast queue)', async () => {
    const promise = confirmDialog({ titleKey: 'app.resetAll.title', bodyKey: 'app.resetAll.body' });

    render(<ConfirmHost />);
    fireEvent.click(await screen.findByTestId('confirm-dialog-confirm'));
    await expect(promise).resolves.toBe(true);
  });

  it('passes axe (dialog semantics, labelled controls)', async () => {
    render(<ConfirmHost />);
    const promise = confirmDialog({
      titleKey: 'app.resetAll.title',
      bodyKey: 'app.resetAll.body',
      danger: true,
    });
    await screen.findByTestId('confirm-dialog');

    // The dialog renders in a portal — scan the whole body.
    expect(await runAxe(document.body)).toHaveNoViolations();

    fireEvent.click(screen.getByTestId('confirm-dialog-cancel'));
    await promise;
  });

  describe('regression: a queued confirm inherited focus on the confirm button', () => {
    it('opens each queued request with focus on Cancel', async () => {
      render(<ConfirmHost />);
      const first = confirmDialog({ titleKey: 'data.clearAll.title' });
      const second = confirmDialog({ titleKey: 'data.regenerate.title' });

      const confirmButton = await screen.findByTestId('confirm-dialog-confirm');
      confirmButton.focus();
      fireEvent.click(confirmButton);
      await expect(first).resolves.toBe(true);

      await screen.findByText('Regenerate metadata?');
      await waitFor(() => expect(screen.getByTestId('confirm-dialog-cancel')).toHaveFocus());
      fireEvent.click(screen.getByTestId('confirm-dialog-cancel'));
      await expect(second).resolves.toBe(false);
    });
  });

  describe('regression: the confirm body was not announced as an alert', () => {
    it('is an alertdialog described by its body, or by nothing without one', async () => {
      render(<ConfirmHost />);
      const withBody = confirmDialog({ titleKey: 'data.clearAll.title', bodyKey: 'data.clearAll.body' });
      expect(await screen.findByRole('alertdialog')).toHaveAccessibleDescription();
      fireEvent.click(screen.getByTestId('confirm-dialog-cancel'));
      await withBody;

      const withoutBody = confirmDialog({ titleKey: 'data.regenerate.title' });
      await screen.findByText('Regenerate metadata?');
      expect(screen.getByRole('alertdialog')).not.toHaveAttribute('aria-describedby');
      fireEvent.click(screen.getByTestId('confirm-dialog-cancel'));
      await withoutBody;
    });
  });
});

describe('regression: closing a confirm dialog dropped focus to <body>', () => {
  afterEach(() => {
    resetConfirmQueueForTests();
  });

  it('returns focus to the control that asked', async () => {
    render(
      <>
        <button type="button">opener</button>
        <ConfirmHost />
      </>,
    );
    const opener = screen.getByRole('button', { name: 'opener' });
    opener.focus();
    const promise = confirmDialog({ titleKey: 'data.regenerate.title' });
    fireEvent.click(await screen.findByTestId('confirm-dialog-cancel'));
    await expect(promise).resolves.toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });
});
