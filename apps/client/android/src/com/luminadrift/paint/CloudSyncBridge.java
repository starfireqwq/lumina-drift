package com.luminadrift.paint;

import android.app.Activity;
import android.content.*;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.DocumentsContract.Document;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import org.json.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.util.*;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;

final class CloudSyncBridge {
    static final int PICK = 6321;
    private static final int RW = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
    private static final String KEY = "lumina_cloud_sync_webdav_v1";
    private static final String FOLDER_SETTING = "sealed_tree";
    private static final String WEBDAV_SETTING = "sealed_webdav";
    private final Activity activity;
    private final ContentResolver resolver;
    private final SharedPreferences prefs;
    private String ticket, pickResult;
    private final Map<String, File> transfers = new HashMap<>();

    CloudSyncBridge(Activity owner) {
        activity = owner;
        resolver = owner.getContentResolver();
        prefs = owner.getSharedPreferences("lumina_cloud_sync", Context.MODE_PRIVATE);
    }

    private String pref(String key) { return prefs.getString(key, ""); }

    private synchronized String pickStart() throws Exception {
        if (ticket != null && pickResult == null) throw new IOException("Folder picker busy");
        ticket = UUID.randomUUID().toString();
        pickResult = null;
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(RW |
                Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
        activity.runOnUiThread(() -> {
            try { activity.startActivityForResult(intent, PICK); }
            catch (RuntimeException e) { onResult(Activity.RESULT_CANCELED, null); }
        });
        return new JSONObject().put("ticket", ticket).toString();
    }

    synchronized void onResult(int result, Intent data) {
        pickResult = "null";
        if (result != Activity.RESULT_OK || data == null || data.getData() == null) return;
        try {
            Uri tree = data.getData();
            if ((data.getFlags() & RW) != RW || !DocumentsContract.isTreeUri(tree))
                throw new IOException("Read and write grants required");
            String path = tree.toString();
            String encrypted = seal(FOLDER_SETTING, path);
            String old = folderForRelease();
            resolver.takePersistableUriPermission(tree, RW);
            try { saveFolder(encrypted); }
            catch (IOException e) {
                if (!old.equals(path)) release(path);
                throw e;
            }
            if (!old.equals(path)) release(old);
            pickResult = status();
        } catch (Exception e) { pickResult = "{\"error\":\"Cannot persist folder access\"}"; }
    }

    private void release(String old) {
        if (!old.isEmpty()) {
            try { resolver.releasePersistableUriPermission(Uri.parse(old), RW); }
            catch (SecurityException ignored) {}
        }
    }

    private synchronized String pickPoll(String id) throws Exception {
        if (ticket == null || !ticket.equals(id)) throw new IOException("Invalid picker ticket");
        if (pickResult == null) return "{\"pending\":true}";
        ticket = null;
        return pickResult;
    }

    private void saveFolder(String encrypted) throws IOException {
        if (!prefs.edit().putString(FOLDER_SETTING, encrypted).remove("tree").commit())
            throw new IOException("Cannot save folder configuration");
    }

    private String readFolderPath() throws Exception {
        String encrypted = pref(FOLDER_SETTING);
        return encrypted.isEmpty() ? pref("tree") : unseal(FOLDER_SETTING, encrypted);
    }

    private String folderForRelease() {
        try { return readFolderPath(); } catch (Exception e) { return pref("tree"); }
    }

    private synchronized String folderPath() throws Exception {
        String path = readFolderPath();
        if (!path.isEmpty() && !prefs.contains(FOLDER_SETTING)) saveFolder(seal(FOLDER_SETTING, path));
        return path;
    }

    private String status() throws Exception {
        String path = folderPath();
        return new JSONObject().put("configured", !path.isEmpty()).put("folderPath", path).toString();
    }

    private synchronized String clearFolder() throws Exception {
        String old = folderForRelease();
        if (!prefs.edit().remove(FOLDER_SETTING).remove("tree").commit())
            throw new IOException("Cannot clear folder configuration");
        release(old);
        return status();
    }

    private Uri tree() throws Exception {
        Uri uri = Uri.parse(folderPath());
        for (UriPermission p : resolver.getPersistedUriPermissions())
            if (uri.equals(p.getUri()) && p.isReadPermission() && p.isWritePermission()) return uri;
        throw new IOException("Select the sync folder again");
    }

    private static void safe(String name) throws IOException {
        if (!CloudSyncWebDavClient.isSafeSyncFileName(name)) throw new IOException("Unsafe sync filename");
    }

    // Only accept document IDs returned by the provider for immediate children.
    private Uri find(Uri tree, String wanted, JSONArray list) throws Exception {
        String root = DocumentsContract.getTreeDocumentId(tree);
        Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, root);
        String[] cols = { Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE,
                Document.COLUMN_SIZE, Document.COLUMN_LAST_MODIFIED };
        Uri found = null;
        try (Cursor c = resolver.query(children, cols, null, null, null)) {
            if (c == null || c.getExtras().getBoolean(DocumentsContract.EXTRA_LOADING)) throw new IOException("Folder unavailable");
            while (c.moveToNext()) {
                String name = c.getString(1);
                if (Document.MIME_TYPE_DIR.equals(c.getString(2)) || !CloudSyncWebDavClient.isSafeSyncFileName(name)) continue;
                if (list != null) {
                    list.put(new JSONObject().put("name", name).put("size", c.getLong(3))
                            .put("modifiedAt", c.getLong(4)).put("hash", ""));
                } else if (name.equals(wanted)) {
                    if (found != null) throw new IOException("Duplicate document name");
                    found = DocumentsContract.buildDocumentUriUsingTree(tree, c.getString(0));
                }
            }
        }
        return found;
    }

    private Uri document(String name, boolean create) throws Exception {
        safe(name);
        Uri tree = tree();
        Uri doc = find(tree, name, null);
        if (doc == null && create) {
            Uri parent = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree));
            doc = DocumentsContract.createDocument(resolver, parent, "application/octet-stream", name);
        }
        if (doc == null) throw new FileNotFoundException(name);
        return doc;
    }

    private KeyStore store() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        return ks;
    }

    private SecretKey key(boolean create) throws Exception {
        KeyStore ks = store();
        if (ks.containsAlias(KEY)) return (SecretKey)ks.getKey(KEY, null);
        if (!create) throw new GeneralSecurityException("Missing cloud sync key");
        KeyGenerator gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        gen.init(new KeyGenParameterSpec.Builder(KEY, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return gen.generateKey();
    }

    private String seal(String purpose, String value) throws Exception {
        Cipher aes = Cipher.getInstance("AES/GCM/NoPadding");
        aes.init(Cipher.ENCRYPT_MODE, key(true));
        aes.updateAAD(purpose.getBytes(StandardCharsets.UTF_8));
        Base64.Encoder encoder = Base64.getEncoder();
        return new JSONObject().put("iv", encoder.encodeToString(aes.getIV()))
                .put("ciphertext", encoder.encodeToString(aes.doFinal(value.getBytes(StandardCharsets.UTF_8))))
                .toString();
    }

    private String unseal(String purpose, String value) throws Exception {
        JSONObject encrypted = new JSONObject(value);
        return decrypt(purpose, encrypted.getString("iv"), encrypted.getString("ciphertext"));
    }

    private String decrypt(String purpose, String iv, String ciphertext) throws Exception {
        Cipher aes = Cipher.getInstance("AES/GCM/NoPadding");
        Base64.Decoder decoder = Base64.getDecoder();
        aes.init(Cipher.DECRYPT_MODE, key(false), new GCMParameterSpec(128, decoder.decode(iv)));
        aes.updateAAD(purpose.getBytes(StandardCharsets.UTF_8));
        return new String(aes.doFinal(decoder.decode(ciphertext)), StandardCharsets.UTF_8);
    }

    private SharedPreferences.Editor removeLegacyWebDav(SharedPreferences.Editor edit) {
        return edit.remove("url").remove("base").remove("user").remove("iv").remove("secret");
    }

    private void saveEncryptedConfig(JSONObject config) throws Exception {
        String encrypted = seal(WEBDAV_SETTING, config.toString());
        if (!removeLegacyWebDav(prefs.edit().putString(WEBDAV_SETTING, encrypted)).commit())
            throw new IOException("Cannot save WebDAV configuration");
    }

    private JSONObject storedConfig(boolean migrate) throws Exception {
        String encrypted = pref(WEBDAV_SETTING);
        if (!encrypted.isEmpty()) return new JSONObject(unseal(WEBDAV_SETTING, encrypted));

        String url = pref("url"), user = pref("user"), secret = pref("secret");
        if (url.isEmpty()) return new JSONObject();
        String password = secret.isEmpty() ? "" : decrypt(url + "\n" + user, pref("iv"), secret);
        JSONObject config = new JSONObject().put("url", url).put("basePath", pref("base"))
                .put("username", user).put("password", password);
        if (migrate) saveEncryptedConfig(config);
        return config;
    }

    synchronized String getConfigJson() throws Exception {
        boolean available = true;
        try { store(); Cipher.getInstance("AES/GCM/NoPadding"); } catch (Exception e) { available = false; }
        JSONObject config = available ? storedConfig(true) : new JSONObject();
        String url = config.optString("url");
        return new JSONObject().put("configured", !url.isEmpty()).put("url", url)
                .put("basePath", config.optString("basePath")).put("username", config.optString("username"))
                .put("hasPassword", !config.optString("password").isEmpty())
                .put("encryptionAvailable", available).toString();
    }

    synchronized String saveConfig(String json) throws Exception {
        JSONObject config = new JSONObject(json);
        String url = config.getString("url"), base = config.optString("basePath"), user = config.optString("username");
        new CloudSyncWebDavClient(url, base, user, "");
        String password = config.optString("password");
        if (password.isEmpty() && config.optBoolean("keepExistingPassword", !config.has("password"))) {
            JSONObject old = storedConfig(false);
            if (url.equals(old.optString("url")) && base.equals(old.optString("basePath")) &&
                    user.equals(old.optString("username"))) password = old.optString("password");
        }
        saveEncryptedConfig(new JSONObject().put("url", url).put("basePath", base)
                .put("username", user).put("password", password));
        return getConfigJson();
    }

    private synchronized CloudSyncWebDavClient client() throws Exception {
        JSONObject config = storedConfig(true);
        return new CloudSyncWebDavClient(config.optString("url"), config.optString("basePath"),
                config.optString("username"), config.optString("password"));
    }

    synchronized String start() throws Exception {
        if (transfers.size() >= 8) throw new IOException("Too many transfers");
        String id = UUID.randomUUID().toString();
        transfers.put(id, File.createTempFile("cloud-", ".tmp", activity.getCacheDir()));
        return JSONObject.quote(id);
    }

    private synchronized File stage(String id) throws IOException {
        File file = transfers.get(id);
        if (file == null) throw new IOException("Invalid transfer");
        return file;
    }

    synchronized String append(String id, String data) throws Exception {
        File f = stage(id);
        if (data.length() > 131072 || f.length() + data.length() > CloudSyncWebDavClient.MAX)
            throw new IOException("Transfer too large");
        try (OutputStream out = new FileOutputStream(f, true)) {
            out.write(data.getBytes(StandardCharsets.ISO_8859_1));
        }
        return "true";
    }

    synchronized String chunk(String id, long offset) throws Exception {
        try (RandomAccessFile in = new RandomAccessFile(stage(id), "r")) {
            if (offset < 0 || offset >= in.length()) throw new IOException("Invalid offset");
            byte[] buf = new byte[(int)Math.min(131072, in.length() - offset)];
            in.seek(offset);
            in.readFully(buf);
            return JSONObject.quote(new String(buf, StandardCharsets.ISO_8859_1));
        }
    }

    synchronized String discard(String id) {
        File f = transfers.remove(id);
        if (f != null) f.delete();
        return "true";
    }

    synchronized void close() {
        for (File f : transfers.values()) f.delete();
        transfers.clear();
    }

    // Called only on WebView's background request interception thread.
    String control(Uri query) throws Exception {
        String action = query.getQueryParameter("action"), name = query.getQueryParameter("name");
        String id = query.getQueryParameter("id");
        switch (action) {
            case "pickStart": return pickStart();
            case "pickPoll": return pickPoll(id);
            case "getStatus": return status();
            case "clear": return clearFolder();
            case "test": find(tree(), null, null); return "true";
            case "list":
                JSONArray list = new JSONArray();
                find(tree(), null, list);
                return list.toString();
            case "remove":
                if (!DocumentsContract.deleteDocument(resolver, document(name, false))) throw new IOException("Delete failed");
                return "true";
            case "getConfig": return getConfigJson();
            case "clearConfig":
                synchronized (this) {
                    if (!removeLegacyWebDav(prefs.edit().remove(WEBDAV_SETTING)).commit())
                        throw new IOException("Cannot clear WebDAV configuration");
                    return getConfigJson();
                }
            case "davTest": return String.valueOf(client().testConnection());
            case "davList": return client().listFiles();
            case "davRemove": safe(name); client().deleteFile(name); return "true";
            case "read": case "download": {
                safe(name);
                File file = stage(id);
                try (OutputStream out = new FileOutputStream(file)) {
                    if ("download".equals(action)) client().downloadFile(name, out);
                    else try (InputStream in = resolver.openInputStream(document(name, false))) {
                        if (in == null) throw new IOException("Cannot open document");
                        CloudSyncWebDavClient.copy(in, out, -1, CloudSyncWebDavClient.MAX);
                    }
                }
                return String.valueOf(file.length());
            }
            case "write": case "upload": {
                safe(name);
                File file = stage(id);
                long size = Long.parseLong(query.getQueryParameter("size"));
                if (size != file.length()) throw new IOException("Incomplete transfer");
                try (InputStream in = new FileInputStream(file)) {
                    if ("upload".equals(action)) client().uploadFile(name, in, size, query.getQueryParameter("type"));
                    else try (OutputStream out = resolver.openOutputStream(document(name, true), "wt")) {
                        if (out == null) throw new IOException("Cannot write document");
                        CloudSyncWebDavClient.copy(in, out, size, CloudSyncWebDavClient.MAX);
                    }
                }
                return "true";
            }
            default: throw new IOException("Unknown cloud sync action");
        }
    }
}
