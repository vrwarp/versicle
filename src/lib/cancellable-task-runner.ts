/**
 * Error thrown when a task is cancelled.
 */
export class CancellationError extends Error {
  constructor(message = 'Task cancelled') {
    super(message);
    this.name = 'CancellationError';
  }
}

import { createLogger } from './logger';

const logger = createLogger('CancellableTaskRunner');

// Helper to safely ignore promise rejections
function safelyIgnorePromise(value: unknown) {
  const thenable = value as { catch?: (onRejected: () => void) => void } | null | undefined;
  if (value instanceof Promise || (thenable && typeof thenable.catch === 'function')) {
    thenable!.catch!(() => {}); // Suppress unhandled promise rejection
  }
}

/**
 * Runs a generator function that yields Promises, allowing for the execution flow to be cancelled.
 *
 * ## Why use this pattern?
 * Standard async/await functions in JavaScript cannot be easily cancelled from the outside.
 * Once an async function starts awaiting a promise, it will continue to execute the subsequent lines
 * when the promise resolves, even if the result is no longer needed (e.g., a React component unmounted,
 * or a new request superseded the old one).
 *
 * Common workarounds involve manually checking an `isCancelled` boolean after every `await`:
 *
 * ```ts
 * const load = async () => {
 *   const data = await fetchData();
 *   if (isCancelled) return; // Manual check
 *   const processed = await processData(data);
 *   if (isCancelled) return; // Manual check
 *   setState(processed);
 * }
 * ```
 *
 * This pattern is error-prone and verbose. The `runCancellable` utility automates this check.
 * By using a generator, the runner controls the resumption of execution. If the task is cancelled,
 * the runner throws a `CancellationError` into the generator, ensuring `finally` blocks are executed
 * for cleanup.
 *
 * ## Usage Example
 *
 * ```ts
 * import { runCancellable, CancellationError } from './cancellable-task-runner';
 *
 * useEffect(() => {
 *   // Define your logic as a generator
 *   const loadData = function* (id: string) {
 *      setIsLoading(true);
 *      try {
 *        // Use `yield` instead of `await`
 *        const data = yield api.fetchItem(id);
 *        // If cancelled while fetching, this line is never reached (CancellationError is thrown).
 *        setResult(data);
 *      } catch (err) {
 *        if (err instanceof CancellationError) {
 *          // Handle cancellation specifically if needed
 *        } else {
 *          // Handle other errors
 *          setError(err);
 *        }
 *      } finally {
 *        // Finally blocks run even on cancellation
 *        setIsLoading(false);
 *      }
 *   };
 *
 *   // Start the task
 *   const { cancel } = runCancellable(loadData(currentId), () => {
 *      console.log('Task was cancelled!');
 *   });
 *
 *   // Cleanup on unmount or dependency change
 *   return () => cancel();
 * }, [currentId]);
 * ```
 *
 * @param generator - The generator object (created by calling a generator function) that yields Promises.
 * @param onCancel - Optional callback invoked if the task is cancelled.
 * @returns An object containing `result` (Promise resolving to the generator's return value) and `cancel` (function to stop execution).
 */
export function runCancellable<TReturn = void>(
  generator: Generator<unknown, TReturn, unknown>,
  onCancel?: () => void
) {
  let cancelled = false;
  // True while the generator's own code is executing (inside next()/throw()).
  let running = false;

  // Throw CancellationError into the suspended generator to trigger finally blocks.
  const unwind = () => {
    try {
        if (generator.throw) {
            const result = generator.throw(new CancellationError());
            if (!result.done) {
                safelyIgnorePromise(result.value);
                logger.warn(
                    'Generator did not complete after cancellation. Ensure you are not catching CancellationError and continuing execution, or yielding more promises in the finally block.',
                    new Error().stack
                );
            }
        }
    } catch (err) {
        // If the generator throws an error (other than completing), log it if it's not the CancellationError itself re-thrown
        if (!(err instanceof CancellationError)) {
             logger.error('Error during generator cancellation:', err);
        }
    }
  };

  const resultPromise = new Promise<TReturn>((resolve, reject) => {
    // One step of the generator: `advance` resumes it (with a value, or by
    // throwing an error into it), then whatever it yields is awaited. A
    // promise yielded from a `catch` block goes through here like any other,
    // so it is awaited too and not handed back to the generator unresolved.
    const step = async (advance: () => IteratorResult<unknown, TReturn>) => {
      if (cancelled) return;

      let result: IteratorResult<unknown, TReturn>;
      running = true;
      try {
        result = advance();
      } catch (e) {
        // The generator did not handle the error (or threw its own): reject
        // the result promise. After a cancellation there is nobody to tell.
        if (!cancelled) reject(e);
        return;
      } finally {
        running = false;
      }

      if (result.done) {
        resolve(result.value);
        return;
      }

      // Check if cancelled immediately after resuming (in case sync logic inside the generator caused cancellation).
      // cancel() could not throw into the generator then — it was the code
      // running — so it is unwound here, now that it is suspended at a yield.
      if (cancelled) {
        safelyIgnorePromise(result.value);
        unwind();
        return;
      }

      // Wait for the yielded promise. A rejection that arrives after a
      // cancellation is swallowed here, so it is never an unhandled rejection.
      let value: unknown;
      try {
        value = await result.value;
      } catch (err) {
        if (cancelled) return;
        void step(() => generator.throw(err));
        return;
      }

      if (cancelled) return;

      void step(() => generator.next(value));
    };

    void step(() => generator.next());
  });

  // Attach a dummy catch handler to the returned promise so that if it rejects when nobody is awaiting it,
  // Node doesn't crash the process with an UnhandledPromiseRejection warning.
  // We still return `resultPromise` so the caller can handle it if they choose to.
  safelyIgnorePromise(resultPromise);

  const cancel = () => {
    if (cancelled) return;
    cancelled = true;

    // A cancel() issued by the generator's own synchronous code cannot throw
    // into it ("Generator is already running"); `step` unwinds it as soon as
    // it suspends.
    if (!running) unwind();

    onCancel?.();
  };

  return { result: resultPromise, cancel };
}
