import React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Label } from '../ui/Label';
import { Input } from '../ui/Input';
import { PasswordInput } from '../ui/PasswordInput';
import { Button } from '../ui/Button';
import { Loader2, Trash2 } from 'lucide-react';
import { cn } from '@lib/utils';

interface FirebaseConfig {
    apiKey: string;
    authDomain: string;
    projectId: string;
    storageBucket: string;
    messagingSenderId: string;
    appId: string;
    measurementId?: string;
}

import { getGoogleAuthClient, GoogleAuthRequiredError } from '@domains/google';
import { useGoogleServicesStore } from '@store/useGoogleServicesStore';
import type { FirebaseAuthStatus } from '~types/sync';

export interface SyncSettingsTabProps {
    // Device
    currentDeviceId: string;
    currentDeviceName: string;
    onDeviceRename: (name: string) => void;
    // Firebase
    isFirebaseAvailable: boolean;
    firebaseAuthStatus: FirebaseAuthStatus;
    firestoreStatus: string;
    firebaseUserEmail: string | null;
    isFirebaseSigningIn: boolean;
    firebaseConfig: FirebaseConfig;
    onFirebaseConfigChange: (config: Partial<FirebaseConfig>) => void;
    onFirebaseSignIn: () => Promise<void>;
    onFirebaseSignOut: () => Promise<void>;
    onClearConfig: () => void;
}

import { Modal, ModalContent, ModalHeader, ModalTitle } from '../ui/Modal';
import { DriveFolderPicker } from '../drive/DriveFolderPicker';
import { Switch } from '../ui/Switch';
import { useDriveStore } from '@store/useDriveStore';
import { getDriveLibrarySync } from '@domains/google';
import { drivePreviews, type DrivePreviewStats } from '@data/repos/drivePreviews';
import { formatBytes, formatNumber } from '@kernel/locale/format';
import { useToastStore } from '@store/useToastStore';
import { getSyncOrchestratorAsync } from '@app/sync/createSync';
import { useSyncStore } from '@store/useSyncStore';
import { CURRENT_SCHEMA_VERSION } from '@store/yjs-provider';
import type { WorkspaceMetadata } from '~types/workspace';
import { useConfirm } from '../ui/ConfirmDialog';
import { useOnlineStatus } from '@hooks/useOnlineStatus';
import {
    parseFirebaseConfigSnippet,
    REQUIRED_FIREBASE_FIELDS,
    type FirebaseConfigKey,
} from './firebaseConfigSnippet';

export const SyncSettingsTab: React.FC<SyncSettingsTabProps> = ({
    currentDeviceId,
    currentDeviceName,
    onDeviceRename,
    isFirebaseAvailable,
    firebaseAuthStatus,
    firestoreStatus,
    firebaseUserEmail,
    isFirebaseSigningIn,
    firebaseConfig,
    onFirebaseConfigChange,
    onFirebaseSignIn,
    onFirebaseSignOut,
    onClearConfig
}) => {
    // What the last paste into the config box still lacks; null = nothing to say.
    const [pasteFeedback, setPasteFeedback] = React.useState<string | null>(null);
    // The form closes by itself when a paste completes the configuration, but
    // must not close on the first character typed into the last empty field.
    // Once a field is edited by hand it stays open until Continue is pressed.
    const [isEditingFields, setIsEditingFields] = React.useState(false);
    const missingFields = (config: Partial<FirebaseConfig>) =>
        REQUIRED_FIREBASE_FIELDS.filter(({ key }) => !config[key]).map(({ label }) => label);
    const missingConfigFields = missingFields(firebaseConfig);

    const handleConfigPaste = (text: string) => {
        if (!text.trim()) {
            setPasteFeedback(null);
            return;
        }
        const parsed = parseFirebaseConfigSnippet(text);
        if (Object.keys(parsed).length === 0) {
            setPasteFeedback(
                'No Firebase settings found in that text. Copy the whole firebaseConfig block from Project settings in the Firebase Console.'
            );
            return;
        }
        onFirebaseConfigChange(parsed);
        const missing = missingFields({ ...firebaseConfig, ...parsed });
        setPasteFeedback(
            missing.length > 0
                ? `Still missing: ${missing.join(', ')}. Paste the complete snippet or fill it in below.`
                : null
        );
    };

    const handleConfigField = (key: FirebaseConfigKey, value: string) => {
        setIsEditingFields(true);
        setPasteFeedback(null);
        onFirebaseConfigChange({ [key]: value.trim() });
    };

    const {
        isServiceConnected,
        googleClientId,
        setGoogleClientId,
        googleIosClientId,
        setGoogleIosClientId
    } = useGoogleServicesStore();
    const [isDriveConnecting, setIsDriveConnecting] = React.useState(false);

    // Drive Folder Picker State
    const [isPickerOpen, setIsPickerOpen] = React.useState(false);
    const { linkedFolderName, setLinkedFolder, trickleEnabled, setTrickleEnabled, index: driveIndex } = useDriveStore(
        useShallow((state) => ({
            linkedFolderName: state.linkedFolderName,
            setLinkedFolder: state.setLinkedFolder,
            trickleEnabled: state.trickleEnabled,
            setTrickleEnabled: state.setTrickleEnabled,
            index: state.index,
        })),
    );
    const [isScanning, setIsScanning] = React.useState(false);

    // Preview-cache occupancy. Re-read on mount and after a clear; the trickle
    // writes on a 5 min cadence, so a settings visit is a fresh enough sample.
    const [previewStats, setPreviewStats] = React.useState<DrivePreviewStats | null>(null);
    const [isClearingPreviews, setIsClearingPreviews] = React.useState(false);
    // showToast only: the toast on screen must not re-render this tab.
    const { showToast } = useToastStore(useShallow((state) => ({ showToast: state.showToast })));
    const confirm = useConfirm();

    // Workspace State
    const [workspaces, setWorkspaces] = React.useState<WorkspaceMetadata[]>([]);
    const [isLoadingWorkspaces, setIsLoadingWorkspaces] = React.useState(false);
    // The list could not be read: not the same as an account with no library.
    const [workspacesFailed, setWorkspacesFailed] = React.useState(false);
    const [newWorkspaceName, setNewWorkspaceName] = React.useState('');
    const [isCreatingWorkspace, setIsCreatingWorkspace] = React.useState(false);
    const [isSwitchingWorkspace, setIsSwitchingWorkspace] = React.useState<string | null>(null);
    const [isDeletingWorkspace, setIsDeletingWorkspace] = React.useState<string | null>(null);
    const [isPurgingDeleted, setIsPurgingDeleted] = React.useState(false);
    const activeWorkspaceId = useSyncStore(state => state.activeWorkspaceId);

    const refreshWorkspaces = React.useCallback(async () => {
        try {
            setWorkspaces(await (await getSyncOrchestratorAsync()).listWorkspaces());
            setWorkspacesFailed(false);
        } catch (err) {
            console.error('Failed to load workspaces:', err);
            setWorkspacesFailed(true);
        }
    }, []);

    const loadWorkspaces = React.useCallback(async () => {
        setIsLoadingWorkspaces(true);
        await refreshWorkspaces();
        setIsLoadingWorkspaces(false);
    }, [refreshWorkspaces]);

    // Load workspaces when signed in — and again when the active one changes:
    // a first sign-in from this tab lists the account while "My Library" is
    // still being made for it, and the list would stay empty afterwards.
    React.useEffect(() => {
        if (firebaseAuthStatus === 'signed-in') {
            void loadWorkspaces();
        }
    }, [firebaseAuthStatus, activeWorkspaceId, loadWorkspaces]);

    // `isCreatingWorkspace` only disables the button; Enter in the name field
    // has to be held off here, or a second press makes a second workspace.
    const createInFlight = React.useRef(false);
    const handleCreateWorkspace = async () => {
        const name = newWorkspaceName.trim();
        if (!name || createInFlight.current) return;
        createInFlight.current = true;
        setIsCreatingWorkspace(true);
        try {
            await (await getSyncOrchestratorAsync()).createWorkspace(name);
            showToast(`Workspace "${name}" created!`, 'success');
            setNewWorkspaceName('');
            await refreshWorkspaces();
        } catch (err) {
            console.error('Failed to create workspace:', err);
            showToast('Failed to create workspace.', 'error');
        } finally {
            createInFlight.current = false;
            setIsCreatingWorkspace(false);
        }
    };

    const handleSwitchWorkspace = async (workspaceId: string) => {
        setIsSwitchingWorkspace(workspaceId);
        try {
            await (await getSyncOrchestratorAsync()).switchWorkspace(workspaceId);
            // switchWorkspace triggers reload, so this won't typically reach here
        } catch (err) {
            console.error('Failed to switch workspace:', err);
            setIsSwitchingWorkspace(null);
        }
    };

    const handlePurgeDeletedWorkspaces = async () => {
        setIsPurgingDeleted(true);
        try {
            // One-time maintenance: workspace deletions made by older app
            // versions left history/maintenance/metadata docs and Storage
            // blobs behind. Walks ALL tombstoned workspaces and purges the
            // residue; the result toast rides the 'workspace-purged'
            // SyncEvent. Safe to run repeatedly.
            await (await getSyncOrchestratorAsync()).purgeDeletedWorkspaces();
        } catch (err) {
            console.error('Failed to purge deleted workspaces:', err);
            showToast('Failed to purge deleted workspaces.', 'error');
        } finally {
            setIsPurgingDeleted(false);
        }
    };

    const handleDeleteWorkspace = async (workspaceId: string, name: string) => {
        const proceed = await confirm({
            titleKey: 'syncSettings.deleteWorkspace.title',
            bodyKey: 'syncSettings.deleteWorkspace.body',
            params: { name },
            danger: true,
        });
        if (!proceed) {
            return;
        }

        setIsDeletingWorkspace(workspaceId);
        try {
            await (await getSyncOrchestratorAsync()).deleteWorkspace(workspaceId);
            showToast(`Workspace "${name}" deleted.`, 'success');
            await refreshWorkspaces();
        } catch (err) {
            console.error('Failed to delete workspace:', err);
            showToast('Failed to delete workspace.', 'error');
        } finally {
            setIsDeletingWorkspace(null);
        }
    };

    const handleFolderSelect = (id: string, name: string) => {
        setLinkedFolder(id, name);
        setIsPickerOpen(false);
    };

    const handleScan = async () => {
        if (!linkedFolderName) return;

        setIsScanning(true);
        try {
            // `rescan`: the button promises to look in Drive. Without it every
            // press after the first scan would only re-read the saved index and
            // report "No new books" for books added since.
            const newFiles = await getDriveLibrarySync().checkForNewFiles({ interactive: true, rescan: true });
            if (newFiles.length > 0) {
                const noun = newFiles.length === 1 ? 'book' : 'books';
                showToast(`Found ${newFiles.length} new ${noun} in "${linkedFolderName}".`, 'success');
            } else {
                showToast('No new books found.', 'info');
            }
        } catch (error) {
            console.error("Scan failed", error);
            if (error instanceof GoogleAuthRequiredError) {
                showToast('Google Drive needs to be reconnected. Sign in and try again.', 'error');
            } else {
                showToast('Failed to scan for books.', 'error');
            }
        } finally {
            setIsScanning(false);
        }
    };

    const refreshPreviewStats = React.useCallback(async () => {
        try {
            setPreviewStats(await drivePreviews.stats());
        } catch (error) {
            console.error("Failed to read preview cache stats", error);
            setPreviewStats(null);
        }
    }, []);

    React.useEffect(() => {
        if (!linkedFolderName) return;
        void refreshPreviewStats();
    }, [linkedFolderName, refreshPreviewStats]);

    const handleClearPreviewCache = async () => {
        if (!previewStats) return;
        const proceed = await confirm({
            titleKey: 'syncSettings.clearPreviewCache.title',
            bodyKey: 'syncSettings.clearPreviewCache.body',
            params: {
                count: formatNumber(previewStats.cached + previewStats.unextractable),
                size: formatBytes(previewStats.bytes),
            },
            danger: true,
        });
        if (!proceed) return;

        setIsClearingPreviews(true);
        try {
            const { deleted, freedBytes } = await drivePreviews.clear();
            showToast(`Cleared ${formatNumber(deleted)} previews (${formatBytes(freedBytes)}).`, 'success');
        } catch (error) {
            console.error("Failed to clear the preview cache", error);
            showToast('Failed to clear the preview cache.', 'error');
        } finally {
            setIsClearingPreviews(false);
            void refreshPreviewStats();
        }
    };

    const handleDriveConnect = async () => {
        setIsDriveConnecting(true);
        try {
            // Pass login_hint if we have the firebase email to encourage same-account usage
            await getGoogleAuthClient().connect('drive', firebaseUserEmail || undefined);
        } catch (error) {
            // A failed connect must never be silent — the user clicked the
            // button and is watching for the outcome.
            console.error("Failed to connect Drive", error);
            showToast('Failed to connect Google Drive. Please try again.', 'error');
        } finally {
            setIsDriveConnecting(false);
        }
    };

    const handleDriveDisconnect = async () => {
        try {
            await getGoogleAuthClient().disconnect('drive');
        } catch (error) {
            // Mirror handleDriveConnect: the user clicked and is watching for the outcome.
            console.error("Failed to disconnect Drive", error);
            showToast('Failed to disconnect Google Drive. Please try again.', 'error');
        }
    };

    const isDriveConnected = isServiceConnected('drive');

    // What the signed-in card says. The transport reports "connected" for as
    // long as it is attached, so being offline is read from the browser.
    const isOnline = useOnlineStatus();
    const syncState = !isOnline
        ? {
            tone: 'warning' as const,
            label: 'Offline',
            detail: 'Changes are saved on this device and will sync when you are back online.',
        }
        : firestoreStatus === 'connected'
            ? {
                tone: 'success' as const,
                label: '✓ Connected',
                detail: 'Your data is syncing automatically in real-time.',
            }
            : firestoreStatus === 'error'
                ? {
                    tone: 'error' as const,
                    label: 'Sync Error',
                    detail: 'The last sync failed. Your changes are saved on this device and will be sent again with the next one.',
                }
                : activeWorkspaceId === null
                    ? {
                        tone: 'warning' as const,
                        label: 'Not Syncing',
                        detail: 'Nothing is syncing until a library is selected.',
                    }
                    : {
                        tone: 'success' as const,
                        label: 'Connecting...',
                        detail: 'Your data will sync automatically once connected.',
                    };

    // Device Name State
    const [localDeviceName, setLocalDeviceName] = React.useState(currentDeviceName);
    React.useEffect(() => {
        setLocalDeviceName(currentDeviceName);
    }, [currentDeviceName]);
    const hasDeviceNameChanged = localDeviceName !== currentDeviceName;

    return (
        <div className="space-y-8">
            {/* Section 1: App Sync */}
            <div>
                <h3 className="text-lg font-medium mb-4">App Sync</h3>
                <p className="text-sm text-muted-foreground mb-4">
                    Sync your reading progress, annotations, and reading list across devices.
                </p>

                {/* Device Identity */}
                <div className="space-y-4 mb-6 pb-6 border-b border-border">
                    <h4 className="text-sm font-medium">Device Identity</h4>
                    <div className="space-y-2">
                        <Label htmlFor="device-name-input">Device Name</Label>
                        <div className="flex items-center gap-2">
                            <Input
                                id="device-name-input"
                                value={localDeviceName}
                                onChange={(e) => setLocalDeviceName(e.target.value)}
                                placeholder="My Device"
                                className="max-w-[300px]"
                            />
                            {hasDeviceNameChanged && (
                                <>
                                    <Button
                                        size="sm"
                                        onClick={() => onDeviceRename(localDeviceName)}
                                        disabled={!localDeviceName.trim()}
                                    >
                                        Save
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        onClick={() => setLocalDeviceName(currentDeviceName)}
                                    >
                                        Cancel
                                    </Button>
                                </>
                            )}
                        </div>
                        <p className="text-xs text-muted-foreground">
                            ID: {currentDeviceId}
                        </p>
                    </div>
                </div>

                {/* Firebase Section */}
                <div className="space-y-4 p-4 border border-border rounded-lg bg-muted/30">
                    <h4 className="text-sm font-medium">Firebase Configuration</h4>

                    {!isFirebaseAvailable || isEditingFields ? (
                        /* Configuration Form */
                        <div className="space-y-3">
                            <p className="text-sm text-muted-foreground">
                                Paste your Firebase configuration snippet from the Firebase Console.
                            </p>
                            <div className="space-y-2">
                                <Label htmlFor="firebase-config-paste">Paste Firebase Config</Label>
                                <textarea
                                    id="firebase-config-paste"
                                    className="w-full h-32 p-2 text-xs font-mono border border-input rounded-md bg-background resize-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                    placeholder="// Paste your Firebase config here"
                                    onChange={(e) => handleConfigPaste(e.target.value)}
                                    aria-describedby="firebase-config-paste-feedback"
                                    data-testid="firebase-config-paste"
                                />
                                <p
                                    id="firebase-config-paste-feedback"
                                    role="status"
                                    className="text-xs text-destructive empty:hidden"
                                    data-testid="firebase-config-paste-feedback"
                                >
                                    {pasteFeedback}
                                </p>
                            </div>
                            <div className="border-t border-border pt-3 mt-2">
                                <p className="text-xs text-muted-foreground mb-3">Or edit fields individually:</p>
                            </div>
                            <div className="space-y-2">
                                <Label htmlFor="firebase-api-key">API Key</Label>
                                <PasswordInput
                                    id="firebase-api-key"
                                    value={firebaseConfig.apiKey}
                                    onChange={(e) => handleConfigField('apiKey', e.target.value)}
                                    placeholder="AIza..."
                                />
                            </div>
                            <div className="space-y-2">
                                <Label htmlFor="firebase-auth-domain">Auth Domain</Label>
                                <Input
                                    id="firebase-auth-domain"
                                    type="text"
                                    value={firebaseConfig.authDomain}
                                    onChange={(e) => handleConfigField('authDomain', e.target.value)}
                                    placeholder="your-project-id.firebaseapp.com"
                                />
                            </div>
                            <div className="space-y-2">
                                <Label htmlFor="firebase-project-id">Project ID</Label>
                                <Input
                                    id="firebase-project-id"
                                    type="text"
                                    value={firebaseConfig.projectId}
                                    onChange={(e) => handleConfigField('projectId', e.target.value)}
                                    placeholder="your-project-id"
                                />
                            </div>
                            <div className="space-y-2">
                                <Label htmlFor="firebase-app-id">App ID</Label>
                                <Input
                                    id="firebase-app-id"
                                    type="text"
                                    value={firebaseConfig.appId}
                                    onChange={(e) => handleConfigField('appId', e.target.value)}
                                    placeholder="1:123456789:web:abc123"
                                />
                            </div>
                            <Button
                                className="w-full"
                                disabled={missingConfigFields.length > 0}
                                onClick={() => setIsEditingFields(false)}
                            >
                                Continue
                            </Button>
                            {isEditingFields && missingConfigFields.length > 0 && (
                                <p className="text-xs text-muted-foreground" data-testid="firebase-config-missing">
                                    Still needed: {missingConfigFields.join(', ')}.
                                </p>
                            )}
                        </div>
                    ) : firebaseAuthStatus === 'signed-in' ? (
                        /* Connected State */
                        <div className="space-y-3">
                            <div
                                className={cn(
                                    'flex items-center justify-between p-3 border rounded-md',
                                    syncState.tone === 'success' && 'bg-green-500/10 border-green-500/20',
                                    syncState.tone === 'warning' && 'bg-warning/10 border-warning/30',
                                    syncState.tone === 'error' && 'bg-destructive/10 border-destructive/30'
                                )}
                                data-testid="sync-connection-card"
                            >
                                <div className="space-y-0.5 min-w-0">
                                    <p
                                        role="status"
                                        className={cn(
                                            'text-sm font-medium',
                                            syncState.tone === 'success' && 'text-success',
                                            syncState.tone === 'warning' && 'text-warning',
                                            syncState.tone === 'error' && 'text-destructive'
                                        )}
                                    >
                                        {syncState.label}
                                    </p>
                                    <p className="text-xs text-muted-foreground break-words">
                                        Signed in as {firebaseUserEmail}
                                    </p>
                                </div>
                                <Button variant="outline" size="sm" onClick={onFirebaseSignOut}>
                                    Sign Out
                                </Button>
                            </div>
                            <p className="text-xs text-muted-foreground" data-testid="sync-connection-detail">
                                {syncState.detail}
                            </p>

                            {/* Workspace Management */}
                            <div className="mt-4 pt-4 border-t border-border space-y-3">
                                <h5 className="text-sm font-medium">Workspaces</h5>
                                <p className="text-xs text-muted-foreground">
                                    Active: <strong>
                                        {activeWorkspaceId === null
                                            ? 'None Selected'
                                            : workspaces.find(w => w.workspaceId === activeWorkspaceId)?.name ??
                                                (isLoadingWorkspaces ? 'Loading...' : activeWorkspaceId)}
                                    </strong>
                                </p>

                                {/* Halt Warning Banner */}
                                {firebaseAuthStatus === 'signed-in' && activeWorkspaceId === null && (
                                    <div 
                                        data-testid="sync-halt-warning"
                                        className="flex flex-col gap-2 p-4 bg-warning/10 border border-warning/30 rounded-md mb-4"
                                    >
                                        <p className="text-sm font-semibold text-warning">
                                            Action Required: Select a Library
                                        </p>
                                        <p className="text-xs text-muted-foreground">
                                            You are signed in, but this device is not connected to a cloud library. Please select an existing library below to begin syncing, or create a new one.
                                        </p>
                                    </div>
                                )}

                                {/* Workspace List */}
                                {isLoadingWorkspaces ? (
                                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                                        <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                                        Loading workspaces...
                                    </div>
                                ) : workspacesFailed ? (
                                    <div
                                        role="alert"
                                        className="flex items-center justify-between gap-2 p-2 rounded-md bg-destructive/10 text-xs"
                                        data-testid="workspace-list-error"
                                    >
                                        <span>Couldn&apos;t load your workspaces. Check your connection and try again.</span>
                                        <Button variant="outline" size="sm" className="shrink-0" onClick={() => void loadWorkspaces()}>
                                            Retry
                                        </Button>
                                    </div>
                                ) : workspaces.length > 0 ? (
                                    <div className="space-y-1">
                                        {workspaces.map(ws => (
                                            <div key={ws.workspaceId} className="flex items-center justify-between p-2 rounded-md bg-muted/50 text-sm">
                                                <div className="flex flex-col">
                                                    <span className="font-medium">{ws.name}</span>
                                                    <span className="text-[10px] text-muted-foreground leading-tight px-0.5 opacity-70">ID: {ws.workspaceId}</span>
                                                </div>
                                                {ws.workspaceId === activeWorkspaceId ? (
                                                    <span className="text-xs text-success pr-2 font-medium">● Active</span>
                                                ) : ws.schemaVersion > CURRENT_SCHEMA_VERSION ? (
                                                    <span className="text-xs text-destructive pr-2 font-medium shrink-0">Update App to Connect</span>
                                                ) : (
                                                    <div className="flex items-center gap-1">
                                                        <Button
                                                            variant="outline"
                                                            size="sm"
                                                            onClick={() => handleSwitchWorkspace(ws.workspaceId)}
                                                            disabled={isSwitchingWorkspace !== null || isDeletingWorkspace !== null}
                                                            aria-label={`Switch to ${ws.name}`}
                                                        >
                                                            {isSwitchingWorkspace === ws.workspaceId ? (
                                                                <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                                                            ) : 'Switch'}
                                                        </Button>
                                                        <Button
                                                            variant="ghost"
                                                            size="icon"
                                                            className="h-8 w-8 text-destructive hover:text-destructive/80 hover:bg-destructive/10"
                                                            onClick={() => handleDeleteWorkspace(ws.workspaceId, ws.name)}
                                                            disabled={isSwitchingWorkspace !== null || isDeletingWorkspace !== null}
                                                            aria-label={`Delete workspace ${ws.name}`}
                                                            title="Delete workspace"
                                                        >
                                                            {isDeletingWorkspace === ws.workspaceId ? (
                                                                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                                                            ) : (
                                                                <Trash2 className="h-4 w-4" />
                                                            )}
                                                        </Button>
                                                    </div>
                                                )}
                                            </div>
                                        ))}
                                    </div>
                                ) : (
                                    <p className="text-xs text-muted-foreground italic">
                                        No additional workspaces. Create one below.
                                    </p>
                                )}

                                {/* Create Workspace */}
                                <div className="flex items-center gap-2 pt-2">
                                    <Input
                                        value={newWorkspaceName}
                                        onChange={(e) => setNewWorkspaceName(e.target.value)}
                                        placeholder="New workspace name"
                                        aria-label="New workspace name"
                                        className="flex-1 h-8 text-sm"
                                        onKeyDown={(e) => e.key === 'Enter' && handleCreateWorkspace()}
                                    />
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        onClick={handleCreateWorkspace}
                                        disabled={isCreatingWorkspace || !newWorkspaceName.trim()}
                                        aria-label={isCreatingWorkspace ? 'Creating workspace' : undefined}
                                    >
                                        {isCreatingWorkspace ? (
                                            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                                        ) : 'Create'}
                                    </Button>
                                </div>

                                {/* Maintenance: purge residuals of past deletions */}
                                <div className="flex items-center justify-between gap-2 pt-2">
                                    <p className="text-[11px] text-muted-foreground leading-snug">
                                        Older versions left cloud data behind when deleting
                                        workspaces. Run once to reclaim it.
                                    </p>
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        className="shrink-0"
                                        onClick={handlePurgeDeletedWorkspaces}
                                        disabled={isPurgingDeleted || isDeletingWorkspace !== null}
                                    >
                                        {isPurgingDeleted ? (
                                            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                                        ) : 'Purge deleted workspaces'}
                                    </Button>
                                </div>
                            </div>
                        </div>
                    ) : (
                        /* Sign In State */
                        <div className="space-y-3">
                            <p className="text-sm text-muted-foreground">
                                Sign in with your Google account to enable real-time sync.
                            </p>
                            <Button
                                onClick={onFirebaseSignIn}
                                disabled={isFirebaseSigningIn}
                                className="w-full"
                            >
                                {isFirebaseSigningIn ? (
                                    <>
                                        <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
                                        Signing in...
                                    </>
                                ) : (
                                    'Sign in with Google'
                                )}
                            </Button>
                            <div className="flex justify-center pt-2">
                                <Button variant="ghost" size="sm" onClick={onClearConfig}>
                                    Clear Configuration
                                </Button>
                            </div>
                        </div>
                    )}
                </div>
            </div>

            {/* Section 2: Cloud Integrations */}
            <div className="pt-6 border-t border-border">
                <h3 className="text-lg font-medium mb-4">Cloud Integrations</h3>
                <div className="p-4 border border-border rounded-lg bg-card">
                    <div className="flex items-center justify-between">
                        <div className="flex items-center space-x-4">
                            {/* Drive Logo */}
                            <div className="p-2 bg-muted rounded-full">
                                <img
                                    src="/logo_drive_2020q4_color_2x_web_64dp.png"
                                    alt="Google Drive"
                                    className="w-6 h-6 object-contain"
                                />
                            </div>
                            <div>
                                <h4 className="text-sm font-medium">Google Drive</h4>
                                <p className="text-xs text-muted-foreground">
                                    Import books directly from your Cloud Storage.
                                </p>
                            </div>
                        </div>
                        {isDriveConnected ? (
                            <div className="flex items-center space-x-2">
                                <span className="text-xs font-medium text-success">Connected</span>
                                <Button variant="outline" size="sm" onClick={handleDriveDisconnect}>Disconnect</Button>
                            </div>
                        ) : (
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={handleDriveConnect}
                                disabled={isDriveConnecting}
                            >
                                {isDriveConnecting ? <Loader2 className="h-3 w-3 animate-spin mr-2" aria-hidden="true" /> : null}
                                Connect
                            </Button>
                        )}
                    </div>
                    {firebaseUserEmail && isDriveConnected && (
                        <p className="mt-2 text-xs text-muted-foreground pl-[3.5rem]">
                            <span className="opacity-70">Hint: Best used with the same account as Sync ({firebaseUserEmail}).</span>
                        </p>
                    )}

                    {/* Linked Folder Selection */}
                    {isDriveConnected && (
                        <div className="mt-4 pt-4 border-t border-border pl-[3.5rem]">
                            <div className="flex items-center justify-between">
                                <div className="space-y-0.5">
                                    <Label className="text-sm font-medium">Library Folder</Label>
                                    <p className="text-xs text-muted-foreground">
                                        {linkedFolderName
                                            ? `Linked to "${linkedFolderName}"`
                                            : "Select a folder to sync books from."}
                                    </p>
                                </div>
                                <Button
                                    variant="outline"
                                    size="sm"
                                    onClick={() => setIsPickerOpen(true)}
                                >
                                    {linkedFolderName ? "Change Folder" : "Link Folder"}
                                </Button>
                            </div>

                            {/* Scan Action */}
                            {linkedFolderName && (
                                <div className="mt-4 flex items-center justify-between border-t border-border pt-4">
                                    <div className="space-y-0.5">
                                        <Label className="text-sm font-medium">Sync Library</Label>
                                        <p className="text-xs text-muted-foreground">
                                            Check for new books in "{linkedFolderName}".
                                        </p>
                                    </div>
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        onClick={handleScan}
                                        disabled={isScanning}
                                    >
                                        {isScanning ? (
                                            <>
                                                <Loader2 className="mr-2 h-3 w-3 animate-spin" aria-hidden="true" />
                                                Scanning...
                                            </>
                                        ) : (
                                            "Scan for New Books"
                                        )}
                                    </Button>
                                </div>
                            )}

                            {/* Opt-in background preview hydration. */}
                            {linkedFolderName && (
                                <div className="mt-4 flex items-center justify-between border-t border-border pt-4">
                                    <div className="space-y-0.5 pr-4">
                                        <Label className="text-sm font-medium" htmlFor="drive-trickle">
                                            Build book previews in the background
                                        </Label>
                                        <p className="text-xs text-muted-foreground">
                                            Fetches covers and details for your Drive books a little at a time,
                                            over Wi-Fi or cellular. Uses small partial downloads, not full
                                            books.
                                        </p>
                                    </div>
                                    <Switch
                                        id="drive-trickle"
                                        checked={trickleEnabled}
                                        onCheckedChange={setTrickleEnabled}
                                        aria-label="Build Drive book previews in the background"
                                    />
                                </div>
                            )}

                            {/* Preview cache occupancy + the manual purge. */}
                            {linkedFolderName && (
                                <div className="mt-4 flex items-center justify-between border-t border-border pt-4">
                                    <div className="space-y-0.5 pr-4">
                                        <Label className="text-sm font-medium">Preview Cache</Label>
                                        <p className="text-xs text-muted-foreground" data-testid="drive-preview-cache-stats">
                                            {previewStats === null
                                                ? 'Checking cached previews…'
                                                : previewStats.cached + previewStats.unextractable === 0
                                                    ? 'Nothing cached yet.'
                                                    : `${formatNumber(previewStats.cached)} of ${formatNumber(driveIndex.length)} books cached • ${formatBytes(previewStats.bytes)}`}
                                            {previewStats && previewStats.unextractable > 0
                                                ? ` • ${formatNumber(previewStats.unextractable)} couldn't be read`
                                                : ''}
                                        </p>
                                    </div>
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        onClick={handleClearPreviewCache}
                                        disabled={
                                            isClearingPreviews ||
                                            previewStats === null ||
                                            previewStats.cached + previewStats.unextractable === 0
                                        }
                                    >
                                        {isClearingPreviews ? (
                                            <>
                                                <Loader2 className="mr-2 h-3 w-3 animate-spin" aria-hidden="true" />
                                                Clearing...
                                            </>
                                        ) : (
                                            <>
                                                <Trash2 className="mr-2 h-3 w-3" aria-hidden="true" />
                                                Clear Cache
                                            </>
                                        )}
                                    </Button>
                                </div>
                            )}
                        </div>
                    )}

                    {/* Client ID Configuration */}
                    {!isDriveConnected && (
                        <div className="mt-4 pt-4 border-t border-border space-y-4">
                            <div>
                                <h4 className="text-sm font-medium mb-2">Google Authentication Configuration</h4>
                                <p className="text-xs text-muted-foreground mb-4">
                                    Override default Client IDs for custom deployments. Leave empty to use defaults.
                                </p>

                                <div className="grid gap-4">
                                    <div className="space-y-2">
                                        <Label htmlFor="google-web-client-id" className="text-xs font-medium">
                                            Web Client ID
                                        </Label>
                                        <div className="flex gap-2">
                                            <Input
                                                id="google-web-client-id"
                                                value={googleClientId || ''}
                                                onChange={(e) => setGoogleClientId(e.target.value)}
                                                placeholder="Default Web Client ID"
                                                className="text-xs h-8"
                                            />
                                            {googleClientId && (
                                                <Button
                                                    variant="ghost"
                                                    size="sm"
                                                    className="h-8 px-2 text-muted-foreground"
                                                    onClick={() => setGoogleClientId('')}
                                                    title="Clear"
                                                    aria-label="Clear Web Client ID"
                                                >
                                                    ✕
                                                </Button>
                                            )}
                                        </div>
                                    </div>

                                    <div className="space-y-2">
                                        <Label htmlFor="google-ios-client-id" className="text-xs font-medium">
                                            iOS Client ID
                                        </Label>
                                        <div className="flex gap-2">
                                            <Input
                                                id="google-ios-client-id"
                                                value={googleIosClientId || ''}
                                                onChange={(e) => setGoogleIosClientId(e.target.value)}
                                                placeholder="Default iOS Client ID"
                                                className="text-xs h-8"
                                            />
                                            {googleIosClientId && (
                                                <Button
                                                    variant="ghost"
                                                    size="sm"
                                                    className="h-8 px-2 text-muted-foreground"
                                                    onClick={() => setGoogleIosClientId('')}
                                                    title="Clear"
                                                    aria-label="Clear iOS Client ID"
                                                >
                                                    ✕
                                                </Button>
                                            )}
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </div>
                    )}
                </div>
            </div>
            {/* Folder Picker Modal */}
            <Modal open={isPickerOpen} onOpenChange={(open) => !open && setIsPickerOpen(false)}>
                <ModalContent className="max-w-2xl h-[600px] p-0 overflow-hidden flex flex-col gap-0 border-border bg-background">
                    <ModalHeader className="p-6 pb-2">
                        <ModalTitle>Select Library Folder</ModalTitle>
                    </ModalHeader>
                    <div className="flex-1 min-h-0">
                        <DriveFolderPicker
                            onSelect={handleFolderSelect}
                            onCancel={() => setIsPickerOpen(false)}
                        />
                    </div>
                </ModalContent>
            </Modal>
        </div>
    );
};
