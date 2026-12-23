package com.vrwarp.versicle;

import static org.junit.Assert.*;

import android.app.Application;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.os.IBinder;

import androidx.test.core.app.ApplicationProvider;

import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.Shadows;
import org.robolectric.shadows.ShadowApplication;
import org.robolectric.shadows.ShadowWebView;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.annotation.Config;


import com.getcapacitor.BridgeActivity;

import io.github.jofr.capacitor.mediasessionplugin.MediaSessionService;

import android.webkit.ServiceWorkerController;
import org.robolectric.annotation.Implementation;
import org.robolectric.annotation.Implements;
import static org.mockito.Mockito.mock;

@RunWith(RobolectricTestRunner.class)
@Config(manifest = Config.NONE, shadows = {MainActivityTest.MyShadowServiceWorkerController.class})
public class MainActivityTest {

    @Implements(value = ServiceWorkerController.class, looseSignatures = true)
    public static class MyShadowServiceWorkerController {
        @Implementation
        public static ServiceWorkerController getInstance() {
            return mock(ServiceWorkerController.class);
        }
    }

    @Before
    public void setup() {
        // Mock WebView package required by Capacitor Bridge
        PackageInfo packageInfo = new PackageInfo();
        packageInfo.packageName = "com.google.android.webview";
        packageInfo.versionName = "120.0.0.0";

        ShadowWebView.setCurrentWebViewPackage(packageInfo);

        // Fix for MediaSessionService binding in Robolectric
        // The MediaSessionPlugin attempts to bind to MediaSessionService on load because
        // foregroundService is set to "always" in capacitor.config.ts.
        // We need to provide a binder for Robolectric to return.

        // Use Robolectric to build the service so it has a valid Context attached
        MediaSessionService service = Robolectric.buildService(MediaSessionService.class).create().get();
        IBinder binder = service.onBind(new Intent());

        ShadowApplication shadowApplication = Shadows.shadowOf((Application) ApplicationProvider.getApplicationContext());
        shadowApplication.setComponentNameAndServiceForBindService(
            new ComponentName(ApplicationProvider.getApplicationContext(), MediaSessionService.class),
            binder
        );
    }

    @Test
    public void activityShouldStart() {
        ActivityController<MainActivity> controller = Robolectric.buildActivity(MainActivity.class).setup();
        MainActivity activity = controller.get();

        assertNotNull(activity);
        assertTrue(activity instanceof BridgeActivity);
    }

    @Test
    public void bridgeShouldBeInitialized() {
        ActivityController<MainActivity> controller = Robolectric.buildActivity(MainActivity.class).setup();
        MainActivity activity = controller.get();

        // Check if bridge is initialized
        assertNotNull(activity.getBridge());
    }

    @Test
    public void pluginsShouldBeInitialized() {
        ActivityController<MainActivity> controller = Robolectric.buildActivity(MainActivity.class).setup();
        MainActivity activity = controller.get();

        // Verify that expected plugins are present in the bridge
        // Note: exact plugin class names depend on how they are registered by Capacitor's autoloader
        // But we can check if the bridge has any plugins loaded.
        assertNotNull(activity.getBridge().getPlugin("MediaSession"));
        assertNotNull(activity.getBridge().getPlugin("TextToSpeech"));
    }

    // --- A reinstalled APK serves its own web build, not one downloaded over the air ---

    private static final String DOWNLOADED_BUILD = "/data/user/0/com.vrwarp.versicle/files/_capacitor_live_update_bundles/abc";

    private static SharedPreferences capacitorPrefs() {
        return ApplicationProvider.getApplicationContext().getSharedPreferences(
            com.getcapacitor.plugin.WebView.WEBVIEW_PREFS_NAME, Context.MODE_PRIVATE);
    }

    private static String servedWebBuild() {
        return capacitorPrefs().getString(com.getcapacitor.plugin.WebView.CAP_SERVER_PATH, "");
    }

    private static void installApkAt(long lastUpdateTime) {
        Context context = ApplicationProvider.getApplicationContext();
        Shadows.shadowOf(context.getPackageManager())
            .getInternalMutablePackageInfo(context.getPackageName()).lastUpdateTime = lastUpdateTime;
    }

    @Test
    public void downloadedWebBuildIsKeptWhileTheSameApkIsInstalled() {
        Context context = ApplicationProvider.getApplicationContext();
        installApkAt(1_000L);
        MainActivity.serveOwnWebBuildIfReinstalled(context);
        capacitorPrefs().edit().putString(com.getcapacitor.plugin.WebView.CAP_SERVER_PATH, DOWNLOADED_BUILD).commit();

        assertFalse(MainActivity.serveOwnWebBuildIfReinstalled(context));

        assertEquals(DOWNLOADED_BUILD, servedWebBuild());
    }

    @Test
    public void reinstallingTheApkDropsTheDownloadedWebBuild() {
        Context context = ApplicationProvider.getApplicationContext();
        installApkAt(1_000L);
        MainActivity.serveOwnWebBuildIfReinstalled(context);
        capacitorPrefs().edit().putString(com.getcapacitor.plugin.WebView.CAP_SERVER_PATH, DOWNLOADED_BUILD).commit();

        // The versionCode does not change between this project's builds, so Capacitor's own
        // reset never fires; the install time is what moves.
        installApkAt(2_000L);
        assertTrue(MainActivity.serveOwnWebBuildIfReinstalled(context));

        assertEquals("", servedWebBuild());
        // Once per install: a build downloaded after it is left alone.
        capacitorPrefs().edit().putString(com.getcapacitor.plugin.WebView.CAP_SERVER_PATH, DOWNLOADED_BUILD).commit();
        assertFalse(MainActivity.serveOwnWebBuildIfReinstalled(context));
        assertEquals(DOWNLOADED_BUILD, servedWebBuild());
    }

    @Test
    public void firstStartOfAnApkWithNothingDownloadedChangesNothing() {
        Context context = ApplicationProvider.getApplicationContext();
        installApkAt(1_000L);

        assertFalse(MainActivity.serveOwnWebBuildIfReinstalled(context));

        assertEquals("", servedWebBuild());
    }

    @Test
    public void activityStartDropsADownloadedWebBuildAfterAReinstall() throws Exception {
        // Wired into onCreate ahead of the bridge, which reads the directory as it is built.
        Context context = ApplicationProvider.getApplicationContext();
        installApkAt(1_000L);
        // Capacitor drops the directory itself when the version changed since the last start, and
        // on a first start it has no version on record. Record the current one (under the keys
        // Bridge.isNewBinary reads), so that only the install time can be what drops it here.
        PackageInfo app = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
        capacitorPrefs().edit()
            .putString("lastBinaryVersionCode", Integer.toString((int) androidx.core.content.pm.PackageInfoCompat.getLongVersionCode(app)))
            .putString("lastBinaryVersionName", app.versionName)
            .putString(com.getcapacitor.plugin.WebView.CAP_SERVER_PATH, DOWNLOADED_BUILD)
            .commit();

        Robolectric.buildActivity(MainActivity.class).setup();

        assertEquals("", servedWebBuild());
    }

    @Test
    public void liveUpdatePluginIsRegistered() {
        MainActivity activity = Robolectric.buildActivity(MainActivity.class).setup().get();

        assertNotNull(activity.getBridge().getPlugin("LiveUpdate"));
    }
}
