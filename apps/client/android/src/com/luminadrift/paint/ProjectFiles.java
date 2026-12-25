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

        Session(Uri uri, File transfer) {
            this.uri = uri;
            this.transfer = transfer;
        }
    }

    ProjectFiles(Activity activity) {
        this.activity = activity;
        File[] stale = activity.getCacheDir().listFiles((dir, name) -> name.startsWith("project-transfer"));
        if (stale != null) for (File file : stale) file.delete();
    }

    @Override public String prepare(String name, String existing, boolean onlyExisting, long size) throws Exception {
        File cache = activity.getCacheDir();
        if (size > 0 && cache.getUsableSpace() < size + STAGING_RESERVE_BYTES) {
            throw new Exception("裝置儲存空間不足，無法暫存這個檔案。");
        }
        Uri target = null;
        if (existing != null && !existing.isEmpty()) {
            Uri parsed = Uri.parse(existing);
            if (isWritable(parsed)) target = parsed;
        }
        if (target == null) {
            if (onlyExisting) throw new Exception("上次的儲存位置已無法存取，請另存新檔。");
            target = pick(name == null || name.isEmpty() ? "artwork.lumina" : name);
            if (target == null) return null;
        }
        String id = newId();
        sessions.put(id, new Session(target, new File(cache, "project-transfer-" + id)));
        return id;
    }

    private boolean isWritable(Uri uri) {
        return activity.getContentResolver().getPersistedUriPermissions().stream()
            .anyMatch(permission -> permission.isWritePermission() && permission.getUri().equals(uri));
    }

    private Uri pick(String name) throws Exception {
        final CompletableFuture<Uri> future = new CompletableFuture<>();
        synchronized (this) {
            if (picking != null) throw new Exception("請等待目前的儲存完成。");
            picking = future;
        }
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
        try {
            return future.get();
        } catch (ExecutionException error) {
            Throwable cause = error.getCause();
            throw cause instanceof Exception ? (Exception) cause : new Exception(String.valueOf(cause));
        } finally {
            synchronized (this) {
                if (picking == future) picking = null;
            }
        }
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
        if (code != Activity.RESULT_OK || data == null || data.getData() == null) {
            future.complete(null);
            return;
        }
        Uri uri = data.getData();
        try {
            activity.getContentResolver().takePersistableUriPermission(uri,
                data.getFlags() & (Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION));
        } catch (Exception ignored) {
            // Some providers grant a one-time write only; the save still proceeds.
        }
        future.complete(uri);
    }

    @Override public String store(String id, InputStream body, long length, LocalBridgeServer.Progress progress) throws Exception {
        Session session = sessions.get(id);
        if (session == null) throw new Exception("儲存工作已失效，請重新儲存。");
        synchronized (session) {
            if (session.used) throw new Exception("儲存工作已在進行中。");
            session.used = true;
        }
        try {
            // 1) Stage the streamed bytes in the private cache (original document untouched on failure).
            try (FileOutputStream out = new FileOutputStream(session.transfer)) {
                long received = copy(body, out, length, "receive", progress);
                out.getFD().sync();
                if (received != length) throw new Exception("檔案傳輸中斷，原檔案未被修改。");
            }
            // 2) Write the destination Uri on the serialized SAF writer thread.
            Future<String> write = writer.submit(() -> {
                try (InputStream in = new FileInputStream(session.transfer);
                     OutputStream out = activity.getContentResolver().openOutputStream(session.uri, "wt")) {
                    if (out == null) throw new Exception("無法寫入選擇的檔案。");
                    copy(in, out, length, "write", progress);
                    out.flush();
                }
                return session.uri.toString();
            });
            try {
                return write.get();
            } catch (ExecutionException error) {
                Throwable cause = error.getCause();
                throw cause instanceof Exception ? (Exception) cause : new Exception(String.valueOf(cause));
            }
        } finally {
            sessions.remove(id);
            session.transfer.delete();
        }
    }

    private static long copy(InputStream in, OutputStream out, long total, String phase,
                             LocalBridgeServer.Progress progress) throws Exception {
        byte[] buffer = new byte[256 * 1024];
        long done = 0;
        progress.report(phase, 0, total);
        int count;
        while ((count = in.read(buffer)) != -1) {
            out.write(buffer, 0, count);
            done += count;
            progress.report(phase, done, total);
        }
        return done;
    }

    @Override public void discard(String id) {
        Session session = sessions.get(id);
        if (session == null) return;
        synchronized (session) {
            if (session.used) return; // store() cleans up its own session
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
        writer.shutdownNow();
        for (Session session : sessions.values()) session.transfer.delete();
        sessions.clear();
    }
}
