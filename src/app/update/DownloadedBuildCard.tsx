/**
 * The way back from a web build that was downloaded over the air.
 *
 * The native side undoes a downloaded build by itself only when it cannot
 * load at all. One that loads and then misbehaves, or fails during boot, has
 * to be left by hand: this card says a downloaded build is running and offers
 * to go back to the one the app was installed with.
 *
 * It renders nothing unless the Android app is running a downloaded build, so
 * it can be mounted anywhere: in Settings › Recovery, and on the screens shown
 * when boot fails, where Settings cannot be reached.
 */
import { useEffect, useState, type FC } from 'react';
import { Button } from '@components/ui/Button';
import { confirmDialog } from '@components/ui/ConfirmDialog';
import { formatDateTime } from '@kernel/locale/format';
import { createLogger } from '@lib/logger';
import { useToastStore } from '@store/useToastStore';
import { currentDownloadedBuild, goBackToInstalledBuild } from './agent';

const logger = createLogger('LiveUpdate');

export const DownloadedBuildCard: FC<{ className?: string }> = ({ className }) => {
  const [bundleId, setBundleId] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    let ignore = false;
    currentDownloadedBuild().then(
      (id) => {
        if (!ignore) setBundleId(id);
      },
      (error: unknown) => logger.warn('Could not read the running bundle:', error),
    );
    return () => {
      ignore = true;
    };
  }, []);

  if (bundleId === null) return null;

  const built = typeof __VERSICLE_BUILD__ === 'undefined' ? null : formatDateTime(__VERSICLE_BUILD__.time);

  const handleGoBack = async () => {
    const confirmed = await confirmDialog({
      titleKey: 'app.updateRevert.title',
      bodyKey: 'app.updateRevert.body',
      confirmKey: 'app.updateRevert.confirm',
      danger: true,
    });
    if (!confirmed) return;
    setLeaving(true);
    try {
      // Reloads the app on success, so there is nothing to do afterwards.
      await goBackToInstalledBuild();
    } catch (error) {
      logger.warn('Going back to the installed build failed:', error);
      useToastStore.getState().showToast('app.updateRevert.failed', 'error');
      setLeaving(false);
    }
  };

  return (
    <section className={className} aria-labelledby="downloaded-build-title">
      <h3 id="downloaded-build-title" className="text-lg font-medium mb-4">
        Downloaded update
      </h3>
      <p className="text-sm text-muted-foreground mb-4">
        Versicle is running a newer version than the one it was installed with: build{' '}
        <span className="font-mono">{bundleId.slice(0, 7)}</span>
        {built ? `, built ${built}` : ''}. If it is misbehaving, you can go back to the installed version.
      </p>
      <Button variant="outline" onClick={() => void handleGoBack()} disabled={leaving}>
        {leaving ? 'Going back…' : 'Go back to the installed version'}
      </Button>
    </section>
  );
};
