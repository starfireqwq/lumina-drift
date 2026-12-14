package com.luminadrift.paint;

import java.util.HashMap;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Pure-Java normalizer for Android stylus / external pen display input (e.g. USB-C pen displays
 * on Samsung DeX). Kept free of Android framework imports so it is directly unit-testable on a
 * plain JDK in {@link NativeBridgeSelfTest}.
 *
 * Responsibilities:
 * - Normalize raw pressure values when a digitizer reports a range above 1.0 (or unnormalized HID
 *   levels such as 0..4095 / 0..16383) so Chromium WebView does not clamp light touches to 1.0.
 * - Promote external pen display pointers whose {@code toolType} was downgraded by Android / DeX
 *   to {@code TOOL_FINGER} or {@code TOOL_MOUSE} back to {@code TOOL_STYLUS}, while leaving
 *   built-in capacitive fingers and multi-touch gestures untouched.
 * - Support an explicit "convert pressure-sensitive touch input to stylus" switch for setups where
 *   the desktop window manager hides {@code isExternal()} behind a virtual display device.
 * - Record lightweight primitive diagnostics for the last observed input event (zero allocation on
 *   the touch hot path; formatted to JSON only when the settings test pad queries it).
 */
final class StylusInputNormalizer {
    static final int TOOL_UNKNOWN = PalmRejectionFilter.TOOL_UNKNOWN;
    static final int TOOL_FINGER = PalmRejectionFilter.TOOL_FINGER;
    static final int TOOL_STYLUS = PalmRejectionFilter.TOOL_STYLUS;
    static final int TOOL_MOUSE = PalmRejectionFilter.TOOL_MOUSE;
    static final int TOOL_ERASER = PalmRejectionFilter.TOOL_ERASER;
    static final int TOOL_PALM = PalmRejectionFilter.TOOL_PALM;

    // InputDevice source bitmasks (inlined to keep this class JDK-only)
    static final int SOURCE_TOUCHSCREEN = 0x00001002;
    static final int SOURCE_MOUSE = 0x00002002;
    static final int SOURCE_STYLUS = 0x00004002;

    private static final float[] HID_SCALES = {
        255f, 511f, 1023f, 2047f, 4095f, 8191f, 16383f, 32767f, 65535f
    };

    private static final class DeviceState {
        boolean promotedAsStylus;
        float observedMaxPressure;
    }

    static final class DiagSnapshot {
        int action = -1;
        int toolType = TOOL_UNKNOWN;
        int promotedToolType = TOOL_UNKNOWN;
        int source;
        int deviceId = -1;
        String deviceName = "";
        boolean external;
        boolean supportsStylus;
        boolean hasPressureRange;
        float rangeMin;
        float rangeMax = 1f;
        float rawPressure;
        float axisPressure;
        float normalizedPressure;
        float touchMajor;
        float size;
        float tilt;
        int pointerCount;
        boolean convertSetting;
        int eventCount;
    }

    private final Map<Integer, DeviceState> devices = new HashMap<>();
    private final Set<Integer> activePromotedPointers = new HashSet<>();
    private final DiagSnapshot diag = new DiagSnapshot();
    private volatile boolean convertPressureTouchToStylus;

    void setConvertPressureTouchToStylus(boolean enabled) {
        this.convertPressureTouchToStylus = enabled;
    }

    boolean isConvertPressureTouchToStylus() {
        return convertPressureTouchToStylus;
    }

    /** Picks the most informative raw pressure reading from MotionEvent#getPressure vs AXIS_PRESSURE. */
    static float selectRawPressure(float getPressureVal, float axisPressureVal) {
        boolean pFinite = Float.isFinite(getPressureVal);
        boolean aFinite = Float.isFinite(axisPressureVal);
        if (!pFinite) return aFinite ? axisPressureVal : 0f;
        if (!aFinite) return getPressureVal;
        boolean pFlat = getPressureVal <= 0.0005f || Math.abs(getPressureVal - 1f) <= 0.0005f;
        boolean aAnalog = axisPressureVal > 0.0005f && Math.abs(axisPressureVal - 1f) > 0.0005f;
        if (pFlat && (aAnalog || axisPressureVal > 1.01f)) {
            return axisPressureVal;
        }
        return getPressureVal;
    }

    static boolean isAnalogPressure(float normalizedPressure) {
        return Float.isFinite(normalizedPressure)
            && normalizedPressure > 0.0005f
            && normalizedPressure < 0.9995f
            && Math.abs(normalizedPressure - 0.5f) > 0.0005f;
    }

    static float clamp01(float value) {
        if (!Float.isFinite(value) || value <= 0f) return 0f;
        return value >= 1f ? 1f : value;
    }

    static float hidScaleFor(float maxObserved) {
        for (float scale : HID_SCALES) {
            if (maxObserved <= scale + 0.5f) return scale;
        }
        return maxObserved;
    }

    synchronized float normalizePressure(int deviceId, float rawPressure, boolean hasRange, float rangeMin, float rangeMax) {
        if (!Float.isFinite(rawPressure) || rawPressure <= 0f) return 0f;
        if (hasRange && Float.isFinite(rangeMax) && Float.isFinite(rangeMin) && rangeMax > 1.01f && rangeMax > rangeMin) {
            return clamp01((rawPressure - rangeMin) / (rangeMax - rangeMin));
        }
        if (rawPressure > 16.0f) {
            DeviceState state = deviceState(deviceId);
            if (rawPressure > state.observedMaxPressure) state.observedMaxPressure = rawPressure;
            float divisor = hidScaleFor(state.observedMaxPressure);
            return clamp01(rawPressure / divisor);
        }
        return clamp01(rawPressure);
    }

    synchronized void markPointerPromoted(int pointerId) {
        activePromotedPointers.add(pointerId);
    }

    synchronized boolean isPointerPromoted(int pointerId) {
        return activePromotedPointers.contains(pointerId);
    }

    synchronized void clearPointerPromoted(int pointerId) {
        activePromotedPointers.remove(pointerId);
    }

    synchronized void clearAllPromotedPointers() {
        activePromotedPointers.clear();
    }

    /**
     * Decides the effective tool type for a pointer. Returns {@link #TOOL_STYLUS} when an external
     * pen display or pressure-sensitive touch pen should be promoted so WebView delivers
     * {@code pointerType === "pen"} with intact pressure.
     */
    synchronized int resolveToolType(
        int deviceId,
        int toolType,
        int source,
        boolean isExternal,
        boolean supportsStylus,
        boolean hasPressureRange,
        float rangeMin,
        float rangeMax,
        float rawPressure,
        float normalizedPressure,
        float touchMajor,
        int pointerCount
    ) {
        if (toolType == TOOL_STYLUS || toolType == TOOL_ERASER || toolType == TOOL_PALM) {
            return toolType;
        }
        if (toolType != TOOL_FINGER && toolType != TOOL_MOUSE && toolType != TOOL_UNKNOWN) {
            return toolType;
        }

        DeviceState state = deviceState(deviceId);
        boolean sourceHasStylus = (source & SOURCE_STYLUS) == SOURCE_STYLUS;
        boolean analog = isAnalogPressure(normalizedPressure) || rawPressure > 16.0f;
        boolean validPressureRange = hasPressureRange && rangeMax > rangeMin;

        // 1. Hardware or source explicitly declares stylus capability (always safe).
        if (sourceHasStylus || supportsStylus) {
            state.promotedAsStylus = true;
            return TOOL_STYLUS;
        }

        // 2. External USB pen display downgraded to MOUSE or FINGER by Android / DeX.
        if (isExternal) {
            if (toolType == TOOL_MOUSE && (validPressureRange || analog || state.promotedAsStylus)) {
                state.promotedAsStylus = true;
                return TOOL_STYLUS;
            }
            if ((toolType == TOOL_FINGER || toolType == TOOL_UNKNOWN) && pointerCount <= 1
                && (analog || state.promotedAsStylus || (validPressureRange && touchMajor <= 0.01f))) {
                state.promotedAsStylus = true;
                return TOOL_STYLUS;
            }
        }

        // 3. Explicit user toggle: "Convert pressure-sensitive touch input to stylus".
        //    Handles DeX / virtual display setups where isExternal() is hidden as false.
        //    Multi-touch (pointerCount > 1) stays TOOL_FINGER so pinch/undo/redo keep working.
        if (convertPressureTouchToStylus && pointerCount <= 1) {
            if (analog) {
                state.promotedAsStylus = true;
                return TOOL_STYLUS;
            }
            if (toolType == TOOL_MOUSE && (validPressureRange || state.promotedAsStylus)) {
                state.promotedAsStylus = true;
                return TOOL_STYLUS;
            }
            if (state.promotedAsStylus && (touchMajor <= 0.01f || validPressureRange)) {
                return TOOL_STYLUS;
            }
            if (validPressureRange && touchMajor <= 0.01f) {
                return TOOL_STYLUS;
            }
        }

        return toolType;
    }

    /** Adjusts the MotionEvent source bitmask when a pointer is promoted to TOOL_STYLUS. */
    static int promotedSource(int originalSource, int originalToolType) {
        int out = originalSource | SOURCE_STYLUS;
        if (originalToolType == TOOL_MOUSE || (originalSource & SOURCE_MOUSE) == SOURCE_MOUSE) {
            out = (out & ~(SOURCE_MOUSE & ~0xFF)) | SOURCE_TOUCHSCREEN | SOURCE_STYLUS;
        }
        return out;
    }

    synchronized void recordDiag(
        int action,
        int toolType,
        int promotedToolType,
        int source,
        int deviceId,
        String deviceName,
        boolean isExternal,
        boolean supportsStylus,
        boolean hasPressureRange,
        float rangeMin,
        float rangeMax,
        float rawPressure,
        float axisPressure,
        float normalizedPressure,
        float touchMajor,
        float size,
        float tilt,
        int pointerCount
    ) {
        diag.action = action;
        diag.toolType = toolType;
        diag.promotedToolType = promotedToolType;
        diag.source = source;
        diag.deviceId = deviceId;
        diag.deviceName = deviceName == null ? "" : deviceName;
        diag.external = isExternal;
        diag.supportsStylus = supportsStylus;
        diag.hasPressureRange = hasPressureRange;
        diag.rangeMin = rangeMin;
        diag.rangeMax = rangeMax;
        diag.rawPressure = rawPressure;
        diag.axisPressure = axisPressure;
        diag.normalizedPressure = normalizedPressure;
        diag.touchMajor = touchMajor;
        diag.size = size;
        diag.tilt = tilt;
        diag.pointerCount = pointerCount;
        diag.convertSetting = convertPressureTouchToStylus;
        diag.eventCount++;
    }

    synchronized String toDiagJson(String devicesJsonArray) {
        StringBuilder sb = new StringBuilder(384);
        sb.append('{');
        sb.append("\"action\":").append(diag.action);
        sb.append(",\"toolType\":").append(diag.toolType);
        sb.append(",\"promotedToolType\":").append(diag.promotedToolType);
        sb.append(",\"source\":").append(diag.source);
        sb.append(",\"deviceId\":").append(diag.deviceId);
        sb.append(",\"deviceName\":").append(NativeEvents.quote(diag.deviceName));
        sb.append(",\"external\":").append(diag.external);
        sb.append(",\"supportsStylus\":").append(diag.supportsStylus);
        sb.append(",\"hasPressureRange\":").append(diag.hasPressureRange);
        sb.append(",\"rangeMin\":").append(fmt(diag.rangeMin));
        sb.append(",\"rangeMax\":").append(fmt(diag.rangeMax));
        sb.append(",\"rawPressure\":").append(fmt(diag.rawPressure));
        sb.append(",\"axisPressure\":").append(fmt(diag.axisPressure));
        sb.append(",\"normalizedPressure\":").append(fmt(diag.normalizedPressure));
        sb.append(",\"touchMajor\":").append(fmt(diag.touchMajor));
        sb.append(",\"size\":").append(fmt(diag.size));
        sb.append(",\"tilt\":").append(fmt(diag.tilt));
        sb.append(",\"pointerCount\":").append(diag.pointerCount);
        sb.append(",\"convertSetting\":").append(convertPressureTouchToStylus);
        sb.append(",\"eventCount\":").append(diag.eventCount);
        sb.append(",\"devices\":").append(devicesJsonArray == null ? "[]" : devicesJsonArray);
        sb.append('}');
        return sb.toString();
    }

    private DeviceState deviceState(int deviceId) {
        DeviceState state = devices.get(deviceId);
        if (state == null) {
            state = new DeviceState();
            devices.put(deviceId, state);
        }
        return state;
    }

    private static String fmt(float v) {
        if (!Float.isFinite(v)) return "0";
        return String.format(Locale.ROOT, "%.4f", v);
    }
}
