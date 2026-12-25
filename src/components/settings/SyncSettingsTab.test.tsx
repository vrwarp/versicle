import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SyncSettingsTab, type SyncSettingsTabProps } from './SyncSettingsTab';
import { parseFirebaseConfigSnippet } from './firebaseConfigSnippet';
import { useSyncStore } from '@store/useSyncStore';
import * as createSync from '@app/sync/createSync';

const { listWorkspaces, createWorkspace } = vi.hoisted(() => ({
    listWorkspaces: vi.fn(),
    createWorkspace: vi.fn(),
}));

vi.mock('@app/sync/createSync', () => ({
    getSyncOrchestratorAsync: async () => ({ listWorkspaces, createWorkspace }),
}));
import { useToastStore } from '@store/useToastStore';
import { useDriveStore } from '@store/useDriveStore';

// Mock UI components
vi.mock('../ui/Select', () => ({
    Select: ({ children, value }: { children: React.ReactNode; value: string; onValueChange: (v: string) => void }) => (
        <div data-testid="select" data-value={value}>{children}</div>
    ),
    SelectTrigger: ({ children, id }: { children: React.ReactNode; id?: string }) => <button id={id}>{children}</button>,
    SelectContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    SelectItem: ({ children, value }: { children: React.ReactNode; value: string }) => (
        <div data-testid={`select-item-${value}`}>{children}</div>
    ),
    SelectValue: ({ placeholder }: { placeholder?: string }) => <span>{placeholder}</span>
}));

// Mock Google Services Store
export const mockSetGoogleClientId = vi.fn();
export const mockSetGoogleIosClientId = vi.fn();

vi.mock('@store/useGoogleServicesStore', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@store/useGoogleServicesStore')>();
    return {
        ...actual,
        useGoogleServicesStore: Object.assign(
            () => ({
                isServiceConnected: vi.fn().mockReturnValue(false),
                googleClientId: 'mock-web-id',
                googleIosClientId: 'mock-ios-id',
                setGoogleClientId: mockSetGoogleClientId,
                setGoogleIosClientId: mockSetGoogleIosClientId,
            }),
            {
                getState: () => ({
                    setGoogleClientId: mockSetGoogleClientId,
                    setGoogleIosClientId: mockSetGoogleIosClientId,
                    googleClientId: 'mock-web-id',
                    googleIosClientId: 'mock-ios-id',
                    // Mock other used actions if necessary
                    connectService: vi.fn(),
                    disconnectService: vi.fn(),
                    isServiceConnected: vi.fn().mockReturnValue(false),
                }),
            }
        ),
    };
});


describe('SyncSettingsTab', () => {
    beforeEach(() => {
        listWorkspaces.mockReset().mockResolvedValue([]);
        createWorkspace.mockReset().mockResolvedValue('ws_new');
        useSyncStore.setState({ activeWorkspaceId: null });
    });

    const defaultProps: SyncSettingsTabProps = {
        currentDeviceId: 'device-123',
        currentDeviceName: 'My Device',
        onDeviceRename: vi.fn(),
        isFirebaseAvailable: false,
        firebaseAuthStatus: 'signed-out',
        firestoreStatus: 'disconnected',
        firebaseUserEmail: null,
        isFirebaseSigningIn: false,
        firebaseConfig: {
            apiKey: '',
            authDomain: '',
            projectId: '',
            storageBucket: '',
            messagingSenderId: '',
            appId: ''
        },
        onFirebaseConfigChange: vi.fn(),
        onFirebaseSignIn: vi.fn(),
        onFirebaseSignOut: vi.fn(),
        onClearConfig: vi.fn()
    };

    it('renders cross-device sync header', () => {
        render(<SyncSettingsTab {...defaultProps} />);

        expect(screen.getByText('App Sync')).toBeInTheDocument();
    });

    it('renders device identity section', () => {
        render(<SyncSettingsTab {...defaultProps} />);

        expect(screen.getByText('Device Identity')).toBeInTheDocument();
        expect(screen.getByLabelText('Device Name')).toHaveValue('My Device');
        expect(screen.getByText('ID: device-123')).toBeInTheDocument();
    });

    it('shows Save and Cancel buttons when device name is changed, and calls onDeviceRename on Save', () => {
        const onDeviceRename = vi.fn();
        render(<SyncSettingsTab {...defaultProps} onDeviceRename={onDeviceRename} />);

        const input = screen.getByLabelText('Device Name');
        fireEvent.change(input, { target: { value: 'New Name' } });

        // Buttons should appear
        const saveButton = screen.getByText('Save');
        const cancelButton = screen.getByText('Cancel');
        expect(saveButton).toBeInTheDocument();
        expect(cancelButton).toBeInTheDocument();

        // Callback shouldn't be called yet
        expect(onDeviceRename).not.toHaveBeenCalled();

        // Click Save
        fireEvent.click(saveButton);
        expect(onDeviceRename).toHaveBeenCalledWith('New Name');
    });

    it('reverts device name when Cancel is clicked', () => {
        const onDeviceRename = vi.fn();
        render(<SyncSettingsTab {...defaultProps} onDeviceRename={onDeviceRename} />);

        const input = screen.getByLabelText('Device Name');
        fireEvent.change(input, { target: { value: 'New Name' } });

        // Click Cancel
        const cancelButton = screen.getByText('Cancel');
        fireEvent.click(cancelButton);

        // Value should be reverted
        expect(input).toHaveValue('My Device');

        // Buttons should disappear
        expect(screen.queryByText('Save')).not.toBeInTheDocument();
        expect(screen.queryByText('Cancel')).not.toBeInTheDocument();

        // Callback should not be called
        expect(onDeviceRename).not.toHaveBeenCalled();
    });

    it('shows Firebase config form when not available', () => {
        render(<SyncSettingsTab {...defaultProps} isFirebaseAvailable={false} />);

        expect(screen.getByText('Firebase Configuration')).toBeInTheDocument();
        expect(screen.getByTestId('firebase-config-paste')).toBeInTheDocument();
        expect(screen.getByLabelText('API Key')).toBeInTheDocument();
    });

    it('shows sign in button when Firebase available but not signed in', () => {
        render(
            <SyncSettingsTab
                {...defaultProps}
                isFirebaseAvailable={true}
                firebaseAuthStatus="signed-out"
            />
        );

        expect(screen.getByText('Sign in with Google')).toBeInTheDocument();
    });

    it('shows connected state when signed in', async () => {
        await act(async () => {
            render(
                <SyncSettingsTab
                    {...defaultProps}
                    isFirebaseAvailable={true}
                    firebaseAuthStatus="signed-in"
                    firestoreStatus="connected"
                    firebaseUserEmail="user@example.com"
                />
            );
        });

        expect(screen.getByText('✓ Connected')).toBeInTheDocument();
        expect(screen.getByText('Signed in as user@example.com')).toBeInTheDocument();
        expect(screen.getByText('Sign Out')).toBeInTheDocument();
    });

    it('shows signing in state', () => {
        render(
            <SyncSettingsTab
                {...defaultProps}
                isFirebaseAvailable={true}
                firebaseAuthStatus="signed-out"
                isFirebaseSigningIn={true}
            />
        );

        expect(screen.getByText('Signing in...')).toBeInTheDocument();
    });

    it('calls onFirebaseSignIn when sign in clicked', () => {
        const onFirebaseSignIn = vi.fn();
        render(
            <SyncSettingsTab
                {...defaultProps}
                isFirebaseAvailable={true}
                onFirebaseSignIn={onFirebaseSignIn}
            />
        );

        fireEvent.click(screen.getByText('Sign in with Google'));
        expect(onFirebaseSignIn).toHaveBeenCalled();
    });

    it('calls onFirebaseSignOut when sign out clicked', async () => {
        const onFirebaseSignOut = vi.fn();
        await act(async () => {
            render(
                <SyncSettingsTab
                    {...defaultProps}
                    isFirebaseAvailable={true}
                    firebaseAuthStatus="signed-in"
                    firebaseUserEmail="user@example.com"
                    onFirebaseSignOut={onFirebaseSignOut}
                />
            );
        });

        fireEvent.click(screen.getByText('Sign Out'));
        expect(onFirebaseSignOut).toHaveBeenCalled();
    });

    it('calls onFirebaseConfigChange when API key changed', () => {
        const onFirebaseConfigChange = vi.fn();
        render(
            <SyncSettingsTab
                {...defaultProps}
                isFirebaseAvailable={false}
                onFirebaseConfigChange={onFirebaseConfigChange}
            />
        );

        fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'new-key' } });
        expect(onFirebaseConfigChange).toHaveBeenCalledWith({ apiKey: 'new-key' });
    });
    it('updates Google Client IDs', () => {
        render(<SyncSettingsTab {...defaultProps} />);

        const webInput = screen.getByLabelText('Web Client ID');
        fireEvent.change(webInput, { target: { value: 'new-web-id' } });
        expect(mockSetGoogleClientId).toHaveBeenCalledWith('new-web-id');

        const iosInput = screen.getByLabelText('iOS Client ID');
        fireEvent.change(iosInput, { target: { value: 'new-ios-id' } });
        expect(mockSetGoogleIosClientId).toHaveBeenCalledWith('new-ios-id');
    });

    describe('regression: reading a pasted Firebase snippet', () => {
        const live = { apiKey: 'AIzaLIVE', authDomain: 'p.firebaseapp.com', projectId: 'p', appId: '1:2:web:3' };

        it.each([
            ['double-quoted keys (JSON)', JSON.stringify(live)],
            ['single-quoted keys and values', `{ 'apiKey': 'AIzaLIVE', 'authDomain': 'p.firebaseapp.com', 'projectId': 'p', 'appId': '1:2:web:3' }`],
            ['template quotes', '{ apiKey: `AIzaLIVE`, authDomain: `p.firebaseapp.com`, projectId: `p`, appId: `1:2:web:3` }'],
            ['typographic quotes', '{ apiKey: “AIzaLIVE”, authDomain: ‘p.firebaseapp.com’, projectId: “p”, appId: “1:2:web:3” }'],
            ['assignments', 'config.apiKey = "AIzaLIVE"; config.authDomain = "p.firebaseapp.com"; config.projectId = "p"; config.appId = "1:2:web:3";'],
            [
                'old values left in comments',
                `/* apiKey: "OLD", */ const c = {
                    // apiKey: "OLD", projectId: "old",
                    apiKey: "AIzaLIVE", // don't share
                    databaseURL: "https://p.firebaseio.com",
                    authDomain: "p.firebaseapp.com", projectId: "p", appId: "1:2:web:3",
                };`,
            ],
        ])('reads %s', (_name, text) => {
            expect(parseFirebaseConfigSnippet(text)).toEqual(live);
        });

        it('finds nothing in unrelated text, empty values or look-alike keys', () => {
            expect(parseFirebaseConfigSnippet('npm install firebase')).toEqual({});
            expect(parseFirebaseConfigSnippet('{ apiKey: "", myprojectId: "x" }')).toEqual({});
        });
    });

    describe('regression: the workspace list and the connection card', () => {
        const signedIn: SyncSettingsTabProps = {
            ...defaultProps,
            isFirebaseAvailable: true,
            firebaseAuthStatus: 'signed-in',
            firestoreStatus: 'connected',
            firebaseUserEmail: 'user@example.com',
        };
        const library = { workspaceId: 'ws_1', name: 'My Library', createdAt: 1, schemaVersion: 1 };

        it('lists again when a first sign-in gets its library after the first look', async () => {
            render(<SyncSettingsTab {...signedIn} />);
            expect(await screen.findByText(/No workspaces yet/)).toBeInTheDocument();

            listWorkspaces.mockResolvedValue([library]);
            act(() => useSyncStore.setState({ activeWorkspaceId: 'ws_1' }));

            expect(await screen.findByText('● Active')).toBeInTheDocument();
            expect(screen.queryByText('None Selected')).not.toBeInTheDocument();
        });

        it('a workspace that was created is not reported as failed when only the refresh fails', async () => {
            vi.spyOn(console, 'error').mockImplementation(() => {});
            const { useToastStore } = await import('@store/useToastStore');
            useToastStore.setState({ toasts: [] });
            render(<SyncSettingsTab {...signedIn} />);
            await screen.findByText(/No workspaces yet/);

            listWorkspaces.mockRejectedValue(new Error('offline'));
            fireEvent.change(screen.getByLabelText('New workspace name'), { target: { value: 'Book Club' } });
            await act(async () => {
                fireEvent.click(screen.getByRole('button', { name: 'Create' }));
            });

            expect(await screen.findByTestId('workspace-list-error')).toBeInTheDocument();
            expect(useToastStore.getState().toasts.map((t) => t.message)).toEqual(['Workspace "Book Club" created!']);
        });

        it('never calls a failed or a halted connection "Connecting..."', async () => {
            useSyncStore.setState({ activeWorkspaceId: 'ws_1' });
            const { rerender } = render(<SyncSettingsTab {...signedIn} firestoreStatus="error" />);
            await screen.findByText('● Active', {}, { timeout: 100 }).catch(() => undefined);
            const card = screen.getByTestId('sync-connection-card');
            expect(card).toHaveTextContent('Sync error');

            rerender(<SyncSettingsTab {...signedIn} firestoreStatus="connecting" />);
            expect(card).toHaveTextContent('Connecting...');

            await act(async () => {
                useSyncStore.setState({ activeWorkspaceId: null });
            });
            rerender(<SyncSettingsTab {...signedIn} firestoreStatus="disconnected" />);
            expect(card).toHaveTextContent('Not syncing yet');
        });
    });

    describe('regression: Firebase setup by hand', () => {
        it('offers every required field and waits for Continue before leaving the form', () => {
            const onFirebaseConfigChange = vi.fn();
            render(
                <SyncSettingsTab
                    {...defaultProps}
                    firebaseConfig={{ ...defaultProps.firebaseConfig, apiKey: 'k', authDomain: 'a.test', projectId: 'p' }}
                    onFirebaseConfigChange={onFirebaseConfigChange}
                />
            );
            expect(screen.getByText('Still needed: App ID')).toBeInTheDocument();

            fireEvent.change(screen.getByLabelText('App ID'), { target: { value: '1:2:web:3' } });
            expect(onFirebaseConfigChange).not.toHaveBeenCalled();
            expect(screen.getByLabelText('App ID')).toHaveValue('1:2:web:3');

            fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
            expect(onFirebaseConfigChange).toHaveBeenCalledWith({ appId: '1:2:web:3' });
        });

        it('says so when pasted text holds no Firebase settings', () => {
            render(<SyncSettingsTab {...defaultProps} />);
            fireEvent.change(screen.getByTestId('firebase-config-paste'), { target: { value: 'hello' } });
            expect(screen.getByRole('alert')).toHaveTextContent('No Firebase settings found');
        });
    });

    describe('regression: sync state is described as it is', () => {
        const renderSignedIn = async (props: Partial<SyncSettingsTabProps>) => {
            await act(async () => {
                render(<SyncSettingsTab {...defaultProps} isFirebaseAvailable firebaseAuthStatus="signed-in" {...props} />);
            });
        };

        it('reports an error instead of connecting forever', async () => {
            await renderSignedIn({ firestoreStatus: 'error' });
            expect(screen.getByText('Sync error')).toBeInTheDocument();
            expect(screen.queryByText('Connecting...')).not.toBeInTheDocument();
        });

        it('does not claim to be syncing before a workspace is chosen', async () => {
            await renderSignedIn({ firestoreStatus: 'disconnected' });
            expect(screen.getByText('Not syncing yet')).toBeInTheDocument();
            expect(screen.queryByText(/syncing automatically/)).not.toBeInTheDocument();
        });

        it('shows sign-out progress and blocks a second click', async () => {
            const onFirebaseSignOut = vi.fn(() => new Promise<void>(() => {}));
            await renderSignedIn({ firestoreStatus: 'connected', onFirebaseSignOut });
            fireEvent.click(screen.getByRole('button', { name: 'Sign Out' }));
            expect(screen.getByRole('button', { name: 'Signing out...' })).toBeDisabled();
        });

        it('says so when switching workspace fails', async () => {
            const showToast = vi.fn();
            useToastStore.setState({ showToast });
            const spy = vi.spyOn(createSync, 'getSyncOrchestratorAsync').mockResolvedValue({
                listWorkspaces: async () => [{ workspaceId: 'w1', name: 'Home', schemaVersion: 1 }],
                switchWorkspace: async () => { throw new Error('offline'); },
            } as unknown as Awaited<ReturnType<typeof createSync.getSyncOrchestratorAsync>>);
            await renderSignedIn({ firestoreStatus: 'disconnected' });
            await act(async () => {
                fireEvent.click(screen.getByRole('button', { name: 'Switch to workspace Home' }));
            });
            expect(showToast).toHaveBeenCalledWith(expect.stringContaining('Could not switch'), 'error');
            spy.mockRestore();
        });
    });

    it('regression: saves the device name with Enter', () => {
        const onDeviceRename = vi.fn();
        render(<SyncSettingsTab {...defaultProps} onDeviceRename={onDeviceRename} />);
        const input = screen.getByLabelText('Device Name');
        fireEvent.change(input, { target: { value: ' Tablet ' } });
        fireEvent.submit(input);
        expect(onDeviceRename).toHaveBeenCalledWith('Tablet');
    });

    describe('regression: toasts and Drive scan state do not re-render the tab', () => {
        it('ignores store fields the tab does not render', () => {
            let commits = 0;
            render(
                <React.Profiler id="sync-tab" onRender={() => { commits++; }}>
                    <SyncSettingsTab {...defaultProps} />
                </React.Profiler>
            );
            commits = 0;
            act(() => {
                useToastStore.getState().showToast('hello', 'info');
            });
            act(() => {
                useDriveStore.getState().setScanning(true);
            });
            expect(commits).toBe(0);
        });
    });
});
