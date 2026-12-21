import fs from 'fs';
import path from 'path';
import os from 'os';
import type { FmcState } from './store';

export function projectRoot(state: FmcState) {
  return state.settings?.projectRoot?.trim() || path.join(os.homedir(), 'MuseDeck Projects');
}

export function projectDirectory(state: FmcState, name: string, explicit?: string) {
  if (!name.trim() || state.projects.some((p) => p.name.trim().toLowerCase() === name.trim().toLowerCase()))
    throw Error('项目名为空或已存在，请更名或选择已有群');
  const chosen = explicit?.trim();
  if (chosen) {
    if (!path.isAbsolute(chosen) || !fs.statSync(chosen, { throwIfNoEntry: false })?.isDirectory())
      throw Error('请选择已存在的项目文件夹，或留空按群名自动创建');
    return path.resolve(chosen);
  }
  const root = projectRoot(state);
  const leaf = name
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .slice(0, 100)
    .replace(/[. ]+$/, '');
  if (!path.isAbsolute(root) || !leaf || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(leaf))
    throw Error('请检查项目名称和默认目录');
  const dir = path.resolve(root, leaf);
  if (path.dirname(dir) !== path.resolve(root)) throw Error('项目目录无效');
  if (state.projects.some((p) => p.repoPath && path.resolve(p.repoPath).toLowerCase() === dir.toLowerCase()))
    throw Error('该目录已绑定项目，请选已有群或更改群名');
  if (state.settings?.projectRoot && !fs.statSync(root, { throwIfNoEntry: false })?.isDirectory())
    throw Error('默认目录不可用，请在软件设置中重新选择');
  fs.mkdirSync(root, { recursive: true });
  try {
    fs.mkdirSync(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST')
      throw Error('同名文件夹已存在。请改名或手动选择该文件夹');
    throw e;
  }
  return dir;
}

export function projectTitle(text: string) {
  const named = text.match(/(?:叫做?|名为|取名为?|命名为)[「“《"]?([^，,。；;！!？?\n」”》"]{1,50})/);
  if (named) return named[1].trim().replace(/的项目群$/, '');
  const explicitName = text.match(
    /(?:创建|新建|建立|建)(?:一个|个)?[「“《"]?([^，,。？?\n]{1,40}?)[」”》"]?的?项目群/
  );
  if (explicitName && !['个', '一个'].includes(explicitName[1])) return explicitName[1].trim();
  const topic = text.match(/(?:调研|研究|学习|开发|制作|分析)(?:一下|关于)?([^，,。；;！!？?\n]{2,48})/);
  if (topic) return topic[1].trim().replace(/方向$/, '');
  return undefined;
}

function parseChineseNumber(raw: string): number {
  const s = raw.replace(/两/g, '二').trim();
  if (!s) return NaN;
  if (/^\d+$/.test(s)) return Number(s);
  const digits = '零一二三四五六七八九';
  const single = (ch: string) => (ch.length === 1 ? digits.indexOf(ch) : -1);
  if (s.includes('十')) {
    const parts = s.split('十');
    if (parts.length !== 2) return NaN;
    const tens = parts[0] ? single(parts[0]) : 1;
    const ones = parts[1] ? single(parts[1]) : 0;
    if (tens < 0 || ones < 0) return NaN;
    return tens * 10 + ones;
  }
  if (s.length === 2 && s[0] === '零') {
    const v = single(s[1]);
    return v >= 0 ? v : NaN;
  }
  const v = single(s);
  return v >= 0 ? v : NaN;
}

export function dailyTime(text: string) {
  const match = text.match(
    /(?:每日|每天)\s*(?:的)?(凌晨|早上|上午|中午|下午|晚上)?\s*([0-9]{1,2}|[零一二两三四五六七八九十]{1,3})\s*(?:[:：](\d{2})|[点时]\s*(半|一刻|三刻|\d{1,2}分?|(?:零[一二三四五六七八九]|[一二三四五]?十[一二三四五六七八九]?)分?|[一二两三四五六七八九]分)?)/
  );
  if (!match) return;
  let h = parseChineseNumber(match[2]);
  const rawMin = match[4];
  const min =
    rawMin === '半'
      ? 30
      : rawMin === '一刻'
        ? 15
        : rawMin === '三刻'
          ? 45
          : match[3]
            ? Number(match[3])
            : rawMin
              ? parseChineseNumber(rawMin.replace(/分$/, ''))
              : 0;
  if (!Number.isInteger(h) || !Number.isInteger(min) || h < 0 || h > 23 || min < 0 || min > 59) return;
  if (match[1] === '下午' || match[1] === '晚上') {
    if (match[1] === '晚上' && h === 12) h = 0;
    else if (h >= 1 && h < 12) h += 12;
  } else if (match[1] === '中午') {
    if (h >= 1 && h <= 4) h += 12;
  } else if (match[1] === '凌晨' && h === 12) {
    h = 0;
  }
  return [h, min].map((x) => String(x).padStart(2, '0')).join(':');
}

export function localClock(now: Date) {
  const two = (n: number) => String(n).padStart(2, '0');
  return {
    date: [now.getFullYear(), two(now.getMonth() + 1), two(now.getDate())].join('-'),
    time: two(now.getHours()) + ':' + two(now.getMinutes()),
  };
}
