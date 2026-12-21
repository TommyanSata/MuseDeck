import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { app, BrowserWindow } from 'electron';

export interface PublishedSpace {
  id: string;
  key: string;
  title: string;
  summary?: string;
  projectId?: string;
  htmlPath: string;
  previewPngPath?: string;
  pdfPath?: string;
  pinnedToSidebar?: boolean;
  createdAt: string;
}

export class SpaceManager {
  private readonly baseDir: string;
  private readonly indexFile: string;
  private spaces: PublishedSpace[] = [];

  constructor() {
    this.baseDir = path.join(app.getPath('userData'), 'spaces');
    this.indexFile = path.join(this.baseDir, 'index.json');
    fs.mkdirSync(this.baseDir, { recursive: true });
    this.loadIndex();
  }

  private loadIndex(): void {
    try {
      if (fs.existsSync(this.indexFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.indexFile, 'utf8'));
        if (Array.isArray(parsed)) {
          this.spaces = parsed.filter(
            (s) => s && typeof s.id === 'string' && typeof s.htmlPath === 'string' && fs.existsSync(s.htmlPath)
          );
        }
      }
    } catch {
      this.spaces = [];
    }
  }

  private saveIndex(): void {
    try {
      fs.mkdirSync(this.baseDir, { recursive: true });
      fs.writeFileSync(this.indexFile, JSON.stringify(this.spaces.slice(0, 60), null, 2), 'utf8');
    } catch {
      // ignore
    }
  }

  listSpaces(): PublishedSpace[] {
    return [...this.spaces];
  }

  getSpace(id: string): PublishedSpace | undefined {
    return this.spaces.find((s) => s.id === id);
  }

  verifyAndReadHtml(id: string, key?: string, bypassKey = false): { space: PublishedSpace; html: Buffer } | null {
    const space = this.getSpace(id);
    if (!space || !fs.existsSync(space.htmlPath)) return null;
    if (!bypassKey && space.key && key !== space.key) return null;
    return {
      space,
      html: fs.readFileSync(space.htmlPath)
    };
  }

  buildLocalUrl(space: PublishedSpace, port: number): string {
    return `http://127.0.0.1:${port}/s/${encodeURIComponent(space.id)}?k=${encodeURIComponent(space.key)}`;
  }

  buildPublicUrl(space: PublishedSpace, tunnelUrl?: string): string {
    const base = (tunnelUrl || '').trim().replace(/\/+$/, '');
    if (!base || !/^https?:\/\//i.test(base)) return '';
    return `${base}/s/${encodeURIComponent(space.id)}?k=${encodeURIComponent(space.key)}`;
  }

  /**
   * Inspired by T3 Code's html-renders local image embedding:
   * Converts referenced local image paths (`file:///...` or Windows/POSIX paths) into inline base64 data URIs
   * so published HTML Spaces stay 100% intact even when viewed on mobile or after original local files move!
   */
  private inlineLocalImages(html: string): string {
    const MIME_BY_EXT: Record<string, string> = {
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.webp': 'image/webp',
      '.gif': 'image/gif',
      '.svg': 'image/svg+xml'
    };
    return html.replace(
      /(<img\b[^>]*?\bsrc\s*=\s*)(["'])((?:file:\/\/\/|[A-Za-z]:\\|\/)[^"']+\.(?:png|jpe?g|webp|gif|svg))\2/gi,
      (full, prefix: string, quote: string, rawSrc: string) => {
        try {
          let localPath = rawSrc;
          if (/^file:\/\/\//i.test(localPath)) {
            localPath = decodeURIComponent(localPath.replace(/^file:\/\/\//i, ''));
            if (process.platform !== 'win32' && !localPath.startsWith('/')) {
              localPath = `/${localPath}`;
            }
          }
          if (!fs.existsSync(localPath)) return full;
          const stat = fs.statSync(localPath);
          if (!stat.isFile() || stat.size > 6 * 1024 * 1024) return full;
          const ext = path.extname(localPath).toLowerCase();
          const mime = MIME_BY_EXT[ext];
          if (!mime) return full;
          const b64 = fs.readFileSync(localPath).toString('base64');
          return `${prefix}${quote}data:${mime};base64,${b64}${quote}`;
        } catch {
          return full;
        }
      }
    );
  }

  private normalizeHtmlDocument(rawHtml: string, title: string): string {
    const trimmed = this.inlineLocalImages((rawHtml || '').trim());
    if (!trimmed) return '';
    const hasHtmlTag = /<html[\s>]/i.test(trimmed);
    const hasViewport = /name=["']viewport["']/i.test(trimmed);
    const hasCharset = /charset=/i.test(trimmed);
    if (!hasHtmlTag) {
      return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</title>
</head>
<body>
${trimmed}
</body>
</html>`;
    }
    let out = trimmed;
    if (!hasCharset || !hasViewport) {
      const inject = [
        !hasCharset ? '<meta charset="utf-8" />' : '',
        !hasViewport ? '<meta name="viewport" content="width=device-width, initial-scale=1.0" />' : ''
      ]
        .filter(Boolean)
        .join('\n  ');
      if (/<head[\s>]/i.test(out)) {
        out = out.replace(/<head([^>]*)>/i, `<head$1>\n  ${inject}`);
      }
    }
    return out;
  }

  async publishHtml(input: {
    title?: string;
    html: string;
    summary?: string;
    projectId?: string;
    pinnedToSidebar?: boolean;
  }): Promise<PublishedSpace> {
    const id = `sp-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const key = crypto.randomBytes(6).toString('hex');
    const dir = path.join(this.baseDir, id);
    fs.mkdirSync(dir, { recursive: true });

    // Auto-extract <title> from HTML if caller didn't supply a title
    const titleMatch = (input.html || '').match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const derivedTitle =
      (input.title || '').trim() ||
      (titleMatch?.[1] ? titleMatch[1].replace(/\s+/g, ' ').trim().slice(0, 80) : '') ||
      'Muse 交互空间';

    const finalHtml = this.normalizeHtmlDocument(input.html, derivedTitle);
    const htmlPath = path.join(dir, 'index.html');
    fs.writeFileSync(htmlPath, finalHtml, 'utf8');

    const space: PublishedSpace = {
      id,
      key,
      title: derivedTitle,
      summary: (input.summary || '').trim() || undefined,
      projectId: input.projectId,
      htmlPath,
      pinnedToSidebar: input.pinnedToSidebar,
      createdAt: new Date().toISOString()
    };

    // Best-effort hero preview screenshot via offscreen Electron BrowserWindow
    try {
      const previewPath = path.join(dir, 'preview.png');
      const ok = await this.renderPreviewPng(htmlPath, previewPath);
      if (ok) space.previewPngPath = previewPath;
    } catch {
      // preview is optional
    }

    this.spaces = [space, ...this.spaces.filter((s) => s.id !== space.id)].slice(0, 60);
    this.saveIndex();
    return space;
  }

  async publishFromFile(
    filePath: string,
    opts?: { title?: string; summary?: string; projectId?: string; pinnedToSidebar?: boolean }
  ): Promise<PublishedSpace> {
    const html = fs.readFileSync(filePath, 'utf8');
    const fallbackTitle = path.basename(filePath, path.extname(filePath));
    return this.publishHtml({
      title: opts?.title || fallbackTitle,
      html,
      summary: opts?.summary,
      projectId: opts?.projectId,
      pinnedToSidebar: opts?.pinnedToSidebar
    });
  }

  private async renderPreviewPng(htmlPath: string, outPngPath: string): Promise<boolean> {
    let win: BrowserWindow | null = null;
    try {
      win = new BrowserWindow({
        width: 1120,
        height: 760,
        show: false,
        backgroundColor: '#ffffff',
        webPreferences: {
          offscreen: true,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false
        }
      });
      await win.loadFile(htmlPath);
      await new Promise((r) => setTimeout(r, 700));
      const img = await win.webContents.capturePage();
      const png = img.toPNG();
      if (png.length > 500) {
        fs.writeFileSync(outPngPath, png);
        return true;
      }
      return false;
    } catch {
      return false;
    } finally {
      if (win && !win.isDestroyed()) win.destroy();
    }
  }

  async exportPdf(id: string): Promise<string | null> {
    const space = this.getSpace(id);
    if (!space || !fs.existsSync(space.htmlPath)) return null;
    if (space.pdfPath && fs.existsSync(space.pdfPath)) return space.pdfPath;

    const dir = path.dirname(space.htmlPath);
    const safeName = space.title.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 48) || space.id;
    const outPdfPath = path.join(dir, `${safeName}.pdf`);

    let win: BrowserWindow | null = null;
    try {
      win = new BrowserWindow({
        width: 1120,
        height: 820,
        show: false,
        backgroundColor: '#ffffff',
        webPreferences: {
          offscreen: true,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false
        }
      });
      await win.loadFile(space.htmlPath);
      await new Promise((r) => setTimeout(r, 800));
      const pdfBuf = await win.webContents.printToPDF({
        printBackground: true,
        preferCSSPageSize: true,
        pageSize: 'A4'
      });
      if (pdfBuf.length > 500) {
        fs.writeFileSync(outPdfPath, pdfBuf);
        space.pdfPath = outPdfPath;
        this.saveIndex();
        return outPdfPath;
      }
      return null;
    } catch {
      return null;
    } finally {
      if (win && !win.isDestroyed()) win.destroy();
    }
  }

  setPinned(id: string, pinned: boolean): PublishedSpace | null {
    const target = this.getSpace(id);
    if (!target) return null;
    target.pinnedToSidebar = pinned;
    this.saveIndex();
    return target;
  }

  setProjectId(id: string, projectId?: string | null): PublishedSpace | null {
    const target = this.getSpace(id);
    if (!target) return null;
    const clean = typeof projectId === 'string' ? projectId.trim() : '';
    target.projectId = clean && clean !== 'proj-default' ? clean : undefined;
    this.saveIndex();
    return target;
  }

  deleteSpace(id: string): boolean {
    const target = this.getSpace(id);
    if (!target) return false;
    this.spaces = this.spaces.filter((s) => s.id !== id);
    this.saveIndex();
    try {
      fs.rmSync(path.dirname(target.htmlPath), { recursive: true, force: true });
    } catch {
      // ignore
    }
    return true;
  }
}

export interface PublishedMdDoc {
  id: string;
  title: string;
  summary?: string;
  excerpt: string;
  mdPath: string;
  projectId?: string;
  source?: 'muse_api' | 'muse_download' | 'muse_capture' | 'research' | 'import';
  pinnedToSidebar?: boolean;
  createdAt: string;
}

export class MdDocManager {
  private readonly baseDir: string;
  private readonly indexFile: string;
  private docs: PublishedMdDoc[] = [];

  constructor() {
    this.baseDir = path.join(app.getPath('userData'), 'md-docs');
    this.indexFile = path.join(this.baseDir, 'index.json');
    fs.mkdirSync(this.baseDir, { recursive: true });
    this.loadIndex();
  }

  private loadIndex(): void {
    try {
      if (fs.existsSync(this.indexFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.indexFile, 'utf8'));
        if (Array.isArray(parsed)) {
          this.docs = parsed.filter(
            (d) => d && typeof d.id === 'string' && typeof d.mdPath === 'string' && fs.existsSync(d.mdPath)
          );
        }
      }
    } catch {
      this.docs = [];
    }
  }

  private saveIndex(): void {
    try {
      fs.mkdirSync(this.baseDir, { recursive: true });
      fs.writeFileSync(this.indexFile, JSON.stringify(this.docs.slice(0, 80), null, 2), 'utf8');
    } catch {
      // ignore
    }
  }

  listDocs(): PublishedMdDoc[] {
    return [...this.docs];
  }

  getDoc(id: string): PublishedMdDoc | undefined {
    return this.docs.find((d) => d.id === id);
  }

  readDocContent(id: string): { doc: PublishedMdDoc; content: string } | null {
    const doc = this.getDoc(id);
    if (!doc || !fs.existsSync(doc.mdPath)) return null;
    try {
      return { doc, content: fs.readFileSync(doc.mdPath, 'utf8') };
    } catch {
      return null;
    }
  }

  private deriveTitleAndExcerpt(content: string, fallbackTitle?: string): { title: string; excerpt: string } {
    const headingMatch = content.match(/^#{1,3}\s+(.+)$/m);
    const title =
      (fallbackTitle || '').trim() ||
      (headingMatch?.[1] ? headingMatch[1].replace(/[*`]/g, '').trim().slice(0, 80) : '') ||
      'Muse Markdown 文档';
    const plain = content
      .replace(/^#{1,4}\s+.+$/gm, '')
      .replace(/```[\s\S]*?```/g, '')
      .replace(/[*`_>]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    const excerpt = plain.slice(0, 140) || title;
    return { title, excerpt };
  }

  publishMarkdown(input: {
    title?: string;
    content: string;
    summary?: string;
    projectId?: string;
    source?: PublishedMdDoc['source'];
    existingFilePath?: string;
    pinnedToSidebar?: boolean;
  }): PublishedMdDoc {
    const content = (input.content || '').trim();
    const { title, excerpt } = this.deriveTitleAndExcerpt(content, input.title);
    const id = `md-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;

    let mdPath = input.existingFilePath && fs.existsSync(input.existingFilePath) ? input.existingFilePath : '';
    if (!mdPath) {
      const dir = path.join(this.baseDir, id);
      fs.mkdirSync(dir, { recursive: true });
      const safeName = title.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 56) || id;
      mdPath = path.join(dir, `${safeName}.md`);
      fs.writeFileSync(mdPath, content, 'utf8');
    }

    const doc: PublishedMdDoc = {
      id,
      title,
      summary: (input.summary || '').trim() || undefined,
      excerpt: (input.summary || '').trim() || excerpt,
      mdPath,
      projectId: input.projectId,
      source: input.source || 'muse_api',
      pinnedToSidebar: input.pinnedToSidebar,
      createdAt: new Date().toISOString()
    };

    // Deduplicate if same title + identical file path or identical excerpt within recent entries
    this.docs = [
      doc,
      ...this.docs.filter((d) => d.mdPath !== doc.mdPath && !(d.title === doc.title && d.excerpt === doc.excerpt))
    ].slice(0, 80);
    this.saveIndex();
    return doc;
  }

  publishFromFile(
    filePath: string,
    opts?: {
      title?: string;
      summary?: string;
      projectId?: string;
      source?: PublishedMdDoc['source'];
      pinnedToSidebar?: boolean;
    }
  ): PublishedMdDoc {
    const content = fs.readFileSync(filePath, 'utf8');
    const rawBase = path.basename(filePath, path.extname(filePath)).replace(/^\d{10,14}-/, '');
    return this.publishMarkdown({
      title: opts?.title || rawBase,
      content,
      summary: opts?.summary,
      projectId: opts?.projectId,
      source: opts?.source || 'import',
      pinnedToSidebar: opts?.pinnedToSidebar
    });
  }

  setPinned(id: string, pinned: boolean): PublishedMdDoc | null {
    const target = this.getDoc(id);
    if (!target) return null;
    target.pinnedToSidebar = pinned;
    this.saveIndex();
    return target;
  }

  setProjectId(id: string, projectId?: string | null): PublishedMdDoc | null {
    const target = this.getDoc(id);
    if (!target) return null;
    const clean = typeof projectId === 'string' ? projectId.trim() : '';
    target.projectId = clean && clean !== 'proj-default' ? clean : undefined;
    this.saveIndex();
    return target;
  }

  deleteDoc(id: string): boolean {
    const target = this.getDoc(id);
    if (!target) return false;
    this.docs = this.docs.filter((d) => d.id !== id);
    this.saveIndex();
    try {
      if (path.dirname(target.mdPath).startsWith(this.baseDir)) {
        fs.rmSync(path.dirname(target.mdPath), { recursive: true, force: true });
      }
    } catch {
      // ignore
    }
    return true;
  }
}

export interface PublishedPodcast {
  id: string;
  key: string;
  title: string;
  subtitle?: string;
  summary?: string;
  durationText?: string;
  durationSec?: number;
  mimeType: string;
  audioPath: string;
  coverPath?: string;
  sourceUrl?: string;
  projectId?: string;
  source?: 'muse_capture' | 'muse_download' | 'muse_api' | 'import';
  pinnedToSidebar?: boolean;
  createdAt: string;
}

export function extFromAudioMime(mime?: string, fallbackUrl?: string): { ext: string; mimeType: string } {
  const m = (mime || '').split(';')[0].trim().toLowerCase();
  if (m === 'audio/mpeg' || m === 'audio/mp3') return { ext: '.mp3', mimeType: 'audio/mpeg' };
  if (m === 'audio/mp4' || m === 'audio/x-m4a' || m === 'audio/m4a' || m === 'audio/aac') {
    return { ext: '.m4a', mimeType: m === 'audio/aac' ? 'audio/aac' : 'audio/mp4' };
  }
  if (m === 'audio/wav' || m === 'audio/x-wav' || m === 'audio/wave') return { ext: '.wav', mimeType: 'audio/wav' };
  if (m === 'audio/ogg' || m === 'application/ogg') return { ext: '.ogg', mimeType: 'audio/ogg' };
  if (m === 'audio/opus') return { ext: '.opus', mimeType: 'audio/opus' };
  if (m === 'audio/webm') return { ext: '.webm', mimeType: 'audio/webm' };

  const cleanUrl = (fallbackUrl || '').split('?')[0].split('#')[0].toLowerCase();
  if (cleanUrl.endsWith('.m4a') || cleanUrl.endsWith('.mp4')) return { ext: '.m4a', mimeType: 'audio/mp4' };
  if (cleanUrl.endsWith('.wav')) return { ext: '.wav', mimeType: 'audio/wav' };
  if (cleanUrl.endsWith('.ogg') || cleanUrl.endsWith('.oga')) return { ext: '.ogg', mimeType: 'audio/ogg' };
  if (cleanUrl.endsWith('.aac')) return { ext: '.aac', mimeType: 'audio/aac' };
  if (cleanUrl.endsWith('.opus')) return { ext: '.opus', mimeType: 'audio/opus' };
  if (cleanUrl.endsWith('.webm')) return { ext: '.webm', mimeType: 'audio/webm' };
  return { ext: '.mp3', mimeType: 'audio/mpeg' };
}

export class PodcastManager {
  private readonly baseDir: string;
  private readonly indexFile: string;
  private podcasts: PublishedPodcast[] = [];

  constructor() {
    this.baseDir = path.join(app.getPath('userData'), 'podcasts');
    this.indexFile = path.join(this.baseDir, 'index.json');
    fs.mkdirSync(this.baseDir, { recursive: true });
    this.loadIndex();
  }

  private loadIndex(): void {
    try {
      if (fs.existsSync(this.indexFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.indexFile, 'utf8'));
        if (Array.isArray(parsed)) {
          this.podcasts = parsed.filter(
            (p) =>
              p &&
              typeof p.id === 'string' &&
              typeof p.audioPath === 'string' &&
              fs.existsSync(p.audioPath)
          );
        }
      }
    } catch {
      this.podcasts = [];
    }
  }

  private saveIndex(): void {
    try {
      fs.mkdirSync(this.baseDir, { recursive: true });
      fs.writeFileSync(this.indexFile, JSON.stringify(this.podcasts.slice(0, 80), null, 2), 'utf8');
    } catch {
      // ignore
    }
  }

  listPodcasts(): PublishedPodcast[] {
    return [...this.podcasts];
  }

  getPodcast(id: string): PublishedPodcast | undefined {
    return this.podcasts.find((p) => p.id === id);
  }

  findBySourceUrl(url: string): PublishedPodcast | undefined {
    const clean = (url || '').trim();
    if (!clean) return undefined;
    return this.podcasts.find((p) => p.sourceUrl && p.sourceUrl === clean);
  }

  findByTitle(title: string): PublishedPodcast | undefined {
    const norm = (title || '').replace(/\s+/g, '').toLowerCase();
    if (norm.length < 3) return undefined;
    return this.podcasts.find((p) => {
      const pn = (p.title || '').replace(/\s+/g, '').toLowerCase();
      return pn === norm || (norm.length >= 6 && (pn.includes(norm.slice(0, 12)) || norm.includes(pn.slice(0, 12))));
    });
  }

  verifyKey(id: string, key?: string, bypassKey = false): PublishedPodcast | null {
    const pod = this.getPodcast(id);
    if (!pod || !fs.existsSync(pod.audioPath)) return null;
    if (!bypassKey && pod.key && key !== pod.key) return null;
    return pod;
  }

  buildLocalUrl(pod: PublishedPodcast, port: number): string {
    return `http://127.0.0.1:${port}/p/${encodeURIComponent(pod.id)}?k=${encodeURIComponent(pod.key)}`;
  }

  buildPublicUrl(pod: PublishedPodcast, tunnelUrl?: string): string {
    const base = (tunnelUrl || '').trim().replace(/\/+$/, '');
    if (!base || !/^https?:\/\//i.test(base)) return '';
    return `${base}/p/${encodeURIComponent(pod.id)}?k=${encodeURIComponent(pod.key)}`;
  }

  buildCoverLocalUrl(pod: PublishedPodcast, port: number): string {
    if (!pod.coverPath || !fs.existsSync(pod.coverPath)) return '';
    return `http://127.0.0.1:${port}/p/${encodeURIComponent(pod.id)}/cover?k=${encodeURIComponent(pod.key)}`;
  }

  publishFromBuffer(input: {
    title?: string;
    subtitle?: string;
    summary?: string;
    durationText?: string;
    durationSec?: number;
    buffer: Buffer;
    mimeType?: string;
    coverBuffer?: Buffer;
    coverMimeType?: string;
    sourceUrl?: string;
    projectId?: string;
    source?: PublishedPodcast['source'];
    pinnedToSidebar?: boolean;
  }): PublishedPodcast {
    const cleanSourceUrl = (input.sourceUrl || '').trim() || undefined;
    const cleanTitle = (input.title || '').trim().slice(0, 100) || 'Muse 音频播客';

    // Reuse existing entry if exact same sourceUrl already archived
    if (cleanSourceUrl) {
      const existing = this.findBySourceUrl(cleanSourceUrl);
      if (existing && fs.existsSync(existing.audioPath)) {
        if (cleanTitle && cleanTitle !== 'Muse 音频播客' && existing.title === 'Muse 音频播客') {
          existing.title = cleanTitle;
          this.saveIndex();
        }
        return existing;
      }
    }

    const id = `pod-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const key = crypto.randomBytes(6).toString('hex');
    const dir = path.join(this.baseDir, id);
    fs.mkdirSync(dir, { recursive: true });

    const { ext, mimeType } = extFromAudioMime(input.mimeType, cleanSourceUrl);
    const safeName = cleanTitle.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 56) || id;
    const audioPath = path.join(dir, `${safeName}${ext}`);
    fs.writeFileSync(audioPath, input.buffer);

    let coverPath: string | undefined;
    if (input.coverBuffer && input.coverBuffer.byteLength > 100) {
      const cMime = (input.coverMimeType || '').toLowerCase();
      const cExt = cMime.includes('webp') ? '.webp' : cMime.includes('jpeg') || cMime.includes('jpg') ? '.jpg' : '.png';
      coverPath = path.join(dir, `cover${cExt}`);
      fs.writeFileSync(coverPath, input.coverBuffer);
    }

    const pod: PublishedPodcast = {
      id,
      key,
      title: cleanTitle,
      subtitle: (input.subtitle || '').trim() || '播客',
      summary: (input.summary || '').trim() || undefined,
      durationText: (input.durationText || '').trim() || undefined,
      durationSec: typeof input.durationSec === 'number' && Number.isFinite(input.durationSec) ? input.durationSec : undefined,
      mimeType,
      audioPath,
      coverPath,
      sourceUrl: cleanSourceUrl,
      projectId: input.projectId,
      source: input.source || 'muse_capture',
      pinnedToSidebar: input.pinnedToSidebar,
      createdAt: new Date().toISOString()
    };

    this.podcasts = [
      pod,
      ...this.podcasts.filter((p) => p.id !== pod.id && !(cleanSourceUrl && p.sourceUrl === cleanSourceUrl))
    ].slice(0, 80);
    this.saveIndex();
    return pod;
  }

  publishFromFile(
    filePath: string,
    opts?: {
      title?: string;
      subtitle?: string;
      summary?: string;
      durationText?: string;
      projectId?: string;
      source?: PublishedPodcast['source'];
      pinnedToSidebar?: boolean;
    }
  ): PublishedPodcast {
    const buffer = fs.readFileSync(filePath);
    const rawBase = path.basename(filePath, path.extname(filePath)).replace(/^\d{10,14}-/, '');
    const { mimeType } = extFromAudioMime('', filePath);
    return this.publishFromBuffer({
      title: opts?.title || rawBase || 'Muse 音频播客',
      subtitle: opts?.subtitle || '播客',
      summary: opts?.summary,
      durationText: opts?.durationText,
      buffer,
      mimeType,
      projectId: opts?.projectId,
      source: opts?.source || 'import',
      pinnedToSidebar: opts?.pinnedToSidebar
    });
  }

  setPinned(id: string, pinned: boolean): PublishedPodcast | null {
    const target = this.getPodcast(id);
    if (!target) return null;
    target.pinnedToSidebar = pinned;
    this.saveIndex();
    return target;
  }

  setProjectId(id: string, projectId?: string | null): PublishedPodcast | null {
    const target = this.getPodcast(id);
    if (!target) return null;
    const clean = typeof projectId === 'string' ? projectId.trim() : '';
    target.projectId = clean && clean !== 'proj-default' ? clean : undefined;
    this.saveIndex();
    return target;
  }

  deletePodcast(id: string): boolean {
    const target = this.getPodcast(id);
    if (!target) return false;
    this.podcasts = this.podcasts.filter((p) => p.id !== id);
    this.saveIndex();
    try {
      if (path.dirname(target.audioPath).startsWith(this.baseDir)) {
        fs.rmSync(path.dirname(target.audioPath), { recursive: true, force: true });
      }
    } catch {
      // ignore
    }
    return true;
  }
}
