/**
 * Recovery settings panel: checkpoint listing/creation wiring for the
 * presentational RecoverySettingsTab (including the unmount-safe listing
 * pinned by the regression block in SettingsShell.test.tsx).
 */
import React, { useEffect, useState } from 'react';
import { CheckpointService } from '@domains/sync/checkpoints/CheckpointService';
import { useToastStore } from '@store/useToastStore';
import { RecoverySettingsTab } from '@components/settings';
import { DownloadedBuildCard } from '@app/update/DownloadedBuildCard';
import { createLogger } from '@lib/logger';

const logger = createLogger('RecoveryPanel');

const RecoveryPanel: React.FC = () => {
  const showToast = useToastStore((state) => state.showToast);
  const [checkpoints, setCheckpoints] = useState<Awaited<ReturnType<typeof CheckpointService.listCheckpoints>>>([]);
  const [listState, setListState] = useState<'loading' | 'ready' | 'error'>('loading');

  useEffect(() => {
    let ignore = false;
    CheckpointService.listCheckpoints().then(list => {
      if (!ignore) {
        setCheckpoints(list);
        setListState('ready');
      }
    }).catch(e => {
      logger.error('Failed to list checkpoints', e);
      if (!ignore) {
        setListState('error');
      }
    });
    return () => { ignore = true; };
  }, []);

  const handleCreateCheckpoint = async () => {
    try {
      await CheckpointService.createCheckpoint('manual');
      const list = await CheckpointService.listCheckpoints();
      setCheckpoints(list);
      setListState('ready');
      showToast('Snapshot created', 'success');
    } catch (e) {
      logger.error('Failed to create checkpoint', e);
      showToast('Failed to create snapshot', 'error');
    }
  };

  return (
    <>
      <RecoverySettingsTab
        checkpoints={checkpoints}
        recoveryStatus={null}
        listState={listState}
        onCreateCheckpoint={handleCreateCheckpoint}
      />
      {/* Android only, and only while a downloaded build is running. */}
      <DownloadedBuildCard className="pt-8 mt-6 border-t" />
    </>
  );
};

export default RecoveryPanel;
