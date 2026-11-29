package com.luminadrift.paint;

import java.util.Locale;

/**
 * Cleartext policy shared by the WebView request interceptor and the JS bridge.
 * HTTP / WS is allowed only for loopback, private LAN ranges, link-local, Tailscale
 * (100.64.0.0/10, fd7a:115c:a1e0::/48 within fc00::/7, *.ts.net) and local-only names;
 * every public host must use HTTPS / WSS. Network security config cannot express
 * CIDR ranges, so the per-host decision lives here (pure Java, unit-tested on the JDK).
 */
final class NetworkPolicy {
    private NetworkPolicy() {}

    private static final String[] LOCAL_SUFFIXES = {
        ".localhost", ".local", ".lan", ".home.arpa", ".internal", ".ts.net",
    };

    static boolean isLoopbackHost(String rawHost) {
        String host = normalize(rawHost);
        if (host.isEmpty()) return false;
        if ("localhost".equals(host) || host.endsWith(".localhost") || "::1".equals(host)) return true;
        int[] ip = parseIpv4(host);
        return ip != null && ip[0] == 127;
    }

    /** True for hosts that may be reached over cleartext HTTP / WS. */
    static boolean isLocalHost(String rawHost) {
        String host = normalize(rawHost);
        if (host.isEmpty()) return false;
        if (isLoopbackHost(host)) return true;
        int[] ip = parseIpv4(host);
        if (ip != null) {
            if (ip[0] == 10) return true;
            if (ip[0] == 172 && ip[1] >= 16 && ip[1] <= 31) return true;
            if (ip[0] == 192 && ip[1] == 168) return true;
            if (ip[0] == 169 && ip[1] == 254) return true;
            return ip[0] == 100 && ip[1] >= 64 && ip[1] <= 127; // Tailscale / CGNAT
        }
        if (host.indexOf(':') >= 0) {
            // IPv6 literal: unique-local fc00::/7 (Tailscale fd7a:115c:a1e0::/48) and link-local fe80::/10
            String first = host.split(":", -1)[0];
            if (first.isEmpty() || first.length() > 4) return false;
            try {
                int head = Integer.parseInt(first, 16);
                return (head & 0xfe00) == 0xfc00 || (head & 0xffc0) == 0xfe80;
            } catch (NumberFormatException error) {
                return false;
            }
        }
        if (!isHostname(host)) return false;
        if (host.indexOf('.') < 0) return true; // single-label LAN names (mDNS / NetBIOS)
        for (String suffix : LOCAL_SUFFIXES) {
            if (host.endsWith(suffix)) return true;
        }
        return false;
    }

    /** True when a request with this scheme and host respects the HTTPS-on-public-hosts rule. */
    static boolean isAllowed(String scheme, String host) {
        String s = scheme == null ? "" : scheme.toLowerCase(Locale.ROOT);
        if ("http".equals(s) || "ws".equals(s)) return isLocalHost(host);
        return true;
    }

    private static String normalize(String rawHost) {
        if (rawHost == null) return "";
        String host = rawHost.trim().toLowerCase(Locale.ROOT);
        if (host.startsWith("[") && host.endsWith("]")) host = host.substring(1, host.length() - 1);
        int zone = host.indexOf('%');
        if (zone >= 0) host = host.substring(0, zone);
        while (host.endsWith(".")) host = host.substring(0, host.length() - 1);
        return host;
    }

    private static boolean isHostname(String host) {
        for (int i = 0; i < host.length(); i++) {
            char c = host.charAt(i);
            boolean ok = (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '.' || c == '_';
            if (!ok) return false;
        }
        return !host.startsWith(".") && !host.contains("..");
    }

    static int[] parseIpv4(String host) {
        String[] parts = host.split("\\.", -1);
        if (parts.length != 4) return null;
        int[] out = new int[4];
        for (int i = 0; i < 4; i++) {
            String part = parts[i];
            if (part.isEmpty() || part.length() > 3) return null;
            for (int j = 0; j < part.length(); j++) {
                char c = part.charAt(j);
                if (c < '0' || c > '9') return null;
            }
            int value = Integer.parseInt(part);
            if (value > 255) return null;
            out[i] = value;
        }
        return out;
    }
}
