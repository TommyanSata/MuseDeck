import fs from 'fs';
import path from 'path';
import { Database } from 'node-sqlite3-wasm';
import type { AggregatedMessage, FmcState } from './store';

export class MessageHistory {
  private db: Database;

  constructor(dir: string, state: FmcState, legacy: (id: string) => string) {
    const file = path.join(dir, 'messages.sqlite');
    const migrated = (state as FmcState & { historyVersion?: number }).historyVersion;
    if (migrated && migrated !== 1) throw new Error('请使用新版 MuseDeck 读取历史记录');
    this.db = new Database(file, { fileMustExist: !!migrated });
    try {
      const version = this.db.get('PRAGMA user_version')?.user_version;
      if (version === 0 && !migrated) {
        this.db.exec(`BEGIN IMMEDIATE;
          CREATE TABLE messages(seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL,
            project TEXT NOT NULL, running INTEGER NOT NULL, body TEXT NOT NULL);
          CREATE INDEX project_page ON messages(project,seq);
          CREATE INDEX project_running ON messages(project,running,seq);`);
        for (const p of state.projects) {
          const archive = legacy(p.id);
          if (!fs.existsSync(archive)) continue;
          for (const line of fs.readFileSync(archive, 'utf8').split(/\r?\n/)) {
            if (!line.trim()) continue;
            const m = JSON.parse(line);
            if (m.projectId !== p.id) throw new Error('归档项目不匹配 ' + archive);
            this.put(m);
          }
        }
        for (const m of state.messages) this.put(m);
        this.db.exec('PRAGMA user_version=1; COMMIT');
      } else if (version !== 1) throw new Error('历史数据库版本异常，未重建数据库');
      if (this.db.get('PRAGMA quick_check')?.quick_check !== 'ok') throw new Error('历史数据库校验失败');
    } catch (error) {
      if (this.db.inTransaction) this.db.exec('ROLLBACK');
      this.db.close();
      throw error;
    }
  }

  put(m: AggregatedMessage) {
    if (!m.id || !m.projectId) throw new Error('消息缺少编号或项目');
    this.db.run(`INSERT INTO messages(id,project,running,body) VALUES(?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET body=excluded.body,running=excluded.running,project=excluded.project`,
      [m.id, m.projectId, m.status === 'running' ? 1 : 0, JSON.stringify(m)]);
  }

  recent(id: string): AggregatedMessage[] {
    return this.db.all(`SELECT body FROM messages WHERE project=? AND (running=1 OR seq IN
      (SELECT seq FROM messages WHERE project=? AND running=0 ORDER BY seq DESC LIMIT 800))
      ORDER BY seq`, [id, id]).map(row => JSON.parse(String(row.body)));
  }

  page(id: string, before?: number) {
    const rows = this.db.all('SELECT seq,body FROM messages WHERE project=? AND seq<? ORDER BY seq DESC LIMIT 51',
      [id, before && Number.isSafeInteger(before) ? before : Number.MAX_SAFE_INTEGER]);
    return {
      items: rows.slice(0, 50).map(row => JSON.parse(String(row.body)) as AggregatedMessage),
      next: rows.length > 50 ? Number(rows[49].seq) : null
    };
  }

  async export(id: string, destination: string) {
    const last = Number(this.db.get('SELECT max(seq) AS n FROM messages WHERE project=?', id)?.n || 0);
    const output = await fs.promises.open(destination, 'wx', 0o600);
    try {
      let cursor = 0;
      while (cursor < last) {
        const rows = this.db.all('SELECT seq,body FROM messages WHERE project=? AND seq>? AND seq<=? ORDER BY seq LIMIT 50',
          [id, cursor, last]);
        if (!rows.length) throw new Error('项目已删除');
        await output.writeFile(rows.map(row => row.body + '\n').join(''));
        cursor = Number(rows[rows.length - 1].seq);
      }
    } finally { await output.close(); }
  }

  remove(id: string) { this.db.run('DELETE FROM messages WHERE project=?', id); }
  close() { if (this.db.isOpen) this.db.close(); }
}
