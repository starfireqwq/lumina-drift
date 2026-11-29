package com.luminadrift.paint;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/**
 * Native palm rejection state machine used by {@link LuminaWebView}. It works on
 * primitive pointer data so it can be unit-tested on a plain JDK.
 *
 * Rules:
 * - pointers reported as {@code TOOL_TYPE_PALM} never reach the WebView;
 * - a finger whose contact is larger than {@code largeContactPx} within
 *   {@code stylusWindowMs} of stylus activity (hover, touch or eraser) is withheld;
 * - a withheld large finger is restored when another finger joins within
 *   {@code multiTouchJoinMs}, so 2/3/4-finger gestures (undo, redo, pinch) keep working;
 * - stylus, eraser and mouse pointers are always delivered.
 *
 * {@link #onEvent} returns {@link #PASS} when the original event can be dispatched
 * unchanged (no allocation on the hot path), {@link #DROP} when nothing should be
 * dispatched, or a list of rewritten events containing only the delivered pointers.
 */
final class PalmRejectionFilter {
    static final int TOOL_UNKNOWN = 0;
    static final int TOOL_FINGER = 1;
    static final int TOOL_STYLUS = 2;
    static final int TOOL_MOUSE = 3;
    static final int TOOL_ERASER = 4;
    static final int TOOL_PALM = 5;

    static final int ACTION_DOWN = 0;
    static final int ACTION_UP = 1;
    static final int ACTION_MOVE = 2;
    static final int ACTION_CANCEL = 3;
    static final int ACTION_POINTER_DOWN = 5;
    static final int ACTION_POINTER_UP = 6;

    static final long DEFAULT_STYLUS_WINDOW_MS = 500;
    static final long DEFAULT_MULTI_TOUCH_JOIN_MS = 250;

    /** One rewritten event: {@code pointerIds} in original pointer order, action applies to {@code actionPointerId}. */
    static final class Emit {
        final int action;
        final int actionPointerId;
        final int[] pointerIds;

        Emit(int action, int actionPointerId, int[] pointerIds) {
            this.action = action;
            this.actionPointerId = actionPointerId;
            this.pointerIds = pointerIds;
        }

        int actionIndex() {
            for (int i = 0; i < pointerIds.length; i++) if (pointerIds[i] == actionPointerId) return i;
            return 0;
        }
    }

    static final List<Emit> PASS = Collections.unmodifiableList(new ArrayList<Emit>());
    static final List<Emit> DROP = Collections.unmodifiableList(new ArrayList<Emit>());

    private final float largeContactPx;
    private final long stylusWindowMs;
    private final long multiTouchJoinMs;
    private long lastStylusAt = Long.MIN_VALUE / 4;
    private final Set<Integer> rejected = new HashSet<>();
    private final Set<Integer> heldForSize = new LinkedHashSet<>();
    private final LinkedHashSet<Integer> delivered = new LinkedHashSet<>();
    private long heldSince;
    private int rejectedPalms;
    private int rejectedLargeContacts;

    PalmRejectionFilter(float largeContactPx) {
        this(largeContactPx, DEFAULT_STYLUS_WINDOW_MS, DEFAULT_MULTI_TOUCH_JOIN_MS);
    }

    PalmRejectionFilter(float largeContactPx, long stylusWindowMs, long multiTouchJoinMs) {
        this.largeContactPx = largeContactPx;
        this.stylusWindowMs = stylusWindowMs;
        this.multiTouchJoinMs = multiTouchJoinMs;
    }

    void noteStylus(long eventTime) {
        lastStylusAt = Math.max(lastStylusAt, eventTime);
    }

    boolean stylusRecent(long eventTime) {
        return eventTime - lastStylusAt <= stylusWindowMs;
    }

    int rejectedPalms() { return rejectedPalms; }
    int rejectedLargeContacts() { return rejectedLargeContacts; }

    static boolean isStylusTool(int tool) {
        return tool == TOOL_STYLUS || tool == TOOL_ERASER;
    }

    private static final int ACCEPT = 0;
    private static final int REJECT_PALM = 1;
    private static final int HOLD_SIZE = 2;

    private int classify(int tool, float touchMajor, long eventTime) {
        if (tool == TOOL_PALM) return REJECT_PALM;
        if ((tool == TOOL_FINGER || tool == TOOL_UNKNOWN) && stylusRecent(eventTime) && touchMajor > largeContactPx) {
            return HOLD_SIZE;
        }
        return ACCEPT;
    }

    private boolean stylusDown(int count, int[] ids, int[] tools) {
        for (int i = 0; i < count; i++) {
            if (isStylusTool(tools[i]) && delivered.contains(ids[i])) return true;
        }
        return false;
    }

    private int[] subset(int count, int[] ids, Set<Integer> members, int extraId) {
        int n = 0;
        int[] out = new int[count];
        for (int i = 0; i < count; i++) {
            int id = ids[i];
            if (members.contains(id) || id == extraId) out[n++] = id;
        }
        int[] exact = new int[n];
        System.arraycopy(out, 0, exact, 0, n);
        return exact;
    }

    private void reset() {
        rejected.clear();
        heldForSize.clear();
        delivered.clear();
    }

    private void withhold(int id, int verdict, long eventTime) {
        rejected.add(id);
        if (verdict == HOLD_SIZE) {
            if (heldForSize.isEmpty()) heldSince = eventTime;
            heldForSize.add(id);
            rejectedLargeContacts++;
        } else {
            rejectedPalms++;
        }
    }

    /**
     * @param action      MotionEvent#getActionMasked
     * @param actionIndex MotionEvent#getActionIndex
     * @param count       pointer count
     * @param ids         pointer ids (index order)
     * @param tools       tool types (index order)
     * @param touchMajor  touch major axis in pixels (index order)
     * @param eventTime   MotionEvent#getEventTime (ms)
     * @param canceled    FLAG_CANCELED (system re-classified the pointer as a palm)
     */
    List<Emit> onEvent(int action, int actionIndex, int count, int[] ids, int[] tools, float[] touchMajor,
                       long eventTime, boolean canceled) {
        for (int i = 0; i < count; i++) {
            if (isStylusTool(tools[i])) noteStylus(eventTime);
        }
        int index = Math.max(0, Math.min(count - 1, actionIndex));
        switch (action) {
            case ACTION_DOWN: {
                reset();
                int id = ids[index];
                int verdict = classify(tools[index], touchMajor[index], eventTime);
                if (verdict == ACCEPT) {
                    delivered.add(id);
                    return PASS;
                }
                withhold(id, verdict, eventTime);
                return DROP;
            }
            case ACTION_POINTER_DOWN: {
                int id = ids[index];
                int verdict = classify(tools[index], touchMajor[index], eventTime);
                if (verdict != ACCEPT) {
                    withhold(id, verdict, eventTime);
                    return DROP;
                }
                List<Emit> out = new ArrayList<>();
                boolean joinsGesture = tools[index] == TOOL_FINGER && !heldForSize.isEmpty()
                    && eventTime - heldSince <= multiTouchJoinMs && !stylusDown(count, ids, tools);
                if (joinsGesture) {
                    for (int held : heldForSize) {
                        rejected.remove(held);
                        boolean first = delivered.isEmpty();
                        delivered.add(held);
                        out.add(new Emit(first ? ACTION_DOWN : ACTION_POINTER_DOWN, held, subset(count, ids, delivered, -1)));
                    }
                    heldForSize.clear();
                }
                boolean first = delivered.isEmpty();
                delivered.add(id);
                if (rejected.isEmpty() && out.isEmpty()) return PASS;
                out.add(new Emit(first ? ACTION_DOWN : ACTION_POINTER_DOWN, id, subset(count, ids, delivered, -1)));
                return out;
            }
            case ACTION_MOVE: {
                List<Emit> out = null;
                for (int i = 0; i < count; i++) {
                    int id = ids[i];
                    if (tools[i] != TOOL_PALM || !delivered.contains(id)) continue;
                    // The digitizer re-classified a delivered pointer as a palm mid-gesture.
                    if (out == null) out = new ArrayList<>();
                    int[] before = subset(count, ids, delivered, -1);
                    delivered.remove(id);
                    rejected.add(id);
                    rejectedPalms++;
                    out.add(new Emit(before.length == 1 ? ACTION_CANCEL : ACTION_POINTER_UP, id, before));
                }
                if (out == null && rejected.isEmpty()) return PASS;
                if (out == null) out = new ArrayList<>();
                if (!delivered.isEmpty()) out.add(new Emit(ACTION_MOVE, -1, subset(count, ids, delivered, -1)));
                return out.isEmpty() ? DROP : out;
            }
            case ACTION_POINTER_UP: {
                int id = ids[index];
                if (rejected.remove(id)) {
                    heldForSize.remove(id);
                    return DROP;
                }
                if (!delivered.contains(id)) return DROP;
                if (rejected.isEmpty()) {
                    delivered.remove(id);
                    return PASS;
                }
                int[] before = subset(count, ids, delivered, -1);
                delivered.remove(id);
                List<Emit> out = new ArrayList<>();
                int rewritten = before.length == 1 ? (canceled ? ACTION_CANCEL : ACTION_UP) : ACTION_POINTER_UP;
                out.add(new Emit(rewritten, id, before));
                return out;
            }
            case ACTION_UP: {
                int id = ids[index];
                List<Emit> result;
                if (!delivered.contains(id)) result = DROP;
                else if (rejected.isEmpty()) result = PASS;
                else {
                    result = new ArrayList<>();
                    result.add(new Emit(canceled ? ACTION_CANCEL : ACTION_UP, id, new int[] {id}));
                }
                reset();
                return result;
            }
            case ACTION_CANCEL: {
                List<Emit> result;
                if (delivered.isEmpty()) result = DROP;
                else if (rejected.isEmpty()) result = PASS;
                else {
                    result = new ArrayList<>();
                    result.add(new Emit(ACTION_CANCEL, -1, subset(count, ids, delivered, -1)));
                }
                reset();
                return result;
            }
            default:
                return PASS;
        }
    }
}
