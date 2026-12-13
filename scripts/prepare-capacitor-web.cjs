const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const distDir = path.join(root, 'dist');
const outDir = path.join(root, 'dist-mobile');
const srcHtml = path.join(distDir, 'mobile.html');

if (!fs.existsSync(srcHtml)) {
  console.error('[prepare-capacitor-web] dist/mobile.html not found. Run npm run build:web first.');
  process.exit(1);
}

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

// Copy Vite assets folder
const assetsSrc = path.join(distDir, 'assets');
const assetsDst = path.join(outDir, 'assets');
if (fs.existsSync(assetsSrc)) {
  fs.cpSync(assetsSrc, assetsDst, { recursive: true });
}

// Copy app icon for local display inside native WebView (both ./icon.png and /m/icon.png)
const iconSrc = path.join(root, 'build', 'icon.png');
if (fs.existsSync(iconSrc)) {
  fs.copyFileSync(iconSrc, path.join(outDir, 'icon.png'));
  fs.mkdirSync(path.join(outDir, 'm'), { recursive: true });
  fs.copyFileSync(iconSrc, path.join(outDir, 'm', 'icon.png'));
}

// Rewrite mobile.html -> index.html for standalone Capacitor bundle
let html = fs.readFileSync(srcHtml, 'utf-8');
html = html.replace(/<link\s+rel="manifest"[^>]*>/gi, '');
html = html.replace(/href="\/m\/icon\.png"/gi, 'href="./icon.png"');
html = html.replace(/src="\/m\/icon\.png"/gi, 'src="./icon.png"');
fs.writeFileSync(path.join(outDir, 'index.html'), html, 'utf-8');

console.log('[prepare-capacitor-web] Prepared dist-mobile/ successfully.');
