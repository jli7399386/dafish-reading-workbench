package com.dafish.study;

import android.Manifest;
import android.app.Activity;
import android.graphics.Bitmap;
import android.graphics.pdf.PdfRenderer;
import android.os.ParcelFileDescriptor;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import java.util.Locale;
import android.os.Environment;
import android.provider.Settings;
import android.view.ActionMode;
import android.view.KeyEvent;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.charset.Charset;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.List;

public class MainActivity extends Activity {
    private WebView web;
    private File booksDir;
    private String screen = "shelf";
    private android.net.Uri pendingUri = null;
    private TextToSpeech tts = null;
    private android.media.MediaPlayer mediaPlayer = null;
    private boolean ttsOk = false;
    private PdfRenderer pdfRenderer;
    private ParcelFileDescriptor pdfFd;
    private String pdfOpenPath = "";
    private final Object pdfLock = new Object();
    private static final int REQ_PICK = 1001;
    private static final int REQ_PICK_IMAGES = 1002;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        requestWindowFeature(Window.FEATURE_NO_TITLE);

        booksDir = new File(getFilesDir(), "books");
        if (!booksDir.exists()) booksDir.mkdirs();

        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        s.setUseWideViewPort(false);
        s.setSupportZoom(false);
        s.setTextZoom(100);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                // 和影音工作台同一个做法：等启动段把界面铺好（它有一句固定的
                // gotoModule('home')）再投递，否则刚打开的页面会被顶回主页。
                if (pendingUri != null) {
                    web.postDelayed(new Runnable() { public void run() { dispatchExternalFile(); } }, 900);
                }
            }
        });
        web.setWebChromeClient(new WebChromeClient());
        web.addJavascriptInterface(new Bridge(), "AndroidBridge");
        web.loadUrl("file:///android_asset/index.html");
        setContentView(web);
        try {
            if (getIntent() != null && getIntent().getData() != null) pendingUri = getIntent().getData();
        } catch (Exception ignored) {}

        try {
            android.content.IntentFilter bgf = new android.content.IntentFilter(TtsService.ACTION_BG);
            registerReceiver(new android.content.BroadcastReceiver() {
                public void onReceive(android.content.Context c, android.content.Intent i) {
                    final String what = i == null ? "" : i.getStringExtra("what");
                    if ("open".equals(what)) {
                        try { startActivity(new android.content.Intent(MainActivity.this, MainActivity.class)); } catch (Exception ignored) {}
                        return;
                    }
                    callJs("window.onBgAction&&window.onBgAction(" + JSONObject.quote(what == null ? "" : what) + ")");
                }
            }, bgf);
        } catch (Exception ignored) {}

        tts = new TextToSpeech(this, new TextToSpeech.OnInitListener() {
            public void onInit(int status) {
                if (status == TextToSpeech.SUCCESS && tts != null) {
                    try {
                        int r = tts.setLanguage(Locale.CHINA);
                        if (r == TextToSpeech.LANG_MISSING_DATA || r == TextToSpeech.LANG_NOT_SUPPORTED) {
                            tts.setLanguage(Locale.getDefault());
                        }
                        tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                            public void onStart(String id) { callJs("window.onTts&&window.onTts('start'," + JSONObject.quote(id) + ")"); }
                            public void onDone(String id) { callJs("window.onTts&&window.onTts('done'," + JSONObject.quote(id) + ")"); }
                            public void onError(String id) { callJs("window.onTts&&window.onTts('error'," + JSONObject.quote(id) + ")"); }
                        });
                        ttsOk = true;
                        callJs("window.onTtsReady&&window.onTtsReady(true)");
                    } catch (Exception e) {
                        callJs("window.onTtsReady&&window.onTtsReady(false)");
                    }
                } else {
                    callJs("window.onTtsReady&&window.onTtsReady(false)");
                }
            }
        });

        ensurePermissions();
    }

    private void ensurePermissions() {
        if (Build.VERSION.SDK_INT >= 30) {
            if (!Environment.isExternalStorageManager()) {
                try {
                    Intent i = new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION);
                    i.setData(Uri.parse("package:" + getPackageName()));
                    startActivity(i);
                } catch (Exception e) {
                    try { startActivity(new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION)); } catch (Exception ignored) {}
                }
            }
        } else {
            List<String> need = new ArrayList<>();
            if (checkSelfPermission(Manifest.permission.READ_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED)
                need.add(Manifest.permission.READ_EXTERNAL_STORAGE);
            if (checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED)
                need.add(Manifest.permission.WRITE_EXTERNAL_STORAGE);
            if (!need.isEmpty()) requestPermissions(need.toArray(new String[0]), 1);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        try {
            if (intent != null && intent.getData() != null) {
                pendingUri = intent.getData();
                dispatchExternalFile();
            }
        } catch (Exception ignored) {}
    }

    /* 阅读页用自己画的选字条，尽量屏蔽系统那条。
       ⚠️ 实测：这条路在华为/HarmonyOS 上拦不住 WebView 自己发起的悬浮 ActionMode，
       系统条仍会出现。要彻底屏蔽得继承 WebView 重写 startActionMode。
       原因：Chromium 在拖动选区把手（MenuSourceType.ADJUST_SELECTION）后会先把
       选字弹窗收掉，而它只会在「窗口重新获得焦点」时调用
       restoreSelectionPopupsIfNecessary() 恢复 —— 所以表现为「拖完选区，复制条
       不见了；切出应用再切回来又出现」。这个行为无法从 JS 侧修正。 */
    private boolean readerSelectMode = false;

    @Override
    public ActionMode onWindowStartingActionMode(ActionMode.Callback callback, int type) {
        if (readerSelectMode) return null;
        return super.onWindowStartingActionMode(callback, type);
    }

    @Override
    public ActionMode onWindowStartingActionMode(ActionMode.Callback callback) {
        if (readerSelectMode) return null;
        return super.onWindowStartingActionMode(callback);
    }

    @Override
    public boolean onKeyDown(int code, KeyEvent e) {
        if (code == KeyEvent.KEYCODE_BACK) {
            // 老写法靠 Java 侧的 screen 变量判断要不要退桌面，但 screen 只在少数地方更新，
            // 进过一次写作页后就永远停在 "editor"，于是每次回退都被吞掉、再也退不到桌面。
            // 现在统一问 JS：dshBack() 返回 true 表示「我自己处理了」，false 才真的退桌面。
            if (web == null) { finish(); return true; }
            try {
                web.evaluateJavascript(
                    "(function(){try{return window.dshBack?!!window.dshBack():false}catch(e){return false}})()",
                    new android.webkit.ValueCallback<String>() {
                        public void onReceiveValue(String v) {
                            if (!"true".equals(v)) {
                                runOnUiThread(new Runnable() { public void run() { finish(); } });
                            }
                        }
                    });
            } catch (Exception ex) {
                finish();
            }
            return true;
        }
        return super.onKeyDown(code, e);
    }

    /* ================= JS 桥 ================= */
    public class Bridge {

        /* ---------- 书架存取（存应用私有目录，删了 APK 才没） ---------- */
        @JavascriptInterface
        public void saveBook(String json) {
            try {
                JSONObject o = new JSONObject(json);
                String id = o.optString("id");
                if (id.isEmpty()) return;
                writeFile(new File(booksDir, id + ".json"), json);
                // 索引
                JSONArray idx = new JSONArray(readIndex());
                JSONObject meta = new JSONObject();
                meta.put("id", id);
                meta.put("title", o.optString("title"));
                meta.put("fmt", o.optString("fmt"));
                meta.put("size", o.optLong("size"));
                meta.put("chaptersCount", o.optInt("chaptersCount"));
                meta.put("createdAt", o.optLong("createdAt"));
                meta.put("lastOpen", o.optLong("lastOpen"));
                meta.put("last", o.opt("last"));
                meta.put("pdfPath", o.optString("pdfPath"));
                meta.put("pages", o.optInt("pages"));
                boolean found = false;
                for (int i = 0; i < idx.length(); i++) {
                    if (id.equals(idx.getJSONObject(i).optString("id"))) { idx.put(i, meta); found = true; break; }
                }
                if (!found) idx.put(meta);
                writeFile(new File(booksDir, "library.json"), idx.toString());
            } catch (Exception ignored) {}
        }

        @JavascriptInterface
        public String listBooks() {
            try { return readIndex(); } catch (Exception e) { return "[]"; }
        }

        @JavascriptInterface
        public String loadBook(String id) {
            try {
                File f = new File(booksDir, id + ".json");
                if (!f.exists()) return "";
                return readAll(f);
            } catch (Exception e) { return ""; }
        }

        @JavascriptInterface
        public void saveNotes(String id, String json) {
            try {
                JSONArray idx = new JSONArray(readIndex());
                for (int i = 0; i < idx.length(); i++) {
                    JSONObject m = idx.getJSONObject(i);
                    if (id.equals(m.optString("id"))) {
                        m.put("notes", new JSONArray(json));
                        writeFile(new File(booksDir, "library.json"), idx.toString());
                        return;
                    }
                }
            } catch (Exception ignored) {}
        }

        @JavascriptInterface
        public void saveMarks(String id, String json) {
            try {
                JSONArray idx = new JSONArray(readIndex());
                for (int i = 0; i < idx.length(); i++) {
                    JSONObject m = idx.getJSONObject(i);
                    if (id.equals(m.optString("id"))) {
                        m.put("marks", new JSONArray(json));
                        writeFile(new File(booksDir, "library.json"), idx.toString());
                        return;
                    }
                }
            } catch (Exception ignored) {}
        }

        @JavascriptInterface
        public void deleteBook(String id) {
            try {
                new File(booksDir, id + ".json").delete();
                JSONArray idx = new JSONArray(readIndex());
                JSONArray out = new JSONArray();
                for (int i = 0; i < idx.length(); i++) {
                    JSONObject m = idx.getJSONObject(i);
                    if (!id.equals(m.optString("id"))) out.put(m);
                }
                writeFile(new File(booksDir, "library.json"), out.toString());
            } catch (Exception ignored) {}
        }

        /* ---------- 文件系统 ---------- */
        @JavascriptInterface
        public boolean hasAllFiles() {
            if (Build.VERSION.SDK_INT >= 30) return Environment.isExternalStorageManager();
            return checkSelfPermission(Manifest.permission.READ_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED;
        }

        @JavascriptInterface
        public void requestAllFiles() {
            runOnUiThread(new Runnable() { public void run() { ensurePermissions(); } });
        }

        @JavascriptInterface
        public String extDir() {
            return Environment.getExternalStorageDirectory().getAbsolutePath();
        }

        @JavascriptInterface
        public String saveDataUrl(String path, String dataUrl) {
            try {
                java.io.File f = new java.io.File(path);
                java.io.File dir = f.getParentFile();
                if (dir != null && !dir.exists()) dir.mkdirs();
                String b64 = dataUrl;
                int comma = b64.indexOf(",");
                if (comma > 0) b64 = b64.substring(comma + 1);
                byte[] data = android.util.Base64.decode(b64, android.util.Base64.DEFAULT);
                java.io.FileOutputStream fo = new java.io.FileOutputStream(f);
                fo.write(data);
                fo.close();
                return "ok";
            } catch (Exception e) { return String.valueOf(e); }
        }

        @JavascriptInterface
        public String writeDataUrl(String path, String dataUrl) {
            return saveDataUrl(path, dataUrl);
        }

        @JavascriptInterface
        public String listDir(String path) {
            JSONArray arr = new JSONArray();
            try {
                File d = new File(path);
                if (!d.exists() || !d.isDirectory()) return "[]";
                File[] fs = d.listFiles();
                if (fs == null) return "[]";
                Arrays.sort(fs, new Comparator<File>() {
                    public int compare(File a, File b) {
                        if (a.isDirectory() != b.isDirectory()) return a.isDirectory() ? -1 : 1;
                        return a.getName().compareToIgnoreCase(b.getName());
                    }
                });
                for (File f : fs) {
                    if (f.getName().startsWith(".")) continue;
                    JSONObject o = new JSONObject();
                    o.put("name", f.getName());
                    o.put("dir", f.isDirectory());
                    o.put("size", f.length());
                    o.put("mtime", f.lastModified());
                    arr.put(o);
                }
            } catch (Exception ignored) {}
            return arr.toString();
        }

        /* 读文本：自动识别 BOM / UTF-8 / GB18030，返回 {text, enc} */
        @JavascriptInterface
        public String readText(String path) {
            try {
                File f = new File(path);
                if (!f.exists() || !f.isFile()) return "";
                if (f.length() > 80L * 1024 * 1024) return "";
                byte[] data = readBytes(f);
                return decode(data);
            } catch (Exception e) { return ""; }
        }

        /* 写文本：按指定编码写回 */
        @JavascriptInterface
        public String writeText(String path, String text, String enc) {
            try {
                File f = new File(path);
                File p = f.getParentFile();
                if (p != null && !p.exists()) p.mkdirs();
                byte[] out;
                if ("utf-8-bom".equals(enc)) {
                    byte[] body = text.getBytes(Charset.forName("UTF-8"));
                    out = new byte[body.length + 3];
                    out[0] = (byte) 0xEF; out[1] = (byte) 0xBB; out[2] = (byte) 0xBF;
                    System.arraycopy(body, 0, out, 3, body.length);
                } else if ("utf-16le".equals(enc)) {
                    byte[] body = text.getBytes(Charset.forName("UTF-16LE"));
                    out = new byte[body.length + 2];
                    out[0] = (byte) 0xFF; out[1] = (byte) 0xFE;
                    System.arraycopy(body, 0, out, 2, body.length);
                } else if ("utf-16be".equals(enc)) {
                    byte[] body = text.getBytes(Charset.forName("UTF-16BE"));
                    out = new byte[body.length + 2];
                    out[0] = (byte) 0xFE; out[1] = (byte) 0xFF;
                    System.arraycopy(body, 0, out, 2, body.length);
                } else {
                    Charset cs;
                    try { cs = Charset.forName(enc); } catch (Exception e) { cs = Charset.forName("UTF-8"); }
                    out = text.getBytes(cs);
                }
                FileOutputStream fo = new FileOutputStream(f);
                fo.write(out);
                fo.close();
                return "";
            } catch (Exception e) {
                return e.toString();
            }
        }

        /* 读二进制（EPUB 这类压缩包用），返回 base64 */
        @JavascriptInterface
        public String readBase64(String path) {
            try {
                File f = new File(path);
                if (!f.isFile() || f.length() > 120L * 1024 * 1024) return "";
                byte[] d = readBytes(f);
                return android.util.Base64.encodeToString(d, android.util.Base64.NO_WRAP);
            } catch (Exception e) { return ""; }
        }

        @JavascriptInterface
        public boolean fileExists(String path) {
            try { return new File(path).exists(); } catch (Exception e) { return false; }
        }

        @JavascriptInterface
        public void pickFile() {
            runOnUiThread(new Runnable() {
                public void run() {
                    try {
                        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                        i.addCategory(Intent.CATEGORY_OPENABLE);
                        i.setType("*/*");
                        startActivityForResult(i, REQ_PICK);
                    } catch (Exception e) {
                        Toast.makeText(MainActivity.this, "打不开文件选择器", Toast.LENGTH_SHORT).show();
                    }
                }
            });
        }

        /* 选图片：multi=false 单选（修图），multi=true 多选（拼接长图）。
           结果统一落到 cache/pick/ 下，再回调 window.onPickedImages(JSON 数组)。
           注意：WebView 的 <input type="file"> 在本应用不可用（没实现 onShowFileChooser），
           所以一切选图都必须走这里。 */
        @JavascriptInterface
        public void pickImages(final boolean multi) {
            runOnUiThread(new Runnable() {
                public void run() {
                    try {
                        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                        i.addCategory(Intent.CATEGORY_OPENABLE);
                        i.setType("image/*");
                        if (multi) i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        startActivityForResult(i, REQ_PICK_IMAGES);
                    } catch (Exception e) {
                        Toast.makeText(MainActivity.this, "打不开图片选择器", Toast.LENGTH_SHORT).show();
                    }
                }
            });
        }

        /* 复制到系统剪贴板。
           坑：页面是从 file:///android_asset/ 加载的，属于非安全上下文，
           navigator.clipboard.writeText() 会被直接拒绝；document.execCommand('copy')
           在 WebView 里也不可靠（表现为「提示复制失败」）。原生这条路永远可用。 */
        @JavascriptInterface
        public String copyText(String txt) {
            try {
                android.content.ClipboardManager cm = (android.content.ClipboardManager)
                        getSystemService(android.content.Context.CLIPBOARD_SERVICE);
                if (cm == null) return "ERR:no-service";
                final String s = (txt == null) ? "" : txt;
                cm.setPrimaryClip(android.content.ClipData.newPlainText("text", s));
                // 写完立刻回读确认（应用在前台时才允许读剪贴板）
                try {
                    android.content.ClipData back = cm.getPrimaryClip();
                    String got = (back != null && back.getItemCount() > 0)
                            ? String.valueOf(back.getItemAt(0).coerceToText(MainActivity.this)) : "";
                    if (got.equals(s)) return "ok:" + s.length();
                    if (got.isEmpty()) return "ok:" + s.length() + ":unverified";
                    return "ERR:mismatch back=" + got.length() + " want=" + s.length();
                } catch (Exception e2) {
                    return "ok:" + s.length() + ":unverified";
                }
            } catch (Exception e) { return "ERR:" + e; }
        }

        /* 阅读页开关：开了就不让系统弹选字菜单，改用页面里自绘的 */
        @JavascriptInterface
        public void setReaderSelectMode(boolean on) { readerSelectMode = on; }

        /* 草稿目录（应用私有）：画图/写文的未完成内容存这儿，
           卸载才丢，也不会弄脏用户自己的文件夹。返回绝对路径。 */
        @JavascriptInterface
        public String draftPath(String name) {
            try {
                File d = new File(getFilesDir(), "drafts");
                if (!d.exists()) d.mkdirs();
                String n = (name == null || name.isEmpty()) ? "draft.bin" : name;
                return new File(d, n).getAbsolutePath();
            } catch (Exception e) { return ""; }
        }

        /* 重命名文件（编辑器顶部改名）。返回 "ok" 或错误说明 */
        @JavascriptInterface
        public String renameFile(String from, String to) {
            try {
                if (from == null || to == null) return "参数为空";
                File a = new File(from), b = new File(to);
                if (!a.exists()) return "原文件不存在";
                if (b.exists() && !a.getAbsolutePath().equals(b.getAbsolutePath())) return "目标已存在";
                File p = b.getParentFile();
                if (p != null && !p.exists()) p.mkdirs();
                return a.renameTo(b) ? "ok" : "改名失败";
            } catch (Exception e) { return String.valueOf(e.getMessage()); }
        }

        /* 纯文本版读取。
           坑：readText() 返回的是 {"enc":..,"text":..} 的 JSON（见下面 decode()），
           不是正文。草稿功能第一次写的时候直接把它当正文用，
           结果每进一次写作页就多套一层 JSON。这个方法是「不用猜」的版本。 */
        @JavascriptInterface
        public String readTextPlain(String path) {
            try {
                File f = new File(path);
                if (!f.exists() || !f.isFile()) return "";
                if (f.length() > 80L * 1024 * 1024) return "";
                JSONObject o = new JSONObject(decode(readBytes(f)));
                return o.optString("text", "");
            } catch (Exception e) { return ""; }
        }

        /* 只更新书架索引里的阅读进度，避免每次都写整本书 */
        @JavascriptInterface
        public void saveMeta(String id, String lastJson, long lastOpen) {
            try {
                JSONArray idx = new JSONArray(readIndex());
                for (int i = 0; i < idx.length(); i++) {
                    JSONObject m = idx.getJSONObject(i);
                    if (id.equals(m.optString("id"))) {
                        m.put("last", new JSONObject(lastJson));
                        m.put("lastOpen", lastOpen);
                        writeFile(new File(booksDir, "library.json"), idx.toString());
                        return;
                    }
                }
            } catch (Exception ignored) {}
        }

        /* ---------- 第三方 TTS：POST 拿音频存成文件 ---------- */
        @JavascriptInterface
        public void httpPostAudio(final String url, final String headersJson, final String body, final String cbId) {
            new Thread(new Runnable() {
                public void run() {
                    String path = "";
                    String status = "";
                    try {
                        java.net.HttpURLConnection conn = (java.net.HttpURLConnection) new java.net.URL(url).openConnection();
                        conn.setRequestMethod("POST");
                        conn.setConnectTimeout(10000);
                        conn.setReadTimeout(30000);
                        conn.setDoOutput(true);
                        conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                        if (headersJson != null && headersJson.length() > 2) {
                            JSONObject h = new JSONObject(headersJson);
                            java.util.Iterator<String> it = h.keys();
                            while (it.hasNext()) { String k = it.next(); conn.setRequestProperty(k, h.optString(k)); }
                        }
                        java.io.OutputStream os = conn.getOutputStream();
                        os.write(body.getBytes("UTF-8"));
                        os.flush();
                        os.close();
                        int code = conn.getResponseCode();
                        if (code >= 200 && code < 300) {
                            java.io.InputStream is = conn.getInputStream();
                            ByteArrayOutputStream bo = new ByteArrayOutputStream();
                            byte[] buf = new byte[8192];
                            int n;
                            while ((n = is.read(buf)) > 0) bo.write(buf, 0, n);
                            is.close();
                            byte[] data = bo.toByteArray();
                            String ct = conn.getContentType() == null ? "" : conn.getContentType().toLowerCase();
                            String ext = ct.contains("wav") ? ".wav" : (ct.contains("ogg") ? ".ogg" : (ct.contains("aac") || ct.contains("mp4") ? ".m4a" : ".mp3"));
                            java.io.File dir = new java.io.File(getCacheDir(), "tts");
                            if (!dir.exists()) dir.mkdirs();
                            java.io.File f = new java.io.File(dir, "t" + System.currentTimeMillis() + ext);
                            java.io.FileOutputStream fo = new java.io.FileOutputStream(f);
                            fo.write(data);
                            fo.close();
                            path = f.getAbsolutePath();
                            status = "ok " + data.length + " bytes";
                        } else {
                            java.io.InputStream es = conn.getErrorStream();
                            String msg = "";
                            if (es != null) {
                                ByteArrayOutputStream bo = new ByteArrayOutputStream();
                                byte[] buf = new byte[4096];
                                int n;
                                while ((n = es.read(buf)) > 0) bo.write(buf, 0, n);
                                es.close();
                                msg = new String(bo.toByteArray(), "UTF-8");
                            }
                            status = "HTTP " + code + " " + msg;
                        }
                        conn.disconnect();
                    } catch (Exception e) {
                        status = String.valueOf(e);
                    }
                    final String outPath = path;
                    final String outStatus = status;
                    callJs("window.onAudio&&window.onAudio(" + JSONObject.quote(cbId) + "," + JSONObject.quote(outPath) + "," + JSONObject.quote(outStatus) + ")");
                }
            }).start();
        }

        /* Edge 免费语音：原生 WebSocket 合成 */
        @JavascriptInterface
        public void edgeSpeak(final String text, final String voice, final float rate, final String secGec, final String cbId) {
            new Thread(new Runnable() {
                public void run() {
                    String path = "", status = "";
                    try {
                        logLine("EDGE start len=" + (text == null ? 0 : text.length()) + " voice=" + voice + " tok=" + (secGec == null ? "" : secGec.substring(0, Math.min(13, secGec.length()))));
                        // Edge 不稳定：像插件那样重试 3 次再放弃
                        byte[] audio = null;
                        Exception last = null;
                        for (int attempt = 1; attempt <= 3; attempt++) {
                            try {
                                audio = EdgeTts.synth(text, voice, rate, secGec);
                                if (audio != null && audio.length > 0) break;
                            } catch (Exception e) {
                                last = e;
                            }
                            try { Thread.sleep(400L * attempt); } catch (Exception ignored) {}
                        }
                        logLine("EDGE done bytes=" + (audio == null ? 0 : audio.length) + " lastErr=" + (last == null ? "" : last.getMessage()));
                        if (audio == null || audio.length == 0) {
                            throw (last != null ? last : new Exception("3 次都没拿到音频"));
                        }
                        java.io.File dir = new java.io.File(getCacheDir(), "tts");
                        if (!dir.exists()) dir.mkdirs();
                        java.io.File f = new java.io.File(dir, "e" + System.currentTimeMillis() + ".mp3");
                        java.io.FileOutputStream fo = new java.io.FileOutputStream(f);
                        fo.write(audio);
                        fo.close();
                        path = f.getAbsolutePath();
                        status = "ok " + audio.length + " bytes";
                    } catch (Exception e) {
                        status = "Edge " + (e.getMessage() == null ? String.valueOf(e) : e.getMessage());
                    }
                    final String p2 = path, s2 = status;
                    String meta = "";
                    try { meta = EdgeTts.getLastMeta(); } catch (Exception ignored) {}
                    callJs("window.onAudio&&window.onAudio(" + JSONObject.quote(cbId) + "," + JSONObject.quote(p2) + "," + JSONObject.quote(s2) + "," + JSONObject.quote(meta) + ")");
                }
            }).start();
        }

        /* MiniMax 原生 t2a_v2：返回 JSON 里的 hex 音频
           注意：新版 api.minimaxi.com 不需要 GroupId，带上错的 GroupId 会报 1004 token not match group，
           所以遇到 1004 且填了 GroupId 时，自动去掉 GroupId 重试一次。 */
        @JavascriptInterface
        public void httpPostMiniMax(final String base, final String groupId, final String key,
                                    final String model, final String voice, final String text,
                                    final float speed, final String cbId) {
            new Thread(new Runnable() {
                public void run() {
                    String[] r = miniMaxCall(base, groupId, key, model, voice, text, speed);
                    if (r[0].isEmpty() && groupId != null && groupId.length() > 0 && r[1].contains("1004")) {
                        r = miniMaxCall(base, "", key, model, voice, text, speed);
                        if (!r[0].isEmpty()) r[1] = r[1] + "（已自动去掉 GroupId）";
                    }
                    final String p2 = r[0], s2 = r[1];
                    callJs("window.onAudio&&window.onAudio(" + JSONObject.quote(cbId) + "," + JSONObject.quote(p2) + "," + JSONObject.quote(s2) + ")");
                }
            }).start();
        }

        /* 返回 {音频路径, 状态} */
        private String[] miniMaxCall(String base, String groupId, String key, String model,
                                     String voice, String text, float speed) {
            String path = "", status = "";
            try {
                String url = (base == null ? "" : base).replaceAll("/+$", "") + "/t2a_v2";
                if (groupId != null && groupId.length() > 0) {
                    url = url + "?GroupId=" + java.net.URLEncoder.encode(groupId, "UTF-8");
                }
                JSONObject body = new JSONObject();
                body.put("model", model == null || model.isEmpty() ? "speech-01-turbo" : model);
                body.put("text", text);
                body.put("stream", false);
                JSONObject vs = new JSONObject();
                vs.put("voice_id", voice == null || voice.isEmpty() ? "female-shaonv" : voice);
                vs.put("speed", speed <= 0 ? 1.0 : Math.min(2.0, speed));
                vs.put("vol", 1);
                vs.put("pitch", 0);
                body.put("voice_setting", vs);
                JSONObject as = new JSONObject();
                as.put("sample_rate", 32000);
                as.put("bitrate", 128000);
                as.put("format", "mp3");
                as.put("channel", 1);
                body.put("audio_setting", as);

                java.net.HttpURLConnection conn = (java.net.HttpURLConnection) new java.net.URL(url).openConnection();
                conn.setRequestMethod("POST");
                conn.setConnectTimeout(10000);
                conn.setReadTimeout(30000);
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                if (key != null && key.length() > 0) conn.setRequestProperty("Authorization", "Bearer " + key);
                java.io.OutputStream os = conn.getOutputStream();
                os.write(body.toString().getBytes("UTF-8"));
                os.flush();
                os.close();
                int code = conn.getResponseCode();
                java.io.InputStream is = (code >= 400) ? conn.getErrorStream() : conn.getInputStream();
                ByteArrayOutputStream bo = new ByteArrayOutputStream();
                if (is != null) {
                    byte[] buf = new byte[8192]; int n;
                    while ((n = is.read(buf)) > 0) bo.write(buf, 0, n);
                    is.close();
                }
                String resp = new String(bo.toByteArray(), "UTF-8");
                conn.disconnect();
                if (code < 200 || code >= 300) {
                    status = "HTTP " + code + " " + resp;
                } else {
                    JSONObject o = new JSONObject(resp);
                    JSONObject br = o.optJSONObject("base_resp");
                    if (br != null && br.optInt("status_code", 0) != 0) {
                        status = "MiniMax " + br.optInt("status_code") + " " + br.optString("status_msg");
                    } else {
                        JSONObject d = o.optJSONObject("data");
                        String hex = d == null ? "" : d.optString("audio", "");
                        if (hex.length() < 8) {
                            status = "没拿到音频数据";
                        } else {
                            byte[] audio = new byte[hex.length() / 2];
                            for (int i = 0; i < audio.length; i++) {
                                audio[i] = (byte) Integer.parseInt(hex.substring(i * 2, i * 2 + 2), 16);
                            }
                            java.io.File dir = new java.io.File(getCacheDir(), "tts");
                            if (!dir.exists()) dir.mkdirs();
                            java.io.File f = new java.io.File(dir, "m" + System.currentTimeMillis() + ".mp3");
                            java.io.FileOutputStream fo = new java.io.FileOutputStream(f);
                            fo.write(audio);
                            fo.close();
                            path = f.getAbsolutePath();
                            status = "ok " + audio.length + " bytes";
                        }
                    }
                }
            } catch (Exception e) { status = String.valueOf(e); }
            return new String[]{path, status};
        }

        @JavascriptInterface
        public void playFile(String path, float rate) {
            try {
                playMedia(path, rate);
            } catch (Exception e) {
                callJs("window.onMediaError&&window.onMediaError(" + JSONObject.quote(String.valueOf(e)) + ")");
            }
        }

        @JavascriptInterface
        public String mediaPos() {
            try {
                if (mediaPlayer == null) return "0,0";
                int p = mediaPlayer.getCurrentPosition();
                int d = mediaPlayer.getDuration();
                return p + "," + d;
            } catch (Exception e) { return "0,0"; }
        }

        @JavascriptInterface
        public void stopPlay() {
            try { if (mediaPlayer != null) { mediaPlayer.stop(); mediaPlayer.release(); mediaPlayer = null; } } catch (Exception ignored) {}
        }

        /* ---------- 通用 HTTP（读设置页的模型列表等） ---------- */
        @JavascriptInterface
        public void httpGetAsync(final String url, final String headersJson, final String cbId) {
            new Thread(new Runnable() {
                public void run() {
                    String out;
                    try {
                        java.net.HttpURLConnection conn = (java.net.HttpURLConnection) new java.net.URL(url).openConnection();
                        conn.setRequestMethod("GET");
                        conn.setConnectTimeout(8000);
                        conn.setReadTimeout(15000);
                        if (headersJson != null && headersJson.length() > 2) {
                            JSONObject h = new JSONObject(headersJson);
                            java.util.Iterator<String> it = h.keys();
                            while (it.hasNext()) {
                                String k = it.next();
                                conn.setRequestProperty(k, h.optString(k));
                            }
                        }
                        int code = conn.getResponseCode();
                        java.io.InputStream is = (code >= 400) ? conn.getErrorStream() : conn.getInputStream();
                        byte[] data = new byte[0];
                        if (is != null) {
                            ByteArrayOutputStream bo = new ByteArrayOutputStream();
                            byte[] buf = new byte[8192];
                            int n;
                            while ((n = is.read(buf)) > 0) bo.write(buf, 0, n);
                            is.close();
                            data = bo.toByteArray();
                        }
                        JSONObject o = new JSONObject();
                        o.put("ok", code >= 200 && code < 300);
                        o.put("status", code);
                        o.put("body", new String(data, "UTF-8"));
                        out = o.toString();
                        conn.disconnect();
                    } catch (Exception e) {
                        try {
                            JSONObject o = new JSONObject();
                            o.put("ok", false);
                            o.put("status", 0);
                            o.put("body", String.valueOf(e));
                            out = o.toString();
                        } catch (Exception e2) { out = "{\"ok\":false,\"status\":0,\"body\":\"error\"}"; }
                    }
                    callJs("window.onHttp&&window.onHttp(" + JSONObject.quote(cbId) + "," + JSONObject.quote(out) + ")");
                }
            }).start();
        }

        @JavascriptInterface
        public void appendLog(String line) { logLine(line); }

        @JavascriptInterface
        public void startBg(String title) { TtsService.start(MainActivity.this, title); }

        @JavascriptInterface
        public void stopBg() { TtsService.stop(MainActivity.this); }

        /* ---------- 系统语音朗读 ---------- */
        @JavascriptInterface
        public int ttsState() {
            if (tts == null) return -1;
            return ttsOk ? 1 : 0;
        }

        @JavascriptInterface
        public void ttsSpeak(String text, String id, float rate) {
            try {
                if (!ttsOk || tts == null || text == null) return;
                tts.setSpeechRate(Math.max(0.3f, Math.min(2.5f, rate)));
                Bundle p = new Bundle();
                tts.speak(text, TextToSpeech.QUEUE_FLUSH, p, id);
            } catch (Exception e) {
                callJs("window.onTts&&window.onTts('error','" + (id == null ? "" : id) + "')");
            }
        }

        /* 列出可用的中文音色 */
        @JavascriptInterface
        public String ttsVoices() {
            JSONArray arr = new JSONArray();
            try {
                if (tts == null) return "[]";
                java.util.List<android.speech.tts.Voice> vs = new java.util.ArrayList<>(tts.getVoices());
                java.util.Collections.sort(vs, new java.util.Comparator<android.speech.tts.Voice>() {
                    public int compare(android.speech.tts.Voice a, android.speech.tts.Voice b) {
                        return a.getName().compareToIgnoreCase(b.getName());
                    }
                });
                for (android.speech.tts.Voice v : vs) {
                    if (v == null || v.getLocale() == null) continue;
                    String loc = v.getLocale().toString();
                    if (!loc.toLowerCase().startsWith("zh")) continue;
                    JSONObject o = new JSONObject();
                    o.put("name", v.getName());
                    String label = v.getLocale().getDisplayName();
                    String n = v.getName().toLowerCase();
                    if (n.contains("female") || n.contains("xiaoxiao") || n.contains("xiaoyi")) label = label + " · 女声";
                    else if (n.contains("male")) label = label + " · 男声";
                    o.put("label", label);
                    arr.put(o);
                }
            } catch (Exception ignored) {}
            return arr.toString();
        }

        @JavascriptInterface
        public void ttsSetVoice(String name) {
            try {
                if (tts == null || !ttsOk || name == null || name.isEmpty()) return;
                for (android.speech.tts.Voice v : tts.getVoices()) {
                    if (v != null && name.equals(v.getName())) { tts.setVoice(v); return; }
                }
            } catch (Exception ignored) {}
        }

        @JavascriptInterface
        public void ttsStop() {
            try { if (tts != null) tts.stop(); } catch (Exception ignored) {}
        }

        /* ---------- PDF ---------- */
        @JavascriptInterface
        public int pdfPages(String path) {
            synchronized (pdfLock) {
            try {
                ensurePdf(path);
                return pdfRenderer.getPageCount();
            } catch (Exception e) { return 0; }
            }
        }

        /* 把所有页的宽高比一次性给前端，先用占位排版 */
        @JavascriptInterface
        public String pdfSizes(String path) {
            JSONArray arr = new JSONArray();
            synchronized (pdfLock) {
            try {
                ensurePdf(path);
                int n = pdfRenderer.getPageCount();
                for (int i = 0; i < n; i++) {
                    PdfRenderer.Page pg = pdfRenderer.openPage(i);
                    JSONObject o = new JSONObject();
                    o.put("w", pg.getWidth());
                    o.put("h", pg.getHeight());
                    arr.put(o);
                    pg.close();
                }
            } catch (Exception ignored) {}
            }
            return arr.toString();
        }

        /* 渲染某一页为 JPEG(base64)，渲染完回调 window.onPdfPage(index, b64) */
        @JavascriptInterface
        public void pdfRender(final String path, final int index, final int width) {
            new Thread(new Runnable() {
                public void run() {
                    String b64 = "";
                    synchronized (pdfLock) {
                        PdfRenderer.Page page = null;
                        try {
                            ensurePdf(path);
                            if (index >= 0 && index < pdfRenderer.getPageCount()) {
                                page = pdfRenderer.openPage(index);
                                int w = Math.max(240, width);
                                int h = (int) Math.round(w * (double) page.getHeight() / page.getWidth());
                                Bitmap bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
                                bmp.eraseColor(0xFFFFFFFF);
                                page.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                                ByteArrayOutputStream bo = new ByteArrayOutputStream();
                                bmp.compress(Bitmap.CompressFormat.JPEG, 82, bo);
                                bmp.recycle();
                                b64 = android.util.Base64.encodeToString(bo.toByteArray(), android.util.Base64.NO_WRAP);
                            }
                        } catch (Throwable t) {
                            b64 = "";
                            try { closePdf(); } catch (Exception ignored) {}   // 状态坏了就重开
                        } finally {
                            if (page != null) { try { page.close(); } catch (Exception ignored) {} }
                        }
                    }
                    final String out = b64;
                    final String js = "window.onPdfPage&&window.onPdfPage(" + index + "," + JSONObject.quote(out) + ")";
                    web.post(new Runnable() { public void run() { web.evaluateJavascript(js, null); } });
                }
            }).start();
        }

        /* 系统选择器拿到 PDF 后落盘用的路径 */
        @JavascriptInterface
        public String pdfStorePath(String originalName) {
            try {
                File dir = new File(getFilesDir(), "pdfs");
                if (!dir.exists()) dir.mkdirs();
                String safe = (originalName == null ? "book" : originalName).replaceAll("[\\\\/:*?\"<>|]", "_");
                File f = new File(dir, System.currentTimeMillis() + "_" + safe + ".pdf");
                return f.getAbsolutePath();
            } catch (Exception e) { return ""; }
        }

        @JavascriptInterface
        public void setScreen(String s) { screen = s; }

        @JavascriptInterface
        public void toast(String msg) {
            final String m = msg;
            runOnUiThread(new Runnable() { public void run() { Toast.makeText(MainActivity.this, m, Toast.LENGTH_SHORT).show(); } });
        }
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);

        if (req == REQ_PICK_IMAGES) {
            if (res != Activity.RESULT_OK || data == null) return;
            final java.util.ArrayList<Uri> uris = new java.util.ArrayList<Uri>();
            try {
                android.content.ClipData cd = data.getClipData();
                if (cd != null && cd.getItemCount() > 0) {
                    for (int k = 0; k < cd.getItemCount(); k++) uris.add(cd.getItemAt(k).getUri());
                } else if (data.getData() != null) {
                    uris.add(data.getData());
                }
            } catch (Exception ignored) {}
            if (uris.isEmpty()) return;
            new Thread(new Runnable() {
                public void run() {
                    JSONArray arr = new JSONArray();
                    try {
                        File dir = new File(getCacheDir(), "pick");
                        dir.mkdirs();
                        for (int k = 0; k < uris.size(); k++) {
                            Uri u = uris.get(k);
                            byte[] bytes = readUri(u);
                            File f = new File(dir, "img_" + k + "_" + System.currentTimeMillis() + ".bin");
                            FileOutputStream fo = new FileOutputStream(f);
                            fo.write(bytes);
                            fo.close();
                            JSONObject o = new JSONObject();
                            o.put("path", f.getAbsolutePath());
                            o.put("name", displayName(u));
                            o.put("size", bytes.length);
                            arr.put(o);
                        }
                    } catch (Exception e) {
                        arr = new JSONArray();
                    }
                    final String js = "window.onPickedImages&&window.onPickedImages(" + JSONObject.quote(arr.toString()) + ")";
                    web.post(new Runnable() { public void run() { web.evaluateJavascript(js, null); } });
                }
            }).start();
            return;
        }

        if (req != REQ_PICK || res != Activity.RESULT_OK || data == null || data.getData() == null) return;
        final Uri uri = data.getData();
        new Thread(new Runnable() {
            public void run() {
                String payload = "{}";
                try {
                    byte[] bytes = readUri(uri);
                    JSONObject o;
                    if (bytes.length > 4 && bytes[0] == '%' && bytes[1] == 'P' && bytes[2] == 'D' && bytes[3] == 'F') {
                        String dst = new Bridge().pdfStorePath(displayName(uri));
                        FileOutputStream pfo = new FileOutputStream(dst);
                        pfo.write(bytes); pfo.close();
                        o = new JSONObject();
                        o.put("pdf", true);
                        o.put("savedPath", dst);
                        o.put("size", bytes.length);
                    } else if (bytes.length > 3 && bytes[0] == 'P' && bytes[1] == 'K') {
                        // 压缩包类（EPUB 等）：先落到临时文件，避免把大段 base64 塞进 JS 调用
                        File tmp = new File(getCacheDir(), "import_tmp.bin");
                        FileOutputStream tfo = new FileOutputStream(tmp);
                        tfo.write(bytes);
                        tfo.close();
                        o = new JSONObject();
                        o.put("binary", true);
                        o.put("tmpPath", tmp.getAbsolutePath());
                        o.put("size", bytes.length);
                    } else {
                        o = new JSONObject(decode(bytes));
                    }
                    o.put("name", displayName(uri));
                    payload = o.toString();
                } catch (Exception e) {
                    payload = "{}";
                }
                final String js = "window.onPickedFile&&window.onPickedFile(" + JSONObject.quote(payload) + ")";
                web.post(new Runnable() { public void run() { web.evaluateJavascript(js, null); } });
            }
        }).start();
    }

    /* 把 URI 直接流式拷到目标文件。
       ⚠️ 以前是 readUri() 把整个文件读进内存再写盘：打开几十 MB 的扫描版 PDF 会
       OutOfMemoryError，而 OOM 是 Error 不是 Exception，外层 catch(Exception) 接不住，
       进程直接被杀 —— 用户看到的就是「打开 PDF 闪退」。改为边读边写，内存占用恒定。 */
    private void copyUriToFile(Uri uri, File dst) throws Exception {
        InputStream in = getContentResolver().openInputStream(uri);
        if (in == null) throw new Exception("打不开这个文件");
        FileOutputStream out = new FileOutputStream(dst);
        try {
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        } finally {
            try { in.close(); } catch (Exception ignored) {}
            try { out.close(); } catch (Exception ignored) {}
        }
    }

    private byte[] readUri(Uri uri) throws Exception {
        InputStream in = getContentResolver().openInputStream(uri);
        ByteArrayOutputStream bo = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int n;
        while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
        in.close();
        return bo.toByteArray();
    }

    private String displayName(Uri uri) {
        try {
            android.database.Cursor c = getContentResolver().query(uri, null, null, null, null);
            if (c != null) {
                try {
                    if (c.moveToFirst()) {
                        int i = c.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME);
                        if (i >= 0) {
                            String v = c.getString(i);
                            if (v != null && !v.isEmpty()) return v;
                        }
                    }
                } finally { c.close(); }
            }
        } catch (Exception ignored) {}
        String s = uri.getLastPathSegment();
        return (s == null || s.isEmpty()) ? "导入的文本.txt" : s;
    }

    /* ===== 其他应用「打开方式」传进来的文件 ===== */
    private void dispatchExternalFile() {
        if (pendingUri == null) return;
        final android.net.Uri uri = pendingUri;
        pendingUri = null;
        new Thread(new Runnable() {
            public void run() {
                String payload = null;
                String err = null;
                try {
                    String name = displayName(uri);
                    String lower = name.toLowerCase();
                    if (lower.endsWith(".epub")) {
                        File dir = new File(getFilesDir(), "incoming");
                        if (!dir.exists()) dir.mkdirs();
                        File f = new File(dir, System.currentTimeMillis() + ".epub");
                        copyUriToFile(uri, f);
                        JSONObject o = new JSONObject();
                        o.put("kind", "epub");
                        o.put("name", name);
                        o.put("path", f.getAbsolutePath());
                        payload = o.toString();
                    } else if (lower.endsWith(".pdf")) {
                        String dst = new Bridge().pdfStorePath(name);
                        copyUriToFile(uri, new File(dst));
                        JSONObject o = new JSONObject();
                        o.put("kind", "pdf");
                        o.put("name", name);
                        o.put("path", dst);
                        payload = o.toString();
                    } else {
                        byte[] bytes = readUri(uri);
                        JSONObject o = new JSONObject(decode(bytes));
                        o.put("kind", "text");
                        o.put("name", name);
                        String real = uriToPath(uri);
                        if (real != null) o.put("path", real);
                        payload = o.toString();
                    }
                } catch (Exception e) {
                    err = e.getClass().getSimpleName() + ": " + e.getMessage();
                } catch (Throwable t) {
                    // OOM 之类是 Error，专门再兜一层，绝不让它把进程带走
                    err = t.getClass().getSimpleName();
                    if (t instanceof OutOfMemoryError) err = "文件太大，内存不够（" + err + "）";
                }
                if (payload == null) {
                    payload = "{\"error\":" + JSONObject.quote(err == null ? "读取失败" : err) + "}";
                }
                final String js = "window.onExternalFile&&window.onExternalFile(" + JSONObject.quote(payload) + ")";
                web.post(new Runnable() { public void run() { web.evaluateJavascript(js, null); } });
            }
        }).start();
    }

    private String uriToPath(android.net.Uri uri) {
        try {
            if ("file".equals(uri.getScheme())) return uri.getPath();
            if ("content".equals(uri.getScheme())) {
                android.database.Cursor c = getContentResolver().query(uri, null, null, null, null);
                if (c != null) {
                    try {
                        if (c.moveToFirst()) {
                            int i = c.getColumnIndex("_data");
                            if (i >= 0) {
                                String p = c.getString(i);
                                if (p != null && new File(p).exists()) return p;
                            }
                        }
                    } finally { c.close(); }
                }
            }
        } catch (Exception ignored) {}
        return null;
    }

    private synchronized void ensurePdf(String path) throws Exception {
        if (pdfRenderer != null && path.equals(pdfOpenPath)) return;
        closePdf();
        pdfFd = ParcelFileDescriptor.open(new File(path), ParcelFileDescriptor.MODE_READ_ONLY);
        pdfRenderer = new PdfRenderer(pdfFd);
        pdfOpenPath = path;
    }

    private synchronized void closePdf() {
        try { if (pdfRenderer != null) pdfRenderer.close(); } catch (Exception ignored) {}
        try { if (pdfFd != null) pdfFd.close(); } catch (Exception ignored) {}
        pdfRenderer = null; pdfFd = null; pdfOpenPath = "";
    }

    @Override
    protected void onStop() {
        super.onStop();
        // 退到后台：前端据此判断要不要停止朗读（后台播放关闭时=老板键）
        callJs("window.onAppBackground&&window.onAppBackground()");
    }

    @Override
    protected void onDestroy() {
        try { if (tts != null) { tts.stop(); tts.shutdown(); } } catch (Exception ignored) {}
        closePdf();
        super.onDestroy();
    }

    private void playMedia(String path, float rate) throws Exception {
        runOnUiThread(new Runnable() {
            public void run() {
                try {
                    if (mediaPlayer != null) { try { mediaPlayer.stop(); mediaPlayer.release(); } catch (Exception ignored) {} mediaPlayer = null; }
                    mediaPlayer = new android.media.MediaPlayer();
                    mediaPlayer.setDataSource(path);
                    mediaPlayer.prepare();
                    try {
                        android.media.PlaybackParams pp = mediaPlayer.getPlaybackParams();
                        pp.setSpeed(rate <= 0 ? 1f : rate);
                        mediaPlayer.setPlaybackParams(pp);
                    } catch (Exception ignored) {}
                    mediaPlayer.setOnCompletionListener(new android.media.MediaPlayer.OnCompletionListener() {
                        public void onCompletion(android.media.MediaPlayer mp) {
                            callJs("window.onMediaDone&&window.onMediaDone()");
                        }
                    });
                    mediaPlayer.start();
                } catch (Exception e) {
                    callJs("window.onMediaError&&window.onMediaError(" + JSONObject.quote(String.valueOf(e)) + ")");
                }
            }
        });
    }

    /* 简单运行日志：写到 内置存储/大肥鱼书房/app.log，方便排查 */
    private void logLine(String line) {
        try {
            java.io.File dir = new java.io.File("/storage/emulated/0/大肥鱼书房");
            if (!dir.exists()) dir.mkdirs();
            java.io.File f = new java.io.File(dir, "app.log");
            if (f.length() > 400 * 1024) { f.delete(); }
            java.text.SimpleDateFormat sdf = new java.text.SimpleDateFormat("HH:mm:ss.SSS");
            String txt = sdf.format(new java.util.Date()) + "  " + line + "\n";
            java.io.FileOutputStream fo = new java.io.FileOutputStream(f, true);
            fo.write(txt.getBytes("UTF-8"));
            fo.close();
        } catch (Exception ignored) {}
    }

    private void callJs(final String js) {
        try {
            web.post(new Runnable() {
                public void run() { try { web.evaluateJavascript(js, null); } catch (Exception ignored) {} }
            });
        } catch (Exception ignored) {}
    }

    /* ================= 工具 ================= */
    private String readIndex() throws Exception {
        File f = new File(booksDir, "library.json");
        if (!f.exists()) return "[]";
        String s = readAll(f);
        if (s == null || s.trim().isEmpty()) return "[]";
        return s;
    }

    private String readAll(File f) throws Exception {
        InputStream in = new FileInputStream(f);
        ByteArrayOutputStream bo = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
        in.close();
        return new String(bo.toByteArray(), "UTF-8");
    }

    private byte[] readBytes(File f) throws Exception {
        InputStream in = new FileInputStream(f);
        ByteArrayOutputStream bo = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int n;
        while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
        in.close();
        return bo.toByteArray();
    }

    private void writeFile(File f, String text) throws Exception {
        FileOutputStream fo = new FileOutputStream(f);
        fo.write(text.getBytes("UTF-8"));
        fo.close();
    }

    /* 解码：BOM → UTF-8 严格 → GB18030 兜底 */
    private String decode(byte[] d) {
        try {
            if (d.length > 3 && (d[0] & 0xFF) == 0xEF && (d[1] & 0xFF) == 0xBB && (d[2] & 0xFF) == 0xBF) {
                return "{\"enc\":\"utf-8\",\"text\":" + JSONObject.quote(new String(d, 3, d.length - 3, "UTF-8")) + "}";
            }
            if (d.length > 2 && (d[0] & 0xFF) == 0xFF && (d[1] & 0xFF) == 0xFE) {
                return "{\"enc\":\"utf-16le\",\"text\":" + JSONObject.quote(new String(d, 2, d.length - 2, "UTF-16LE")) + "}";
            }
            if (d.length > 2 && (d[0] & 0xFF) == 0xFE && (d[1] & 0xFF) == 0xFF) {
                return "{\"enc\":\"utf-16be\",\"text\":" + JSONObject.quote(new String(d, 2, d.length - 2, "UTF-16BE")) + "}";
            }
            try {
                String s = java.nio.charset.Charset.forName("UTF-8").newDecoder()
                        .onMalformedInput(java.nio.charset.CodingErrorAction.REPORT)
                        .onUnmappableCharacter(java.nio.charset.CodingErrorAction.REPORT)
                        .decode(java.nio.ByteBuffer.wrap(d)).toString();
                return "{\"enc\":\"utf-8\",\"text\":" + JSONObject.quote(s) + "}";
            } catch (Exception e) {
                return "{\"enc\":\"gb18030\",\"text\":" + JSONObject.quote(new String(d, "GB18030")) + "}";
            }
        } catch (Exception e) {
            return "{\"enc\":\"utf-8\",\"text\":\"\"}";
        }
    }
}
