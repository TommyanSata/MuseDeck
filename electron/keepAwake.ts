import fs from 'fs';
import os from 'os';
import { app, powerSaveBlocker } from 'electron';

export interface SystemHealthStatus {
  keepAwakeActive: boolean;
  keepAwakeReason: string;
  activeTasks: number;
  lowMemory: boolean;
  lowDisk: boolean;
  freeMemMb: number;
  totalMemMb: number;
  freeDiskGb: number;
  warningText: string;
  checkedAt: string;
}

const RELEASE_GRACE_MS = 60_000;
const POLL_INTERVAL_MS = 30_000;

/**
 * Inspired by T3 Code's KeepAwake & HostPowerMonitor:
 * - Prevents Windows/macOS suspension via Electron powerSaveBlocker while CLI tasks run (with 60s grace)
 *   or while remote public tunnel guard is active so mobile/Muse callbacks never die on sleep.
 * - Monitors host memory & disk pressure so the sidebar surfaces actionable warnings early.
 */
export class KeepAwakeManager {
  private blockerId: number | null = null;
  private activeTasks = 0;
  private inGrace = false;
  private graceTimer: NodeJS.Timeout | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private tunnelRunning = false;
  private keepAwakeOnTunnel = true;
  private lastSig = '';
  private status: SystemHealthStatus;
  private readonly onChange?: (status: SystemHealthStatus) => void;
  private readonly probeDir: string;

  constructor(opts?: {
    keepAwakeOnTunnel?: boolean;
    probeDir?: string;
    onChange?: (status: SystemHealthStatus) => void;
  }) {
    this.keepAwakeOnTunnel = opts?.keepAwakeOnTunnel !== false;
    this.onChange = opts?.onChange;
    let dir = opts?.probeDir || '';
    if (!dir) {
      try {
        dir = app?.getPath?.('userData') || process.cwd();
      } catch {
        dir = process.cwd();
      }
    }
    this.probeDir = dir;
    this.status = this.computeStatus();
  }

  start(): void {
    this.stop();
    this.reconcileBlocker();
    this.pollHealth();
    this.pollTimer = setInterval(() => this.pollHealth(), POLL_INTERVAL_MS);
  }

  getStatus(): SystemHealthStatus {
    return { ...this.status };
  }

  setKeepAwakeOnTunnel(enabled: boolean): void {
    this.keepAwakeOnTunnel = enabled;
    this.reconcileBlocker();
    this.pollHealth();
  }

  setTunnelRunning(running: boolean): void {
    if (this.tunnelRunning === running) return;
    this.tunnelRunning = running;
    this.reconcileBlocker();
    this.pollHealth();
  }

  setActiveTaskCount(count: number): void {
    const next = Math.max(0, count);
    const prev = this.activeTasks;
    this.activeTasks = next;

    if (next > 0) {
      this.inGrace = false;
      if (this.graceTimer) {
        clearTimeout(this.graceTimer);
        this.graceTimer = null;
      }
    } else if (prev > 0 && next === 0) {
      // Bridge gaps between back-to-back runs so the machine does not sleep mid-queue
      this.inGrace = true;
      if (this.graceTimer) clearTimeout(this.graceTimer);
      this.graceTimer = setTimeout(() => {
        this.graceTimer = null;
        this.inGrace = false;
        this.reconcileBlocker();
        this.pollHealth();
      }, RELEASE_GRACE_MS);
    }

    this.reconcileBlocker();
    this.pollHealth();
  }

  private getBlockerReason(): string {
    if (this.activeTasks > 0) return `执行中任务 (${this.activeTasks}) · 防休眠`;
    if (this.inGrace) return '任务队列衔接宽限期 · 防休眠';
    if (this.keepAwakeOnTunnel && this.tunnelRunning) return '公网/手机值守在线 · 防休眠';
    return '';
  }

  private reconcileBlocker(): void {
    const shouldHold = Boolean(this.getBlockerReason());
    try {
      if (shouldHold && this.blockerId === null) {
        if (powerSaveBlocker && typeof powerSaveBlocker.start === 'function') {
          this.blockerId = powerSaveBlocker.start('prevent-app-suspension');
        }
      } else if (!shouldHold && this.blockerId !== null) {
        if (
          powerSaveBlocker &&
          typeof powerSaveBlocker.isStarted === 'function' &&
          powerSaveBlocker.isStarted(this.blockerId)
        ) {
          powerSaveBlocker.stop(this.blockerId);
        }
        this.blockerId = null;
      }
    } catch {
      // Non-Electron test environment fallback
      this.blockerId = shouldHold ? 1 : null;
    }
  }

  private computeStatus(): SystemHealthStatus {
    const totalMemMb = Math.round(os.totalmem() / (1024 * 1024));
    const freeMemMb = Math.round(os.freemem() / (1024 * 1024));
    const lowMemory = freeMemMb < 900 || (totalMemMb > 0 && freeMemMb / totalMemMb < 0.06);

    let freeDiskGb = -1;
    let lowDisk = false;
    try {
      const statfs = (fs as unknown as { statfsSync?: (p: string) => { bavail: number; bsize: number } })
        .statfsSync;
      if (typeof statfs === 'function') {
        const st = statfs(this.probeDir);
        const freeBytes = Number(st.bavail) * Number(st.bsize);
        freeDiskGb = Math.round((freeBytes / (1024 ** 3)) * 10) / 10;
        lowDisk = freeDiskGb >= 0 && freeDiskGb < 2.0;
      }
    } catch {
      // ignore on unsupported FS
    }

    const reason = this.getBlockerReason();
    const warnings: string[] = [];
    if (lowMemory) warnings.push(`可用内存偏低 (${freeMemMb} MB)`);
    if (lowDisk) warnings.push(`磁盘剩余空间不足 (${freeDiskGb} GB)`);

    return {
      keepAwakeActive: Boolean(reason),
      keepAwakeReason: reason,
      activeTasks: this.activeTasks,
      lowMemory,
      lowDisk,
      freeMemMb,
      totalMemMb,
      freeDiskGb,
      warningText: warnings.join(' · '),
      checkedAt: new Date().toISOString()
    };
  }

  pollHealth(): SystemHealthStatus {
    const next = this.computeStatus();
    this.status = next;
    const sig = `${next.keepAwakeActive}|${next.keepAwakeReason}|${next.lowMemory}|${next.lowDisk}|${next.activeTasks}`;
    if (sig !== this.lastSig) {
      this.lastSig = sig;
      this.onChange?.(next);
    }
    return next;
  }

  stop(): void {
    if (this.graceTimer) {
      clearTimeout(this.graceTimer);
      this.graceTimer = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.inGrace = false;
    try {
      if (
        this.blockerId !== null &&
        powerSaveBlocker &&
        typeof powerSaveBlocker.isStarted === 'function' &&
        powerSaveBlocker.isStarted(this.blockerId)
      ) {
        powerSaveBlocker.stop(this.blockerId);
      }
    } catch {
      // ignore
    }
    this.blockerId = null;
  }
}
