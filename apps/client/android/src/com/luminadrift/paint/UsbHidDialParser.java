package com.luminadrift.paint;

import java.util.Locale;

/**
 * Pure-Java parser for raw USB HID input reports read from a tablet's dedicated auxiliary HID
 * interface (e.g. Huion Kamvas 16 Gen 3 {@code 256c:2009} interface 2: System Multi Axis dials,
 * dial center buttons, and express keys). Kept JDK-only so it is directly unit-tested in
 * {@link NativeBridgeSelfTest}.
 */
final class UsbHidDialParser {
    static final class ParsedEvent {
        final String id;
        final String kind; // "dial" or "key"
        final String label;
        final String axis;
        final double delta;

        ParsedEvent(String id, String kind, String label, String axis, double delta) {
            this.id = id;
            this.kind = kind;
            this.label = label;
            this.axis = axis;
            this.delta = delta;
        }
    }

    private String lastKeySignature = "";

    void reset() {
        lastKeySignature = "";
    }

    static String toHex(byte[] data, int len) {
        if (data == null || len <= 0) return "";
        int n = Math.min(len, data.length);
        StringBuilder sb = new StringBuilder(n * 2);
        for (int i = 0; i < n; i++) {
            sb.append(String.format(Locale.ROOT, "%02x", data[i] & 0xFF));
        }
        return sb.toString();
    }

    private static boolean payloadAllZero(byte[] data, int start, int len) {
        for (int i = start; i < len; i++) {
            if (data[i] != 0) return false;
        }
        return true;
    }

    private static String hidUsageName(int usage) {
        if (usage >= 0x04 && usage <= 0x1D) {
            return String.valueOf((char) ('A' + (usage - 0x04)));
        }
        if (usage >= 0x1E && usage <= 0x26) {
            return String.valueOf((char) ('1' + (usage - 0x1E)));
        }
        switch (usage) {
            case 0x27: return "0";
            case 0x28: return "Enter";
            case 0x29: return "Esc";
            case 0x2A: return "Backspace";
            case 0x2B: return "Tab";
            case 0x2C: return "Space";
            case 0x2D: return "-";
            case 0x2E: return "=";
            case 0x2F: return "[";
            case 0x30: return "]";
            case 0x3A: return "F1";
            case 0x3B: return "F2";
            case 0x3C: return "F3";
            case 0x3D: return "F4";
            case 0x3E: return "F5";
            case 0x3F: return "F6";
            case 0x40: return "F7";
            case 0x41: return "F8";
            case 0x42: return "F9";
            case 0x43: return "F10";
            case 0x44: return "F11";
            case 0x45: return "F12";
            default: return String.format(Locale.ROOT, "HID_%02X", usage);
        }
    }

    private static String formatHidModifiers(int mods) {
        StringBuilder sb = new StringBuilder();
        if ((mods & 0x11) != 0) sb.append("Ctrl+");
        if ((mods & 0x44) != 0) sb.append("Alt+");
        if ((mods & 0x22) != 0) sb.append("Shift+");
        if ((mods & 0x88) != 0) sb.append("Meta+");
        return sb.toString();
    }

    /**
     * Parses a single raw HID input report from the auxiliary interface.
     * Returns {@code null} for idle / release reports or duplicate held-key repeats.
     */
    synchronized ParsedEvent parse(byte[] data, int len) {
        if (data == null || len <= 0) return null;
        int n = Math.min(len, data.length);
        int reportId = data[0] & 0xFF;

        // Release / idle report: all payload bytes after reportId are zero.
        if (n >= 2 && payloadAllZero(data, 1, n)) {
            lastKeySignature = "";
            return null;
        }
        if (payloadAllZero(data, 0, n)) {
            lastKeySignature = "";
            return null;
        }

        // 0. Huion / System Multi-Axis 9-byte (or >=4-byte) dial report with reportId 0x11:
        //    byte 0 = 0x11, byte 1 = button mask, bytes 2..3 = signed 16-bit LE rotation delta
        //    (e.g. 11 00 1c 00 ... = +28 CW, 11 00 f8 ff ... = -8 CCW).
        if (reportId == 0x11 && n >= 4) {
            int btn = data[1] & 0xFF;
            int raw16 = (data[2] & 0xFF) | ((data[3] & 0xFF) << 8);
            if (raw16 >= 0x8000) raw16 -= 0x10000;
            if (raw16 != 0) {
                lastKeySignature = "";
                String dir = raw16 > 0 ? "+" : "-";
                return new ParsedEvent(
                    "dial:usb_r17:" + dir,
                    "dial",
                    "USB Dial " + dir,
                    "usb_r17",
                    raw16
                );
            }
            if (btn != 0) {
                String id = "usb:r17:btn" + btn;
                if (id.equals(lastKeySignature)) return null;
                lastKeySignature = id;
                return new ParsedEvent(id, "key", "USB Dial Button", "", 0.0);
            }
            lastKeySignature = "";
            return null;
        }

        // 1. Standard Surface Dial / System Multi-Axis 3-byte report:
        //    byte 0 = reportId (often 0x01 or 0x02)
        //    byte 1 = bit0: button, bits 1..7: low 7 bits of 15-bit signed dial delta
        //    byte 2 = high 8 bits of 15-bit signed dial delta
        if (n == 3) {
            int btn = data[1] & 0x01;
            int raw15 = ((data[1] & 0xFF) >>> 1) | ((data[2] & 0xFF) << 7);
            if ((raw15 & 0x4000) != 0) raw15 -= 0x8000;
            if (raw15 != 0) {
                lastKeySignature = "";
                String dir = raw15 > 0 ? "+" : "-";
                String axis = "usb_r" + reportId;
                return new ParsedEvent(
                    "dial:" + axis + ":" + dir,
                    "dial",
                    "USB Dial #" + reportId + " " + dir,
                    axis,
                    raw15
                );
            }
            if (btn != 0) {
                String id = "usb:r" + reportId + ":btn";
                if (id.equals(lastKeySignature)) return null;
                lastKeySignature = id;
                return new ParsedEvent(id, "key", "USB Dial #" + reportId + " Btn", "", 0.0);
            }
        }

        // 2. 4-byte dial report: [reportId, btn, dialLo, dialHi] (little-endian signed 16-bit)
        if (n == 4) {
            int btn = data[1] & 0xFF;
            int raw16 = (data[2] & 0xFF) | ((data[3] & 0xFF) << 8);
            if (raw16 >= 0x8000) raw16 -= 0x10000;
            if (raw16 != 0) {
                lastKeySignature = "";
                String dir = raw16 > 0 ? "+" : "-";
                String axis = "usb_r" + reportId;
                return new ParsedEvent(
                    "dial:" + axis + ":" + dir,
                    "dial",
                    "USB Dial #" + reportId + " " + dir,
                    axis,
                    raw16
                );
            }
            if (btn != 0) {
                String id = String.format(Locale.ROOT, "usb:r%d:b%02x", reportId, btn);
                if (id.equals(lastKeySignature)) return null;
                lastKeySignature = id;
                return new ParsedEvent(id, "key", "USB Btn #" + reportId + ":" + btn, "", 0.0);
            }
        }

        // 3. Standard HID Keyboard report with 1-byte reportId (9 bytes: [id, mods, 0x00, key1..key6])
        if (n == 9 && data[2] == 0) {
            int mods = data[1] & 0xFF;
            int key1 = data[3] & 0xFF;
            if (key1 == 0) {
                // Modifier-only press (wait for actual key).
                return null;
            }
            String id = String.format(Locale.ROOT, "usbk:r%d:m%02x:k%02x", reportId, mods, key1);
            if (id.equals(lastKeySignature)) return null;
            lastKeySignature = id;
            String label = formatHidModifiers(mods) + hidUsageName(key1);
            return new ParsedEvent(id, "key", label, "", 0.0);
        }

        // 4. Standard HID Keyboard report without reportId (8 bytes: [mods, 0x00, key1..key6])
        if (n == 8 && data[1] == 0) {
            int mods = data[0] & 0xFF;
            int key1 = data[2] & 0xFF;
            if (key1 == 0) return null;
            String id = String.format(Locale.ROOT, "usbk:m%02x:k%02x", mods, key1);
            if (id.equals(lastKeySignature)) return null;
            lastKeySignature = id;
            String label = formatHidModifiers(mods) + hidUsageName(key1);
            return new ParsedEvent(id, "key", label, "", 0.0);
        }

        // 5. Huion / vendor multi-axis or dial report (e.g. 5..12 bytes where a signed byte/int indicates dial direction,
        //    or fallback exact hex signature).
        String hex = toHex(data, n);
        String id = "usb:" + hex;
        // For short vendor dial packets that repeat on every tick (e.g. Huion dial packet 0x08 0xf1 ...),
        // treat packets whose second byte is 0xf1/0xf2 (Huion ring/dial tag) as non-deduped dial ticks!
        boolean isHuionDialTag = n >= 6 && (data[1] & 0xFF) >= 0xF0 && (data[1] & 0xFF) <= 0xF3;
        if (isHuionDialTag) {
            lastKeySignature = "";
            int tag = data[1] & 0xFF;
            int step = data[5] & 0xFF;
            String dir = step == 1 ? "+" : step == 2 ? "-" : String.valueOf(step);
            String axis = "huion_" + Integer.toHexString(tag);
            return new ParsedEvent(
                "dial:" + axis + ":" + dir,
                "dial",
                "USB Dial " + dir,
                axis,
                step == 2 ? -1.0 : 1.0
            );
        }

        if (id.equals(lastKeySignature)) return null;
        lastKeySignature = id;
        return new ParsedEvent(id, "key", "USB " + hex.toUpperCase(Locale.ROOT), "", 0.0);
    }
}
