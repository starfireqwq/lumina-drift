package com.luminadrift.paint;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import javax.net.ssl.*;
import javax.xml.parsers.SAXParserFactory;
import org.xml.sax.*;
import org.xml.sax.helpers.DefaultHandler;

final class CloudSyncWebDavClient {
    static final int MAX = 512 * 1024 * 1024;
    private static final int TIMEOUT = 30000;
    private final String endpoint, base, auth;

    CloudSyncWebDavClient(String url, String path, String user, String password) {
        endpoint = validateEndpoint(url);
        base = normalizeBasePath(path);
        if (user.contains(":")) throw new IllegalArgumentException("Invalid username");
        auth = Base64.getEncoder().encodeToString((user + ":" + password).getBytes(StandardCharsets.UTF_8));
    }

    static boolean isSafeSyncFileName(String name) {
        if (name == null || name.contains("..") || name.matches("(?s).*[/:\\\\\\p{Cc}].*")
                || name.matches("(?i)(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *\\..*")) return false;
        return name.matches("(?i).+\\.lumina(proj)?") || "lumina-settings-bundle.json".equals(name)
                || ".lumina-sync-index.json".equals(name)
                || (name.length() <= 180 && name.matches("(?:lumina-settings-bundle|\\.lumina-sync-index)\\.conflict-\\d{8}-\\d{6}-[a-zA-Z0-9_-]+\\.json"));
    }

    private static String host(URI uri) {
        if (uri.getHost() == null) throw new IllegalArgumentException("Invalid WebDAV host");
        return uri.getHost().toLowerCase(Locale.ROOT).replaceAll("^\\[|\\]$|\\.$", "");
    }

    private static void checkAddress(InetAddress ip, boolean clear) {
        String h = ip.getHostAddress();
        if (ip.isAnyLocalAddress() || ip.isLinkLocalAddress() || h.startsWith("0.")
                || (clear && !ip.isLoopbackAddress() && (!(ip instanceof Inet4Address) || !NetworkPolicy.isLocalHost(h))))
            throw new IllegalArgumentException("Blocked WebDAV address");
    }

    static String validateEndpoint(String rawUrl) {
        URI uri = URI.create(rawUrl);
        String h = host(uri);
        boolean clear = "http".equalsIgnoreCase(uri.getScheme());
        if ((!clear && !"https".equalsIgnoreCase(uri.getScheme())) || uri.getRawAuthority().contains("@")
                || uri.getRawQuery() != null || uri.getRawFragment() != null || uri.getPort() == 0 || uri.getPort() > 65535
                || h.contains("%") || h.equals("metadata.google.internal") || h.isEmpty())
            throw new IllegalArgumentException("Invalid WebDAV URL");
        if (h.contains(":") || h.matches("[0-9.]+")) {
            try {
                InetAddress ip = InetAddress.getByName(h);
                if (h.contains(":") && ip instanceof Inet4Address) throw new IllegalArgumentException("Mapped address");
                checkAddress(ip, clear);
            } catch (UnknownHostException e) { throw new IllegalArgumentException("Invalid IP"); }
        } else if (clear && (!(h.equals("localhost") || h.endsWith(".local")) || !NetworkPolicy.isLocalHost(h))) {
            throw new IllegalArgumentException("Public WebDAV requires HTTPS");
        }
        normalizeBasePath(uri.getRawPath());
        return uri.toASCIIString().replaceAll("/+$", "");
    }

    private static String encode(String value) {
        try { return URLEncoder.encode(value, "UTF-8").replace("+", "%20"); }
        catch (UnsupportedEncodingException e) { throw new AssertionError(e); }
    }

    static String normalizeBasePath(String path) {
        StringBuilder out = new StringBuilder();
        for (String raw : path.split("/")) {
            if (raw.isEmpty()) continue;
            String part;
            try { part = URLDecoder.decode(raw.replace("+", "%2B"), "UTF-8"); }
            catch (UnsupportedEncodingException e) { throw new AssertionError(e); }
            if (part.equals(".") || part.equals("..") || part.matches("(?s).*[/%\\\\\\p{Cc}].*"))
                throw new IllegalArgumentException("Unsafe WebDAV path");
            out.append('/').append(encode(part));
        }
        return out.toString();
    }

    static String joinUrl(String url, String path, String name) {
        if (name != null && !isSafeSyncFileName(name)) throw new IllegalArgumentException("Unsafe sync filename");
        return validateEndpoint(url) + normalizeBasePath(path) + "/" + (name == null ? "" : encode(name));
    }

    static String parsePropfindXml(String xml, String requestPath) throws Exception {
        if (xml.contains("<!DOCTYPE") || xml.contains("<!ENTITY")) throw new IOException("Unsafe WebDAV XML");
        final URI root = URI.create(requestPath);
        final String prefix = root.getPath().replaceAll("/+$", "") + "/";
        final StringBuilder json = new StringBuilder("[");
        SAXParserFactory factory = SAXParserFactory.newInstance();
        factory.setNamespaceAware(true);
        factory.newSAXParser().parse(new InputSource(new StringReader(xml)), new DefaultHandler() {
            String href, etag, date;
            long size;
            boolean collection;
            final StringBuilder value = new StringBuilder();
            public void startElement(String ns, String tag, String q, Attributes attrs) {
                value.setLength(0);
                if ("response".equals(tag)) { href = etag = date = ""; size = 0; collection = false; }
                if ("collection".equals(tag)) collection = true;
            }
            public void characters(char[] ch, int start, int length) { value.append(ch, start, length); }
            public void endElement(String ns, String tag, String q) {
                String v = value.toString().trim();
                value.setLength(0);
                switch (tag) {
                    case "href": href = v; break;
                    case "getetag": etag = v; break;
                    case "getlastmodified": date = v; break;
                    case "getcontentlength":
                        try { size = Long.parseLong(v); } catch (NumberFormatException ignored) {}
                        break;
                    case "response":
                        if (collection || href.isEmpty()) break;
                        try {
                            URI target = root.resolve(href);
                            if (root.getAuthority() != null && !root.getAuthority().equals(target.getAuthority())) break;
                            String path = target.getPath();
                            if (path == null || !path.startsWith(prefix)) break;
                            String name = path.substring(prefix.length());
                            if (!isSafeSyncFileName(name)) break;
                            long modified = 0;
                            try { modified = java.time.ZonedDateTime.parse(date,
                                java.time.format.DateTimeFormatter.RFC_1123_DATE_TIME).toInstant().toEpochMilli(); }
                            catch (java.time.DateTimeException ignored) {}
                            if (json.length() > 1) json.append(',');
                            json.append("{\"name\":").append(NativeEvents.quote(name)).append(",\"size\":").append(size)
                                .append(",\"lastModified\":").append(NativeEvents.quote(date))
                                .append(",\"modifiedAt\":").append(modified)
                                .append(",\"etag\":").append(NativeEvents.quote(etag)).append('}');
                        } catch (IllegalArgumentException ignored) {}
                }
            }
        });
        return json.append(']').toString();
    }

    private static String line(InputStream in) throws IOException {
        StringBuilder s = new StringBuilder();
        while (s.length() < 8192) {
            int b = in.read();
            if (b < 0) throw new EOFException();
            if (b == '\r') {
                if (in.read() != '\n') throw new IOException("Invalid HTTP line");
                return s.toString();
            }
            s.append((char)b);
        }
        throw new IOException("HTTP line too long");
    }

    static long copy(InputStream in, OutputStream out, long count, long limit) throws IOException {
        if (count > limit || count < -1) throw new IOException("Invalid transfer size");
        byte[] buf = new byte[32768];
        long total = 0;
        while (count < 0 || total < count) {
            int n = in.read(buf, 0, count < 0 ? buf.length : (int)Math.min(count - total, buf.length));
            if (n < 0) {
                if (count >= 0) throw new EOFException();
                break;
            }
            if ((total += n) > limit) throw new IOException("Transfer too large");
            out.write(buf, 0, n);
        }
        return total;
    }

    private static int response(InputStream in, OutputStream out, int limit) throws IOException {
        int status;
        Map<String, String> headers = new HashMap<>();
        int remaining = 65536;
        do {
            String first = line(in);
            remaining -= first.length() + 2;
            if (!first.matches("HTTP/1\\.[01] [0-9]{3}( .*)?")) throw new IOException("Invalid HTTP status");
            status = Integer.parseInt(first.substring(9, 12));
            headers.clear();
            for (String s; !(s = line(in)).isEmpty();) {
                int i = s.indexOf(':');
                if (i < 1 || (remaining -= s.length() + 2) < 0) throw new IOException("Invalid headers");
                String key = s.substring(0, i).toLowerCase(Locale.ROOT);
                if (headers.put(key, s.substring(i + 1).trim()) != null &&
                        (key.equals("content-length") || key.equals("transfer-encoding"))) throw new IOException("Duplicate framing");
            }
            if (remaining < 0) throw new IOException("Headers too large");
        } while (status == 100);
        // Each request owns one socket. Do not follow redirects or reuse error responses.
        if (status < 200 || status >= 300 || status == 204 || out == null) return status;
        String length = headers.get("content-length");
        String encoding = headers.get("transfer-encoding");
        if (encoding == null) {
            if (length != null && !length.matches("[0-9]+")) throw new IOException("Invalid length");
            copy(in, out, length == null ? -1 : Long.parseLong(length), limit);
        } else {
            if (length != null || !"chunked".equalsIgnoreCase(encoding)) throw new IOException("Invalid transfer encoding");
            long left = limit;
            while (true) {
                String hex = line(in).split(";", 2)[0].trim();
                if (!hex.matches("[0-9a-fA-F]{1,16}")) throw new IOException("Invalid chunk");
                long n = Long.parseLong(hex, 16);
                if (n == 0) {
                    for (String trailer; !(trailer = line(in)).isEmpty();)
                        if ((remaining -= trailer.length() + 2) < 0) throw new IOException("Trailers too large");
                    break;
                }
                left -= copy(in, out, n, left);
                if (!line(in).isEmpty()) throw new IOException("Invalid chunk boundary");
            }
        }
        return status;
    }

    private int request(String method, String url, int depth, InputStream data, long length, String type, OutputStream result)
            throws IOException {
        URI uri = URI.create(url);
        boolean tls = uri.getScheme().equalsIgnoreCase("https");
        String h = host(uri);
        int port = uri.getPort() < 0 ? (tls ? 443 : 80) : uri.getPort();
        if (length < 0 || length > MAX || (type != null && !type.matches("[ -~]{1,256}")))
            throw new IOException("Invalid upload");
        InetAddress ip = InetAddress.getByName(h);
        checkAddress(ip, !tls);
        try (Socket raw = new Socket()) {
            raw.connect(new InetSocketAddress(ip, port), TIMEOUT);
            raw.setSoTimeout(TIMEOUT);
            Socket socket = raw;
            if (tls) {
                SSLSocket ssl = (SSLSocket)((SSLSocketFactory)SSLSocketFactory.getDefault()).createSocket(raw, h, port, true);
                SSLParameters params = ssl.getSSLParameters();
                params.setEndpointIdentificationAlgorithm("HTTPS");
                ssl.setSSLParameters(params);
                ssl.startHandshake();
                socket = ssl;
            }
            OutputStream out = socket.getOutputStream();
            String headers = method + " " + uri.getRawPath() + " HTTP/1.1\r\nHost: " + uri.getRawAuthority()
                    + "\r\nConnection: close\r\nAuthorization: Basic " + auth + "\r\nContent-Length: " + length + "\r\n"
                    + (depth < 0 ? "" : "Depth: " + depth + "\r\n")
                    + (type == null ? "" : "Content-Type: " + type + "\r\n") + "\r\n";
            out.write(headers.getBytes(StandardCharsets.US_ASCII));
            if (data != null) copy(data, out, length, MAX);
            out.flush();
            return response(new BufferedInputStream(socket.getInputStream()), result, method.equals("GET") ? MAX : 8388608);
        }
    }

    private static void success(int status) throws IOException {
        if (status < 200 || status >= 300) throw new IOException("WebDAV HTTP " + status);
    }

    private void ensure() throws IOException {
        String path = endpoint;
        for (String part : base.split("/")) {
            if (part.isEmpty()) continue;
            path += "/" + part;
            int status = request("MKCOL", path + "/", -1, null, 0, null, null);
            if (status != 405) success(status);
        }
    }

    boolean testConnection() throws IOException {
        String path = joinUrl(endpoint, base, null);
        int status = request("PROPFIND", path, 0, null, 0, null, null);
        if (status == 404) {
            ensure();
            status = request("PROPFIND", path, 0, null, 0, null, null);
        }
        success(status);
        return true;
    }

    String listFiles() throws Exception {
        String path = joinUrl(endpoint, base, null);
        ByteArrayOutputStream xml = new ByteArrayOutputStream();
        success(request("PROPFIND", path, 1, null, 0, null, xml));
        return parsePropfindXml(xml.toString("UTF-8"), path);
    }

    void uploadFile(String name, InputStream in, long size, String type) throws IOException {
        if (name == null || size < 0 || size > MAX) throw new IOException("Invalid upload");
        String path = joinUrl(endpoint, base, name);
        ensure();
        success(request("PUT", path, -1, in, size, type, null));
    }

    void downloadFile(String name, OutputStream out) throws IOException {
        success(request("GET", joinUrl(endpoint, base, Objects.requireNonNull(name)), -1, null, 0, null, out));
    }

    void deleteFile(String name) throws IOException {
        success(request("DELETE", joinUrl(endpoint, base, Objects.requireNonNull(name)), -1, null, 0, null, null));
    }
}
