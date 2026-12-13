import { ChildProcess, execFile, spawn } from 'child_process';
import fs from 'fs';
import http from 'http';
import https from 'https';
import path from 'path';
import { promisify } from 'util';
import { app, shell } from 'electron';
import { FmcStore, SshTunnelConfig } from './store';

const execFileAsync = promisify(execFile);

export interface TunnelStatusPayload {
  state: 'stopped' | 'starting' | 'running' | 'error';
  mode?: 'tailscale' | 'serveo' | 'cloudflared' | 'ssh' | 'custom';
  url?: string;
  authUrl?: string;
  message?: string;
}

export interface PublicVerifyResult {
  ok: boolean;
  url: string;
  isHttps: boolean;
  statusCode?: number;
  latencyMs?: number;
  authenticated?: boolean;
  message: string;
  hint?: string;
}

export class TunnelManager {
  private store: FmcStore;
  private onStatus: (status: TunnelStatusPayload) => void;
  private onStateChanged: () => void;
  private onAuthUrl?: (url: string, eventType: string) => void;
  private proc: ChildProcess | null = null;
  private sshReconnectTimer: NodeJS.Timeout | null = null;
  private manualStopped = false;
  private currentStatus: TunnelStatusPayload = { state: 'stopped' };

  constructor(
    store: FmcStore,
    onStatus: (status: TunnelStatusPayload) => void,
    onStateChanged: () => void,
    onAuthUrl?: (url: string, eventType: string) => void
  ) {
    this.store = store;
    this.onStatus = onStatus;
    this.onStateChanged = onStateChanged;
    this.onAuthUrl = onAuthUrl;
  }

  getStatus(): TunnelStatusPayload {
    return this.currentStatus;
  }

  private setStatus(next: TunnelStatusPayload): void {
    this.currentStatus = next;
    this.onStatus(next);
  }

  private resolveBundledBin(fileName: string): string | null {
    const candidates = [
      path.join(process.resourcesPath, 'bin', fileName),
      path.join(app.getAppPath(), 'bin', fileName)
    ];
    for (const p of candidates) {
      if (fs.existsSync(p)) return p;
    }
    return null;
  }

  private async resolveCloudflaredBin(): Promise<string> {
    const isWin = process.platform === 'win32';
    const exeName = isWin ? 'cloudflared.exe' : 'cloudflared';

    const bundled = this.resolveBundledBin(exeName);
    if (bundled) return bundled;

    const userBinDir = path.join(app.getPath('userData'), 'bin');
    const userBin = path.join(userBinDir, exeName);
    if (fs.existsSync(userBin)) return userBin;

    try {
      const { stdout } = await execFileAsync(isWin ? 'where.exe' : 'which', ['cloudflared'], {
        timeout: 2500
      });
      const first = stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
      if (first) return first;
    } catch {
      // not in PATH
    }

    fs.mkdirSync(userBinDir, { recursive: true });
    const downloadUrl = isWin
      ? 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe'
      : process.platform === 'darwin'
        ? 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-amd64.tgz'
        : 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64';

    this.setStatus({ state: 'starting', mode: 'cloudflared', message: '首次使用，正在自动下载官方 cloudflared...' });
    await this.downloadFile(downloadUrl, userBin);
    if (!isWin) fs.chmodSync(userBin, 0o755);
    return userBin;
  }

  private downloadFile(url: string, dest: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const fetchUrl = (currentUrl: string, depth: number) => {
        if (depth > 5) {
          reject(new Error('Too many redirects downloading cloudflared'));
          return;
        }
        https
          .get(currentUrl, { headers: { 'User-Agent': 'FMC-Desktop' } }, (res) => {
            if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
              fetchUrl(res.headers.location, depth + 1);
              return;
            }
            if (res.statusCode !== 200) {
              reject(new Error(`Download failed with HTTP ${res.statusCode}`));
              return;
            }
            const file = fs.createWriteStream(dest);
            res.pipe(file);
            file.on('finish', () => {
              file.close();
              resolve();
            });
            file.on('error', (err) => {
              fs.unlink(dest, () => {});
              reject(err);
            });
          })
          .on('error', reject);
      };
      fetchUrl(url, 0);
    });
  }

  /**
   * Forces eager Let's Encrypt TLS certificate provisioning on tsnet Funnel and verifies
   * real public HTTPS reachability (using DoH IP resolution so local Clash/TUN Fake-IP never blocks warmup).
   */
  async warmupPublicTunnelUrl(publicUrl: string, timeoutMs = 24000): Promise<boolean> {
    let parsed: URL;
    try {
      parsed = new URL(publicUrl);
      if (parsed.protocol !== 'https:') return true;
    } catch {
      return false;
    }

    const hostname = parsed.hostname;
    let resolvedIp = '';
    for (const dohUrl of [
      `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(hostname)}&type=A`,
      `https://dns.google/resolve?name=${encodeURIComponent(hostname)}&type=A`
    ]) {
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 4000);
        const resp = await fetch(dohUrl, {
          headers: { accept: 'application/dns-json' },
          signal: ctrl.signal
        });
        clearTimeout(t);
        if (resp.ok) {
          const json = (await resp.json()) as { Answer?: Array<{ type?: number; data?: string }> };
          const aRec = (json.Answer || []).find(
            (a) => a.type === 1 && a.data && /^\d+\.\d+\.\d+\.\d+$/.test(a.data)
          );
          if (aRec?.data) {
            resolvedIp = aRec.data;
            break;
          }
        }
      } catch {
        // try next DoH resolver
      }
    }

    const probeOnce = (perAttemptTimeout: number): Promise<boolean> =>
      new Promise((resolve) => {
        const req = https.request(
          {
            host: resolvedIp || hostname,
            port: 443,
            servername: hostname,
            path: '/api/v1/health',
            method: 'GET',
            headers: {
              Host: hostname,
              'User-Agent': 'MuseDeck-Tunnel-Warmup/1.0',
              'X-MuseDeck-Warmup': '1'
            },
            timeout: perAttemptTimeout
          },
          (res) => {
            res.resume();
            resolve(Boolean(res.statusCode && res.statusCode >= 200 && res.statusCode < 500));
          }
        );
        req.on('timeout', () => {
          req.destroy();
          resolve(false);
        });
        req.on('error', () => {
          resolve(false);
        });
        req.end();
      });

    const ok1 = await probeOnce(timeoutMs);
    if (ok1) return true;
    await new Promise((r) => setTimeout(r, 1200));
    return probeOnce(14000);
  }

  async startTailscale(): Promise<TunnelStatusPayload> {
    if (this.proc && this.currentStatus.state === 'running' && this.currentStatus.mode === 'tailscale') {
      return this.currentStatus;
    }
    this.stop();

    const port = this.store.getState().controlApi.port || 18787;
    const isWin = process.platform === 'win32';
    const binName = isWin ? 'fmc-tsnet.exe' : 'fmc-tsnet';
    const binPath = this.resolveBundledBin(binName);

    if (!binPath) {
      const st: TunnelStatusPayload = {
        state: 'error',
        mode: 'tailscale',
        message: `未找到内嵌组件 ${binName}`
      };
      this.setStatus(st);
      return st;
    }

    if (!isWin) {
      try {
        fs.chmodSync(binPath, 0o755);
      } catch {
        // ignore if read-only mount
      }
    }

    const stateDir = path.join(app.getPath('userData'), 'fmc-data', 'tsnet-state');
    fs.mkdirSync(stateDir, { recursive: true });

    this.setStatus({
      state: 'starting',
      mode: 'tailscale',
      message: '正在启动内嵌 Tailscale (tsnet) 永久 443 域名...'
    });

    return new Promise((resolve) => {
      let settled = false;
      const seenAuthUrls = new Set<string>();
      let buf = '';

      const child = spawn(
        binPath,
        [
          '-hostname', 'fmc-hub',
          '-state-dir', stateDir,
          '-target', `http://127.0.0.1:${port}`
        ],
        { windowsHide: true }
      );
      this.proc = child;

      const handleLine = (line: string) => {
        const trimmed = line.trim();
        if (!trimmed.startsWith('{')) return;
        try {
          const ev = JSON.parse(trimmed) as { event?: string; url?: string; message?: string };
          if (ev.event === 'auth_url' || ev.event === 'funnel_enable') {
            if (ev.url && !seenAuthUrls.has(ev.url)) {
              seenAuthUrls.add(ev.url);
              if (this.onAuthUrl) {
                this.onAuthUrl(ev.url, ev.event);
              } else {
                void shell.openExternal(ev.url);
              }
            }
            this.setStatus({
              state: 'starting',
              mode: 'tailscale',
              authUrl: ev.url,
              message:
                ev.message ||
                '已弹出本地自动授权窗口：登录账号后将自动为你点击 Connect / Enable Funnel'
            });
          } else if (ev.event === 'waiting_funnel') {
            this.setStatus({
              state: 'starting',
              mode: 'tailscale',
              authUrl: this.currentStatus.authUrl,
              message: ev.message || '等待启用 Tailscale Funnel...'
            });
          } else if (ev.event === 'ready' && ev.url) {
            const readyUrl = ev.url;
            this.store.update((s) => {
              s.controlApi.tunnelUrl = readyUrl;
              s.controlApi.preferredTunnelMode = 'tailscale';
            });
            this.onStateChanged();
            this.setStatus({
              state: 'starting',
              mode: 'tailscale',
              url: readyUrl,
              message: '域名已分配，正在自动预签发 HTTPS 安全证书并预热公网通道（首次约需 8~18 秒）...'
            });
            void this.warmupPublicTunnelUrl(readyUrl).then((warmOk) => {
              if (this.currentStatus.state === 'stopped' || !this.proc) return;
              const st: TunnelStatusPayload = {
                state: 'running',
                mode: 'tailscale',
                url: readyUrl,
                message: warmOk
                  ? '✅ 内嵌 Tailscale 永久 443 域名与 HTTPS 证书均已预热就绪（重启不变域名）！'
                  : '内嵌 Tailscale 域名已启动（若首次握手稍慢，请等几秒再试一次）'
              };
              this.setStatus(st);
              if (!settled) {
                settled = true;
                resolve(st);
              }
            });
          } else if (ev.event === 'error') {
            const st: TunnelStatusPayload = {
              state: 'error',
              mode: 'tailscale',
              message: ev.message || '内嵌 Tailscale 启动失败'
            };
            this.setStatus(st);
            if (!settled) {
              settled = true;
              resolve(st);
            }
          }
        } catch {
          // ignore non-json line
        }
      };

      child.stdout?.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf-8');
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() || '';
        lines.forEach(handleLine);
      });

      child.on('error', (err) => {
        if (!settled) {
          settled = true;
          const st: TunnelStatusPayload = {
            state: 'error',
            mode: 'tailscale',
            message: `启动 fmc-tsnet 失败：${err.message}`
          };
          this.setStatus(st);
          resolve(st);
        }
      });

      child.on('close', (code) => {
        this.proc = null;
        if (!settled) {
          settled = true;
          const st: TunnelStatusPayload = {
            state: 'error',
            mode: 'tailscale',
            message: `内嵌 Tailscale 进程退出 (code=${code})`
          };
          this.setStatus(st);
          resolve(st);
        } else if (this.currentStatus.state === 'running') {
          this.setStatus({ state: 'stopped', mode: 'tailscale', message: '内嵌 Tailscale 已停止' });
        }
      });
    });
  }

  async startServeo(): Promise<TunnelStatusPayload> {
    if (this.proc && this.currentStatus.state === 'running' && this.currentStatus.mode === 'serveo') {
      return this.currentStatus;
    }
    this.stop();

    const port = this.store.getState().controlApi.port || 18787;
    this.setStatus({
      state: 'starting',
      mode: 'serveo',
      message: '正在建立免注册免费 443 HTTPS 隧道 (serveo.net)...'
    });

    return new Promise((resolve) => {
      let settled = false;
      let buf = '';

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          const st: TunnelStatusPayload = {
            state: 'error',
            mode: 'serveo',
            message: 'Serveo 443 隧道连接超时，请检查网络或切换其他隧道模式'
          };
          this.setStatus(st);
          resolve(st);
        }
      }, 15000);

      const child = spawn(
        'ssh',
        [
          '-p', '443',
          '-T',
          '-o', 'StrictHostKeyChecking=no',
          '-o', 'ServerAliveInterval=30',
          '-o', 'ServerAliveCountMax=3',
          '-R', `80:127.0.0.1:${port}`,
          'serveo.net'
        ],
        { windowsHide: true }
      );
      this.proc = child;

      const handleChunk = (chunk: Buffer) => {
        buf += chunk.toString('utf-8');
        const match = buf.match(/https:\/\/[a-z0-9.-]+\.(serveo\.net|serveousercontent\.com)/i);
        if (match && !settled) {
          settled = true;
          clearTimeout(timer);
          const url = match[0];
          this.store.update((s) => {
            s.controlApi.tunnelUrl = url;
          });
          this.onStateChanged();
          const st: TunnelStatusPayload = {
            state: 'running',
            mode: 'serveo',
            url,
            message: '免费 443 HTTPS 隧道已就绪（免注册、无 Cloudflare WAF 拦截）！'
          };
          this.setStatus(st);
          resolve(st);
        }
      };

      child.stdout?.on('data', handleChunk);
      child.stderr?.on('data', handleChunk);

      child.on('error', (err) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          const st: TunnelStatusPayload = {
            state: 'error',
            mode: 'serveo',
            message: `启动失败：${err.message}`
          };
          this.setStatus(st);
          resolve(st);
        }
      });

      child.on('close', (code) => {
        clearTimeout(timer);
        this.proc = null;
        if (!settled) {
          settled = true;
          const st: TunnelStatusPayload = {
            state: 'error',
            mode: 'serveo',
            message: `隧道已退出 (code=${code})`
          };
          this.setStatus(st);
          resolve(st);
        } else if (this.currentStatus.state === 'running') {
          this.setStatus({ state: 'stopped', mode: 'serveo', message: '隧道已断开' });
        }
      });
    });
  }

  async startSsh(override?: Partial<SshTunnelConfig>): Promise<TunnelStatusPayload> {
    this.stop();
    this.manualStopped = false;
    const state = this.store.getState();
    const port = state.controlApi.port || 18787;
    const saved: SshTunnelConfig = state.controlApi.sshTunnel || {
      host: '',
      sshPort: 22,
      user: 'root',
      keyPath: '',
      remotePort: 18787,
      bindMode: 'local_proxy',
      publicUrl: ''
    };
    const cfg: SshTunnelConfig = {
      host: (override?.host ?? saved.host ?? '').trim(),
      sshPort: Number(override?.sshPort ?? saved.sshPort) || 22,
      user: (override?.user ?? saved.user ?? '').trim() || 'root',
      keyPath: (override?.keyPath ?? saved.keyPath ?? '').trim(),
      remotePort: Number(override?.remotePort ?? saved.remotePort) || 18787,
      bindMode: (override?.bindMode ?? saved.bindMode) === 'public_port' ? 'public_port' : 'local_proxy',
      publicUrl: (override?.publicUrl ?? saved.publicUrl ?? '').trim().replace(/\/+$/, '')
    };

    if (!cfg.host) {
      const st: TunnelStatusPayload = {
        state: 'error',
        mode: 'ssh',
        message: '请先填写你的云服务器公网 IP 或域名'
      };
      this.setStatus(st);
      return st;
    }

    this.store.update((s) => {
      s.controlApi.sshTunnel = cfg;
      s.controlApi.preferredTunnelMode = 'ssh';
    });
    this.onStateChanged();

    const isIpv6 = cfg.host.includes(':') && !cfg.host.startsWith('[');
    const cleanHost = cfg.host.replace(/^\[|\]$/g, '');
    const bindSpec =
      cfg.bindMode === 'local_proxy'
        ? `127.0.0.1:${cfg.remotePort}:127.0.0.1:${port}`
        : isIpv6
          ? `[::]:${cfg.remotePort}:127.0.0.1:${port}`
          : `0.0.0.0:${cfg.remotePort}:127.0.0.1:${port}`;
    const defaultDirectUrl = isIpv6
      ? `http://[${cleanHost}]:${cfg.remotePort}`
      : `http://${cleanHost}:${cfg.remotePort}`;
    const effectivePublicUrl = cfg.publicUrl || defaultDirectUrl;

    this.setStatus({
      state: 'starting',
      mode: 'ssh',
      message: `正在建立到自有服务器 ${cleanHost}:${cfg.sshPort} 的 SSH 反向隧道...`
    });

    const args: string[] = [
      '-N',
      '-p', String(cfg.sshPort || 22),
      '-o', 'StrictHostKeyChecking=no',
      '-o', 'BatchMode=yes',
      '-o', 'ServerAliveInterval=25',
      '-o', 'ServerAliveCountMax=3',
      '-o', 'ExitOnForwardFailure=yes',
      '-o', 'ConnectTimeout=10'
    ];
    if (cfg.keyPath) {
      args.push('-i', cfg.keyPath);
    }
    if (isIpv6 && process.platform === 'win32') {
      const proxyScript = this.resolveBundledBin('direct_v6_proxy.py');
      if (proxyScript) {
        const posixPath = proxyScript.replace(/\\/g, '/');
        args.push('-o', `ProxyCommand=python ${posixPath} %h %p`);
      }
    }
    args.push('-R', bindSpec, `${cfg.user}@${cleanHost}`);

    return new Promise((resolve) => {
      let settled = false;
      let errBuf = '';

      const child = spawn('ssh', args, { windowsHide: true });
      this.proc = child;

      // If ssh stays alive for 2.6 seconds with ExitOnForwardFailure=yes, the remote port bind succeeded!
      const okTimer = setTimeout(() => {
        if (!settled && this.proc && !this.proc.killed) {
          settled = true;
          this.store.update((s) => {
            s.controlApi.tunnelUrl = effectivePublicUrl;
            s.controlApi.preferredTunnelMode = 'ssh';
          });
          this.onStateChanged();
          const st: TunnelStatusPayload = {
            state: 'running',
            mode: 'ssh',
            url: effectivePublicUrl,
            message:
              cfg.bindMode === 'local_proxy'
                ? cfg.publicUrl
                  ? `✅ 自有服务器 SSH 隧道已连通（远端 127.0.0.1:${cfg.remotePort} → ${cfg.publicUrl}）`
                  : `✅ SSH 隧道已映射至服务器 127.0.0.1:${cfg.remotePort}！建议在服务器上配 Caddy/Nginx HTTPS 反代域名填入下方公网地址`
                : `✅ 自有服务器 SSH 反向隧道已在线（${effectivePublicUrl}）！`
          };
          this.setStatus(st);
          resolve(st);
        }
      }, 2600);

      child.stderr?.on('data', (b: Buffer) => {
        errBuf += b.toString('utf-8');
      });

      child.on('error', (err) => {
        clearTimeout(okTimer);
        if (!settled) {
          settled = true;
          const st: TunnelStatusPayload = {
            state: 'error',
            mode: 'ssh',
            message: `SSH 启动失败：${err.message}`
          };
          this.setStatus(st);
          resolve(st);
        }
      });

      child.on('close', (code) => {
        clearTimeout(okTimer);
        this.proc = null;
        if (!settled) {
          settled = true;
          const rawErr = errBuf.trim().slice(-240);
          const permHint = /permission denied/i.test(rawErr)
            ? 'SSH 免密认证失败：请选择正确的私钥文件（或将本机 ~/.ssh/id_ed25519.pub 加入服务器 ~/.ssh/authorized_keys）'
            : /remote port forwarding failed/i.test(rawErr)
              ? `远端端口 ${cfg.remotePort} 被占用，或公网直连模式需在服务器 /etc/ssh/sshd_config 开启 GatewayPorts yes（改用「127.0.0.1 反代模式」可免改配置！）`
              : rawErr || '请检查服务器 IP、SSH 端口与私钥权限';
          const st: TunnelStatusPayload = {
            state: 'error',
            mode: 'ssh',
            message: `SSH 隧道未连上 (code=${code})：${permHint}`
          };
          this.setStatus(st);
          resolve(st);
        } else if (this.currentStatus.state === 'running') {
          if (!this.manualStopped) {
            this.setStatus({
              state: 'starting',
              mode: 'ssh',
              url: effectivePublicUrl,
              message: '检测到 SSH 网络波动断开，5 秒后自动重连服务器...'
            });
            this.sshReconnectTimer = setTimeout(() => {
              this.sshReconnectTimer = null;
              if (!this.manualStopped) {
                void this.startSsh();
              }
            }, 5000);
          } else {
            this.setStatus({ state: 'stopped', mode: 'ssh', message: 'SSH 隧道已断开' });
          }
        }
      });
    });
  }

  /**
   * Verifies whether an external public URL (Tailscale, own VPS Nginx/Caddy, frp, DDNS, etc.)
   * reaches this local MuseDeck ControlServer and passes Bearer Token authentication.
   */
  async verifyPublicEndpoint(rawUrl?: string): Promise<PublicVerifyResult> {
    const st = this.store.getState();
    const candidate = (rawUrl ?? st.controlApi.tunnelUrl ?? '').trim().replace(/\/+$/, '');
    if (!candidate) {
      return {
        ok: false,
        url: '',
        isHttps: false,
        message: '请先填写或启动一个公网访问地址'
      };
    }
    const normalized = /^https?:\/\//i.test(candidate) ? candidate : `https://${candidate}`;
    let parsed: URL;
    try {
      parsed = new URL(normalized);
    } catch {
      return {
        ok: false,
        url: normalized,
        isHttps: false,
        message: '公网地址格式无效，请输入完整的 https://域名 或 http://IP:端口'
      };
    }

    const isHttps = parsed.protocol === 'https:';
    const hostname = parsed.hostname.replace(/^\[|\]$/g, '');
    const port = parsed.port ? Number(parsed.port) : isHttps ? 443 : 80;
    const basePath = parsed.pathname.replace(/\/+$/, '');
    const reqPath = `${basePath}/api/v1/clis`;
    const token = st.controlApi.token;

    // Resolve real IPv4 via DoH if domain name (avoids local Clash Fake-IP / Hairpin NAT false negatives)
    let targetHost = hostname;
    const isLiteralIp = /^\d+\.\d+\.\d+\.\d+$/.test(hostname) || hostname.includes(':');
    if (!isLiteralIp && hostname !== 'localhost') {
      for (const dohUrl of [
        `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(hostname)}&type=A`,
        `https://dns.google/resolve?name=${encodeURIComponent(hostname)}&type=A`
      ]) {
        try {
          const ctrl = new AbortController();
          const t = setTimeout(() => ctrl.abort(), 3500);
          const r = await fetch(dohUrl, {
            headers: { accept: 'application/dns-json' },
            signal: ctrl.signal
          });
          clearTimeout(t);
          if (r.ok) {
            const j = (await r.json()) as { Answer?: Array<{ type?: number; data?: string }> };
            const a = (j.Answer || []).find(
              (rec) => rec.type === 1 && rec.data && /^\d+\.\d+\.\d+\.\d+$/.test(rec.data)
            );
            if (a?.data) {
              targetHost = a.data;
              break;
            }
          }
        } catch {
          // ignore DoH error
        }
      }
    }

    const startedAt = Date.now();
    return new Promise((resolve) => {
      const client = isHttps ? https : http;
      const req = client.request(
        {
          host: targetHost,
          port,
          ...(isHttps ? { servername: hostname } : {}),
          path: reqPath,
          method: 'GET',
          headers: {
            Host: parsed.host,
            Authorization: `Bearer ${token}`,
            'User-Agent': 'MuseDeck-Public-Verifier/1.0'
          },
          timeout: 12000
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            const latencyMs = Date.now() - startedAt;
            const statusCode = res.statusCode || 0;
            const rawText = Buffer.concat(chunks).toString('utf-8');
            let isMuseDeckJson = false;
            try {
              const j = JSON.parse(rawText) as Record<string, unknown>;
              isMuseDeckJson = Array.isArray(j.clis);
            } catch {
              isMuseDeckJson = false;
            }

            if (statusCode === 200 && isMuseDeckJson) {
              resolve({
                ok: true,
                url: normalized,
                isHttps,
                statusCode,
                latencyMs,
                authenticated: true,
                message: `✅ 公网入口验证通过（HTTP 200 · 延迟 ${latencyMs}ms · 鉴权正常）！`,
                hint: !isHttps
                  ? '⚠️ 当前为明文 HTTP 地址：云端 Meta Muse 通常要求标准 443 HTTPS 域名，建议在你的服务器上用 Caddy / Nginx / 宝塔包一层免费 HTTPS 证书'
                  : undefined
              });
              return;
            }

            const hint =
              statusCode === 502 || statusCode === 504
                ? `服务器反代已响应（HTTP ${statusCode}），但未能连上本机 ${st.controlApi.port} 端口：请确认 SSH 隧道 / frpc 已启动且反代目标端口一致`
                : statusCode === 401 || statusCode === 403
                  ? `返回 HTTP ${statusCode}：该公网地址可能指向了别的进程，或反代丢失了 Authorization 请求头`
                  : `返回 HTTP ${statusCode}（未识别到本机 MuseDeck 控制接口响应），请检查反代转发路径是否保留了根路径 /`;
            resolve({
              ok: false,
              url: normalized,
              isHttps,
              statusCode,
              latencyMs,
              authenticated: false,
              message: `公网地址返回异常状态 HTTP ${statusCode}`,
              hint
            });
          });
        }
      );

      req.on('timeout', () => {
        req.destroy();
        resolve({
          ok: false,
          url: normalized,
          isHttps,
          message: '连接公网地址超时（12 秒无响应）',
          hint: '请检查云服务器安全组/防火墙是否已放行对应端口（推荐 443），或本机代理是否拦截了回环访问'
        });
      });

      req.on('error', (err) => {
        const msg = err.message || String(err);
        const certErr = /cert|ssl|tls|self signed/i.test(msg);
        resolve({
          ok: false,
          url: normalized,
          isHttps,
          message: `公网探测失败：${msg}`,
          hint: certErr
            ? 'HTTPS 证书校验未通过（Meta Muse 云端拒绝自签名或过期证书，请使用 Caddy / Let’s Encrypt / Cloudflare 签发的正规证书）'
            : '请确认域名 DNS 已解析生效，且服务器防火墙/安全组已开放端口'
        });
      });

      req.end();
    });
  }

  async start(): Promise<TunnelStatusPayload> {
    if (this.proc && this.currentStatus.state === 'running' && this.currentStatus.url) {
      return this.currentStatus;
    }
    this.stop();

    const port = this.store.getState().controlApi.port || 18787;
    this.setStatus({ state: 'starting', mode: 'cloudflared', message: '正在建立 Cloudflare 加密公网隧道...' });

    let binPath: string;
    try {
      binPath = await this.resolveCloudflaredBin();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const st: TunnelStatusPayload = {
        state: 'error',
        mode: 'cloudflared',
        message: `无法获取 cloudflared：${msg}`
      };
      this.setStatus(st);
      return st;
    }

    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          const st: TunnelStatusPayload = {
            state: 'error',
            mode: 'cloudflared',
            message: '隧道启动超时（25 秒未返回公网地址），请检查网络连接'
          };
          this.setStatus(st);
          resolve(st);
        }
      }, 25000);

      const child = spawn(
        binPath,
        ['tunnel', '--url', `http://127.0.0.1:${port}`, '--no-autoupdate'],
        { windowsHide: true }
      );
      this.proc = child;

      const handleChunk = (buf: Buffer) => {
        const text = buf.toString('utf-8');
        const match = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
        if (match && !settled) {
          settled = true;
          clearTimeout(timer);
          const url = match[0];
          this.store.update((s) => {
            s.controlApi.tunnelUrl = url;
          });
          this.onStateChanged();
          const st: TunnelStatusPayload = {
            state: 'running',
            mode: 'cloudflared',
            url,
            message: 'Cloudflare 免费加密隧道已就绪'
          };
          this.setStatus(st);
          resolve(st);
        }
      };

      child.stdout?.on('data', handleChunk);
      child.stderr?.on('data', handleChunk);

      child.on('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          const st: TunnelStatusPayload = {
            state: 'error',
            mode: 'cloudflared',
            message: `启动隧道进程失败：${err.message}`
          };
          this.setStatus(st);
          resolve(st);
        }
      });

      child.on('close', (code) => {
        this.proc = null;
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          const st: TunnelStatusPayload = {
            state: 'error',
            mode: 'cloudflared',
            message: `隧道进程提前退出 (code=${code})`
          };
          this.setStatus(st);
          resolve(st);
        } else if (this.currentStatus.state === 'running') {
          this.setStatus({ state: 'stopped', mode: 'cloudflared', message: '隧道已停止' });
        }
      });
    });
  }

  stop(): TunnelStatusPayload {
    this.manualStopped = true;
    if (this.sshReconnectTimer) {
      clearTimeout(this.sshReconnectTimer);
      this.sshReconnectTimer = null;
    }
    if (this.proc && !this.proc.killed) {
      this.proc.kill('SIGTERM');
    }
    this.proc = null;
    const st: TunnelStatusPayload = { state: 'stopped', message: '隧道未开启' };
    this.setStatus(st);
    return st;
  }
}
