import { GoogleAuthRequiredError } from '@domains/google';
import { presentError } from '@app/errors/presentError';
import { AppError } from '~types/errors';

export const DRIVE_RECONNECT_MESSAGE = 'Google Drive needs to be reconnected. Sign in and try again.';

/**
 * What went wrong with a Drive request, and what to do about it. `target` names
 * the thing that was asked for, because a 404 on the linked folder and a 404 on
 * one book need different advice. Everything Drive-agnostic falls through to
 * the app-wide {@link presentError}.
 */
export function describeDriveError(error: unknown, target: 'file' | 'folder'): string {
  if (error instanceof GoogleAuthRequiredError) return DRIVE_RECONNECT_MESSAGE;
  // A request that dies on a dropped connection arrives as a generic Drive
  // failure, so ask the browser instead of telling the user to "try again".
  if (navigator.onLine === false) return 'You appear to be offline. Check your connection and try again.';
  if (error instanceof AppError && error.code === 'DRIVE_API_ERROR') {
    const status = error.context?.status;
    if (status === 404) {
      return target === 'file'
        ? 'It is no longer in Google Drive. Refresh to update the list.'
        : 'That folder is no longer in Google Drive. Choose another one.';
    }
    if (status === 403) return `Google Drive did not allow access to this ${target}.`;
    if (status === 429) return 'Google Drive is busy. Wait a moment and try again.';
  }
  return presentError(error);
}
