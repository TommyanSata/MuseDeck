// No Electron dependencies: also used for legacy mobile caches.
// Browser-safe thread constants & system message classifier (shared with electron/museThreads.ts and src/).
export const MAIN_MUSE_THREAD_ID = 'main';
export const SYSTEM_MUSE_THREAD_ID = 'system';
export function getProjectMuseThreadId(groupId?: string | null): string {
  const clean = (groupId || '').trim();
  if (!clean || clean === 'ogrp-proj-default') return MAIN_MUSE_THREAD_ID;
  return `proj:${clean}`;
}
export function classifyMuseSystemMessage(m: {
  role: string;
  text?: string;
  hasMediaOrActions?: boolean;
}): { isSystem: true; category: string; label: string } | null {
  const raw = (m.text || '').trim();
  if (!raw) return null;
  if (m.role === 'user') {
    if (raw.startsWith('【MuseDeck 云端协作')) {
      return { isSystem: true, category: 'cloud_job', label: raw.split('】')[0].slice(1) };
    }
    if (
      /^【(?:MuseDeck|FMC)\s*(?:调度协议|初始站点权限|连通性|自动同步)/i.test(raw) ||
      raw.includes('# MuseDeck 本地多智能体调度协议') ||
      raw.includes('# FMC 本地多智能体调度协议') ||
      raw.startsWith('【首次连通与站点访问权限预检】')
    ) {
      const revM = raw.match(/Rev\s*#(\d+)/i);
      const isPerm = raw.includes('权限') || raw.includes('预检');
      return {
        isSystem: true,
        category: isPerm ? 'permission' : 'protocol',
        label: isPerm
          ? '已静默完成站点权限与连通性预检'
          : `已静默同步调度协议与接口凭证${revM ? ` (Rev #${revM[1]})` : ''}`
      };
    }
    if (raw.startsWith('【项目交接】') || (raw.startsWith('【项目：') && raw.includes('MuseDeck 调度协议'))) {
      const revM = raw.match(/Rev\s*#(\d+)/i);
      return {
        isSystem: true,
        category: 'protocol',
        label: `已发送项目交接开场白与协议握手${revM ? ` (Rev #${revM[1]})` : ''}`
      };
    }
    if (/^【(?:FMC\s*)?工作流自动回执/.test(raw)) {
      const roundM = raw.match(/第\s*\d+\/\d+\s*轮完成/);
      return {
        isSystem: true,
        category: 'workflow',
        label: `已向 Muse 静默回传本地 CLI 执行结果与 Diff${roundM ? ` · ${roundM[0]}` : ''}`
      };
    }
    if (raw.startsWith('【用户已批准项目归属】') || raw.startsWith('【用户已确认项目归属】'))
      return { isSystem: true, category: 'workflow', label: '已向 Muse 同步确认项目归属' };
    if (raw.startsWith('【用户已批准执行方案】') || raw.startsWith('【用户已选择 '))
      return { isSystem: true, category: 'workflow', label: '已向 Muse 同步批准执行方案' };
    if (raw.startsWith('【用户对项目归属提出修改】'))
      return { isSystem: true, category: 'workflow', label: '已向 Muse 同步项目归属修改要求' };
    if (raw.startsWith('【用户对执行方案提出修改意见】'))
      return { isSystem: true, category: 'workflow', label: '已向 Muse 同步执行方案修改意见' };
    if (raw.startsWith('【用户验收反馈】') || raw.startsWith('【用户验收修改意见'))
      return { isSystem: true, category: 'workflow', label: '已向 Muse 同步验收修改反馈' };
    if (raw.startsWith('【MuseDeck 通知】'))
      return { isSystem: true, category: 'workflow', label: '已向 Muse 同步工作流预算与状态更新' };
    if (/^【项目群「[^」]+」协同完成】/.test(raw))
      return { isSystem: true, category: 'workflow', label: raw.split('】')[0].slice(1) };
    if (raw.startsWith('【企业项目入驻建档通知】'))
      return { isSystem: true, category: 'workflow', label: '已向 Muse 发送项目入驻建档通知' };
    if (raw.includes('/api/v1/clis/apply-recommendations'))
      return { isSystem: true, category: 'role', label: '已向 Muse 请求定制专属 CLI 职能智能推荐' };
    if (raw.startsWith('【MuseDeck 云端权威榜单刷新任务】') || raw.includes('/api/v1/benchmarks/update'))
      return { isSystem: true, category: 'benchmark', label: '已向 Muse 请求云端刷新权威评测榜单' };
    if (
      raw.startsWith('【⚡ CLI 额度触顶') ||
      raw.startsWith('【额度恢复自动续跑') ||
      raw.startsWith('【额度冷却结束') ||
      raw.startsWith('【群聊限额自动续跑已排程】')
    )
      return { isSystem: true, category: 'quota', label: '检测到 CLI 限额，已同步接力 / 自动续跑' };
    return null;
  }
  if (m.role === 'muse' && !m.hasMediaOrActions && raw.length < 360) {
    if (/^Rev\s*#\d+\s*(?:已覆盖|已更新|记下了|已就绪|已收到|收到)/i.test(raw)) {
      const revM = raw.match(/Rev\s*#(\d+)/i);
      return {
        isSystem: true,
        category: 'protocol',
        label: `Muse 已静默更新协议记忆${revM ? ` (Rev #${revM[1]})` : ''}`
      };
    }
    if (/^(?:已自主检索并同步最新大模型榜单|握手成功|已就绪)[。！!]?$/i.test(raw)) {
      return {
        isSystem: true,
        category: raw.includes('榜单') ? 'benchmark' : 'protocol',
        label: `Muse 回执：${raw}`
      };
    }
  }
  return null;
}

// Match only the site's per-message toolbar controls, never the reply text.
export const museToolbarLabel =
  /^(?:留下心情|更多选项|更多選項|共享页面|共享頁面|Share page|Leave a reaction|Add reaction|More options)$/i;

// Match buttons whose sole purpose on the Muse page is opening/enlarging an image in a lightbox.
export const museImageOpenLabel =
  /^(?:(?:打开|打開|查看|放大|预览|預覽|展开|展開|点击(?:查看|打开|放大)?)\s*(?:生成的|完整|原始|大)?\s*(?:图片|圖片|图像|圖像|照片|图表|圖表|大图|大圖)|(?:生成的图片|生成的圖片|图片预览|圖片預覽)|(?:open|view|expand|enlarge|preview|zoom(?:\s+in\s+on)?)\s+(?:generated\s+|full(?:[- ]size)?\s+|original\s+|larger\s+)?(?:image|photo|picture|chart|figure))\s*[:：\-—·]?\s*/i;

export function isMuseImageOpenLabel(label: string): boolean {
  return museImageOpenLabel.test((label || '').trim());
}

export function stripMuseImageOpenPrefix(label: string): string {
  return (label || '').trim().replace(museImageOpenLabel, '').trim();
}

type Reply = {
  role: string;
  text: string;
  mdCard?: { title: string };
  spaceCard?: { title: string };
  podcastCard?: { title: string };
  images?: Array<{ src: string; alt?: string }>;
  actions?: Array<{ label: string; thumb?: string }>;
};
export function cleanMuseReply<T extends Reply>(message: T): T {
  if (message.role !== 'muse') return message;
  if (message.actions?.length) {
    const existingSrc = new Set((message.images || []).map((im) => im.src));
    const promotedImages: Array<{ src: string; alt?: string }> = [];
    const actions = message.actions.filter((a) => {
      const label = (a.label || '').trim();
      if (museToolbarLabel.test(label)) return false;
      if (a.thumb && isMuseImageOpenLabel(label)) {
        if (!existingSrc.has(a.thumb)) {
          existingSrc.add(a.thumb);
          promotedImages.push({ src: a.thumb, alt: stripMuseImageOpenPrefix(label) || undefined });
        }
        return false;
      }
      return true;
    });
    if (actions.length !== message.actions.length) {
      message = {
        ...message,
        actions: actions.length ? actions : undefined,
        images: promotedImages.length ? [...(message.images || []), ...promotedImages] : message.images,
      };
    }
  }
  const card = message.mdCard || message.spaceCard;
  if (!card && !message.images?.length) return message;
  const marker = message.mdCard ? /^(?:md|markdown)(?:\s*文档)?$/i : /^(?:空间|space)$/i;
  const lines = (message.text || '').trimEnd().split(/\r?\n/);
  if (card && marker.test(lines.at(-1)?.trim() || '')) {
    lines.pop();
    while (lines.length && !lines.at(-1)?.trim()) lines.pop();
    if (lines.at(-1)?.trim() === card.title.trim()) lines.pop();
  }
  const images = message.images?.filter(({ src }) => {
    // Old cache entries may contain a media proxy URL around a hashed Next asset.
    let path = src;
    for (let i = 0; i < 3; i++) {
      try {
        const url = new URL(path, 'https://muse.ai');
        path = url.searchParams.get('url') || url.pathname;
      } catch {
        break;
      }
    }
    return !/\/_next\/static\/(?:immutable\/)?media\/(?:markdown|md[-_]?file|space|artifact|file[-_]?md)(?:[._-][\w-]+)*\.(?:png|webp|svg)$/i.test(
      path
    );
  });
  return {
    ...message,
    text: card ? lines.join('\n').trimEnd() : message.text,
    images: images?.length ? images : undefined,
  };
}
export function matchMuseTitle<T extends { title: string }>(items: T[], title: string) {
  const normalized = title.trim().toLowerCase();
  const hits = items.filter((x) => normalized && x.title?.trim().toLowerCase() === normalized);
  return hits.length === 1 ? hits[0] : undefined;
}

// Serialized into the Muse page. Keep dependencies inside the function.
export function createReplyReader(root: HTMLElement, toolbarLabel: RegExp) {
  const visible = (e: HTMLElement) =>
    e.getClientRects().length > 0 && !e.closest('[hidden],[aria-hidden="true"],[inert]');
  const text = (e: HTMLElement) => (e.innerText || e.textContent || '').trim();
  const token = (el: HTMLElement, name: string, key: string) => {
    const attr = 'data-fmc-' + name + '-id';
    let id = el.getAttribute(attr);
    const fingerprint = Array.from(key)
      .reduce((n, c) => Math.imul(n ^ c.charCodeAt(0), 16777619), 2166136261)
      .toString(36);
    if (!id || el.getAttribute(attr + '-key') !== fingerprint) {
      id = 'fmc-' + name + '-' + crypto.getRandomValues(new Uint32Array(3)).join('-');
      el.setAttribute(attr, id);
      el.setAttribute(attr + '-key', fingerprint);
    }
    return id;
  };
  const ignored = 'pre,code,header,nav,aside,[role="dialog"],[contenteditable="true"]';
  const marker = /^(MD|Markdown(?:\s*文档)?|空间|Space|播客|Podcast|Audio\s*Overview|音频简报)$/i;
  const cardNodes = new Map<HTMLElement, { kind: string; id: string; title: string }>();
  const choiceQuery =
    'input[type="checkbox"],input[type="radio"],[role="checkbox"],[role="radio"],[role="option"],[aria-pressed]';
  const controls = 'button,[role="button"],a[href]';
  const choiceRoots = new Set<HTMLElement>();
  const toolbar = new WeakSet<HTMLElement>();
  const hasToolbarText = new WeakSet<HTMLElement>();
  for (const btn of root.querySelectorAll<HTMLElement>('button,[role="button"]')) {
    if (btn.closest(ignored) || btn.matches('[role="checkbox"],[role="radio"],[role="option"]')) continue;
    const label = btn.getAttribute('aria-label') || btn.innerText || btn.title || '';
    if (!toolbarLabel.test(label.trim())) continue;
    toolbar.add(btn);
    // Icon-only controls do not affect innerText. Keep the plain-text fast path for those.
    if (!btn.innerText?.trim()) continue;
    for (let parent = btn.parentElement; parent && parent !== root; parent = parent.parentElement)
      hasToolbarText.add(parent);
  }
  // Locate the smallest self-contained attachment instead of tagging a whole answer.
  for (const badge of root.querySelectorAll<HTMLElement>('span,div,p,small,strong,b,button,a,figcaption,label')) {
    if (
      badge.childElementCount > 1 ||
      badge.closest(ignored + ',table,[role="table"]') ||
      (badge.textContent || '').length > 28
    )
      continue;
    const label = badge.textContent?.trim() || '';
    if (!marker.test(label) || !visible(badge)) continue;
    const kind = /^M/i.test(label) ? 'md' : /^(空间|space)$/i.test(label) ? 'space' : 'podcast';
    let node: HTMLElement | null = badge;
    for (let i = 0; node && node !== root && i < 7; i++, node = node.parentElement) {
      if (node.closest(ignored) || node.querySelector('textarea,[contenteditable="true"]')) break;
      const content = text(node);
      if (content.length > 500) break;
      const lines = content
        .split(/\n+/)
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.filter((l) => marker.test(l)).length > 1) break;
      const metadata =
        /^(?:(?:更新于|更新|修改于|Updated)\s*[:：]?\s*)?(?:[\d.,]+\s*(?:[kmgt]i?b|bytes?|字节)|\d+\s*(?:分钟|小时|天|秒)前|刚刚|(?:今天|昨天|\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?)(?:\s+\d{1,2}:\d{2})?)$/i;
      const titleLines = lines.filter(
        (l) =>
          !marker.test(l) &&
          !metadata.test(l) &&
          !/^(?:打开|预览|查看|下载|播放|暂停|Play|Pause|Open|Preview|\d{1,2}:\d{2}.*|[\d.]+[x×]|[+-]?\d+)$/i.test(
            l
          )
      );
      let title = titleLines[0] || '';
      if (title === content && title.endsWith(label)) title = title.slice(0, -label.length).trim();
      if (!title || titleLines.length > 3 || title.length > 180) continue;
      // A badge can also be a plain line of prose. Don't climb to a message
      // containing unrelated media or toolbars to manufacture a card.
      const clickable = node.matches(controls + ',[onclick]') || getComputedStyle(node).cursor === 'pointer';
      const player =
        node.querySelector('audio,[role="slider"],input[type=range]') ||
        (/\d:\d\d/.test(content) && node.querySelector('button,[role=button]'));
      const graphic = node.querySelector('img,iframe,canvas,svg');
      const opener = Array.from(node.querySelectorAll<HTMLElement>(controls)).some((b) =>
        /^(打开|预览|查看|下载|Open|Preview)$/i.test(text(b))
      );
      if (!clickable && node.querySelector('pre,table,article,[data-message-id]')) break;
      if (!clickable && !player && !opener && (titleLines.length > 1 || !graphic)) continue;
      if (kind === 'podcast' && !player) continue;
      const parent = node.closest<HTMLElement>(controls);
      if (parent && parent !== node && text(parent).length <= content.length + 20) node = parent;
      if (!cardNodes.has(node)) cardNodes.set(node, { id: token(node, kind, title), title, kind });
      break;
    }
  }
  // Include a sibling graphic when the title and badge are nested inside the visual card.
  for (const [node, card] of [...cardNodes]) {
    const p = node.parentElement;
    if (
      p &&
      p !== root &&
      text(p) === text(node) &&
      !node.matches(controls) &&
      !node.querySelector('img,canvas,iframe') &&
      p.querySelector('img,canvas,iframe')
    ) {
      cardNodes.delete(node);
      node.removeAttribute('data-fmc-' + card.kind + '-id');
      cardNodes.set(p, { ...card, id: token(p, card.kind, card.title) });
    }
  }
  const inside = (el: Element) => {
    let n: Element | null = el;
    while (n && n !== root) {
      if (cardNodes.has(n as HTMLElement) || toolbar.has(n as HTMLElement) || choiceRoots.has(n as HTMLElement)) return true;
      n = n.parentElement;
    }
    return false;
  };
  const choices = new Map<
    HTMLElement,
    { label: string; id: string; kind: string; checked: boolean; disabled: boolean }
  >();
  const disabled = (e: HTMLElement) =>
    e.matches(':disabled,[aria-disabled="true"]') || !!e.closest('[inert],[aria-disabled="true"]');
  for (const el of root.querySelectorAll<HTMLElement>(choiceQuery)) {
    if (
      el.closest(ignored) ||
      inside(el) ||
      (el.matches('[aria-pressed]') &&
        !el.closest('[role="group"],[role="listbox"],fieldset,[aria-multiselectable]'))
    )
      continue;
    const input = el instanceof HTMLInputElement ? el : null;
    const labelEl = input?.labels?.[0] || el.closest('label');
    if (!visible(el) && (!labelEl || !visible(labelEl))) continue;
    const label = (
      el.getAttribute('aria-label') ||
      el
        .getAttribute('aria-labelledby')
        ?.split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent)
        .join(' ') ||
      (labelEl ? text(labelEl) : text(el)) ||
      ''
    ).trim();
    if (!label || label.length > 500) continue;
    const role = el.getAttribute('role') || input?.type;
    const kind =
      role === 'radio' || (role === 'option' && !el.closest('[aria-multiselectable="true"]'))
        ? 'radio'
        : 'checkbox';
    const checked = input
      ? input.checked
      : el.matches('[aria-checked="true"],[aria-selected="true"],[aria-pressed="true"],[data-state="checked"]');
    const part = labelEl && labelEl.contains(el) ? labelEl : el;
    el.dataset.fmcChecked = String(checked);
    if (labelEl && !labelEl.contains(el)) choiceRoots.add(labelEl);
    choiceRoots.add(part);
    choices.set(part, {
      label,
      id: token(el, 'action', kind + label + checked),
      kind,
      checked,
      disabled: disabled(el),
    });
  }
  function body(el: HTMLElement) {
    const attachments = [...cardNodes].filter(([n]) => el.contains(n));
    const options = [...choices].filter(([n]) => el.contains(n)).map(([, value]) => value);
    const skip = new Set<HTMLElement>([...attachments.map(([n]) => n), ...choiceRoots]);
    if (options.length)
      for (const b of el.querySelectorAll<HTMLElement>('button,[role="button"]'))
        if (!b.querySelector(choiceQuery)) skip.add(b);
    const inlineHrefs = new Set<string>();
    const structured =
      el.matches('a[href]') || el.querySelector('h1,h2,h3,h4,pre,table,ul,ol,blockquote,strong,code,a[href]');
    if (!options.length && !attachments.length && !structured && !hasToolbarText.has(el))
      return { attachments, options, inlineHrefs, bodyText: text(el) };
    const render = (n: Node): string => {
      if (n.nodeType === 3) return n.textContent || '';
      if (
        !(n instanceof HTMLElement) ||
        toolbar.has(n) ||
        skip.has(n) ||
        n.matches('script,style,noscript,[hidden],[aria-hidden="true"]') ||
        getComputedStyle(n).display === 'none'
      )
        return '';
      if (n.tagName === 'BR') return '\n';
      if (n.tagName === 'PRE')
        return (
          '\n```' +
          (n.querySelector('code')?.className.match(/language-([\w+-]+)/)?.[1] || '') +
          '\n' +
          (n.querySelector('code')?.textContent || n.innerText) +
          '\n```\n'
        );
      if (n.tagName === 'TABLE') {
        const rows = Array.from((n as HTMLTableElement).rows).map((r) =>
          Array.from(r.cells).map((c) => render(c).trim().replace(/\|/g, '｜').replace(/\n/g, ' '))
        );
        if (rows.length)
          rows.splice(
            1,
            0,
            rows[0].map(() => '---')
          );
        return '\n' + rows.map((row) => '| ' + row.join(' | ') + ' |').join('\n') + '\n';
      }
      const t = Array.from(n.childNodes).map(render).join('');
      if (!t.trim()) return t;
      if (n instanceof HTMLAnchorElement && n.hasAttribute('href') && /^https?:$/.test(n.protocol)) {
        const label = (n.innerText || t).trim().replace(/\s+/g, ' ').replace(/\]/g, '］');
        const href = n.href.replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/\|/g, '%7C');
        inlineHrefs.add(n.href);
        return '[' + label + '](' + href + ')';
      }
      if (n.tagName === 'STRONG' && !n.querySelector('a[href]') && !n.closest('h1,h2,h3,h4'))
        return '**' + t.trim() + '**';
      if (n.tagName === 'CODE') return '`' + t + '`';
      if (/^H[1-4]$/.test(n.tagName)) return '\n' + '#'.repeat(Number(n.tagName[1])) + ' ' + t.trim() + '\n';
      if (n.tagName === 'LI')
        return (
          '\n' +
          (n.parentElement?.tagName === 'OL' ? Array.from(n.parentElement.children).indexOf(n) + 1 + '. ' : '- ') +
          t.trim() +
          '\n'
        );
      if (n.tagName === 'BLOCKQUOTE') return '\n> ' + t.trim() + '\n';
      return /^(block|flex|grid|list-item)/.test(getComputedStyle(n).display) ? '\n' + t.trim() + '\n' : t;
    };
    return {
      attachments,
      options,
      inlineHrefs,
      bodyText: render(el)
        .replace(/```[\s\S]*?```|\n{2,}/g, (chunk) => (chunk.startsWith('```') ? chunk : '\n'))
        .trim(),
    };
  }
  return { body, inside, token, disabled, choiceQuery, cardNodes, choiceRoots };
}
