const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const iconSrc = path.join(root, 'build', 'icon.png');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf-8'));
const version = pkg.version || '1.1.0';
const versionCode = (() => {
  const parts = version.split('.').map((n) => parseInt(n, 10) || 0);
  return (parts[0] || 1) * 10000 + (parts[1] || 0) * 100 + (parts[2] || 0);
})();

// ---- Patch Android project if present ----
const androidDir = path.join(root, 'android');
if (fs.existsSync(androidDir)) {
  const manifestPath = path.join(androidDir, 'app', 'src', 'main', 'AndroidManifest.xml');
  if (fs.existsSync(manifestPath)) {
    let xml = fs.readFileSync(manifestPath, 'utf-8');
    if (!xml.includes('android:usesCleartextTraffic')) {
      xml = xml.replace('<application', '<application\n        android:usesCleartextTraffic="true"');
    }
    if (!xml.includes('android:enableOnBackInvokedCallback')) {
      xml = xml.replace(
        '<application',
        '<application\n        android:enableOnBackInvokedCallback="false"'
      );
    }
    if (!xml.includes('android:windowSoftInputMode')) {
      xml = xml.replace('<activity', '<activity\n            android:windowSoftInputMode="adjustResize"');
    }
    const extraPerms = [
      '<uses-permission android:name="android.permission.CAMERA" />',
      '<uses-permission android:name="android.permission.RECORD_AUDIO" />',
      '<uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />',
      '<uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />',
      '<uses-feature android:name="android.hardware.camera" android:required="false" />'
    ];
    for (const perm of extraPerms) {
      if (!xml.includes(perm)) {
        xml = xml.replace(
          '<uses-permission android:name="android.permission.INTERNET" />',
          `<uses-permission android:name="android.permission.INTERNET" />\n    ${perm}`
        );
      }
    }
    if (!xml.includes('androidx.core.content.FileProvider')) {
      xml = xml.replace(
        '</application>',
        `        <provider
            android:name="androidx.core.content.FileProvider"
            android:authorities="\${applicationId}.fileprovider"
            android:exported="false"
            android:grantUriPermissions="true">
            <meta-data
                android:name="android.support.FILE_PROVIDER_PATHS"
                android:resource="@xml/file_paths" />
        </provider>
    </application>`
      );
    }
    fs.writeFileSync(manifestPath, xml, 'utf-8');
    console.log('[patch-capacitor-native] Patched AndroidManifest.xml (CAMERA, AUDIO, REQUEST_INSTALL_PACKAGES, FileProvider, adjustResize, back gesture)');
  }

  // Ensure res/xml/file_paths.xml exposes cache/updates/ for FileProvider APK installs
  const xmlDir = path.join(androidDir, 'app', 'src', 'main', 'res', 'xml');
  const filePathsXml = path.join(xmlDir, 'file_paths.xml');
  fs.mkdirSync(xmlDir, { recursive: true });
  if (fs.existsSync(filePathsXml)) {
    let fpXml = fs.readFileSync(filePathsXml, 'utf-8');
    if (!fpXml.includes('apk_updates')) {
      fpXml = fpXml.replace(
        '</paths>',
        '    <cache-path name="apk_updates" path="updates/" />\n</paths>'
      );
      fs.writeFileSync(filePathsXml, fpXml, 'utf-8');
    }
  } else {
    fs.writeFileSync(
      filePathsXml,
      `<?xml version="1.0" encoding="utf-8"?>\n<paths xmlns:android="http://schemas.android.com/apk/res/android">\n    <external-path name="my_images" path="." />\n    <cache-path name="apk_updates" path="updates/" />\n</paths>\n`,
      'utf-8'
    );
  }
  console.log('[patch-capacitor-native] Patched res/xml/file_paths.xml (apk_updates cache-path)');

  // Patch MainActivity.java for clean Android 10-16 status bar, cutout safe area & soft keyboard lifting
  const mainActPath = path.join(
    androidDir,
    'app',
    'src',
    'main',
    'java',
    'com',
    'musedeck',
    'mobile',
    'MainActivity.java'
  );
  if (fs.existsSync(mainActPath)) {
    const mainActSrc = `package com.musedeck.mobile;

import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import androidx.core.content.FileProvider;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    private boolean currentDark = false;
    private final AtomicBoolean updateDownloading = new AtomicBoolean(false);
    private final AtomicBoolean updateCancelRequested = new AtomicBoolean(false);
    private volatile File pendingInstallApk = null;
    private volatile boolean awaitingInstallPermission = false;

    private void applySystemBarTheme(final boolean isDark) {
        currentDark = isDark;
        runOnUiThread(() -> {
            int statusColor = Color.parseColor(isDark ? "#151720" : "#F4F5FA");
            int navColor = Color.parseColor(isDark ? "#191C26" : "#FFFFFF");
            getWindow().setStatusBarColor(statusColor);
            getWindow().setNavigationBarColor(navColor);

            View decorView = getWindow().getDecorView();
            WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(getWindow(), decorView);
            if (controller != null) {
                controller.setAppearanceLightStatusBars(!isDark);
                controller.setAppearanceLightNavigationBars(!isDark);
            }

            View content = findViewById(android.R.id.content);
            if (content != null) {
                content.setBackgroundColor(statusColor);
            }
        });
    }

    private void emitApkUpdateProgress(String stage, int percent, long downloadedBytes, long totalBytes, String message) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("stage", stage);
            obj.put("percent", percent);
            obj.put("downloadedBytes", downloadedBytes);
            obj.put("totalBytes", totalBytes);
            obj.put("message", message != null ? message : "");
            final String payload = obj.toString()
                .replace(String.valueOf((char) 0x2028), "\\\\u2028")
                .replace(String.valueOf((char) 0x2029), "\\\\u2029");
            runOnUiThread(() -> {
                if (getBridge() != null && getBridge().getWebView() != null) {
                    getBridge().getWebView().evaluateJavascript(
                        "window.dispatchEvent(new CustomEvent('musedeck:apk-update-progress', { detail: " + payload + " }));",
                        null
                    );
                }
            });
        } catch (Exception ignored) {
            // ignore JS event dispatch errors
        }
    }

    private boolean canInstallUnknownApps() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                return getPackageManager().canRequestPackageInstalls();
            } catch (Exception e) {
                return false;
            }
        }
        return true;
    }

    private void openUnknownSourcesSettings() {
        runOnUiThread(() -> {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                try {
                    Intent permIntent = new Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + getPackageName())
                    );
                    permIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(permIntent);
                } catch (Exception e) {
                    emitApkUpdateProgress("error", 0, 0, 0, "无法打开安装权限设置页：" + e.getMessage());
                }
            }
        });
    }

    private void launchApkInstaller(final File apkFile) {
        if (apkFile == null || !apkFile.exists()) {
            emitApkUpdateProgress("error", 0, 0, 0, "安装包文件不存在，请重新下载");
            return;
        }
        pendingInstallApk = apkFile;
        if (!canInstallUnknownApps()) {
            awaitingInstallPermission = true;
            emitApkUpdateProgress("need_permission", 100, apkFile.length(), apkFile.length(), "请先开启「允许来自此来源的应用」，开启后返回将自动继续安装");
            openUnknownSourcesSettings();
            return;
        }
        awaitingInstallPermission = false;
        runOnUiThread(() -> {
            try {
                Uri apkUri = FileProvider.getUriForFile(
                    MainActivity.this,
                    getPackageName() + ".fileprovider",
                    apkFile
                );
                Intent intent = new Intent(Intent.ACTION_VIEW);
                intent.setDataAndType(apkUri, "application/vnd.android.package-archive");
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                startActivity(intent);
                emitApkUpdateProgress("installing", 100, apkFile.length(), apkFile.length(), "已拉起系统安装器，请点击「更新」完成无缝覆盖安装");
            } catch (Exception e) {
                emitApkUpdateProgress("error", 0, 0, 0, "唤起系统安装器失败：" + e.getMessage());
            }
        });
    }

    private boolean isValidApkFile(File f) {
        if (f == null || !f.exists() || f.length() < 512 * 1024) return false;
        byte[] hdr = new byte[4];
        try (FileInputStream fis = new FileInputStream(f)) {
            int n = fis.read(hdr);
            return n == 4 && hdr[0] == 0x50 && hdr[1] == 0x4B && hdr[2] == 0x03 && hdr[3] == 0x04;
        } catch (Exception e) {
            return false;
        }
    }

    private void downloadApkFromUrl(String startUrl, String authToken, File destFile) throws Exception {
        URL initialUrl = new URL(startUrl);
        String initialHost = initialUrl.getHost();
        URL currentUrl = initialUrl;
        HttpURLConnection conn = null;

        for (int hops = 0; hops < 6; hops++) {
            if (updateCancelRequested.get()) {
                throw new InterruptedException("用户已取消下载");
            }
            conn = (HttpURLConnection) currentUrl.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(30000);
            conn.setRequestProperty("Accept", "application/vnd.android.package-archive, application/octet-stream, */*");
            if (authToken != null && !authToken.isEmpty() && initialHost != null && initialHost.equalsIgnoreCase(currentUrl.getHost())) {
                conn.setRequestProperty("Authorization", "Bearer " + authToken);
            }
            int code = conn.getResponseCode();
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                String loc = conn.getHeaderField("Location");
                conn.disconnect();
                conn = null;
                if (loc == null || loc.isEmpty()) {
                    throw new Exception("重定向地址为空 (HTTP " + code + ")");
                }
                currentUrl = new URL(currentUrl, loc);
                continue;
            }
            if (code < 200 || code >= 300) {
                conn.disconnect();
                throw new Exception("下载请求失败 (HTTP " + code + ")");
            }
            break;
        }

        if (conn == null) {
            throw new Exception("重定向次数过多");
        }

        File partFile = new File(destFile.getParentFile(), destFile.getName() + ".part");
        if (partFile.exists()) {
            //noinspection ResultOfMethodCallIgnored
            partFile.delete();
        }

        try {
            long totalBytes = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N
                ? conn.getContentLengthLong()
                : (long) conn.getContentLength();
            long downloaded = 0L;
            long lastEmit = 0L;
            byte[] buf = new byte[16384];

            emitApkUpdateProgress("downloading", 0, 0, totalBytes, "正在连接并下载安装包...");

            try (InputStream in = new BufferedInputStream(conn.getInputStream());
                 FileOutputStream out = new FileOutputStream(partFile)) {
                int read;
                while ((read = in.read(buf)) != -1) {
                    if (updateCancelRequested.get()) {
                        throw new InterruptedException("用户已取消下载");
                    }
                    out.write(buf, 0, read);
                    downloaded += read;
                    long now = System.currentTimeMillis();
                    if (now - lastEmit >= 150) {
                        lastEmit = now;
                        int pct = totalBytes > 0 ? (int) Math.min(99, (downloaded * 100L) / totalBytes) : -1;
                        emitApkUpdateProgress("downloading", pct, downloaded, totalBytes, "正在下载新版本安装包...");
                    }
                }
                out.flush();
            }

            if (!isValidApkFile(partFile)) {
                throw new Exception("下载文件校验失败（非有效 APK 安装包）");
            }
            if (destFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                destFile.delete();
            }
            if (!partFile.renameTo(destFile)) {
                throw new Exception("无法保存安装包至缓存目录");
            }
            emitApkUpdateProgress("verifying", 100, destFile.length(), destFile.length(), "校验完成，准备启动安装器...");
        } catch (Exception e) {
            if (partFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                partFile.delete();
            }
            throw e;
        } finally {
            conn.disconnect();
        }
    }

    private class ThemeBridge {
        @JavascriptInterface
        public void setDark(boolean isDark) {
            applySystemBarTheme(isDark);
        }
    }

    private class UpdateBridge {
        @JavascriptInterface
        public boolean isAvailable() {
            return true;
        }

        @JavascriptInterface
        public String getAppVersion() {
            try {
                PackageInfo info = getPackageManager().getPackageInfo(getPackageName(), 0);
                return info.versionName != null ? info.versionName : "";
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public boolean canRequestPackageInstalls() {
            return canInstallUnknownApps();
        }

        @JavascriptInterface
        public void openInstallPermissionSettings() {
            awaitingInstallPermission = pendingInstallApk != null && pendingInstallApk.exists();
            openUnknownSourcesSettings();
        }

        @JavascriptInterface
        public boolean installPendingApk() {
            File f = pendingInstallApk;
            if (f != null && f.exists()) {
                launchApkInstaller(f);
                return true;
            }
            return false;
        }

        @JavascriptInterface
        public void cancelDownload() {
            updateCancelRequested.set(true);
        }

        @JavascriptInterface
        public void downloadAndInstall(final String primaryUrl, final String authToken, final String version, final String fallbackUrl) {
            if (!updateDownloading.compareAndSet(false, true)) {
                return;
            }
            updateCancelRequested.set(false);
            new Thread(() -> {
                try {
                    String safeVer = (version != null ? version : "latest").replaceAll("[^0-9A-Za-z._-]", "");
                    if (safeVer.isEmpty()) safeVer = "latest";
                    File updatesDir = new File(getCacheDir(), "updates");
                    if (!updatesDir.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        updatesDir.mkdirs();
                    }
                    File[] oldFiles = updatesDir.listFiles();
                    if (oldFiles != null) {
                        for (File old : oldFiles) {
                            if (old.isFile() && !old.getName().equals("MuseDeck-" + safeVer + ".apk")) {
                                //noinspection ResultOfMethodCallIgnored
                                old.delete();
                            }
                        }
                    }
                    File apkFile = new File(updatesDir, "MuseDeck-" + safeVer + ".apk");
                    try {
                        downloadApkFromUrl(primaryUrl, authToken, apkFile);
                    } catch (InterruptedException cancelEx) {
                        emitApkUpdateProgress("cancelled", 0, 0, 0, "已取消下载");
                        return;
                    } catch (Exception primaryErr) {
                        if (fallbackUrl != null && !fallbackUrl.isEmpty() && !fallbackUrl.equals(primaryUrl) && !updateCancelRequested.get()) {
                            emitApkUpdateProgress("downloading", 0, 0, -1, "电脑代理通道异常，切换直连下载...");
                            try {
                                downloadApkFromUrl(fallbackUrl, "", apkFile);
                            } catch (InterruptedException cancelEx2) {
                                emitApkUpdateProgress("cancelled", 0, 0, 0, "已取消下载");
                                return;
                            }
                        } else {
                            throw primaryErr;
                        }
                    }
                    launchApkInstaller(apkFile);
                } catch (Exception err) {
                    String msg = err.getMessage() != null ? err.getMessage() : "未知网络错误";
                    emitApkUpdateProgress("error", 0, 0, 0, "下载更新失败：" + msg);
                } finally {
                    updateDownloading.set(false);
                }
            }, "MuseDeckApkUpdater").start();
        }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        int nightFlags = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
        applySystemBarTheme(nightFlags == Configuration.UI_MODE_NIGHT_YES);

        View content = findViewById(android.R.id.content);
        if (content != null) {
            ViewCompat.setOnApplyWindowInsetsListener(content, (v, windowInsets) -> {
                Insets bars = windowInsets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
                );
                Insets ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime());
                int bottomInset = Math.max(bars.bottom, ime.bottom);
                v.setPadding(bars.left, bars.top, bars.right, bottomInset);
                return WindowInsetsCompat.CONSUMED;
            });
        }

        if (getBridge() != null && getBridge().getWebView() != null) {
            WebView webView = getBridge().getWebView();
            webView.addJavascriptInterface(new ThemeBridge(), "MuseDeckAndroidTheme");
            webView.addJavascriptInterface(new UpdateBridge(), "MuseDeckAndroidUpdater");
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        applySystemBarTheme(currentDark);
        if (awaitingInstallPermission && pendingInstallApk != null && pendingInstallApk.exists() && canInstallUnknownApps()) {
            launchApkInstaller(pendingInstallApk);
        }
        if (getBridge() != null && getBridge().getWebView() != null) {
            getBridge().getWebView().evaluateJavascript(
                "window.dispatchEvent(new Event('musedeck:native-resume'));",
                null
            );
        }
    }
}
`;
    fs.writeFileSync(mainActPath, mainActSrc, 'utf-8');
    console.log('[patch-capacitor-native] Patched MainActivity.java (dynamic theme-synced system bars + native APK updater + safe-area & IME insets)');
  }

  const gradlePath = path.join(androidDir, 'app', 'build.gradle');
  if (fs.existsSync(gradlePath)) {
    let gradle = fs.readFileSync(gradlePath, 'utf-8');
    gradle = gradle.replace(/versionCode\s+\d+/, `versionCode ${versionCode}`);
    gradle = gradle.replace(/versionName\s+"[^"]+"/, `versionName "${version}"`);

    const hasReleaseSigning = Boolean(
      process.env.ANDROID_KEYSTORE_PATH &&
        process.env.ANDROID_KEYSTORE_PASS &&
        process.env.ANDROID_KEY_ALIAS &&
        process.env.ANDROID_KEY_PASS
    );
    if (hasReleaseSigning) {
      if (!gradle.includes('signingConfigs {')) {
        const signingBlock = `    signingConfigs {\n        release {\n            storeFile file(System.getenv("ANDROID_KEYSTORE_PATH"))\n            storePassword System.getenv("ANDROID_KEYSTORE_PASS")\n            keyAlias System.getenv("ANDROID_KEY_ALIAS")\n            keyPassword System.getenv("ANDROID_KEY_PASS")\n        }\n    }\n    buildTypes {`;
        if (!/buildTypes\s*\{/.test(gradle)) {
          throw new Error('[patch-capacitor-native] Could not locate buildTypes block in android/app/build.gradle');
        }
        gradle = gradle.replace(/buildTypes\s*\{/, signingBlock);
      }
      if (!gradle.includes('signingConfig signingConfigs.release')) {
        const releaseRe = /(buildTypes\s*\{[\s\S]*?release\s*\{)/;
        if (!releaseRe.test(gradle)) {
          throw new Error('[patch-capacitor-native] Could not locate release buildType in android/app/build.gradle');
        }
        gradle = gradle.replace(releaseRe, `$1\n            signingConfig signingConfigs.release`);
      }
      console.log('[patch-capacitor-native] Configured permanent Android Release signingConfig from env');
    }

    fs.writeFileSync(gradlePath, gradle, 'utf-8');
    console.log(`[patch-capacitor-native] Updated Android versionName=${version} (code=${versionCode})`);
  }

  // Copy MuseDeck icon into Android mipmap densities (replacing default Capacitor icon)
  const resDir = path.join(androidDir, 'app', 'src', 'main', 'res');
  if (fs.existsSync(iconSrc) && fs.existsSync(resDir)) {
    const densities = ['mipmap-mdpi', 'mipmap-hdpi', 'mipmap-xhdpi', 'mipmap-xxhdpi', 'mipmap-xxxhdpi'];
    for (const d of densities) {
      const targetDir = path.join(resDir, d);
      if (!fs.existsSync(targetDir)) continue;
      for (const fname of ['ic_launcher.png', 'ic_launcher_round.png', 'ic_launcher_foreground.png']) {
        const dest = path.join(targetDir, fname);
        if (fs.existsSync(dest)) {
          fs.copyFileSync(iconSrc, dest);
        }
      }
    }
    // Remove adaptive XML icon wrappers if present so PNG launcher icons render crisply without clipping
    const anydpi = path.join(resDir, 'mipmap-anydpi-v26');
    if (fs.existsSync(anydpi)) {
      fs.rmSync(anydpi, { recursive: true, force: true });
    }
    console.log('[patch-capacitor-native] Applied MuseDeck Android launcher icons');
  }
}

// ---- Patch iOS project if present ----
const iosDir = path.join(root, 'ios');
if (fs.existsSync(iosDir)) {
  const plistPath = path.join(iosDir, 'App', 'App', 'Info.plist');
  if (fs.existsSync(plistPath)) {
    let plist = fs.readFileSync(plistPath, 'utf-8');
    if (!plist.includes('NSAllowsArbitraryLoads')) {
      plist = plist.replace(
        '</dict>\n</plist>',
        `\t<key>NSAppTransportSecurity</key>\n\t<dict>\n\t\t<key>NSAllowsArbitraryLoads</key>\n\t\t<true/>\n\t</dict>\n\t<key>NSCameraUsageDescription</key>\n\t<string>用于扫描电脑端 MuseDeck 配对二维码实现一键直连</string>\n\t<key>NSMicrophoneUsageDescription</key>\n\t<string>用于向 Muse 总管和项目群成员发送语音指令</string>\n\t<key>NSSpeechRecognitionUsageDescription</key>\n\t<string>用于将您的语音实时转换为文字指令</string>\n</dict>\n</plist>`
      );
    }
    plist = plist.replace(
      /<key>CFBundleShortVersionString<\/key>\s*<string>[^<]*<\/string>/,
      `<key>CFBundleShortVersionString</key>\n\t<string>${version}</string>`
    );
    fs.writeFileSync(plistPath, plist, 'utf-8');
    console.log('[patch-capacitor-native] Patched iOS Info.plist');
  }

  const appIconDir = path.join(iosDir, 'App', 'App', 'Assets.xcassets', 'AppIcon.appiconset');
  const iosIconDest = path.join(appIconDir, 'AppIcon-512@2x.png');
  if (fs.existsSync(iconSrc) && fs.existsSync(appIconDir)) {
    let resized = false;
    if (process.platform === 'darwin') {
      try {
        execFileSync('sips', ['-z', '1024', '1024', '-s', 'format', 'png', iconSrc, '--out', iosIconDest], {
          stdio: 'inherit'
        });
        resized = true;
      } catch (err) {
        console.warn('[patch-capacitor-native] sips resize failed, falling back to copy:', err.message);
      }
    }
    if (!resized) {
      fs.copyFileSync(iconSrc, iosIconDest);
    }
    fs.writeFileSync(
      path.join(appIconDir, 'Contents.json'),
      JSON.stringify(
        {
          images: [
            {
              filename: 'AppIcon-512@2x.png',
              idiom: 'universal',
              platform: 'ios',
              size: '1024x1024'
            }
          ],
          info: {
            author: 'xcode',
            version: 1
          }
        },
        null,
        2
      ),
      'utf-8'
    );
    console.log('[patch-capacitor-native] Applied 1024x1024 MuseDeck iOS AppIcon + Contents.json');
  }
}
