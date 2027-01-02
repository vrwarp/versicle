import React from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Button } from '@components/ui/Button';
import { formatMessage } from '@kernel/locale/messages';
import { installNeedsInstructions, installStartsEmpty, openInstall, useInstallAvailable } from './installPrompt';

/**
 * The "Install Versicle" section of General settings. Renders nothing where
 * installing is not possible: in the native app, in an installed web app, and
 * in browsers that cannot install one.
 */
export const InstallAppCard: React.FC = () => {
  const available = useInstallAvailable();
  const navigate = useNavigate();
  const { pathname } = useLocation();

  if (!available) return null;

  const handleInstall = () => {
    if (installNeedsInstructions()) {
      // The steps open outside the settings dialog, which is modal and would
      // keep them out of reach. Close it, back to the library or the open book.
      navigate(pathname.split('/settings')[0] || '/', { replace: true });
    }
    openInstall();
  };

  return (
    <section className="border-t pt-6" aria-labelledby="install-app-heading">
      <h3 id="install-app-heading" className="text-lg font-medium mb-4">
        {formatMessage('app.install.title')}
      </h3>
      <p className="text-sm text-muted-foreground mb-4">{formatMessage('app.install.body')}</p>
      {installStartsEmpty() && (
        <p className="text-sm text-muted-foreground mb-4">{formatMessage('app.install.startsEmpty')}</p>
      )}
      <Button variant="outline" onClick={handleInstall}>
        {formatMessage('app.install.action')}
      </Button>
    </section>
  );
};
