/**
 * Whether this origin is the native app's own local server.
 *
 * In the Android app the web build is read from files on the device and
 * served at `https://localhost` (capacitor.config.ts `androidScheme`); iOS
 * uses `capacitor://localhost`. Neither has a port. A browser on a developer's
 * machine reaches the dev or preview server at `localhost` too, but always
 * with one, and that is a real web origin.
 *
 * Shared by the service worker (src/sw.ts), which must not keep its own copy
 * of files the device already holds, so it has no imports.
 */
export function servedFromDevice(location: { hostname: string; port: string }): boolean {
  return location.hostname === 'localhost' && location.port === '';
}
