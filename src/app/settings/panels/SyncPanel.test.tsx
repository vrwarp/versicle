import { Profiler } from 'react';
import { act } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { renderWithStores } from '@test/harness';
import { useSyncStore } from '@store/useSyncStore';
import { useDeviceStore } from '@store/useDeviceStore';
import SyncPanel from './SyncPanel';

describe('regression: store writes SyncPanel does not render do not re-render it', () => {
  it('ignores flush timestamps and sibling device heartbeats', () => {
    let renders = 0;
    renderWithStores(
      <Profiler id="sync-panel" onRender={() => { renders++; }}>
        <SyncPanel />
      </Profiler>,
    );
    renders = 0;

    act(() => {
      useSyncStore.setState({ lastSyncTime: 12345 });
    });
    act(() => {
      useDeviceStore.setState({ devices: { ...useDeviceStore.getState().devices } });
    });

    expect(renders).toBe(0);
  });
});
