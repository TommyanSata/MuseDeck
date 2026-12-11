import fs from 'fs';
import path from 'path';
import { app } from 'electron';

export interface BenchmarkSourceResult {
  id: string;
  name: string;
  url: string;
  ok: boolean;
  fetchedAt: string;
  highlights: string[];
  error?: string;
}

export interface BenchmarkCache {
  updatedAt: string;
  sources: BenchmarkSourceResult[];
  digest: string;
}

export class BenchmarkManager {
  private cachePath: string;
  private cache: BenchmarkCache | null = null;
  private startupTimer: NodeJS.Timeout | null = null;
  private intervalTimer: NodeJS.Timeout | null = null;
  private lastAutoTriggerAt = 0;

  constructor() {
    const dir = path.join(app.getPath('userData'), 'fmc-data');
    fs.mkdirSync(dir, { recursive: true });
    this.cachePath = path.join(dir, 'benchmarks-cache.json');
    this.loadCache();
  }

  private loadCache(): void {
    try {
      if (fs.existsSync(this.cachePath)) {
        this.cache = JSON.parse(fs.readFileSync(this.cachePath, 'utf-8')) as BenchmarkCache;
      }
    } catch {
      this.cache = null;
    }
  }

  private saveCache(data: BenchmarkCache): void {
    this.cache = data;
    try {
      fs.writeFileSync(this.cachePath, JSON.stringify(data, null, 2), 'utf-8');
    } catch {
      // ignore
    }
  }

  getCache(): BenchmarkCache {
    if (this.cache) return this.cache;
    return {
      updatedAt: '',
      sources: [],
      digest: '尚未由 Muse 云端检索大模型评测榜单（将在每日定时或手动点击刷新时由 Muse 自主全网查找并同步）。'
    };
  }

  needsCloudRefresh(): boolean {
    if (!this.cache || !this.cache.updatedAt) return true;
    const updatedMs = new Date(this.cache.updatedAt).getTime();
    if (!Number.isFinite(updatedMs)) return true;
    const ageMs = Date.now() - updatedMs;
    if (ageMs > 20 * 60 * 60 * 1000) return true;
    const hasUsableContent =
      (this.cache.digest && this.cache.digest.trim().length >= 20) ||
      this.cache.sources.some((s) => s.ok && Array.isArray(s.highlights) && s.highlights.length > 0);
    return !hasUsableContent;
  }

  updateFromMuseCloud(payload: {
    digest?: string;
    sources?: Array<{ id?: string; name?: string; url?: string; highlights?: string[] }>;
  }): BenchmarkCache {
    const now = new Date().toISOString();
    const incomingSources: BenchmarkSourceResult[] =
      Array.isArray(payload.sources) && payload.sources.length > 0
        ? payload.sources.map((s, idx) => ({
            id: String(s.id || `muse-src-${idx + 1}`),
            name: String(s.name || `Muse 检索来源 #${idx + 1}`),
            url: typeof s.url === 'string' ? s.url.trim() : '',
            ok: true,
            fetchedAt: now,
            highlights:
              Array.isArray(s.highlights) && s.highlights.length > 0
                ? s.highlights.map((h) => String(h))
                : ['已由 Muse 云端自主检索并同步最新评测结果']
          }))
        : [
            {
              id: 'muse_autonomous_sync',
              name: 'Muse 云端自主检索大模型评测综述',
              url: '',
              ok: true,
              fetchedAt: now,
              highlights: ['已由 Muse 云端自主全网检索并更新最新模型梯队与性价比参考']
            }
          ];

    const digest =
      payload.digest && payload.digest.trim().length > 10
        ? payload.digest.trim()
        : [
            `大模型权威评测快照（由 Muse 自主检索更新于 ${new Date(now).toLocaleString('zh-CN')}）：`,
            ...incomingSources.map((r) => `- **${r.name}**：${r.highlights.join('；')}`)
          ].join('\n');

    const data: BenchmarkCache = {
      updatedAt: now,
      sources: incomingSources,
      digest
    };
    this.saveCache(data);
    return data;
  }

  /**
   * Daily scheduler: delegates benchmark discovery entirely to Muse (no hardcoded URLs or local scraping).
   * Checks once after startup warm-up and periodically every 6h; triggers at most once per 20h cache window
   * (with a 4h retry cooldown if Muse or public tunnel was temporarily offline).
   */
  startDailyScheduler(
    enabled = true,
    onTriggerMuseRefresh?: () => Promise<boolean>
  ): void {
    this.stop();
    if (!enabled || !onTriggerMuseRefresh) return;

    const maybeTrigger = async () => {
      if (!this.needsCloudRefresh()) return;
      const now = Date.now();
      if (now - this.lastAutoTriggerAt < 4 * 60 * 60 * 1000) return;
      this.lastAutoTriggerAt = now;
      try {
        const ok = await onTriggerMuseRefresh();
        if (!ok) {
          // Allow retry sooner if tunnel/Muse wasn't ready yet on startup
          this.lastAutoTriggerAt = now - 3.5 * 60 * 60 * 1000;
        }
      } catch {
        this.lastAutoTriggerAt = now - 3.5 * 60 * 60 * 1000;
      }
    };

    // Initial check 45s after launch (after Muse WebView & Tailscale tunnel warm up)
    this.startupTimer = setTimeout(() => {
      this.startupTimer = null;
      void maybeTrigger();
    }, 45_000);

    // Check every 6 hours whether the 20h freshness window has expired
    this.intervalTimer = setInterval(() => {
      void maybeTrigger();
    }, 6 * 60 * 60 * 1000);
  }

  stop(): void {
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    if (this.intervalTimer) {
      clearInterval(this.intervalTimer);
      this.intervalTimer = null;
    }
  }
}

export function buildMuseBenchmarkFetchPrompt(baseUrl: string, token: string): string {
  return `【MuseDeck 云端权威榜单刷新任务】
请你发挥云端实时联网搜索与判断能力，**自行检索并挑选当下最具公信力与时效性的大模型评测榜单或权威测评来源**（不限定固定网址，由你自主发现与交叉验证；重点覆盖真实软件工程/编程、复杂推理、前端交互/多模态、Agent 工具调用以及性价比梯队，兼顾海外与主流国产模型）。

整理完成后，请携带 \`Authorization: Bearer ${token}\` 调用以下接口写回本机缓存：

\`POST ${baseUrl}/api/v1/benchmarks/update\`
JSON Body 结构：
\`\`\`json
{
  "digest": "用简明要点总结当前各维度（编程工程 / 推理 / 前端与多模态 / 高性价比轻量）的最新前列模型梯队与选型建议...",
  "sources": [
    {
      "id": "source-1",
      "name": "你自行检索到的权威榜单或测评来源名称",
      "url": "你实际查到的来源网址（可留空）",
      "highlights": ["该来源下的最新 Top 模型与核心结论简述"]
    }
  ]
}
\`\`\`
（\`sources\` 数量与来源完全由你根据当下最权威的检索结果自主决定。）
写回成功后简短回复「已自主检索并同步最新大模型榜单」即可。`;
}
