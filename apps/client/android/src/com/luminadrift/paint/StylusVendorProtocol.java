package com.luminadrift.paint;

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

    // Xiaomi Focus Pen OEM keycodes & Binder codes
    static final int XIAOMI_KEYCODE_FOCUS_SPOTLIGHT = 312;
    static final int XIAOMI_KEYCODE_PRIMARY_ALT = 247;
    static final int XIAOMI_KEYCODE_SECONDARY_ALT = 248;

    // Vivo Pencil OEM reflection / keycode events
    static final int VIVO_EVENT_DOUBLE_TAP = 1001;
    static final int VIVO_KEYCODE_SIDE_CLICK = 505;
    static final int VIVO_KEYCODE_DOUBLE_TAP = 506;

    // MotionEvent button state bitmasks
    static final int BUTTON_STYLUS_PRIMARY = 1 << 5;   // 32
    static final int BUTTON_STYLUS_SECONDARY = 1 << 6; // 64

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

    /** Translate Android KeyEvent code into a unified StylusActionEvent (or null if not a stylus button). */
    StylusActionEvent handleKeyCode(String vendor, int keyCode, boolean isDown, long eventTimeMs) {
        String button = mapKeyCodeToButton(vendor, keyCode);
        if (button == null) return null;

        if ("double_tap".equals(button)) {
            if (!isDown) return null;
            return new StylusActionEvent(vendor, "primary", "double_tap", keyCode, true);
        }

        if (isDown && "primary".equals(button)) {
            if (lastPrimaryTapMs > 0 && (eventTimeMs - lastPrimaryTapMs) <= doubleTapWindowMs) {
                lastPrimaryTapMs = 0L;
                return new StylusActionEvent(vendor, "primary", "double_tap", keyCode, true);
            }
            lastPrimaryTapMs = eventTimeMs;
        }

        boolean haptic = isDown && (VENDOR_XIAOMI.equals(vendor) || "spotlight".equals(button));
        return new StylusActionEvent(vendor, button, isDown ? "down" : "up", keyCode, haptic);
    }

    /** Translate Xiaomi Focus Pen Binder transaction payload into a unified event. */
    StylusActionEvent handleXiaomiBinderEvent(int binderActionCode, long eventTimeMs) {
        switch (binderActionCode) {
            case 1:
                return handleKeyCode(VENDOR_XIAOMI, KEYCODE_STYLUS_BUTTON_PRIMARY, true, eventTimeMs);
            case 2:
                return handleKeyCode(VENDOR_XIAOMI, KEYCODE_STYLUS_BUTTON_SECONDARY, true, eventTimeMs);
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

    /** Track transitions in MotionEvent#getButtonState() for generic active stylus barrel buttons. */
    StylusActionEvent handleButtonState(String vendor, int buttonState, long eventTimeMs) {
        int changed = buttonState ^ lastButtonState;
        lastButtonState = buttonState;
        if ((changed & BUTTON_STYLUS_PRIMARY) != 0) {
            boolean down = (buttonState & BUTTON_STYLUS_PRIMARY) != 0;
            return handleKeyCode(vendor, KEYCODE_STYLUS_BUTTON_PRIMARY, down, eventTimeMs);
        }
        if ((changed & BUTTON_STYLUS_SECONDARY) != 0) {
            boolean down = (buttonState & BUTTON_STYLUS_SECONDARY) != 0;
            return handleKeyCode(vendor, KEYCODE_STYLUS_BUTTON_SECONDARY, down, eventTimeMs);
        }
        return null;
    }

    private static String mapKeyCodeToButton(String vendor, int keyCode) {
        switch (keyCode) {
            case KEYCODE_STYLUS_BUTTON_PRIMARY:
                return "primary";
            case KEYCODE_STYLUS_BUTTON_SECONDARY:
                return "secondary";
            case KEYCODE_STYLUS_BUTTON_TERTIARY:
                return "tertiary";
            case KEYCODE_STYLUS_BUTTON_TAIL:
                return "tail";
            case XIAOMI_KEYCODE_FOCUS_SPOTLIGHT:
                return "spotlight";
            case XIAOMI_KEYCODE_PRIMARY_ALT:
                return VENDOR_XIAOMI.equals(vendor) ? "primary" : null;
            case XIAOMI_KEYCODE_SECONDARY_ALT:
                return VENDOR_XIAOMI.equals(vendor) ? "secondary" : null;
            case VIVO_KEYCODE_SIDE_CLICK:
                return VENDOR_VIVO.equals(vendor) ? "secondary" : null;
            case VIVO_KEYCODE_DOUBLE_TAP:
                return VENDOR_VIVO.equals(vendor) ? "double_tap" : null;
            default:
                return null;
        }
    }
}
