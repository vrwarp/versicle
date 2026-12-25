import { Capacitor } from '@capacitor/core';
import { MediaSession } from '@jofr/capacitor-media-session';
import { isPaletteBright, rgbToL, unpackColorToRGB } from '../cover-palette';
import type { PerceptualPalette } from '~types/book';
import { createLogger } from '../logger';

// Diagnostics surface in the device WebView console -> logcat (Capacitor/Console). info/debug
// only appear when the WebView is built with VITE_LOG_LEVEL=debug (prod default is 'warn').
const logger = createLogger('MediaSessionManager');

/**
 * Metadata for the Media Session API.
 */
export interface MediaSessionMetadata {
  /** The title of the media. */
  title: string;
  /** The artist/author of the media. */
  artist: string;
  /** The album/collection name. */
  album: string;
  /** Array of artwork images. */
  artwork?: { src: string; sizes?: string; type?: string }[];
  /** The index of the current section (0-based). */
  sectionIndex?: number;
  /** The total number of sections in the book. */
  totalSections?: number;
  /** Explicit progress percentage (0.0 to 1.0) for the overlay. */
  progress?: number;
  /** The color palette of the current section/book. */
  coverPalette?: number[];
  /** Perceptual palette extracted via CIELAB K-Means for UI blending. */
  perceptualPalette?: PerceptualPalette;
}

/**
 * Callbacks for Media Session action handlers.
 */
export interface MediaSessionCallbacks {
  onPlay?: () => void;
  onPause?: () => void;
  onStop?: () => void;
  onPrev?: () => void;
  onNext?: () => void;
  onSeekBackward?: (details?: MediaSessionActionDetails) => void;
  onSeekForward?: (details?: MediaSessionActionDetails) => void;
  onSeekTo?: (details: MediaSessionActionDetails) => void;
  /**
   * Tap of the "Bookmark" custom action on the Android media notification.
   * Custom actions are an Android-only feature of the native plugin (v4.1.0);
   * Web/iOS do not surface them, so this never fires there.
   */
  onBookmark?: () => void;
  /**
   * The native plugin could not create the Android media session (it retries once, then
   * starts without one rather than crashing the app — capacitor-media-session 7213e7e).
   * There is no media notification and no lock-screen / hardware-button control for the
   * rest of this run; playback itself is unaffected.
   *
   * Android-only: Web/iOS use `navigator.mediaSession`, which has no such failure mode.
   */
  onSessionUnavailable?: (reason: string) => void;
}

/**
 * Wrapper for the Media Session API to integrate browser media controls.
 * Allows controlling playback from hardware keys, notification center, or lock screen.
 * Handles both Native (Capacitor) and Web environments.
 */
export class MediaSessionManager {
  private isNative = Capacitor.isNativePlatform();
  private hasWebMediaSession = typeof navigator !== 'undefined' && 'mediaSession' in navigator;
  /** Identifies the latest setMetadata call; artwork work for an older one is abandoned. */
  private metadataGeneration = 0;

  /**
   * Initializes the MediaSessionManager with the provided callbacks.
   *
   * @param callbacks - The set of action handlers for media events.
   */
  constructor(private callbacks: MediaSessionCallbacks) {
    // Fire-and-forget: a rejected native registration must not surface as an unhandled rejection.
    this.setupActionHandlers().catch((e) => logger.warn('action handler setup failed', e));
  }

  /**
   * Sets up the action handlers for the Media Session API.
   *
   * One action table for both platforms. Each action is registered with a per-action handler:
   * navigator.mediaSession.setActionHandler(action, handler) on web, and the native plugin's
   * MediaSession.setActionHandler({ action }, handler) on native (the plugin keeps the call alive
   * and invokes the handler when the OS fires that action). Registration and the handler are
   * atomic, so there is no register-before-listen window where an early action could be dropped.
   */
  private async setupActionHandlers() {
    const actionHandlers: [MediaSessionAction, MediaSessionActionHandler | undefined][] = [
      ['play', this.callbacks.onPlay],
      ['pause', this.callbacks.onPause],
      ['stop', this.callbacks.onStop],
      ['nexttrack', this.callbacks.onNext],
      ['previoustrack', this.callbacks.onPrev],
      ['seekbackward', this.callbacks.onSeekBackward],
      ['seekforward', this.callbacks.onSeekForward],
      ['seekto', this.callbacks.onSeekTo],
    ];

    if (this.isNative) {
      // NATIVE MODE (Media3 fork of @jofr/capacitor-media-session).
      const registered: string[] = [];
      for (const [action, handler] of actionHandlers) {
        if (handler) {
          try {
            await MediaSession.setActionHandler({ action }, (details) => {
              // warn (not info) so this always-on breadcrumb survives a production WebView build: it
              // proves the OS transport event crossed native -> JS. Fires once per button press.
              logger.warn('OS->JS onMediaAction', details.action, details.seekTime != null ? `seekTime=${details.seekTime}` : '');
              // The plugin's ActionDetails ({ action, seekTime }) is structurally compatible with the
              // web MediaSessionActionDetails for the seekTime field that the seek callbacks read.
              handler(details as unknown as MediaSessionActionDetails);
            });
            registered.push(action);
          } catch (e) {
            // One unsupported/failed action must not leave the remaining actions unregistered.
            logger.warn(`native: failed to register action '${action}'`, e);
          }
        }
      }
      logger.info('native: registered action handlers', registered);

      // Custom action (plugin v4.1.0, Android only): an extra "Bookmark" button
      // in the media notification / session custom layout. `label` is REQUIRED
      // for the button to render; `icon` maps to a Media3 built-in. The plugin
      // keeps this call alive to deliver every tap (same keep-alive contract as
      // the standard handlers above).
      if (this.callbacks.onBookmark) {
        try {
          await MediaSession.setActionHandler(
            { action: 'bookmark', label: 'Bookmark', icon: 'bookmark' },
            (details) => {
              logger.warn('OS->JS custom action', details.action);
              this.callbacks.onBookmark!();
            }
          );
          logger.info('native: registered custom action', 'bookmark');
        } catch (e) {
          // The listeners below must still be registered.
          logger.warn("native: failed to register custom action 'bookmark'", e);
        }
      }

      // Artwork load outcome (plugin v4.1.0): a breadcrumb proving whether the
      // lock-screen cover actually rendered. warn-level so it survives a prod
      // WebView build — the artwork pipeline already defends against failures
      // (canvas crop + 2s timeout fallback), this just makes the result visible.
      MediaSession.addListener('artworkload', (event) => {
        logger.warn('artworkload', event.loaded ? 'loaded' : 'FAILED', event.src ?? '');
      }).catch((e) => logger.warn('artworkload listener registration failed', e));

      // Degraded-session notice (plugin 7213e7e). The plugin RETAINS this event until a
      // listener consumes it: the native service binds at bridge-init, long before this
      // code runs, so without retention the one signal explaining a missing media
      // notification would always be dropped. Registering late is therefore fine.
      if (this.callbacks.onSessionUnavailable) {
        MediaSession.addListener('sessionunavailable', (event) => {
          logger.warn('sessionunavailable — no media notification or lock-screen controls this run:', event.reason);
          this.callbacks.onSessionUnavailable!(event.reason);
        }).catch((e) => logger.warn('sessionunavailable listener registration failed', e));
      }
    } else if (this.hasWebMediaSession) {
      // WEB MODE
      for (const [action, handler] of actionHandlers) {
        try {
          navigator.mediaSession.setActionHandler(action, handler ?? null);
        } catch {
          logger.warn(`web: MediaSession action '${action}' is not supported.`);
        }
      }
      logger.info('web: registered navigator.mediaSession action handlers');
    } else {
      logger.warn('no media session available (neither native plugin nor navigator.mediaSession)');
    }
  }

  /**
   * Updates the media metadata (Title, Artist, Artwork).
   *
   * Artwork processing is asynchronous, so a burst of calls (skipping through chapters) can
   * overlap. Only the latest call publishes: a superseded one skips its canvas work and the
   * base64 payload over the native bridge, and cannot overwrite newer metadata.
   *
   * @param metadata - The new metadata to display.
   */
  async setMetadata(metadata: MediaSessionMetadata) {
    logger.info('setMetadata', this.isNative ? 'native' : (this.hasWebMediaSession ? 'web' : 'none'),
      { title: metadata.title, artist: metadata.artist, hasArtwork: !!(metadata.artwork && metadata.artwork.length) });
    const generation = ++this.metadataGeneration;
    let artwork = metadata.artwork;

    // Process artwork (fetch, crop to square, convert to base64) for both Native and Web
    if (artwork && artwork.length > 0) {
      try {
        // We process the first artwork item as the primary cover
        const processedArtwork = await this.processArtwork(
          artwork[0],
          metadata.progress,
          metadata.sectionIndex,
          metadata.totalSections,
          metadata.coverPalette,
          metadata.perceptualPalette,
          () => generation !== this.metadataGeneration
        );
        if (processedArtwork) {
          artwork = [processedArtwork];
        }
      } catch (e) {
        logger.warn("Failed to process artwork", e);
      }
    }

    // Artwork processing can take seconds, so a newer update may already be on screen.
    if (generation !== this.metadataGeneration) return;

    if (this.isNative) {
      await MediaSession.setMetadata({
        title: metadata.title,
        artist: metadata.artist,
        album: metadata.album,
        artwork: artwork
      });
    } else if (this.hasWebMediaSession) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: metadata.title,
        artist: metadata.artist,
        album: metadata.album,
        artwork: artwork
      });
    }
  }

  /**
   * Fetches the artwork, crops it to a square, and converts it to a base64 Data URL.
   */
  private async processArtwork(
    artwork: { src: string; sizes?: string; type?: string },
    progressInput?: number,
    sectionIndex?: number,
    totalSections?: number,
    palette?: number[],
    perceptualPalette?: PerceptualPalette,
    isSuperseded: () => boolean = () => false
  ): Promise<{ src: string; sizes?: string; type?: string } | null> {
    try {
      let progress: number | undefined = progressInput;
      if (progress === undefined && sectionIndex !== undefined && totalSections !== undefined && totalSections > 0) {
        progress = Math.min(Math.max(sectionIndex / totalSections, 0), 1);
      }

      // Crop to square and get base64 directly from URL
      const base64 = await this.cropAndOverlayArtwork(artwork.src, progress, palette, perceptualPalette, isSuperseded);

      return {
        ...artwork,
        src: base64,
        type: 'image/jpeg'
      };
    } catch (e) {
      logger.warn("Error processing artwork", e);
      return null;
    }
  }

  /**
   * Crops a given image URL to a center square and returns it as a base64 string.
   * Optionally applies a conic gradient overlay to indicate reading progress.
   * Resolves with the original URL, skipping the canvas work, when the request is
   * superseded or has timed out by the time the image arrives.
   */
  private cropAndOverlayArtwork(
    src: string,
    progress?: number,
    palette?: number[],
    perceptualPalette?: PerceptualPalette,
    isSuperseded: () => boolean = () => false
  ): Promise<string> {
    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'Anonymous'; // Needed if the source is external

      // Safety timeout: If image doesn't load within 2 seconds, just return original
      let timedOut = false;
      const timeoutId = setTimeout(() => {
        timedOut = true;
        resolve(src);
      }, 2000);

      img.onload = () => {
        clearTimeout(timeoutId);
        if (timedOut || isSuperseded()) {
          resolve(src);
          return;
        }
        try {
          // Determine crop dimensions (min side)
          const size = Math.min(img.width, img.height);

          // Create canvas
          const canvas = document.createElement('canvas');
          canvas.width = size;
          canvas.height = size;

          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(src); // Fallback to original
            return;
          }

          // Calculate source rectangle for center crop
          const sx = (img.width - size) / 2;
          const sy = (img.height - size) / 2;

          // Draw to canvas
          ctx.drawImage(img, sx, sy, size, size, 0, 0, size, size);

          // Apply conic gradient overlay if progress info is available
          if (progress !== undefined) {
            if (ctx.createConicGradient) {
              const cx = size / 2;
              const cy = size / 2;
              const gradient = ctx.createConicGradient(-Math.PI / 2, cx, cy);

              let overlayColor: string;
              let isPerceptual = false;
              let blendMode: GlobalCompositeOperation = 'source-over';

              // --- Perceptual Overlay Blending Logic ---
              // When applying the conic progress gradient, we use mathematical blend modes
              // ('multiply' or 'screen') instead of simple alpha transparency ('source-over').
              // This ensures the progress ring feels harmoniously integrated into the cover.
              //
              // In these blend modes, a color blended with itself acts as its own algorithmic 
              // modifier. Therefore, a low Delta E (where the standout color is nearly identical 
              // to the background color, such as on a monochromatic cover) does NOT inherently 
              // ruin contrast in the mid-tones. For example, a mid-grey (0.5) multiply blend 
              // yields a visible, darker shadow ring (0.5 * 0.5 = 0.25).
              //
              // However, this math fails at extreme luminances if the Delta E is low:
              // - Near white (1.0): 1.0 * 1.0 = 1.0 (Invisible)
              // - Near black (0.0): 0.0 * 0.0 = 0.0 (Invisible)
              // 
              // To ensure the progress ring is always visible, we must check for 
              // extreme background luminance combined with low Delta E and fall back 
              // to a standard alpha-blended overlay only for these edge cases.
              let isExtremeLuminanceWithLowContrast = false;
              if (perceptualPalette) {
                const bgRgb = unpackColorToRGB(perceptualPalette.background);
                const bgL = rgbToL(bgRgb.r, bgRgb.g, bgRgb.b);
                isExtremeLuminanceWithLowContrast = (bgL < 10 || bgL > 90) && perceptualPalette.deltaE < 15;
              }

              if (perceptualPalette && !isExtremeLuminanceWithLowContrast) {
                isPerceptual = true;
                const bgRgb = unpackColorToRGB(perceptualPalette.background);
                const stRgb = unpackColorToRGB(perceptualPalette.standout);

                const bgL = rgbToL(bgRgb.r, bgRgb.g, bgRgb.b);
                const stL = rgbToL(stRgb.r, stRgb.g, stRgb.b);

                blendMode = bgL > stL ? 'multiply' : 'screen';
                overlayColor = `rgb(${stRgb.r}, ${stRgb.g}, ${stRgb.b})`;
              } else {
                const isBright = isPaletteBright(palette);
                overlayColor = isBright ? 'rgba(0, 0, 0, 0.35)' : 'rgba(255, 255, 255, 0.4)';
              }

              const transparent = 'rgba(0, 0, 0, 0)';

              gradient.addColorStop(0, overlayColor);
              gradient.addColorStop(progress, overlayColor);
              if (progress < 1) {
                gradient.addColorStop(Math.min(progress + 0.001, 1), transparent);
                gradient.addColorStop(1, transparent);
              }

              if (isPerceptual) {
                ctx.globalCompositeOperation = blendMode;
                ctx.globalAlpha = 0.85;
              }

              ctx.fillStyle = gradient;
              ctx.fillRect(0, 0, size, size);

              if (isPerceptual) {
                ctx.globalCompositeOperation = 'source-over';
                ctx.globalAlpha = 1.0;
              }
            }
          }

          // Convert to base64
          const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
          resolve(dataUrl);
        } catch {
          // Return original on error
          resolve(src);
        }
      };

      img.onerror = () => {
        clearTimeout(timeoutId);
        // If image load fails, we can't process it. Return original.
        resolve(src);
      };

      img.src = src;
    });
  }

  /**
   * Updates the playback state (playing/paused/none).
   *
   * @param playbackState - The current playback state.
   */
  async setPlaybackState(playbackState: 'playing' | 'paused' | 'none') {
    logger.info('setPlaybackState', playbackState, this.isNative ? 'native' : (this.hasWebMediaSession ? 'web' : 'none'));
    if (this.isNative) {
      await MediaSession.setPlaybackState({
        playbackState,
      });
    } else if (this.hasWebMediaSession) {
      navigator.mediaSession.playbackState = playbackState;
    }
  }

  /**
   * Updates the position state (duration, playback rate, current position).
   *
   * @param state - The current position state.
   */
  setPositionState(state: MediaPositionState) {
    logger.debug('setPositionState', state);
    if (this.isNative) {
      MediaSession.setPositionState({
        duration: state.duration,
        playbackRate: state.playbackRate,
        position: state.position
      }).catch(e => logger.warn("Failed to set native position state", e));
    } else if (this.hasWebMediaSession && 'setPositionState' in navigator.mediaSession) {
      try {
        navigator.mediaSession.setPositionState(state);
      } catch (e) {
        logger.warn("Failed to set MediaSession position state", e);
      }
    }
  }
}
