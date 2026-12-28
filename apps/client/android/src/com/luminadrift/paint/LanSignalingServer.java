package com.luminadrift.paint;

import java.io.*;
import java.net.*;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.security.MessageDigest;
import java.util.*;
import java.util.regex.Pattern;

import static java.nio.charset.StandardCharsets.UTF_8;

/** One TCP listener and an optional discovery responder. No application storage. */
final class LanSignalingServer {
    static final int UDP_PORT = 41234;
    private static final int MAX_BYTES = 32 * 1024, MAX_PEERS = 6;
    private final String bind;
    private final int discoveryPort;
    private final Set<Socket> clients = new HashSet<>();
    private ServerSocket listener;
    private DatagramSocket responder;
    private volatile Map<String, String> room;

    LanSignalingServer() { this("0.0.0.0", UDP_PORT); }
    LanSignalingServer(String bind, int discoveryPort) {
        if (discoveryPort == 3000 || discoveryPort < 0 || discoveryPort > 65535)
            throw new IllegalArgumentException("Invalid discovery port");
        this.bind = bind;
        this.discoveryPort = discoveryPort;
    }

    // Room values are normalized strings, never arbitrary fields from a remote packet.
    static Map<String, String> metadata(Map<String, String> input) {
        String code = input.get("roomCode"), title = input.get("title"), host = input.get("hostName");
        if (code == null || !code.matches("[a-zA-Z0-9]{6}") || title == null || host == null)
            throw new IllegalArgumentException("Invalid LAN room");
        Map<String, String> result = new LinkedHashMap<>();
        result.put("roomCode", code.toUpperCase(Locale.ROOT));
        result.put("title", limit(title, 128));
        result.put("hostName", limit(host, 32));
        for (String field : new String[]{"onlineCount", "maxMembers"}) {
            if (input.containsKey(field)) result.put(field, Integer.valueOf(input.get(field)).toString());
        }
        String pw = input.get("hasPassword");
        if (pw != null) result.put("hasPassword", String.valueOf("1".equals(pw) || Boolean.parseBoolean(pw)));
        return Collections.unmodifiableMap(result);
    }

    private static String limit(String text, int n) {
        if (text.length() <= n) return text;
        return text.substring(0, Character.isHighSurrogate(text.charAt(n - 1)) ? n - 1 : n);
    }

    private static String quote(String value) {
        StringBuilder s = new StringBuilder("\"");
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if (c < 32) s.append(String.format(Locale.ROOT, "\\u%04x", (int)c));
            else {
                if (c == '"' || c == '\\') s.append('\\');
                s.append(c);
            }
        }
        return s.append('"').toString();
    }

    private static String fields(Map<String, String> meta) {
        StringJoiner out = new StringJoiner(",");
        for (Map.Entry<String, String> e : meta.entrySet()) {
            String k = e.getKey(), v = e.getValue();
            boolean scalar = k.equals("onlineCount") || k.equals("maxMembers") || k.equals("hasPassword");
            out.add(quote(k) + ":" + (scalar ? v : quote(v)));
        }
        return out.toString();
    }

    private static List<InterfaceAddress> interfaces() {
        List<InterfaceAddress> list = new ArrayList<>();
        try {
            Enumeration<NetworkInterface> all = NetworkInterface.getNetworkInterfaces();
            while (all != null && all.hasMoreElements()) {
                for (InterfaceAddress item : all.nextElement().getInterfaceAddresses()) {
                    InetAddress ip = item.getAddress();
                    if (ip instanceof Inet4Address && !ip.isLoopbackAddress()) list.add(item);
                }
            }
        } catch (SocketException | SecurityException ignored) {}
        list.sort(Comparator.comparing(a -> !a.getAddress().isSiteLocalAddress()));
        return list;
    }

    synchronized int port() { return listener == null ? 0 : listener.getLocalPort(); }
    synchronized int udpPort() { return responder == null ? -1 : responder.getLocalPort(); }
    Map<String, String> room() { return room; }

    private synchronized Set<String> urls() {
        Set<String> urls = new LinkedHashSet<>();
        if (listener == null) return urls;
        if (!bind.equals("0.0.0.0")) urls.add("http://" + bind + ":" + port());
        else for (InterfaceAddress item : interfaces())
            urls.add("http://" + item.getAddress().getHostAddress() + ":" + port());
        return urls;
    }

    private static String array(Set<String> urls) {
        StringJoiner out = new StringJoiner(",", "[", "]");
        for (String url : urls) out.add(quote(url));
        return out.toString();
    }

    synchronized String status() {
        Set<String> urls = urls();
        return "{\"running\":" + (listener != null) + ",\"port\":" + port() + ",\"urls\":" + array(urls)
            + ",\"primaryUrl\":" + (urls.isEmpty() ? "null" : quote(urls.iterator().next()))
            + ",\"room\":" + (room == null ? "null" : "{" + fields(room) + "}") + "}";
    }

    synchronized void update(Map<String, String> patch) {
        if (room == null) return;
        Map<String, String> merged = new HashMap<>(room);
        merged.putAll(patch);
        room = metadata(merged);
    }

    synchronized void start(Map<String, String> input) throws IOException {
        Map<String, String> meta = metadata(input);
        if (listener != null) { room = meta; return; }
        ServerSocket tcp = new ServerSocket();
        try {
            tcp.setReuseAddress(true);
            tcp.bind(new InetSocketAddress(bind, 0));
        } catch (IOException | RuntimeException error) {
            tcp.close();
            throw error;
        }
        listener = tcp;
        room = meta;
        new Thread(() -> accept(tcp), "lan-accept").start();
        try {
            DatagramSocket udp = new DatagramSocket(new InetSocketAddress(bind, discoveryPort));
            responder = udp;
            int port = tcp.getLocalPort();
            new Thread(() -> respond(udp, port), "lan-udp").start();
        } catch (IOException | SecurityException ignored) { /* Discovery is optional. */ }
    }

    synchronized void stop() {
        if (responder != null) responder.close();
        responder = null;
        if (listener != null) close(listener);
        listener = null;
        for (Socket client : clients) close(client);
        clients.clear();
        room = null;
    }

    private static void close(Closeable c) {
        try { c.close(); } catch (IOException ignored) {}
    }

    private void accept(ServerSocket tcp) {
        // A fresh room table isolates late disconnects from a subsequent start.
        Map<String, List<Peer>> rooms = new HashMap<>();
        while (!tcp.isClosed()) {
            try {
                Socket socket = tcp.accept();
                synchronized (this) {
                    if (listener != tcp || clients.size() >= 32) { close(socket); continue; }
                    clients.add(socket);
                }
                new Thread(() -> {
                    try { serve(socket, rooms); }
                    catch (IOException | IllegalArgumentException ignored) {}
                    finally {
                        close(socket);
                        synchronized (this) { clients.remove(socket); }
                    }
                }, "lan-peer").start();
            } catch (IOException error) {
                synchronized (this) { if (listener == tcp) stop(); }
                break;
            }
        }
    }

    private static void http(OutputStream out, String status, String body) throws IOException {
        byte[] bytes = body.getBytes(UTF_8);
        String headers = "HTTP/1.1 " + status + "\r\nConnection: close\r\nAccess-Control-Allow-Origin: *\r\n"
            + "Cache-Control: no-store\r\nAccess-Control-Allow-Methods: GET, OPTIONS\r\n"
            + "Access-Control-Allow-Headers: *\r\nContent-Type: application/json; charset=utf-8\r\n"
            + "Content-Length: " + bytes.length + "\r\n\r\n";
        out.write(headers.getBytes(UTF_8));
        out.write(bytes);
    }

    private void serve(Socket socket, Map<String, List<Peer>> rooms) throws IOException {
        socket.setSoTimeout(5000);
        DataInputStream in = new DataInputStream(new BufferedInputStream(socket.getInputStream()));
        OutputStream out = socket.getOutputStream();
        ByteArrayOutputStream head = new ByteArrayOutputStream();
        int tail = 0;
        while (tail != 0x0d0a0d0a) {
            if (head.size() >= 16384) return;
            int b = in.readUnsignedByte();
            head.write(b);
            tail = (tail << 8) | b;
        }
        String[] lines = new String(head.toByteArray(), UTF_8).split("\r\n");
        String[] request = lines[0].split(" ");
        if (request.length != 3) { http(out, "400 Bad Request", ""); return; }
        if ("OPTIONS".equals(request[0])) { http(out, "204 No Content", ""); return; }
        String[] target = request[1].split("\\?", 2);
        String path = target[0];
        if (!"GET".equals(request[0])) { http(out, "404 Not Found", ""); return; }
        Map<String, String> meta = room;
        if (meta == null) return;
        if (path.equals("/health") || path.equals("/lan-info")) {
            String info = path.equals("/health") ? "\"service\":\"lumina-lan-signaling\"" : "\"urls\":" + array(urls());
            http(out, "200 OK", "{\"ok\":true,\"room\":{" + fields(meta) + "}," + info + "}");
            return;
        }
        if (!path.matches("(?i)/room/[a-z0-9]{6}")) { http(out, "404 Not Found", ""); return; }
        Map<String, String> headers = new TreeMap<>(String.CASE_INSENSITIVE_ORDER);
        for (int i = 1; i < lines.length; i++) {
            int colon = lines[i].indexOf(':');
            if (colon > 0) headers.put(lines[i].substring(0, colon), lines[i].substring(colon + 1).trim());
        }
        Map<String, String> query = new HashMap<>();
        if (target.length > 1) for (String pair : target[1].split("&")) {
            String[] kv = pair.split("=", 2);
            if (kv.length == 2) query.putIfAbsent(URLDecoder.decode(kv[0], "UTF-8"), URLDecoder.decode(kv[1], "UTF-8"));
        }
        String id = query.get("peerId"), role = query.get("role"), name = query.get("name");
        String key = headers.get("Sec-WebSocket-Key");
        if (id == null || id.isEmpty() || id.length() > 64 || !("host".equals(role) || "guest".equals(role))
            || !"websocket".equalsIgnoreCase(headers.get("Upgrade")) || !"13".equals(headers.get("Sec-WebSocket-Version"))
            || !headers.getOrDefault("Connection", "").matches("(?i).*\\bupgrade\\b.*")
            || key == null || !key.matches("[A-Za-z0-9+/]{21}[AQgw]==")) {
            http(out, "400 Bad Request", ""); return;
        }
        String accept;
        try {
            accept = Base64.getEncoder().encodeToString(MessageDigest.getInstance("SHA-1")
                .digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").getBytes(UTF_8)));
        } catch (java.security.NoSuchAlgorithmException e) { throw new IOException(e); }
        String code = path.substring(6).toUpperCase(Locale.ROOT);
        Peer peer = new Peer(socket, id, code, role, name == null || name.isEmpty() ? "Painter" : limit(name, 32));
        List<Peer> peers;
        synchronized (rooms) {
            peers = rooms.get(code);
            if (peers == null && role.equals("guest")) { http(out, "404 Not Found", ""); return; }
            if (peers != null && peers.size() >= MAX_PEERS) { http(out, "409 Conflict", ""); return; }
            out.write(("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                + "Sec-WebSocket-Accept: " + accept + "\r\n\r\n").getBytes(UTF_8));
            if (peers == null) { peers = new ArrayList<>(); rooms.put(code, peers); }
            for (Peer other : peers) {
                other.send(peer.joined);
                peer.send(other.joined);
            }
            peers.add(peer);
        }
        try {
            socket.setSoTimeout(0);
            peer.read(in, rooms, peers);
        } finally {
            synchronized (rooms) {
                peers.remove(peer);
                if (peers.isEmpty()) rooms.remove(code);
                for (Peer other : peers) other.send("{\"type\":\"peer_left\",\"peerId\":" + quote(id) + "}");
            }
        }
    }

    private static final class Peer {
        final Socket socket;
        final String id, joined;
        Peer(Socket socket, String id, String code, String role, String name) {
            this.socket = socket;
            this.id = id;
            joined = "{\"type\":\"peer_joined\",\"roomCode\":" + quote(code) + ",\"peerId\":" + quote(id)
                + ",\"role\":" + quote(role) + ",\"displayName\":" + quote(name) + "}";
        }

        void send(String text) {
            try { frame(1, text.getBytes(UTF_8)); }
            catch (IOException e) { close(socket); }
        }

        synchronized void frame(int op, byte[] data) throws IOException {
            DataOutputStream out = new DataOutputStream(new BufferedOutputStream(socket.getOutputStream(), 512));
            out.writeByte(128 | op);
            if (data.length < 126) out.writeByte(data.length);
            else { out.writeByte(126); out.writeShort(data.length); }
            out.write(data);
            out.flush();
        }

        void read(DataInputStream in, Map<String, List<Peer>> rooms, List<Peer> peers) throws IOException {
            ByteArrayOutputStream message = new ByteArrayOutputStream();
            boolean fragmented = false, rejected = false;
            byte[] mask = new byte[4], buffer = new byte[4096];
            try {
                while (true) {
                    int first = in.readUnsignedByte(), second = in.readUnsignedByte();
                    boolean fin = (first & 128) != 0;
                    int op = first & 15, len = second & 127;
                    if ((first & 112) != 0 || second < 128 || (op > 2 && op < 8) || op > 10
                        || (op >= 8 && (!fin || len > 125)) || (op < 8 && (op == 0) != fragmented)) break;
                    long size = len == 127 ? in.readLong() : len == 126 ? in.readUnsignedShort() : len;
                    if ((len == 127 && (size < 65536 || size > 9007199254740991L)) || (len == 126 && size < 126)) break;
                    in.readFully(mask);
                    if (op < 8) {
                        fragmented = !fin;
                        if (rejected || op == 2 || size > MAX_BYTES - message.size()) {
                            if (!rejected) send("{\"type\":\"room_error\",\"code\":\"PAYLOAD_TOO_LARGE\","
                                + "\"message\":\"Only small text SDP/ICE signaling messages are allowed\"}");
                            rejected = fragmented;
                            message.reset();
                            while (size > 0) {
                                int n = (int)Math.min(size, buffer.length);
                                in.readFully(buffer, 0, n);
                                size -= n;
                            }
                            continue;
                        }
                    }
                    byte[] data = new byte[(int)size];
                    in.readFully(data);
                    for (int i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
                    if (op == 8) {
                        if (size == 1) break;
                        if (size >= 2) {
                            int code = ((data[0] & 255) << 8) | (data[1] & 255);
                            if (code < 1000 || code >= 5000 || (code >= 1004 && code <= 1006)
                                || (code > 1014 && code < 3000)) break;
                            UTF_8.newDecoder().decode(ByteBuffer.wrap(data, 2, data.length - 2));
                        }
                        frame(8, data);
                        return;
                    }
                    if (op == 9) frame(10, data);
                    if (op >= 8) continue;
                    message.write(data);
                    if (!fin) continue;
                    String text = UTF_8.newDecoder().decode(ByteBuffer.wrap(message.toByteArray())).toString();
                    message.reset();
                    try {
                        Json msg = new Json(text);
                        String type = msg.string("type");
                        if ("ping".equals(type)) send("{\"type\":\"pong\"}");
                        if (!"signal".equals(type)) continue;
                        String to = msg.string("toPeerId");
                        Peer target = null;
                        synchronized (rooms) {
                            for (Peer other : peers) if (other.id.equals(to)) { target = other; break; }
                        }
                        if (target != null) {
                            msg.values.put("fromPeerId", quote(id));
                            StringJoiner json = new StringJoiner(",", "{", "}");
                            for (Map.Entry<String, String> e : msg.values.entrySet())
                                json.add(quote(e.getKey()) + ":" + e.getValue());
                            target.send(json.toString());
                        }
                    } catch (IllegalArgumentException ignored) { /* Ignore malformed messages. */ }
                }
            } catch (CharacterCodingException invalid) {
                frame(8, new byte[]{3, (byte)239});
                return;
            }
            frame(8, new byte[]{3, (byte)234});
        }
    }

    private static void sendUdp(DatagramSocket socket, String text, InetAddress ip, int port) {
        if (port == 3000) return;
        byte[] data = text.getBytes(UTF_8);
        try { socket.send(new DatagramPacket(data, data.length, ip, port)); }
        catch (IOException | SecurityException ignored) {}
    }

    private void respond(DatagramSocket socket, int tcpPort) {
        try {
            byte[] data = new byte[513];
            while (!socket.isClosed()) {
                DatagramPacket packet = new DatagramPacket(data, data.length);
                socket.receive(packet);
                Map<String, String> meta = room;
                if (meta == null || packet.getLength() > 512) continue;
                try {
                    Json query = new Json(new String(data, 0, packet.getLength(), UTF_8));
                    if ("lumina-lan-discover".equals(query.string("type")))
                        sendUdp(socket, "{\"type\":\"lumina-lan-room\"," + fields(meta) + ",\"port\":" + tcpPort + "}",
                            packet.getAddress(), packet.getPort());
                } catch (IllegalArgumentException ignored) {}
            }
        } catch (IOException | SecurityException ignored) {}
        finally { socket.close(); }
    }

    static void found(Map<String, String> results, Map<String, String> input, InetAddress ip, int port, String source) {
        if (!(ip instanceof Inet4Address) || port < 1 || port > 65535 || port == 3000) return;
        Map<String, String> meta = new LinkedHashMap<>(metadata(input));
        meta.putIfAbsent("onlineCount", "1");
        meta.putIfAbsent("maxMembers", "6");
        meta.putIfAbsent("hasPassword", "false");
        String url = "http://" + ip.getHostAddress() + ":" + port;
        String key = url + "/" + meta.get("roomCode");
        String json = "{" + fields(meta) + ",\"signalingUrl\":" + quote(url) + ",\"source\":" + quote(source)
            + ",\"discoveredAt\":" + System.currentTimeMillis() + "}";
        // Prefer UDP's full title over a possibly truncated TXT record.
        if ("udp".equals(source)) results.put(key, json);
        else results.putIfAbsent(key, json);
    }

    // The caller owns the socket so stop() can interrupt a pending receive immediately.
    static void discoverUdp(DatagramSocket scan, int port, int timeoutMs, Map<String, String> results) throws IOException {
        Set<InetAddress> destinations = new LinkedHashSet<>();
        InetAddress local = scan.getLocalAddress();
        if (local == null || port == 3000) return;
        if (local.isLoopbackAddress()) destinations.add(local);
        else {
            scan.setBroadcast(true);
            destinations.add(InetAddress.getByName("255.255.255.255"));
            for (InterfaceAddress item : interfaces())
                if (item.getBroadcast() != null) destinations.add(item.getBroadcast());
        }
        for (InetAddress ip : destinations) sendUdp(scan, "{\"type\":\"lumina-lan-discover\"}", ip, port);
        long end = System.nanoTime() + Math.min(10000, Math.max(1, timeoutMs)) * 1000000L;
        byte[] data = new byte[2049];
        while (!scan.isClosed() && results.size() < 256) {
            long left = end - System.nanoTime();
            if (left <= 0) break;
            scan.setSoTimeout((int)(left / 1000000L) + 1);
            DatagramPacket packet = new DatagramPacket(data, data.length);
            try { scan.receive(packet); } catch (SocketTimeoutException done) { break; }
            if (packet.getLength() > 2048) continue;
            try {
                Json msg = new Json(new String(data, 0, packet.getLength(), UTF_8));
                if (!"lumina-lan-room".equals(msg.string("type"))) continue;
                Map<String, String> meta = new HashMap<>();
                for (String k : new String[]{"roomCode", "title", "hostName"}) meta.put(k, msg.string(k));
                for (String k : new String[]{"onlineCount", "maxMembers", "hasPassword"})
                    if (msg.values.containsKey(k)) meta.put(k, msg.values.get(k));
                found(results, meta, packet.getAddress(), Integer.parseInt(msg.values.get("port")), "udp");
            } catch (IllegalArgumentException ignored) {}
        }
    }

    /** Validate nested JSON but retain raw top-level values so SDP/ICE objects round-trip intact. */
    private static final class Json {
        static final Pattern SCALAR = Pattern.compile("true|false|null|-?(?:0|[1-9][0-9]*)(?:\\.[0-9]+)?(?:[eE][+-]?[0-9]+)?");
        final Map<String, String> values = new LinkedHashMap<>();
        final Map<String, Integer> offsets = new HashMap<>();
        final String text;
        int pos;

        Json(String text) {
            this.text = text;
            skip();
            require(peek() == '{');
            value(0);
            skip();
            require(pos == text.length());
        }

        String string(String key) {
            String raw = values.get(key);
            if (raw == null || !raw.startsWith("\"")) return null;
            pos = offsets.get(key);
            return readString();
        }

        void require(boolean ok) { if (!ok) throw new IllegalArgumentException("Invalid JSON"); }
        char peek() { return pos < text.length() ? text.charAt(pos) : 0; }
        void skip() { while (" \r\n\t".indexOf(peek()) >= 0) pos++; }

        String readString() {
            require(peek() == '"');
            pos++;
            StringBuilder s = new StringBuilder();
            while (peek() != '"') {
                char c = peek();
                require(c >= 32);
                pos++;
                if (c == '\\') {
                    char escape = peek();
                    pos++;
                    if (escape == 'u') {
                        int n = 0;
                        for (int i = 0; i < 4; i++) {
                            int digit = Character.digit(peek(), 16);
                            require(digit >= 0);
                            n = n * 16 + digit;
                            pos++;
                        }
                        c = (char)n;
                    } else {
                        int index = "\"\\/bfnrt".indexOf(escape);
                        require(index >= 0);
                        c = "\"\\/\b\f\n\r\t".charAt(index);
                    }
                }
                s.append(c);
            }
            pos++;
            return s.toString();
        }

        void value(int depth) {
            require(depth <= 64);
            char c = peek();
            if (c == '"') { readString(); return; }
            if (c != '{' && c != '[') {
                java.util.regex.Matcher scalar = SCALAR.matcher(text).region(pos, text.length());
                require(scalar.lookingAt());
                pos = scalar.end();
                return;
            }
            char end = c == '{' ? '}' : ']';
            pos++;
            skip();
            if (peek() != end) while (true) {
                String key = null;
                if (c == '{') {
                    key = readString();
                    skip();
                    require(peek() == ':');
                    pos++;
                    skip();
                }
                int start = pos;
                value(depth + 1);
                if (depth == 0) {
                    offsets.put(key, start);
                    values.put(key, text.substring(start, pos));
                }
                skip();
                if (peek() == end) break;
                require(peek() == ',');
                pos++;
                skip();
            }
            pos++;
        }
    }
}
