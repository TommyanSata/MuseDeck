import { execFile } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import { app } from 'electron';

const execFileAsync = promisify(execFile);

export interface GitCheckpointRecord {
  taskId: string;
  projectId: string;
  agentId: string;
  model?: string;
  cwd: string;
  baseRef: string;
  endRef?: string;
  promptSummary: string;
  fileCount: number;
  insertions: number;
  deletions: number;
  revertedAt?: string;
  createdAt: string;
}

export interface ParsedDiffLine {
  type: 'context' | 'add' | 'del' | 'hunk' | 'meta';
  oldLine?: number;
  newLine?: number;
  text: string;
}

export interface ParsedDiffFile {
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  additions: number;
  deletions: number;
  lines: ParsedDiffLine[];
}

export function parseUnifiedDiff(raw: string): ParsedDiffFile[] {
  const files: ParsedDiffFile[] = [];
  if (!raw || !raw.trim()) return files;

  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  let cur: ParsedDiffFile | null = null;
  let oldLn = 0;
  let newLn = 0;

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      const m = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
      const filePath = m ? m[2] : line.slice('diff --git '.length).trim();
      cur = { path: filePath, status: 'modified', additions: 0, deletions: 0, lines: [] };
      files.push(cur);
      continue;
    }
    if (!cur) continue;

    if (line.startsWith('new file mode')) {
      cur.status = 'added';
      continue;
    }
    if (line.startsWith('deleted file mode')) {
      cur.status = 'deleted';
      continue;
    }
    if (line.startsWith('rename to ')) {
      cur.status = 'renamed';
      cur.path = line.slice('rename to '.length).trim();
      continue;
    }
    if (
      line.startsWith('index ') ||
      line.startsWith('--- ') ||
      line.startsWith('+++ ') ||
      line.startsWith('old mode') ||
      line.startsWith('new mode') ||
      line.startsWith('similarity index') ||
      line.startsWith('rename from')
    ) {
      continue;
    }
    if (line.startsWith('Binary files ')) {
      cur.lines.push({ type: 'meta', text: line });
      continue;
    }
    if (line.startsWith('@@ ')) {
      const hm = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (hm) {
        oldLn = Number.parseInt(hm[1], 10);
        newLn = Number.parseInt(hm[2], 10);
      }
      cur.lines.push({ type: 'hunk', text: line });
      continue;
    }
    if (line.startsWith('+')) {
      cur.additions += 1;
      cur.lines.push({ type: 'add', newLine: newLn++, text: line.slice(1) });
    } else if (line.startsWith('-')) {
      cur.deletions += 1;
      cur.lines.push({ type: 'del', oldLine: oldLn++, text: line.slice(1) });
    } else if (line.startsWith(' ')) {
      cur.lines.push({ type: 'context', oldLine: oldLn++, newLine: newLn++, text: line.slice(1) });
    } else if (line.startsWith('\\ No newline')) {
      cur.lines.push({ type: 'meta', text: line });
    }
  }

  return files;
}

/**
 * Inspired by T3 Code's CheckpointStore:
 * Captures pre-turn and post-turn workspace snapshots into hidden Git refs (`refs/musedeck/checkpoints/*`)
 * using a temporary GIT_INDEX_FILE so the user's real branch, HEAD, and git staging index are NEVER touched!
 */
export class CheckpointManager {
  private readonly storePath: string;
  private records: GitCheckpointRecord[] = [];

  constructor(dataDir?: string) {
    let dir = dataDir || '';
    if (!dir) {
      try {
        dir = path.join(app.getPath('userData'), 'fmc-data');
      } catch {
        dir = path.join(os.tmpdir(), 'musedeck-checkpoints');
      }
    }
    fs.mkdirSync(dir, { recursive: true });
    this.storePath = path.join(dir, 'checkpoints.json');
    this.load();
  }

  private load(): void {
    try {
      if (fs.existsSync(this.storePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.storePath, 'utf-8'));
        if (Array.isArray(parsed)) this.records = parsed;
      }
    } catch {
      this.records = [];
    }
  }

  private save(): void {
    try {
      fs.writeFileSync(this.storePath, JSON.stringify(this.records.slice(0, 200), null, 2), 'utf-8');
    } catch {
      // ignore
    }
  }

  private async git(
    cwd: string,
    args: string[],
    extraEnv?: NodeJS.ProcessEnv,
    timeout = 12_000
  ): Promise<string> {
    const { stdout } = await execFileAsync('git', args, {
      cwd,
      env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
      timeout,
      maxBuffer: 16 * 1024 * 1024
    });
    return stdout;
  }

  private async isGitRepo(cwd: string): Promise<boolean> {
    if (!cwd || !fs.existsSync(cwd)) return false;
    try {
      const out = await this.git(cwd, ['rev-parse', '--is-inside-work-tree'], undefined, 4000);
      return out.trim() === 'true';
    } catch {
      return false;
    }
  }

  /**
   * Snapshots the current working tree (tracked + untracked non-ignored files, excluding .musedeck/.fmc-worktrees)
   * into a hidden Git ref without modifying HEAD or the user's real index!
   */
  private async writeHiddenSnapshot(cwd: string, refSuffix: string, message: string): Promise<string | null> {
    if (!(await this.isGitRepo(cwd))) return null;
    const tmpIdx = path.join(os.tmpdir(), `fmc-git-idx-${crypto.randomBytes(6).toString('hex')}`);
    const idxEnv: NodeJS.ProcessEnv = {
      GIT_INDEX_FILE: tmpIdx,
      GIT_AUTHOR_NAME: 'MuseDeck Checkpoint',
      GIT_AUTHOR_EMAIL: 'checkpoint@musedeck.local',
      GIT_COMMITTER_NAME: 'MuseDeck Checkpoint',
      GIT_COMMITTER_EMAIL: 'checkpoint@musedeck.local'
    };

    try {
      // Check if HEAD exists
      let headSha = '';
      try {
        headSha = (await this.git(cwd, ['rev-parse', '--verify', 'HEAD'], undefined, 4000)).trim();
      } catch {
        headSha = '';
      }

      if (headSha) {
        await this.git(cwd, ['read-tree', headSha], idxEnv, 6000);
      }

      // Stage all working-tree files into the TEMP index only (respecting .gitignore)
      await this.git(
        cwd,
        ['add', '-A', '--', '.', ':!.musedeck', ':!.fmc-worktrees'],
        idxEnv,
        10_000
      );

      const treeSha = (await this.git(cwd, ['write-tree'], idxEnv, 6000)).trim();
      const commitArgs = headSha
        ? ['commit-tree', treeSha, '-p', headSha, '-m', message]
        : ['commit-tree', treeSha, '-m', message];
      const commitSha = (await this.git(cwd, commitArgs, idxEnv, 6000)).trim();

      const fullRef = `refs/musedeck/checkpoints/${refSuffix}`;
      await this.git(cwd, ['update-ref', fullRef, commitSha], undefined, 4000);
      return fullRef;
    } catch {
      return null;
    } finally {
      try {
        if (fs.existsSync(tmpIdx)) fs.unlinkSync(tmpIdx);
      } catch {
        // ignore
      }
    }
  }

  async capturePreTurn(params: {
    taskId: string;
    projectId: string;
    agentId: string;
    model?: string;
    cwd: string;
    promptSummary: string;
  }): Promise<GitCheckpointRecord | null> {
    const safeId = params.taskId.replace(/[^a-zA-Z0-9_-]/g, '');
    const baseRef = await this.writeHiddenSnapshot(
      params.cwd,
      `${safeId}-pre`,
      `MuseDeck pre-turn checkpoint (${params.agentId})`
    );
    if (!baseRef) return null;

    const rec: GitCheckpointRecord = {
      taskId: params.taskId,
      projectId: params.projectId,
      agentId: params.agentId,
      model: params.model,
      cwd: params.cwd,
      baseRef,
      promptSummary: (params.promptSummary || '').replace(/\s+/g, ' ').slice(0, 120),
      fileCount: 0,
      insertions: 0,
      deletions: 0,
      createdAt: new Date().toISOString()
    };
    this.records = [rec, ...this.records.filter((r) => r.taskId !== params.taskId)].slice(0, 200);
    this.save();
    return rec;
  }

  async capturePostTurn(taskId: string): Promise<GitCheckpointRecord | null> {
    const rec = this.records.find((r) => r.taskId === taskId);
    if (!rec) return null;
    const safeId = taskId.replace(/[^a-zA-Z0-9_-]/g, '');
    const endRef = await this.writeHiddenSnapshot(
      rec.cwd,
      `${safeId}-post`,
      `MuseDeck post-turn checkpoint (${rec.agentId})`
    );
    if (!endRef) return rec;
    rec.endRef = endRef;

    try {
      const numstat = await this.git(rec.cwd, ['diff', '--numstat', rec.baseRef, endRef], undefined, 8000);
      let files = 0;
      let ins = 0;
      let del = 0;
      for (const line of numstat.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const parts = line.split('\t');
        if (parts.length < 3) continue;
        files += 1;
        const a = Number.parseInt(parts[0], 10);
        const d = Number.parseInt(parts[1], 10);
        if (Number.isFinite(a)) ins += a;
        if (Number.isFinite(d)) del += d;
      }
      rec.fileCount = files;
      rec.insertions = ins;
      rec.deletions = del;
    } catch {
      // ignore stat failure
    }
    this.save();
    return rec;
  }

  listCheckpoints(filter?: { projectId?: string; agentId?: string }): GitCheckpointRecord[] {
    return this.records.filter((r) => {
      if (filter?.projectId && r.projectId !== filter.projectId) return false;
      if (filter?.agentId && r.agentId !== filter.agentId) return false;
      return true;
    });
  }

  async getDiff(params: {
    cwd?: string;
    mode: 'turn' | 'uncommitted' | 'branch';
    taskId?: string;
  }): Promise<{ ok: boolean; files: ParsedDiffFile[]; summary: string; checkpoint?: GitCheckpointRecord; error?: string }> {
    const rec = params.taskId ? this.records.find((r) => r.taskId === params.taskId) : undefined;
    const cwd = rec?.cwd || params.cwd || '';
    if (!(await this.isGitRepo(cwd))) {
      return { ok: false, files: [], summary: '', error: '当前项目目录不是 Git 仓库' };
    }

    try {
      let raw = '';
      if (params.mode === 'turn') {
        if (!rec || !rec.baseRef || !rec.endRef) {
          return { ok: true, files: [], summary: '该回合尚未产生 Git 快照差异', checkpoint: rec };
        }
        raw = await this.git(cwd, ['diff', '-U3', '--no-color', rec.baseRef, rec.endRef]);
      } else if (params.mode === 'uncommitted') {
        // Snapshot current working tree transiently so untracked files also show cleanly in diff!
        const liveRef = await this.writeHiddenSnapshot(cwd, `live-preview`, 'MuseDeck live preview');
        let headExists = false;
        try {
          await this.git(cwd, ['rev-parse', '--verify', 'HEAD'], undefined, 4000);
          headExists = true;
        } catch {
          headExists = false;
        }
        if (liveRef && headExists) {
          raw = await this.git(cwd, ['diff', '-U3', '--no-color', 'HEAD', liveRef]);
        } else {
          raw = await this.git(cwd, ['diff', '-U3', '--no-color']);
        }
      } else {
        // branch comparison against merge-base with main/master or HEAD~1
        let baseCommit = '';
        for (const cand of ['origin/main', 'main', 'origin/master', 'master', 'HEAD~1']) {
          try {
            const mb = (await this.git(cwd, ['merge-base', cand, 'HEAD'], undefined, 4000)).trim();
            if (mb) {
              baseCommit = mb;
              break;
            }
          } catch {
            // try next
          }
        }
        if (baseCommit) {
          raw = await this.git(cwd, ['diff', '-U3', '--no-color', baseCommit, 'HEAD']);
        }
      }

      const files = parseUnifiedDiff(raw.slice(0, 600_000));
      const totalAdd = files.reduce((s, f) => s + f.additions, 0);
      const totalDel = files.reduce((s, f) => s + f.deletions, 0);
      return {
        ok: true,
        files,
        summary: files.length > 0 ? `${files.length} 个文件 (+${totalAdd} / -${totalDel})` : '无代码差异',
        checkpoint: rec
      };
    } catch (err) {
      return {
        ok: false,
        files: [],
        summary: '',
        error: err instanceof Error ? err.message : String(err)
      };
    }
  }

  /**
   * Reverts working tree changes introduced by a specific turn back to its pre-turn hidden ref snapshot.
   * Captures a safety backup snapshot first (`*-before-revert`) so the user can never lose work!
   */
  async revertCheckpoint(taskId: string): Promise<{ ok: boolean; message: string; checkpoint?: GitCheckpointRecord }> {
    const rec = this.records.find((r) => r.taskId === taskId);
    if (!rec) return { ok: false, message: '未找到该回合快照记录' };
    if (!(await this.isGitRepo(rec.cwd))) {
      return { ok: false, message: '目录不再是有效 Git 仓库' };
    }

    const safeId = taskId.replace(/[^a-zA-Z0-9_-]/g, '');
    await this.writeHiddenSnapshot(
      rec.cwd,
      `${safeId}-before-revert-${Date.now().toString(36)}`,
      `MuseDeck safety backup before reverting ${taskId}`
    );

    try {
      // Remove files newly added in this turn (present in endRef but absent in baseRef)
      if (rec.endRef) {
        const addedOut = await this.git(
          rec.cwd,
          ['diff', '--name-only', '--diff-filter=A', rec.baseRef, rec.endRef],
          undefined,
          6000
        );
        for (const rel of addedOut.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
          const abs = path.join(rec.cwd, rel);
          if (fs.existsSync(abs)) {
            fs.unlinkSync(abs);
          }
        }
      }

      // Restore all files modified or deleted during this turn back to baseRef without moving HEAD!
      const changedOut = rec.endRef
        ? await this.git(
            rec.cwd,
            ['diff', '--name-only', '--diff-filter=MRDT', rec.baseRef, rec.endRef],
            undefined,
            6000
          )
        : '';
      const toRestore = changedOut.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      if (toRestore.length > 0) {
        await this.git(rec.cwd, ['checkout', rec.baseRef, '--', ...toRestore], undefined, 10_000);
      } else if (!rec.endRef) {
        await this.git(rec.cwd, ['checkout', rec.baseRef, '--', '.'], undefined, 10_000);
      }

      rec.revertedAt = new Date().toISOString();
      this.save();
      return {
        ok: true,
        message: `已安全回退本轮改动至快照 ${rec.baseRef}（原现场已自动保留备份快照）`,
        checkpoint: rec
      };
    } catch (err) {
      return {
        ok: false,
        message: `回退快照失败：${err instanceof Error ? err.message : String(err)}`
      };
    }
  }
}
