import { describe, it, expect, vi, afterEach } from 'vitest';
import { runCancellable, CancellationError } from './cancellable-task-runner';

describe('runCancellable', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('should run a generator to completion', async () => {
        const resultItems: string[] = [];
        const generatorFn = function* () {
            resultItems.push('start');
            yield Promise.resolve('step1');
            resultItems.push('middle');
            yield Promise.resolve('step2');
            resultItems.push('end');
            return 'finished';
        };

        const { result } = runCancellable(generatorFn());

        const value = await result;

        expect(resultItems).toEqual(['start', 'middle', 'end']);
        expect(value).toBe('finished');
    });

    it('should resolve yielded promises', async () => {
        let capturedValue: string | undefined;
        const generatorFn = function* () {
            capturedValue = yield Promise.resolve('resolved-value');
        };

        const { result } = runCancellable(generatorFn());
        await result;

        expect(capturedValue).toBe('resolved-value');
    });

    it('should handle yielded non-promises (sync values)', async () => {
        let capturedValue: string | undefined;
        const generatorFn = function* () {
            // yield a string directly
            capturedValue = yield 'sync-value';
        };

        const { result } = runCancellable(generatorFn());
        await result;

        expect(capturedValue).toBe('sync-value');
    });

    it('should stop execution when cancelled', async () => {
        const resultItems: string[] = [];
        const generatorFn = function* () {
            resultItems.push('start');
            yield new Promise((resolve) => setTimeout(resolve, 20));
            resultItems.push('should-not-be-reached');
        };

        const { cancel } = runCancellable(generatorFn());

        // Wait a bit, but less than the promise delay
        await new Promise((resolve) => setTimeout(resolve, 5));

        // Cancel the task
        cancel();

        // Wait longer than the promise delay
        await new Promise((resolve) => setTimeout(resolve, 30));

        expect(resultItems).toEqual(['start']);
    });

    it('should throw CancellationError into generator on cancellation', async () => {
        let errorCaught: unknown;
        const generatorFn = function* () {
            try {
                yield new Promise((resolve) => setTimeout(resolve, 20));
            } catch (err) {
                errorCaught = err;
            }
        };

        const { cancel } = runCancellable(generatorFn());
        await new Promise((resolve) => setTimeout(resolve, 5));
        cancel();
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(errorCaught).toBeInstanceOf(CancellationError);
    });

    it('should execute finally block on cancellation', async () => {
        let finallyExecuted = false;
        const generatorFn = function* () {
            try {
                yield new Promise((resolve) => setTimeout(resolve, 20));
            } finally {
                finallyExecuted = true;
            }
        };

        const { cancel } = runCancellable(generatorFn());
        await new Promise((resolve) => setTimeout(resolve, 5));
        cancel();
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(finallyExecuted).toBe(true);
    });

    it('should call onCancel callback when cancelled', async () => {
        const onCancel = vi.fn();
        const generatorFn = function* () {
            yield new Promise((resolve) => setTimeout(resolve, 20));
        };

        const { cancel } = runCancellable(generatorFn(), onCancel);
        cancel();

        expect(onCancel).toHaveBeenCalledTimes(1);
    });

    it('should log warning if generator ignores cancellation and continues', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

        const generatorFn = function* () {
            try {
                yield new Promise((resolve) => setTimeout(resolve, 20));
            } catch {
                // Ignore error and continue yielding
            }
            yield Promise.resolve('ignoring cancellation');
        };

        const { cancel } = runCancellable(generatorFn());
        await new Promise((resolve) => setTimeout(resolve, 5));
        cancel();
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(warnSpy).toHaveBeenCalledWith(
            '[CancellableTaskRunner]',
            expect.stringContaining('Generator did not complete after cancellation'),
            expect.any(String)
        );
    });

    it('should handle errors thrown by generator by rejecting the result promise', async () => {
        // eslint-disable-next-line require-yield
        const generatorFn = function* () {
             throw new Error('Test error');
        };

        const { result } = runCancellable(generatorFn());

        await expect(result).rejects.toThrow('Test error');
    });

    describe('regression: a promise yielded from a catch block is awaited', () => {
        it('resumes the generator with the resolved value, not the promise', async () => {
            // Captured inside the generator: the result promise would unwrap a
            // returned Promise, so asserting on `result` alone proves nothing.
            let received: unknown;
            const generatorFn = function* (): Generator<unknown, unknown, unknown> {
                try {
                    yield Promise.reject(new Error('primary failed'));
                } catch {
                    received = yield Promise.resolve('fallback');
                    return received;
                }
                return 'unreachable';
            };

            const { result } = runCancellable(generatorFn());

            await expect(result).resolves.toBe('fallback');
            expect(received).toBe('fallback');
        });

        it('throws a rejection of that promise back into the generator', async () => {
            const generatorFn = function* (): Generator<unknown, unknown, unknown> {
                try {
                    yield Promise.reject(new Error('primary failed'));
                } catch {
                    try {
                        yield Promise.reject(new Error('fallback failed'));
                    } catch (err) {
                        return (err as Error).message;
                    }
                }
                return 'unreachable';
            };

            const { result } = runCancellable(generatorFn());

            await expect(result).resolves.toBe('fallback failed');
        });
    });
    describe('regression: a cancel issued from inside the generator still runs its finally blocks', () => {
        it('unwinds the generator at its next yield', async () => {
            const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
            const events: string[] = [];
            const task: { cancel?: () => void } = {};
            let release: () => void = () => {};
            const started = new Promise<void>((resolve) => { release = resolve; });
            const onCancel = vi.fn();

            const generatorFn = function* () {
                try {
                    yield started;
                    // e.g. a state update whose subscriber tears the task down
                    task.cancel!();
                    events.push('after-cancel');
                    yield new Promise(() => {});
                    events.push('resumed');
                } catch (err) {
                    events.push(err instanceof CancellationError ? 'cancellation' : 'other-error');
                    throw err;
                } finally {
                    events.push('finally');
                }
            };

            task.cancel = runCancellable(generatorFn(), onCancel).cancel;
            release();
            await new Promise((resolve) => setTimeout(resolve, 0));

            expect(events).toEqual(['after-cancel', 'cancellation', 'finally']);
            expect(onCancel).toHaveBeenCalledTimes(1);
            expect(errorSpy).not.toHaveBeenCalled();
        });
    });
});
