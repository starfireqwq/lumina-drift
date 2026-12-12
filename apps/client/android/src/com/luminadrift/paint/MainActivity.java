package com.luminadrift.paint;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.net.URLConnection;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

public final class MainActivity extends Activity {
    private static final String ORIGIN = "https://appassets.androidplatform.net";
    private static final String BRIDGE_PREFIX = "/__lumina/bridge/";
    private static final int OPEN_DOCUMENT = 202;
    private static final int AUDIO_PERMISSION = 203;
    /** Upper bound for one streamed save (PSD exports of very large canvases stay well below it). */
    private static final long MAX_SAVE_BYTES = 6L * 1024 * 1024 * 1024;
    private WebView web;
    private ProjectFiles files;
    private LocalBridgeServer bridge;
    private ValueCallback<Uri[]> openFiles;
    private PermissionRequest audioRequest;
    private boolean closing;
    private volatile boolean lanMixedContent;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        files = new ProjectFiles(this);
        bridge = new LocalBridgeServer(ORIGIN, files, this::postSaveProgress, MAX_SAVE_BYTES);
        bridge.start();
        // Wrap WebView inside a padded FrameLayout because WebView ignores View.setPadding() for HTML viewport bounds;
        // on Android 15+ (edge-to-edge) this keeps the status bar, camera cutout, and nav bar clear of app buttons.
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(0xFF0A0A0D);
        web = new LuminaWebView(this);
        root.addView(web, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            WindowInsetsController controller = getWindow().getInsetsController();
            if (controller != null) {
                controller.setSystemBarsAppearance(0,
                    WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                    | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
            }
            root.setOnApplyWindowInsetsListener((view, insets) -> {
                android.graphics.Insets bars = insets.getInsets(
                    WindowInsets.Type.systemBars()
                    | WindowInsets.Type.displayCutout()
                    | WindowInsets.Type.ime());
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return WindowInsets.CONSUMED;
            });
            root.requestApplyInsets();
        } else if (android.os.Build.VERSION.SDK_INT >= 26) {
            getWindow().setStatusBarColor(0xFF0A0A0D);
            getWindow().setNavigationBarColor(0xFF0A0A0D);
        }
        if ((getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
            WebView.setWebContentsDebuggingEnabled(true);
        }
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        // HTTPS pages may not load active HTTP content. A room server on the LAN / Tailscale is
        // unlocked on demand through /__lumina/bridge/network after NetworkPolicy validates its host;
        // public HTTP stays blocked by shouldInterceptRequest and the JS bridge guard.
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        settings.setMediaPlaybackRequiresUserGesture(false);
        web.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (!trusted(uri.toString())) {
                    if (!NetworkPolicy.isAllowed(uri.getScheme(), uri.getHost())) {
                        return text(403, "Forbidden", "Public hosts must use HTTPS.");
                    }
                    return null;
                }
                String path = uri.getPath();
                if (path != null && path.startsWith(BRIDGE_PREFIX)) {
                    return bridgeEndpoint(path.substring(BRIDGE_PREFIX.length()), uri);
                }
                if (path == null || path.contains("..") || path.contains("\\")
                    || !path.startsWith("/assets/")) return missing();
                String asset = path.substring("/assets/".length());
                try {
                    String mime = URLConnection.guessContentTypeFromName(asset);
                    if (asset.endsWith(".js") || asset.endsWith(".mjs")) mime = "text/javascript";
                    if (asset.endsWith(".svg")) mime = "image/svg+xml";
                    if (asset.endsWith(".css")) mime = "text/css";
                    if (asset.endsWith(".json")) mime = "application/json";
                    if (asset.endsWith(".wasm")) mime = "application/wasm";
                    InputStream input = getAssets().open("web/" + asset);
                    return new WebResourceResponse(mime == null ? "application/octet-stream" : mime, "UTF-8", input);
                } catch (Exception error) {
                    return missing();
                }
            }

            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                String url = request.getUrl().toString();
                if (trusted(url)) return false;
                if ("http".equals(request.getUrl().getScheme()) || "https".equals(request.getUrl().getScheme())) {
                    startActivity(new Intent(Intent.ACTION_VIEW, request.getUrl()));
                }
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (openFiles != null) openFiles.onReceiveValue(null);
                openFiles = callback;
                Intent intent = params.createIntent();
                boolean allowMultiple = params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE;
                if (allowMultiple) {
                    intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                }
                // Keep image/* for pure image pickers so Android opens the Gallery / Photo Picker;
                // fall back to */* for custom extensions such as .abr and .lumina.
                String[] acceptTypes = params.getAcceptTypes();
                boolean imageOnly = false;
                if (acceptTypes != null && acceptTypes.length > 0) {
                    boolean hasNonEmpty = false;
                    boolean allImages = true;
                    for (String rawType : acceptTypes) {
                        if (rawType == null) continue;
                        for (String part : rawType.split(",")) {
                            String trimmed = part.trim().toLowerCase(java.util.Locale.ROOT);
                            if (trimmed.isEmpty()) continue;
                            hasNonEmpty = true;
                            if (!trimmed.startsWith("image/")) {
                                allImages = false;
                                break;
                            }
                        }
                        if (!allImages) break;
                    }
                    imageOnly = hasNonEmpty && allImages;
                }
                intent.setType(imageOnly ? "image/*" : "*/*");
                if (!imageOnly) {
                    // WebView's MIME filter omits custom extensions such as .abr.
                    intent.removeExtra(Intent.EXTRA_MIME_TYPES);
                }
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                try {
                    startActivityForResult(intent, OPEN_DOCUMENT);
                    return true;
                } catch (Exception error) {
                    // Fallback to generic ACTION_GET_CONTENT if device lacks a handler for createIntent()
                    try {
                        Intent fallback = new Intent(Intent.ACTION_GET_CONTENT);
                        fallback.addCategory(Intent.CATEGORY_OPENABLE);
                        fallback.setType(imageOnly ? "image/*" : "*/*");
                        if (allowMultiple) fallback.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                        startActivityForResult(fallback, OPEN_DOCUMENT);
                        return true;
                    } catch (Exception ignored) {
                        openFiles = null;
                        return false;
                    }
                }
            }

            @Override public void onPermissionRequest(PermissionRequest request) {
                runOnUiThread(() -> {
                    if (!trusted(request.getOrigin().toString()) || request.getResources().length != 1
                        || !PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(request.getResources()[0])) {
                        request.deny();
                    } else if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                        request.grant(new String[] {PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                    } else {
                        if (audioRequest != null) audioRequest.deny();
                        audioRequest = request;
                        requestPermissions(new String[] {Manifest.permission.RECORD_AUDIO}, AUDIO_PERMISSION);
                    }
                });
            }
        });
        web.loadUrl(ORIGIN + "/assets/index.html");
    }

    /** Same-origin control endpoints served by the WebView itself (never reachable from other apps). */
    private WebResourceResponse bridgeEndpoint(String name, Uri uri) {
        try {
            switch (name) {
                case "config": {
                    int port = bridge.awaitPort(3000);
                    if (port <= 0) return json(503, "{\"error\":\"本機傳輸通道無法啟動。\"}");
                    return json(200, "{\"version\":1,\"port\":" + port + ",\"token\":" + NativeEvents.quote(bridge.token()) + "}");
                }
                case "storage":
                    return json(200, "{\"path\":" + NativeEvents.quote(getDataDir() + "/app_webview/Default/IndexedDB") + "}");
                case "network": {
                    Uri target = Uri.parse(String.valueOf(uri.getQueryParameter("url")));
                    String scheme = target.getScheme() == null ? "" : target.getScheme();
                    if ("https".equals(scheme) || "wss".equals(scheme)) return json(200, "{\"mode\":\"secure\"}");
                    boolean cleartext = "http".equals(scheme) || "ws".equals(scheme);
                    if (!cleartext || !NetworkPolicy.isLocalHost(target.getHost())) {
                        return json(403, "{\"error\":\"公網伺服器必須使用 HTTPS。\"}");
                    }
                    enableLanMixedContent();
                    return json(200, "{\"mode\":\"lan\"}");
                }
                case "close": {
                    final String error = uri.getQueryParameter("error");
                    runOnUiThread(() -> {
                        if (error != null) closeFailed(error);
                        else finish();
                    });
                    return json(200, "{}");
                }
                default:
                    return json(404, "{\"error\":\"Unknown bridge endpoint\"}");
            }
        } catch (Exception error) {
            return json(500, "{\"error\":" + NativeEvents.quote(String.valueOf(error.getMessage())) + "}");
        }
    }

    /** Switches to MIXED_CONTENT_ALWAYS_ALLOW once a validated LAN / Tailscale room server is used. */
    private void enableLanMixedContent() throws InterruptedException {
        if (lanMixedContent) return;
        final CountDownLatch applied = new CountDownLatch(1);
        runOnUiThread(() -> {
            try {
                if (web != null) web.getSettings().setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
                lanMixedContent = true;
            } finally {
                applied.countDown();
            }
        });
        applied.await(2, TimeUnit.SECONDS);
    }

    private void postSaveProgress(String session, String phase, long done, long total) {
        String script = NativeEvents.progressScript(session, phase, done, total);
        runOnUiThread(() -> evaluate(script));
    }

    private void evaluate(String script) {
        if (web != null && script != null) web.evaluateJavascript(script, null);
    }

    private static boolean trusted(String url) {
        Uri uri = Uri.parse(url);
        return "https".equals(uri.getScheme()) && "appassets.androidplatform.net".equals(uri.getHost());
    }

    private static WebResourceResponse missing() {
        return text(404, "Not Found", "");
    }

    private static WebResourceResponse text(int status, String reason, String body) {
        return new WebResourceResponse("text/plain", "UTF-8", status, reason,
            java.util.Collections.emptyMap(), new ByteArrayInputStream(body.getBytes(StandardCharsets.UTF_8)));
    }

    private static WebResourceResponse json(int status, String body) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        headers.put("X-Content-Type-Options", "nosniff");
        String reason = status == 200 ? "OK" : status == 403 ? "Forbidden" : status == 404 ? "Not Found" : "Error";
        return new WebResourceResponse("application/json", "UTF-8", status, reason, headers,
            new ByteArrayInputStream(body.getBytes(StandardCharsets.UTF_8)));
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == ProjectFiles.SAVE_DOCUMENT) files.onResult(result, data);
        if (request == OPEN_DOCUMENT && openFiles != null) {
            Uri[] uris = null;
            if (result == Activity.RESULT_OK && data != null) {
                ClipData clipData = data.getClipData();
                if (clipData != null && clipData.getItemCount() > 0) {
                    java.util.ArrayList<Uri> list = new java.util.ArrayList<>(clipData.getItemCount());
                    for (int i = 0; i < clipData.getItemCount(); i++) {
                        Uri itemUri = clipData.getItemAt(i).getUri();
                        if (itemUri != null) list.add(itemUri);
                    }
                    if (!list.isEmpty()) uris = list.toArray(new Uri[0]);
                } else if (data.getData() != null) {
                    uris = new Uri[] { data.getData() };
                } else {
                    uris = WebChromeClient.FileChooserParams.parseResult(result, data);
                }
            }
            openFiles.onReceiveValue(uris);
            openFiles = null;
        }
    }

    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        if (request != AUDIO_PERMISSION || audioRequest == null) return;
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) {
            audioRequest.grant(new String[] {PermissionRequest.RESOURCE_AUDIO_CAPTURE});
        } else audioRequest.deny();
        audioRequest = null;
    }

    @Override public void onBackPressed() {
        if (closing) return;
        closing = true;
        evaluate("window.dispatchEvent(new Event('lumina-prepare-close'))");
    }

    private void closeFailed(String error) {
        closing = false;
        new AlertDialog.Builder(this).setTitle("關閉前的儲存尚未完成").setMessage(error)
            .setNegativeButton("返回畫布", null).setPositiveButton("仍要關閉", (dialog, button) -> finish()).show();
    }

    @Override protected void onPause() {
        // Stop animation playback and flush offline storage before the process can be frozen.
        evaluate(NativeEvents.pauseScript());
        if (web != null) web.onPause();
        super.onPause();
    }

    @Override protected void onResume() {
        super.onResume();
        if (web != null) {
            web.onResume();
            evaluate(NativeEvents.resumeScript());
        }
    }

    @Override public void onTrimMemory(int level) {
        super.onTrimMemory(level);
        evaluate(NativeEvents.memoryPressureScript(level));
    }

    @Override public void onLowMemory() {
        super.onLowMemory();
        evaluate(NativeEvents.lowMemoryScript());
    }

    @Override protected void onDestroy() {
        if (bridge != null) bridge.stop();
        if (files != null) files.shutdown();
        if (web != null) {
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }
}
