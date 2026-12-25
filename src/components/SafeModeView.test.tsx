import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SafeModeView } from './SafeModeView';

describe('SafeModeView', () => {
  describe('regression: a running reset is visible and cannot be started twice', () => {
    it('disables both buttons and says it is deleting', () => {
      const props = { error: new Error('DB'), onReset: vi.fn(), onRetry: vi.fn() };
      const { rerender } = render(<SafeModeView {...props} />);
      expect(screen.getByRole('button', { name: /reset database/i })).toBeEnabled();

      rerender(<SafeModeView {...props} resetting />);
      expect(screen.getByRole('button', { name: 'Deleting…' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Try Again' })).toBeDisabled();
    });
  });
});
