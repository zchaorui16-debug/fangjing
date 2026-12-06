package cn.memorymap.mobile;

import android.app.Activity;
import android.app.AlertDialog;
import android.Manifest;
import android.content.Intent;
import android.content.ClipData;
import android.content.pm.PackageManager;
import android.provider.MediaStore;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.text.InputType;
import android.util.Base64;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.SslErrorHandler;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebChromeClient;
import android.webkit.ValueCallback;
import android.webkit.PermissionRequest;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import org.json.JSONObject;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import java.util.ArrayList;
import java.util.UUID;

public final class MainActivity extends Activity {
    private static final int BACKGROUND = Color.rgb(11, 23, 26);
    private static final int TEXT = Color.rgb(225, 232, 229);
    private static final String VAULT_KEY = "memorymap_gateway_v1";
    private SharedPreferences preferences;
    private WebView webView;
    private FrameLayout root;
    private View offlineView;
    private String server;
    private boolean failed;
    private int autofillAttempts;
    private boolean autofillSubmitted;
    private ValueCallback<Uri[]> fileCallback;
    private PermissionRequest audioPermission;
    private boolean activityPaused;
    private boolean requestingAudioRuntime;
    private int pageGeneration;
    private Uri captureUri;
    private static final int PICK_IMAGE = 101;
    private static final int PICK_FILE = 105;
    private int pickerGeneration;
    private static final int TAKE_IMAGE = 102;
    private static final int AUDIO_PERMISSION = 103;
    private static final int CAMERA_PERMISSION = 104;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        cleanCaptureCache();
        preferences = getSharedPreferences("connection", MODE_PRIVATE);
        String initialServer = getString(R.string.initial_server);
        server = preferences.getString("server", initialServer);
        if (preferences.getInt("appVersion", 0) < 4 && server.endsWith(".trycloudflare.com")
                && validServer(initialServer) && !server.equals(initialServer)) {
            server = initialServer;
            preferences.edit().putString("server", server).remove("secret").remove("iv").apply();
        }
        preferences.edit().putInt("appVersion", 4).apply();
        root = new FrameLayout(this);
        root.setBackgroundColor(BACKGROUND);
        setContentView(root);
        getWindow().setStatusBarColor(BACKGROUND);
        getWindow().setNavigationBarColor(BACKGROUND);
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING);
            root.setOnApplyWindowInsetsListener((view, insets) -> {
                android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars());
                android.graphics.Insets keyboard = insets.getInsets(WindowInsets.Type.ime());
                view.setPadding(bars.left, bars.top, bars.right, Math.max(bars.bottom, keyboard.bottom));
                return insets;
            });
        }
        webView = new WebView(this);
        webView.setBackgroundColor(BACKGROUND);
        WebView.setWebContentsDebuggingEnabled(false);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        settings.setSafeBrowsingEnabled(true);
        settings.setUserAgentString(settings.getUserAgentString() + " MemoryMapAndroid/1.4");
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, false);
        webView.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams options) {
                if (!sameOrigin(Uri.parse(view.getUrl() == null ? "" : view.getUrl()))) { callback.onReceiveValue(null); return true; }
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                pickerGeneration = pageGeneration;
                if (options.isCaptureEnabled()) {
                    if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                        requestPermissions(new String[]{Manifest.permission.CAMERA}, CAMERA_PERMISSION);
                    } else takeImage();
                } else {
                    boolean imagesOnly = options.getAcceptTypes().length > 0;
                    for (String accepted : options.getAcceptTypes()) {
                        if (accepted != null && !accepted.isEmpty() && !accepted.startsWith("image/")) imagesOnly = false;
                    }
                    Intent picker;
                    int requestCode;
                    if (imagesOnly) {
                        if (Build.VERSION.SDK_INT >= 33) {
                            picker = new Intent(MediaStore.ACTION_PICK_IMAGES);
                            picker.putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, 4);
                        } else {
                            picker = new Intent(Intent.ACTION_GET_CONTENT);
                            picker.addCategory(Intent.CATEGORY_OPENABLE);
                            picker.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                        }
                        picker.setType("image/*"); requestCode = PICK_IMAGE;
                    } else {
                        picker = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                        picker.addCategory(Intent.CATEGORY_OPENABLE); picker.setType("*/*");
                        picker.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"application/pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "text/plain", "text/markdown"});
                        picker.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true); requestCode = PICK_FILE;
                    }
                    picker.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    try { startActivityForResult(picker, requestCode); }
                    catch (Exception error) {
                        if (imagesOnly && Build.VERSION.SDK_INT >= 33) {
                            Intent fallback = new Intent(Intent.ACTION_GET_CONTENT);
                            fallback.addCategory(Intent.CATEGORY_OPENABLE); fallback.setType("image/*");
                            fallback.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                            try { startActivityForResult(fallback, PICK_IMAGE); } catch (Exception unavailable) { finishImage(null); }
                        } else finishImage(null);
                    }
                }
                return true;
            }
            @Override public void onPermissionRequest(PermissionRequest request) {
                runOnUiThread(() -> {
                    if (activityPaused || !sameOrigin(request.getOrigin()) || !sameOrigin(Uri.parse(webView.getUrl() == null ? "" : webView.getUrl()))
                            || request.getResources().length != 1 || !PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(request.getResources()[0])) { request.deny(); return; }
                    if (audioPermission != null && audioPermission != request) { request.deny(); return; }
                    audioPermission = request;
                    final int generation = pageGeneration;
                    // This flag is only set by the existing authenticated-session flow; no native bridge is exposed.
                    webView.evaluateJavascript("(()=>document.title==='角色'&&document.documentElement.dataset.authenticated==='true')()", result -> {
                        if (audioPermission != request) return;
                        if (activityPaused || generation != pageGeneration || !"true".equals(result)
                                || !sameOrigin(request.getOrigin())) { denyAudio(); return; }
                        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) grantAudio();
                        else { requestingAudioRuntime = true; requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, AUDIO_PERMISSION); }
                    });
                });
            }
            @Override public void onPermissionRequestCanceled(PermissionRequest request) {
                if (audioPermission == request) audioPermission = null;
            }
        });
        webView.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !sameOrigin(request.getUrl());
            }
            @Override public void onPageStarted(WebView view, String url, android.graphics.Bitmap icon) {
                pageGeneration++;
                denyAudio();
                failed = false;
                autofillAttempts = 0;
                autofillSubmitted = false;
            }
            @Override public void onPageFinished(WebView view, String url) {
                if (failed || !sameOrigin(Uri.parse(url))) return;
                if (offlineView != null) { root.removeView(offlineView); offlineView = null; }
                CookieManager.getInstance().flush();
                autofillCredential();
            }
            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) showOffline("暂时连不上电脑，请确认电脑与角色服务正在运行。");
            }
            @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, android.webkit.WebResourceResponse response) {
                if (request.isForMainFrame() && response.getStatusCode() >= 400) showOffline("连接暂不可用，可以重试或更新电脑端网址。");
            }
            @Override public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                handler.cancel();
                showOffline("安全连接校验失败，请核对电脑端的 HTTPS 网址。");
            }
        });
        root.addView(webView, new FrameLayout.LayoutParams(-1, -1));
        Button connection = new Button(this);
        connection.setText("⚙");
        connection.setTextSize(19);
        connection.setTextColor(Color.rgb(142, 163, 162));
        connection.setBackgroundColor(Color.TRANSPARENT);
        connection.setContentDescription("服务器与登录设置");
        FrameLayout.LayoutParams position = new FrameLayout.LayoutParams(dp(48), dp(48), Gravity.TOP | Gravity.RIGHT);
        position.setMargins(0, dp(15), dp(62), 0);
        root.addView(connection, position);
        connection.setOnClickListener(view -> showConnection());
        if (validServer(server)) {
            webView.loadUrl(server);
            // Existing cookies restore the device session without opening native credential UI.
            // Legacy encrypted credentials are migrated only after server-confirmed authentication.
        } else showConnection();
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    private void cleanCaptureCache() {
        java.io.File directory = new java.io.File(getCacheDir(), "capture");
        java.io.File[] files = directory.listFiles();
        if (files == null) return;
        for (java.io.File file : files) {
            try {
                if (file.getName().matches("[a-f0-9-]{36}\\.jpg") && file.isFile()
                        && file.getCanonicalFile().getParentFile().equals(directory.getCanonicalFile())
                        && System.currentTimeMillis() - file.lastModified() > 86400000L) file.delete();
            } catch (java.io.IOException ignored) { }
        }
    }

    private void finishImage(Uri[] values) {
        if (fileCallback != null) { fileCallback.onReceiveValue(values); fileCallback = null; }
    }

    private void takeImage() {
        captureUri = Uri.parse("content://cn.memorymap.mobile.capture/" + UUID.randomUUID() + ".jpg");
        Intent camera = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
        camera.putExtra(MediaStore.EXTRA_OUTPUT, captureUri);
        camera.setClipData(ClipData.newRawUri("角色拍照", captureUri));
        camera.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        try { startActivityForResult(camera, TAKE_IMAGE); }
        catch (Exception error) { finishImage(null); captureUri = null; }
    }

    private void denyAudio() {
        if (audioPermission != null) { audioPermission.deny(); audioPermission = null; }
    }

    private void grantAudio() {
        final PermissionRequest pending = audioPermission;
        if (pending == null) return;
        final int generation = pageGeneration;
        // Revalidate authentication after the Android dialog/resume, not only before it.
        webView.evaluateJavascript("(()=>document.title==='角色'&&document.documentElement.dataset.authenticated==='true')()", result -> {
            if (audioPermission != pending) return;
            if (!activityPaused && generation == pageGeneration && "true".equals(result)
                    && checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
                    && sameOrigin(pending.getOrigin()) && sameOrigin(Uri.parse(webView.getUrl() == null ? "" : webView.getUrl()))) {
                pending.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                audioPermission = null;
            } else denyAudio();
        });
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        boolean granted = results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED;
        if (requestCode == AUDIO_PERMISSION) {
            requestingAudioRuntime = false;
            if (granted && !activityPaused) grantAudio();
            else if (!granted) { denyAudio(); android.util.Log.w("MemoryMapAudio", "AndroidRuntime/NotAllowedError"); }
        } else if (requestCode == CAMERA_PERMISSION) {
            if (granted) takeImage(); else finishImage(null);
        }
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == TAKE_IMAGE) {
            finishImage(resultCode == RESULT_OK && captureUri != null ? new Uri[]{captureUri} : null);
            if (resultCode != RESULT_OK && captureUri != null) {
                try {
                    java.io.File directory = new java.io.File(getCacheDir(), "capture");
                    java.io.File cancelled = new java.io.File(directory, captureUri.getLastPathSegment());
                    if (cancelled.getCanonicalFile().getParentFile().equals(directory.getCanonicalFile())) cancelled.delete();
                } catch (java.io.IOException ignored) { }
                revokeUriPermission(captureUri, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            }
            // Camera grants are temporary and must survive until WebView has read the selected bytes.
            if (captureUri != null) {
                final Uri completed = captureUri;
                webView.postDelayed(() -> revokeUriPermission(completed, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION), 60000);
            }
            captureUri = null;
        } else if (requestCode == PICK_IMAGE || requestCode == PICK_FILE) {
            if (pickerGeneration != pageGeneration || !sameOrigin(Uri.parse(webView.getUrl() == null ? "" : webView.getUrl()))) { finishImage(null); return; }
            ArrayList<Uri> selected = new ArrayList<>();
            if (resultCode == RESULT_OK && data != null) {
                if (data.getClipData() != null) {
                    for (int index = 0; index < Math.min(4, data.getClipData().getItemCount()); index++) selected.add(data.getClipData().getItemAt(index).getUri());
                } else if (data.getData() != null) selected.add(data.getData());
            }
            selected.removeIf(uri -> !"content".equals(uri.getScheme()));
            finishImage(selected.isEmpty() ? null : selected.toArray(new Uri[0]));
        }
    }

    static boolean validServer(String value) {
        try {
            Uri uri = Uri.parse(value);
            String host = uri.getHost();
            return "https".equals(uri.getScheme()) && host != null && uri.getUserInfo() == null
                && uri.getPort() == -1 && uri.getQuery() == null && uri.getFragment() == null
                && (uri.getPath() == null || uri.getPath().isEmpty() || "/".equals(uri.getPath()))
                && host.matches("[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\\.[a-z]{2,}" );
        } catch (Exception error) { return false; }
    }

    private boolean sameOrigin(Uri uri) {
        Uri configured = Uri.parse(server);
        return "https".equals(uri.getScheme()) && uri.getUserInfo() == null && (uri.getPort() == -1 || uri.getPort() == 443)
            && configured.getHost() != null && configured.getHost().equals(uri.getHost());
    }

    private void showConnection() {
        LinearLayout panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setPadding(dp(22), dp(12), dp(22), dp(8));
        TextView help = new TextView(this);
        help.setText("输入电脑启动窗口显示的 HTTPS 网址。首次填写访问凭据，验证成功后记住当前设备。网址变化后需重新验证。");
        panel.addView(help);
        EditText address = new EditText(this);
        address.setSingleLine(true);
        address.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        address.setText(server);
        address.setHint("电脑端 HTTPS 网址");
        panel.addView(address);
        EditText credential = new EditText(this);
        credential.setSingleLine(true);
        credential.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        credential.setHint("首次填写网关访问凭据");
        panel.addView(credential);
        AlertDialog dialog = new AlertDialog.Builder(this).setTitle("连接角色").setView(panel)
            .setNegativeButton("取消", null).setPositiveButton("保存并连接", null).create();
        dialog.setOnShowListener(ignored -> dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
            String nextServer = address.getText().toString().trim().replaceAll("/$", "");
            String nextCredential = credential.getText().toString().trim();
            if (!validServer(nextServer)) { address.setError("请使用自己电脑网关的可信 HTTPS 网址"); return; }
            if (!nextCredential.isEmpty() && nextCredential.length() < 32) { credential.setError("请填写完整网关凭据"); return; }
            try {
                if (!nextServer.equals(server)) {
                    preferences.edit().remove("secret").remove("iv").apply();
                    CookieManager.getInstance().removeAllCookies(null);
                    webView.clearHistory();
                    webView.clearCache(true);
                }
                server = nextServer;
                preferences.edit().putString("server", server).apply();
                if (!nextCredential.isEmpty()) saveCredential(nextCredential);
                dialog.dismiss();
                if (offlineView != null) { root.removeView(offlineView); offlineView = null; }
                webView.loadUrl(server);
            } catch (Exception error) { credential.setError("凭据保存失败，请重试"); }
        }));
        dialog.show();
    }

    private SecretKey vaultKey() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (!store.containsAlias(VAULT_KEY)) {
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            generator.init(new KeyGenParameterSpec.Builder(VAULT_KEY, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
            return generator.generateKey();
        }
        return ((KeyStore.SecretKeyEntry) store.getEntry(VAULT_KEY, null)).getSecretKey();
    }

    private void saveCredential(String value) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, vaultKey());
        cipher.updateAAD(server.getBytes(StandardCharsets.UTF_8));
        byte[] encrypted = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
        preferences.edit().putString("secret", Base64.encodeToString(encrypted, Base64.NO_WRAP))
            .putString("iv", Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP)).apply();
    }

    private void autofillCredential() {
        if (!preferences.contains("secret") || failed || !sameOrigin(Uri.parse(webView.getUrl() == null ? "" : webView.getUrl()))) return;
        if (++autofillAttempts > 40) return;
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, vaultKey(), new GCMParameterSpec(128, Base64.decode(preferences.getString("iv", ""), Base64.NO_WRAP)));
            cipher.updateAAD(server.getBytes(StandardCharsets.UTF_8));
            String value = new String(cipher.doFinal(Base64.decode(preferences.getString("secret", ""), Base64.NO_WRAP)), StandardCharsets.UTF_8);
            String script = "(()=>{if(document.title!=='角色'||!document.getElementById('root'))return 'waiting';if(localStorage.getItem('memorymap-explicit-logout')==='true'||(localStorage.getItem('memorymap-device-seen')==='true'&&document.documentElement.dataset.authenticated==='false'))return 'discard-legacy';if(document.documentElement.dataset.authenticated==='true')return 'authenticated';const input=document.getElementById('credential');if(!input)return 'waiting';"
                + (autofillSubmitted ? "return 'submitted';" : "const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;setter.call(input,"
                + JSONObject.quote(value) + ");input.dispatchEvent(new Event('input',{bubbles:true}));setTimeout(()=>input.form?.requestSubmit(),100);return 'submitted';") + "})()";
            webView.evaluateJavascript(script, result -> {
                if ("\"discard-legacy\"".equals(result)) {
                    preferences.edit().remove("secret").remove("iv").apply();
                    CookieManager.getInstance().flush();
                    return;
                }
                if ("\"authenticated\"".equals(result)) {
                    String cookies = CookieManager.getInstance().getCookie(server);
                    if (cookies != null && (cookies.contains("__Host-fj_session=") || cookies.contains("fj_session="))) {
                        preferences.edit().remove("secret").remove("iv").apply();
                        CookieManager.getInstance().flush();
                        return;
                    }
                }
                if ("\"submitted\"".equals(result)) autofillSubmitted = true;
                webView.postDelayed(this::autofillCredential, 500);
            });
        } catch (Exception error) { showOffline("保存的凭据需要重新填写，请打开连接设置。"); }
    }

    @Override protected void onResume() {
        super.onResume(); activityPaused = false;
        if (audioPermission != null && !requestingAudioRuntime) grantAudio();
        if (webView != null) webView.onResume();
    }

    @Override protected void onPause() {
        activityPaused = true;
        // Android's own permission dialog may temporarily pause the Activity. Keep its request alive.
        if (!requestingAudioRuntime) {
            denyAudio();
            if (webView != null) {
                webView.evaluateJavascript("window.dispatchEvent(new Event('memorymap-native-background'))", null);
                webView.onPause();
            }
        }
        CookieManager.getInstance().flush();
        super.onPause();
    }

    private void showOffline(String text) {
        failed = true;
        if (offlineView != null) root.removeView(offlineView);
        LinearLayout panel = new LinearLayout(this);
        panel.setGravity(Gravity.CENTER);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setPadding(dp(28), dp(40), dp(28), dp(24));
        panel.setBackgroundColor(BACKGROUND);
        TextView message = new TextView(this);
        message.setText(text);
        message.setTextColor(TEXT);
        message.setTextSize(17);
        panel.addView(message);
        Button retry = new Button(this);
        retry.setText("重新连接");
        retry.setOnClickListener(view -> webView.loadUrl(server));
        panel.addView(retry);
        Button configure = new Button(this);
        configure.setText("更新连接设置");
        configure.setOnClickListener(view -> showConnection());
        panel.addView(configure);
        offlineView = panel;
        root.addView(panel, new FrameLayout.LayoutParams(-1, -1));
    }

    @Override public void onBackPressed() {
        if (webView.canGoBack()) webView.goBack();
        else new AlertDialog.Builder(this).setItems(new String[]{"连接设置", "重新连接", "退出"}, (dialog, which) -> {
            if (which == 0) showConnection();
            else if (which == 1) webView.reload();
            else finish();
        }).show();
    }
    @Override protected void onDestroy() {
        finishImage(null);
        denyAudio();
        if (webView != null) webView.destroy();
        super.onDestroy();
    }
}
