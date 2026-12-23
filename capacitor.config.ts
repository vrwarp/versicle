import type { CapacitorConfig } from '@capacitor/cli';
import otaConfig from './src/app/update/ota.config.json';

const config: CapacitorConfig = {
  appId: 'com.vrwarp.versicle',
  appName: 'Versicle',
  // Points to the Vite build output directory.
  // Capacitor will copy these files into the Native App bundle.
  webDir: 'dist',
  server: {
    // CRITICAL: Sets the WebView to load from https://localhost instead of http://
    // This is required for:
    // 1. Secure Cookies (if used for auth)
    // 2. Access to Secure Context features (Crypto API, some Audio APIs)
    // 3. CORS compliance when calling external APIs like OpenAI
    androidScheme: 'https',

    // Optional: Set to true only during development to allow live reloading
    // from a local server. Ensure this is false or omitted for production builds.
    cleartext: false,

    // Block all navigation to external URLs from the WebView.
    // This prevents malicious content from redirecting the user to external sites.
    allowNavigation: []
  },
  plugins: {
    MediaSession: {
      foregroundService: "always"
    },
    // Over-the-air web updates (src/app/update, docs/comprehensive/62-capacitor-native.md).
    LiveUpdate: {
      // A downloaded web build that has not reported in within this time is
      // dropped and the APK's own build served again. The page reports in as
      // soon as its entry script runs, so this only has to outlast a slow
      // cold start, never a long boot or a data migration.
      readyTimeout: 30000,
      // A build that was dropped that way is not downloaded again.
      autoBlockRolledBackBundles: true,
      // Keep only the build in use (each is ~85 MB unpacked).
      autoDeleteBundles: true,
      // The key downloaded builds must be signed with. Without one the plugin
      // would accept an unsigned build, so the app does not look for updates
      // at all until it is set (src/app/update/agent.ts).
      ...(otaConfig.publicKey ? { publicKey: otaConfig.publicKey } : {}),
    },
    SafeArea: {
      "detectViewportFitCoverChanges": false,
      "initialViewportFitCover": false
    }
  }
};

export default config;
