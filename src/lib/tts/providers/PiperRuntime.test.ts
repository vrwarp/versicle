/**
 * PiperRuntime unit suite: worker lifecycle and the request-id protocol, driven
 * through a hand-operated Worker double so each test decides when (and whether)
 * the worker replies.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PiperRuntime } from './PiperRuntime';

const VOICE_A = { modelUrl: 'https://example.test/a.onnx', configUrl: 'https://example.test/a.onnx.json' };
const VOICE_B = { modelUrl: 'https://example.test/b.onnx', configUrl: 'https://example.test/b.onnx.json' };

interface InitMessage { requestId: number; input: string; modelUrl: string }

class ManualWorker {
    static created: ManualWorker[] = [];
    readonly posted: InitMessage[] = [];
    terminated = false;
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onerror: ((event: unknown) => void) | null = null;
    constructor() { ManualWorker.created.push(this); }
    postMessage(data: InitMessage) { this.posted.push(data); }
    terminate() { this.terminated = true; }
    /** Answer the most recent init message. */
    reply() {
        const requestId = this.posted.at(-1)?.requestId;
        this.onmessage?.({ data: { kind: 'output', requestId, file: new Blob(['pcm']), duration: 1 } });
    }
}

/** Let every already-resolvable promise chain run. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('PiperRuntime', () => {
    let store: Map<string, Blob>;
    /** When set, Cache API reads wait on it (a slow disk). */
    let readGate: Promise<void> | null;

    beforeEach(() => {
        ManualWorker.created = [];
        readGate = null;
        store = new Map([VOICE_A, VOICE_B].flatMap((v) => [
            [v.modelUrl, new Blob(['model'])] as const,
            [v.configUrl, new Blob(['{}'])] as const,
        ]));
        vi.stubGlobal('Worker', ManualWorker);
        vi.stubGlobal('caches', {
            open: async () => ({
                match: async (url: string) => {
                    if (readGate) await readGate;
                    const blob = store.get(url);
                    return blob ? { blob: async () => blob } : undefined;
                },
                delete: async (url: string) => store.delete(url),
            }),
        });
        vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('rejects the in-flight request on a crash and serves the next one from a new worker', async () => {
        const runtime = new PiperRuntime();
        const first = runtime.generate({ text: 'one', ...VOICE_A });
        const firstFails = expect(first).rejects.toThrow('crashed');
        await flush();
        ManualWorker.created[0].onerror?.({});
        await firstFails;

        const second = runtime.generate({ text: 'two', ...VOICE_A });
        await flush();
        ManualWorker.created[1].reply();
        await expect(second).resolves.toMatchObject({ duration: 1 });
        runtime.dispose();
    });

    describe('regression: dispose() while the model is still being read', () => {
        it('rejects the request and never starts a worker nobody can stop', async () => {
            let openGate = () => {};
            readGate = new Promise((resolve) => { openGate = resolve; });
            const runtime = new PiperRuntime();
            let outcome = 'pending';
            runtime.generate({ text: 'one', ...VOICE_A }).then(
                () => { outcome = 'resolved'; },
                (e: Error) => { outcome = e.message; },
            );
            await flush();

            runtime.dispose();
            openGate();
            await flush();

            expect(ManualWorker.created).toHaveLength(0);
            expect(outcome).toBe('PiperRuntime is disposed');
        });
    });

    describe('regression: deleting one voice while another is speaking', () => {
        it('leaves the other voice\'s request and worker alone', async () => {
            const runtime = new PiperRuntime();
            const speaking = runtime.generate({ text: 'one', ...VOICE_A });
            speaking.catch(() => {});
            await flush();

            await runtime.deleteModel(VOICE_B.modelUrl, VOICE_B.configUrl);

            expect(store.has(VOICE_B.modelUrl)).toBe(false);
            expect(ManualWorker.created[0].terminated).toBe(false);
            ManualWorker.created[0].reply();
            await expect(speaking).resolves.toMatchObject({ duration: 1 });
            runtime.dispose();
        });

        it('still drops the worker that holds the deleted voice', async () => {
            const runtime = new PiperRuntime();
            const speaking = runtime.generate({ text: 'one', ...VOICE_A });
            const rejected = expect(speaking).rejects.toThrow('Model deleted');
            await flush();

            await runtime.deleteModel(VOICE_A.modelUrl, VOICE_A.configUrl);

            await rejected;
            expect(ManualWorker.created[0].terminated).toBe(true);
            runtime.dispose();
        });
    });

    describe('regression: an uncaught worker error reported twice', () => {
        // An uncaught exception reaches the main thread as an 'error' message with no
        // request id and then again as the Worker's own error event.
        it('fails only the request that crashed, not the one queued behind it', async () => {
            const runtime = new PiperRuntime();
            const first = runtime.generate({ text: 'one', ...VOICE_A });
            const firstFails = expect(first).rejects.toThrow('RuntimeError: unreachable');
            const second = runtime.generate({ text: 'two', ...VOICE_A });
            second.catch(() => {});
            await flush();

            const crashed = ManualWorker.created[0];
            crashed.onmessage?.({ data: { kind: 'error', error: 'RuntimeError: unreachable' } });
            await firstFails;
            await flush();
            crashed.onerror?.({});
            await flush();

            ManualWorker.created.at(-1)?.reply();
            await expect(second).resolves.toMatchObject({ duration: 1 });
            expect(crashed.terminated).toBe(true);
            runtime.dispose();
        });
    });
});
