import crypto from 'crypto';
import { formatOrgMemberName } from './groupOrgManager';
import { FmcStore } from './store';

export interface GuestShareRecord {
  token: string;
  groupId: string;
  groupName: string;
  createdAt: string;
  expiresAt: string;
}

const GUEST_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours (just like T3 Code Guest Links)

function escapeHtml(s: string): string {
  return (s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Inspired by T3 Code's Guest Links (`docs/user/guest-links.md`):
 * Generates revocable 24-hour read-only links for a single Project/Department group
 * so external teammates can observe live progress and deliverables without credentials or execution privileges.
 */
export class GuestShareManager {
  private links = new Map<string, GuestShareRecord>();

  createLink(store: FmcStore, groupId: string): GuestShareRecord {
    this.pruneExpired();
    const grp = (store.getState().orgGroups || []).find((g) => g.id === groupId);
    if (!grp) throw new Error('群聊不存在');

    // Reuse active non-expired link for the same group if present
    for (const rec of this.links.values()) {
      if (rec.groupId === groupId) {
        rec.groupName = grp.name;
        return rec;
      }
    }

    const now = Date.now();
    const token = `g_${crypto.randomBytes(12).toString('hex')}`;
    const rec: GuestShareRecord = {
      token,
      groupId,
      groupName: grp.name,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + GUEST_TTL_MS).toISOString()
    };
    this.links.set(token, rec);
    return rec;
  }

  listLinks(): GuestShareRecord[] {
    this.pruneExpired();
    return Array.from(this.links.values());
  }

  getForGroup(groupId: string): GuestShareRecord | undefined {
    this.pruneExpired();
    for (const rec of this.links.values()) {
      if (rec.groupId === groupId) return rec;
    }
    return undefined;
  }

  verify(token: string): GuestShareRecord | null {
    this.pruneExpired();
    const rec = this.links.get(token);
    if (!rec) return null;
    if (new Date(rec.expiresAt).getTime() <= Date.now()) {
      this.links.delete(token);
      return null;
    }
    return rec;
  }

  revoke(token: string): boolean {
    return this.links.delete(token);
  }

  revokeForGroup(groupId: string): number {
    let n = 0;
    for (const [tok, rec] of this.links.entries()) {
      if (rec.groupId === groupId) {
        this.links.delete(tok);
        n += 1;
      }
    }
    return n;
  }

  private pruneExpired(): void {
    const now = Date.now();
    for (const [tok, rec] of this.links.entries()) {
      if (new Date(rec.expiresAt).getTime() <= now) {
        this.links.delete(tok);
      }
    }
  }

  buildSnapshot(store: FmcStore, token: string): Record<string, unknown> | null {
    const rec = this.verify(token);
    if (!rec) return null;
    const st = store.getState();
    const grp = (st.orgGroups || []).find((g) => g.id === rec.groupId);
    if (!grp) return null;

    const allMembers = st.orgMembers || [];
    const members = grp.memberIds
      .map((id) => allMembers.find((m) => m.id === id))
      .filter((m): m is NonNullable<typeof m> => Boolean(m))
      .map((m) => ({
        id: m.id,
        displayName: formatOrgMemberName(m),
        kind: m.kind,
        status: m.status,
        persona: m.persona
      }));

    const messages = (st.orgMessages || [])
      .filter((m) => m.groupId === grp.id)
      .slice(-80)
      .map((m) => ({
        id: m.id,
        senderName: m.senderName,
        senderKind: m.senderKind,
        kind: m.kind,
        content: m.content,
        createdAt: m.createdAt
      }));

    const sharedFiles = (st.orgSharedFiles || [])
      .filter((f) => f.groupId === grp.id)
      .slice(0, 30)
      .map((f) => ({
        id: f.id,
        title: f.title,
        kind: f.kind,
        sourceMemberName: f.sourceMemberName,
        sizeBytes: f.sizeBytes,
        createdAt: f.createdAt
      }));

    return {
      group: {
        id: grp.id,
        name: grp.name,
        kind: grp.kind,
        description: grp.description
      },
      expiresAt: rec.expiresAt,
      members,
      messages,
      sharedFiles
    };
  }

  renderGuestHtml(store: FmcStore, token: string): string | null {
    const snap = this.buildSnapshot(store, token);
    if (!snap) return null;
    const grp = snap.group as { name: string; description: string };
    const safeToken = escapeHtml(token);

    return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(grp.name)} · MuseDeck 访客只读视图</title>
  <style>
    body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;background:#fafafa;color:#111827}
    header{position:sticky;top:0;background:#fff;border-bottom:1px solid #eaecef;padding:12px 20px;display:flex;justify-content:space-between;align-items:center;gap:12px}
    .badge{font-size:11px;padding:3px 9px;border-radius:999px;background:#f4f4f5;color:#52525b;font-weight:600}
    main{max-width:860px;margin:0 auto;padding:20px 16px 48px}
    .members{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:18px}
    .pill{display:inline-flex;align-items:center;gap:6px;background:#fff;border:1px solid #e4e4e7;border-radius:999px;padding:4px 10px;font-size:12px}
    .dot{width:8px;height:8px;border-radius:50%}
    .dot.busy{background:#ef4444}.dot.idle{background:#10b981}
    .msg{background:#fff;border:1px solid #eaecef;border-radius:16px;padding:12px 14px;margin-bottom:12px}
    .msg.user{background:#18181b;color:#fff;border-color:#18181b}
    .msg.sys{background:transparent;border:none;text-align:center;color:#71717a;font-size:12px;padding:4px}
    .meta{font-size:11px;opacity:.7;margin-bottom:6px;display:flex;justify-content:space-between}
    .body{white-space:pre-wrap;word-break:break-word;font-size:13.5px;line-height:1.6}
    .files{margin-top:24px;background:#fff;border:1px solid #eaecef;border-radius:16px;padding:14px}
    .files h3{margin:0 0 10px;font-size:13px}
    .file-item{font-size:12px;padding:6px 0;border-top:1px solid #f4f4f5;display:flex;justify-content:space-between;color:#3f3f46}
  </style>
</head>
<body>
  <header>
    <div>
      <strong style="font-size:15px">${escapeHtml(grp.name)}</strong>
      <div style="font-size:11.5px;color:#71717a;margin-top:2px">MuseDeck 访客实时只读视图（每 5 秒自动刷新 · 不可执行操作）</div>
    </div>
    <span class="badge">只读分享 · 24h 有效</span>
  </header>
  <main>
    <div id="members" class="members"></div>
    <div id="messages"></div>
    <div id="files" class="files" style="display:none"></div>
  </main>
  <script>
    const tok = ${JSON.stringify(safeToken)};
    const esc = (s) => String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
    async function refresh() {
      try {
        const r = await fetch('/api/guest/' + encodeURIComponent(tok));
        if (!r.ok) {
          document.getElementById('messages').innerHTML = '<div class="msg sys">该访客链接已过期或已被主人撤销。</div>';
          return;
        }
        const d = await r.json();
        document.getElementById('members').innerHTML = (d.members || []).map(m =>
          '<span class="pill"><span class="dot ' + (m.status === 'busy' ? 'busy' : 'idle') + '"></span>' + esc(m.displayName) + '</span>'
        ).join('');
        document.getElementById('messages').innerHTML = (d.messages || []).length === 0
          ? '<div class="msg sys">暂无群聊消息</div>'
          : (d.messages || []).map(m => {
              if (m.kind === 'system') return '<div class="msg sys">' + esc(m.content) + '</div>';
              return '<div class="msg ' + (m.senderKind === 'user' ? 'user' : '') + '">'
                + '<div class="meta"><span><b>' + esc(m.senderName) + '</b></span><span>' + new Date(m.createdAt).toLocaleTimeString('zh-CN') + '</span></div>'
                + '<div class="body">' + esc(m.content) + '</div></div>';
            }).join('');
        const filesEl = document.getElementById('files');
        if (d.sharedFiles && d.sharedFiles.length > 0) {
          filesEl.style.display = 'block';
          filesEl.innerHTML = '<h3>群共享文件清单 (' + d.sharedFiles.length + ')</h3>' + d.sharedFiles.map(f =>
            '<div class="file-item"><span>' + esc(f.title) + '</span><span>来自 ' + esc(f.sourceMemberName) + '</span></div>'
          ).join('');
        }
      } catch {}
    }
    refresh();
    setInterval(refresh, 5000);
  </script>
</body>
</html>`;
  }
}
