// No Electron dependencies: also used for legacy mobile caches.
// Match only the site's per-message toolbar controls, never the reply text.
export const museToolbarLabel = /^(?:留下心情|更多选项|更多選項|Leave a reaction|Add reaction|More options)$/i;

type Reply = {
  role: string;
  text: string;
  mdCard?: { title: string };
  spaceCard?: { title: string };
  podcastCard?: { title: string };
  images?: Array<{ src: string; alt?: string }>;
  actions?: Array<{ label: string }>;
};
export function cleanMuseReply<T extends Reply>(message: T): T {
  if (message.role !== 'muse') return message;
  if (message.actions?.length) {
    const actions = message.actions.filter((a) => !museToolbarLabel.test(a.label.trim()));
    if (actions.length !== message.actions.length)
      message = { ...message, actions: actions.length ? actions : undefined };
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
