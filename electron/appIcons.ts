import { app } from 'electron';
import path from 'path';
import fs from 'fs';
import { execFile } from 'child_process';

export function getCustomIconPaths(): { pngPath: string; icoPath: string } {
  const dir = path.join(app.getPath('userData'), 'fmc-data');
  fs.mkdirSync(dir, { recursive: true });
  return {
    pngPath: path.join(dir, 'custom-muse-icon.png'),
    icoPath: path.join(dir, 'custom-muse-icon.ico')
  };
}

export function resolveDefaultAppIconPath(): string {
  const candidates =
    process.platform === 'win32'
      ? [
          path.join(process.resourcesPath, 'build', 'icon.ico'),
          path.join(process.resourcesPath, 'build', 'icon.png'),
          path.join(app.getAppPath(), 'build', 'icon.ico'),
          path.join(app.getAppPath(), 'build', 'icon.png')
        ]
      : [
          path.join(process.resourcesPath, 'build', 'icon.png'),
          path.join(app.getAppPath(), 'build', 'icon.png'),
          path.join(process.resourcesPath, 'build', 'icon.ico'),
          path.join(app.getAppPath(), 'build', 'icon.ico')
        ];
  return candidates.find((p) => fs.existsSync(p)) || '';
}

export function resolveAppIconPath(): string {
  try {
    const { icoPath, pngPath } = getCustomIconPaths();
    if (fs.existsSync(icoPath)) return icoPath;
    if (fs.existsSync(pngPath)) return pngPath;
  } catch {
    // ignore before app ready
  }
  return resolveDefaultAppIconPath();
}

export function wrapPngAsIco(pngBuf: Buffer): Buffer {
  const header = Buffer.alloc(22);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  header.writeUInt8(0, 6); // 256px
  header.writeUInt8(0, 7); // 256px
  header.writeUInt8(0, 8);
  header.writeUInt8(0, 9);
  header.writeUInt16LE(1, 10);
  header.writeUInt16LE(32, 12);
  header.writeUInt32LE(pngBuf.length, 14);
  header.writeUInt32LE(22, 18);
  return Buffer.concat([header, pngBuf]);
}

export function clipImageFileToSquirclePng(srcPath: string, pngOutPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const ps = `
Add-Type -AssemblyName System.Drawing
$img = [System.Drawing.Image]::FromFile($env:FMC_ICON_SRC)
$size = 256
$bmp = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
$g.Clear([System.Drawing.Color]::Transparent)
$r = 56
$p = New-Object System.Drawing.Drawing2D.GraphicsPath
$p.AddArc(0, 0, $r, $r, 180, 90)
$p.AddArc($size - $r, 0, $r, $r, 270, 90)
$p.AddArc($size - $r, $size - $r, $r, $r, 0, 90)
$p.AddArc(0, $size - $r, $r, $r, 90, 90)
$p.CloseFigure()
$g.SetClip($p)
$g.FillRectangle([System.Drawing.Brushes]::WhiteSmoke, 0, 0, $size, $size)
$minSide = [int]([Math]::Min($img.Width, $img.Height) / 1.06)
$sx = [int](($img.Width - $minSide) / 2)
$sy = [int](($img.Height - $minSide) / 2)
$srcRect = New-Object System.Drawing.Rectangle($sx, $sy, $minSide, $minSide)
$dstRect = New-Object System.Drawing.Rectangle(0, 0, $size, $size)
$g.DrawImage($img, $dstRect, $srcRect, [System.Drawing.GraphicsUnit]::Pixel)
$g.Dispose()
$img.Dispose()
$bmp.Save($env:FMC_ICON_DST, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
`;
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', ps],
      {
        windowsHide: true,
        timeout: 15000,
        env: { ...process.env, FMC_ICON_SRC: srcPath, FMC_ICON_DST: pngOutPath }
      },
      (err) => resolve(!err && fs.existsSync(pngOutPath))
    );
  });
}

export function updateWindowsShortcutsIcon(icoPath: string): Promise<number> {
  if (process.platform !== 'win32') return Promise.resolve(0);
  return new Promise((resolve) => {
    const ps = `
$ico = $env:FMC_ICO_PATH
$ws = New-Object -ComObject WScript.Shell
$dirs = @(
  [Environment]::GetFolderPath('Desktop'),
  [Environment]::GetFolderPath('CommonDesktopDirectory'),
  (Join-Path $env:APPDATA 'Microsoft\\Windows\\Start Menu\\Programs')
)
$names = @('MuseDeck.lnk', 'Feishu Muse Commander.lnk')
$updated = 0
foreach ($d in $dirs) {
  if (-not $d -or -not (Test-Path $d)) { continue }
  foreach ($n in $names) {
    $lnk = Join-Path $d $n
    if (Test-Path $lnk) {
      try {
        $sc = $ws.CreateShortcut($lnk)
        $sc.IconLocation = "$ico,0"
        $sc.Save()
        $updated++
      } catch {}
    }
  }
}
try {
  Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class ShNotify { [DllImport("shell32.dll")] public static extern void SHChangeNotify(int wEventId, uint uFlags, IntPtr dwItem1, IntPtr dwItem2); }'
  [ShNotify]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero)
} catch {}
Write-Output $updated
`;
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', ps],
      {
        windowsHide: true,
        timeout: 15000,
        env: { ...process.env, FMC_ICO_PATH: icoPath }
      },
      (_err, stdout) => {
        const count = Number.parseInt(String(stdout || '').trim(), 10);
        resolve(Number.isFinite(count) ? count : 0);
      }
    );
  });
}
