package com.luminadrift.paint;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.hardware.usb.UsbConstants;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbDeviceConnection;
import android.hardware.usb.UsbEndpoint;
import android.hardware.usb.UsbInterface;
import android.hardware.usb.UsbManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.InputDevice;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.JavascriptInterface;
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
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

public final class MainActivity extends Activity {
    private static final String ORIGIN = "https://appassets.androidplatform.net";
    private static final String BRIDGE_PREFIX = "/__lumina/bridge/";
    private static final String ACTION_USB_PERMISSION = "com.luminadrift.paint.USB_DIAL_PERMISSION";
    private static final int OPEN_DOCUMENT = 202;
    private static final int AUDIO_PERMISSION = 203;
    /** Upper bound for one streamed save (PSD exports of very large canvases stay well below it). */
    private static final long MAX_SAVE_BYTES = 6L * 1024 * 1024 * 1024;
    private LuminaWebView web;
    private LowLatencyInkOverlayView inkOverlay;
    private VendorStylusBridge vendorStylus;
    private final NativeGamepadBridge nativeGamepad = new NativeGamepadBridge();
    private ProjectFiles files;
    private final NativeSaveJsBridge nativeSave = new NativeSaveJsBridge();
    private CloudSyncBridge cloudSync;
    private LocalBridgeServer bridge;
    private final LanSignalingServer lanSignaling = new LanSignalingServer();
    private LanDiscoveryManager lanDiscovery;
    private boolean lanDestroyed;
    private ValueCallback<Uri[]> openFiles;
    private PermissionRequest audioRequest;
    private boolean closing;
    private volatile boolean lanMixedContent;
    private volatile boolean expressKeysEnabled;
    private volatile boolean expressKeyCapture;
    private volatile String lastGenericDiag = "";
    private volatile int multiAxisEventCount = 0;
    private final UsbHidDialParser usbDialParser = new UsbHidDialParser();
    private final Object usbLock = new Object();
    private UsbDeviceConnection usbConn;
    private UsbInterface usbAuxIface;
    private volatile boolean usbDialRunning;
    private Thread usbDialThread;
    private volatile String usbDialDeviceLabel = "";
    private volatile String usbDialStatus = "disconnected";
    private BroadcastReceiver usbPermReceiver;
    private final java.util.Set<String> mappedExpressKeys = java.util.Collections.newSetFromMap(new java.util.concurrent.ConcurrentHashMap<String, Boolean>());
    private final Map<String, Integer> pressedExpressKeyModifiers = new HashMap<>();
    private final java.util.Map<String, Float> lastDialAxisValues = new java.util.concurrent.ConcurrentHashMap<>();

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        lanDiscovery = new LanDiscoveryManager(this);
        files = new ProjectFiles(this);
        cloudSync = new CloudSyncBridge(this);
        bridge = new LocalBridgeServer(ORIGIN, files, this::postSaveProgress, MAX_SAVE_BYTES);
        bridge.start();
        files.setPrepareListener((ticket, session, canceled, error) ->
            runOnUiThread(() -> evaluate(NativeEvents.savePreparedScript(ticket, session, canceled, error))));
        // Wrap WebView inside a padded FrameLayout because WebView ignores View.setPadding() for HTML viewport bounds;
        // on Android 15+ (edge-to-edge) this keeps the status bar, camera cutout, and nav bar clear of app buttons.
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(0xFF0A0A0D);
        web = new LuminaWebView(this);
        inkOverlay = new LowLatencyInkOverlayView(this);
        vendorStylus = new VendorStylusBridge(this, act -> {
            String script = NativeEvents.stylusActionScript(act.vendor, act.button, act.phase, act.keyCode);
            runOnUiThread(() -> evaluate(script));
        });
        web.setStylusProListener(new LuminaWebView.StylusProListener() {
            @Override public boolean onStylusMotion(MotionEvent event) {
                boolean buttonsHeld = vendorStylus != null && vendorStylus.onMotionEvent(event, web);
                if (buttonsHeld && inkOverlay != null) inkOverlay.clearPrediction();
                return buttonsHeld;
            }
            @Override public void onStylusSampleForInk(int actionMasked, float x, float y, long eventTimeMs) {
                if (inkOverlay != null) inkOverlay.onStylusSample(actionMasked, x, y, eventTimeMs);
            }
            @Override public void onBarrelRotation(float twistDeg, float tiltRad, float orientationRad) {
                String script = NativeEvents.stylusBarrelScript(twistDeg, tiltRad, orientationRad);
                runOnUiThread(() -> evaluate(script));
            }
        });
        root.addView(web, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        root.addView(inkOverlay, new FrameLayout.LayoutParams(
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
        web.addJavascriptInterface(nativeSave, "__luminaNativeSave");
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
                    return bridgeEndpoint(path.substring(BRIDGE_PREFIX.length()), uri, request);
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

    private String startSave(String name, String existing, boolean onlyExisting, long size) {
        if (size < 0 || size > MAX_SAVE_BYTES) return "{\"error\":\"檔案大小超出本機儲存限制。\"}";
        return files.startPrepareJson(name, existing, onlyExisting, size);
    }

    private interface SaveAction {
        String run() throws Exception;
    }

    private final class NativeSaveJsBridge {
        private String authorized(String token, SaveAction action) {
            if (token == null || !MessageDigest.isEqual(bridge.token().getBytes(StandardCharsets.UTF_8),
                    token.getBytes(StandardCharsets.UTF_8))) return "{\"error\":\"Invalid token\"}";
            try {
                return action.run();
            } catch (Exception error) {
                return "{\"error\":" + NativeEvents.quote(String.valueOf(error.getMessage())) + "}";
            }
        }

        @JavascriptInterface public String prepare(String token, String name, String existing, boolean onlyExisting, long size) {
            return authorized(token, () -> startSave(name, existing, onlyExisting, size));
        }

        @JavascriptInterface public String pollPrepare(String token, String ticket) {
            return authorized(token, () -> files.pollPrepareJson(ticket));
        }

        @JavascriptInterface public String writeChunk(String token, String session, String latin1Chunk, long totalSize) {
            return authorized(token, () -> {
                if (totalSize < 0 || totalSize > MAX_SAVE_BYTES || latin1Chunk.length() > 256 * 1024)
                    throw new Exception("儲存資料長度異常。");
                files.appendChunk(session, latin1Chunk.getBytes(StandardCharsets.ISO_8859_1), totalSize,
                    (phase, done, total) -> postSaveProgress(session, phase, done, total));
                return "{\"ok\":true}";
            });
        }

        @JavascriptInterface public String commit(String token, String session, long expectedSize) {
            return authorized(token, () -> {
                String path = files.commitStaged(session, expectedSize,
                    (phase, done, total) -> postSaveProgress(session, phase, done, total));
                return "{\"saved\":true,\"filePath\":" + NativeEvents.quote(path) + "}";
            });
        }

        @JavascriptInterface public String cloudConfig(String token, String json) {
            return authorized(token, () -> {
                try { return cloudSync.saveConfig(json); }
                catch (Exception e) { return "{\"error\":\"Invalid WebDAV settings or secure storage unavailable\"}"; }
            });
        }
        @JavascriptInterface public String cloudStart(String token) {
            return authorized(token, cloudSync::start);
        }
        @JavascriptInterface public String cloudAppend(String token, String id, String chunk) {
            return authorized(token, () -> cloudSync.append(id, chunk));
        }
        @JavascriptInterface public String cloudChunk(String token, String id, long offset) {
            return authorized(token, () -> cloudSync.chunk(id, offset));
        }
        @JavascriptInterface public String cloudDiscard(String token, String id) {
            return authorized(token, () -> cloudSync.discard(id));
        }

        @JavascriptInterface public String discard(String token, String session) {
            return authorized(token, () -> {
                files.discard(session);
                return "{\"ok\":true}";
            });
        }
    }

    /** Same-origin control endpoints served by the WebView itself. */
    private WebResourceResponse bridgeEndpoint(String name, Uri uri, WebResourceRequest request) {
        try {
            switch (name) {
                case "cloud-sync": {
                    for (java.util.Map.Entry<String, String> header : request.getRequestHeaders().entrySet()) {
                        if ("X-Lumina-Cloud".equalsIgnoreCase(header.getKey()) &&
                                MessageDigest.isEqual(bridge.token().getBytes(StandardCharsets.UTF_8),
                                        header.getValue().getBytes(StandardCharsets.UTF_8)))
                            return json(200, "{\"value\":" + cloudSync.control(uri) + "}");
                    }
                    return json(403, "{\"error\":\"Invalid token\"}");
                }
                case "lan-signaling": {
                    String action = uri.getQueryParameter("action");
                    if ("discover".equals(action)) {
                        String timeout = uri.getQueryParameter("timeoutMs");
                        return json(200, lanDiscovery.discover(timeout == null ? 1200 : Integer.parseInt(timeout)));
                    }
                    synchronized (lanSignaling) {
                        if (lanDestroyed) return json(500, "{\"error\":\"Activity closed\"}");
                        if ("stop".equals(action)) {
                            lanSignaling.stop();
                            lanDiscovery.reset();
                        } else if ("start".equals(action) || "update".equals(action)) {
                            java.util.Map<String, String> meta = new java.util.HashMap<>();
                            for (String key : new String[]{"roomCode", "title", "hostName", "onlineCount", "maxMembers", "hasPassword"}) {
                                String value = uri.getQueryParameter(key);
                                if (value != null) meta.put(key, value);
                            }
                            if ("start".equals(action)) lanSignaling.start(meta);
                            else lanSignaling.update(meta);
                            lanDiscovery.advertise(lanSignaling.room(), lanSignaling.port());
                        } else if (!"status".equals(action)) {
                            return json(400, "{\"error\":\"Invalid LAN action\"}");
                        }
                        return json(200, lanSignaling.status());
                    }
                }
                case "config": {
                    int port;
                    try {
                        port = bridge.awaitPort(3000);
                    } catch (Exception unavailable) {
                        // The token and native save interface remain usable without a listening socket.
                        port = 0;
                    }
                    return json(200, "{\"version\":1,\"port\":" + port + ",\"token\":" + NativeEvents.quote(bridge.token())
                        + ",\"hasBridgePrepare\":true,\"hasNativeSave\":true,\"hasBridgeCommit\":true}");
                }
                case "save-commit": {
                    // shouldInterceptRequest runs off the UI thread. Reuse the authenticated
                    // native commit and never retry an ambiguous provider write.
                    if (!"POST".equals(request.getMethod())) return json(403, "{\"error\":\"Invalid method\"}");
                    for (java.util.Map.Entry<String, String> header : request.getRequestHeaders().entrySet()) {
                        if (LocalBridgeServer.TOKEN_HEADER.equalsIgnoreCase(header.getKey())) {
                            return json(200, nativeSave.commit(header.getValue(),
                                uri.getQueryParameter("session"), Long.parseLong(uri.getQueryParameter("size"))));
                        }
                    }
                    return json(403, "{\"error\":\"Invalid token\"}");
                }
                case "save-prepare":
                    return json(200, startSave(uri.getQueryParameter("name"), uri.getQueryParameter("existing"),
                        "1".equals(uri.getQueryParameter("onlyExisting")), Long.parseLong(uri.getQueryParameter("size"))));
                case "save-poll":
                    return json(200, files.pollPrepareJson(uri.getQueryParameter("ticket")));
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
                case "input": {
                    String rawFlag = uri.getQueryParameter("pressureTouchToStylus");
                    if (rawFlag != null && web != null) {
                        boolean enabled = "1".equals(rawFlag) || "true".equalsIgnoreCase(rawFlag);
                        web.setConvertPressureTouchToStylus(enabled);
                    }
                    boolean current = web != null && web.isConvertPressureTouchToStylus();
                    return json(200, "{\"ok\":true,\"pressureTouchToStylus\":" + current + "}");
                }
                case "input-diag": {
                    String diagJson = web != null ? web.getInputDiagJson() : "{\"eventCount\":0,\"devices\":[]}";
                    return json(200, diagJson);
                }
                case "express-keys": {
                    String en = uri.getQueryParameter("enabled");
                    if (en != null) expressKeysEnabled = "1".equals(en) || "true".equalsIgnoreCase(en);
                    String cap = uri.getQueryParameter("capture");
                    if (cap != null) expressKeyCapture = "1".equals(cap) || "true".equalsIgnoreCase(cap);
                    String idsParam = uri.getQueryParameter("ids");
                    if (idsParam != null) {
                        mappedExpressKeys.clear();
                        for (String part : idsParam.split(",")) {
                            String trimmed = part.trim();
                            if (!trimmed.isEmpty()) mappedExpressKeys.add(trimmed);
                        }
                    }
                    return json(200, "{\"ok\":true,\"enabled\":" + expressKeysEnabled
                        + ",\"capture\":" + expressKeyCapture
                        + ",\"count\":" + mappedExpressKeys.size() + "}");
                }
                case "express-keys-diag": {
                    return json(200, buildExpressKeysDiagJson());
                }
                case "usb-dial": {
                    String action = uri.getQueryParameter("action");
                    if ("connect".equals(action)) {
                        return json(200, connectUsbDial());
                    }
                    if ("disconnect".equals(action)) {
                        disconnectUsbDial();
                        return json(200, usbDialStatusJson());
                    }
                    return json(200, usbDialStatusJson());
                }
                case "stylus-pro": {
                    String glass = uri.getQueryParameter("parallaxMm");
                    if (glass != null && web != null) {
                        try { web.setParallaxGlassOffsetMm(Float.parseFloat(glass)); } catch (NumberFormatException ignored) {}
                    }
                    String pred = uri.getQueryParameter("lowLatencyInk");
                    if (pred != null && inkOverlay != null) {
                        boolean on = "1".equals(pred) || "true".equalsIgnoreCase(pred);
                        runOnUiThread(() -> inkOverlay.setPredictionEnabled(on));
                    }
                    String horizon = uri.getQueryParameter("horizonMs");
                    if (horizon != null && inkOverlay != null) {
                        try {
                            float hMs = Float.parseFloat(horizon);
                            runOnUiThread(() -> inkOverlay.setHorizonMs(hMs));
                        } catch (NumberFormatException ignored) {}
                    }
                    String inkColor = uri.getQueryParameter("inkColor");
                    String inkWidth = uri.getQueryParameter("inkWidth");
                    if (inkColor != null && inkOverlay != null) {
                        try {
                            int parsedColor = (int) Long.parseLong(inkColor.replace("#", ""), 16);
                            float wPx = inkWidth != null ? Float.parseFloat(inkWidth) : 6f;
                            runOnUiThread(() -> inkOverlay.setInkStyle(parsedColor, wPx));
                        } catch (NumberFormatException ignored) {}
                    }
                    float curParallax = web != null ? web.getParallaxGlassOffsetMm() : 0f;
                    boolean curInk = inkOverlay != null && inkOverlay.isPredictionEnabled();
                    String vendorJson = vendorStylus != null ? vendorStylus.toStatusJson() : "{\"vendor\":\"generic\"}";
                    return json(200, "{\"ok\":true,\"parallaxMm\":" + String.format(java.util.Locale.ROOT, "%.2f", curParallax)
                        + ",\"lowLatencyInk\":" + curInk + ",\"vendorBridge\":" + vendorJson + "}");
                }
                case "gamepad-state": {
                    String dz = uri.getQueryParameter("deadzone");
                    if (dz != null) {
                        try { nativeGamepad.setDeadzone(Float.parseFloat(dz)); } catch (NumberFormatException ignored) {}
                    }
                    return json(200, nativeGamepad.toSnapshotJson());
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

    private static boolean isModifierKey(int keyCode) {
        return keyCode == KeyEvent.KEYCODE_CTRL_LEFT || keyCode == KeyEvent.KEYCODE_CTRL_RIGHT
            || keyCode == KeyEvent.KEYCODE_SHIFT_LEFT || keyCode == KeyEvent.KEYCODE_SHIFT_RIGHT
            || keyCode == KeyEvent.KEYCODE_ALT_LEFT || keyCode == KeyEvent.KEYCODE_ALT_RIGHT
            || keyCode == KeyEvent.KEYCODE_META_LEFT || keyCode == KeyEvent.KEYCODE_META_RIGHT
            || keyCode == KeyEvent.KEYCODE_CAPS_LOCK || keyCode == KeyEvent.KEYCODE_NUM_LOCK
            || keyCode == KeyEvent.KEYCODE_SCROLL_LOCK || keyCode == KeyEvent.KEYCODE_FUNCTION;
    }

    private static boolean isReservedSystemKey(int keyCode) {
        return keyCode == KeyEvent.KEYCODE_POWER
            || keyCode == KeyEvent.KEYCODE_HOME
            || keyCode == KeyEvent.KEYCODE_BACK
            || keyCode == KeyEvent.KEYCODE_APP_SWITCH;
    }

    private static int modifierMask(KeyEvent event) {
        int m = 0;
        if (event.isCtrlPressed()) m |= 1;
        if (event.isAltPressed()) m |= 2;
        if (event.isShiftPressed()) m |= 4;
        if (event.isMetaPressed()) m |= 8;
        return m;
    }

    private static String formatHardwareKeyLabel(int keyCode, int scanCode, int mods) {
        StringBuilder sb = new StringBuilder();
        if ((mods & 1) != 0) sb.append("Ctrl+");
        if ((mods & 2) != 0) sb.append("Alt+");
        if ((mods & 4) != 0) sb.append("Shift+");
        if ((mods & 8) != 0) sb.append("Meta+");
        String name = KeyEvent.keyCodeToString(keyCode);
        if (name == null || name.isEmpty() || "KEYCODE_UNKNOWN".equals(name)) {
            sb.append("Scan #").append(scanCode);
        } else {
            if (name.startsWith("KEYCODE_")) name = name.substring("KEYCODE_".length());
            sb.append(name);
        }
        return sb.toString();
    }

    private static final int[] STANDARD_DIAL_AXES = {
        MotionEvent.AXIS_VSCROLL,
        MotionEvent.AXIS_HSCROLL,
        MotionEvent.AXIS_SCROLL,
        MotionEvent.AXIS_WHEEL,
        MotionEvent.AXIS_RZ,
        MotionEvent.AXIS_Z,
        MotionEvent.AXIS_RX,
        MotionEvent.AXIS_RY,
        MotionEvent.AXIS_HAT_X,
        MotionEvent.AXIS_HAT_Y,
        MotionEvent.AXIS_RUDDER,
        MotionEvent.AXIS_THROTTLE,
        MotionEvent.AXIS_GENERIC_1,
        MotionEvent.AXIS_GENERIC_2,
        MotionEvent.AXIS_GENERIC_3,
        MotionEvent.AXIS_GENERIC_4,
    };

    private static boolean isPointerOnlyAxis(int axis, boolean isPointerSource) {
        if (axis == MotionEvent.AXIS_PRESSURE || axis == MotionEvent.AXIS_SIZE
            || axis == MotionEvent.AXIS_TOUCH_MAJOR || axis == MotionEvent.AXIS_TOUCH_MINOR
            || axis == MotionEvent.AXIS_TOOL_MAJOR || axis == MotionEvent.AXIS_TOOL_MINOR
            || axis == MotionEvent.AXIS_ORIENTATION || axis == MotionEvent.AXIS_DISTANCE
            || axis == MotionEvent.AXIS_TILT) {
            return true;
        }
        return isPointerSource && (axis == MotionEvent.AXIS_X || axis == MotionEvent.AXIS_Y);
    }

    private static boolean isRelativeScrollAxis(int axis, int action) {
        if (action == MotionEvent.ACTION_SCROLL) {
            return axis == MotionEvent.AXIS_VSCROLL || axis == MotionEvent.AXIS_HSCROLL
                || axis == MotionEvent.AXIS_SCROLL || axis == MotionEvent.AXIS_WHEEL;
        }
        return axis == MotionEvent.AXIS_SCROLL || axis == MotionEvent.AXIS_VSCROLL || axis == MotionEvent.AXIS_HSCROLL;
    }

    private static String shortAxisName(int axis) {
        String raw = MotionEvent.axisToString(axis);
        if (raw == null || raw.isEmpty()) return "axis" + axis;
        if (raw.startsWith("AXIS_")) raw = raw.substring(5);
        return raw.toLowerCase(java.util.Locale.ROOT);
    }

    private String buildExpressKeysDiagJson() {
        StringBuilder sb = new StringBuilder(512);
        sb.append("{\"lastGeneric\":").append(NativeEvents.quote(lastGenericDiag));
        sb.append(",\"multiAxisCount\":").append(multiAxisEventCount);
        sb.append(",\"usb\":").append(NativeEvents.quote(describeExternalUsb()));
        sb.append(",\"devices\":[");
        int written = 0;
        try {
            int[] ids = InputDevice.getDeviceIds();
            if (ids != null) {
                for (int id : ids) {
                    if (written >= 16) break;
                    InputDevice dev = InputDevice.getDevice(id);
                    if (dev == null) continue;
                    boolean external = Build.VERSION.SDK_INT >= 29 && dev.isExternal();
                    if (!external) continue;
                    if (written > 0) sb.append(',');
                    sb.append("{\"id\":").append(id);
                    sb.append(",\"name\":").append(NativeEvents.quote(dev.getName()));
                    sb.append(",\"sources\":").append(dev.getSources());
                    sb.append(",\"axes\":[");
                    int axisCount = 0;
                    java.util.List<InputDevice.MotionRange> ranges = dev.getMotionRanges();
                    if (ranges != null) {
                        for (InputDevice.MotionRange r : ranges) {
                            if (axisCount > 0) sb.append(',');
                            sb.append(NativeEvents.quote(shortAxisName(r.getAxis())));
                            axisCount++;
                        }
                    }
                    sb.append("]}");
                    written++;
                }
            }
        } catch (Exception ignored) {
            // Keep diagnostics non-fatal.
        }
        sb.append("]}");
        return sb.toString();
    }

    private static final class AuxHidTarget {
        final UsbDevice device;
        final UsbInterface iface;
        final UsbEndpoint endpointIn;

        AuxHidTarget(UsbDevice device, UsbInterface iface, UsbEndpoint endpointIn) {
            this.device = device;
            this.iface = iface;
            this.endpointIn = endpointIn;
        }
    }

    /** Finds a tablet's dedicated auxiliary HID interface (e.g. if2 protocol=0), never touching pen if0/if1. */
    private AuxHidTarget findAuxHidTarget() {
        try {
            UsbManager usb = (UsbManager) getSystemService(Context.USB_SERVICE);
            if (usb == null) return null;
            AuxHidTarget fallback = null;
            for (UsbDevice dev : usb.getDeviceList().values()) {
                if (dev == null) continue;
                int vid = dev.getVendorId();
                boolean knownTablet = vid == 0x256c || vid == 0x28bd || vid == 0x056a || vid == 0x5543;
                int count = dev.getInterfaceCount();
                if (count < 2) continue;
                for (int i = count - 1; i >= 1; i--) {
                    UsbInterface iface = dev.getInterface(i);
                    if (iface.getInterfaceClass() != UsbConstants.USB_CLASS_HID) continue;
                    if (iface.getInterfaceProtocol() != 0) continue;
                    UsbEndpoint epIn = null;
                    for (int e = 0; e < iface.getEndpointCount(); e++) {
                        UsbEndpoint ep = iface.getEndpoint(e);
                        if (ep.getDirection() == UsbConstants.USB_DIR_IN) {
                            epIn = ep;
                            break;
                        }
                    }
                    if (epIn == null) continue;
                    AuxHidTarget target = new AuxHidTarget(dev, iface, epIn);
                    if (knownTablet) return target;
                    if (fallback == null) fallback = target;
                }
            }
            return fallback;
        } catch (Exception ignored) {
            return null;
        }
    }

    private String usbDialStatusJson() {
        AuxHidTarget available = findAuxHidTarget();
        String availLabel = available != null
            ? String.format(java.util.Locale.ROOT, "%04x:%04x if%d",
                available.device.getVendorId(), available.device.getProductId(), available.iface.getId())
            : "";
        return "{\"connected\":" + usbDialRunning
            + ",\"available\":" + (available != null)
            + ",\"device\":" + NativeEvents.quote(usbDialRunning ? usbDialDeviceLabel : availLabel)
            + ",\"status\":" + NativeEvents.quote(usbDialStatus) + "}";
    }

    private void ensureUsbPermissionReceiver() {
        if (usbPermReceiver != null) return;
        usbPermReceiver = new BroadcastReceiver() {
            @Override public void onReceive(Context context, Intent intent) {
                if (intent == null || !ACTION_USB_PERMISSION.equals(intent.getAction())) return;
                boolean granted = intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false);
                if (!granted) {
                    usbDialStatus = "denied";
                    return;
                }
                AuxHidTarget target = findAuxHidTarget();
                if (target != null) {
                    openAuxHidTarget(target);
                } else {
                    usbDialStatus = "not-found";
                }
            }
        };
        IntentFilter filter = new IntentFilter(ACTION_USB_PERMISSION);
        if (Build.VERSION.SDK_INT >= 33) {
            registerReceiver(usbPermReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
        } else {
            registerReceiver(usbPermReceiver, filter);
        }
    }

    private String connectUsbDial() {
        synchronized (usbLock) {
            if (usbDialRunning) return usbDialStatusJson();
        }
        UsbManager usb = (UsbManager) getSystemService(Context.USB_SERVICE);
        AuxHidTarget target = findAuxHidTarget();
        if (usb == null || target == null) {
            usbDialStatus = "not-found";
            return usbDialStatusJson();
        }
        if (!usb.hasPermission(target.device)) {
            usbDialStatus = "requesting";
            runOnUiThread(() -> {
                ensureUsbPermissionReceiver();
                Intent permIntent = new Intent(ACTION_USB_PERMISSION);
                permIntent.setPackage(getPackageName());
                int flags = PendingIntent.FLAG_UPDATE_CURRENT;
                if (Build.VERSION.SDK_INT >= 31) flags |= PendingIntent.FLAG_MUTABLE;
                PendingIntent pi = PendingIntent.getBroadcast(this, 0, permIntent, flags);
                usb.requestPermission(target.device, pi);
            });
            return usbDialStatusJson();
        }
        openAuxHidTarget(target);
        return usbDialStatusJson();
    }

    private void openAuxHidTarget(AuxHidTarget target) {
        disconnectUsbDial();
        UsbManager usb = (UsbManager) getSystemService(Context.USB_SERVICE);
        if (usb == null) return;
        UsbDeviceConnection conn = usb.openDevice(target.device);
        if (conn == null) {
            usbDialStatus = "open-failed";
            return;
        }
        // Claim ONLY the auxiliary interface (e.g. if2); pen interfaces if0/if1 stay untouched.
        if (!conn.claimInterface(target.iface, true)) {
            conn.close();
            usbDialStatus = "claim-failed";
            return;
        }
        String label = String.format(java.util.Locale.ROOT, "%04x:%04x if%d",
            target.device.getVendorId(), target.device.getProductId(), target.iface.getId());
        String devName = target.device.getProductName();
        if (devName == null || devName.isEmpty()) devName = label;
        final String finalDevName = devName;
        synchronized (usbLock) {
            usbConn = conn;
            usbAuxIface = target.iface;
            usbDialDeviceLabel = label;
            usbDialRunning = true;
            usbDialStatus = "connected";
            usbDialParser.reset();
            Thread reader = new Thread(() -> {
                byte[] buf = new byte[Math.max(64, target.endpointIn.getMaxPacketSize())];
                while (usbDialRunning) {
                    int n;
                    try {
                        n = conn.bulkTransfer(target.endpointIn, buf, buf.length, 250);
                    } catch (Exception err) {
                        break;
                    }
                    if (n <= 0) continue;
                    String hex = UsbHidDialParser.toHex(buf, n);
                    multiAxisEventCount++;
                    lastGenericDiag = "usb_if" + target.iface.getId() + "#" + multiAxisEventCount + "[" + n + "]=" + hex;
                    UsbHidDialParser.ParsedEvent parsed = usbDialParser.parse(buf, n);
                    if (parsed != null && (expressKeyCapture || (expressKeysEnabled && mappedExpressKeys.contains(parsed.id)))) {
                        String script = NativeEvents.hardwareKeyScript(
                            parsed.id, parsed.kind, parsed.label, 0, 0, 0,
                            parsed.axis, parsed.delta, finalDevName, true, 0
                        );
                        runOnUiThread(() -> evaluate(script));
                    }
                }
            }, "lumina-usb-dial");
            reader.setDaemon(true);
            usbDialThread = reader;
            reader.start();
        }
    }

    private void disconnectUsbDial() {
        Thread toJoin;
        UsbDeviceConnection connToClose;
        UsbInterface ifaceToRelease;
        synchronized (usbLock) {
            usbDialRunning = false;
            usbDialStatus = "disconnected";
            toJoin = usbDialThread;
            usbDialThread = null;
            connToClose = usbConn;
            usbConn = null;
            ifaceToRelease = usbAuxIface;
            usbAuxIface = null;
        }
        if (toJoin != null) {
            try { toJoin.join(400); } catch (InterruptedException ignored) {}
        }
        if (connToClose != null) {
            try {
                if (ifaceToRelease != null) connToClose.releaseInterface(ifaceToRelease);
            } catch (Exception ignored) {}
            try { connToClose.close(); } catch (Exception ignored) {}
        }
    }

    private String describeExternalUsb() {
        StringBuilder sb = new StringBuilder();
        try {
            UsbManager usb = (UsbManager) getSystemService(Context.USB_SERVICE);
            if (usb != null) {
                for (UsbDevice dev : usb.getDeviceList().values()) {
                    if (dev == null) continue;
                    if (sb.length() > 0) sb.append("; ");
                    sb.append(String.format(java.util.Locale.ROOT, "%04x:%04x(", dev.getVendorId(), dev.getProductId()));
                    int count = dev.getInterfaceCount();
                    for (int i = 0; i < count; i++) {
                        UsbInterface iface = dev.getInterface(i);
                        if (i > 0) sb.append(',');
                        sb.append("if").append(iface.getId())
                            .append(":c").append(iface.getInterfaceClass())
                            .append("/p").append(iface.getInterfaceProtocol())
                            .append("/e").append(iface.getEndpointCount());
                    }
                    sb.append(')');
                }
            }
        } catch (Exception ignored) {
            // Read-only USB enumeration is optional.
        }
        return sb.toString();
    }

    private boolean handleHardwareDial(String axis, float delta, String deviceName, boolean external) {
        if (!expressKeyCapture && !expressKeysEnabled) return false;
        String dir = delta > 0f ? "+" : "-";
        String id = "dial:" + axis + ":" + dir;
        if (!expressKeyCapture && !mappedExpressKeys.contains(id)) return false;
        String label = "Dial " + axis.toUpperCase(java.util.Locale.ROOT) + " " + dir;
        String script = NativeEvents.hardwareKeyScript(
            id, "dial", label, 0, 0, 0, axis, delta, deviceName, external, 0
        );
        runOnUiThread(() -> evaluate(script));
        return true;
    }

    private boolean tryHandleHardwareDialMotion(MotionEvent event, boolean fromTouch) {
        if (event == null || (!expressKeyCapture && !expressKeysEnabled)) return false;
        int act = event.getActionMasked();
        int devId = event.getDeviceId();
        InputDevice dev = event.getDevice();
        if (dev == null && devId >= 0) dev = InputDevice.getDevice(devId);
        boolean external = dev != null && Build.VERSION.SDK_INT >= 29 && dev.isExternal();
        boolean hasXY = dev != null && dev.getMotionRange(MotionEvent.AXIS_X) != null;
        boolean hasDialAxis = dev != null && (
            dev.getMotionRange(MotionEvent.AXIS_GENERIC_1) != null
            || dev.getMotionRange(MotionEvent.AXIS_GENERIC_2) != null
            || dev.getMotionRange(MotionEvent.AXIS_SCROLL) != null
            || dev.getMotionRange(MotionEvent.AXIS_WHEEL) != null
            || dev.getMotionRange(MotionEvent.AXIS_RZ) != null
        );
        // Never hijack normal pen/touchscreen pointer events in dispatchTouchEvent.
        if (fromTouch && (hasXY || !hasDialAxis)) return false;

        boolean isHover = act == MotionEvent.ACTION_HOVER_ENTER
            || act == MotionEvent.ACTION_HOVER_MOVE
            || act == MotionEvent.ACTION_HOVER_EXIT;
        // Skip normal pen/mouse hover unless the device declares a dedicated dial axis (e.g. System Multi Axis generic_1).
        if (isHover && !hasDialAxis) return false;

        int src = event.getSource();
        boolean isPointerSrc = (src & InputDevice.SOURCE_CLASS_POINTER) == InputDevice.SOURCE_CLASS_POINTER;
        boolean isDialCandidate = act == MotionEvent.ACTION_SCROLL
            || hasDialAxis
            || (src & InputDevice.SOURCE_ROTARY_ENCODER) == InputDevice.SOURCE_ROTARY_ENCODER
            || (src & InputDevice.SOURCE_CLASS_JOYSTICK) == InputDevice.SOURCE_CLASS_JOYSTICK
            || external;
        if (!isDialCandidate) return false;

        String devName = dev != null ? dev.getName() : "";
        boolean isMultiAxis = devName.contains("Multi Axis") || hasDialAxis;
        if (expressKeyCapture && isMultiAxis) {
            multiAxisEventCount++;
            lastGenericDiag = (fromTouch ? "touch" : "gen") + "#" + multiAxisEventCount
                + " act=" + act + " src=0x" + Integer.toHexString(src)
                + " g1=" + String.format(java.util.Locale.ROOT, "%.4f", event.getAxisValue(MotionEvent.AXIS_GENERIC_1))
                + " x=" + String.format(java.util.Locale.ROOT, "%.3f", event.getX())
                + " y=" + String.format(java.util.Locale.ROOT, "%.3f", event.getY())
                + " p=" + String.format(java.util.Locale.ROOT, "%.3f", event.getPressure())
                + " · " + devName;
        }
        java.util.LinkedHashSet<Integer> axes = new java.util.LinkedHashSet<>();
        if (dev != null) {
            java.util.List<InputDevice.MotionRange> ranges = dev.getMotionRanges();
            if (ranges != null) {
                for (InputDevice.MotionRange r : ranges) axes.add(r.getAxis());
            }
        }
        for (int a : STANDARD_DIAL_AXES) axes.add(a);

        StringBuilder nonZero = expressKeyCapture ? new StringBuilder() : null;
        for (int axis : axes) {
            if (isPointerOnlyAxis(axis, isPointerSrc || hasXY)) continue;
            float val = event.getAxisValue(axis);
            float threshold = (axis >= MotionEvent.AXIS_GENERIC_1 && axis <= MotionEvent.AXIS_GENERIC_16) ? 0.0001f : 0.005f;
            float delta;
            if (isRelativeScrollAxis(axis, act)) {
                delta = val;
            } else {
                String key = devId + ":" + axis;
                Float prev = lastDialAxisValues.put(key, val);
                if (prev == null) {
                    delta = Math.abs(val) > threshold ? val : 0f;
                } else {
                    float diff = val - prev;
                    if (Math.abs(diff) > threshold) {
                        delta = diff;
                    } else if (!hasXY && Math.abs(val) > threshold) {
                        // Relative pulse dial repeating the same signed step (e.g. +1, +1, +1).
                        delta = val;
                    } else {
                        delta = 0f;
                    }
                }
            }
            if (nonZero != null && Math.abs(val) > 0.00005f) {
                if (nonZero.length() > 0) nonZero.append(' ');
                nonZero.append(shortAxisName(axis)).append('=').append(String.format(java.util.Locale.ROOT, "%.4f", val));
            }
            if (Math.abs(delta) > threshold) {
                String axisName = shortAxisName(axis);
                if (expressKeyCapture) {
                    lastGenericDiag = (fromTouch ? "touch" : "gen") + " act=" + act + " src=0x" + Integer.toHexString(src)
                        + " " + axisName + "=" + String.format(java.util.Locale.ROOT, "%.4f", delta)
                        + " · " + devName;
                }
                if (handleHardwareDial(axisName, delta, devName, external)) {
                    return true;
                }
            }
        }
        if (nonZero != null && nonZero.length() > 0) {
            lastGenericDiag = (fromTouch ? "touch" : "gen") + " act=" + act + " src=0x" + Integer.toHexString(src)
                + " [" + nonZero + "] · " + devName;
        }
        return false;
    }

    @Override public boolean dispatchTrackballEvent(MotionEvent event) {
        if (event != null && (expressKeyCapture || expressKeysEnabled)) {
            InputDevice dev = event.getDevice();
            String devName = dev != null ? dev.getName() : "";
            boolean external = dev != null && Build.VERSION.SDK_INT >= 29 && dev.isExternal();
            float x = event.getX();
            float y = event.getY();
            if (expressKeyCapture) {
                multiAxisEventCount++;
                lastGenericDiag = "tb#" + multiAxisEventCount + " act=" + event.getActionMasked()
                    + " x=" + String.format(java.util.Locale.ROOT, "%.3f", x)
                    + " y=" + String.format(java.util.Locale.ROOT, "%.3f", y)
                    + " · " + devName;
            }
            if (Math.abs(y) > 0.001f && handleHardwareDial("tb_y", y, devName, external)) return true;
            if (Math.abs(x) > 0.001f && handleHardwareDial("tb_x", x, devName, external)) return true;
        }
        return super.dispatchTrackballEvent(event);
    }

    @Override public boolean dispatchTouchEvent(MotionEvent event) {
        if (tryHandleHardwareDialMotion(event, true)) return true;
        return super.dispatchTouchEvent(event);
    }

    @Override public boolean dispatchGenericMotionEvent(MotionEvent event) {
        if (event != null && NativeGamepadBridge.isGamepadSource(event.getSource())
            && event.getAction() == MotionEvent.ACTION_MOVE) {
            InputDevice dev = event.getDevice();
            String devName = dev != null ? dev.getName() : "";
            float lx = event.getAxisValue(MotionEvent.AXIS_X);
            float ly = event.getAxisValue(MotionEvent.AXIS_Y);
            float rx = event.getAxisValue(MotionEvent.AXIS_Z);
            float ry = event.getAxisValue(MotionEvent.AXIS_RZ);
            float hatX = event.getAxisValue(MotionEvent.AXIS_HAT_X);
            float hatY = event.getAxisValue(MotionEvent.AXIS_HAT_Y);
            float lt = Math.max(event.getAxisValue(MotionEvent.AXIS_LTRIGGER), event.getAxisValue(MotionEvent.AXIS_BRAKE));
            float rt = Math.max(event.getAxisValue(MotionEvent.AXIS_RTRIGGER), event.getAxisValue(MotionEvent.AXIS_GAS));
            if (nativeGamepad.onJoystickMotion(event.getDeviceId(), devName, lx, ly, rx, ry, hatX, hatY, lt, rt)) {
                String script = NativeEvents.gamepadSnapshotScript(nativeGamepad.toSnapshotJson());
                runOnUiThread(() -> evaluate(script));
            }
            return true;
        }
        if (tryHandleHardwareDialMotion(event, false)) return true;
        return super.dispatchGenericMotionEvent(event);
    }

    @Override public boolean dispatchKeyEvent(KeyEvent event) {
        if (event == null) return super.dispatchKeyEvent(event);
        boolean stylusSource = VendorStylusBridge.isStylusSource(event.getSource());
        if (vendorStylus != null && vendorStylus.onKeyEvent(event, web)) {
            return true;
        }
        boolean down = event.getAction() == KeyEvent.ACTION_DOWN;
        boolean up = event.getAction() == KeyEvent.ACTION_UP;
        if (!stylusSource && NativeGamepadBridge.isGamepadSource(event.getSource())) {
            if ((down || up) && event.getRepeatCount() == 0) {
                InputDevice dev = event.getDevice();
                String devName = dev != null ? dev.getName() : "";
                if (nativeGamepad.onKeyEvent(event.getDeviceId(), devName, event.getKeyCode(), down)) {
                    String script = NativeEvents.gamepadSnapshotScript(nativeGamepad.toSnapshotJson());
                    runOnUiThread(() -> evaluate(script));
                    return true;
                }
            }
        }
        if ((down || up) && (expressKeyCapture || expressKeysEnabled || !pressedExpressKeyModifiers.isEmpty())) {
            int keyCode = event.getKeyCode();
            if (!isReservedSystemKey(keyCode) && !isModifierKey(keyCode)) {
                int scanCode = event.getScanCode();
                int deviceId = event.getDeviceId();
                String pressId = deviceId + ":" + keyCode + ":" + scanCode;
                // A modifier can be released before the main key. Keep both phases on the same binding.
                Integer pressedMods = up ? pressedExpressKeyModifiers.remove(pressId) : pressedExpressKeyModifiers.get(pressId);
                int mods = pressedMods != null ? pressedMods : modifierMask(event);
                String id = "hw:k" + keyCode + ":s" + scanCode + ":m" + mods;
                InputDevice dev = event.getDevice();
                boolean external = dev != null && Build.VERSION.SDK_INT >= 29 && dev.isExternal();
                boolean captureHit = expressKeyCapture && (stylusSource || deviceId > 0 || external);
                boolean mappedHit = pressedMods != null || (expressKeysEnabled && mappedExpressKeys.contains(id));
                if (captureHit || mappedHit) {
                    if (down && mappedHit && pressedMods == null) pressedExpressKeyModifiers.put(pressId, mods);
                    if (down || mappedHit) {
                        String devName = dev != null ? dev.getName() : "";
                        String label = formatHardwareKeyLabel(keyCode, scanCode, mods);
                        String script = NativeEvents.hardwareKeyScript(
                            id, "key", label, keyCode, scanCode, mods, "", 0.0, devName, external, event.getRepeatCount(),
                            down ? "down" : "up"
                        );
                        runOnUiThread(() -> evaluate(script));
                    }
                    return true;
                }
            }
        }
        return super.dispatchKeyEvent(event);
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
        if (request == CloudSyncBridge.PICK) cloudSync.onResult(result, data);
        else if (request == ProjectFiles.SAVE_DOCUMENT) files.onResult(result, data);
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
        if (cloudSync != null) cloudSync.close();
        synchronized (lanSignaling) {
            lanDestroyed = true;
            lanSignaling.stop();
            if (lanDiscovery != null) lanDiscovery.stop();
        }
        disconnectUsbDial();
        if (usbPermReceiver != null) {
            try { unregisterReceiver(usbPermReceiver); } catch (Exception ignored) {}
            usbPermReceiver = null;
        }
        if (bridge != null) bridge.stop();
        if (files != null) files.shutdown();
        if (web != null) {
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }
}
