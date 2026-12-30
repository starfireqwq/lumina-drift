package com.luminadrift.paint;

import java.util.Locale;

/**
 * Builds the JavaScript snippets the activity evaluates to notify the web app
 * (memory pressure, lifecycle, native save progress). Pure Java so the level
 * mapping and escaping stay unit-testable on a plain JDK.
 */
final class NativeEvents {
    private NativeEvents() {}

    // android.content.ComponentCallbacks2 levels (constants inlined to keep this class JDK-only)
    static final int TRIM_MEMORY_RUNNING_MODERATE = 5;
    static final int TRIM_MEMORY_RUNNING_LOW = 10;
    static final int TRIM_MEMORY_RUNNING_CRITICAL = 15;
    static final int TRIM_MEMORY_UI_HIDDEN = 20;
    static final int TRIM_MEMORY_BACKGROUND = 40;
    static final int TRIM_MEMORY_MODERATE = 60;
    static final int TRIM_MEMORY_COMPLETE = 80;

    static final String MEMORY_PRESSURE_EVENT = "lumina-memory-pressure";
    static final String SAVE_PREPARED_EVENT = "lumina-native-save-prepared";
    static final String SAVE_PROGRESS_EVENT = "lumina-native-save-progress";
    static final String APP_PAUSE_EVENT = "lumina-app-pause";
    static final String APP_RESUME_EVENT = "lumina-app-resume";
    static final String HARDWARE_KEY_EVENT = "lumina-hardware-key";
    static final String STYLUS_ACTION_EVENT = "lumina-stylus-action";
    static final String STYLUS_BARREL_EVENT = "lumina-stylus-barrel";
    static final String NATIVE_GAMEPAD_EVENT = "lumina-native-gamepad";

    /**
     * Maps onTrimMemory levels to the `lumina-memory-pressure` detail consumed by
     * ScopedUndoManager.emergencyTrim and the GPU tile LRU. Returns null when the
     * level needs no action (UI hidden only). Android 14+ only delivers UI_HIDDEN
     * and BACKGROUND, so BACKGROUND already releases a share of the undo history.
     */
    static String memoryPressureDetail(int level) {
        if (level >= TRIM_MEMORY_COMPLETE) return detail("critical", 0.75, "android-trim-complete");
        if (level >= TRIM_MEMORY_MODERATE) return detail("moderate", 0.5, "android-trim-moderate");
        if (level >= TRIM_MEMORY_BACKGROUND) return detail("moderate", 0.35, "android-trim-background");
        if (level >= TRIM_MEMORY_UI_HIDDEN) return null;
        if (level >= TRIM_MEMORY_RUNNING_CRITICAL) return detail("critical", 0.75, "android-running-critical");
        if (level >= TRIM_MEMORY_RUNNING_LOW) return detail("moderate", 0.5, "android-running-low");
        if (level >= TRIM_MEMORY_RUNNING_MODERATE) return detail("moderate", 0.25, "android-running-moderate");
        return null;
    }

    static String memoryPressureScript(int level) {
        String detail = memoryPressureDetail(level);
        return detail == null ? null : dispatch(MEMORY_PRESSURE_EVENT, detail);
    }

    static String lowMemoryScript() {
        return dispatch(MEMORY_PRESSURE_EVENT, detail("critical", 0.85, "android-low-memory"));
    }

    /** Pause: stop animation playback and flush offline storage (the app also listens to pagehide). */
    static String pauseScript() {
        return dispatch(APP_PAUSE_EVENT, "{\"reason\":\"android-pause\"}")
            + "window.dispatchEvent(new Event('pagehide'));";
    }

    static String resumeScript() {
        return dispatch(APP_RESUME_EVENT, "{\"reason\":\"android-resume\"}");
    }

    static String savePreparedScript(String ticket, String session, boolean canceled, String error) {
        return dispatch(SAVE_PREPARED_EVENT, "{\"ticket\":" + quote(ticket) + ",\"session\":" + quote(session)
            + ",\"canceled\":" + canceled + ",\"error\":" + quote(error) + "}");
    }

    static String progressScript(String session, String phase, long done, long total) {
        String detail = "{\"session\":" + quote(session) + ",\"phase\":" + quote(phase)
            + ",\"done\":" + Math.max(0, done) + ",\"total\":" + Math.max(0, total) + "}";
        return dispatch(SAVE_PROGRESS_EVENT, detail);
    }

    static String hardwareKeyScript(
        String id,
        String kind,
        String label,
        int keyCode,
        int scanCode,
        int mods,
        String axis,
        double delta,
        String deviceName,
        boolean external,
        int repeat
    ) {
        return hardwareKeyScript(id, kind, label, keyCode, scanCode, mods, axis, delta, deviceName, external, repeat, null);
    }

    static String hardwareKeyScript(
        String id,
        String kind,
        String label,
        int keyCode,
        int scanCode,
        int mods,
        String axis,
        double delta,
        String deviceName,
        boolean external,
        int repeat,
        String phase
    ) {
        String detail = "{\"id\":" + quote(id)
            + ",\"kind\":" + quote(kind)
            + ",\"label\":" + quote(label)
            + ",\"keyCode\":" + keyCode
            + ",\"scanCode\":" + scanCode
            + ",\"mods\":" + mods
            + ",\"axis\":" + quote(axis)
            + ",\"delta\":" + String.format(Locale.ROOT, "%.3f", delta)
            + ",\"deviceName\":" + quote(deviceName)
            + ",\"external\":" + external
            + ",\"repeat\":" + Math.max(0, repeat)
            + (phase == null ? "" : ",\"phase\":" + quote(phase))
            + "}";
        return dispatch(HARDWARE_KEY_EVENT, detail);
    }

    static String stylusActionScript(String vendor, String button, String phase, int keyCode) {
        String detail = "{\"vendor\":" + quote(vendor)
            + ",\"button\":" + quote(button)
            + ",\"phase\":" + quote(phase)
            + ",\"keyCode\":" + keyCode
            + "}";
        return dispatch(STYLUS_ACTION_EVENT, detail);
    }

    static String stylusBarrelScript(double twistDeg, double tiltRad, double orientationRad) {
        String detail = "{\"twistDeg\":" + String.format(Locale.ROOT, "%.2f", twistDeg)
            + ",\"tiltRad\":" + String.format(Locale.ROOT, "%.4f", tiltRad)
            + ",\"orientationRad\":" + String.format(Locale.ROOT, "%.4f", orientationRad)
            + "}";
        return dispatch(STYLUS_BARREL_EVENT, detail);
    }

    static String gamepadSnapshotScript(String snapshotJson) {
        return dispatch(NATIVE_GAMEPAD_EVENT, snapshotJson);
    }

    static String dispatch(String event, String detailJson) {
        return "window.dispatchEvent(new CustomEvent(" + quote(event) + ",{detail:" + detailJson + "}));";
    }

    private static String detail(String level, double ratio, String source) {
        return "{\"level\":" + quote(level) + ",\"ratio\":" + String.format(Locale.ROOT, "%.2f", ratio)
            + ",\"source\":" + quote(source) + "}";
    }

    /** JSON string literal (also a valid JS literal: U+2028/U+2029 are escaped). */
    static String quote(String value) {
        if (value == null) return "null";
        StringBuilder out = new StringBuilder(value.length() + 2).append('"');
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            switch (c) {
                case '"': out.append("\\\""); break;
                case '\\': out.append("\\\\"); break;
                case '\n': out.append("\\n"); break;
                case '\r': out.append("\\r"); break;
                case '\t': out.append("\\t"); break;
                case ' ': out.append("\\u2028"); break;
                case ' ': out.append("\\u2029"); break;
                default:
                    if (c < 0x20 || c == '<' || c == '>') out.append(String.format(Locale.ROOT, "\\u%04x", (int) c));
                    else out.append(c);
            }
        }
        return out.append('"').toString();
    }
}
