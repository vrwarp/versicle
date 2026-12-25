/**
 * Unit tests for the main-thread bridge. The real client (real Comlink, real replication
 * table) talks over a MessageChannel to a recording stand-in for the worker engine, so the
 * ORDER in which messages reach the worker is what gets asserted.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as Comlink from 'comlink';
import type { TTSProviderEvents } from '@lib/tts/engine/PlaybackBackend';
import type { EngineStateUpdate } from '@lib/tts/engine/WorkerEngineContext';
import type { BackendEvent, EngineHost } from '@lib/tts/engine/WorkerTtsEngine';

const { backendState } = vi.hoisted(() => ({
    backendState: { events: undefined as undefined | TTSProviderEvents },
}));

// The audio backend and media platform need browser media APIs jsdom does not have.
vi.mock('@lib/tts/TTSProviderManager', () => ({
    TTSProviderManager: class {
        constructor(events: TTSProviderEvents) { backendState.events = events; }
        async play() {}
        stop() {}
    },
}));
vi.mock('@lib/tts/PlatformIntegration', () => ({ PlatformIntegration: class {} }));

import { createWorkerEngineClient } from './createWorkerEngineClient';
import { useTTSSettingsStore } from '@store/useTTSSettingsStore';

/** Records every message the main thread sends, in arrival order. */
class RecordingEngine {
    readonly calls: string[] = [];
    readonly updates: EngineStateUpdate[] = [];
    readonly events: BackendEvent[] = [];
    host: Comlink.Remote<EngineHost> | null = null;
    onUpdate: (update: EngineStateUpdate) => void = () => {};
    setBookFailure: Error | null = null;

    connect(host: Comlink.Remote<EngineHost>): void { this.host = host; }
    applyStateUpdate(update: EngineStateUpdate): void {
        this.updates.push(update);
        this.onUpdate(update);
    }
    hasReplicated(): boolean { return true; }
    dispatchBackendEvent(event: BackendEvent): void { this.events.push(event); }
    setBookId(bookId: string | null): void {
        if (this.setBookFailure) throw this.setBookFailure;
        this.calls.push(`setBookId:${bookId}`);
    }
    loadSectionBySectionId(sectionId: string): void { this.calls.push(`load:${sectionId}`); }
}

let workerEngine: RecordingEngine;
let workers: FakeWorker[] = [];
/** When false the worker script "never starts": nothing answers its messages. */
let workerStarts = true;

/** A `Worker` whose far side is {@link RecordingEngine} on a MessageChannel. */
class FakeWorker extends EventTarget {
    readonly terminate = vi.fn(() => { this.channel.port1.close(); this.channel.port2.close(); });
    private readonly channel = new MessageChannel();

    constructor() {
        super();
        workers.push(this);
        if (workerStarts) Comlink.expose(workerEngine, this.channel.port1);
        this.channel.port2.onmessage = (e: MessageEvent) =>
            this.dispatchEvent(new MessageEvent('message', { data: e.data, ports: [...e.ports] }));
    }
    postMessage(message: unknown, transfer: Transferable[] = []): void {
        this.channel.port2.postMessage(message, transfer);
    }
}

describe('createWorkerEngineClient', () => {
    beforeEach(() => {
        workerEngine = new RecordingEngine();
        workers = [];
        workerStarts = true;
        vi.stubGlobal('Worker', FakeWorker);
    });

    afterEach(() => {
        workers.forEach((w) => w.terminate());
        vi.unstubAllGlobals();
    });

    describe('regression: commands issued right after setBook do not overtake it', () => {
        it('the worker switches book before it loads the section', async () => {
            const client = await createWorkerEngineClient();

            const switched = client.setBook('b1');
            const loaded = client.engine.loadSectionBySectionId('s1');
            await Promise.all([switched, loaded]);

            await vi.waitFor(() => expect(workerEngine.calls).toHaveLength(2));
            expect(workerEngine.calls).toEqual(['setBookId:b1', 'load:s1']);
            client.dispose();
        });

        it('closing a book right after opening it leaves the worker with no book', async () => {
            const client = await createWorkerEngineClient();

            await Promise.all([client.setBook('b1'), client.setBook(null)]);

            await vi.waitFor(() => expect(workerEngine.calls).toHaveLength(2));
            expect(workerEngine.calls).toEqual(['setBookId:b1', 'setBookId:null']);
            client.dispose();
        });

        it('reports a failed book switch to the caller', async () => {
            const client = await createWorkerEngineClient();
            workerEngine.setBookFailure = new Error('switch failed');

            await expect(client.setBook('b1')).rejects.toThrow('switch failed');
            client.dispose();
        });
    });

    describe('regression: a store change during boot replication reaches the worker', () => {
        it('replicates a language picked while the snapshots are still being sent', async () => {
            const before = useTTSSettingsStore.getState().activeLanguage;
            workerEngine.onUpdate = (update) => {
                if (update.kind !== 'activeLanguage') return;
                workerEngine.onUpdate = () => {};
                useTTSSettingsStore.setState({ activeLanguage: 'fr' });
            };

            const client = await createWorkerEngineClient();
            try {
                await vi.waitFor(() => expect(
                    workerEngine.updates.filter((u) => u.kind === 'activeLanguage').at(-1),
                ).toEqual({ kind: 'activeLanguage', lang: 'fr' }));
            } finally {
                client.dispose();
                useTTSSettingsStore.setState({ activeLanguage: before });
            }
        });
    });

    describe('regression: a worker that cannot start fails the boot at once', () => {
        it('rejects with the worker error and terminates the worker', async () => {
            workerStarts = false;
            const boot = createWorkerEngineClient();
            workers[0].dispatchEvent(new ErrorEvent('error', { message: 'bad module' }));

            await expect(boot).rejects.toThrow('bad module');
            expect(workers[0].terminate).toHaveBeenCalled();
        }, 2000);
    });

    it('stamps playback events with the last play/stop the backend received', async () => {
        const client = await createWorkerEngineClient();
        await workerEngine.host!.backendPlay('One.', { voiceId: 'v', speed: 1 }, 7);
        backendState.events!.onStart();
        await workerEngine.host!.backendStop(8);
        backendState.events!.onEnd();

        await vi.waitFor(() => expect(workerEngine.events).toEqual([
            { type: 'start', command: 7 },
            { type: 'end', command: 8 },
        ]));
        client.dispose();
    });
});
