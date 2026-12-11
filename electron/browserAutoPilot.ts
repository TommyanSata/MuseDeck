import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { BrowserWindow, shell, WebContents } from 'electron';

export const MUSE_CHROME_EXTENSION_ID = 'jnakhhjmpmoohbjgfccbccfoifnmbdjd';
export const MUSE_CHROME_STORE_URL =
  'https://chromewebstore.google.com/detail/muse-from-meta/jnakhhjmpmoohbjgfccbccfoifnmbdjd';

export interface MuseExtensionStatus {
  installed: boolean;
  extensionId: string;
  storeUrl: string;
  browser?: 'chrome' | 'edge';
  profileDir?: string;
  version?: string;
  executablePath?: string;
}

export interface BrowserElementSnapshot {
  id: string;
  tag: string;
  type?: string;
  label: string;
  value?: string;
  disabled?: boolean;
  href?: string;
}

export interface LocalBrowserSnapshot {
  url: string;
  title: string;
  textExcerpt: string;
  elements: BrowserElementSnapshot[];
}

function resolveBrowserExecutable(kind: 'chrome' | 'edge'): string | undefined {
  if (process.platform === 'win32') {
    const localApp = process.env.LOCALAPPDATA || '';
    const prog = process.env.PROGRAMFILES || 'C:\\Program Files';
    const prog86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
    const candidates =
      kind === 'chrome'
        ? [
            path.join(prog, 'Google', 'Chrome', 'Application', 'chrome.exe'),
            path.join(prog86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
            path.join(localApp, 'Google', 'Chrome', 'Application', 'chrome.exe')
          ]
        : [
            path.join(prog, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
            path.join(prog86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
            path.join(localApp, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
          ];
    return candidates.find((p) => p && fs.existsSync(p));
  }
  if (process.platform === 'darwin') {
    const macPath =
      kind === 'chrome'
        ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
        : '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge';
    return fs.existsSync(macPath) ? macPath : undefined;
  }
  return undefined;
}

export function detectMuseChromeExtension(): MuseExtensionStatus {
  const home = os.homedir();
  const localApp = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');

  const userDataRoots: Array<{ browser: 'chrome' | 'edge'; dir: string }> =
    process.platform === 'win32'
      ? [
          { browser: 'chrome', dir: path.join(localApp, 'Google', 'Chrome', 'User Data') },
          { browser: 'edge', dir: path.join(localApp, 'Microsoft', 'Edge', 'User Data') }
        ]
      : process.platform === 'darwin'
        ? [
            {
              browser: 'chrome',
              dir: path.join(home, 'Library', 'Application Support', 'Google', 'Chrome')
            },
            {
              browser: 'edge',
              dir: path.join(home, 'Library', 'Application Support', 'Microsoft Edge')
            }
          ]
        : [
            { browser: 'chrome', dir: path.join(home, '.config', 'google-chrome') },
            { browser: 'edge', dir: path.join(home, '.config', 'microsoft-edge') }
          ];

  for (const root of userDataRoots) {
    if (!fs.existsSync(root.dir)) continue;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(root.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    const profileDirs = entries
      .filter((e) => e.isDirectory() && (e.name === 'Default' || /^Profile \d+$/i.test(e.name)))
      .map((e) => e.name);

    for (const prof of profileDirs) {
      const extDir = path.join(root.dir, prof, 'Extensions', MUSE_CHROME_EXTENSION_ID);
      if (!fs.existsSync(extDir)) continue;
      try {
        const verDirs = fs
          .readdirSync(extDir, { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .map((d) => d.name)
          .sort()
          .reverse();
        for (const ver of verDirs) {
          const manifestPath = path.join(extDir, ver, 'manifest.json');
          if (fs.existsSync(manifestPath)) {
            const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as {
              version?: string;
            };
            return {
              installed: true,
              extensionId: MUSE_CHROME_EXTENSION_ID,
              storeUrl: MUSE_CHROME_STORE_URL,
              browser: root.browser,
              profileDir: prof,
              version: manifest.version || ver,
              executablePath: resolveBrowserExecutable(root.browser)
            };
          }
        }
      } catch {
        // ignore broken profile folder
      }
    }
  }

  return {
    installed: false,
    extensionId: MUSE_CHROME_EXTENSION_ID,
    storeUrl: MUSE_CHROME_STORE_URL,
    executablePath: resolveBrowserExecutable('chrome') || resolveBrowserExecutable('edge')
  };
}

export async function launchMuseExtensionHost(openStore = false): Promise<{
  ok: boolean;
  message: string;
  status: MuseExtensionStatus;
}> {
  const status = detectMuseChromeExtension();
  const targetUrl = openStore || !status.installed ? MUSE_CHROME_STORE_URL : 'https://muse.ai';

  if (status.executablePath) {
    const args: string[] = [];
    if (status.installed && status.profileDir) {
      args.push(`--profile-directory=${status.profileDir}`);
    }
    args.push(targetUrl);
    try {
      const child = spawn(status.executablePath, args, {
        detached: true,
        stdio: 'ignore',
        windowsHide: false
      });
      child.unref();
      return {
        ok: true,
        status,
        message: status.installed
          ? `已唤醒本机 ${status.browser === 'edge' ? 'Edge' : 'Chrome'}（配置：${status.profileDir}，官方 Muse 插件 v${status.version}），保持该浏览器开启即可让 Muse 直接使用本机 IP 操作网页！`
          : '已打开本机浏览器前往 Chrome 应用商店，点击「添加至 Chrome」安装官方 Muse from Meta 插件即可！'
      };
    } catch {
      // fallback to shell.openExternal
    }
  }

  await shell.openExternal(targetUrl);
  return {
    ok: true,
    status,
    message: status.installed
      ? '已唤起默认浏览器打开 muse.ai 连接本地插件'
      : '已在浏览器打开官方 Muse from Meta 插件商店页'
  };
}

export function isSafePublicBrowserUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host === '[::1]' ||
      host.endsWith('.local') ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function redactSnapshotPrivacy(snap: LocalBrowserSnapshot): LocalBrowserSnapshot {
  const scrubText = (raw: string): string => {
    if (!raw) return '';
    return raw
      .replace(
        /(App\s*Secret|Encrypt\s*Key|Verification\s*Token)\s*[:：]?\s*[A-Za-z0-9_*•-]{6,64}/gi,
        '$1: [已由本地隐私护盾自动脱敏]'
      )
      .replace(/Bearer\s+[A-Za-z0-9._-]{12,}/gi, 'Bearer [REDACTED]')
      .replace(/\b(?!cli_)[A-Za-z0-9]{26,48}\b/g, (m) =>
        /[A-Za-z]/.test(m) && /\d/.test(m) ? '[REDACTED_SECRET]' : m
      )
      .replace(/\b(1[3-9]\d)\d{4}(\d{4})\b/g, '$1****$2')
      .replace(/\b([A-Za-z0-9._%+-]{1,2})[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g, '$1***@$2');
  };

  const safeElements = (snap.elements || []).map((el) => ({
    ...el,
    label: scrubText(el.label),
    value: el.value ? scrubText(el.value) : undefined
  }));

  return {
    url: snap.url,
    title: scrubText(snap.title),
    textExcerpt: scrubText(snap.textExcerpt),
    elements: safeElements
  };
}

export class LocalBrowserController {
  private localWin: BrowserWindow | null = null;
  private tailscaleWin: BrowserWindow | null = null;
  private tailscaleTimer: NodeJS.Timeout | null = null;

  private ensureLocalWindow(show = false): BrowserWindow {
    if (this.localWin && !this.localWin.isDestroyed()) {
      if (show) {
        this.localWin.show();
        this.localWin.focus();
      }
      return this.localWin;
    }
    const win = new BrowserWindow({
      width: 1120,
      height: 760,
      show,
      title: 'MuseDeck 本地受控浏览器（走本机 IP 与持久化登录态）',
      autoHideMenuBar: true,
      webPreferences: {
        partition: 'persist:localbrowser',
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    });
    win.webContents.setUserAgent(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
    );
    win.on('close', (e) => {
      if ((win as unknown as { __forceClose?: boolean }).__forceClose) return;
      e.preventDefault();
      win.hide();
    });
    this.localWin = win;
    return win;
  }

  showWindow(url?: string): { ok: boolean; url: string } {
    const win = this.ensureLocalWindow(true);
    if (url && isSafePublicBrowserUrl(url)) {
      void win.loadURL(url.trim());
    } else if (!win.webContents.getURL() || win.webContents.getURL() === 'about:blank') {
      void win.loadURL('https://www.google.com');
    }
    return { ok: true, url: win.webContents.getURL() };
  }

  getStatus(): {
    ready: boolean;
    visible: boolean;
    currentUrl: string;
    title: string;
    chromeExtension: MuseExtensionStatus;
  } {
    const ext = detectMuseChromeExtension();
    const alive = Boolean(this.localWin && !this.localWin.isDestroyed());
    return {
      ready: true,
      visible: alive ? Boolean(this.localWin?.isVisible()) : false,
      currentUrl: alive ? this.localWin!.webContents.getURL() : '',
      title: alive ? this.localWin!.webContents.getTitle() : '',
      chromeExtension: ext
    };
  }

  async openUrl(rawUrl: string, waitMs = 1800): Promise<LocalBrowserSnapshot> {
    const normalized = /^https?:\/\//i.test(rawUrl.trim()) ? rawUrl.trim() : `https://${rawUrl.trim()}`;
    if (!isSafePublicBrowserUrl(normalized)) {
      throw new Error('Blocked unsafe or private network URL');
    }
    const wc = this.ensureLocalWindow(false).webContents;
    try {
      await Promise.race([
        wc.loadURL(normalized),
        new Promise((r) => setTimeout(r, 12000))
      ]);
    } catch {
      // partial load still inspectable
    }
    await new Promise((r) => setTimeout(r, Math.min(6000, Math.max(400, waitMs))));
    return this.snapshot();
  }

  private async execJsSafe<T>(wc: WebContents, code: string, timeoutMs = 6500): Promise<T> {
    let timer: NodeJS.Timeout | null = null;
    try {
      return (await Promise.race([
        wc.executeJavaScript(code, true),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Browser script timed out')), timeoutMs);
        })
      ])) as T;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async snapshot(): Promise<LocalBrowserSnapshot> {
    const wc = this.ensureLocalWindow(false).webContents;
    const js = `
      (() => {
        window.__fmcBidSeq = window.__fmcBidSeq || 1;
        const textExcerpt = (document.body?.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 4000);
        const modals = Array.from(
          document.querySelectorAll('[role="dialog"], .ud__modal, .semi-modal-content, .arco-modal')
        ).filter((m) => {
          if (!(m instanceof HTMLElement)) return false;
          const r = m.getBoundingClientRect();
          const st = window.getComputedStyle(m);
          return r.width > 120 && r.height > 80 && st.display !== 'none' && st.visibility !== 'hidden';
        });
        const topModal = modals.length > 0 ? modals[modals.length - 1] : null;

        const selector = 'a[href], button, [role="button"], input, textarea, select';
        const modalNodes = topModal ? Array.from(topModal.querySelectorAll(selector)) : [];
        const bgNodes = Array.from(document.querySelectorAll(selector)).filter(
          (n) => !topModal || !topModal.contains(n)
        );
        const orderedNodes = [...modalNodes, ...bgNodes];

        const elements = [];
        for (const el of orderedNodes) {
          if (elements.length >= 80) break;
          if (!(el instanceof HTMLElement)) continue;
          const tag = el.tagName.toLowerCase();
          const inpType = (el.getAttribute('type') || '').toLowerCase();
          if (tag === 'input' && (inpType === 'file' || inpType === 'hidden')) continue;
          const cls = String(el.className || '').toLowerCase();
          if (cls.includes('clearbtn') || cls.includes('input-clear') || el.getAttribute('aria-label') === 'clear') {
            continue;
          }
          const rect = el.getBoundingClientRect();
          if (rect.width < 10 || rect.height < 10) continue;
          const style = window.getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden' || style.pointerEvents === 'none') continue;

          let bid = el.getAttribute('data-fmc-bid');
          if (!bid) {
            bid = 'b' + (window.__fmcBidSeq++);
            el.setAttribute('data-fmc-bid', bid);
          }

          let fieldHint = '';
          if (tag === 'input' || tag === 'textarea') {
            const fieldRow = el.closest('[class*="form-item"], [class*="field"], [class*="item"], tr');
            const lblNode = fieldRow ? fieldRow.querySelector('label, [class*="label"]') : null;
            if (lblNode && lblNode instanceof HTMLElement) {
              fieldHint = (lblNode.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 32);
            }
          }
          const rawLabel = (
            el.innerText ||
            el.getAttribute('placeholder') ||
            el.getAttribute('aria-label') ||
            el.getAttribute('title') ||
            el.getAttribute('name') ||
            ''
          ).replace(/\\s+/g, ' ').trim().slice(0, 64);

          const inModal = Boolean(topModal && topModal.contains(el));
          const combinedLabel = [
            inModal ? '[弹窗]' : '',
            fieldHint && fieldHint !== rawLabel ? fieldHint : '',
            rawLabel
          ].filter(Boolean).join(' ').slice(0, 90);

          if (!combinedLabel && tag !== 'input' && tag !== 'textarea') continue;

          const isDisabled = el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true';
          elements.push({
            id: bid,
            tag,
            type: inpType || undefined,
            label: combinedLabel,
            value: inpType === 'password'
              ? '[MASKED]'
              : (('value' in el && typeof el.value === 'string') ? el.value.slice(0, 80) : undefined),
            disabled: isDisabled || undefined,
            href: ('href' in el && typeof el.href === 'string') ? el.href.slice(0, 160) : undefined
          });
        }
        return {
          url: location.href,
          title: document.title || '',
          textExcerpt,
          elements
        };
      })()
    `;
    const rawSnap = await this.execJsSafe<LocalBrowserSnapshot>(wc, js, 6000);
    return redactSnapshotPrivacy(rawSnap);
  }

  async act(req: {
    action: 'click' | 'fill' | 'press' | 'scroll';
    targetId?: string;
    text?: string;
    key?: string;
    direction?: 'down' | 'up' | 'top' | 'bottom';
  }): Promise<{ ok: boolean; detail: string; snapshot: LocalBrowserSnapshot }> {
    const wc = this.ensureLocalWindow(false).webContents;

    if (req.action === 'fill') {
      const val = String(req.text ?? '');
      const prep = await this.execJsSafe<{
        ok: boolean;
        detail: string;
        resolvedBid?: string;
      }>(
        wc,
        `(async () => {
          const tid = ${JSON.stringify(req.targetId || '')};
          let target = tid ? document.querySelector('[data-fmc-bid=' + JSON.stringify(tid) + ']') : null;
          if (!target && tid) {
            const kw = tid.toLowerCase();
            target = Array.from(document.querySelectorAll('input:not([type="file"]):not([type="hidden"]), textarea'))
              .find((el) => ((el.getAttribute('placeholder') || el.getAttribute('aria-label') || '').toLowerCase()).includes(kw)) || null;
          }
          if (target && target instanceof HTMLElement && target.tagName !== 'INPUT' && target.tagName !== 'TEXTAREA' && !target.isContentEditable) {
            const inner =
              target.querySelector('input:not([type="file"]):not([type="hidden"]), textarea, [contenteditable="true"]') ||
              (target.closest('[class*="input"], [class*="textarea"], [class*="form-item"]') &&
                target.closest('[class*="input"], [class*="textarea"], [class*="form-item"]').querySelector('input:not([type="file"]):not([type="hidden"]), textarea'));
            if (inner instanceof HTMLElement) target = inner;
          }
          if (!target || !(target instanceof HTMLElement)) {
            return { ok: false, detail: 'Input target not found: ' + tid };
          }
          if (target.tagName !== 'INPUT' && target.tagName !== 'TEXTAREA' && !target.isContentEditable) {
            return { ok: false, detail: 'Element ' + tid + ' is <' + target.tagName.toLowerCase() + '>, not an input or textarea.' };
          }
          if (target.tagName === 'INPUT' && (target.getAttribute('type') || '').toLowerCase() === 'file') {
            return { ok: false, detail: 'Skipping file input ' + tid };
          }
          const inModal = Boolean(target.closest('[role="dialog"], .ud__modal, .semi-modal-content, .arco-modal'));
          const r = target.getBoundingClientRect();
          if (!inModal && (r.top < 32 || r.bottom > window.innerHeight - 32)) {
            target.scrollIntoView({ behavior: 'instant', block: 'nearest' });
          }
          window.__fmcBidSeq = window.__fmcBidSeq || 1;
          let rbid = target.getAttribute('data-fmc-bid');
          if (!rbid) {
            rbid = 'b' + (window.__fmcBidSeq++);
            target.setAttribute('data-fmc-bid', rbid);
          }
          const prevOutline = target.style.outline;
          target.style.outline = '2.5px solid #10b981';
          target.focus({ preventScroll: true });
          await new Promise((res) => setTimeout(res, 180));
          target.style.outline = prevOutline;
          return { ok: true, detail: 'focused', resolvedBid: rbid };
        })()`,
        5000
      );

      if (!prep.ok) {
        const snap = await this.snapshot();
        return { ok: false, detail: prep.detail, snapshot: snap };
      }

      await typeNativeIntoFocusedElement(wc, val, false);

      const verifiedVal = await this.execJsSafe<string>(
        wc,
        `(() => {
          const el = document.querySelector('[data-fmc-bid=' + JSON.stringify(${JSON.stringify(prep.resolvedBid || req.targetId || '')}) + ']');
          if (!el || !(el instanceof HTMLElement)) return '';
          const desired = ${JSON.stringify(val)};
          if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
            const cur = el.value || '';
            if (cur !== desired) {
              const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
              const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
              if (setter) setter.call(el, desired);
              else el.value = desired;
              const tracker = el._valueTracker;
              if (tracker && typeof tracker.setValue === 'function') {
                tracker.setValue(cur);
              }
            }
            el.dispatchEvent(new InputEvent('input', { bubbles: true, data: desired, inputType: 'insertText' }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            return el.value || '';
          }
          if ((el.textContent || '') !== desired) {
            el.textContent = desired;
            el.dispatchEvent(new InputEvent('input', { bubbles: true, data: desired, inputType: 'insertText' }));
          }
          return el.textContent || '';
        })()`,
        4000
      );

      await sleep(350);
      const snap = await this.snapshot();
      return {
        ok: true,
        detail: `filled ${req.targetId || prep.resolvedBid} => value=${JSON.stringify(verifiedVal.slice(0, 60))}`,
        snapshot: snap
      };
    }

    const js = `
      (async () => {
        const req = ${JSON.stringify(req)};
        if (req.action === 'scroll') {
          if (req.direction === 'top') window.scrollTo(0, 0);
          else if (req.direction === 'bottom') window.scrollTo(0, document.body.scrollHeight);
          else if (req.direction === 'up') window.scrollBy(0, -480);
          else window.scrollBy(0, 480);
          return { ok: true, detail: 'scrolled ' + (req.direction || 'down') };
        }
        if (req.action === 'press') {
          const k = req.key || 'Enter';
          const active = document.activeElement || document.body;
          active.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k, bubbles: true }));
          active.dispatchEvent(new KeyboardEvent('keyup', { key: k, code: k, bubbles: true }));
          return { ok: true, detail: 'pressed ' + k };
        }
        let target = req.targetId
          ? document.querySelector('[data-fmc-bid=' + JSON.stringify(req.targetId) + ']')
          : null;
        if (!target && req.targetId) {
          const kw = String(req.targetId).toLowerCase();
          target = Array.from(document.querySelectorAll('button, a, [role="button"], input:not([type="file"]), textarea'))
            .find((el) => ((el.innerText || el.getAttribute('placeholder') || el.getAttribute('aria-label') || '').toLowerCase()).includes(kw)) || null;
        }
        if (!target || !(target instanceof HTMLElement)) {
          return { ok: false, detail: 'Target element not found: ' + (req.targetId || '') };
        }
        if (target.tagName === 'INPUT' && (target.getAttribute('type') || '').toLowerCase() === 'file') {
          return { ok: false, detail: 'Refused clicking file chooser input' };
        }
        const inModal = Boolean(target.closest('[role="dialog"], .ud__modal, .semi-modal-content, .arco-modal'));
        const r = target.getBoundingClientRect();
        if (!inModal && (r.top < 32 || r.bottom > window.innerHeight - 32)) {
          target.scrollIntoView({ behavior: 'instant', block: 'nearest' });
        }
        const prevOutline = target.style.outline;
        target.style.outline = '2.5px solid #10b981';
        await new Promise((res) => setTimeout(res, 220));
        target.style.outline = prevOutline;

        if (req.action === 'click') {
          target.focus({ preventScroll: true });
          target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
          target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
          target.click();
          return { ok: true, detail: 'clicked ' + (target.innerText || req.targetId || '').trim().slice(0, 40) };
        }
        return { ok: false, detail: 'Unsupported action' };
      })()
    `;
    const res = await this.execJsSafe<{ ok: boolean; detail: string }>(wc, js, 6000);
    await new Promise((r) => setTimeout(r, 600));
    const snap = await this.snapshot();
    return { ok: Boolean(res?.ok), detail: res?.detail || '', snapshot: snap };
  }

  /**
   * Opens Tailscale auth / funnel URL inside a local-IP helper window and automatically clicks
   * "Connect" / "Enable Funnel" once the user signs in (closing itself automatically when tunnel is ready).
   */
  openTailscaleAutoAuthWindow(authUrl: string, onLog?: (msg: string) => void): void {
    if (!authUrl || !/^https:\/\/login\.tailscale\.com\//i.test(authUrl)) {
      void shell.openExternal(authUrl);
      return;
    }

    if (!this.tailscaleWin || this.tailscaleWin.isDestroyed()) {
      this.tailscaleWin = new BrowserWindow({
        width: 880,
        height: 700,
        title: 'MuseDeck · Tailscale 自动授权助手（登录账号后将自动点击 Connect / Enable Funnel）',
        autoHideMenuBar: true,
        webPreferences: {
          partition: 'persist:tailscale',
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true
        }
      });
      this.tailscaleWin.on('closed', () => {
        this.tailscaleWin = null;
        if (this.tailscaleTimer) {
          clearInterval(this.tailscaleTimer);
          this.tailscaleTimer = null;
        }
      });
    }

    this.tailscaleWin.show();
    this.tailscaleWin.focus();
    void this.tailscaleWin.loadURL(authUrl);

    if (this.tailscaleTimer) clearInterval(this.tailscaleTimer);
    this.tailscaleTimer = setInterval(async () => {
      if (!this.tailscaleWin || this.tailscaleWin.isDestroyed()) {
        if (this.tailscaleTimer) clearInterval(this.tailscaleTimer);
        this.tailscaleTimer = null;
        return;
      }
      const wc = this.tailscaleWin.webContents;
      if (wc.isLoading()) return;
      const curUrl = wc.getURL();
      if (!curUrl.includes('login.tailscale.com')) return;

      try {
        const clicked = (await wc.executeJavaScript(
          `(() => {
            const buttons = Array.from(document.querySelectorAll('button, input[type="submit"], [role="button"]'));
            for (const btn of buttons) {
              if (!(btn instanceof HTMLElement) || btn.hasAttribute('disabled')) continue;
              if (btn.getAttribute('data-fmc-ts-clicked') === '1') continue;
              const txt = (btn.innerText || btn.getAttribute('value') || '').trim();
              if (/^(Connect|Enable Funnel|Enable HTTPS|Approve|Authorize|连接|开启 Funnel)$/i.test(txt)) {
                btn.setAttribute('data-fmc-ts-clicked', '1');
                btn.click();
                return txt;
              }
            }
            return '';
          })()`,
          true
        )) as string;
        if (clicked) {
          onLog?.(`已自动为你点击 Tailscale 页面按钮：「${clicked}」`);
        }
      } catch {
        // ignore transient navigation error
      }
    }, 950);
  }

  closeTailscaleWindowSoon(): void {
    if (this.tailscaleTimer) {
      clearInterval(this.tailscaleTimer);
      this.tailscaleTimer = null;
    }
    if (this.tailscaleWin && !this.tailscaleWin.isDestroyed()) {
      const win = this.tailscaleWin;
      setTimeout(() => {
        if (!win.isDestroyed()) win.close();
      }, 1200);
    }
  }

  destroyAll(): void {
    if (this.tailscaleTimer) {
      clearInterval(this.tailscaleTimer);
      this.tailscaleTimer = null;
    }
    if (this.tailscaleWin && !this.tailscaleWin.isDestroyed()) {
      this.tailscaleWin.destroy();
      this.tailscaleWin = null;
    }
    if (this.localWin && !this.localWin.isDestroyed()) {
      (this.localWin as unknown as { __forceClose?: boolean }).__forceClose = true;
      this.localWin.destroy();
      this.localWin = null;
    }
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function sendSelectAllAndBackspace(wc: WebContents): Promise<void> {
  wc.focus();
  const mod = process.platform === 'darwin' ? 'meta' : 'control';
  wc.sendInputEvent({ type: 'keyDown', keyCode: mod === 'meta' ? 'Meta' : 'Control' });
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'a', modifiers: [mod] });
  wc.sendInputEvent({ type: 'keyUp', keyCode: 'a', modifiers: [mod] });
  wc.sendInputEvent({ type: 'keyUp', keyCode: mod === 'meta' ? 'Meta' : 'Control' });
  wc.selectAll();
  await sleep(160);
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'Backspace' });
  wc.sendInputEvent({ type: 'keyUp', keyCode: 'Backspace' });
  await sleep(160);
}

async function typeNativeIntoFocusedElement(
  wc: WebContents,
  value: string,
  pressEnter = false
): Promise<void> {
  await sleep(140);
  await sendSelectAllAndBackspace(wc);
  await wc.insertText(value);
  await sleep(220);
  if (pressEnter) {
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
    wc.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
    await sleep(250);
  }
}
