/**
 * useDrivePreview — React access to the partial-fetch Drive preview service.
 *
 * Fronts DriveMetadataService.getPreview with the lifecycle a component needs:
 * cancellation on unmount / fileId change (an AbortSignal threaded to the
 * ranged fetch, so a fast scroll doesn't keep spending the background quota on
 * rows that left the viewport), and an object URL for the cover Blob that is
 * revoked on cleanup.
 *
 * `enabled` gates the fetch — pass the row's intersection-observer visibility
 * so the network call only happens for on-screen rows (R4). `priority`
 * defaults to 'viewport'; the restore/preview dialogs pass 'interactive'.
 *
 * A mounted preview is refreshed in two cases, because the component showing it
 * may never remount: the file's bytes changed on Drive (pass `md5Checksum` from
 * the index), and a Google sign-in completed after this preview was refused for
 * want of one.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { getDriveMetadataService, getGoogleAuthClient } from '@domains/google';
import type { DrivePreviewOutcome, DrivePreviewPriority } from '@domains/google';

export interface UseDrivePreviewResult {
  status: DrivePreviewOutcome['status'] | 'idle' | 'loading';
  title?: string;
  author?: string;
  description?: string;
  language?: string;
  /** Object URL for the cover image, valid until the hook re-runs. */
  coverUrl?: string;
  /** True while the ranged fetch is in flight. */
  loading: boolean;
  /** True when the token was unavailable — the caller can offer a reconnect. */
  needsAuth: boolean;
  /** Ask again after a failure. */
  retry: () => void;
}

interface Options {
  /** The file's content hash in the index; a new value fetches the preview again. */
  md5Checksum?: string;
  enabled?: boolean;
  priority?: DrivePreviewPriority;
  interactive?: boolean;
}

interface InternalState {
  /** The file + content hash this state describes (undefined while inactive). */
  forTarget?: string;
  /** Bumped to run the fetch again for an unchanged target. */
  attempt: number;
  loading: boolean;
  outcome: DrivePreviewOutcome | null;
}

export function useDrivePreview(
  fileId: string | undefined,
  { md5Checksum, enabled = true, priority = 'viewport', interactive = false }: Options = {},
): UseDrivePreviewResult {
  const [state, setState] = useState<InternalState>({ attempt: 0, loading: false, outcome: null });
  const active = !!fileId && enabled;
  const target = active ? `${fileId}\u0000${md5Checksum ?? ''}` : undefined;
  const { attempt } = state;

  const retry = useCallback(() => {
    setState((s) => ({ ...s, attempt: s.attempt + 1, loading: true, outcome: null }));
  }, []);

  // Derived reset DURING RENDER (React's "adjust state on prop change" pattern):
  // whenever the target changes we drop to loading with a cleared outcome,
  // and when disabled we return to idle. Keeping this out of the effect avoids
  // synchronous setState-in-effect (react-hooks/set-state-in-effect).
  if (state.forTarget !== target) {
    setState({ forTarget: target, attempt: 0, loading: active, outcome: null });
  }

  useEffect(() => {
    if (!target || !fileId) return;
    const controller = new AbortController();
    let cancelled = false;
    // All setState happens in async callbacks (never synchronously here). The
    // Promise.resolve wrapper also routes an unwired-service throw into .catch
    // instead of throwing out of the effect.
    Promise.resolve()
      .then(() =>
        getDriveMetadataService().getPreview(fileId, {
          priority,
          interactive,
          signal: controller.signal,
        }),
      )
      .then((result) => {
        if (!cancelled) {
          setState((s) => (s.forTarget === target ? { ...s, loading: false, outcome: result } : s));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setState((s) =>
            s.forTarget === target ? { ...s, loading: false, outcome: { status: 'error' } } : s,
          );
        }
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [fileId, target, attempt, priority, interactive]);

  // Turned away for want of a token: try again once somebody signs in. Tokens
  // live in memory only, so after every reload the whole shelf is in this state.
  const needsAuth = state.outcome?.status === 'auth';
  useEffect(() => {
    if (!needsAuth) return;
    return getGoogleAuthClient().onConnect((serviceId) => {
      if (serviceId !== 'drive') return;
      setState((s) =>
        s.outcome?.status === 'auth'
          ? { ...s, attempt: s.attempt + 1, loading: true, outcome: null }
          : s,
      );
    });
  }, [needsAuth]);

  const coverBlob = state.outcome?.preview?.cover;
  const coverUrl = useMemo(
    () => (coverBlob ? URL.createObjectURL(coverBlob) : undefined),
    [coverBlob],
  );
  useEffect(() => {
    return () => {
      if (coverUrl) URL.revokeObjectURL(coverUrl);
    };
  }, [coverUrl]);

  // One object per state, so a consumer can hold on to (and compare) a result.
  return useMemo(() => {
    if (!active) return { status: 'idle', loading: false, needsAuth: false, retry };
    const preview = state.outcome?.preview;
    return {
      status: state.loading ? 'loading' : (state.outcome?.status ?? 'idle'),
      title: preview?.title,
      author: preview?.author,
      description: preview?.description,
      language: preview?.language,
      coverUrl,
      loading: state.loading,
      needsAuth,
      retry,
    };
  }, [active, state.loading, state.outcome, coverUrl, needsAuth, retry]);
}
