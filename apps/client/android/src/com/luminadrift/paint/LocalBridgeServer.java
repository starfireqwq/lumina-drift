package com.luminadrift.paint;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.UnsupportedEncodingException;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Minimal loopback-only HTTP/1.1 receiver that lets the WebView stream project
 * files to native code with {@code fetch(blob)} instead of synchronous
 * {@code window.prompt()} Base64 chunks. It binds to 127.0.0.1 on a random port,
 * requires a random 256-bit {@code X-Lumina-Bridge-Token}, accepts only the app's
 * own origin (CORS + Private Network Access preflight) and checks the Host header
 * against DNS rebinding. Pure Java (no Android types) so it runs in JDK tests.
 *
 * Routes:
 *   GET    /v1/ping
 *   POST   /v1/save/prepare?name=&existing=&onlyExisting=1&size=   → {"session":id} | {"saved":false}
 *   PUT    /v1/save/{session}   (body = file bytes, Content-Length)   → {"saved":true,"filePath":...}
 *   DELETE /v1/save/{session}
 */
final class LocalBridgeServer {
    static final String TOKEN_HEADER = "x-lumina-bridge-token";
    private static final int MAX_HEADER_BYTES = 16 * 1024;

    /** Native side of the save flow (SAF on Android, a temp folder in JDK tests). */
    interface SaveTarget {
        /** Resolves the destination; may block while the system document picker is open. Returns null when canceled. */
        String prepare(String name, String existing, boolean onlyExisting, long size) throws Exception;
        /** Consumes exactly {@code length} bytes of {@code body}, commits them and returns the stored file path. */
        String store(String session, InputStream body, long length, Progress progress) throws Exception;
        void discard(String session);
    }

    interface Progress {
        void report(String phase, long done, long total);
    }

    interface ProgressSink {
        void onProgress(String session, String phase, long done, long total);
    }

    private final String allowedOrigin;
    private final SaveTarget target;
    private final ProgressSink progressSink;
    private final long maxBodyBytes;
    private final String token;
    private final CountDownLatch ready = new CountDownLatch(1);
    private volatile ServerSocket server;
    private volatile ExecutorService pool;
    private volatile boolean running;
    private volatile int port;
    private volatile Exception startError;

    LocalBridgeServer(String allowedOrigin, SaveTarget target, ProgressSink progressSink, long maxBodyBytes) {
        this.allowedOrigin = allowedOrigin;
        this.target = target;
        this.progressSink = progressSink;
        this.maxBodyBytes = maxBodyBytes;
        byte[] secret = new byte[32];
        new SecureRandom().nextBytes(secret);
        StringBuilder hex = new StringBuilder(64);
        for (byte b : secret) hex.append(String.format(Locale.ROOT, "%02x", b & 0xff));
        this.token = hex.toString();
    }

    String token() { return token; }

    /** Starts the accept loop on a background thread (socket work never runs on the UI thread). */
    void start() {
        if (running) return;
        running = true;
        final AtomicInteger counter = new AtomicInteger();
        pool = Executors.newFixedThreadPool(4, runnable -> {
            Thread thread = new Thread(runnable, "lumina-bridge-" + counter.incrementAndGet());
            thread.setDaemon(true);
            return thread;
        });
        Thread acceptor = new Thread(this::acceptLoop, "lumina-bridge-accept");
        acceptor.setDaemon(true);
        acceptor.start();
    }

    /** Waits for the listening port (0 when the server failed to start). */
    int awaitPort(long timeoutMs) throws Exception {
        if (!ready.await(timeoutMs, TimeUnit.MILLISECONDS)) throw new Exception("本機傳輸通道尚未就緒。");
        if (startError != null) throw startError;
        return port;
    }

    void stop() {
        running = false;
        ServerSocket socket = server;
        server = null;
        if (socket != null) {
            try { socket.close(); } catch (IOException ignored) { }
        }
        ExecutorService executor = pool;
        if (executor != null) executor.shutdownNow();
    }

    private void acceptLoop() {
        try {
            ServerSocket socket = new ServerSocket(0, 16, InetAddress.getByAddress(new byte[] {127, 0, 0, 1}));
            server = socket;
            port = socket.getLocalPort();
        } catch (Exception error) {
            startError = error;
            running = false;
        } finally {
            ready.countDown();
        }
        while (running) {
            ServerSocket socket = server;
            if (socket == null) break;
            try {
                final Socket client = socket.accept();
                if (!client.getInetAddress().isLoopbackAddress()) {
                    client.close();
                    continue;
                }
                pool.execute(() -> handle(client));
            } catch (Exception error) {
                if (!running) break;
            }
        }
    }

    static final class Request {
        String method;
        String path;
        Map<String, String> query = new HashMap<>();
        Map<String, String> headers = new HashMap<>();

        String header(String name) { return headers.get(name); }
    }

    static final class Response {
        final int status;
        final String body;
        final boolean cors;

        Response(int status, String body, boolean cors) {
            this.status = status;
            this.body = body;
            this.cors = cors;
        }
    }

    private void handle(Socket socket) {
        try (Socket client = socket) {
            client.setSoTimeout(30000);
            client.setTcpNoDelay(true);
            InputStream in = new BufferedInputStream(client.getInputStream(), 65536);
            OutputStream out = client.getOutputStream();
            Request request;
            try {
                request = readRequest(in);
            } catch (Exception error) {
                write(out, new Response(400, error(error.getMessage()), false));
                return;
            }
            if (request == null) return;
            Response response;
            try {
                response = route(request, in);
            } catch (Exception error) {
                String message = error.getMessage() == null ? error.getClass().getSimpleName() : error.getMessage();
                response = new Response(500, error(message), true);
            }
            write(out, response);
        } catch (Exception ignored) {
            // Client went away; nothing to report.
        }
    }

    private Response route(Request request, InputStream in) throws Exception {
        String host = request.header("host");
        if (host == null || !(host.equals("127.0.0.1:" + port) || host.equals("localhost:" + port))) {
            return new Response(421, error("Misdirected request"), false);
        }
        String origin = request.header("origin");
        boolean originOk = allowedOrigin.equals(origin);
        if ("OPTIONS".equals(request.method)) {
            return originOk ? new Response(204, "", true) : new Response(403, error("Origin not allowed"), false);
        }
        if (!originOk) return new Response(403, error("Origin not allowed"), false);
        String presented = request.header(TOKEN_HEADER);
        if (presented == null || !MessageDigest.isEqual(
            presented.getBytes(StandardCharsets.UTF_8), token.getBytes(StandardCharsets.UTF_8))) {
            return new Response(401, error("Invalid bridge token"), true);
        }
        String path = request.path;
        if ("GET".equals(request.method) && "/v1/ping".equals(path)) {
            return new Response(200, "{\"ok\":true}", true);
        }
        if ("POST".equals(request.method) && "/v1/save/prepare".equals(path)) {
            long size = parseLong(request.query.get("size"), -1);
            if (size > maxBodyBytes) return new Response(413, error("檔案過大，無法透過本機通道儲存。"), true);
            String session = target.prepare(
                request.query.getOrDefault("name", "artwork.lumina"),
                request.query.get("existing"),
                "1".equals(request.query.get("onlyExisting")),
                size);
            if (session == null) return new Response(200, "{\"saved\":false}", true);
            return new Response(200, "{\"session\":" + NativeEvents.quote(session) + "}", true);
        }
        if (path.startsWith("/v1/save/") && path.length() > "/v1/save/".length()) {
            String session = path.substring("/v1/save/".length());
            if (!session.matches("[A-Za-z0-9_-]{8,64}")) return new Response(404, error("Unknown session"), true);
            if ("DELETE".equals(request.method)) {
                target.discard(session);
                return new Response(200, "{\"ok\":true}", true);
            }
            if ("PUT".equals(request.method)) {
                String rawLength = request.header("content-length");
                if (rawLength == null) return new Response(411, error("Content-Length required"), true);
                if (request.header("transfer-encoding") != null) return new Response(400, error("Chunked bodies are not supported"), true);
                long length = parseLong(rawLength, -1);
                if (length < 0) return new Response(400, error("Invalid Content-Length"), true);
                if (length > maxBodyBytes) return new Response(413, error("檔案過大，無法透過本機通道儲存。"), true);
                BoundedInputStream body = new BoundedInputStream(in, length);
                final String id = session;
                String filePath;
                try {
                    filePath = target.store(session, body, length, throttled(id));
                } finally {
                    if (body.remaining() > 0) target.discard(session);
                }
                if (body.remaining() > 0) return new Response(500, error("檔案傳輸中斷，原檔案未被修改。"), true);
                return new Response(200, "{\"saved\":true,\"filePath\":" + NativeEvents.quote(filePath) + "}", true);
            }
        }
        return new Response(404, error("Not found"), true);
    }

    /** Progress callbacks limited to ~10 per second per phase plus the final 100% report. */
    private Progress throttled(final String session) {
        return new Progress() {
            private String lastPhase;
            private long lastAt;

            @Override public void report(String phase, long done, long total) {
                if (progressSink == null) return;
                long now = System.nanoTime();
                boolean finished = done >= total;
                if (!finished && phase.equals(lastPhase) && now - lastAt < 100_000_000L) return;
                lastPhase = phase;
                lastAt = now;
                progressSink.onProgress(session, phase, done, total);
            }
        };
    }

    private void write(OutputStream out, Response response) throws IOException {
        byte[] body = response.body.getBytes(StandardCharsets.UTF_8);
        StringBuilder head = new StringBuilder();
        head.append("HTTP/1.1 ").append(response.status).append(' ').append(reason(response.status)).append("\r\n");
        if (response.status != 204) {
            head.append("Content-Type: application/json; charset=utf-8\r\n");
        }
        head.append("Content-Length: ").append(body.length).append("\r\n");
        head.append("Cache-Control: no-store\r\n");
        head.append("X-Content-Type-Options: nosniff\r\n");
        head.append("Connection: close\r\n");
        if (response.cors) {
            head.append("Access-Control-Allow-Origin: ").append(allowedOrigin).append("\r\n");
            head.append("Vary: Origin\r\n");
            head.append("Access-Control-Allow-Methods: GET, POST, PUT, DELETE, OPTIONS\r\n");
            head.append("Access-Control-Allow-Headers: X-Lumina-Bridge-Token, Content-Type\r\n");
            head.append("Access-Control-Allow-Private-Network: true\r\n");
            head.append("Access-Control-Max-Age: 600\r\n");
        }
        head.append("\r\n");
        out.write(head.toString().getBytes(StandardCharsets.ISO_8859_1));
        out.write(body);
        out.flush();
    }

    static Request readRequest(InputStream in) throws Exception {
        ByteArrayOutputStream raw = new ByteArrayOutputStream(1024);
        int state = 0;
        while (state < 4) {
            int b = in.read();
            if (b < 0) {
                if (raw.size() == 0) return null;
                throw new Exception("Truncated request head");
            }
            raw.write(b);
            if (raw.size() > MAX_HEADER_BYTES) throw new Exception("Request head too large");
            if ((state == 0 || state == 2) && b == '\r') state++;
            else if ((state == 1 || state == 3) && b == '\n') state++;
            else state = b == '\r' ? 1 : 0;
        }
        String[] lines = new String(raw.toByteArray(), StandardCharsets.ISO_8859_1).split("\r\n");
        String[] first = lines[0].split(" ");
        if (first.length != 3 || !first[2].startsWith("HTTP/1.")) throw new Exception("Malformed request line");
        Request request = new Request();
        request.method = first[0].toUpperCase(Locale.ROOT);
        String targetUri = first[1];
        int q = targetUri.indexOf('?');
        request.path = q >= 0 ? targetUri.substring(0, q) : targetUri;
        if (q >= 0) parseQuery(targetUri.substring(q + 1), request.query);
        for (int i = 1; i < lines.length; i++) {
            String line = lines[i];
            int colon = line.indexOf(':');
            if (colon <= 0) continue;
            request.headers.put(line.substring(0, colon).trim().toLowerCase(Locale.ROOT), line.substring(colon + 1).trim());
        }
        return request;
    }

    static void parseQuery(String query, Map<String, String> out) throws UnsupportedEncodingException {
        for (String pair : query.split("&")) {
            if (pair.isEmpty()) continue;
            int eq = pair.indexOf('=');
            String key = URLDecoder.decode(eq >= 0 ? pair.substring(0, eq) : pair, "UTF-8");
            String value = eq >= 0 ? URLDecoder.decode(pair.substring(eq + 1), "UTF-8") : "";
            out.put(key, value);
        }
    }

    private static long parseLong(String value, long fallback) {
        if (value == null) return fallback;
        try {
            return Long.parseLong(value.trim());
        } catch (NumberFormatException error) {
            return fallback;
        }
    }

    private static String error(String message) {
        return "{\"error\":" + NativeEvents.quote(message == null ? "Bridge error" : message) + "}";
    }

    private static String reason(int status) {
        switch (status) {
            case 200: return "OK";
            case 204: return "No Content";
            case 400: return "Bad Request";
            case 401: return "Unauthorized";
            case 403: return "Forbidden";
            case 404: return "Not Found";
            case 411: return "Length Required";
            case 413: return "Payload Too Large";
            case 421: return "Misdirected Request";
            default: return "Internal Server Error";
        }
    }

    /** Exposes exactly {@code length} bytes of the socket stream to the save target. */
    static final class BoundedInputStream extends FilterInputStream {
        private long remaining;

        BoundedInputStream(InputStream in, long length) {
            super(in);
            this.remaining = length;
        }

        long remaining() { return remaining; }

        @Override public int read() throws IOException {
            if (remaining <= 0) return -1;
            int b = super.read();
            if (b >= 0) remaining--;
            return b;
        }

        @Override public int read(byte[] buffer, int offset, int count) throws IOException {
            if (remaining <= 0) return -1;
            int n = super.read(buffer, offset, (int) Math.min(count, remaining));
            if (n > 0) remaining -= n;
            return n;
        }

        @Override public long skip(long n) throws IOException {
            long skipped = super.skip(Math.min(n, remaining));
            remaining -= skipped;
            return skipped;
        }

        @Override public int available() throws IOException {
            return (int) Math.min(super.available(), remaining);
        }

        @Override public void close() {
            // The socket is closed by the request handler.
        }

        @Override public boolean markSupported() {
            return false;
        }
    }
}
