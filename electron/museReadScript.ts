import { createReplyReader, museImageOpenLabel, museToolbarLabel } from './museReply';

export function buildMuseReadScript(keepBottom:boolean){
  return `
        (async () => {
          const bodyText = document.body?.innerText || '';
          const hasPendingPermission = bodyText.includes('总是允许此站点') || bodyText.includes('允许Muse访问');

          // When hidden in native mode, click any floating "查看更多 / 滚动到底部" button and anchor scrollers to bottom
          const chatScrollers = Array.from(document.querySelectorAll('main, [role="main"], [role="log"], [class*="scroll"], [class*="chat"], div'))
            .filter((el) => {
              if (el.clientHeight < 180 || el.clientWidth < 300 || el.scrollHeight <= el.clientHeight + 20) return false;
              const cs = window.getComputedStyle(el);
              const ov = cs.overflowY || '';
              return ov === 'auto' || ov === 'scroll' || ov === 'overlay';
            })
            .sort((a, b) => b.clientWidth * b.scrollHeight - a.clientWidth * a.scrollHeight);

          if (${keepBottom}) {
            // Click floating "查看更多" / "滚动到底部" / "新消息" jump pill if visible
            const jumpBtn = Array.from(document.querySelectorAll('button, [role="button"]')).find((b) => {
              const t = (b.innerText || '').trim();
              const r = b.getBoundingClientRect();
              return r.top > window.innerHeight * 0.5 && /^(查看更多|滚动到底部|新消息|有新消息|Scroll to bottom|New messages)/i.test(t);
            });
            if (jumpBtn && jumpBtn instanceof HTMLElement) {
              jumpBtn.click();
            }
            for (const sc of chatScrollers.slice(0, 2)) {
              const cs = window.getComputedStyle(sc);
              if (cs.flexDirection === 'column-reverse') {
                sc.scrollTop = 0;
              } else {
                sc.scrollTop = sc.scrollHeight;
              }
            }
          }

          window.__fmcBlobCache = window.__fmcBlobCache || {};
          const blobToDataUrl = async (blobUrl) => {
            if (!blobUrl || !blobUrl.startsWith('blob:')) return blobUrl;
            if (window.__fmcBlobCache[blobUrl]) return window.__fmcBlobCache[blobUrl];
            try {
              const resp = await fetch(blobUrl);
              const blob = await resp.blob();
              if (blob.size > 6 * 1024 * 1024) return '';
              const dataUrl = await new Promise((resolve) => {
                const reader = new FileReader();
                reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : '');
                reader.onerror = () => resolve('');
                reader.readAsDataURL(blob);
              });
              if (dataUrl) window.__fmcBlobCache[blobUrl] = dataUrl;
              return dataUrl;
            } catch {
              return '';
            }
          };

          const UI_NOISE = new Set([
            '聊天', '主聊天', '旁聊', '新旁聊', '发起旁聊', '搜索', '通话', '邀请', '消息', '打开预览', '允许', '拒绝', '总是允许此站点',
            '读取记忆文件', '正在读取记忆', '检索记忆', '正在思考',
            '显示更多', '加载更多', '查看更多', '展开', '收起', '滚动到底部', '新消息',
            'Show more', 'Load more', 'Allow', 'Deny', 'Always allow', 'Muse'
          ]);

          // Collect floating time divider labels (e.g. "23:06", "今天 19:53", "昨天 21:20") with their Y coordinate
          const chatRoot = chatScrollers[0] || document.body;
          const reader = (${createReplyReader.toString()})(chatRoot, ${museToolbarLabel.toString()});
          const IMAGE_OPEN_RE = ${museImageOpenLabel.toString()};
          const timeDividers = [];
          for (const td of Array.from(document.querySelectorAll('time, div, span, p'))) {
            if (td.children.length > 1 || td.closest('header, nav, aside, form,pre,code,table') || reader.inside(td)) continue;
            const txt = (td.textContent || '').trim();
            if (/^(?:今天|昨天|前天|\\d{1,2}月\\d{1,2}日|\\d{4}[/-]\\d{1,2}[/-]\\d{1,2})?\\s*\\d{1,2}:\\d{2}(?::\\d{2})?$/.test(txt)) {
              const tr = td.getBoundingClientRect();
              if (tr.height > 0 && tr.height < 40) {
                timeDividers.push({ top: tr.top, text: txt });
              }
            }
          }
          timeDividers.sort((a, b) => a.top - b.top);

          const chatRootRect = chatRoot.getBoundingClientRect();
          // Anchor horizontal alignment to the chat composer column when available so short non-scrolling
          // side chats (where chatRoot falls back to document.body while the left sidebar is open) never
          // misclassify left-aligned Muse replies as right-aligned user bubbles.
          const composerEl =
            document.querySelector('textarea') ||
            document.querySelector('[contenteditable="true"][role="textbox"]') ||
            document.querySelector('[contenteditable="true"]');
          let composerRect = null;
          if (composerEl instanceof HTMLElement) {
            const box =
              composerEl.closest('form') ||
              composerEl.parentElement?.parentElement ||
              composerEl.parentElement ||
              composerEl;
            const r = box.getBoundingClientRect();
            if (r.width >= 260) composerRect = r;
          }
          const colRect = composerRect || chatRootRect;
          const chatColLeft = colRect.width > 260 ? colRect.left : 80;
          const chatColRight = colRect.width > 260 ? colRect.right : window.innerWidth;

          const isVisibleBg = (bg) =>
            Boolean(bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)' && !bg.endsWith(', 0)'));

          // Collect semantic message nodes + Meta StyleX rounded bubble divs inside the chat container
          const semanticCandidates = Array.from(
            chatRoot.querySelectorAll('[class*="message"], [class*="bubble"], article, [role="article"], [data-message-id], [role="row"], main p, main div')
          );
          const stylexBubbleCandidates = Array.from(chatRoot.querySelectorAll('div')).filter((el) => {
            if (el.closest('header, nav, aside, form, button, [role="dialog"]')) return false;
            if (el.querySelector('textarea, [contenteditable="true"]')) return false;
            const r = el.getBoundingClientRect();
            if (r.width < 24 || r.height < 16 || r.width > chatRootRect.width * 0.9) return false;
            if (r.left < 60) return false;
            const cs = window.getComputedStyle(el);
            const rad = parseFloat(cs.borderTopLeftRadius || '0') || 0;
            return rad >= 8 && isVisibleBg(cs.backgroundColor || '');
          });
          const candidates = Array.from(new Set([...reader.cardNodes.keys(), ...semanticCandidates, ...stylexBubbleCandidates]));
          const seenKeys = new Set();
          const extracted = [];

          for (const el of candidates) {
            const own = reader.cardNodes.get(el);
            if (!own && (reader.inside(el) || el.closest('header, nav, aside, button, [role="dialog"],[contenteditable="true"]'))) continue;
            if (el.querySelector('textarea,[contenteditable="true"]') || el.closest('form') && !el.querySelector(reader.choiceQuery) && !own) continue;
            if (!own && !el.matches('article,[role="article"],[data-message-id]') && el.querySelectorAll('[class*="message"],article,[role="article"]').length >= 2) continue;
            if(!own && el.closest('table,pre') && !el.matches('article,[role="article"]'))continue;
            if (!own && el.querySelectorAll('[data-message-id]').length >= 2) continue;
            const parts = reader.body(el);
            if (!own && !parts.options.length && !parts.attachments.length && el.children.length>60 && !el.matches('article,[role="article"],[class*="message"]')) continue;
            const rect = el.getBoundingClientRect();
            if (rect.width < 24 || rect.height < 14) continue;

            // Collect rich media inside this message candidate
            const imgs = [];
            const seenImgSrc = new Set();
            const imageOpenerBtns = new Set();
            const imageOpenerTexts = new Set();
            for (const img of Array.from(el.querySelectorAll('img'))) {
              if (!own && reader.inside(img)) continue;
              if (img.closest('header, nav, aside')) continue;
              const imgBtn = img.closest('button, [role="button"]');
              let isExplicitOpener = false;
              let openerInner = '';
              let openerLabel = '';
              if (imgBtn) {
                if (imgBtn.closest('header, nav, aside') || (!own && reader.inside(imgBtn))) continue;
                openerInner = (imgBtn.innerText || '').trim().replace(/\\s+/g, ' ');
                openerLabel = (openerInner || imgBtn.getAttribute('aria-label') || '').trim().replace(/\\s+/g, ' ');
                isExplicitOpener = Boolean(openerLabel && IMAGE_OPEN_RE.test(openerLabel));
                // Keep images wrapped in lightbox-open buttons (e.g. "打开生成的图片...") or unlabeled image-only buttons;
                // leave labeled option/choice buttons (e.g. avatar pickers) to the interactive action extractor below.
                if (openerLabel && !isExplicitOpener) continue;
              }
              const ir = img.getBoundingClientRect();
              const nw = img.naturalWidth || ir.width || 0;
              const nh = img.naturalHeight || ir.height || 0;
              if (isExplicitOpener) {
                if (img.complete && (Math.max(ir.width, nw) < 24 || Math.max(ir.height, nh) < 24)) continue;
              } else {
                // Filter out tiny icons and circular chat avatars (< 64px)
                if (Math.max(ir.width, nw) < 64 || Math.max(ir.height, nh) < 64) continue;
              }
              const altLower = (img.alt || '').toLowerCase();
              const clsLower = (typeof img.className === 'string' ? img.className : '').toLowerCase();
              if (!isExplicitOpener && (altLower.includes('avatar') || clsLower.includes('avatar')) && ir.width <= 72) continue;
              let src = img.currentSrc || img.src || '';
              if (!src) continue;
              if (src.startsWith('blob:')) {
                src = await blobToDataUrl(src);
              }
              if (!src) continue;
              if (imgBtn) {
                imageOpenerBtns.add(imgBtn);
                if (openerInner && isExplicitOpener) imageOpenerTexts.add(openerInner);
              }
              if (seenImgSrc.has(src)) continue;
              seenImgSrc.add(src);
              const strippedAlt = isExplicitOpener ? openerLabel.replace(IMAGE_OPEN_RE, '').trim().slice(0, 120) : '';
              imgs.push({ src, alt: strippedAlt || img.alt || '' });
            }

            // Also capture large CSS background-image cards (common in Muse share/preview cards)
            for (const bgEl of Array.from(el.querySelectorAll('div, span, figure'))) {
              if (!own && reader.inside(bgEl)) continue;
              const br = bgEl.getBoundingClientRect();
              if (br.width < 90 || br.height < 90) continue;
              const bgImg = window.getComputedStyle(bgEl).backgroundImage || '';
              const m = bgImg.match(/url\\(["']?([^"')]+)["']?\\)/i);
              if (!m || !m[1]) continue;
              let src = m[1];
              if (src.startsWith('blob:')) src = await blobToDataUrl(src);
              if (!src || seenImgSrc.has(src)) continue;
              seenImgSrc.add(src);
              imgs.push({ src, alt: 'Muse card image' });
            }

            // Capture large rendered canvases (e.g. charts/diagrams)
            for (const cv of Array.from(el.querySelectorAll('canvas'))) {
              if (!own && reader.inside(cv)) continue;
              const cr = cv.getBoundingClientRect();
              if (cr.width < 110 || cr.height < 80) continue;
              try {
                const dataUrl = cv.toDataURL('image/png');
                if (dataUrl && dataUrl.length > 200 && !seenImgSrc.has(dataUrl)) {
                  seenImgSrc.add(dataUrl);
                  imgs.push({ src: dataUrl, alt: 'Canvas' });
                }
              } catch {}
            }

            const videos = [];
            const seenVid = new Set();
            for (const v of Array.from(el.querySelectorAll('video'))) {
              if (!own && reader.inside(v)) continue;
              if (v.closest('header, nav, aside')) continue;
              const vr = v.getBoundingClientRect();
              if (vr.width < 80 || vr.height < 60) continue;
              const src = v.currentSrc || v.src || '';
              if (!src || seenVid.has(src)) continue;
              seenVid.add(src);
              videos.push({ src, poster: v.poster || '' });
            }

            const audios = [];
            const seenAud = new Set();
            for (const a of Array.from(el.querySelectorAll('audio'))) {
              if (!own && reader.inside(a)) continue;
              const sourceEl = a.querySelector('source');
              const src = a.currentSrc || a.src || (sourceEl && sourceEl.src) || '';
              if (!src || seenAud.has(src)) continue;
              seenAud.add(src);
              audios.push({ src });
            }

            const links = [];
            const seenHref = new Set();
            for (const a of Array.from(el.querySelectorAll('a[href]'))) {
              if (!own && reader.inside(a)) continue;
              if (a.closest('header, nav, aside')) continue;
              const href = a.href || '';
              if (!/^https?:\\/\\//i.test(href) || seenHref.has(href)) continue;
              seenHref.add(href);
              const label = (a.innerText || a.getAttribute('title') || href).trim().slice(0, 80);
              links.push({ href, label: label || href });
            }

            const unknownQuery='iframe,[data-artifact-type],[data-card-type]';
            const hasIframe = !own && [el,...el.querySelectorAll(unknownQuery)].some(n=>n.matches(unknownQuery)&&!reader.inside(n));

            // Extract interactive action/option buttons (e.g. avatar picker options, permission approve/deny, card CTA buttons)
            const actions = [...parts.options];
            const seenActionLabels = new Set();
            const BTN_IGNORE =
              /^(复制|复制回复|复制代码|已复制|点赞|点踩|好回复|差回复|回复|更多|分享(?:页面|图片|照片|链接)?|共享(?:页面|图片|照片|链接)?|重新生成|重新回答|停止|停止生成|朗读|播放|暂停|静音|取消静音|快进|快退|倍速|收起|展开|编辑|删除|重试|重新发送|Copy(\\s+response|\\s+code)?|Copied|Like|Dislike|Good\\s+response|Bad\\s+response|Reply|More|Share(?:\\s+(?:page|image|photo|link))?|Regenerate|Stop|Read\\s+aloud|Play|Pause|Mute|Unmute|Forward|Rewind|Edit|Retry|Resend|[+-]?(?:10|15|30)|(?:0\\.5|0\\.75|1|1\\.25|1\\.5|1\\.75|2)(?:\\.0)?x)$/i;
            window.__fmcActCounter = window.__fmcActCounter || 1;
            for (const btn of Array.from(el.querySelectorAll('button, [role="button"]'))) {
              if (!own && reader.inside(btn)) continue;
              if (imageOpenerBtns.has(btn)) continue;
              if (own || btn.closest('header, nav, aside') || btn.closest('form')&&!parts.options.length || btn.querySelector(reader.choiceQuery)) continue;
              const br = btn.getBoundingClientRect();
              if (br.width < 26 || br.height < 18) continue;
              const btnInner = (btn.innerText || '').trim().replace(/\\s+/g, ' ');
              const fullLabel = (btnInner || btn.getAttribute('aria-label') || '').trim().replace(/\\s+/g, ' ');
              const label = fullLabel.slice(0, 48);
              if (!label || BTN_IGNORE.test(label) || seenActionLabels.has(label)) continue;

              const actId = reader.token(btn,'action',label);
              let thumb = '';
              const bImg = btn.querySelector('img');
              if (bImg) {
                let s = bImg.currentSrc || bImg.src || '';
                if (s.startsWith('blob:')) s = await blobToDataUrl(s);
                if (s) thumb = s;
              }
              if (thumb && IMAGE_OPEN_RE.test(fullLabel)) {
                if (btnInner) imageOpenerTexts.add(btnInner);
                if (!seenImgSrc.has(thumb)) {
                  seenImgSrc.add(thumb);
                  imgs.push({ src: thumb, alt: fullLabel.replace(IMAGE_OPEN_RE, '').trim().slice(0, 120) || bImg?.alt || '' });
                }
                continue;
              }
              seenActionLabels.add(label);
              const kind =
                /(总是允许|允许|批准|确认|同意|Allow|Approve|Confirm)/i.test(label)
                  ? 'approve'
                  : /(拒绝|取消|删除|Deny|Reject|Cancel)/i.test(label)
                    ? 'danger'
                    : /(选项|候选|方案|Option|Choice)/i.test(label) || Boolean(thumb)
                      ? 'option'
                      : 'action';
              actions.push({ id: actId, label, disabled:reader.disabled(btn), thumb: thumb || undefined, kind });
            }

            const rawText = own ? el.innerText.trim() : parts.bodyText;
            const isNoiseText =
              !rawText ||
              rawText.length < 1 ||
              rawText.length > 100000 ||
              UI_NOISE.has(rawText) ||
              /^\\d{1,2}:\\d{2}$/.test(rawText) ||
              /^(今天|昨天)\\s*\\d{1,2}:\\d{2}$/.test(rawText) ||
              /^(显示更多|加载更多|有新消息|滚动到底部)/.test(rawText);

            const hasMedia = imgs.length > 0 || videos.length > 0 || audios.length > 0 || hasIframe || actions.length > 0;
            if (isNoiseText && !hasMedia && !own) continue;

            let cleanText = isNoiseText
              ? ''
              : rawText.replace(/\\n+(?:复制回复|复制|已复制|好回复|差回复|Copy response|Copied)\\s*$/i, '').trim();
            if (cleanText && imageOpenerTexts.size > 0) {
              cleanText = cleanText
                .split(/\\r?\\n/)
                .filter((ln) => !imageOpenerTexts.has(ln.trim().replace(/\\s+/g, ' ')))
                .join('\\n')
                .trim();
            }
            const hasInteractiveCard =
              hasIframe ||
              Boolean(
                Array.from(el.querySelectorAll('button')).find((b) => !reader.inside(b) &&
                  /(打开预览|预览|Preview|运行|查看详情)/i.test((b.innerText || '').trim())
                )
              );

            const style = window.getComputedStyle(el);
            const bg = style.backgroundColor || '';
            const looksLikeUserText =
              /^你[:：]\\s*\\n/.test(cleanText) ||
              /^【来自手机飞书的(?:新需求|消息|选项确认)】/.test(cleanText) ||
              /^【(?:MuseDeck|FMC)\\s*调度协议/i.test(cleanText) ||
              /^【(?:用户已|FMC\\s*工作流|工作流自动回执|⚡\\s*CLI\\s*额度|额度恢复|额度冷却)/.test(cleanText) ||
              cleanText.includes('仍在发送中');
            const distFromColLeft = rect.left - chatColLeft;
            const distFromColRight = chatColRight - rect.right;
            const chatColWidth = Math.max(300, chatColRight - chatColLeft);
            const isRightAligned = distFromColRight + 28 < distFromColLeft;
            const isUser = !own && !parts.options.length && (
              looksLikeUserText ||
              isRightAligned ||
              bg.includes('180, 213') ||
              bg.includes('173, 216') ||
              bg.includes('59, 130') ||
              distFromColLeft > chatColWidth * 0.42);
            const normalizedText = isUser
              ? cleanText
                  .replace(/^你[:：]\\s*\\n+/, '')
                  .replace(/\\n+仍在发送中\\s*$/, '\\n（⏳ 正在发送中...）')
              : cleanText;

            const topBucket = Math.round(rect.top / 20);
            const dedupeKey =
              (isUser ? 'u' : 'm') +
              '::' +
              topBucket +
              '::' +
              cleanText +
              '::' +
              imgs.map((i) => i.src.slice(0, 96)).join(',') +
              '::' +
              videos.map((v) => v.src.slice(0, 96)).join(',') +
              '::' +
              actions.map((a) => a.id).join('|') + (own?.id || '');

            if (seenKeys.has(dedupeKey)) continue;
            seenKeys.add(dedupeKey);

            let msgTime = '';
            // Attachment timestamps and player durations are not message times.
            const timeEl = [!own && el.querySelector('time'), el.parentElement?.querySelector('time'),
              el.nextElementSibling?.querySelector?.('time')].find(t=>t && !reader.inside(t));
            if (timeEl) {
              msgTime = (timeEl.textContent || timeEl.getAttribute('datetime') || '').trim().slice(0, 24);
            }
            if (!msgTime && el.parentElement) {
              const sibText = Array.from(el.parentElement.children).filter(c=>!reader.inside(c))
                .map((c) => (c.textContent || '').trim())
                .find((t) => /^(?:今天|昨天)?\\s*\\d{1,2}:\\d{2}(?::\\d{2})?$/.test(t));
              if (sibText) msgTime = sibText;
            }

            if (!msgTime && timeDividers.length > 0) {
              // Find the closest time divider positioned above this message
              let nearest = '';
              for (const td of timeDividers) {
                if (td.top <= rect.top + 8) nearest = td.text;
                else break;
              }
              if (nearest) msgTime = nearest;
            }

            const hasPodcastLabel = /(?:^|\\n)\\s*(?:播客|Podcast|Audio\\s*Overview|音频简报)\\s*(?:\\n|$)/i.test(cleanText);
            const timeMatches = cleanText.match(/\\b\\d{1,2}:\\d{2}\\b/g) || [];
            const hasPodcastControls =
              Boolean(el.querySelector('audio, input[type="range"], [role="slider"]')) ||
              /(?:^|\\n)\\s*(?:0\\.5|0\\.75|1|1\\.25|1\\.5|1\\.75|2)(?:\\.0)?x\\s*(?:\\n|$)/i.test(cleanText) ||
              timeMatches.length >= 2;
            const isPodcastCard = own?.kind==='podcast' || (!own && !parts.attachments.length && !isUser && hasPodcastLabel && hasPodcastControls && cleanText.length<=600);

            let podcastCard = undefined;
            if (isPodcastCard) {
              const pid=own?.id || reader.token(el,'podcast',cleanText.split('\\n')[0]);

              const podLines = cleanText
                .split('\\n')
                .map((l) => l.trim())
                .filter(
                  (l) =>
                    Boolean(l) &&
                    !/^(?:播客|Podcast|Audio\\s*Overview)$/i.test(l) &&
                    !/^\\d{1,2}:\\d{2}(?:\\s*\\/\\s*\\d{1,2}:\\d{2})?$/.test(l) &&
                    !/^(?:0\\.5|0\\.75|1|1\\.25|1\\.5|1\\.75|2)(?:\\.0)?x$/i.test(l) &&
                    !/^[+-]?(?:10|15|30)$/.test(l)
                );
              const podTitle = (own?.title || podLines[0] || 'Muse 音频播客').slice(0, 100);
              const nonZeroTimes = timeMatches.filter((t) => !/^0+:00$/.test(t));
              const durationText =
                nonZeroTimes.length > 0
                  ? nonZeroTimes[nonZeroTimes.length - 1]
                  : timeMatches.length > 0
                    ? timeMatches[timeMatches.length - 1]
                    : undefined;

              let coverUrl = '';
              for (const imEl of Array.from(el.querySelectorAll('img'))) {
                const ir = imEl.getBoundingClientRect();
                if (Math.max(ir.width, imEl.naturalWidth || 0) >= 24 && Math.max(ir.height, imEl.naturalHeight || 0) >= 24) {
                  let cs = imEl.currentSrc || imEl.src || '';
                  if (cs.startsWith('blob:')) cs = await blobToDataUrl(cs);
                  if (cs) {
                    coverUrl = cs;
                    break;
                  }
                }
              }

              let podAudioUrl = audios.length > 0 ? audios[0].src : '';
              if (!podAudioUrl) {
                const audioLink = links.find((lk) => /\\.(?:mp3|m4a|wav|ogg|aac|opus)(?:[?#]|$)/i.test(lk.href));
                if (audioLink) podAudioUrl = audioLink.href;
              }
              if (!podAudioUrl) {
                // Inspect React Fiber props on card & nearby ancestors for audioUrl / mediaUrl / src
                const findAudioInObj = (obj, depth) => {
                  if (!obj || typeof obj !== 'object' || depth > 4) return '';
                  for (const k of Object.keys(obj)) {
                    const v = obj[k];
                    if (typeof v === 'string') {
                      if (
                        /^https?:\\/\\//i.test(v) &&
                        (/audio|podcast|speech|tts|voice/i.test(k) ||
                          /\\.(?:mp3|m4a|wav|ogg|aac|opus)(?:[?#]|$)/i.test(v) ||
                          /(?:podcast|audio_overview|tts|speech)/i.test(v))
                      ) {
                        return v;
                      }
                    } else if (v && typeof v === 'object' && !Array.isArray(v) && depth < 3) {
                      if (k === 'children' || k === 'ref' || k === '_owner' || k === 'stateNode') continue;
                      const nested = findAudioInObj(v, depth + 1);
                      if (nested) return nested;
                    }
                  }
                  return '';
                };
                try {
                  const fk = Object.keys(el).find(
                    (k) => k.startsWith('__reactFiber$') || k.startsWith('__reactProps$')
                  );
                  let cur = fk ? el[fk] : null;
                  for (let step = 0; cur && step < 12 && !podAudioUrl; step++) {
                    podAudioUrl =
                      findAudioInObj(cur.memoizedProps || cur, 0) ||
                      findAudioInObj(cur.pendingProps, 0);
                    cur = cur.return || null;
                  }
                } catch {}
              }

              podcastCard = {
                id: pid,
                title: podTitle,
                subtitle: /Podcast/i.test(cleanText) && !cleanText.includes('播客') ? 'Podcast' : '播客',
                durationText,
                coverUrl: coverUrl || undefined,
                audioUrl: podAudioUrl || undefined
              };
            }

            // Some compact cards use line breaks instead of a separate badge node.
            const lines=normalizedText.split('\\n').map(t=>t.trim()).filter(Boolean);
            const end=lines.at(-1)||'';
            const flatTitle=lines.at(-2)||'';
            const flat=!own&&!isUser&&!podcastCard&&!parts.attachments.length&&!parts.options.length&&flatTitle&&flatTitle.length<=180&&
              !el.closest('table,[role="table"]') && !el.querySelector('pre,code,table,[role="table"]') && (el.matches('button,a,[role="button"]')||el.querySelector('img[src*="/media/markdown."],iframe'));
            const flatKind=flat && (/^(?:MD|Markdown)$/i.test(end)?'md':/^(?:空间|Space)$/i.test(end)?'space':'');
            let spaceCard = own?.kind==='space' ? {id:own.id,title:own.title}:undefined;
            let mdCard = own?.kind==='md' ? {id:own.id,title:own.title}:undefined;
            if(flatKind){
              const card={id:reader.token(el,flatKind,flatTitle),title:flatTitle};
              if(flatKind==='md')mdCard=card;else spaceCard=card;
            }
            // If no separate attachment node exists, retain the text surrounding the player.
            const body = own ? '' : podcastCard ? podLinesForBody(cleanText,podcastCard.title) : normalizedText;
            function podLinesForBody(value,title) {
              return value.split('\\n').filter(l=>l.trim()!==title&&!/^(?:播客|Podcast|Audio Overview|音频简报|\\d{1,2}:\\d\\d.*|[\\d.]+[x×]|播放|暂停)$/i.test(l.trim())).join('\\n').trim();
            }
            const extraLinks = links.filter(link => !parts.inlineHrefs.has(link.href));
            extracted.push({
              role: isUser ? 'user' : 'muse',
              text: flatKind ? lines.slice(0,-2).join('\\n') : body,
              time: msgTime || undefined,
              _top: Math.round(rect.top),
              _el: el,
              images: !own && !podcastCard && imgs.length > 0 ? imgs : undefined,
              videos: videos.length > 0 ? videos : undefined,
              audios: !podcastCard && audios.length > 0 ? audios : undefined,
              links: !own && extraLinks.length > 0 ? extraLinks.slice(0, 6) : undefined,
              actions: !isUser && !flatKind && !podcastCard && actions.length > 0 ? actions.slice(0, 100) : undefined,
              hasInteractiveCard: !isUser && !own && !flatKind && !podcastCard && hasInteractiveCard || undefined,
              spaceCard,
              mdCard,
              podcastCard
            });
          }

          // Deduplicate nested DOM wrappers ONLY (never drop a separate chronological message whose text happens to be a substring of another message!)
          const filtered = extracted.filter((item, idx) => {
            return !extracted.some((other, j) => {
              if (j === idx) return false;
              const isDomAncestor = Boolean(other._el && item._el && other._el !== item._el && other._el.contains(item._el));
              const isSameSpotSameRole =
                other.role === item.role && Math.abs((other._top ?? 0) - (item._top ?? 0)) <= 16;
              if (!isDomAncestor && !isSameSpotSameRole) return false;
              if (item.spaceCard || item.mdCard || item.podcastCard || other.spaceCard || other.mdCard || other.podcastCard) {
                if (isDomAncestor && !item.spaceCard && !item.mdCard && !item.podcastCard && (other.spaceCard||other.mdCard||other.podcastCard))return true;
                return false;
              }
              if (item.actions?.some(a=>!other.actions?.some(b=>b.id===a.id)))return false;
              const otherTextLen = other.text.length;
              const itemTextLen = item.text.length;
              const otherMediaCount =
                (other.images?.length || 0) +
                (other.videos?.length || 0) +
                (other.audios?.length || 0) +
                (other.actions?.length || 0);
              const itemMediaCount =
                (item.images?.length || 0) +
                (item.videos?.length || 0) +
                (item.audios?.length || 0) +
                (item.actions?.length || 0);
              const strictlyRicher =
                otherTextLen > itemTextLen ||
                (otherTextLen === itemTextLen && otherMediaCount > itemMediaCount) ||
                (isDomAncestor && otherTextLen === itemTextLen && otherMediaCount === itemMediaCount);
              if (!strictlyRicher) return false;
              const textCovered = !item.text || other.text.includes(item.text);
              const podcastCovered = !item.podcastCard || Boolean(other.podcastCard);
              const spaceCovered = !item.spaceCard || Boolean(other.spaceCard);
              const mdCovered = !item.mdCard || Boolean(other.mdCard);
              const imgsCovered =
                !item.images ||
                item.images.every((im) => other.images?.some((om) => om.src === im.src));
              const vidsCovered =
                !item.videos ||
                item.videos.every((vi) => other.videos?.some((ov) => ov.src === vi.src));
              return textCovered && podcastCovered && spaceCovered && mdCovered && imgsCovered && vidsCovered;
            });
          });
          // Sort strictly top-to-bottom by visual Y coordinate so chronological order is always preserved
          filtered.sort((a, b) => (a._top ?? 0) - (b._top ?? 0));
          return {
            messages: filtered.slice(-80).map(({ _top, _el, ...rest }) => rest),
            hasPendingPermission
          };
        })();
      `;
}

export function buildMuseClickScript(actionId:string){
  if(!/^fmc-action-\d+-\d+-\d+$/.test(actionId))throw Error('无效选项');
  return `(async () => {
          const el = document.querySelector('[data-fmc-action-id=${JSON.stringify(actionId)}]');
          if (!(el instanceof HTMLElement) || el.matches(':disabled') || el.closest('[aria-disabled="true"],[inert],[hidden]')) return {ok:false,label:''};
          const choice=el.matches('input,[role="radio"],[role="checkbox"],[role="option"],[aria-pressed]');
          if(choice){
            const current=el instanceof HTMLInputElement?el.checked:el.matches('[aria-checked="true"],[aria-selected="true"],[aria-pressed="true"],[data-state="checked"]');
            if(el.dataset.fmcChecked!==String(current))return {ok:false,label:''};
          }
          // Invalidate before click so simultaneous clients cannot toggle twice.
          el.removeAttribute('data-fmc-action-id');
          const label = (el.innerText || el.getAttribute('aria-label') || '').trim();
          el.scrollIntoView({ block: 'center' });
          el.click();
          // Both clients read the updated DOM as soon as this promise resolves.
          if(choice) await new Promise(resolve=>setTimeout(resolve,150));
          return { ok: true, label:choice?'':label };
        })()`;
}
