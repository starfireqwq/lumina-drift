package com.luminadrift.paint;

import android.content.Context;
import android.os.Build;
import android.util.DisplayMetrics;
import android.view.Display;
import android.view.InputDevice;
import android.view.MotionEvent;
import android.webkit.WebView;
import java.util.List;
import java.util.Locale;

/**
 * WebView with native palm rejection and external stylus / pressure-touch normalization.
 *
 * Touch streams are first inspected by {@link StylusInputNormalizer} so external USB pen displays
 * (e.g. under Android desktop modes where Android downgrades the pen to {@code TOOL_TYPE_FINGER}
 * or {@code TOOL_TYPE_MOUSE}, or emits unnormalized pressure ranges > 1.0) are normalized and
 * promoted to {@code TOOL_TYPE_STYLUS} with every historical (coalesced) sample intact before
 * Chromium WebView translates them into DOM {@code PointerEvent}s.
 *
 * Streams are then filtered by {@link PalmRejectionFilter} so {@code TOOL_TYPE_PALM} pointers and
 * large single-finger contacts shortly after stylus activity never reach the page, while stylus
 * input and 2/3/4-finger gestures pass through cleanly.
 */
final class LuminaWebView extends WebView {
    /** MotionEvent.FLAG_CANCELED (API 33); inlined so older platforms simply never set it. */
    private static final int FLAG_CANCELED = 0x20;
    private static final float LARGE_CONTACT_DP = 38f;

    private final PalmRejectionFilter filter;
    private final StylusInputNormalizer normalizer = new StylusInputNormalizer();
    private DialListener dialListener;
    private StylusProListener stylusProListener;
    private volatile float parallaxGlassOffsetMm = 0f;
    private float smoothedBarrelDeg = 0f;
    private float lastEmittedBarrelDeg = -999f;
    private final float xdpi;
    private final float ydpi;
    private int[] ids = new int[10];

    interface DialListener {
        boolean onDialEvent(String axis, float delta, String deviceName, boolean external);
    }

    interface StylusProListener {
        boolean onStylusMotion(MotionEvent event);
        void onStylusSampleForInk(int actionMasked, float x, float y, long eventTimeMs);
        void onBarrelRotation(float twistDeg, float tiltRad, float orientationRad);
    }

    void setDialListener(DialListener listener) {
        this.dialListener = listener;
    }

    void setStylusProListener(StylusProListener listener) {
        this.stylusProListener = listener;
    }

    void setParallaxGlassOffsetMm(float offsetMm) {
        if (Float.isFinite(offsetMm)) {
            this.parallaxGlassOffsetMm = Math.max(-4.0f, Math.min(4.0f, offsetMm));
        }
    }

    float getParallaxGlassOffsetMm() {
        return this.parallaxGlassOffsetMm;
    }
    private int[] tools = new int[10];
    private int[] effectiveTools = new int[10];
    private float[] majors = new float[10];

    LuminaWebView(Context context) {
        super(context);
        DisplayMetrics dm = context.getResources().getDisplayMetrics();
        filter = new PalmRejectionFilter(LARGE_CONTACT_DP * dm.density);
        xdpi = dm.xdpi > 40f ? dm.xdpi : 264f;
        ydpi = dm.ydpi > 40f ? dm.ydpi : 264f;
    }

    private int currentSurfaceRotation() {
        try {
            Display d = getDisplay();
            if (d != null) return d.getRotation();
        } catch (Throwable ignored) {
            // fallback to ROTATION_0
        }
        return StylusParallaxKalman.ROTATION_0;
    }

    void setConvertPressureTouchToStylus(boolean enabled) {
        normalizer.setConvertPressureTouchToStylus(enabled);
    }

    boolean isConvertPressureTouchToStylus() {
        return normalizer.isConvertPressureTouchToStylus();
    }

    String getInputDiagJson() {
        return normalizer.toDiagJson(buildInputDevicesJson());
    }

    private static InputDevice resolveDevice(MotionEvent event) {
        InputDevice device = event.getDevice();
        if (device == null) {
            int id = event.getDeviceId();
            if (id >= 0) device = InputDevice.getDevice(id);
        }
        return device;
    }

    private static boolean isExternalDevice(InputDevice device) {
        if (device == null) return false;
        if (Build.VERSION.SDK_INT >= 29) {
            return device.isExternal();
        }
        return false;
    }

    private static InputDevice.MotionRange pressureRange(InputDevice device, int source) {
        if (device == null) return null;
        InputDevice.MotionRange range = device.getMotionRange(MotionEvent.AXIS_PRESSURE, source);
        if (range == null) range = device.getMotionRange(MotionEvent.AXIS_PRESSURE);
        return range;
    }

    private static String buildInputDevicesJson() {
        StringBuilder sb = new StringBuilder(256);
        sb.append('[');
        int written = 0;
        try {
            int[] deviceIds = InputDevice.getDeviceIds();
            if (deviceIds != null) {
                for (int id : deviceIds) {
                    if (written >= 12) break;
                    InputDevice dev = InputDevice.getDevice(id);
                    if (dev == null) continue;
                    int sources = dev.getSources();
                    boolean external = isExternalDevice(dev);
                    boolean stylus = (sources & InputDevice.SOURCE_STYLUS) == InputDevice.SOURCE_STYLUS;
                    InputDevice.MotionRange pr = dev.getMotionRange(MotionEvent.AXIS_PRESSURE);
                    if (!external && !stylus && pr == null) continue;
                    if (written > 0) sb.append(',');
                    sb.append("{\"id\":").append(id);
                    sb.append(",\"name\":").append(NativeEvents.quote(dev.getName()));
                    sb.append(",\"external\":").append(external);
                    sb.append(",\"sources\":").append(sources);
                    sb.append(",\"stylus\":").append(stylus);
                    sb.append(",\"hasPressure\":").append(pr != null);
                    if (pr != null) {
                        sb.append(",\"min\":").append(String.format(Locale.ROOT, "%.4f", pr.getMin()));
                        sb.append(",\"max\":").append(String.format(Locale.ROOT, "%.4f", pr.getMax()));
                    }
                    sb.append('}');
                    written++;
                }
            }
        } catch (Exception ignored) {
            // Keep diagnostics non-fatal on restricted ROMs.
        }
        sb.append(']');
        return sb.toString();
    }

    private void ensureBuffers(int count) {
        if (count > ids.length) {
            ids = new int[count];
            tools = new int[count];
            effectiveTools = new int[count];
            majors = new float[count];
        }
    }

    @Override public boolean dispatchGenericMotionEvent(MotionEvent event) {
        int count = event.getPointerCount();
        if (count <= 0) return super.dispatchGenericMotionEvent(event);
        ensureBuffers(count);

        int source = event.getSource();
        int deviceId = event.getDeviceId();
        InputDevice device = resolveDevice(event);
        boolean external = isExternalDevice(device);
        boolean supportsStylus = device != null && ((device.getSources() & InputDevice.SOURCE_STYLUS) == InputDevice.SOURCE_STYLUS);
        InputDevice.MotionRange pr = pressureRange(device, source);
        boolean hasRange = pr != null;
        float rangeMin = hasRange ? pr.getMin() : 0f;
        float rangeMax = hasRange ? pr.getMax() : 1f;

        boolean anyPromoted = false;
        boolean anyStylus = false;
        int diagIdx = Math.max(0, Math.min(count - 1, event.getActionIndex()));

        for (int i = 0; i < count; i++) {
            int rawTool = event.getToolType(i);
            float pVal = event.getPressure(i);
            float axisP = event.getAxisValue(MotionEvent.AXIS_PRESSURE, i);
            float rawP = StylusInputNormalizer.selectRawPressure(pVal, axisP);
            float normP = normalizer.normalizePressure(deviceId, rawP, hasRange, rangeMin, rangeMax);
            float major = event.getTouchMajor(i);
            int effTool = normalizer.resolveToolType(
                deviceId, rawTool, source, external, supportsStylus, hasRange, rangeMin, rangeMax,
                rawP, normP, major, count
            );
            tools[i] = rawTool;
            effectiveTools[i] = effTool;
            if (effTool != rawTool) anyPromoted = true;
            if (PalmRejectionFilter.isStylusTool(effTool)) anyStylus = true;
            if (i == diagIdx) {
                normalizer.recordDiag(
                    event.getActionMasked(), rawTool, effTool, source, deviceId,
                    device != null ? device.getName() : "", external, supportsStylus,
                    hasRange, rangeMin, rangeMax, pVal, axisP, normP, major,
                    event.getSize(i), event.getAxisValue(MotionEvent.AXIS_TILT, i), count
                );
            }
        }

        // Hovering pen (ACTION_HOVER_*) arms the stylus window before it touches the glass.
        if (anyStylus) filter.noteStylus(event.getEventTime());
        StylusProListener pro = this.stylusProListener;
        if (pro != null && (anyStylus || VendorStylusBridge.isStylusSource(source))) {
            pro.onStylusMotion(event);
        }

        // Forward external dial / scroll wheel axes to the express-key handler when active.
        DialListener listener = this.dialListener;
        if (listener != null) {
            int act = event.getActionMasked();
            if (act == MotionEvent.ACTION_SCROLL || (external && act == MotionEvent.ACTION_MOVE)) {
                String devName = device != null ? device.getName() : "";
                float vscroll = event.getAxisValue(MotionEvent.AXIS_VSCROLL);
                if (Math.abs(vscroll) > 0.01f && listener.onDialEvent("vscroll", vscroll, devName, external)) return true;
                float hscroll = event.getAxisValue(MotionEvent.AXIS_HSCROLL);
                if (Math.abs(hscroll) > 0.01f && listener.onDialEvent("hscroll", hscroll, devName, external)) return true;
                float scroll = event.getAxisValue(MotionEvent.AXIS_SCROLL);
                if (Math.abs(scroll) > 0.01f && listener.onDialEvent("scroll", scroll, devName, external)) return true;
                float wheel = event.getAxisValue(MotionEvent.AXIS_WHEEL);
                if (Math.abs(wheel) > 0.01f && listener.onDialEvent("wheel", wheel, devName, external)) return true;
                float g1 = event.getAxisValue(MotionEvent.AXIS_GENERIC_1);
                if (Math.abs(g1) > 0.01f && listener.onDialEvent("g1", g1, devName, external)) return true;
                float g2 = event.getAxisValue(MotionEvent.AXIS_GENERIC_2);
                if (Math.abs(g2) > 0.01f && listener.onDialEvent("g2", g2, devName, external)) return true;
            }
        }

        int action = event.getActionMasked();
        boolean isHover = action == MotionEvent.ACTION_HOVER_ENTER
            || action == MotionEvent.ACTION_HOVER_MOVE
            || action == MotionEvent.ACTION_HOVER_EXIT;
        if (!anyPromoted || !isHover) return super.dispatchGenericMotionEvent(event);

        MotionEvent rebuilt = rebuildAll(event, effectiveTools, deviceId, hasRange, rangeMin, rangeMax, true, tools[diagIdx]);
        if (rebuilt == null) return super.dispatchGenericMotionEvent(event);
        try {
            return super.dispatchGenericMotionEvent(rebuilt);
        } finally {
            rebuilt.recycle();
        }
    }

    @Override public boolean dispatchTouchEvent(MotionEvent event) {
        int count = event.getPointerCount();
        if (count <= 0) return super.dispatchTouchEvent(event);
        ensureBuffers(count);

        int source = event.getSource();
        int deviceId = event.getDeviceId();
        InputDevice device = resolveDevice(event);
        boolean external = isExternalDevice(device);
        boolean supportsStylus = device != null && ((device.getSources() & InputDevice.SOURCE_STYLUS) == InputDevice.SOURCE_STYLUS);
        InputDevice.MotionRange pr = pressureRange(device, source);
        boolean hasRange = pr != null;
        float rangeMin = hasRange ? pr.getMin() : 0f;
        float rangeMax = hasRange ? pr.getMax() : 1f;

        int actionMasked = event.getActionMasked();
        int actionIndex = event.getActionIndex();
        boolean anyPromoted = false;
        boolean anyPressureRewritten = (hasRange && rangeMax > 1.01f);
        int diagIdx = Math.max(0, Math.min(count - 1, actionIndex));

        for (int i = 0; i < count; i++) {
            int pointerId = event.getPointerId(i);
            ids[i] = pointerId;
            int rawTool = event.getToolType(i);
            float major = event.getTouchMajor(i);
            float pVal = event.getPressure(i);
            float axisP = event.getAxisValue(MotionEvent.AXIS_PRESSURE, i);
            float rawP = StylusInputNormalizer.selectRawPressure(pVal, axisP);
            float normP = normalizer.normalizePressure(deviceId, rawP, hasRange, rangeMin, rangeMax);
            int effTool;
            if (normalizer.isPointerPromoted(pointerId)) {
                // Keep toolType locked to TOOL_STYLUS for the entire stroke so fast moves never
                // flip mid-stroke and trigger pointercancel.
                effTool = StylusInputNormalizer.TOOL_STYLUS;
            } else {
                effTool = normalizer.resolveToolType(
                    deviceId, rawTool, source, external, supportsStylus, hasRange, rangeMin, rangeMax,
                    rawP, normP, major, count
                );
                if (effTool != rawTool && effTool == StylusInputNormalizer.TOOL_STYLUS
                    && (actionMasked == MotionEvent.ACTION_DOWN
                        || actionMasked == MotionEvent.ACTION_POINTER_DOWN
                        || actionMasked == MotionEvent.ACTION_MOVE)) {
                    normalizer.markPointerPromoted(pointerId);
                }
            }
            tools[i] = rawTool;
            effectiveTools[i] = effTool;
            majors[i] = major;
            if (effTool != rawTool) anyPromoted = true;
            if (rawP > 16.0f || Math.abs(normP - pVal) > 0.0005f) anyPressureRewritten = true;
            if (i == diagIdx) {
                normalizer.recordDiag(
                    actionMasked, rawTool, effTool, source, deviceId,
                    device != null ? device.getName() : "", external, supportsStylus,
                    hasRange, rangeMin, rangeMax, pVal, axisP, normP, major,
                    event.getSize(i), event.getAxisValue(MotionEvent.AXIS_TILT, i), count
                );
            }
        }

        if (actionMasked == MotionEvent.ACTION_UP || actionMasked == MotionEvent.ACTION_CANCEL) {
            normalizer.clearAllPromotedPointers();
        } else if (actionMasked == MotionEvent.ACTION_POINTER_UP && actionIndex >= 0 && actionIndex < count) {
            normalizer.clearPointerPromoted(ids[actionIndex]);
        }

        if (anyPromoted) filter.noteStylus(event.getEventTime());

        boolean anyParallax = Math.abs(parallaxGlassOffsetMm) >= 0.01f
            && effectiveTools[diagIdx] == StylusInputNormalizer.TOOL_STYLUS;
        StylusProListener pro = this.stylusProListener;
        boolean stylusTool = PalmRejectionFilter.isStylusTool(effectiveTools[diagIdx]);
        if (pro != null && (stylusTool || VendorStylusBridge.isStylusSource(source))) {
            boolean buttonsHeld = pro.onStylusMotion(event);
            if (effectiveTools[diagIdx] == StylusInputNormalizer.TOOL_STYLUS) {
                float sampleX = event.getX(diagIdx);
                float sampleY = event.getY(diagIdx);
                float tiltRad = event.getAxisValue(MotionEvent.AXIS_TILT, diagIdx);
                float orientRad = event.getAxisValue(MotionEvent.AXIS_ORIENTATION, diagIdx);
                if (anyParallax) {
                    StylusParallaxKalman.Point2F off = StylusParallaxKalman.computeParallaxOffset(
                        tiltRad, orientRad, currentSurfaceRotation(), xdpi, ydpi, parallaxGlassOffsetMm
                    );
                    sampleX += off.x;
                    sampleY += off.y;
                }
                if (!buttonsHeld && (event.getButtonState() & StylusVendorProtocol.STYLUS_BUTTON_MASK) == 0) {
                    pro.onStylusSampleForInk(actionMasked, sampleX, sampleY, event.getEventTime());
                }
                // Barrel rotation: prefer AXIS_GENERIC_1 (32) when reported by active stylus, else orientation
                float rawTwist = event.getAxisValue(MotionEvent.AXIS_GENERIC_1, diagIdx);
                if (Math.abs(rawTwist) > 0.0001f) {
                    float deg = StylusParallaxKalman.normalizeBarrelRotationDeg(rawTwist, Math.abs(rawTwist) <= 6.3f);
                    smoothedBarrelDeg = StylusParallaxKalman.smoothBarrelRotationDeg(smoothedBarrelDeg, deg, 0.45f);
                    if (Math.abs(smoothedBarrelDeg - lastEmittedBarrelDeg) >= 1.5f) {
                        lastEmittedBarrelDeg = smoothedBarrelDeg;
                        pro.onBarrelRotation(smoothedBarrelDeg, tiltRad, orientRad);
                    }
                }
            }
        }

        List<PalmRejectionFilter.Emit> plan = filter.onEvent(event.getActionMasked(), event.getActionIndex(), count,
            ids, effectiveTools, majors, event.getEventTime(), (event.getFlags() & FLAG_CANCELED) != 0);
        if (plan == PalmRejectionFilter.PASS) {
            if (!anyPromoted && !anyPressureRewritten && !anyParallax) return super.dispatchTouchEvent(event);
            MotionEvent rebuilt = rebuildAll(
                event, effectiveTools, deviceId, hasRange, rangeMin, rangeMax, anyPromoted, tools[diagIdx]
            );
            if (rebuilt == null) return super.dispatchTouchEvent(event);
            try {
                return super.dispatchTouchEvent(rebuilt);
            } finally {
                rebuilt.recycle();
            }
        }
        for (PalmRejectionFilter.Emit emit : plan) {
            MotionEvent rebuilt = rebuildEmit(
                event, emit, effectiveTools, deviceId, hasRange, rangeMin, rangeMax, anyPromoted, tools[diagIdx]
            );
            if (rebuilt == null) continue;
            try {
                super.dispatchTouchEvent(rebuilt);
            } finally {
                rebuilt.recycle();
            }
        }
        return true;
    }

    private MotionEvent rebuildAll(
        MotionEvent source,
        int[] effTools,
        int deviceId,
        boolean hasRange,
        float rangeMin,
        float rangeMax,
        boolean promoted,
        int originalToolType
    ) {
        int n = source.getPointerCount();
        if (n <= 0) return null;
        int[] indices = new int[n];
        for (int i = 0; i < n; i++) indices[i] = i;
        return rebuildWithIndices(
            source, source.getAction(), indices, effTools, deviceId, hasRange, rangeMin, rangeMax, promoted, originalToolType
        );
    }

    private MotionEvent rebuildEmit(
        MotionEvent source,
        PalmRejectionFilter.Emit emit,
        int[] effTools,
        int deviceId,
        boolean hasRange,
        float rangeMin,
        float rangeMax,
        boolean promoted,
        int originalToolType
    ) {
        int n = emit.pointerIds.length;
        if (n == 0) return null;
        int[] indices = new int[n];
        for (int i = 0; i < n; i++) {
            indices[i] = source.findPointerIndex(emit.pointerIds[i]);
            if (indices[i] < 0) return null;
        }
        int action = emit.action;
        if (action == PalmRejectionFilter.ACTION_POINTER_DOWN || action == PalmRejectionFilter.ACTION_POINTER_UP) {
            action |= emit.actionIndex() << MotionEvent.ACTION_POINTER_INDEX_SHIFT;
        }
        return rebuildWithIndices(
            source, action, indices, effTools, deviceId, hasRange, rangeMin, rangeMax, promoted, originalToolType
        );
    }

    private MotionEvent rebuildWithIndices(
        MotionEvent source,
        int action,
        int[] indices,
        int[] effTools,
        int deviceId,
        boolean hasRange,
        float rangeMin,
        float rangeMax,
        boolean promoted,
        int originalToolType
    ) {
        int n = indices.length;
        MotionEvent.PointerProperties[] properties = new MotionEvent.PointerProperties[n];
        for (int i = 0; i < n; i++) {
            properties[i] = new MotionEvent.PointerProperties();
            source.getPointerProperties(indices[i], properties[i]);
            if (indices[i] < effTools.length) {
                properties[i].toolType = effTools[indices[i]];
            }
        }
        int masked = action & MotionEvent.ACTION_MASK;
        int history = (masked == MotionEvent.ACTION_MOVE || masked == MotionEvent.ACTION_HOVER_MOVE)
            ? source.getHistorySize() : 0;
        int outSource = promoted
            ? StylusInputNormalizer.promotedSource(source.getSource(), originalToolType)
            : source.getSource();
        long prevTime = history > 0 ? source.getHistoricalEventTime(0) : source.getEventTime();
        MotionEvent out = MotionEvent.obtain(source.getDownTime(),
            prevTime,
            action, n, properties,
            coords(source, indices, history > 0 ? 0 : -1, deviceId, hasRange, rangeMin, rangeMax),
            source.getMetaState(), source.getButtonState(), source.getXPrecision(), source.getYPrecision(),
            deviceId, source.getEdgeFlags(), outSource, source.getFlags());
        for (int h = 1; h < history; h++) {
            long ht = Math.max(prevTime, source.getHistoricalEventTime(h));
            prevTime = ht;
            out.addBatch(
                ht,
                coords(source, indices, h, deviceId, hasRange, rangeMin, rangeMax),
                source.getMetaState()
            );
        }
        if (history > 0) {
            long ct = Math.max(prevTime, source.getEventTime());
            out.addBatch(
                ct,
                coords(source, indices, -1, deviceId, hasRange, rangeMin, rangeMax),
                source.getMetaState()
            );
        }
        return out;
    }

    /** Pointer coordinates of the given indices at a historical sample (or the current one when {@code h < 0}). */
    private MotionEvent.PointerCoords[] coords(
        MotionEvent source,
        int[] indices,
        int h,
        int deviceId,
        boolean hasRange,
        float rangeMin,
        float rangeMax
    ) {
        MotionEvent.PointerCoords[] out = new MotionEvent.PointerCoords[indices.length];
        for (int i = 0; i < indices.length; i++) {
            out[i] = new MotionEvent.PointerCoords();
            int idx = indices[i];
            float pVal;
            float axisP;
            if (h < 0) {
                source.getPointerCoords(idx, out[i]);
                pVal = source.getPressure(idx);
                axisP = source.getAxisValue(MotionEvent.AXIS_PRESSURE, idx);
            } else {
                source.getHistoricalPointerCoords(idx, h, out[i]);
                pVal = source.getHistoricalPressure(idx, h);
                axisP = source.getHistoricalAxisValue(MotionEvent.AXIS_PRESSURE, idx, h);
            }
            float rawP = StylusInputNormalizer.selectRawPressure(pVal, axisP);
            float normP = normalizer.normalizePressure(deviceId, rawP, hasRange, rangeMin, rangeMax);
            out[i].pressure = normP;
            out[i].setAxisValue(MotionEvent.AXIS_PRESSURE, normP);
            if (Math.abs(parallaxGlassOffsetMm) >= 0.01f
                && idx < effectiveTools.length
                && effectiveTools[idx] == StylusInputNormalizer.TOOL_STYLUS) {
                float tilt = out[i].getAxisValue(MotionEvent.AXIS_TILT);
                float orient = out[i].getAxisValue(MotionEvent.AXIS_ORIENTATION);
                StylusParallaxKalman.Point2F off = StylusParallaxKalman.computeParallaxOffset(
                    tilt, orient, currentSurfaceRotation(), xdpi, ydpi, parallaxGlassOffsetMm
                );
                out[i].x += off.x;
                out[i].y += off.y;
            }
        }
        return out;
    }
}
