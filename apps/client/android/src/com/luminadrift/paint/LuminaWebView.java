package com.luminadrift.paint;

import android.content.Context;
import android.view.MotionEvent;
import android.webkit.WebView;
import java.util.List;

/**
 * WebView with native palm rejection. Touch streams are filtered by
 * {@link PalmRejectionFilter}: TOOL_TYPE_PALM pointers and large single-finger
 * contacts shortly after stylus activity never reach the page, while stylus input
 * and 2/3/4-finger gestures pass through. When a pointer is withheld the remaining
 * pointers are re-packed into a new MotionEvent that keeps every historical
 * (coalesced) sample, so high-rate stylus input stays intact.
 */
final class LuminaWebView extends WebView {
    /** MotionEvent.FLAG_CANCELED (API 33); inlined so older platforms simply never set it. */
    private static final int FLAG_CANCELED = 0x20;
    private static final float LARGE_CONTACT_DP = 38f;

    private final PalmRejectionFilter filter;
    private int[] ids = new int[10];
    private int[] tools = new int[10];
    private float[] majors = new float[10];

    LuminaWebView(Context context) {
        super(context);
        float density = context.getResources().getDisplayMetrics().density;
        filter = new PalmRejectionFilter(LARGE_CONTACT_DP * density);
    }

    @Override public boolean dispatchGenericMotionEvent(MotionEvent event) {
        // Hovering pen (ACTION_HOVER_*) arms the stylus window before it touches the glass.
        int count = event.getPointerCount();
        for (int i = 0; i < count; i++) {
            if (PalmRejectionFilter.isStylusTool(event.getToolType(i))) {
                filter.noteStylus(event.getEventTime());
                break;
            }
        }
        return super.dispatchGenericMotionEvent(event);
    }

    @Override public boolean dispatchTouchEvent(MotionEvent event) {
        int count = event.getPointerCount();
        if (count > ids.length) {
            ids = new int[count];
            tools = new int[count];
            majors = new float[count];
        }
        for (int i = 0; i < count; i++) {
            ids[i] = event.getPointerId(i);
            tools[i] = event.getToolType(i);
            majors[i] = event.getTouchMajor(i);
        }
        List<PalmRejectionFilter.Emit> plan = filter.onEvent(event.getActionMasked(), event.getActionIndex(), count,
            ids, tools, majors, event.getEventTime(), (event.getFlags() & FLAG_CANCELED) != 0);
        if (plan == PalmRejectionFilter.PASS) return super.dispatchTouchEvent(event);
        for (PalmRejectionFilter.Emit emit : plan) {
            MotionEvent rebuilt = rebuild(event, emit);
            if (rebuilt == null) continue;
            try {
                super.dispatchTouchEvent(rebuilt);
            } finally {
                rebuilt.recycle();
            }
        }
        return true;
    }

    private static MotionEvent rebuild(MotionEvent source, PalmRejectionFilter.Emit emit) {
        int n = emit.pointerIds.length;
        if (n == 0) return null;
        int[] indices = new int[n];
        for (int i = 0; i < n; i++) {
            indices[i] = source.findPointerIndex(emit.pointerIds[i]);
            if (indices[i] < 0) return null;
        }
        MotionEvent.PointerProperties[] properties = new MotionEvent.PointerProperties[n];
        for (int i = 0; i < n; i++) {
            properties[i] = new MotionEvent.PointerProperties();
            source.getPointerProperties(indices[i], properties[i]);
        }
        int action = emit.action;
        if (action == PalmRejectionFilter.ACTION_POINTER_DOWN || action == PalmRejectionFilter.ACTION_POINTER_UP) {
            action |= emit.actionIndex() << MotionEvent.ACTION_POINTER_INDEX_SHIFT;
        }
        int history = emit.action == PalmRejectionFilter.ACTION_MOVE ? source.getHistorySize() : 0;
        MotionEvent out = MotionEvent.obtain(source.getDownTime(),
            history > 0 ? source.getHistoricalEventTime(0) : source.getEventTime(),
            action, n, properties, coords(source, indices, history > 0 ? 0 : -1),
            source.getMetaState(), source.getButtonState(), source.getXPrecision(), source.getYPrecision(),
            source.getDeviceId(), source.getEdgeFlags(), source.getSource(), source.getFlags());
        for (int h = 1; h < history; h++) {
            out.addBatch(source.getHistoricalEventTime(h), coords(source, indices, h), source.getMetaState());
        }
        if (history > 0) out.addBatch(source.getEventTime(), coords(source, indices, -1), source.getMetaState());
        return out;
    }

    /** Pointer coordinates of the given indices at a historical sample (or the current one when {@code h < 0}). */
    private static MotionEvent.PointerCoords[] coords(MotionEvent source, int[] indices, int h) {
        MotionEvent.PointerCoords[] out = new MotionEvent.PointerCoords[indices.length];
        for (int i = 0; i < indices.length; i++) {
            out[i] = new MotionEvent.PointerCoords();
            if (h < 0) source.getPointerCoords(indices[i], out[i]);
            else source.getHistoricalPointerCoords(indices[i], h, out[i]);
        }
        return out;
    }
}
