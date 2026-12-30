package com.luminadrift.paint;

import android.content.Context;
import android.os.Build;
import android.os.IBinder;
import android.view.HapticFeedbackConstants;
import android.view.InputDevice;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import java.lang.reflect.Method;
import java.util.List;

/**
 * Ultra-lightweight zero-SDK Android vendor stylus bridge:
 * - Xiaomi Focus Pen: pure Binder lookup via ServiceManager reflection (zero proprietary AAR)
 * - Vivo Pencil: pure reflection probe of com.vivo.pen / system properties (zero proprietary SDK)
 * - Generic active styluses: standard Android stylus button KeyEvent + MotionEvent buttonState
 *
 * Gracefully degrades to generic active-stylus handling on any unsupported device without throwing.
 */
final class VendorStylusBridge {
    interface Listener {
        void onStylusAction(StylusVendorProtocol.StylusActionEvent event);
    }

    private final String vendor;
    private final StylusVendorProtocol protocol = new StylusVendorProtocol();
    private final Listener listener;
    private boolean xiaomiBinderReady;
    private boolean vivoReflectionReady;

    VendorStylusBridge(Context context, Listener listener) {
        this.vendor = StylusVendorProtocol.detectVendor(Build.MANUFACTURER, Build.BRAND);
        this.listener = listener;
        probeVendorServices(context);
    }

    String vendor() {
        return vendor;
    }

    boolean isXiaomiBinderReady() {
        return xiaomiBinderReady;
    }

    boolean isVivoReflectionReady() {
        return vivoReflectionReady;
    }

    private void probeVendorServices(Context context) {
        if (StylusVendorProtocol.VENDOR_XIAOMI.equals(vendor)) {
            xiaomiBinderReady = probeXiaomiFocusBinder();
        } else if (StylusVendorProtocol.VENDOR_VIVO.equals(vendor)) {
            vivoReflectionReady = probeVivoStylusReflection(context);
        }
    }

    /** Probe Xiaomi Focus Pen system Binder service purely via reflection (no compile-time SDK). */
    private static boolean probeXiaomiFocusBinder() {
        try {
            Class<?> sm = Class.forName("android.os.ServiceManager");
            Method checkService = sm.getMethod("checkService", String.class);
            String[] candidates = { "miui.stylus", "xiaomi.stylus", "stylus_service" };
            for (String svc : candidates) {
                Object binder = checkService.invoke(null, svc);
                if (binder instanceof IBinder && ((IBinder) binder).isBinderAlive()) {
                    return true;
                }
            }
        } catch (Throwable ignored) {
            // Non-Xiaomi ROM or hidden API restriction: fall back silently to KeyEvent path.
        }
        return false;
    }

    /** Probe Vivo Pencil manager via pure reflection (no compile-time SDK). */
    private static boolean probeVivoStylusReflection(Context context) {
        try {
            Class<?> penCls = Class.forName("com.vivo.pen.VivoPenManager");
            Method getInstance = penCls.getMethod("getInstance", Context.class);
            Object mgr = getInstance.invoke(null, context);
            return mgr != null;
        } catch (Throwable ignored) {
            return false;
        }
    }

    static boolean isStylusSource(int source) {
        return (source & InputDevice.SOURCE_STYLUS) == InputDevice.SOURCE_STYLUS
            || (source & InputDevice.SOURCE_BLUETOOTH_STYLUS) == InputDevice.SOURCE_BLUETOOTH_STYLUS;
    }

    boolean onKeyEvent(KeyEvent event, View hapticAnchor) {
        if (event == null) return false;
        boolean down = event.getAction() == KeyEvent.ACTION_DOWN;
        boolean up = event.getAction() == KeyEvent.ACTION_UP;
        if (!down && !up) return false;
        List<StylusVendorProtocol.StylusActionEvent> actions = protocol.handleKeyCode(
            vendor, event.getKeyCode(), isStylusSource(event.getSource()), down, event.getRepeatCount(), event.getEventTime()
        );
        if (actions == null) return false;
        for (StylusVendorProtocol.StylusActionEvent action : actions) dispatchAction(action, hapticAnchor);
        return true;
    }

    boolean onMotionEvent(MotionEvent event, View hapticAnchor) {
        if (event == null) return false;
        List<StylusVendorProtocol.StylusActionEvent> actions = protocol.handleButtonState(
            vendor, event.getActionMasked(), event.getButtonState(), event.getActionButton(), event.getEventTime()
        );
        for (StylusVendorProtocol.StylusActionEvent action : actions) dispatchAction(action, hapticAnchor);
        return protocol.hasPressedMotionButtons();
    }

    private void dispatchAction(StylusVendorProtocol.StylusActionEvent act, View hapticAnchor) {
        if (act.requestHaptic && hapticAnchor != null) {
            try {
                hapticAnchor.performHapticFeedback(
                    HapticFeedbackConstants.CLOCK_TICK,
                    HapticFeedbackConstants.FLAG_IGNORE_GLOBAL_SETTING
                );
            } catch (Throwable ignored) {
                // Ignore if device disables haptics
            }
        }
        if (listener != null) listener.onStylusAction(act);
    }

    String toStatusJson() {
        return "{\"vendor\":" + NativeEvents.quote(vendor)
            + ",\"xiaomiBinder\":" + xiaomiBinderReady
            + ",\"vivoReflection\":" + vivoReflectionReady
            + "}";
    }
}
