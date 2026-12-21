package com.luminadrift.paint;

import java.util.Locale;

/**
 * Pure-Java (JDK-only) Bluetooth Gamepad Bridge & State Normalizer.
 *
 * Maps Android KeyEvent button codes and MotionEvent joystick / trigger / hat axes onto the
 * exact 16-button + 4-axis standard layout expected by the web app's {@code GamepadInterpreter}:
 *   buttons[0..15] = [A, B, X, Y, LB, RB, LT, RT, Back, Start, LS, RS, Up, Down, Left, Right]
 *   axes[0..3]     = [leftX, leftY, rightX, rightY]
 *
 * Kept free of Android framework imports so {@link NativeBridgeSelfTest} can verify every button,
 * analog trigger, hat D-pad, and stick deadzone directly on a plain JDK.
 */
final class NativeGamepadBridge {
    // Standard Android KeyEvent constants (inlined for JDK-only testability)
    static final int KEYCODE_DPAD_UP = 19;
    static final int KEYCODE_DPAD_DOWN = 20;
    static final int KEYCODE_DPAD_LEFT = 21;
    static final int KEYCODE_DPAD_RIGHT = 22;
    static final int KEYCODE_BUTTON_A = 96;
    static final int KEYCODE_BUTTON_B = 97;
    static final int KEYCODE_BUTTON_X = 99;
    static final int KEYCODE_BUTTON_Y = 100;
    static final int KEYCODE_BUTTON_L1 = 102;
    static final int KEYCODE_BUTTON_R1 = 103;
    static final int KEYCODE_BUTTON_L2 = 104;
    static final int KEYCODE_BUTTON_R2 = 105;
    static final int KEYCODE_BUTTON_THUMBL = 106;
    static final int KEYCODE_BUTTON_THUMBR = 107;
    static final int KEYCODE_BUTTON_START = 108;
    static final int KEYCODE_BUTTON_SELECT = 109;

    // InputDevice source masks
    static final int SOURCE_GAMEPAD = 0x00000401;
    static final int SOURCE_JOYSTICK = 0x01000010;
    static final int SOURCE_DPAD = 0x00000201;

    static final int BUTTON_COUNT = 16;
    static final int AXIS_COUNT = 4;

    private final boolean[] buttons = new boolean[BUTTON_COUNT];
    private final float[] axes = new float[AXIS_COUNT];
    private float deadzone = 0.12f;
    private float triggerThreshold = 0.35f;
    private String deviceName = "";
    private int activeDeviceId = -1;
    private boolean connected;

    static boolean isGamepadSource(int sources) {
        return (sources & SOURCE_GAMEPAD) == SOURCE_GAMEPAD
            || (sources & SOURCE_JOYSTICK) == SOURCE_JOYSTICK;
    }

    static int mapKeyCodeToButtonIndex(int keyCode) {
        switch (keyCode) {
            case KEYCODE_BUTTON_A: return 0;
            case KEYCODE_BUTTON_B: return 1;
            case KEYCODE_BUTTON_X: return 2;
            case KEYCODE_BUTTON_Y: return 3;
            case KEYCODE_BUTTON_L1: return 4;
            case KEYCODE_BUTTON_R1: return 5;
            case KEYCODE_BUTTON_L2: return 6;
            case KEYCODE_BUTTON_R2: return 7;
            case KEYCODE_BUTTON_SELECT: return 8;
            case KEYCODE_BUTTON_START: return 9;
            case KEYCODE_BUTTON_THUMBL: return 10;
            case KEYCODE_BUTTON_THUMBR: return 11;
            case KEYCODE_DPAD_UP: return 12;
            case KEYCODE_DPAD_DOWN: return 13;
            case KEYCODE_DPAD_LEFT: return 14;
            case KEYCODE_DPAD_RIGHT: return 15;
            default: return -1;
        }
    }

    synchronized void setDeadzone(float dz) {
        if (Float.isFinite(dz)) {
            this.deadzone = Math.max(0f, Math.min(0.45f, dz));
        }
    }

    synchronized boolean onKeyEvent(int deviceId, String name, int keyCode, boolean pressed) {
        int idx = mapKeyCodeToButtonIndex(keyCode);
        if (idx < 0) return false;
        activeDeviceId = deviceId;
        if (name != null && !name.isEmpty()) deviceName = name;
        connected = true;
        boolean changed = buttons[idx] != pressed;
        buttons[idx] = pressed;
        return changed;
    }

    synchronized boolean onJoystickMotion(
        int deviceId,
        String name,
        float lx,
        float ly,
        float rx,
        float ry,
        float hatX,
        float hatY,
        float lt,
        float rt
    ) {
        activeDeviceId = deviceId;
        if (name != null && !name.isEmpty()) deviceName = name;
        connected = true;

        float nlx = applyDeadzone(lx);
        float nly = applyDeadzone(ly);
        float nrx = applyDeadzone(rx);
        float nry = applyDeadzone(ry);

        boolean changed =
            Math.abs(axes[0] - nlx) > 0.01f
            || Math.abs(axes[1] - nly) > 0.01f
            || Math.abs(axes[2] - nrx) > 0.01f
            || Math.abs(axes[3] - nry) > 0.01f;

        axes[0] = nlx;
        axes[1] = nly;
        axes[2] = nrx;
        axes[3] = nry;

        boolean up = hatY < -0.5f;
        boolean down = hatY > 0.5f;
        boolean left = hatX < -0.5f;
        boolean right = hatX > 0.5f;
        boolean lTrig = lt >= triggerThreshold;
        boolean rTrig = rt >= triggerThreshold;

        changed |= setButton(6, lTrig);
        changed |= setButton(7, rTrig);
        changed |= setButton(12, up);
        changed |= setButton(13, down);
        changed |= setButton(14, left);
        changed |= setButton(15, right);

        return changed;
    }

    synchronized void disconnect() {
        connected = false;
        activeDeviceId = -1;
        for (int i = 0; i < BUTTON_COUNT; i++) buttons[i] = false;
        for (int i = 0; i < AXIS_COUNT; i++) axes[i] = 0f;
    }

    synchronized boolean isConnected() {
        return connected;
    }

    synchronized String toSnapshotJson() {
        StringBuilder sb = new StringBuilder(220);
        sb.append("{\"connected\":").append(connected);
        sb.append(",\"deviceId\":").append(activeDeviceId);
        sb.append(",\"name\":").append(NativeEvents.quote(deviceName));
        sb.append(",\"buttons\":[");
        for (int i = 0; i < BUTTON_COUNT; i++) {
            if (i > 0) sb.append(',');
            sb.append(buttons[i] ? "true" : "false");
        }
        sb.append("],\"axes\":[");
        for (int i = 0; i < AXIS_COUNT; i++) {
            if (i > 0) sb.append(',');
            sb.append(String.format(Locale.ROOT, "%.3f", axes[i]));
        }
        sb.append("]}");
        return sb.toString();
    }

    private boolean setButton(int idx, boolean value) {
        if (buttons[idx] == value) return false;
        buttons[idx] = value;
        return true;
    }

    private float applyDeadzone(float raw) {
        if (!Float.isFinite(raw)) return 0f;
        float clamped = Math.max(-1f, Math.min(1f, raw));
        if (Math.abs(clamped) < deadzone) return 0f;
        float sign = clamped < 0f ? -1f : 1f;
        return sign * ((Math.abs(clamped) - deadzone) / Math.max(0.01f, 1f - deadzone));
    }
}
