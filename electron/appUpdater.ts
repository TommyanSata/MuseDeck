import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { app, net, shell } from 'electron';

const GITHUB_REPO = 'TommyanSata/MuseDeck';
const GITHUB_API_LATEST = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
const GITHUB_ATOM_RELEASES = `https://github.com/${GITHUB_REPO}/releases.atom`;
const GITHUB_WEB_LATEST = `https://github.com/${GITHUB_REPO}/releases/latest`;

export interface AppUpdateCheckResult {
  ok: boolean;
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseTitle?: string;
  highlights: string[];
  rawNotes?: string;
  downloadUrl?: string;
  htmlUrl: string;
  publishedAt?: string;
  checkedAt: string;
  error?: string;
}

export interface WhatsNewInfo {
  currentVersion: string;
  shouldShow: boolean;
  title: string;
  highlights: string[];
}

export const BUILTIN_RELEASE_HIGHLIGHTS: Record<string, { title: string; highlights: string[] }> = {
  '1.0.0': {
    title: 'MuseDeck v1.0.0 首个正式版本 · 聚合多平台 CLI 与云端 Muse 总管 · 「成员即步骤」可视化工作流 · 多电脑互联与手机随身决策',
    highlights: [
      '现代暖纸面 / 暗幕原子换肤与工作台壳层：桌面与手机共享 tokens.css 语义色，支持双栏（Activity Bar）与经典侧栏自由切换、老板总览收件箱（1.2s 撤销与稍后提醒）、720px 编排式阅读流、折叠思考步骤与建议回复芯片',
      '「成员即步骤」工作流市场与 SVG 流程图引擎：兼容 Kettu format:2 YAML 解析/校验与 SSRF 加固远程导入，内置 6 套精选多员工模板与 Muse AI 智能规划，支持交互式 SVG 流程图审批卡（节点绑定成员、只降不升权限上限与跨成员审查冲突检测）、项目群「群聊 | 流程图」双视图、并行汇合（Join）与 allowed_paths 独立 worktree 隔离',
      '多电脑互联（Peer Hosts）与跨机工作流路由：复用局域网与 Tailscale HTTPS 直连（零自建中继），支持配对码一键互联、左侧栏「全部电脑 / 本机 / 远程主机」切换与跨机派单，以及工作流节点级执行主机绑定',
      '手机端（/m PWA & Android / iOS）随身决策与产出中心：底部毛玻璃 5 Tab（项目群 / Muse / 总览 / 产出 / 我的），总览内置待拍板收件箱与工作流审批/进度监督（底部拖拽抽屉查看 SVG 流程图），支持顶部一键切换多台监管电脑与产出新增未读角标'
    ]
  }
};

function cleanVer(v: string): string {
  return (v || '').trim().replace(/^v/i, '');
}

export function compareSemver(a: string, b: string): number {
  const pa = cleanVer(a).split('.').map((x) => Number.parseInt(x, 10) || 0);
  const pb = cleanVer(b).split('.').map((x) => Number.parseInt(x, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

function parseReleaseHighlights(markdownBody: string, ver: string): string[] {
  const lines = (markdownBody || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^[-*•]\s+/.test(l))
    .map((l) =>
      l
        .replace(/^[-*•]\s+/, '')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/`([^`]+)`/g, '$1')
        .trim()
    )
    .filter((l) => l.length >= 4);

  if (lines.length > 0) return lines.slice(0, 5);
  const builtin = BUILTIN_RELEASE_HIGHLIGHTS[cleanVer(ver)];
  if (builtin) return builtin.highlights;
  return [`MuseDeck v${cleanVer(ver)} 常规体验优化与问题修复`];
}

function getNotesCachePath(): string {
  const dir = path.join(app.getPath('userData'), 'fmc-data');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, 'release-notes-cache.json');
}

export function saveCachedReleaseNotes(version: string, title: string, highlights: string[]): void {
  try {
    const p = getNotesCachePath();
    let map: Record<string, { title: string; highlights: string[] }> = {};
    if (fs.existsSync(p)) {
      map = JSON.parse(fs.readFileSync(p, 'utf-8')) as typeof map;
    }
    map[cleanVer(version)] = { title, highlights };
    fs.writeFileSync(p, JSON.stringify(map, null, 2), 'utf-8');
  } catch {
    // ignore cache write error
  }
}

export function resolveWhatsNewForVersion(version: string): { title: string; highlights: string[] } {
  const v = cleanVer(version);
  // Prefer builtin curated Chinese summary when available
  if (BUILTIN_RELEASE_HIGHLIGHTS[v]) {
    return BUILTIN_RELEASE_HIGHLIGHTS[v];
  }
  try {
    const p = getNotesCachePath();
    if (fs.existsSync(p)) {
      const map = JSON.parse(fs.readFileSync(p, 'utf-8')) as Record<
        string,
        { title: string; highlights: string[] }
      >;
      if (map[v] && map[v].highlights?.length > 0) {
        return map[v];
      }
    }
  } catch {
    // ignore
  }
  return {
    title: `已升级至 MuseDeck v${v}`,
    highlights: [`欢迎使用 MuseDeck v${v}，本次更新包含稳定性提升与细节体验优化。`]
  };
}

async function proxyAwareFetch(
  url: string,
  init: {
    headers?: Record<string, string>;
    redirect?: 'follow' | 'error' | 'manual';
    timeoutMs?: number;
  } = {}
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), init.timeoutMs || 15000);
  try {
    // Electron net.fetch uses Chromium's network stack and automatically honors Windows System Proxy / PAC / TUN!
    return await net.fetch(url, {
      headers: init.headers,
      redirect: init.redirect || 'follow',
      signal: controller.signal
    });
  } catch (netErr) {
    // Fallback to Node fetch in case net.fetch is unavailable
    try {
      return await fetch(url, {
        headers: init.headers,
        redirect: init.redirect || 'follow',
        signal: controller.signal
      });
    } catch {
      throw netErr;
    }
  } finally {
    clearTimeout(timer);
  }
}

function defaultDownloadUrlForPlatform(latest: string): string {
  const base = `https://github.com/${GITHUB_REPO}/releases/download/v${latest}`;
  if (process.platform === 'darwin') {
    const archTag = process.arch === 'arm64' ? 'arm64' : 'x64';
    return `${base}/MuseDeck-${latest}-${archTag}.dmg`;
  }
  if (process.platform === 'linux') {
    const archTag = process.arch === 'arm64' ? 'arm64' : 'x86_64';
    return `${base}/MuseDeck-${latest}-${archTag}.AppImage`;
  }
  return `${base}/MuseDeck-Setup-${latest}.exe`;
}

function pickPlatformDownloadAsset(
  assets: Array<{ name?: string; browser_download_url?: string }>,
  latest: string
): string {
  if (process.platform === 'darwin') {
    const archKey = process.arch === 'arm64' ? 'arm64' : 'x64';
    const exact = assets.find((a) => {
      const n = (a.name || '').toLowerCase();
      return n.endsWith('.dmg') && n.includes(archKey);
    });
    const anyDmg = assets.find((a) => (a.name || '').toLowerCase().endsWith('.dmg'));
    return (exact || anyDmg)?.browser_download_url || defaultDownloadUrlForPlatform(latest);
  }
  if (process.platform === 'linux') {
    const appImg = assets.find((a) => (a.name || '').toLowerCase().endsWith('.appimage'));
    const deb = assets.find((a) => (a.name || '').toLowerCase().endsWith('.deb'));
    return (appImg || deb)?.browser_download_url || defaultDownloadUrlForPlatform(latest);
  }
  const exe = assets.find((a) => (a.name || '').toLowerCase().endsWith('.exe'));
  return exe?.browser_download_url || defaultDownloadUrlForPlatform(latest);
}

export async function checkAppUpdate(currentVersion: string): Promise<AppUpdateCheckResult> {
  const cur = cleanVer(currentVersion);
  const nowIso = new Date().toISOString();
  const diagNotes: string[] = [];

  // Channel 1: Official GitHub Releases REST API (via Chromium net.fetch -> honors Win10/11 system proxy)
  try {
    const resp = await proxyAwareFetch(GITHUB_API_LATEST, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `MuseDeck-Desktop/${cur}`
      },
      timeoutMs: 12000
    });
    if (resp.ok) {
      const data = (await resp.json()) as {
        tag_name?: string;
        name?: string;
        body?: string;
        html_url?: string;
        published_at?: string;
        assets?: Array<{ name?: string; browser_download_url?: string }>;
      };
      const latest = cleanVer(data.tag_name || '');
      if (latest) {
        const hasUpdate = compareSemver(latest, cur) > 0;
        const downloadUrl = pickPlatformDownloadAsset(data.assets || [], latest);
        const highlights = parseReleaseHighlights(data.body || '', latest);
        if (hasUpdate) {
          saveCachedReleaseNotes(latest, data.name || `MuseDeck v${latest}`, highlights);
        }
        return {
          ok: true,
          currentVersion: cur,
          latestVersion: latest,
          hasUpdate,
          releaseTitle: data.name || `MuseDeck v${latest}`,
          highlights,
          rawNotes: data.body || '',
          downloadUrl,
          htmlUrl: data.html_url || `https://github.com/${GITHUB_REPO}/releases/tag/v${latest}`,
          publishedAt: data.published_at,
          checkedAt: nowIso
        };
      }
    } else {
      diagNotes.push(`API=${resp.status}`);
    }
  } catch (e) {
    diagNotes.push(`API=${e instanceof Error ? e.message : 'err'}`);
  }

  // Channel 2: Zero rate-limit GitHub Releases Atom XML feed (immune to shared proxy IP 403 limits!)
  try {
    const atomResp = await proxyAwareFetch(GITHUB_ATOM_RELEASES, {
      headers: {
        Accept: 'application/atom+xml, application/xml, text/xml',
        'User-Agent': `MuseDeck-Desktop/${cur}`
      },
      timeoutMs: 12000
    });
    if (atomResp.ok) {
      const xml = await atomResp.text();
      const firstEntry = xml.match(/<entry>([\s\S]*?)<\/entry>/i)?.[1] || '';
      const tagMatch =
        firstEntry.match(/\/releases\/tag\/v?([\d.]+)/i) ||
        xml.match(/\/releases\/tag\/v?([\d.]+)/i);
      if (tagMatch) {
        const latest = cleanVer(tagMatch[1]);
        const titleRaw = (firstEntry.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '')
          .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
          .replace(/&amp;/g, '&')
          .trim();
        const contentRaw = (firstEntry.match(/<content[^>]*>([\s\S]*?)<\/content>/i)?.[1] || '')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&amp;/g, '&')
          .replace(/&quot;/g, '"');
        const liMatches = Array.from(contentRaw.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi))
          .map((m) => m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim())
          .filter((t) => t.length >= 4 && t.length <= 200)
          .slice(0, 5);
        const highlights =
          liMatches.length > 0
            ? liMatches
            : BUILTIN_RELEASE_HIGHLIGHTS[latest]?.highlights || [
                `发现新版本 MuseDeck v${latest}，点击可下载更新安装包`
              ];
        const hasUpdate = compareSemver(latest, cur) > 0;
        const releaseTitle = titleRaw || `MuseDeck v${latest}`;
        if (hasUpdate) {
          saveCachedReleaseNotes(latest, releaseTitle, highlights);
        }
        return {
          ok: true,
          currentVersion: cur,
          latestVersion: latest,
          hasUpdate,
          releaseTitle,
          highlights,
          downloadUrl: defaultDownloadUrlForPlatform(latest),
          htmlUrl: `https://github.com/${GITHUB_REPO}/releases/tag/v${latest}`,
          checkedAt: nowIso
        };
      }
      diagNotes.push(`Atom=200(no-tag)`);
    } else {
      diagNotes.push(`Atom=${atomResp.status}`);
    }
  } catch (e) {
    diagNotes.push(`Atom=${e instanceof Error ? e.message : 'err'}`);
  }

  // Channel 3: GitHub /releases/latest HTML & Redirect fallback (checks finalUrl, Location header AND HTML body!)
  try {
    const webResp = await proxyAwareFetch(GITHUB_WEB_LATEST, {
      redirect: 'follow',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36'
      },
      timeoutMs: 14000
    });
    const html = await webResp.text();
    const finalUrl = webResp.url || '';
    const locHeader = webResp.headers.get('location') || '';
    const tagMatch =
      finalUrl.match(/\/releases\/tag\/v?([\d.]+)/i) ||
      locHeader.match(/\/releases\/tag\/v?([\d.]+)/i) ||
      html.match(new RegExp(`${GITHUB_REPO.replace('/', '\\/')}/releases/tag/v?([\\d.]+)`, 'i')) ||
      html.match(/\/releases\/tag\/v?([\d.]+)/i);
    if (tagMatch) {
      const latest = cleanVer(tagMatch[1]);
      const liMatches = Array.from(html.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi))
        .map((m) =>
          m[1]
            .replace(/<[^>]+>/g, ' ')
            .replace(/&amp;|&quot;|&#39;|&lt;|&gt;/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
        )
        .filter((t) => t.length >= 8 && t.length <= 180)
        .slice(0, 4);
      const highlights =
        liMatches.length > 0
          ? liMatches
          : BUILTIN_RELEASE_HIGHLIGHTS[latest]?.highlights || [
              `发现新版本 MuseDeck v${latest}，点击可下载更新安装包`
            ];
      const hasUpdate = compareSemver(latest, cur) > 0;
      if (hasUpdate) {
        saveCachedReleaseNotes(latest, `MuseDeck v${latest}`, highlights);
      }
      return {
        ok: true,
        currentVersion: cur,
        latestVersion: latest,
        hasUpdate,
        releaseTitle: `MuseDeck v${latest}`,
        highlights,
        downloadUrl: `https://github.com/${GITHUB_REPO}/releases/download/v${latest}/MuseDeck-Setup-${latest}.exe`,
        htmlUrl: `https://github.com/${GITHUB_REPO}/releases/tag/v${latest}`,
        checkedAt: nowIso
      };
    }
    diagNotes.push(`Web=${webResp.status}(no-tag)`);
  } catch (err) {
    diagNotes.push(`Web=${err instanceof Error ? err.message : String(err)}`);
  }

  return {
    ok: false,
    currentVersion: cur,
    latestVersion: cur,
    hasUpdate: false,
    highlights: [],
    htmlUrl: `https://github.com/${GITHUB_REPO}/releases`,
    checkedAt: nowIso,
    error: `暂时无法解析 GitHub 最新版本信息（${diagNotes.join(' | ')}）`
  };
}

export async function downloadAndInstallUpdate(params: {
  downloadUrl: string;
  version: string;
  highlights?: string[];
  onProgress: (p: { percent: number; transferredMB: string; totalMB: string }) => void;
  onBeforeQuitAndInstall: () => void;
}): Promise<{ ok: boolean; message: string }> {
  const ver = cleanVer(params.version);
  if (params.highlights && params.highlights.length > 0) {
    saveCachedReleaseNotes(ver, `MuseDeck v${ver}`, params.highlights);
  }
  const dir = path.join(app.getPath('temp'), 'MuseDeck-Updates');
  fs.mkdirSync(dir, { recursive: true });
  const extFromUrl = (() => {
    const cleanPath = params.downloadUrl.split('?')[0].toLowerCase();
    if (cleanPath.endsWith('.dmg')) return '.dmg';
    if (cleanPath.endsWith('.appimage')) return '.AppImage';
    if (cleanPath.endsWith('.deb')) return '.deb';
    return '.exe';
  })();
  const destPath = path.join(dir, `MuseDeck-Update-${ver}${extFromUrl}`);

  try {
    // Use Electron net.fetch so installer download ALSO honors Windows System Proxy & follows GitHub CDN redirects!
    const resp = await net.fetch(params.downloadUrl, {
      redirect: 'follow',
      headers: {
        'User-Agent': `MuseDeck-Updater/${app.getVersion()}`
      }
    });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    const total = Number.parseInt(resp.headers.get('content-length') || '0', 10) || 0;
    const reader = resp.body?.getReader();
    if (!reader) {
      const arr = Buffer.from(await resp.arrayBuffer());
      fs.writeFileSync(destPath, arr);
      params.onProgress({
        percent: 100,
        transferredMB: (arr.length / (1024 * 1024)).toFixed(1),
        totalMB: (arr.length / (1024 * 1024)).toFixed(1)
      });
    } else {
      const file = fs.createWriteStream(destPath);
      let received = 0;
      let lastEmit = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            const buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
            if (!file.write(buf)) {
              await new Promise<void>((r) => file.once('drain', r));
            }
            received += buf.byteLength;
            const now = Date.now();
            if (now - lastEmit > 150 || (total > 0 && received >= total)) {
              lastEmit = now;
              const pct = total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 50;
              params.onProgress({
                percent: pct,
                transferredMB: (received / (1024 * 1024)).toFixed(1),
                totalMB: total > 0 ? (total / (1024 * 1024)).toFixed(1) : '?'
              });
            }
          }
        }
        await new Promise<void>((resolve, reject) => {
          file.end(() => resolve());
          file.on('error', reject);
        });
      } catch (streamErr) {
        file.destroy();
        try {
          fs.unlinkSync(destPath);
        } catch {
          // ignore
        }
        throw streamErr;
      }
    }

    const stat = fs.statSync(destPath);
    if (stat.size < 1024 * 1024) {
      throw new Error('下载的安装包体积异常，请改用浏览器前往 GitHub 下载');
    }

    if (process.platform === 'win32') {
      const child = spawn(destPath, [], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false
      });
      child.unref();
      setTimeout(() => {
        params.onBeforeQuitAndInstall();
      }, 650);
      return { ok: true, message: '安装包下载完成，正在拉起更新向导...' };
    }

    if (extFromUrl === '.AppImage') {
      try {
        fs.chmodSync(destPath, 0o755);
      } catch {
        // ignore
      }
    }
    await shell.openPath(destPath);
    return {
      ok: true,
      message:
        process.platform === 'darwin'
          ? '新版本 DMG 已下载并打开，请拖入「应用程序」文件夹完成覆盖升级'
          : `新版本安装包已下载至 ${destPath}`
    };
  } catch (err) {
    return {
      ok: false,
      message: `自动下载失败：${err instanceof Error ? err.message : String(err)}（你可点击前往 GitHub 手动下载）`
    };
  }
}

export interface MobileAppUpdateCheckResult {
  ok: boolean;
  platform: 'android' | 'ios' | 'web';
  clientVersion: string;
  desktopVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  desktopHasUpdate: boolean;
  releaseTitle?: string;
  highlights: string[];
  androidApkUrl: string;
  androidApkName: string;
  androidApkSize?: number;
  iosIpaUrl: string;
  iosIpaName: string;
  htmlUrl: string;
  publishedAt?: string;
  checkedAt: string;
  error?: string;
}

interface CachedMobileRelease {
  fetchedAt: number;
  latestVersion: string;
  releaseTitle: string;
  highlights: string[];
  androidApkUrl: string;
  androidApkName: string;
  androidApkSize?: number;
  iosIpaUrl: string;
  iosIpaName: string;
  htmlUrl: string;
  publishedAt?: string;
}

const MOBILE_RELEASE_CACHE_TTL_MS = 30_000;
let cachedMobileRelease: CachedMobileRelease | null = null;
const verifiedApkUrlsByVersion = new Map<string, string>();

const SAFE_VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const TRUSTED_RELEASE_PREFIX = `https://github.com/${GITHUB_REPO}/releases/download/`;

function defaultAndroidApkUrl(ver: string): string {
  return `${TRUSTED_RELEASE_PREFIX}v${ver}/MuseDeck-${ver}-Android.apk`;
}

function defaultIosIpaUrl(ver: string): string {
  return `${TRUSTED_RELEASE_PREFIX}v${ver}/MuseDeck-${ver}-iOS-unsigned.ipa`;
}

export function resolveTrustedMobileApkUrl(version: string): { url: string; fileName: string } | null {
  const ver = cleanVer(version);
  if (!SAFE_VERSION_RE.test(ver)) return null;
  const cached = verifiedApkUrlsByVersion.get(ver);
  if (cached && cached.startsWith(TRUSTED_RELEASE_PREFIX) && cached.toLowerCase().endsWith('.apk')) {
    const fileName = cached.split('/').pop() || `MuseDeck-${ver}-Android.apk`;
    return { url: cached, fileName };
  }
  return {
    url: defaultAndroidApkUrl(ver),
    fileName: `MuseDeck-${ver}-Android.apk`
  };
}

export async function fetchTrustedMobileApk(version: string): Promise<{
  ok: boolean;
  response?: Response;
  fileName?: string;
  error?: string;
}> {
  const resolved = resolveTrustedMobileApkUrl(version);
  if (!resolved) {
    return { ok: false, error: '无效的版本号格式' };
  }
  try {
    const resp = await proxyAwareFetch(resolved.url, {
      redirect: 'follow',
      headers: {
        Accept: 'application/octet-stream, application/vnd.android.package-archive, */*',
        'User-Agent': `MuseDeck-MobileUpdater/${cleanVer(version)}`
      },
      timeoutMs: 180_000
    });
    if (!resp.ok) {
      return { ok: false, error: `GitHub 下载返回 HTTP ${resp.status}` };
    }
    return { ok: true, response: resp, fileName: resolved.fileName };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    };
  }
}

async function fetchLatestMobileRelease(force = false): Promise<{
  release?: CachedMobileRelease;
  error?: string;
}> {
  const now = Date.now();
  if (!force && cachedMobileRelease && now - cachedMobileRelease.fetchedAt < MOBILE_RELEASE_CACHE_TTL_MS) {
    return { release: cachedMobileRelease };
  }

  const diagNotes: string[] = [];

  // Channel 1: Official GitHub Releases REST API (gives exact asset URLs + file size)
  try {
    const resp = await proxyAwareFetch(GITHUB_API_LATEST, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'MuseDeck-MobileUpdater'
      },
      timeoutMs: 12000
    });
    if (resp.ok) {
      const data = (await resp.json()) as {
        tag_name?: string;
        name?: string;
        body?: string;
        html_url?: string;
        published_at?: string;
        assets?: Array<{ name?: string; browser_download_url?: string; size?: number }>;
      };
      const latest = cleanVer(data.tag_name || '');
      if (latest) {
        const assets = Array.isArray(data.assets) ? data.assets : [];
        const apkAsset = assets.find((a) => (a.name || '').toLowerCase().endsWith('.apk'));
        const ipaAsset = assets.find((a) => (a.name || '').toLowerCase().endsWith('.ipa'));
        const androidApkUrl =
          apkAsset?.browser_download_url && apkAsset.browser_download_url.startsWith(TRUSTED_RELEASE_PREFIX)
            ? apkAsset.browser_download_url
            : defaultAndroidApkUrl(latest);
        const androidApkName = apkAsset?.name || `MuseDeck-${latest}-Android.apk`;
        const iosIpaUrl =
          ipaAsset?.browser_download_url && ipaAsset.browser_download_url.startsWith(TRUSTED_RELEASE_PREFIX)
            ? ipaAsset.browser_download_url
            : defaultIosIpaUrl(latest);
        const iosIpaName = ipaAsset?.name || `MuseDeck-${latest}-iOS-unsigned.ipa`;
        const highlights = parseReleaseHighlights(data.body || '', latest);
        const rel: CachedMobileRelease = {
          fetchedAt: now,
          latestVersion: latest,
          releaseTitle: data.name || `MuseDeck v${latest}`,
          highlights,
          androidApkUrl,
          androidApkName,
          androidApkSize: typeof apkAsset?.size === 'number' && apkAsset.size > 0 ? apkAsset.size : undefined,
          iosIpaUrl,
          iosIpaName,
          htmlUrl: data.html_url || `https://github.com/${GITHUB_REPO}/releases/tag/v${latest}`,
          publishedAt: data.published_at
        };
        cachedMobileRelease = rel;
        verifiedApkUrlsByVersion.set(latest, androidApkUrl);
        return { release: rel };
      }
    } else {
      diagNotes.push(`API=${resp.status}`);
    }
  } catch (e) {
    diagNotes.push(`API=${e instanceof Error ? e.message : 'err'}`);
  }

  // Channel 2: GitHub Releases Atom XML feed (immune to shared proxy IP API rate limits)
  try {
    const atomResp = await proxyAwareFetch(GITHUB_ATOM_RELEASES, {
      headers: {
        Accept: 'application/atom+xml, application/xml, text/xml',
        'User-Agent': 'MuseDeck-MobileUpdater'
      },
      timeoutMs: 12000
    });
    if (atomResp.ok) {
      const xml = await atomResp.text();
      const firstEntry = xml.match(/<entry>([\s\S]*?)<\/entry>/i)?.[1] || '';
      const tagMatch =
        firstEntry.match(/\/releases\/tag\/v?([\d.]+)/i) ||
        xml.match(/\/releases\/tag\/v?([\d.]+)/i);
      if (tagMatch) {
        const latest = cleanVer(tagMatch[1]);
        const titleRaw = (firstEntry.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '')
          .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
          .replace(/&amp;/g, '&')
          .trim();
        const contentRaw = (firstEntry.match(/<content[^>]*>([\s\S]*?)<\/content>/i)?.[1] || '')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&amp;/g, '&')
          .replace(/&quot;/g, '"');
        const liMatches = Array.from(contentRaw.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi))
          .map((m) => m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim())
          .filter((t) => t.length >= 4 && t.length <= 200)
          .slice(0, 5);
        const highlights =
          liMatches.length > 0
            ? liMatches
            : BUILTIN_RELEASE_HIGHLIGHTS[latest]?.highlights || [
                `发现新版本 MuseDeck v${latest}，点击即可更新`
              ];
        const androidApkUrl = defaultAndroidApkUrl(latest);
        const rel: CachedMobileRelease = {
          fetchedAt: now,
          latestVersion: latest,
          releaseTitle: titleRaw || `MuseDeck v${latest}`,
          highlights,
          androidApkUrl,
          androidApkName: `MuseDeck-${latest}-Android.apk`,
          iosIpaUrl: defaultIosIpaUrl(latest),
          iosIpaName: `MuseDeck-${latest}-iOS-unsigned.ipa`,
          htmlUrl: `https://github.com/${GITHUB_REPO}/releases/tag/v${latest}`
        };
        cachedMobileRelease = rel;
        verifiedApkUrlsByVersion.set(latest, androidApkUrl);
        return { release: rel };
      }
      diagNotes.push('Atom=200(no-tag)');
    } else {
      diagNotes.push(`Atom=${atomResp.status}`);
    }
  } catch (e) {
    diagNotes.push(`Atom=${e instanceof Error ? e.message : 'err'}`);
  }

  // Channel 3: GitHub /releases/latest web redirect fallback
  try {
    const webResp = await proxyAwareFetch(GITHUB_WEB_LATEST, {
      redirect: 'follow',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36'
      },
      timeoutMs: 14000
    });
    const html = await webResp.text();
    const finalUrl = webResp.url || '';
    const locHeader = webResp.headers.get('location') || '';
    const tagMatch =
      finalUrl.match(/\/releases\/tag\/v?([\d.]+)/i) ||
      locHeader.match(/\/releases\/tag\/v?([\d.]+)/i) ||
      html.match(new RegExp(`${GITHUB_REPO.replace('/', '\\/')}/releases/tag/v?([\\d.]+)`, 'i')) ||
      html.match(/\/releases\/tag\/v?([\d.]+)/i);
    if (tagMatch) {
      const latest = cleanVer(tagMatch[1]);
      const highlights = BUILTIN_RELEASE_HIGHLIGHTS[latest]?.highlights || [
        `发现新版本 MuseDeck v${latest}，点击即可更新`
      ];
      const androidApkUrl = defaultAndroidApkUrl(latest);
      const rel: CachedMobileRelease = {
        fetchedAt: now,
        latestVersion: latest,
        releaseTitle: `MuseDeck v${latest}`,
        highlights,
        androidApkUrl,
        androidApkName: `MuseDeck-${latest}-Android.apk`,
        iosIpaUrl: defaultIosIpaUrl(latest),
        iosIpaName: `MuseDeck-${latest}-iOS-unsigned.ipa`,
        htmlUrl: `https://github.com/${GITHUB_REPO}/releases/tag/v${latest}`
      };
      cachedMobileRelease = rel;
      verifiedApkUrlsByVersion.set(latest, androidApkUrl);
      return { release: rel };
    }
    diagNotes.push(`Web=${webResp.status}(no-tag)`);
  } catch (e) {
    diagNotes.push(`Web=${e instanceof Error ? e.message : 'err'}`);
  }

  return {
    error: `暂时无法获取 GitHub 最新版本信息（${diagNotes.join(' | ')}）`
  };
}

export async function checkMobileAppUpdate(params: {
  clientVersion: string;
  platform: 'android' | 'ios' | 'web';
  desktopVersion: string;
  force?: boolean;
}): Promise<MobileAppUpdateCheckResult> {
  const deskVer = cleanVer(params.desktopVersion || '0.0.0');
  const cliVer = cleanVer(params.clientVersion || deskVer || '0.0.0');
  const nowIso = new Date().toISOString();
  const { release, error } = await fetchLatestMobileRelease(Boolean(params.force));
  if (!release) {
    return {
      ok: false,
      platform: params.platform,
      clientVersion: cliVer,
      desktopVersion: deskVer,
      latestVersion: cliVer,
      hasUpdate: false,
      desktopHasUpdate: false,
      highlights: [],
      androidApkUrl: defaultAndroidApkUrl(deskVer),
      androidApkName: `MuseDeck-${deskVer}-Android.apk`,
      iosIpaUrl: defaultIosIpaUrl(deskVer),
      iosIpaName: `MuseDeck-${deskVer}-iOS-unsigned.ipa`,
      htmlUrl: `https://github.com/${GITHUB_REPO}/releases`,
      checkedAt: nowIso,
      error: error || '检测更新失败'
    };
  }
  const hasUpdate =
    params.platform === 'web'
      ? compareSemver(release.latestVersion, deskVer) > 0
      : compareSemver(release.latestVersion, cliVer) > 0;
  const desktopHasUpdate = compareSemver(release.latestVersion, deskVer) > 0;
  return {
    ok: true,
    platform: params.platform,
    clientVersion: cliVer,
    desktopVersion: deskVer,
    latestVersion: release.latestVersion,
    hasUpdate,
    desktopHasUpdate,
    releaseTitle: release.releaseTitle,
    highlights: release.highlights,
    androidApkUrl: release.androidApkUrl,
    androidApkName: release.androidApkName,
    androidApkSize: release.androidApkSize,
    iosIpaUrl: release.iosIpaUrl,
    iosIpaName: release.iosIpaName,
    htmlUrl: release.htmlUrl,
    publishedAt: release.publishedAt,
    checkedAt: nowIso
  };
}
