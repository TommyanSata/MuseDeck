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
    fs.writeFileSync(manifestPath, xml, 'utf-8');
    console.log('[patch-capacitor-native] Patched AndroidManifest.xml (CAMERA, AUDIO, adjustResize, back gesture)');
  }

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

import android.content.res.Configuration;
import android.graphics.Color;
import android.os.Bundle;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private boolean currentDark = false;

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

    private class ThemeBridge {
        @JavascriptInterface
        public void setDark(boolean isDark) {
            applySystemBarTheme(isDark);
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
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        applySystemBarTheme(currentDark);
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
    console.log('[patch-capacitor-native] Patched MainActivity.java (dynamic theme-synced system bars + safe-area & IME insets)');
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
