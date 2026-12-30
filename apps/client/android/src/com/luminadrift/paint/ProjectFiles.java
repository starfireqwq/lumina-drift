package com.luminadrift.paint;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.security.SecureRandom;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

/**
 * Storage Access Framework side of the zero-blocking save bridge. The WebView streams
 * the file to {@link LocalBridgeServer}; this class resolves the destination (persisted
 * Uri or ACTION_CREATE_DOCUMENT), stages the bytes in the private cache so a broken
 * transfer never truncates the original document, then writes the Uri on a dedicated
 * writer thread while reporting progress. Nothing here runs on the UI thread except
 * launching the picker and receiving its result.
 */
final class ProjectFiles implements LocalBridgeServer.SaveTarget {
    static final int SAVE_DOCUMENT = 201;
    private static final long STAGING_RESERVE_BYTES = 64L * 1024 * 1024;
    private final Activity activity;
    private final ExecutorService writer = Executors.newSingleThreadExecutor(runnable -> {
        Thread thread = new Thread(runnable, "lumina-saf-writer");
        thread.setDaemon(true);
        return thread;
    });
    private final Map<String, Session> sessions = new ConcurrentHashMap<>();
    private final SecureRandom random = new SecureRandom();
    private CompletableFuture<Uri> picking;

    private static final class Session {
        final Uri uri;
        final File transfer;
        boolean used;
        final long expectedSize;
        long stagedBytes;

        Session(Uri uri, File transfer, long expectedSize) {
            this.expectedSize = expectedSize;
            this.uri = uri;
            this.transfer = transfer;
        }
    }

    ProjectFiles(Activity activity) {
        this.activity = activity;
        File[] stale = activity.getCacheDir().listFiles((dir, name) -> name.startsWith("project-transfer"));
        if (stale != null) for (File file : stale) file.delete();
    }

    interface PrepareListener {
        void onPrepared(String ticket, String session, boolean canceled, String error);
    }

    private static final class PrepareState {
        volatile String result;
    }

    private final ConcurrentHashMap<String, PrepareState> tickets = new ConcurrentHashMap<>();
    private volatile PrepareListener prepareListener;

    void setPrepareListener(PrepareListener listener) {
        prepareListener = listener;
    }

    private Uri resolveTarget(String existing, boolean onlyExisting, long size) throws Exception {
        if (size > 0 && activity.getCacheDir().getUsableSpace() - STAGING_RESERVE_BYTES < size) {
            throw new Exception("裝置儲存空間不足，無法暫存這個檔案。");
        }
        if (existing != null && !existing.isEmpty()) {
            Uri parsed = Uri.parse(existing);
            if (isWritable(parsed)) return parsed;
        }
        if (onlyExisting) throw new Exception("上次的儲存位置已無法存取，請另存新檔。");
        return null;
    }

    private String createSession(Uri target, long size) {
        String id = newId();
        sessions.put(id, new Session(target, new File(activity.getCacheDir(), "project-transfer-" + id), size));
        return id;
    }

    @Override public String prepare(String name, String existing, boolean onlyExisting, long size) throws Exception {
        Uri target = resolveTarget(existing, onlyExisting, size);
        if (target == null) target = pick(name).get();
        return target == null ? null : createSession(target, size);
    }

    private static String ready(String session) {
        return "{\"ready\":true,\"session\":" + NativeEvents.quote(session) + "}";
    }

    private static String failure(String message) {
        return "{\"error\":" + NativeEvents.quote(message == null ? "無法準備儲存位置。" : message) + "}";
    }

    String startPrepareJson(String name, String existing, boolean onlyExisting, long size) {
        try {
            Uri target = resolveTarget(existing, onlyExisting, size);
            if (target != null) return ready(createSession(target, size));
            String ticket = newId();
            PrepareState state = new PrepareState();
            tickets.put(ticket, state);
            pick(name).whenComplete((uri, cause) -> {
                if (!tickets.containsKey(ticket)) return;
                String session = uri == null ? null : createSession(uri, size);
                String error = cause == null ? null : String.valueOf(cause.getMessage());
                boolean canceled = cause == null && uri == null;
                state.result = error != null ? failure(error) : canceled ? "{\"ready\":true,\"canceled\":true}" : ready(session);
                PrepareListener listener = prepareListener;
                if (listener != null) listener.onPrepared(ticket, session, canceled, error);
            });
            return "{\"pending\":true,\"ticket\":" + NativeEvents.quote(ticket) + "}";
        } catch (Exception error) {
            return failure(error.getMessage());
        }
    }

    String pollPrepareJson(String ticket) {
        PrepareState state = ticket == null ? null : tickets.get(ticket);
        if (state == null) return failure("儲存工作已失效，請重新儲存。");
        String result = state.result;
        if (result == null) return "{\"pending\":true}";
        tickets.remove(ticket, state);
        return result;
    }

    private boolean isWritable(Uri uri) {
        return activity.getContentResolver().getPersistedUriPermissions().stream()
            .anyMatch(permission -> permission.isWritePermission() && permission.getUri().equals(uri));
    }

    private CompletableFuture<Uri> pick(String requestedName) {
        String name = requestedName == null || requestedName.isEmpty() ? "artwork.lumina" : requestedName;
        final CompletableFuture<Uri> future = new CompletableFuture<>();
        synchronized (this) {
            if (picking != null) {
                future.completeExceptionally(new Exception("請等待目前的儲存完成。"));
                return future;
            }
            picking = future;
        }
        future.whenComplete((uri, error) -> {
            synchronized (this) {
                if (picking == future) picking = null;
            }
        });
        activity.runOnUiThread(() -> {
            try {
                Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType(mimeFor(name));
                intent.putExtra(Intent.EXTRA_TITLE, name);
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                    | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
                activity.startActivityForResult(intent, SAVE_DOCUMENT);
            } catch (Exception error) {
                future.completeExceptionally(error);
            }
        });
        return future;
    }

    static boolean isSupportedProjectFileName(String name) {
        if (name == null) return false;
        String lower = name.trim().toLowerCase(Locale.ROOT);
        return lower.endsWith(".lumina") || lower.endsWith(".luminaproj") || lower.endsWith(".psd")
            || lower.endsWith(".kra") || lower.endsWith(".clip") || lower.endsWith(".svg")
            || lower.endsWith(".ora") || lower.endsWith(".procreate");
    }

    static String mimeFor(String name) {
        String lower = name.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".gif")) return "image/gif";
        if (lower.endsWith(".mp4")) return "video/mp4";
        if (lower.endsWith(".webm")) return "video/webm";
        if (lower.endsWith(".psd")) return "image/vnd.adobe.photoshop";
        if (lower.endsWith(".kra")) return "application/octet-stream";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".ora")) return "image/openraster";
        // .clip and .procreate are supported for read-only import.
        if (lower.endsWith(".clip") || lower.endsWith(".procreate")) return "application/octet-stream";
        return "application/octet-stream";
    }

    /** Called on the UI thread from Activity#onActivityResult. */
    void onResult(int code, Intent data) {
        CompletableFuture<Uri> future;
        synchronized (this) {
            future = picking;
        }
        if (future == null) return;
        Uri uri;
        try {
            uri = code == Activity.RESULT_OK && data != null ? data.getData() : null;
        } catch (RuntimeException error) {
            future.completeExceptionally(error);
            return;
        }
        if (uri == null) {
            future.complete(null);
            return;
        }
        try {
            activity.getContentResolver().takePersistableUriPermission(uri,
                data.getFlags() & (Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION));
        } catch (Exception ignored) {
            // Some providers grant a one-time write only; the save still proceeds.
        }
        future.complete(uri);
    }

    @Override public String store(String id, InputStream body, long length, LocalBridgeServer.Progress progress) throws Exception {
        Session session = requireSession(id);
        synchronized (session) {
            if (session.used || session.stagedBytes != 0) throw new Exception("儲存工作已在進行中。");
            session.used = true;
        }
        try {
            if (session.expectedSize >= 0 && length != session.expectedSize) throw new Exception("儲存資料長度異常。");
            // 1) Stage the streamed bytes in the private cache (original document untouched on failure).
            try (FileOutputStream out = new FileOutputStream(session.transfer)) {
                long received = copy(body, out, length, "receive", progress);
                out.getFD().sync();
                if (received != length) throw new Exception("檔案傳輸中斷，原檔案未被修改。");
            }
            return writeStaged(session, length, progress);
        } finally {
            sessions.remove(id);
            session.transfer.delete();
        }
    }

    private Session requireSession(String id) throws Exception {
        Session session = sessions.get(id);
        if (session == null) throw new Exception("儲存工作已失效，請重新儲存。");
        return session;
    }

    void appendChunk(String id, byte[] data, long total, LocalBridgeServer.Progress progress) throws Exception {
        Session session = requireSession(id);
        synchronized (session) {
            if (session.used || total != session.expectedSize || data.length > total - session.stagedBytes) throw new Exception("儲存資料長度異常。");
            try (FileOutputStream out = new FileOutputStream(session.transfer, true)) {
                out.write(data);
            }
            session.stagedBytes += data.length;
            if (session.stagedBytes == total || session.stagedBytes / (1024 * 1024)
                    != (session.stagedBytes - data.length) / (1024 * 1024)) {
                progress.report("receive", session.stagedBytes, total);
            }
        }
    }

    String commitStaged(String id, long expectedLength, LocalBridgeServer.Progress progress) throws Exception {
        Session session = requireSession(id);
        synchronized (session) {
            if (session.used) throw new Exception("儲存工作已在進行中。");
            session.used = true;
        }
        try {
            if (session.expectedSize != expectedLength || session.stagedBytes != expectedLength
                    || session.transfer.length() != expectedLength) {
                throw new Exception("檔案傳輸中斷，原檔案未被修改。");
            }
            try (FileOutputStream out = new FileOutputStream(session.transfer, true)) {
                out.getFD().sync();
            }
            return writeStaged(session, expectedLength, progress);
        } finally {
            sessions.remove(id);
            session.transfer.delete();
        }
    }

    private String writeStaged(Session session, long length, LocalBridgeServer.Progress progress) throws Exception {
        try {
            Future<String> write = writer.submit(() -> {
                try (InputStream in = new FileInputStream(session.transfer);
                     OutputStream out = activity.getContentResolver().openOutputStream(session.uri, "wt")) {
                    if (out == null) throw new Exception("無法寫入選擇的檔案。");
                    if (copy(in, out, length, "write", progress) != length)
                        throw new Exception("暫存檔讀取不完整，請重新儲存。");
                    out.flush();
                }
                return session.uri.toString();
            });
            return write.get();
        } catch (ExecutionException error) {
            Throwable cause = error.getCause();
            throw cause instanceof Exception ? (Exception) cause : new Exception(String.valueOf(cause));
        }
    }

    private static long copy(InputStream in, OutputStream out, long total, String phase,
                             LocalBridgeServer.Progress progress) throws Exception {
        byte[] buffer = new byte[64 * 1024];
        long done = 0;
        long reported = 0;
        progress.report(phase, 0, total);
        int count;
        while ((count = in.read(buffer)) != -1) {
            out.write(buffer, 0, count);
            done += count;
            // Avoid queuing thousands of WebView evaluations for a large video.
            if (done == total || done - reported >= Math.max(buffer.length, total / 100)) {
                progress.report(phase, done, total);
                reported = done;
            }
        }
        return done;
    }

    @Override public void discard(String id) {
        Session session = sessions.get(id);
        if (session == null) return;
        synchronized (session) {
            if (session.used) return;
            session.used = true;
        }
        sessions.remove(id);
        session.transfer.delete();
    }

    private String newId() {
        byte[] bytes = new byte[16];
        random.nextBytes(bytes);
        StringBuilder out = new StringBuilder(32);
        for (byte b : bytes) out.append(String.format(Locale.ROOT, "%02x", b & 0xff));
        return out.toString();
    }

    void shutdown() {
        CompletableFuture<Uri> future;
        synchronized (this) {
            future = picking;
            picking = null;
        }
        if (future != null) future.completeExceptionally(new Exception("App closed before the save finished."));
        prepareListener = null;
        tickets.clear();
        writer.shutdownNow();
        for (Session session : sessions.values()) session.transfer.delete();
        sessions.clear();
    }
}
