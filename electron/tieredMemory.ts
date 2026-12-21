import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export type MemoryLayer = 'project' | 'role' | 'global';
export type MemoryEntryStatus = 'active' | 'proposed' | 'dismissed';

export interface TieredMemoryEntry {
  id: string;
  layer: MemoryLayer;
  status: MemoryEntryStatus;
  projectId?: string;
  memberId?: string;
  title: string;
  content: string;
  source: 'user' | 'muse' | 'cli';
  /** Snapshot for one-click Undo on direct project-layer writes */
  previousContent?: string;
  previousExisted?: boolean;
  createdAt: string;
  updatedAt: string;
}

interface TieredMemoryDiskState {
  entries: TieredMemoryEntry[];
}

const MAX_ENTRIES = 400;

/**
 * Kettu-inspired 3-layer memory engine merged with MuseDeck's Project Brain:
 * - Priority: project > role > global
 * - `project` layer: direct writes allowed with one-click Undo snapshot
 * - `role` layer: scoped to a specific CLI employee/department role
 * - `global` layer: Agent/Muse writes enter `proposed` status and require boss approval ("Remember" / "Skip")
 */
export class TieredMemoryStore {
  private readonly filePath: string;
  private entries: TieredMemoryEntry[] = [];

  constructor(
    userDataDir: string,
    private readonly onChanged?: (entries: TieredMemoryEntry[]) => void
  ) {
    this.filePath = path.join(userDataDir, 'tiered-memory.json');
    this.load();
  }

  private load(): void {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<TieredMemoryDiskState>;
        if (Array.isArray(raw.entries)) {
          this.entries = raw.entries.slice(-MAX_ENTRIES);
        }
      }
    } catch {
      this.entries = [];
    }
  }

  private save(): void {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ entries: this.entries.slice(-MAX_ENTRIES) }, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch {
      // ignore disk write errors
    }
    this.onChanged?.(this.list());
  }

  list(filter?: { layer?: MemoryLayer; status?: MemoryEntryStatus; projectId?: string; memberId?: string }): TieredMemoryEntry[] {
    return this.entries
      .filter((e) => {
        if (filter?.layer && e.layer !== filter.layer) return false;
        if (filter?.status && e.status !== filter.status) return false;
        if (filter?.projectId && e.projectId !== filter.projectId) return false;
        if (filter?.memberId && e.memberId !== filter.memberId) return false;
        return true;
      })
      .map((e) => ({ ...e }));
  }

  listPendingProposals(): TieredMemoryEntry[] {
    return this.list({ layer: 'global', status: 'proposed' });
  }

  /**
   * Write or propose a memory entry.
   * Global memories from Muse/CLI are ALWAYS staged as `proposed` until the user confirms.
   */
  upsert(input: {
    layer: MemoryLayer;
    title: string;
    content: string;
    source: 'user' | 'muse' | 'cli';
    projectId?: string;
    memberId?: string;
  }): TieredMemoryEntry {
    const cleanTitle = (input.title || '').trim().slice(0, 120) || '未命名记忆';
    const cleanContent = (input.content || '').trim().slice(0, 2000);
    const now = new Date().toISOString();
    const needsApproval = input.layer === 'global' && input.source !== 'user';
    const status: MemoryEntryStatus = needsApproval ? 'proposed' : 'active';

    const existingIdx = this.entries.findIndex(
      (e) =>
        e.layer === input.layer &&
        e.status !== 'dismissed' &&
        (e.projectId || '') === (input.projectId || '') &&
        (e.memberId || '') === (input.memberId || '') &&
        e.title.toLowerCase() === cleanTitle.toLowerCase()
    );

    if (existingIdx >= 0 && !needsApproval) {
      const prev = this.entries[existingIdx];
      const updated: TieredMemoryEntry = {
        ...prev,
        content: cleanContent,
        source: input.source,
        previousContent: prev.content,
        previousExisted: true,
        status: 'active',
        updatedAt: now
      };
      this.entries[existingIdx] = updated;
      this.save();
      return { ...updated };
    }

    const entry: TieredMemoryEntry = {
      id: `mem-${crypto.randomUUID().slice(0, 8)}`,
      layer: input.layer,
      status,
      projectId: input.layer === 'project' ? input.projectId : undefined,
      memberId: input.layer === 'role' ? input.memberId : undefined,
      title: cleanTitle,
      content: cleanContent,
      source: input.source,
      previousExisted: false,
      createdAt: now,
      updatedAt: now
    };
    this.entries.push(entry);
    if (this.entries.length > MAX_ENTRIES) {
      this.entries = this.entries.slice(-MAX_ENTRIES);
    }
    this.save();
    return { ...entry };
  }

  approveProposal(id: string): TieredMemoryEntry | null {
    const idx = this.entries.findIndex((e) => e.id === id);
    if (idx < 0) return null;
    this.entries[idx] = {
      ...this.entries[idx],
      status: 'active',
      updatedAt: new Date().toISOString()
    };
    this.save();
    return { ...this.entries[idx] };
  }

  dismissProposal(id: string): boolean {
    const idx = this.entries.findIndex((e) => e.id === id);
    if (idx < 0) return false;
    this.entries[idx] = {
      ...this.entries[idx],
      status: 'dismissed',
      updatedAt: new Date().toISOString()
    };
    this.save();
    return true;
  }

  /** One-click Undo for project/role writes */
  undoWrite(id: string): boolean {
    const idx = this.entries.findIndex((e) => e.id === id);
    if (idx < 0) return false;
    const entry = this.entries[idx];
    if (entry.previousExisted && typeof entry.previousContent === 'string') {
      this.entries[idx] = {
        ...entry,
        content: entry.previousContent,
        previousContent: undefined,
        previousExisted: false,
        updatedAt: new Date().toISOString()
      };
    } else {
      this.entries.splice(idx, 1);
    }
    this.save();
    return true;
  }

  deleteEntry(id: string): boolean {
    const before = this.entries.length;
    this.entries = this.entries.filter((e) => e.id !== id);
    if (this.entries.length !== before) {
      this.save();
      return true;
    }
    return false;
  }

  /**
   * Build prioritized memory context block (`project > role > global`) for prompt injection.
   */
  buildInjectedMemoryBlock(opts?: { projectId?: string; memberId?: string; maxChars?: number }): string {
    const maxChars = opts?.maxChars ?? 2400;
    const sections: string[] = [];

    if (opts?.projectId) {
      const proj = this.list({ layer: 'project', status: 'active', projectId: opts.projectId });
      if (proj.length > 0) {
        sections.push(
          '### 项目层记忆（最高优先级）\n' +
            proj
              .slice(-8)
              .map((e) => `- **${e.title}**：${e.content}`)
              .join('\n')
        );
      }
    }
    if (opts?.memberId) {
      const role = this.list({ layer: 'role', status: 'active', memberId: opts.memberId });
      if (role.length > 0) {
        sections.push(
          '### 员工岗位记忆\n' +
            role
              .slice(-6)
              .map((e) => `- **${e.title}**：${e.content}`)
              .join('\n')
        );
      }
    }
    const glob = this.list({ layer: 'global', status: 'active' });
    if (glob.length > 0) {
      sections.push(
        '### 全局偏好记忆（老板已确认）\n' +
          glob
            .slice(-8)
            .map((e) => `- **${e.title}**：${e.content}`)
            .join('\n')
      );
    }

    if (sections.length === 0) return '';
    return sections.join('\n\n').slice(0, maxChars);
  }
}
