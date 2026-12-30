package com.luminadrift.paint;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * Pure-Java (JDK-only) protocol normalizer for vendor-specific & generic Android active styluses:
 * - Xiaomi Focus Pen (Binder service + Focus/Primary/Secondary keys + tactile haptic feedback hint)
 * - Vivo Pencil (pure-reflection double-tap & side-key codes)
 * - Generic active styluses (Android API 33/34 KEYCODE_STYLUS_BUTTON_* & MotionEvent BUTTON_STYLUS_*)
 */
final class StylusVendorProtocol {
    static final String VENDOR_XIAOMI = "xiaomi";
    static final String VENDOR_VIVO = "vivo";
    static final String VENDOR_GENERIC = "generic";

    // Standard Android KeyEvent stylus button keycodes (inlined to keep this class JDK-only)
    static final int KEYCODE_STYLUS_BUTTON_PRIMARY = 308;
    static final int KEYCODE_STYLUS_BUTTON_SECONDARY = 309;
    static final int KEYCODE_STYLUS_BUTTON_TERTIARY = 310;
    static final int KEYCODE_STYLUS_BUTTON_TAIL = 311;
    private static final int KEYCODE_BACK = 4;
    private static final int KEYCODE_FORWARD = 125;
    private static final int KEYCODE_BUTTON_3 = 190;

    // Xiaomi Focus Pen OEM keycodes & Binder codes
    static final int XIAOMI_KEYCODE_FOCUS_SPOTLIGHT = 312;
    static final int XIAOMI_KEYCODE_PRIMARY_ALT = 247;
    static final int XIAOMI_KEYCODE_SECONDARY_ALT = 248;
    static final int XIAOMI_KEYCODE_TERTIARY_ALT = 249;

    // Vivo Pencil OEM reflection / keycode events
    static final int VIVO_EVENT_DOUBLE_TAP = 1001;
    static final int VIVO_KEYCODE_SIDE_CLICK = 505;
    static final int VIVO_KEYCODE_DOUBLE_TAP = 506;

    // MotionEvent button state bitmasks
    static final int BUTTON_STYLUS_PRIMARY = 1 << 5;   // 32
    static final int BUTTON_STYLUS_SECONDARY = 1 << 6; // 64
    static final int BUTTON_TERTIARY = 1 << 2;
    static final int BUTTON_BACK = 1 << 3;
    static final int BUTTON_FORWARD = 1 << 4;
    private static final int TERTIARY_BUTTON_MASK = BUTTON_TERTIARY | BUTTON_BACK | BUTTON_FORWARD;
    static final int STYLUS_BUTTON_MASK = BUTTON_STYLUS_PRIMARY | BUTTON_STYLUS_SECONDARY | TERTIARY_BUTTON_MASK;

    // MotionEvent action values kept here for the plain JDK test.
    private static final int ACTION_CANCEL = 3;
    private static final int ACTION_BUTTON_PRESS = 11;
    private static final int ACTION_BUTTON_RELEASE = 12;

    static final class StylusActionEvent {
        final String vendor;
        final String button; // primary | secondary | tertiary | tail | spotlight | double_tap
        final String phase;  // down | up | double_tap
        final int keyCode;
        final boolean requestHaptic;

        StylusActionEvent(String vendor, String button, String phase, int keyCode, boolean requestHaptic) {
            this.vendor = vendor;
            this.button = button;
            this.phase = phase;
            this.keyCode = keyCode;
            this.requestHaptic = requestHaptic;
        }
    }

    private long lastPrimaryTapMs;
    private int lastButtonState;
    private int explicitButtonState;
    private final long doubleTapWindowMs;

    StylusVendorProtocol() {
        this(340L);
    }

    StylusVendorProtocol(long doubleTapWindowMs) {
        this.doubleTapWindowMs = doubleTapWindowMs;
    }

    static String detectVendor(String manufacturer, String brand) {
        String combined = ((manufacturer == null ? "" : manufacturer) + " " + (brand == null ? "" : brand)).toLowerCase();
        if (combined.contains("xiaomi") || combined.contains("redmi") || combined.contains("poco")) {
            return VENDOR_XIAOMI;
        }
        if (combined.contains("vivo") || combined.contains("iqoo")) {
            return VENDOR_VIVO;
        }
        return VENDOR_GENERIC;
    }

    /** A null list leaves the key to other handlers. An empty list consumes a recognized key silently. */
    List<StylusActionEvent> handleKeyCode(
        String vendor, int keyCode, boolean stylusSource, boolean isDown, int repeatCount, long eventTimeMs
    ) {
        String button = mapKeyCodeToButton(vendor, keyCode, stylusSource);
        if (button == null) return null;
        if (isDown && repeatCount > 0) return Collections.emptyList();

        if ("double_tap".equals(button)) {
            if (!isDown) return Collections.emptyList();
            return Collections.singletonList(new StylusActionEvent(vendor, "primary", "double_tap", keyCode, true));
        }

        List<StylusActionEvent> events = new ArrayList<>(2);
        addButtonEvents(events, vendor, button, keyCode, isDown, eventTimeMs);
        return events;
    }

    private boolean recordPrimaryTap(long eventTimeMs) {
        long interval = eventTimeMs - lastPrimaryTapMs;
        boolean doubleTap = lastPrimaryTapMs > 0 && interval >= 0 && interval <= doubleTapWindowMs;
        lastPrimaryTapMs = doubleTap ? 0L : eventTimeMs;
        return doubleTap;
    }

    private void addButtonEvents(
        List<StylusActionEvent> events, String vendor, String button, int keyCode, boolean down, long eventTimeMs
    ) {
        boolean doubleTap = down && "primary".equals(button) && recordPrimaryTap(eventTimeMs);
        boolean haptic = down && !doubleTap && (VENDOR_XIAOMI.equals(vendor) || "spotlight".equals(button));
        events.add(new StylusActionEvent(vendor, button, down ? "down" : "up", keyCode, haptic));
        if (doubleTap) {
            events.add(new StylusActionEvent(vendor, button, "double_tap", keyCode, true));
        }
    }

    /** Translate Xiaomi Focus Pen Binder transaction payload into a unified event. */
    StylusActionEvent handleXiaomiBinderEvent(int binderActionCode, long eventTimeMs) {
        switch (binderActionCode) {
            case 1:
                return new StylusActionEvent(VENDOR_XIAOMI, "primary",
                    recordPrimaryTap(eventTimeMs) ? "double_tap" : "down", KEYCODE_STYLUS_BUTTON_PRIMARY, true);
            case 2:
                return new StylusActionEvent(VENDOR_XIAOMI, "secondary", "down", KEYCODE_STYLUS_BUTTON_SECONDARY, true);
            case 3:
                return new StylusActionEvent(VENDOR_XIAOMI, "spotlight", "down", XIAOMI_KEYCODE_FOCUS_SPOTLIGHT, true);
            case 4:
                return new StylusActionEvent(VENDOR_XIAOMI, "primary", "double_tap", KEYCODE_STYLUS_BUTTON_PRIMARY, true);
            default:
                return null;
        }
    }

    /** Translate Vivo pure-reflection callback code into a unified event. */
    StylusActionEvent handleVivoReflectionEvent(int vivoEventCode) {
        if (vivoEventCode == VIVO_EVENT_DOUBLE_TAP || vivoEventCode == VIVO_KEYCODE_DOUBLE_TAP) {
            return new StylusActionEvent(VENDOR_VIVO, "primary", "double_tap", vivoEventCode, true);
        }
        if (vivoEventCode == VIVO_KEYCODE_SIDE_CLICK) {
            return new StylusActionEvent(VENDOR_VIVO, "secondary", "down", vivoEventCode, false);
        }
        return null;
    }

    List<StylusActionEvent> handleButtonState(
        String vendor, int action, int buttonState, int actionButton, long eventTimeMs
    ) {
        // Some pens report the active button only via actionButton, including while hovering.
        if (action == ACTION_BUTTON_PRESS) {
            explicitButtonState |= actionButton & STYLUS_BUTTON_MASK;
        } else if (action == ACTION_BUTTON_RELEASE) {
            explicitButtonState &= ~actionButton;
            buttonState &= ~actionButton;
        } else if (action == ACTION_CANCEL) {
            explicitButtonState = 0;
            buttonState = 0;
        }
        int currentState = (buttonState | explicitButtonState) & STYLUS_BUTTON_MASK;
        int changed = currentState ^ lastButtonState;
        boolean wasTertiaryDown = (lastButtonState & TERTIARY_BUTTON_MASK) != 0;
        boolean tertiaryDown = (currentState & TERTIARY_BUTTON_MASK) != 0;
        lastButtonState = currentState;
        if (changed == 0) return Collections.emptyList();

        List<StylusActionEvent> events = new ArrayList<>(4);
        if ((changed & BUTTON_STYLUS_PRIMARY) != 0) {
            addButtonEvents(events, vendor, "primary", KEYCODE_STYLUS_BUTTON_PRIMARY,
                (currentState & BUTTON_STYLUS_PRIMARY) != 0, eventTimeMs);
        }
        if ((changed & BUTTON_STYLUS_SECONDARY) != 0) {
            addButtonEvents(events, vendor, "secondary", KEYCODE_STYLUS_BUTTON_SECONDARY,
                (currentState & BUTTON_STYLUS_SECONDARY) != 0, eventTimeMs);
        }
        if (wasTertiaryDown != tertiaryDown) {
            addButtonEvents(events, vendor, "tertiary", KEYCODE_STYLUS_BUTTON_TERTIARY, tertiaryDown, eventTimeMs);
        }
        return events;
    }

    boolean hasPressedMotionButtons() {
        return lastButtonState != 0;
    }

    private static String mapKeyCodeToButton(String vendor, int keyCode, boolean stylusSource) {
        switch (keyCode) {
            case KEYCODE_STYLUS_BUTTON_PRIMARY:
                return "primary";
            case KEYCODE_STYLUS_BUTTON_SECONDARY:
                return "secondary";
            case KEYCODE_STYLUS_BUTTON_TERTIARY:
                return "tertiary";
            case KEYCODE_BACK:
            case KEYCODE_FORWARD:
            case KEYCODE_BUTTON_3:
                return stylusSource ? "tertiary" : null;
            case KEYCODE_STYLUS_BUTTON_TAIL:
                return "tail";
            case XIAOMI_KEYCODE_FOCUS_SPOTLIGHT:
                return "spotlight";
            case XIAOMI_KEYCODE_PRIMARY_ALT:
                return VENDOR_XIAOMI.equals(vendor) ? "primary" : null;
            case XIAOMI_KEYCODE_SECONDARY_ALT:
                return VENDOR_XIAOMI.equals(vendor) ? "secondary" : null;
            case XIAOMI_KEYCODE_TERTIARY_ALT:
                return VENDOR_XIAOMI.equals(vendor) ? "tertiary" : null;
            case VIVO_KEYCODE_SIDE_CLICK:
                return VENDOR_VIVO.equals(vendor) ? "secondary" : null;
            case VIVO_KEYCODE_DOUBLE_TAP:
                return VENDOR_VIVO.equals(vendor) ? "double_tap" : null;
            default:
                return null;
        }
    }
}
