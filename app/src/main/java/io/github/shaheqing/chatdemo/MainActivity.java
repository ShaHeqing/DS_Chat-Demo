package io.github.shaheqing.chatdemo;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Rect;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.view.View;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import androidx.core.graphics.Insets;
import androidx.core.splashscreen.SplashScreen;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.webkit.WebViewAssetLoader;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Minimal WebView shell.
 *
 * The whole web app lives in app/src/main/assets and is served through
 * WebViewAssetLoader on the virtual origin https://appassets.androidplatform.net/,
 * so nothing is loaded from a remote server. A real https origin (instead of
 * file:///android_asset/...) keeps localStorage, fetch/XHR and CORS working the
 * same way they do in a browser.
 *
 * Also bridges the browser features the page relies on:
 *   - <input type="file">      -> system file picker (single and multiple)
 *   - getUserMedia({audio})    -> runtime RECORD_AUDIO permission + WebView grant
 *   - export ZIP download      -> JS bridge + system "save as" dialog (SAF)
 *   - sidebar edge swipe       -> injected JS (res/raw/sidebar_swipe.js)
 *   - thinking auto-collapse   -> injected JS (res/raw/thinking_autocollapse.js)
 */
public class MainActivity extends Activity {

    private static final String ASSET_HOST = "appassets.androidplatform.net";
    private static final String START_URL = "https://" + ASSET_HOST + "/index.html";

    private static final int REQUEST_CHOOSE_FILE = 1001;
    private static final int REQUEST_MIC_PERMISSION = 1002;
    private static final int REQUEST_SAVE_EXPORT = 1003;
    private static final long SPLASH_TIMEOUT_MS = 4000L;
    private static final String READY_MARKER = "__chatdemo_ready__";
    private static final String EXPORT_BRIDGE_NAME = "ChatDemoAndroid";
    private static final String EXPORT_MIME_TYPE = "application/zip";
    private static final String DEFAULT_EXPORT_NAME = "deepseek_data.zip";
    /** Tells the web bundle it runs inside this Android shell (mobile Enter semantics). */
    private static final String ANDROID_FLAG_SCRIPT = "window.__chatDemoAndroid=true;";

    private WebView webView;
    private FrameLayout container;
    private ValueCallback<Uri[]> pendingFileCallback;
    private PermissionRequest pendingMicRequest;
    private boolean imeVisible;
    private boolean contentReady;
    private boolean reportedFullyDrawn;
    private boolean scriptsInjectedAtStart;
    private boolean flagInjectedAtStart;
    private volatile byte[] optimizedIndexHtml;
    private ExportBridge exportBridge;
    private File pendingExportFile;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        final SplashScreen splashScreen = SplashScreen.installSplashScreen(this);
        super.onCreate(savedInstanceState);

        // Keep the splash on screen until the first web content is committed,
        // with a timeout so a failed load can never hold it forever.
        splashScreen.setKeepOnScreenCondition(() -> !contentReady);
        new Handler(Looper.getMainLooper()).postDelayed(this::markContentReady, SPLASH_TIMEOUT_MS);

        // Chrome DevTools support for debug builds only (chrome://inspect).
        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
            WebView.setWebContentsDebuggingEnabled(true);
        }

        // Maps "/" to the root of app/src/main/assets.
        final WebViewAssetLoader assetLoader = new WebViewAssetLoader.Builder()
                .addPathHandler("/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();

        webView = new WebView(this);
        webView.setBackgroundColor(Color.WHITE);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        // Files returned by the system picker are content:// URIs; WebView needs
        // content access enabled to read them when the page uploads a file.
        settings.setAllowContentAccess(true);
        settings.setMediaPlaybackRequiresUserGesture(false);

        webView.setWebChromeClient(new ChatChromeClient());

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if ("https".equals(uri.getScheme()) && ASSET_HOST.equals(uri.getHost())) {
                    String path = uri.getPath();
                    if ("/index.html".equals(path)) {
                        byte[] html = optimizedIndexHtml();
                        if (html != null) {
                            return new WebResourceResponse("text/html", "utf-8",
                                    new ByteArrayInputStream(html));
                        }
                    } else if ("/favicon.ico".equals(path)) {
                        // The bundle does not ship a favicon; answer at once
                        // instead of letting a 404 sit in the request queue.
                        return new WebResourceResponse("image/x-icon", null, 204, "No Content",
                                Collections.<String, String>emptyMap(),
                                new ByteArrayInputStream(new byte[0]));
                    }
                }
                WebResourceResponse response = assetLoader.shouldInterceptRequest(uri);
                if (response != null) {
                    return response;
                }
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (ASSET_HOST.equals(uri.getHost())) {
                    return false;
                }
                openInBrowser(uri);
                return true;
            }

            @Override
            public void onPageCommitVisible(WebView view, String url) {
                super.onPageCommitVisible(view, url);
                markContentReady();
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (url != null && url.startsWith("https://" + ASSET_HOST + "/")) {
                    if (!flagInjectedAtStart) {
                        view.evaluateJavascript(ANDROID_FLAG_SCRIPT, null);
                    }
                    if (!scriptsInjectedAtStart) {
                        injectRawScript(view, R.raw.sidebar_swipe);
                        injectRawScript(view, R.raw.thinking_autocollapse);
                    }
                }
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                super.onReceivedError(view, request, error);
                if (request.isForMainFrame()) {
                    markContentReady();
                }
            }
        });

        // Scripts injected at document start run before the page's own scripts
        // instead of occupying the main thread after load. Older WebView
        // versions without the feature keep the onPageFinished fallback above.
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            Set<String> origins = Collections.singleton("https://" + ASSET_HOST);
            WebViewCompat.addDocumentStartJavaScript(webView, ANDROID_FLAG_SCRIPT, origins);
            flagInjectedAtStart = true;
            String sidebarScript = readRawText(R.raw.sidebar_swipe);
            String thinkingScript = readRawText(R.raw.thinking_autocollapse);
            if (sidebarScript != null && thinkingScript != null) {
                WebViewCompat.addDocumentStartJavaScript(webView, sidebarScript, origins);
                WebViewCompat.addDocumentStartJavaScript(webView, thinkingScript, origins);
                scriptsInjectedAtStart = true;
            }
        }

        // The page streams exported ZIP archives through this bridge.
        exportBridge = new ExportBridge();
        webView.addJavascriptInterface(exportBridge, EXPORT_BRIDGE_NAME);

        // Start the navigation early so the renderer process spins up while
        // the rest of the view hierarchy is being assembled.
        webView.loadUrl(START_URL);

        // On Android 15+ (targetSdk 35) the window is edge-to-edge. Padding the
        // WebView itself does not shrink the page viewport, so the WebView lives
        // inside a container that takes the insets instead.
        container = new FrameLayout(this);
        container.setBackgroundColor(Color.WHITE);
        container.addView(webView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT));

        ViewCompat.setOnApplyWindowInsetsListener(container, (view, windowInsets) -> {
            Insets bars = windowInsets.getInsets(WindowInsetsCompat.Type.systemBars());
            Insets ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime());
            boolean imeVisibleNow = ime.bottom > 0;
            if (imeVisible && !imeVisibleNow) {
                // Hiding the IME (e.g. with the back key) does not clear DOM
                // focus in WebView; blur the field so editing really ends.
                blurFocusedInput();
            }
            imeVisible = imeVisibleNow;
            view.setPadding(bars.left, bars.top, bars.right, Math.max(bars.bottom, ime.bottom));
            view.post(() -> reserveEdgeForSidebarSwipe(view, windowInsets));
            return windowInsets;
        });

        setContentView(container);
    }

    /**
     * Releases the splash screen once the page has painted (or failed to).
     */
    private void markContentReady() {
        if (contentReady) {
            return;
        }
        contentReady = true;
        if (container != null) {
            container.invalidate();
        }
    }

    /**
     * Under gesture navigation the system claims the first ~30dp of each screen
     * edge for its back gesture, so a swipe starting on the very edge never
     * reaches the WebView. Exclude a narrow strip on the left so the sidebar
     * gesture can start at the edge; back is still available from the right
     * edge, the navigation bar and the hardware key.
     *
     * The platform only honors 200dp of vertical extent, so the strip is
     * centered vertically. Outside that band the gesture can still start just
     * inside the edge, outside the system's back-gesture area.
     */
    private void reserveEdgeForSidebarSwipe(View view, WindowInsetsCompat windowInsets) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            return;
        }
        int gestureInset = windowInsets.getInsets(WindowInsetsCompat.Type.systemGestures()).left;
        if (gestureInset <= 0 || view.getHeight() <= 0) {
            view.setSystemGestureExclusionRects(Collections.emptyList());
            return;
        }
        float density = getResources().getDisplayMetrics().density;
        int width = Math.min(
                gestureInset + Math.round(4 * density),
                Math.round(48 * density));
        // The platform caps gesture exclusions at 200dp of vertical extent.
        int maxHeight = Math.round(200 * density);
        int top = Math.max(0, (view.getHeight() - maxHeight) / 2);
        int bottom = Math.min(view.getHeight(), top + maxHeight);
        view.setSystemGestureExclusionRects(Collections.singletonList(
                new Rect(0, top, width, bottom)));
    }

    /**
     * Clears focus from the page's active text field through the injected
     * sidebar script (which owns the editable-element check).
     */
    private void blurFocusedInput() {
        if (webView == null) {
            return;
        }
        webView.evaluateJavascript(
                "(function(){var s=window.__chatDemoSidebarSwipe;"
                        + "if(s&&s.blurInput){s.blurInput();return true;}return false;})()",
                null);
    }

    /**
     * The web bundle is prebuilt, so shell gestures and thinking-area motion
     * are injected on top of it instead of modifying the bundle. Both scripts
     * are idempotent and safe to inject again.
     */
    private void injectRawScript(WebView view, int rawResource) {
        String script = readRawText(rawResource);
        if (script != null) {
            view.evaluateJavascript(script, null);
        }
    }

    /**
     * Returns the index.html response with first-paint optimizations applied
     * on the fly; the bundled asset files themselves stay untouched.
     */
    private byte[] optimizedIndexHtml() {
        byte[] html = optimizedIndexHtml;
        if (html == null) {
            synchronized (this) {
                html = optimizedIndexHtml;
                if (html == null) {
                    html = buildOptimizedIndexHtml();
                    optimizedIndexHtml = html;
                }
            }
        }
        return html;
    }

    private byte[] buildOptimizedIndexHtml() {
        String html = readAssetText("index.html");
        if (html == null) {
            return null;
        }

        // Inline the render-blocking stylesheet so the first paint can happen
        // as soon as the HTML arrives.
        Matcher link = Pattern.compile(
                "<link href=\"([^\"]+\\.css)\" rel=\"stylesheet\">").matcher(html);
        if (link.find()) {
            String css = readAssetText(link.group(1));
            if (css != null && !css.toLowerCase(Locale.ROOT).contains("</style")) {
                html = html.substring(0, link.start())
                        + "<style>" + css + "</style>"
                        + html.substring(link.end());
            }
        }

        // Tell the shell when the React UI is ready for reportFullyDrawn().
        String readyJs = readRawText(R.raw.ready_marker);
        String rootPlaceholder = "<div id=\"root\"></div>";
        if (readyJs != null && html.contains(rootPlaceholder)) {
            html = html.replace(rootPlaceholder,
                    rootPlaceholder + "<script>" + readyJs + "</script>");
        }
        return html.getBytes(StandardCharsets.UTF_8);
    }

    private String readRawText(int rawResource) {
        try (InputStream in = getResources().openRawResource(rawResource)) {
            return new String(readAllBytes(in), StandardCharsets.UTF_8);
        } catch (IOException e) {
            return null;
        }
    }

    private String readAssetText(String path) {
        try (InputStream in = getAssets().open(path)) {
            return new String(readAllBytes(in), StandardCharsets.UTF_8);
        } catch (IOException e) {
            return null;
        }
    }

    private static byte[] readAllBytes(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        int read;
        while ((read = in.read(buffer)) != -1) {
            out.write(buffer, 0, read);
        }
        return out.toByteArray();
    }

    /**
     * JS bridge for "Export all chats". The page streams the exported ZIP in
     * Base64 chunks, which are written to a private cache file; finishExport
     * then opens the system "save as" document picker (Storage Access
     * Framework), so no storage permission is needed.
     *
     * All methods are called on a WebView bridge thread; finishExport hands
     * the completed file over to the UI thread.
     */
    private final class ExportBridge {
        private FileOutputStream exportOut;
        private File exportTempFile;
        private String exportName;
        private boolean exportFailed;

        @JavascriptInterface
        public synchronized boolean beginExport(String name) {
            cancelExportLocked();
            exportName = sanitizeExportName(name);
            try {
                exportTempFile = File.createTempFile("export-", ".zip", getCacheDir());
                exportOut = new FileOutputStream(exportTempFile);
                return true;
            } catch (IOException e) {
                cancelExportLocked();
                return false;
            }
        }

        @JavascriptInterface
        public synchronized boolean appendExportChunk(String base64) {
            if (exportOut == null || exportFailed) {
                return false;
            }
            try {
                exportOut.write(Base64.decode(base64, Base64.DEFAULT));
                return true;
            } catch (IOException | IllegalArgumentException e) {
                exportFailed = true;
                return false;
            }
        }

        @JavascriptInterface
        public synchronized boolean finishExport() {
            if (exportOut == null || exportFailed) {
                cancelExportLocked();
                return false;
            }
            try {
                exportOut.close();
            } catch (IOException e) {
                cancelExportLocked();
                return false;
            }
            exportOut = null;
            final File tempFile = exportTempFile;
            final String name = exportName;
            exportTempFile = null;
            exportName = null;
            exportFailed = false;
            runOnUiThread(() -> launchSaveExportDialog(tempFile, name));
            return true;
        }

        @JavascriptInterface
        public synchronized void cancelExport() {
            cancelExportLocked();
        }

        private void cancelExportLocked() {
            if (exportOut != null) {
                try {
                    exportOut.close();
                } catch (IOException ignored) {
                    // The temporary file is deleted below either way.
                }
                exportOut = null;
            }
            deleteQuietly(exportTempFile);
            exportTempFile = null;
            exportName = null;
            exportFailed = false;
        }
    }

    private void launchSaveExportDialog(File tempFile, String name) {
        if (isFinishing() || isDestroyed()) {
            deleteQuietly(tempFile);
            return;
        }
        if (pendingExportFile != null) {
            deleteQuietly(pendingExportFile);
        }
        pendingExportFile = tempFile;

        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(EXPORT_MIME_TYPE);
        intent.putExtra(Intent.EXTRA_TITLE, name);
        try {
            startActivityForResult(intent, REQUEST_SAVE_EXPORT);
        } catch (ActivityNotFoundException e) {
            pendingExportFile = null;
            deleteQuietly(tempFile);
            Toast.makeText(this, R.string.export_save_unavailable, Toast.LENGTH_SHORT).show();
        }
    }

    private void finishSaveExport(int resultCode, Intent data) {
        File tempFile = pendingExportFile;
        pendingExportFile = null;
        if (tempFile == null) {
            return;
        }
        if (resultCode == RESULT_OK && data != null && data.getData() != null) {
            boolean saved = false;
            try (InputStream in = new FileInputStream(tempFile);
                 OutputStream out = getContentResolver().openOutputStream(data.getData(), "wt")) {
                if (out != null) {
                    copyStream(in, out);
                    saved = true;
                }
            } catch (IOException | SecurityException e) {
                saved = false;
            }
            Toast.makeText(this, saved ? R.string.export_saved : R.string.export_save_failed,
                    Toast.LENGTH_SHORT).show();
        }
        deleteQuietly(tempFile);
    }

    private static void copyStream(InputStream in, OutputStream out) throws IOException {
        byte[] buffer = new byte[8192];
        int read;
        while ((read = in.read(buffer)) != -1) {
            out.write(buffer, 0, read);
        }
        out.flush();
    }

    private static String sanitizeExportName(String name) {
        if (name == null) {
            return DEFAULT_EXPORT_NAME;
        }
        String cleaned = name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").trim();
        if (cleaned.isEmpty() || ".".equals(cleaned) || "..".equals(cleaned)) {
            return DEFAULT_EXPORT_NAME;
        }
        return cleaned;
    }

    private static void deleteQuietly(File file) {
        if (file != null) {
            //noinspection ResultOfMethodCallIgnored
            file.delete();
        }
    }

    /**
     * Bridges the browser APIs the web app uses to Android.
     */
    private final class ChatChromeClient extends WebChromeClient {

        @Override
        public boolean onConsoleMessage(ConsoleMessage consoleMessage) {
            if (READY_MARKER.equals(consoleMessage.message())) {
                if (!reportedFullyDrawn) {
                    reportedFullyDrawn = true;
                    reportFullyDrawn();
                }
                return true;
            }
            return super.onConsoleMessage(consoleMessage);
        }

        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                         FileChooserParams params) {
            // A previous chooser must always be answered before starting a new one.
            if (pendingFileCallback != null) {
                pendingFileCallback.onReceiveValue(null);
            }
            pendingFileCallback = callback;

            Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE,
                    params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
            applyAcceptTypes(intent, params.getAcceptTypes());

            try {
                startActivityForResult(
                        Intent.createChooser(intent, getString(R.string.choose_file)),
                        REQUEST_CHOOSE_FILE);
            } catch (ActivityNotFoundException e) {
                pendingFileCallback = null;
                callback.onReceiveValue(null);
                return false;
            }
            return true;
        }

        @Override
        public void onPermissionRequest(final PermissionRequest request) {
            runOnUiThread(() -> handlePermissionRequest(request));
        }

        @Override
        public void onPermissionRequestCanceled(PermissionRequest request) {
            if (pendingMicRequest == request) {
                pendingMicRequest = null;
            }
        }
    }

    private void handlePermissionRequest(PermissionRequest request) {
        boolean requestsAudio = false;
        for (String resource : request.getResources()) {
            if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) {
                requestsAudio = true;
                break;
            }
        }
        if (!requestsAudio) {
            // Only microphone access is supported by this shell.
            request.deny();
            return;
        }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO)
                == PackageManager.PERMISSION_GRANTED) {
            request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
            return;
        }

        if (pendingMicRequest != null) {
            pendingMicRequest.deny();
        }
        pendingMicRequest = request;
        requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQUEST_MIC_PERMISSION);
    }

    /**
     * Android's document picker filters by MIME type, not by file extension.
     * If the page lists extensions (".zip", ...), show all files and let the
     * page validate them instead of risking a filtered-out pick.
     */
    private static void applyAcceptTypes(Intent intent, String[] acceptTypes) {
        if (acceptTypes == null) {
            intent.setType("*/*");
            return;
        }

        List<String> mimeTypes = new ArrayList<>();
        boolean hasExtension = false;
        for (String raw : acceptTypes) {
            if (raw == null) {
                continue;
            }
            String type = raw.trim();
            if (type.isEmpty()) {
                continue;
            }
            if (type.startsWith(".")) {
                hasExtension = true;
            } else if (type.contains("/")) {
                mimeTypes.add(type);
            }
        }

        if (hasExtension || mimeTypes.isEmpty()) {
            intent.setType("*/*");
            return;
        }
        intent.setType(mimeTypes.get(0));
        if (mimeTypes.size() > 1) {
            intent.putExtra(Intent.EXTRA_MIME_TYPES, mimeTypes.toArray(new String[0]));
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQUEST_SAVE_EXPORT) {
            finishSaveExport(resultCode, data);
            return;
        }
        if (requestCode != REQUEST_CHOOSE_FILE) {
            super.onActivityResult(requestCode, resultCode, data);
            return;
        }

        ValueCallback<Uri[]> callback = pendingFileCallback;
        pendingFileCallback = null;
        if (callback == null) {
            return;
        }

        Uri[] result = null;
        if (resultCode == RESULT_OK && data != null) {
            ClipData clipData = data.getClipData();
            if (clipData != null && clipData.getItemCount() > 0) {
                result = new Uri[clipData.getItemCount()];
                for (int i = 0; i < clipData.getItemCount(); i++) {
                    result[i] = clipData.getItemAt(i).getUri();
                }
            } else if (data.getData() != null) {
                result = new Uri[]{data.getData()};
            }
        }
        callback.onReceiveValue(result);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions,
                                           int[] grantResults) {
        if (requestCode == REQUEST_MIC_PERMISSION) {
            PermissionRequest request = pendingMicRequest;
            pendingMicRequest = null;
            if (request != null) {
                if (grantResults.length > 0
                        && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                    request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                } else {
                    request.deny();
                }
            }
            return;
        }
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
    }

    private void openInBrowser(Uri uri) {
        String scheme = uri.getScheme();
        if (!"http".equals(scheme) && !"https".equals(scheme)) {
            return;
        }
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (ActivityNotFoundException ignored) {
            // No browser installed, stay in the app.
        }
    }

    @Override
    public void onBackPressed() {
        if (webView == null) {
            super.onBackPressed();
            return;
        }
        // Back closes the history search page or an open sidebar (with the
        // gesture animation) before it navigates WebView history or leaves.
        webView.evaluateJavascript(
                "(function(){var h=window.__chatDemoHistorySearch;"
                        + "if(h&&h.isOpen&&h.isOpen()){h.close();return true;}"
                        + "var s=window.__chatDemoSidebarSwipe;"
                        + "if(s&&s.isOpen()){s.close();return true;}return false;})()",
                value -> {
                    if (!"true".equals(value)) {
                        handleBackFallback();
                    }
                });
    }

    private void handleBackFallback() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onDestroy() {
        if (pendingFileCallback != null) {
            pendingFileCallback.onReceiveValue(null);
            pendingFileCallback = null;
        }
        if (pendingMicRequest != null) {
            pendingMicRequest.deny();
            pendingMicRequest = null;
        }
        if (exportBridge != null) {
            exportBridge.cancelExport();
            exportBridge = null;
        }
        if (pendingExportFile != null) {
            deleteQuietly(pendingExportFile);
            pendingExportFile = null;
        }
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
