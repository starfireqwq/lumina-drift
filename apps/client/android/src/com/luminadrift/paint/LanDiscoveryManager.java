package com.luminadrift.paint;

import android.content.Context;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.net.wifi.WifiManager;

import java.io.IOException;
import java.net.DatagramSocket;
import java.net.InetSocketAddress;
import java.util.ArrayDeque;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

import static java.nio.charset.StandardCharsets.UTF_8;

@SuppressWarnings("deprecation")
final class LanDiscoveryManager {
    private static final String TYPE = "_luminadrift._tcp.";
    private final NsdManager nsd;
    private final WifiManager wifi;
    private final Set<Scan> scans = new HashSet<>();
    private NsdManager.RegistrationListener registration;
    private boolean destroyed;

    LanDiscoveryManager(Context context) {
        Context app = context.getApplicationContext();
        nsd = (NsdManager)app.getSystemService(Context.NSD_SERVICE);
        wifi = (WifiManager)app.getSystemService(Context.WIFI_SERVICE);
    }

    // Each DNS TXT string (including key and '=') is limited to 255 bytes.
    private static String txt(String title) {
        int end = title.length();
        while (title.substring(0, end).getBytes(UTF_8).length > 249)
            end = title.offsetByCodePoints(end, -1);
        return title.substring(0, end);
    }

    synchronized void advertise(Map<String, String> room, int port) {
        unregister();
        if (destroyed || nsd == null || room == null || port <= 0) return;
        try {
            NsdServiceInfo info = new NsdServiceInfo();
            info.setServiceName("Lumina-" + room.get("roomCode"));
            info.setServiceType(TYPE);
            info.setPort(port);
            info.setAttribute("code", room.get("roomCode"));
            info.setAttribute("title", txt(room.get("title")));
            info.setAttribute("host", room.get("hostName"));
            info.setAttribute("online", room.getOrDefault("onlineCount", "1"));
            info.setAttribute("max", room.getOrDefault("maxMembers", "6"));
            info.setAttribute("pw", "true".equals(room.get("hasPassword")) ? "1" : "0");
            registration = new NsdManager.RegistrationListener() {
                public void onServiceRegistered(NsdServiceInfo service) {}
                public void onServiceUnregistered(NsdServiceInfo service) {}
                public void onRegistrationFailed(NsdServiceInfo service, int error) {}
                public void onUnregistrationFailed(NsdServiceInfo service, int error) {}
            };
            nsd.registerService(info, NsdManager.PROTOCOL_DNS_SD, registration);
        } catch (RuntimeException unavailable) { unregister(); }
    }

    private void unregister() {
        if (registration != null) {
            try { nsd.unregisterService(registration); } catch (RuntimeException ignored) {}
            registration = null;
        }
    }

    synchronized void reset() {
        unregister();
        for (Scan scan : scans) scan.close();
        scans.clear();
    }

    synchronized void stop() {
        destroyed = true;
        reset();
    }

    String discover(int timeoutMs) {
        int duration = Math.max(1, Math.min(timeoutMs, 10000));
        Scan scan = new Scan();
        try {
            synchronized (this) {
                if (destroyed) return "[]";
                scans.add(scan);
                scan.start();
            }
            long end = System.nanoTime() + duration * 1000000L;
            try {
                if (scan.socket != null)
                    LanSignalingServer.discoverUdp(scan.socket, LanSignalingServer.UDP_PORT, duration, scan.rooms);
            } catch (IOException | RuntimeException ignored) { /* mDNS can still complete. */ }
            scan.cancelled.await(Math.max(0L, end - System.nanoTime()), TimeUnit.NANOSECONDS);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        } finally {
            synchronized (this) {
                scans.remove(scan);
                scan.close();
            }
        }
        return "[" + String.join(",", scan.rooms.values()) + "]";
    }

    private static String attribute(NsdServiceInfo service, String key, String fallback) {
        byte[] data = service.getAttributes().get(key);
        return data == null ? fallback : new String(data, UTF_8);
    }

    private final class Scan implements NsdManager.DiscoveryListener {
        final Map<String, String> rooms = new ConcurrentHashMap<>();
        final CountDownLatch cancelled = new CountDownLatch(1);
        final ArrayDeque<NsdServiceInfo> pending = new ArrayDeque<>();
        WifiManager.MulticastLock lock;
        DatagramSocket socket;
        boolean discovering, resolving;

        void start() {
            try {
                lock = wifi.createMulticastLock("lumina-lan");
                lock.setReferenceCounted(false);
                lock.acquire();
            } catch (RuntimeException ignored) {}
            try {
                socket = new DatagramSocket(new InetSocketAddress("0.0.0.0", 0));
            } catch (IOException | SecurityException ignored) {}
            if (nsd != null) try {
                nsd.discoverServices(TYPE, NsdManager.PROTOCOL_DNS_SD, this);
                discovering = true;
            } catch (RuntimeException ignored) {}
        }

        synchronized void close() {
            if (cancelled.getCount() == 0) return;
            cancelled.countDown();
            pending.clear();
            try {
                if (socket != null) socket.close();
                if (discovering) nsd.stopServiceDiscovery(this);
            } catch (RuntimeException ignored) {
            } finally {
                try { if (lock != null && lock.isHeld()) lock.release(); }
                catch (RuntimeException ignored) {}
            }
        }

        public void onStartDiscoveryFailed(String type, int error) {}
        public void onStopDiscoveryFailed(String type, int error) {}
        public void onDiscoveryStarted(String type) {}
        public void onDiscoveryStopped(String type) {}
        public void onServiceLost(NsdServiceInfo info) {}
        public synchronized void onServiceFound(NsdServiceInfo info) {
            if (cancelled.getCount() == 0 || pending.size() >= 256) return;
            pending.add(info);
            resolveNext();
        }

        // Older NSD implementations only permit one outstanding resolution.
        private void resolveNext() {
            while (!resolving && !pending.isEmpty()) {
                resolving = true;
                try {
                    nsd.resolveService(pending.remove(), new NsdManager.ResolveListener() {
                        public void onResolveFailed(NsdServiceInfo info, int error) { resolved(null); }
                        public void onServiceResolved(NsdServiceInfo info) { resolved(info); }
                    });
                } catch (RuntimeException unavailable) { resolving = false; }
            }
        }

        private synchronized void resolved(NsdServiceInfo info) {
            if (cancelled.getCount() == 0) return;
            try {
                if (info == null || rooms.size() >= 256) return;
                Map<String, String> meta = new HashMap<>();
                meta.put("roomCode", attribute(info, "code", null));
                meta.put("title", attribute(info, "title", ""));
                meta.put("hostName", attribute(info, "host", ""));
                meta.put("onlineCount", attribute(info, "online", "1"));
                meta.put("maxMembers", attribute(info, "max", "6"));
                meta.put("hasPassword", attribute(info, "pw", "0"));
                LanSignalingServer.found(rooms, meta, info.getHost(), info.getPort(), "mdns");
            } catch (RuntimeException ignored) {
            } finally {
                resolving = false;
                resolveNext();
            }
        }
    }
}
