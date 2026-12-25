import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { CheckpointDiffView } from './CheckpointDiffView';

const diffData = {
  library: {
    added: {},
    removed: {},
    unchangedCount: 0,
    modified: { b1: { old: { marker: 1 }, new: { marker: 2 } } },
  },
};

const props = { diffData, onConfirm: vi.fn(), onCancel: vi.fn(), onBackup: vi.fn() };

describe('regression: the store list is not re-stringified for unrelated renders', () => {
  it('keeps its rows when only the restore state changes', () => {
    const { rerender } = render(<CheckpointDiffView {...props} isRestoring={false} />);
    fireEvent.click(screen.getByRole('button', { name: /^Library:/, expanded: false }));
    expect(screen.getByText('- {"marker":1}')).toBeInTheDocument();

    const stringify = vi.spyOn(JSON, 'stringify');
    rerender(<CheckpointDiffView {...props} isRestoring={true} />);
    const markerCalls = stringify.mock.calls.filter(
      ([value]) => typeof value === 'object' && value !== null && 'marker' in value,
    );
    stringify.mockRestore();

    expect(markerCalls).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: /^Library:/, expanded: true }));
    expect(screen.queryByText('- {"marker":1}')).not.toBeInTheDocument();
  });
});
