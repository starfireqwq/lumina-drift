package com.luminadrift.paint;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * JDK-only self test for the Android native layer pieces that do not depend on the
 * Android framework: NetworkPolicy, NativeEvents, PalmRejectionFilter and
 * LocalBridgeServer. Run by apps/client/tests/v16-phase2-android-bridge.test.mts.
 *
 *   java NativeBridgeSelfTest          → unit assertions, prints "PASS <n>"
 *   java NativeBridgeSelfTest serve D  → starts a bridge server writing into folder D and
 *                                         prints "READY <port> <token>" for the JS bridge test
 */
public final class NativeBridgeSelfTest {
    private static int checks;
    static final String ORIGIN = "https://appassets.androidplatform.net";

    public static void main(String[] args) throws Exception {
        if (args.length >= 2 && "serve".equals(args[0])) {
            serve(new File(args[1]));
            return;
        }
        networkPolicy();
        nativeEvents();
        palmFilter();
        stylusNormalizer();
        stylusParallaxAndKalman();
        vendorStylusProtocol();
        nativeGamepadBridge();
        bridgeServer();
        testLanSignalingServer();
        testCloudSyncWebDavClient();
        System.out.println("PASS " + checks);
    }

    static void check(boolean condition, String label) {
        checks++;
        if (!condition) throw new AssertionError("FAILED: " + label);
    }

    // ---------------------------------------------------------------- NetworkPolicy
    static void networkPolicy() {
        String[] local = {
            "localhost", "127.0.0.1", "127.8.9.10", "::1", "[::1]", "10.0.0.5", "172.16.0.1", "172.31.255.255",
            "192.168.1.20", "169.254.3.4", "100.64.0.1", "100.127.255.254", "fd7a:115c:a1e0::1", "fe80::1%wlan0",
            "my-pc", "studio.local", "box.lan", "nas.home.arpa", "srv.internal", "pc.tailnet-abc.ts.net", "a.localhost",
        };
        for (String host : local) check(NetworkPolicy.isLocalHost(host), "local " + host);
        String[] publicHosts = {
            "example.com", "8.8.8.8", "172.32.0.1", "172.15.0.1", "100.128.0.1", "100.63.0.1", "192.169.0.1",
            "192.168.1.1.evil.com", "local.example.com", "2001:4860::8888", "evil.com.", "", "1.2.3", "256.1.1.1",
            "ts.net.evil.com",
        };
        for (String host : publicHosts) check(!NetworkPolicy.isLocalHost(host), "public " + host);
        check(NetworkPolicy.isLoopbackHost("127.0.0.1") && !NetworkPolicy.isLoopbackHost("192.168.0.1"), "loopback");
        check(NetworkPolicy.isAllowed("https", "example.com"), "https public allowed");
        check(NetworkPolicy.isAllowed("wss", "example.com"), "wss public allowed");
        check(!NetworkPolicy.isAllowed("http", "example.com"), "http public blocked");
        check(!NetworkPolicy.isAllowed("ws", "example.com"), "ws public blocked");
        check(NetworkPolicy.isAllowed("http", "192.168.0.8"), "http lan allowed");
        check(NetworkPolicy.isAllowed("data", null), "data allowed");
    }

    // ---------------------------------------------------------------- NativeEvents
    static void nativeEvents() {
        check(NativeEvents.memoryPressureDetail(NativeEvents.TRIM_MEMORY_UI_HIDDEN) == null, "ui hidden ignored");
        check(NativeEvents.memoryPressureDetail(0) == null, "level 0 ignored");
        String complete = NativeEvents.memoryPressureDetail(NativeEvents.TRIM_MEMORY_COMPLETE);
        check(complete.contains("\"critical\"") && complete.contains("0.75"), "complete critical");
        String background = NativeEvents.memoryPressureDetail(NativeEvents.TRIM_MEMORY_BACKGROUND);
        check(background.contains("\"moderate\"") && background.contains("0.35"), "background moderate");
        String running = NativeEvents.memoryPressureDetail(NativeEvents.TRIM_MEMORY_RUNNING_CRITICAL);
        check(running.contains("\"critical\""), "running critical");
        check(NativeEvents.memoryPressureDetail(NativeEvents.TRIM_MEMORY_RUNNING_LOW).contains("0.50"), "running low ratio");
        String script = NativeEvents.memoryPressureScript(NativeEvents.TRIM_MEMORY_MODERATE);
        check(script.startsWith("window.dispatchEvent(new CustomEvent(\"lumina-memory-pressure\""), "pressure event name");
        check(NativeEvents.lowMemoryScript().contains("android-low-memory"), "low memory source");
        check(NativeEvents.pauseScript().contains("lumina-app-pause") && NativeEvents.pauseScript().contains("pagehide"), "pause script");
        check(NativeEvents.quote("a\"b\\c\n</script> ").equals("\"a\\\"b\\\\c\\n\\u003c/script\\u003e\\u2028\""), "quote escapes");
        String prepared = NativeEvents.savePreparedScript("t", "abc", false, null);
        check(prepared.contains("lumina-native-save-prepared") && prepared.contains("\"ticket\":\"t\"")
            && prepared.contains("\"session\":\"abc\""), "prepared save event");
        check(NativeEvents.savePreparedScript("t", null, true, null).contains("\"canceled\":true"), "picker canceled");
        check(NativeEvents.savePreparedScript("t", null, false, "a\"b").contains("\"error\":\"a\\\"b\""), "picker error escaped");
        String progress = NativeEvents.progressScript("abc", "write", 50, 100);
        check(progress.contains("\"session\":\"abc\"") && progress.contains("\"done\":50") && progress.contains("\"total\":100"), "progress detail");
    }

    // ---------------------------------------------------------------- PalmRejectionFilter
    static final int F = PalmRejectionFilter.TOOL_FINGER;
    static final int S = PalmRejectionFilter.TOOL_STYLUS;
    static final int P = PalmRejectionFilter.TOOL_PALM;

    static List<PalmRejectionFilter.Emit> ev(PalmRejectionFilter f, int action, int index, int[] ids, int[] tools,
                                              float[] majors, long t) {
        return f.onEvent(action, index, ids.length, ids, tools, majors, t, false);
    }

    static void palmFilter() {
        final int DOWN = PalmRejectionFilter.ACTION_DOWN, UP = PalmRejectionFilter.ACTION_UP;
        final int MOVE = PalmRejectionFilter.ACTION_MOVE, PDOWN = PalmRejectionFilter.ACTION_POINTER_DOWN;
        final int PUP = PalmRejectionFilter.ACTION_POINTER_UP, CANCEL = PalmRejectionFilter.ACTION_CANCEL;
        float large = 120f, small = 20f;

        // 1. Plain finger stroke without stylus: zero-copy pass-through.
        PalmRejectionFilter f = new PalmRejectionFilter(76f);
        check(ev(f, DOWN, 0, new int[] {0}, new int[] {F}, new float[] {large}, 1000) == PalmRejectionFilter.PASS, "finger down pass");
        check(ev(f, MOVE, 0, new int[] {0}, new int[] {F}, new float[] {large}, 1010) == PalmRejectionFilter.PASS, "finger move pass");
        check(ev(f, UP, 0, new int[] {0}, new int[] {F}, new float[] {large}, 1020) == PalmRejectionFilter.PASS, "finger up pass");

        // 2. TOOL_TYPE_PALM is always withheld.
        f = new PalmRejectionFilter(76f);
        check(ev(f, DOWN, 0, new int[] {3}, new int[] {P}, new float[] {small}, 0) == PalmRejectionFilter.DROP, "palm down drop");
        check(ev(f, MOVE, 0, new int[] {3}, new int[] {P}, new float[] {small}, 10) == PalmRejectionFilter.DROP, "palm move drop");
        check(ev(f, UP, 0, new int[] {3}, new int[] {P}, new float[] {small}, 20) == PalmRejectionFilter.DROP, "palm up drop");
        check(f.rejectedPalms() == 1, "palm counted");

        // 3. Large single finger within 500 ms of stylus hover is withheld; after the window it passes.
        f = new PalmRejectionFilter(76f);
        f.noteStylus(1000);
        check(ev(f, DOWN, 0, new int[] {0}, new int[] {F}, new float[] {large}, 1300) == PalmRejectionFilter.DROP, "large finger in window drop");
        check(ev(f, UP, 0, new int[] {0}, new int[] {F}, new float[] {large}, 1350) == PalmRejectionFilter.DROP, "large finger up drop");
        check(ev(f, DOWN, 0, new int[] {1}, new int[] {F}, new float[] {large}, 1501) == PalmRejectionFilter.PASS, "large finger after window pass");
        ev(f, UP, 0, new int[] {1}, new int[] {F}, new float[] {large}, 1510);
        f.noteStylus(2000);
        check(ev(f, DOWN, 0, new int[] {2}, new int[] {F}, new float[] {small}, 2100) == PalmRejectionFilter.PASS, "small finger in window pass");
        ev(f, UP, 0, new int[] {2}, new int[] {F}, new float[] {small}, 2110);

        // 4. Palm rests first, then the pen lands: only the pen reaches the WebView (re-packed events).
        f = new PalmRejectionFilter(76f);
        check(ev(f, DOWN, 0, new int[] {0}, new int[] {P}, new float[] {large}, 0) == PalmRejectionFilter.DROP, "palm first drop");
        List<PalmRejectionFilter.Emit> out = ev(f, PDOWN, 1, new int[] {0, 1}, new int[] {P, S}, new float[] {large, 2}, 50);
        check(out.size() == 1 && out.get(0).action == DOWN && out.get(0).pointerIds.length == 1 && out.get(0).pointerIds[0] == 1, "pen becomes DOWN");
        out = ev(f, MOVE, 0, new int[] {0, 1}, new int[] {P, S}, new float[] {large, 2}, 60);
        check(out.size() == 1 && out.get(0).action == MOVE && out.get(0).pointerIds.length == 1 && out.get(0).pointerIds[0] == 1, "move keeps pen only");
        out = ev(f, PUP, 1, new int[] {0, 1}, new int[] {P, S}, new float[] {large, 2}, 70);
        check(out.size() == 1 && out.get(0).action == UP && out.get(0).pointerIds[0] == 1, "pen up becomes UP");
        check(ev(f, UP, 0, new int[] {0}, new int[] {P}, new float[] {large}, 80) == PalmRejectionFilter.DROP, "palm up after pen drop");

        // 5. Two-finger gesture keeps working even when the first finger is large in the stylus window.
        f = new PalmRejectionFilter(76f);
        f.noteStylus(0);
        check(ev(f, DOWN, 0, new int[] {0}, new int[] {F}, new float[] {large}, 100) == PalmRejectionFilter.DROP, "pinch first held");
        out = ev(f, PDOWN, 1, new int[] {0, 1}, new int[] {F, F}, new float[] {large, small}, 150);
        check(out.size() == 2 && out.get(0).action == DOWN && out.get(0).pointerIds[0] == 0
            && out.get(1).action == PDOWN && out.get(1).pointerIds.length == 2 && out.get(1).actionIndex() == 1, "held finger restored for pinch");
        check(ev(f, MOVE, 0, new int[] {0, 1}, new int[] {F, F}, new float[] {large, small}, 160) == PalmRejectionFilter.PASS, "pinch move pass");
        check(ev(f, PDOWN, 2, new int[] {0, 1, 2}, new int[] {F, F, F}, new float[] {large, small, small}, 170) == PalmRejectionFilter.PASS, "third finger pass");
        check(ev(f, PUP, 2, new int[] {0, 1, 2}, new int[] {F, F, F}, new float[] {large, small, small}, 180) == PalmRejectionFilter.PASS, "third finger up pass");

        // 6. A resting large contact that is joined much later stays withheld (palm + tap).
        f = new PalmRejectionFilter(76f);
        f.noteStylus(0);
        ev(f, DOWN, 0, new int[] {0}, new int[] {F}, new float[] {large}, 100);
        out = ev(f, PDOWN, 1, new int[] {0, 1}, new int[] {F, F}, new float[] {large, small}, 800);
        check(out.size() == 1 && out.get(0).action == DOWN && out.get(0).pointerIds.length == 1 && out.get(0).pointerIds[0] == 1, "late finger alone");

        // 7. Digitizer re-classifies a delivered finger as palm mid-gesture → cancel.
        f = new PalmRejectionFilter(76f);
        ev(f, DOWN, 0, new int[] {0}, new int[] {F}, new float[] {small}, 0);
        out = ev(f, MOVE, 0, new int[] {0}, new int[] {P}, new float[] {large}, 16);
        check(out.size() == 1 && out.get(0).action == CANCEL, "reclassified palm cancels");
        check(ev(f, MOVE, 0, new int[] {0}, new int[] {P}, new float[] {large}, 32) == PalmRejectionFilter.DROP, "after cancel drop");

        // 8. Four-finger tap without stylus is untouched.
        f = new PalmRejectionFilter(76f);
        check(ev(f, DOWN, 0, new int[] {0}, new int[] {F}, new float[] {small}, 0) == PalmRejectionFilter.PASS, "4f down");
        for (int n = 2; n <= 4; n++) {
            int[] ids = new int[n];
            int[] tools = new int[n];
            float[] majors = new float[n];
            for (int i = 0; i < n; i++) { ids[i] = i; tools[i] = F; majors[i] = small; }
            check(ev(f, PDOWN, n - 1, ids, tools, majors, n) == PalmRejectionFilter.PASS, "4f pointer down " + n);
        }
    }

    // ---------------------------------------------------------------- LocalBridgeServer
    static final class FolderTarget implements LocalBridgeServer.SaveTarget {
        final File folder;
        final Map<String, File> sessions = new ConcurrentHashMap<>();
        final AtomicInteger counter = new AtomicInteger();
        volatile boolean cancelNext;

        FolderTarget(File folder) { this.folder = folder; }

        @Override public String prepare(String name, String existing, boolean onlyExisting, long size) throws Exception {
            if (onlyExisting && (existing == null || existing.isEmpty())) throw new Exception("上次的儲存位置已無法存取，請另存新檔。");
            if (cancelNext) { cancelNext = false; return null; }
            String id = "session" + counter.incrementAndGet() + "abcdef";
            sessions.put(id, new File(folder, existing != null && !existing.isEmpty() ? new File(existing).getName() : name));
            return id;
        }

        @Override public String store(String session, InputStream body, long length, LocalBridgeServer.Progress progress) throws Exception {
            File file = sessions.remove(session);
            if (file == null) throw new Exception("儲存工作已失效，請重新儲存。");
            byte[] buffer = new byte[8192];
            long done = 0;
            try (OutputStream out = new FileOutputStream(file)) {
                int n;
                while ((n = body.read(buffer)) != -1) {
                    out.write(buffer, 0, n);
                    done += n;
                    progress.report("receive", done, length);
                }
            }
            progress.report("write", length, length);
            return file.getAbsolutePath();
        }

        @Override public void discard(String session) { sessions.remove(session); }
    }

    static final class Reply {
        int status;
        Map<String, String> headers = new ConcurrentHashMap<>();
        String body;
    }

    static Reply http(int port, String method, String path, Map<String, String> headers, byte[] body) throws Exception {
        try (Socket socket = new Socket("127.0.0.1", port)) {
            socket.setSoTimeout(10000);
            StringBuilder head = new StringBuilder(method + " " + path + " HTTP/1.1\r\n");
            boolean hasHost = false;
            for (Map.Entry<String, String> h : headers.entrySet()) {
                head.append(h.getKey()).append(": ").append(h.getValue()).append("\r\n");
                if (h.getKey().equalsIgnoreCase("host")) hasHost = true;
            }
            if (!hasHost) head.append("Host: 127.0.0.1:").append(port).append("\r\n");
            if (body != null) head.append("Content-Length: ").append(body.length).append("\r\n");
            head.append("\r\n");
            OutputStream out = socket.getOutputStream();
            out.write(head.toString().getBytes(StandardCharsets.ISO_8859_1));
            if (body != null) out.write(body);
            out.flush();
            ByteArrayOutputStream raw = new ByteArrayOutputStream();
            InputStream in = socket.getInputStream();
            byte[] buffer = new byte[4096];
            int n;
            while ((n = in.read(buffer)) != -1) raw.write(buffer, 0, n);
            String text = new String(raw.toByteArray(), StandardCharsets.UTF_8);
            int split = text.indexOf("\r\n\r\n");
            Reply reply = new Reply();
            String[] lines = text.substring(0, split).split("\r\n");
            reply.status = Integer.parseInt(lines[0].split(" ")[1]);
            for (int i = 1; i < lines.length; i++) {
                int colon = lines[i].indexOf(':');
                reply.headers.put(lines[i].substring(0, colon).trim().toLowerCase(), lines[i].substring(colon + 1).trim());
            }
            reply.body = text.substring(split + 4);
            return reply;
        }
    }

    static Map<String, String> headers(String... pairs) {
        Map<String, String> map = new java.util.LinkedHashMap<>();
        for (int i = 0; i + 1 < pairs.length; i += 2) map.put(pairs[i], pairs[i + 1]);
        return map;
    }

    private static final class LanClient implements java.io.Closeable {
        final Socket socket;
        final java.io.DataInputStream in;
        final java.io.DataOutputStream out;

        LanClient(int port, String id, String role, int expected) throws Exception {
            socket = new Socket("127.0.0.1", port);
            try {
                socket.setSoTimeout(3000);
                in = new java.io.DataInputStream(socket.getInputStream());
                out = new java.io.DataOutputStream(socket.getOutputStream());
                out.writeBytes("GET /room/ab12cd?peerId=" + id + "&role=" + role + "&name=Test%20" + id
                    + " HTTP/1.1\r\nHost: 127.0.0.1:" + port + "\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                    + "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n");
                StringBuilder response = new StringBuilder();
                while (response.indexOf("\r\n\r\n") < 0) response.append((char)in.readUnsignedByte());
                check(response.toString().startsWith("HTTP/1.1 " + expected + " "), "LAN upgrade " + expected);
                if (expected == 101) check(response.indexOf("Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=") >= 0,
                    "LAN RFC 6455 accept");
            } catch (Throwable error) {
                socket.close();
                throw error;
            }
        }

        void write(int first, String text) throws Exception {
            byte[] data = text.getBytes(StandardCharsets.UTF_8);
            out.writeByte(first);
            if (data.length < 126) out.writeByte(128 | data.length);
            else { out.writeByte(128 | 126); out.writeShort(data.length); }
            byte[] mask = {12, 34, 56, 78};
            out.write(mask);
            for (int i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
            out.write(data);
        }

        String read(int opcode) throws Exception {
            check(in.readUnsignedByte() == (128 | opcode), "LAN response opcode");
            int length = in.readUnsignedByte();
            check(length <= 126, "LAN unmasked server frame");
            if (length == 126) length = in.readUnsignedShort();
            byte[] data = new byte[length];
            in.readFully(data);
            return new String(data, StandardCharsets.UTF_8);
        }

        public void close() throws java.io.IOException { socket.close(); }
    }

    static void testCloudSyncWebDavClient() throws Exception {
        for (String url : new String[]{"http://169.254.169.254/", "https://169.254.1.2", "https://metadata.google.internal",
                "http://example.com", "file:///etc/passwd", "https://a:b@example.com", "https://[::]", "http://0.0.0.0",
                "https://[::ffff:169.254.169.254]", "http://localhost/%2e%2e"}) {
            try { CloudSyncWebDavClient.validateEndpoint(url); throw new AssertionError(url); }
            catch (IllegalArgumentException expected) { check(true, url); }
        }
        for (String url : new String[]{"http://[::1]", "http://localhost", "http://box.local", "http://100.127.1.2",
                "http://172.31.1.2", "https://example.com"}) CloudSyncWebDavClient.validateEndpoint(url);
        for (String name : new String[]{"../x.lumina", "sub/a.lumina", "x.exe", "x:y.lumina", "a\\b.lumina", "a\0.lumina"})
            check(!CloudSyncWebDavClient.isSafeSyncFileName(name), name);
        String bundlePrefix = "lumina-settings-bundle.conflict-20261228-143022-";
        String maxDevice = String.join("", java.util.Collections.nCopies(180 - bundlePrefix.length() - ".json".length(), "a"));
        for (String valid : new String[]{"lumina-settings-bundle.json", ".lumina-sync-index.json",
                bundlePrefix + "Dev_1-West.json", ".lumina-sync-index.conflict-20261228-143022-Dev_1-West.json",
                bundlePrefix + maxDevice + ".json"}) {
            check(CloudSyncWebDavClient.isSafeSyncFileName(valid), valid);
        }
        for (String invalid : new String[]{"other.conflict-20261228-143022-dev.json",
                "lumina-settings-bundle.conflict-2026128-143022-dev.json",
                ".lumina-sync-index.conflict-20261228-14302-dev.json", ".lumina-sync-index.conflict-20261228-143022-.json",
                bundlePrefix + "dev.JSON", bundlePrefix + "dev.json.bak", bundlePrefix + "dev.json\u2028",
                bundlePrefix + "../dev.json", bundlePrefix + "dev\\escape.json", bundlePrefix + "dev%2fescape.json",
                bundlePrefix + "裝置.json", bundlePrefix + maxDevice + "a.json"}) {
            check(!CloudSyncWebDavClient.isSafeSyncFileName(invalid), invalid);
        }
        String name = "圖+稿.lumina";
        String path = "/dav/a/b/%E5%9C%96%2B%E7%A8%BF.lumina";
        byte[] payload = {0, 10, 13, -1};
        try (java.net.ServerSocket server = new java.net.ServerSocket(0, 8, java.net.InetAddress.getByName("127.0.0.1"))) {
            server.setSoTimeout(5000);
            java.util.concurrent.FutureTask<Void> mock = new java.util.concurrent.FutureTask<>(() -> {
                String[] methods = {"PROPFIND", "MKCOL", "MKCOL", "PROPFIND", "MKCOL", "MKCOL", "PUT", "PROPFIND", "GET", "DELETE"};
                for (int i = 0; i < methods.length; i++) try (Socket peer = server.accept()) {
                    peer.setSoTimeout(5000);
                    InputStream in = peer.getInputStream();
                    StringBuilder headers = new StringBuilder();
                    while (!headers.toString().endsWith("\r\n\r\n")) {
                        int b = in.read();
                        if (b < 0 || headers.length() > 8192) throw new AssertionError("Bad headers");
                        headers.append((char)b);
                    }
                    String request = headers.toString();
                    String target = i == 1 || i == 4 ? "/dav/a/" : i == 6 || i >= 8 ? path : "/dav/a/b/";
                    if (!request.startsWith(methods[i] + " " + target + " HTTP/1.1\r\n")
                            || !request.contains("Authorization: Basic dTpw\r\n")) throw new AssertionError("DAV request " + i);
                    if (i == 6) for (byte b : payload) if (in.read() != (b & 255)) throw new AssertionError("PUT bytes");
                    int status = i == 0 ? 404 : i == 4 || i == 5 ? 405 : i == 7 ? 207 : 200;
                    String xml = "<d:multistatus xmlns:d='DAV:' xmlns:x='urn:x'><d:response><d:href>" + path
                        + "</d:href><x:getcontentlength>4</x:getcontentlength><d:getetag>abc</d:getetag></d:response>"
                        + "<d:response><d:href>/dav/a/b/dir.lumina</d:href><d:collection/></d:response></d:multistatus>";
                    OutputStream out = peer.getOutputStream();
                    String body = i == 7 ? xml : "";
                    String framing = i == 8 ? "Transfer-Encoding: chunked\r\n\r\n2;part=1\r\n"
                            : "Content-Length: " + body.length() + "\r\n\r\n" + body;
                    out.write(("HTTP/1.1 " + status + " Mock\r\n" + framing).getBytes(StandardCharsets.US_ASCII));
                    if (i == 8) {
                        out.write(payload, 0, 2);
                        out.write("\r\n2\r\n".getBytes(StandardCharsets.US_ASCII));
                        out.write(payload, 2, 2);
                        out.write("\r\n0\r\nX-End: ok\r\n\r\n".getBytes(StandardCharsets.US_ASCII));
                    }
                }
                return null;
            });
            Thread worker = new Thread(mock);
            worker.setDaemon(true);
            worker.start();
            CloudSyncWebDavClient client = new CloudSyncWebDavClient("http://127.0.0.1:" + server.getLocalPort() + "/dav", "a/b", "u", "p");
            check(client.testConnection(), "DAV connect");
            client.uploadFile(name, new java.io.ByteArrayInputStream(payload), payload.length, "application/octet-stream");
            String list = client.listFiles();
            check(list.contains(name) && list.contains("\"size\":4") && list.contains("abc") && !list.contains("dir.lumina"), "DAV list");
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            client.downloadFile(name, out);
            check(java.util.Arrays.equals(payload, out.toByteArray()), "DAV GET");
            client.deleteFile(name);
            mock.get(5, java.util.concurrent.TimeUnit.SECONDS);
        }
    }

    static void testLanSignalingServer() throws Exception {
        String ip = "127.0.0.1";
        LanSignalingServer server = new LanSignalingServer(ip, 0);
        Map<String, String> meta = headers("roomCode", "ab12cd", "title", "Sketch \"A\"", "hostName", "畫家",
            "hasPassword", "true", "secret", "private");
        int port, udp;
        try {
            server.start(meta);
            port = server.port();
            udp = server.udpPort();
            check(port > 0 && udp > 0 && server.status().contains("\"primaryUrl\":\"http://" + ip + ":" + port + "\""),
                "LAN dynamic ports");
            server.update(headers("onlineCount", "2"));
            for (String path : new String[]{"/health", "/lan-info", "*"}) {
                boolean options = path.equals("*");
                Reply reply = http(port, options ? "OPTIONS" : "GET", path, headers(), null);
                check(reply.status == (options ? 204 : 200) && "*".equals(reply.headers.get("access-control-allow-origin"))
                    && "no-store".equals(reply.headers.get("cache-control")), "LAN HTTP " + path);
                if (!options) check(reply.body.contains("\"roomCode\":\"AB12CD\"") && !reply.body.contains("private")
                    && reply.body.contains(path.equals("/health") ? "lumina-lan-signaling" : "http://" + ip + ":" + port),
                    "LAN public room metadata");
            }
            try (java.net.DatagramSocket scan = new java.net.DatagramSocket(new java.net.InetSocketAddress(ip, 0))) {
                Map<String, String> results = new ConcurrentHashMap<>();
                LanSignalingServer.discoverUdp(scan, udp, 350, results);
                String room = results.get("http://" + ip + ":" + port + "/AB12CD");
                check(room != null && room.contains("\"source\":\"udp\"") && room.contains("\"onlineCount\":2")
                    && room.contains("\"title\":\"Sketch \\\"A\\\"\"") && room.contains("畫家")
                    && room.contains("\"hasPassword\":true") && !room.contains("private"), "LAN UDP round trip");
                LanSignalingServer.found(results, meta, java.net.InetAddress.getByName(ip), port, "mdns");
                check(results.size() == 1 && results.containsValue(room), "LAN discovery deduplication");
            }
            try (LanClient empty = new LanClient(port, "g", "guest", 404)) {}
            try (LanClient host = new LanClient(port, "h", "host", 101)) {
                try (LanClient guest = new LanClient(port, "g", "guest", 101)) {
                    String joined = host.read(1);
                    check(joined.contains("peer_joined") && joined.contains("Test g") && guest.read(1).contains("Test h"),
                        "LAN mutual peer_joined");
                    guest.write(129, "{\"type\":\"ping\"}");
                    check(guest.read(1).equals("{\"type\":\"pong\"}"), "LAN ping");
                    String sdp = new String(new char[256]).replace('\0', 'x');
                    guest.write(129, "{\"type\":\"signal\",\"toPeerId\":\"h\",\"fromPeerId\":\"forged\",\"data\":{\"sdp\":\"" + sdp + "\"}}");
                    String signal = host.read(1);
                    check(signal.contains(sdp) && signal.contains("\"fromPeerId\":\"g\"") && !signal.contains("forged"),
                        "LAN extended masked signal");
                    host.write(129, new String(new char[32769]).replace('\0', 'x'));
                    check(host.read(1).contains("PAYLOAD_TOO_LARGE"), "LAN payload limit");
                    host.write(1, "{\"type\":");
                    host.write(137, "hello");
                    check(host.read(10).equals("hello"), "LAN control ping");
                    host.write(128, "\"ping\"}");
                    check(host.read(1).contains("pong"), "LAN fragmented text after rejected message");
                    guest.write(136, "");
                    check(guest.read(8).isEmpty(), "LAN close handshake");
                }
                check(host.read(1).contains("\"peer_left\""), "LAN peer_left");
                try (LanClient a = new LanClient(port, "a", "guest", 101);
                     LanClient b = new LanClient(port, "b", "guest", 101);
                     LanClient c = new LanClient(port, "c", "guest", 101);
                     LanClient d = new LanClient(port, "d", "guest", 101);
                     LanClient e = new LanClient(port, "e", "guest", 101);
                     LanClient full = new LanClient(port, "f", "guest", 409)) {}
            }
        } finally { server.stop(); }
        try (java.net.ServerSocket tcp = new java.net.ServerSocket();
             java.net.DatagramSocket freed = bindReleasedUdpPort(ip, udp)) {
            tcp.setReuseAddress(true);
            tcp.bind(new java.net.InetSocketAddress(ip, port));
            check(tcp.isBound() && freed.isBound() && server.port() == 0, "LAN released ports");
            LanSignalingServer fallback = new LanSignalingServer(ip, udp);
            try {
                fallback.start(meta);
                check(fallback.udpPort() == -1 && http(fallback.port(), "GET", "/health", headers(), null).status == 200,
                    "LAN UDP bind failure preserves TCP");
            } finally { fallback.stop(); }
        }
    }

    private static java.net.DatagramSocket bindReleasedUdpPort(String ip, int port)
            throws java.net.SocketException, InterruptedException {
        java.net.InetSocketAddress address = new java.net.InetSocketAddress(ip, port);
        long deadline = System.nanoTime() + 1_000_000_000L;
        java.net.BindException firstFailure = null;
        do {
            try {
                return new java.net.DatagramSocket(address);
            } catch (java.net.BindException failure) {
                if (firstFailure == null) firstFailure = failure;
            }
            Thread.sleep(10);
        } while (System.nanoTime() - deadline < 0);
        throw firstFailure;
    }

    static void bridgeServer() throws Exception {
        File folder = Files.createTempDirectory("lumina-bridge-test").toFile();
        FolderTarget target = new FolderTarget(folder);
        final AtomicInteger progressEvents = new AtomicInteger();
        LocalBridgeServer server = new LocalBridgeServer(ORIGIN, target,
            (session, phase, done, total) -> progressEvents.incrementAndGet(), 1024 * 1024);
        server.start();
        int port = server.awaitPort(3000);
        String token = server.token();
        check(port > 0, "server port");
        check(token.matches("[0-9a-f]{64}"), "256-bit token");
        try {
            Reply preflight = http(port, "OPTIONS", "/v1/save/prepare", headers("Origin", ORIGIN,
                "Access-Control-Request-Method", "POST", "Access-Control-Request-Headers", "x-lumina-bridge-token",
                "Access-Control-Request-Private-Network", "true"), null);
            check(preflight.status == 204, "preflight 204");
            check(ORIGIN.equals(preflight.headers.get("access-control-allow-origin")), "preflight allow origin");
            check("true".equals(preflight.headers.get("access-control-allow-private-network")), "preflight PNA");
            check(preflight.headers.get("access-control-allow-headers").toLowerCase().contains("x-lumina-bridge-token"), "preflight headers");

            check(http(port, "OPTIONS", "/v1/ping", headers("Origin", "https://evil.example"), null).status == 403, "foreign preflight 403");
            check(http(port, "GET", "/v1/ping", headers("Origin", ORIGIN), null).status == 401, "missing token 401");
            check(http(port, "GET", "/v1/ping", headers("Origin", ORIGIN, "X-Lumina-Bridge-Token", token.substring(1) + "0"), null).status == 401, "wrong token 401");
            check(http(port, "GET", "/v1/ping", headers("Origin", "https://evil.example", "X-Lumina-Bridge-Token", token), null).status == 403, "foreign origin 403");
            check(http(port, "GET", "/v1/ping", headers("X-Lumina-Bridge-Token", token), null).status == 403, "no origin 403");
            check(http(port, "GET", "/v1/ping", headers("Host", "evil.example:" + port, "Origin", ORIGIN, "X-Lumina-Bridge-Token", token), null).status == 421, "dns rebinding host 421");
            Reply ping = http(port, "GET", "/v1/ping", headers("Origin", ORIGIN, "X-Lumina-Bridge-Token", token), null);
            check(ping.status == 200 && ping.body.contains("\"ok\":true"), "ping ok");
            check(ORIGIN.equals(ping.headers.get("access-control-allow-origin")), "ping cors");

            Map<String, String> auth = headers("Origin", ORIGIN, "X-Lumina-Bridge-Token", token);
            Reply tooBig = http(port, "POST", "/v1/save/prepare?name=a.lumina&size=" + (2 * 1024 * 1024), auth, null);
            check(tooBig.status == 413, "oversize 413");
            Reply onlyExisting = http(port, "POST", "/v1/save/prepare?name=a.lumina&size=3&onlyExisting=1", auth, null);
            check(onlyExisting.status == 500 && onlyExisting.body.contains("另存新檔"), "onlyExisting error message");
            target.cancelNext = true;
            Reply canceled = http(port, "POST", "/v1/save/prepare?name=a.lumina&size=3", auth, null);
            check(canceled.status == 200 && canceled.body.contains("\"saved\":false"), "picker canceled");

            byte[] payload = new byte[300_000];
            for (int i = 0; i < payload.length; i++) payload[i] = (byte) (i * 31 + 7);
            Reply prepared = http(port, "POST", "/v1/save/prepare?name=%E6%B5%81%E5%85%89.lumina&size=" + payload.length, auth, null);
            check(prepared.status == 200 && prepared.body.contains("\"session\""), "prepare session");
            String session = prepared.body.replaceAll(".*\"session\":\"([^\"]+)\".*", "$1");
            Map<String, String> put = headers("Origin", ORIGIN, "X-Lumina-Bridge-Token", token, "Content-Type", "application/octet-stream");
            Reply stored = http(port, "PUT", "/v1/save/" + session, put, payload);
            check(stored.status == 200 && stored.body.contains("\"saved\":true"), "put saved");
            File written = new File(folder, "流光.lumina");
            check(written.isFile() && java.util.Arrays.equals(Files.readAllBytes(written.toPath()), payload), "bytes identical");
            check(progressEvents.get() >= 2, "progress reported");
            Reply replay = http(port, "PUT", "/v1/save/" + session, put, new byte[] {1, 2, 3});
            check(replay.status == 500 && replay.body.contains("失效"), "session single use");
            check(http(port, "PUT", "/v1/save/bad", put, new byte[] {1}).status == 404, "malformed session 404");
            Reply prepared2 = http(port, "POST", "/v1/save/prepare?name=b.lumina&size=1", auth, null);
            String session2 = prepared2.body.replaceAll(".*\"session\":\"([^\"]+)\".*", "$1");
            check(http(port, "DELETE", "/v1/save/" + session2, auth, null).status == 200, "delete ok");
            check(!target.sessions.containsKey(session2), "delete discards session");
            check(http(port, "GET", "/nope", auth, null).status == 404, "unknown route 404");
        } finally {
            server.stop();
        }
    }

    // ---------------------------------------------------------------- StylusInputNormalizer
    static void stylusNormalizer() {
        StylusInputNormalizer n = new StylusInputNormalizer();

        // selectRawPressure prefers analog AXIS_PRESSURE when getPressure() is flat 0 or 1.
        check(Math.abs(StylusInputNormalizer.selectRawPressure(1.0f, 0.32f) - 0.32f) < 1e-4f, "axis beats flat 1");
        check(Math.abs(StylusInputNormalizer.selectRawPressure(0.0f, 0.25f) - 0.25f) < 1e-4f, "axis beats flat 0");
        check(Math.abs(StylusInputNormalizer.selectRawPressure(0.60f, 0.30f) - 0.60f) < 1e-4f, "analog getPressure kept");

        // Normalization for range > 1.0 (e.g. 16383 levels), Android heavy-press overdrive (1.06..1.5),
        // and raw HID > 16 without declared range.
        check(Math.abs(n.normalizePressure(10, 8191.5f, true, 0f, 16383f) - 0.5f) < 0.001f, "range 16383 normalized");
        check(Math.abs(n.normalizePressure(13, 1.08f, true, 0f, 1f) - 1.0f) < 1e-4f, "heavy press 1.08 clamps cleanly to 1.0");
        check(Math.abs(n.normalizePressure(13, 1.45f, false, 0f, 1f) - 1.0f) < 1e-4f, "heavy press 1.45 clamps cleanly to 1.0");
        check(Math.abs(n.normalizePressure(11, 3000f, false, 0f, 1f) - (3000f / 4095f)) < 0.01f, "unnormalized 4095 peak learned");
        check(Math.abs(n.normalizePressure(11, 2047.5f, false, 0f, 1f) - 0.5f) < 0.01f, "unnormalized 4095 scale normalized");
        check(Math.abs(n.normalizePressure(12, 0.42f, true, 0f, 1f) - 0.42f) < 1e-4f, "normal 0..1 preserved");

        // Built-in phone bare finger stays TOOL_FINGER even when toggle is ON.
        n.setConvertPressureTouchToStylus(true);
        int phoneFinger = n.resolveToolType(1, F, StylusInputNormalizer.SOURCE_TOUCHSCREEN,
            false, false, true, 0f, 1f, 1.0f, 1.0f, 45f, 1);
        check(phoneFinger == F, "built-in finger stays finger");

        // External USB pen display downgraded to TOOL_FINGER is promoted automatically even with toggle OFF.
        n.setConvertPressureTouchToStylus(false);
        int huionFinger = n.resolveToolType(20, F, StylusInputNormalizer.SOURCE_TOUCHSCREEN,
            true, false, true, 0f, 1f, 0.35f, 0.35f, 0f, 1);
        check(huionFinger == S, "external pressure finger promoted to stylus");

        // External USB pen display downgraded to TOOL_MOUSE is promoted automatically and strips SOURCE_MOUSE.
        int dexMouse = n.resolveToolType(21, PalmRejectionFilter.TOOL_MOUSE, StylusInputNormalizer.SOURCE_MOUSE,
            true, false, true, 0f, 1f, 0.5f, 0.5f, 0f, 1);
        check(dexMouse == S, "external pressure mouse promoted to stylus");
        int src = StylusInputNormalizer.promotedSource(StylusInputNormalizer.SOURCE_MOUSE, PalmRejectionFilter.TOOL_MOUSE);
        check((src & StylusInputNormalizer.SOURCE_STYLUS) == StylusInputNormalizer.SOURCE_STYLUS, "promoted source has stylus");
        check((src & StylusInputNormalizer.SOURCE_MOUSE) != StylusInputNormalizer.SOURCE_MOUSE, "promoted source strips mouse");

        // Virtual display DeX pen (isExternal=false): only promoted when toggle is ON; remembers deviceId;
        // 2-finger pinch is never promoted.
        int virtOff = n.resolveToolType(30, F, StylusInputNormalizer.SOURCE_TOUCHSCREEN,
            false, false, true, 0f, 1f, 0.28f, 0.28f, 0f, 1);
        check(virtOff == F, "virtual finger untouched when toggle off");
        n.setConvertPressureTouchToStylus(true);
        int virtOn = n.resolveToolType(30, F, StylusInputNormalizer.SOURCE_TOUCHSCREEN,
            false, false, true, 0f, 1f, 0.28f, 0.28f, 0f, 1);
        check(virtOn == S, "virtual analog finger promoted when toggle on");
        int virtNextDown = n.resolveToolType(30, F, StylusInputNormalizer.SOURCE_TOUCHSCREEN,
            false, false, true, 0f, 1f, 0f, 0f, 0f, 1);
        check(virtNextDown == S, "learned virtual device stays stylus on next down");
        int pinch = n.resolveToolType(30, F, StylusInputNormalizer.SOURCE_TOUCHSCREEN,
            false, false, true, 0f, 1f, 0.28f, 0.28f, 0f, 2);
        check(pinch == F, "multi-touch pinch never promoted");

        n.recordDiag(0, F, S, StylusInputNormalizer.SOURCE_TOUCHSCREEN, 20, "Huion Kamvas 16",
            true, false, true, 0f, 1f, 0.4f, 0.4f, 0.4f, 0f, 0f, 0f, 1);
        String json = n.toDiagJson("[]");
        check(json.contains("\"deviceName\":\"Huion Kamvas 16\"") && json.contains("\"promotedToolType\":2"), "diag json");

        // Active promoted pointer tracking keeps a fast stroke locked to TOOL_STYLUS until lift.
        n.markPointerPromoted(7);
        check(n.isPointerPromoted(7), "pointer 7 marked promoted");
        n.clearPointerPromoted(7);
        check(!n.isPointerPromoted(7), "pointer 7 cleared on lift");

        String hwScript = NativeEvents.hardwareKeyScript(
            "hw:k54:s44:m1", "key", "Ctrl+Z", 54, 44, 1, "", 0.0, "Huion Kamvas 16", true, 0
        );
        check(hwScript.contains("lumina-hardware-key") && hwScript.contains("\"id\":\"hw:k54:s44:m1\""), "hardware key script");
        check(!hwScript.contains("\"phase\""), "hardware phase optional for existing callers");
        for (String phase : new String[] {"down", "up"}) {
            String phasedScript = NativeEvents.hardwareKeyScript(
                "hw:k54:s44:m1", "key", "Ctrl+Z", 54, 44, 1, "", 0.0, "Pen", true, 0, phase
            );
            check(phasedScript.contains("\"id\":\"hw:k54:s44:m1\"")
                && phasedScript.contains("\"phase\":\"" + phase + "\""), "hardware key " + phase);
        }

        // UsbHidDialParser: 3-byte Surface Dial CW/CCW + button, 9-byte keyboard report, release resets dedupe.
        UsbHidDialParser parser = new UsbHidDialParser();
        // 3-byte Surface Dial: reportId=1, +10 deg => (10 << 1) = 0x14, 0x00
        UsbHidDialParser.ParsedEvent cw = parser.parse(new byte[] {0x01, 0x14, 0x00}, 3);
        check(cw != null && "dial".equals(cw.kind) && "dial:usb_r1:+".equals(cw.id), "usb surface dial CW");
        // -10 deg in 15-bit two's complement = 0x7FF6 => low7=0x76<<1=0xEC, hi8=0xFF
        UsbHidDialParser.ParsedEvent ccw = parser.parse(new byte[] {0x01, (byte) 0xEC, (byte) 0xFF}, 3);
        check(ccw != null && "dial".equals(ccw.kind) && "dial:usb_r1:-".equals(ccw.id), "usb surface dial CCW");
        // Button press deduplicates until release report
        UsbHidDialParser.ParsedEvent btn1 = parser.parse(new byte[] {0x01, 0x01, 0x00}, 3);
        check(btn1 != null && "key".equals(btn1.kind), "usb dial button press");
        check(parser.parse(new byte[] {0x01, 0x01, 0x00}, 3) == null, "usb dial button held deduped");
        check(parser.parse(new byte[] {0x01, 0x00, 0x00}, 3) == null, "usb dial release ignored");
        check(parser.parse(new byte[] {0x01, 0x01, 0x00}, 3) != null, "usb dial button fires again after release");
        // 9-byte HID keyboard report: reportId=3, Ctrl+Alt (0x05), reserved 0, Z (0x1D)
        UsbHidDialParser.ParsedEvent kb = parser.parse(new byte[] {0x03, 0x05, 0x00, 0x1D, 0, 0, 0, 0, 0}, 9);
        check(kb != null && "Ctrl+Alt+Z".equals(kb.label), "usb hid keyboard Ctrl+Alt+Z");

        // Huion GS1563 9-byte reportId 0x11 dial packets across slow & fast speeds unify to CW (+) / CCW (-).
        UsbHidDialParser.ParsedEvent hCwSlow = parser.parse(new byte[] {0x11, 0x00, 0x01, 0x00, 0, 0, 0, 0, 0}, 9);
        UsbHidDialParser.ParsedEvent hCwFast = parser.parse(new byte[] {0x11, 0x00, 0x21, 0x00, 0, 0, 0, 0, 0}, 9);
        check(hCwSlow != null && "dial:usb_r17:+".equals(hCwSlow.id), "huion 0x11 CW slow unified");
        check(hCwFast != null && "dial:usb_r17:+".equals(hCwFast.id), "huion 0x11 CW fast unified");
        UsbHidDialParser.ParsedEvent hCcwSlow = parser.parse(new byte[] {0x11, 0x00, (byte) 0xF8, (byte) 0xFF, 0, 0, 0, 0, 0}, 9);
        UsbHidDialParser.ParsedEvent hCcwFast = parser.parse(new byte[] {0x11, 0x00, (byte) 0xDD, (byte) 0xFF, 0, 0, 0, 0, 0}, 9);
        check(hCcwSlow != null && "dial:usb_r17:-".equals(hCcwSlow.id), "huion 0x11 CCW slow unified");
        check(hCcwFast != null && "dial:usb_r17:-".equals(hCcwFast.id), "huion 0x11 CCW fast unified");
        UsbHidDialParser.ParsedEvent hBtn = parser.parse(new byte[] {0x11, 0x01, 0x00, 0x00, 0, 0, 0, 0, 0}, 9);
        check(hBtn != null && "usb:r17:btn1".equals(hBtn.id) && "key".equals(hBtn.kind), "huion 0x11 center button");
    }

    // ---------------------------------------------------------------- StylusParallaxKalman
    static void stylusParallaxAndKalman() {
        // 1. Natural-orientation parallax across 4 display rotations
        StylusParallaxKalman.Point2F p0 = StylusParallaxKalman.computeParallaxOffset(
            (float) (Math.PI / 4), 0f, StylusParallaxKalman.ROTATION_0, 254f, 254f, 1.0f
        );
        // orientation=0 points toward -Y, so offset at 45 deg with 1mm glass @ 10px/mm is (0, -10)
        check(Math.abs(p0.x) < 0.05f && Math.abs(p0.y + 10f) < 0.2f, "parallax ROTATION_0");

        StylusParallaxKalman.Point2F p90 = StylusParallaxKalman.computeParallaxOffset(
            (float) (Math.PI / 4), 0f, StylusParallaxKalman.ROTATION_90, 254f, 254f, 1.0f
        );
        check(Math.abs(p90.x - 10f) < 0.2f && Math.abs(p90.y) < 0.05f, "parallax ROTATION_90");

        StylusParallaxKalman.Point2F p180 = StylusParallaxKalman.computeParallaxOffset(
            (float) (Math.PI / 4), 0f, StylusParallaxKalman.ROTATION_180, 254f, 254f, 1.0f
        );
        check(Math.abs(p180.x) < 0.05f && Math.abs(p180.y - 10f) < 0.2f, "parallax ROTATION_180");

        StylusParallaxKalman.Point2F p270 = StylusParallaxKalman.computeParallaxOffset(
            (float) (Math.PI / 4), 0f, StylusParallaxKalman.ROTATION_270, 254f, 254f, 1.0f
        );
        check(Math.abs(p270.x + 10f) < 0.2f && Math.abs(p270.y) < 0.05f, "parallax ROTATION_270");

        // 2. Barrel rotation wrap-around smoothing across 355 -> 5 deg
        float smoothed = StylusParallaxKalman.smoothBarrelRotationDeg(355f, 5f, 0.5f);
        check(smoothed < 1f || smoothed > 359f, "barrel rotation wrap smoothing crosses 0 cleanly: " + smoothed);
        check(Math.abs(StylusParallaxKalman.normalizeBarrelRotationDeg((float) Math.PI, true) - 180f) < 0.1f, "barrel rad->deg");

        // 3. Kalman stroke predictor leads forward along straight fast stroke and clamps maxLeadPx
        StylusParallaxKalman.KalmanPredictor kf = new StylusParallaxKalman.KalmanPredictor();
        kf.updateAndPredict(0f, 100f, 0L, 16f);
        kf.updateAndPredict(10f, 100f, 10L, 16f);
        kf.updateAndPredict(20f, 100f, 20L, 16f);
        StylusParallaxKalman.Point2F pred = kf.updateAndPredict(30f, 100f, 30L, 16f);
        check(pred.x > 31f && pred.x <= 66f, "kalman leads ahead on fast stroke: " + pred.x);
        check(Math.abs(pred.y - 100f) < 1f, "kalman stays on track along Y");
    }

    // ---------------------------------------------------------------- StylusVendorProtocol
    static void vendorStylusProtocol() {
        check("xiaomi".equals(StylusVendorProtocol.detectVendor("Xiaomi", "Redmi")), "detect xiaomi");
        check("vivo".equals(StylusVendorProtocol.detectVendor("vivo", "iQOO")), "detect vivo");
        check("generic".equals(StylusVendorProtocol.detectVendor("Samsung", "Galaxy")), "detect generic");

        StylusVendorProtocol proto = new StylusVendorProtocol(300L);
        StylusVendorProtocol.StylusActionEvent xmSpot = proto.handleXiaomiBinderEvent(3, 1000L);
        check(xmSpot != null && "spotlight".equals(xmSpot.button) && xmSpot.requestHaptic, "xiaomi binder spotlight + haptic");

        StylusVendorProtocol.StylusActionEvent vivoDbl = proto.handleVivoReflectionEvent(StylusVendorProtocol.VIVO_EVENT_DOUBLE_TAP);
        check(vivoDbl != null && "vivo".equals(vivoDbl.vendor) && "double_tap".equals(vivoDbl.phase), "vivo double tap");

        int hoverMove = 7; // MotionEvent.ACTION_HOVER_MOVE
        int buttonPress = 11; // MotionEvent.ACTION_BUTTON_PRESS
        int buttonRelease = 12; // MotionEvent.ACTION_BUTTON_RELEASE
        int primary = StylusVendorProtocol.BUTTON_STYLUS_PRIMARY;
        int secondary = StylusVendorProtocol.BUTTON_STYLUS_SECONDARY;
        int tertiary = StylusVendorProtocol.BUTTON_TERTIARY;
        checkStylusEvents(proto.handleButtonState("generic", hoverMove, primary, 0, 2000L), "hover press", "primary:down");
        checkStylusEvents(proto.handleButtonState("generic", hoverMove, 0, 0, 2040L), "hover release", "primary:up");
        checkStylusEvents(proto.handleButtonState("generic", buttonPress, 0, primary, 2150L),
            "explicit second press", "primary:down", "primary:double_tap");
        checkStylusEvents(proto.handleButtonState("generic", hoverMove, 0, 0, 2600L), "hover omits held button");
        check(proto.hasPressedMotionButtons(), "explicit button remains held for ink suppression");
        checkStylusEvents(proto.handleButtonState("generic", buttonRelease, primary, primary, 2750L),
            "explicit release overrides stale snapshot", "primary:up");
        check(!proto.hasPressedMotionButtons(), "ink resumes after release");

        checkStylusEvents(proto.handleButtonState("generic", buttonPress, primary | secondary, tertiary, 3150L),
            "simultaneous hover presses", "primary:down", "secondary:down", "tertiary:down");
        checkStylusEvents(proto.handleButtonState("generic", buttonRelease, tertiary, tertiary, 3190L),
            "simultaneous hover releases", "primary:up", "secondary:up", "tertiary:up");
        for (int mask : new int[] {tertiary, StylusVendorProtocol.BUTTON_BACK, StylusVendorProtocol.BUTTON_FORWARD}) {
            List<StylusVendorProtocol.StylusActionEvent> events = proto.handleButtonState("generic", hoverMove, mask, 0, 3200L);
            checkStylusEvents(events, "third button bit " + mask, "tertiary:down");
            check(events.get(0).keyCode == 310, "canonical third button keyCode");
            checkStylusEvents(proto.handleButtonState("generic", hoverMove, 0, 0, 3250L),
                "third button release " + mask, "tertiary:up");
        }
        checkStylusEvents(proto.handleButtonState("generic", hoverMove, tertiary, 0, 3300L), "first alias", "tertiary:down");
        checkStylusEvents(proto.handleButtonState("generic", hoverMove, StylusVendorProtocol.BUTTON_BACK, 0, 3350L),
            "alias change keeps one logical button held");
        checkStylusEvents(proto.handleButtonState("generic", 3, tertiary, 0, 3400L), "cancel held button", "tertiary:up");

        for (int keyCode : new int[] {310, 190, 125, 4, StylusVendorProtocol.XIAOMI_KEYCODE_TERTIARY_ALT}) {
            checkStylusEvents(proto.handleKeyCode("xiaomi", keyCode, true, true, 0, 4000L), "third key " + keyCode, "tertiary:down");
            checkStylusEvents(proto.handleKeyCode("xiaomi", keyCode, true, false, 0, 4600L), "third key release " + keyCode, "tertiary:up");
        }
        for (int keyCode : new int[] {4, 125, 190}) {
            check(proto.handleKeyCode("xiaomi", keyCode, false, true, 0, 4800L) == null, "non-pen key preserved " + keyCode);
        }
        check(proto.handleKeyCode("generic", 555, true, true, 0, 4900L) == null, "unknown stylus key left for express keys");
        int primaryKey = StylusVendorProtocol.KEYCODE_STYLUS_BUTTON_PRIMARY;
        checkStylusEvents(proto.handleKeyCode("generic", primaryKey, true, true, 0, 5000L), "primary key press", "primary:down");
        checkStylusEvents(proto.handleKeyCode("generic", primaryKey, true, false, 0, 5040L), "primary key release", "primary:up");
        checkStylusEvents(proto.handleKeyCode("generic", primaryKey, true, true, 0, 5150L),
            "second primary key press", "primary:down", "primary:double_tap");
        checkStylusEvents(proto.handleKeyCode("generic", primaryKey, true, true, 1, 5600L), "key repeat suppressed");
        checkStylusEvents(proto.handleKeyCode("generic", primaryKey, true, false, 0, 5800L),
            "second primary key long-release", "primary:up");

        // NativeEvents scripts
        check(NativeEvents.stylusActionScript("xiaomi", "primary", "double_tap", 308).contains("lumina-stylus-action"), "stylus action event");
        check(NativeEvents.stylusBarrelScript(123.5, 0.4, 1.2).contains("lumina-stylus-barrel"), "stylus barrel event");
    }

    private static void checkStylusEvents(List<StylusVendorProtocol.StylusActionEvent> events, String label, String... expected) {
        check(events != null && events.size() == expected.length, label + " event count");
        for (int i = 0; i < expected.length; i++) {
            StylusVendorProtocol.StylusActionEvent event = events.get(i);
            check(expected[i].equals(event.button + ":" + event.phase), label + " " + expected[i]);
        }
    }

    // ---------------------------------------------------------------- NativeGamepadBridge
    static void nativeGamepadBridge() {
        NativeGamepadBridge gp = new NativeGamepadBridge();
        check(NativeGamepadBridge.isGamepadSource(NativeGamepadBridge.SOURCE_GAMEPAD), "gamepad source match");
        check(NativeGamepadBridge.isGamepadSource(NativeGamepadBridge.SOURCE_JOYSTICK), "joystick source match");
        check(!NativeGamepadBridge.isGamepadSource(StylusInputNormalizer.SOURCE_TOUCHSCREEN), "touchscreen not gamepad");

        check(gp.onKeyEvent(7, "8BitDo Micro", NativeGamepadBridge.KEYCODE_BUTTON_A, true), "gamepad A down");
        check(gp.onKeyEvent(7, "8BitDo Micro", NativeGamepadBridge.KEYCODE_BUTTON_L1, true), "gamepad LB down");
        check(gp.onJoystickMotion(7, "8BitDo Micro", 0.05f, -0.8f, 0.6f, 0.0f, -1.0f, 0.0f, 0.0f, 0.9f), "gamepad joystick + hat + RT");
        String json = gp.toSnapshotJson();
        check(json.contains("\"connected\":true"), "gamepad connected json");
        check(json.contains("\"8BitDo Micro\""), "gamepad device name json");
        // Deadzone zeros out lx=0.05 -> 0.000
        check(json.contains("\"axes\":[0.000,"), "gamepad deadzone applied to lx");
        check(NativeEvents.gamepadSnapshotScript(json).contains("lumina-native-gamepad"), "gamepad event dispatch");
        gp.disconnect();
        check(!gp.isConnected(), "gamepad disconnected");
    }

    // ---------------------------------------------------------------- serve mode for the JS bridge test
    static void serve(File folder) throws Exception {
        folder.mkdirs();
        LocalBridgeServer server = new LocalBridgeServer(ORIGIN, new FolderTarget(folder),
            (session, phase, done, total) -> System.out.println("PROGRESS " + session + " " + phase + " " + done + " " + total),
            64L * 1024 * 1024);
        server.start();
        System.out.println("READY " + server.awaitPort(3000) + " " + server.token());
        System.out.flush();
        // Exit when stdin closes (the Node test ends).
        while (System.in.read() != -1) { /* keep serving */ }
        server.stop();
    }
}
