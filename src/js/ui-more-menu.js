// ---- 더 보기 메뉴, Markdown 내보내기 ---------------------------------------------
let mdRawTags = false // 파일로 내보낼 때: Markdown에 없는 밑줄·형광펜을 <u> <mark>로 남긴다(가져올 때 되살아난다)
/** 글자 그대로여야 할 기호가 서식으로 읽힐 때만 \를 붙인다(가져오기의 mdInline이 그대로 읽으면 건드리지 않는다). */
function mdEsc(t) {
  if (!/[\\`*_[\]$~<]/.test(t) || mdInline(t, true) === sanitizeInline(escapeHtml(t))) return t
  return t.replace(/[\\`*_[\]$~<]/g, '\\$&')
}
/** 문단의 첫머리가 제목·목록·인용·구분선·코드 울타리로 읽히지 않게. list: 목록 항목의 글(할 일 표기만 막는다) */
function mdLineEsc(t, list = false) {
  return (list ? /^\[[ xX]?\]\s/ : /^(#{1,6}\s|[-*+]\s|\d+[.)]\s|>|\[[ xX]?\]\s|`{3,}|~{3,}|\$\$|!\[|(-{3,}|\*{3,}|_{3,})\s*$)/).test(t) ? t.replace(/^(\d+)?/, '$1\\') : t
}
function inlineMd(html) {
  const d = INERT.createElement('div')
  d.innerHTML = html || ''
  const wrap = { B: '**', I: '*', S: '~~' }
  // hard: 감싼 서식 기호(** * ~~) 안에서는 같은 기호를 늘 글자로 적는다(**a*b** 가 잘못 닫히지 않게)
  const text = (t, hard) => { const e = mdEsc(t); return e !== t || !hard ? e : t.replace(new RegExp(`[${hard}]`, 'g'), '\\$&') }
  const walk = (n, hard = '') => Array.from(n.childNodes).map((c) => {
    if (c.nodeType === 3) return text(c.data, hard)
    if (c.nodeName === 'BR') return '  \n'
    if (c.nodeName === 'CODE') return '`' + c.textContent + '`'
    if (mdRawTags && (c.nodeName === 'U' || c.nodeName === 'MARK')) { const t = c.nodeName.toLowerCase(); return `<${t}>${walk(c, hard)}</${t}>` }
    if (c.nodeName === 'SPAN' && c.hasAttribute('data-tex')) return '$' + c.getAttribute('data-tex') + '$'
    if (wrap[c.nodeName]) return wrap[c.nodeName] + walk(c, hard + (c.nodeName === 'S' ? '~' : '*')) + wrap[c.nodeName]
    if (c.nodeName === 'A') { const p = c.getAttribute('data-page') && pageById(c.getAttribute('data-page')); return `[${p ? p.title || tt('제목 없음') : walk(c, hard)}](${c.getAttribute('href')})` }
    return walk(c, hard)
  }).join('')
  return walk(d)
}
function pageToMarkdown(p) {
  const head = '# ' + (p.title || tt('제목 없음')) + '\n\n'
  if (p.db) return head + dbToMarkdown(p) + '\n'
  const props = isRowPage(p) ? rowPropsMarkdown(p) : ''
  return head + (props ? props + '\n\n' : '') + blocksToMarkdown(p.blocks) + '\n'
}
function blocksToMarkdown(list) {
  list = flattenBoxes(exportFlatten(list))
  const base = list.length ? Math.min(...list.map(indentOf)) : 0, all = list
  const out = []
  let prevList = false
  for (const b of list) {
    const pad = '  '.repeat(Math.max(0, indentOf(b) - base)), t = inlineMd(b.html)
    let line, list = false
    switch (b.type) {
      case 'h1': line = '# ' + t; break
      case 'h2': line = '## ' + t; break
      case 'h3': line = '### ' + t; break
      case 'bullet': case 'toggle': line = pad + '- ' + mdLineEsc(t, true); list = true; break
      case 'number': line = pad + '1. ' + mdLineEsc(t, true); list = true; break
      case 'todo': line = pad + `- [${b.checked ? 'x' : ' '}] ` + t; list = true; break
      case 'quote': line = pad + '> ' + t; break
      case 'callout': line = pad + `> ${iconText(b.icon, '💡')} ` + t; break
      case 'code': line = '```' + (b.lang || '') + '\n' + (b.text || '') + '\n```' + (b.caption ? '\n\n' + inlineMd(b.caption) : ''); break
      case 'divider': line = '---'; break
      case 'button': line = pad + '`[' + buttonText(b) + ']`'; break
      case 'image': line = /^(https?:|[^:]*$)/.test(b.src || '') ? `![${htmlToText(b.caption)}](${b.src})` : tt('*(이미지: {caption})*', { caption: htmlToText(b.caption) || tt('첨부') }); break
      case 'bookmark': case 'video': case 'audio': case 'file': case 'pdf': case 'embed': line = pad + mediaMarkdown(b); break
      case 'page': { const q = pageById(b.page); line = `[${q ? q.title || tt('제목 없음') : tt('삭제된 페이지')}](#p/${b.page})`; break }
      case 'database': { const d = blockDb(b); line = d ? (d.title ? `**${d.title}**\n\n` : '') + dbToMarkdown(d, Array.isArray(b.views) ? b.id : '') : ''; break }
      default: { const def = BLOCK_DEFS[b.type]; line = def ? (def.md ? def.md(b, pad, all) : null) : pad + mdLineEsc(t) }
    }
    if (line == null) continue
    out.push((out.length && !(list && prevList) ? '\n' : '') + line)
    prevList = list
  }
  return out.join('\n')
}
/** 다른 앱에 붙여 넣을 HTML. 이어지는 목록은 <ul>/<ol>로 묶고 들여쓰기는 안쪽 목록으로. */
function blocksToHtml(list) {
  list = flattenBoxes(exportFlatten(list))
  const base = list.length ? Math.min(...list.map(indentOf)) : 0
  const stack = []
  let out = ''
  const closeTo = (ind, tag) => {
    while (stack.length) {
      const top = stack[stack.length - 1]
      if (top.ind > ind || (top.ind === ind && top.tag !== tag)) out += `</${stack.pop().tag}>`
      else break
    }
  }
  for (const b of list) {
    const ind = Math.max(0, indentOf(b) - base), html = b.html || ''
    const tag = b.type === 'number' ? 'ol' : LIST_TYPES.has(b.type) ? 'ul' : ''
    if (tag) {
      closeTo(ind, tag)
      if (!stack.length || stack[stack.length - 1].ind < ind) { out += `<${tag}>`; stack.push({ tag, ind }) }
      out += `<li>${b.type === 'todo' ? (b.checked ? '[x] ' : '[ ] ') : ''}${html}</li>`
      continue
    }
    closeTo(-1)
    switch (b.type) {
      case 'h1': case 'h2': case 'h3': out += `<${b.type}>${html}</${b.type}>`; break
      case 'quote': out += `<blockquote>${html}</blockquote>`; break
      case 'callout': out += `<aside>${escapeHtml(iconText(b.icon, '💡'))} ${html}</aside>`; break
      case 'code': out += `<pre><code${b.lang ? ` class="language-${escapeHtml(b.lang)}"` : ''}>${escapeHtml(b.text || '')}</code></pre>${b.caption ? `<p><small>${b.caption}</small></p>` : ''}`; break
      case 'divider': out += '<hr>'; break
      case 'button': out += `<p>[${escapeHtml(buttonText(b))}]</p>`; break
      case 'image': { const src = resolveSrc(b.src); if (src) out += `<figure><img src="${escapeHtml(src)}"${imageExportAttrs(b)}>${b.caption ? `<figcaption>${b.caption}</figcaption>` : ''}</figure>`; break }
      case 'bookmark': case 'video': case 'audio': case 'file': case 'pdf': case 'embed': out += mediaHtml(b); break
      case 'page': { const q = pageById(b.page); out += `<p>📄 ${escapeHtml(q ? q.title || tt('제목 없음') : tt('삭제된 페이지'))}</p>`; break }
      case 'database': { const d = blockDb(b); if (d) out += (d.title ? `<h3>${escapeHtml(d.title)}</h3>` : '') + dbToHtml(d, Array.isArray(b.views) ? b.id : ''); break }
      default: { const def = BLOCK_DEFS[b.type]; out += def ? (def.html ? def.html(b, list) : '') : `<p>${html}</p>` }
    }
  }
  closeTo(-1)
  return out
}
function openMoreMenu(anchor) {
  if (trashMoreMenu(anchor)) return
  openMenu(anchor.getBoundingClientRect(), [
    ...pageLookItems(anchor),
    { section: tt('페이지', null, 'menu') },
    moreMenuFav(),
    { label: tt('페이지 검색'), icon: '🔍', hint: 'Ctrl+P', action: openSearch },
    { label: tt('댓글 보기'), icon: '💬', hint: cmCountHint(), action: () => cmOpenPanel(anchor) },
    { label: tt('이 페이지를 Markdown으로 복사'), icon: 'M', action: () => copyText(pageToMarkdown(curPage()), tt('Markdown을 복사했습니다')) },
    ...moreMenuPageX(),
    hiddenDocumentMenuItem(anchor),
  ].filter(Boolean), { keyboard: true })
  decorateMoreMenu(anchor)
}

function hiddenDocumentMenuItem(anchor) {
  if (document.body.classList.contains('side-hidden')) {
    return { label: tt('문서 설정'), icon: 'settings', action: () => openDocumentMenu(anchor) }
  }
}
function openDocumentMenu(anchor) {
  const rect = (anchor === ui.wsName ? anchor.closest('.ws') : anchor).getBoundingClientRect()
  const items = [
    // 테마 · 언어 · AI · 업데이트 같은 앱 설정은 설정 창 하나에 모았다(settings.js). 다른 언어를 쓰는 사람도 찾게 영어를 함께 적는다
    { label: tt('설정') + (UI_LANG === 'en' ? '' : ' · Settings'), icon: 'settings', hint: tt('테마 · 언어 · AI · 업데이트') + ' · ' + shortcutLabel('Ctrl+,'), action: () => openSettings() },
    { section: tt('문서') },
    { label: tt('이름 바꾸기'), icon: '✎', action: beginDocRename },
    S.mode === 'edit' && { label: tt('아이콘 바꾸기'), icon: 'smile', action: () => pickDocIcon(anchor === ui.wsName ? ui.wsIcon : anchor) },
    S.mode === 'edit' && peopleOf().length && { label: tt('구성원…'), icon: 'users', hint: tt('이름 고치기'), action: () => void openPeopleDialog() },
    { section: tt('문서 작업') },
    { label: tt('새 문서…'), icon: 'square-pen', hint: tt('빈 문서 · 독립된 파일'), action: startNewDocument },
    { label: tt('사본 다운로드'), icon: 'save', hint: tt('지금 내용이 담긴 새 HTML 파일'), action: downloadCopy },
    S.mode === 'edit' && { label: tt('문서 나누기…'), icon: 'copy', hint: tt('페이지 일부를 새 HTML 파일로 옮기기'), action: () => void splitFlow() },
    { label: tt('내보내기…'), icon: 'upload', hint: 'offidia · Markdown · PDF', action: openExportDialog },
    { label: tt('가져오기…'), icon: 'download', hint: tt('Markdown · 노션(zip · API) · Word · Evernote · offidia 문서'), action: openImportDialog },
    ...moreMenuDocX(),
    ((!F.handle && cloudLink()) || (S.mode === 'view' && F.handle?.cloud)) && { label: cloudLocalEditLabel(), icon: 'cloud-off', action: cloudEditLocally },
    // 잇기만 여기에. 파일을 쓸 수 있는 브라우저나 WebDAV 서버가 내준 페이지는 연결 안내(파일 선택 · 서버 · 클라우드…), 아니면 바로 클라우드.
    // 이은 뒤의 메뉴(끊기 · 열 때 바로 연결)는 오른쪽 위 상태 표시를 눌러 연다(sync-file.js의 openConnMenu).
    (!F.handle || window.offidiaMobile) && { label: tt('클라우드 / 파일 / WebDAV에 연결…'), icon: 'cloud', hint: tt('실시간 저장'), action: () => {
      if (!window.offidiaMobile) {
        void cloudConnectFlow(cloudLink(), null, true).then(ok => { if (ok) setMode('edit') })
        return
      }
      const connections = window.offidiaMobile.connectionMenu()
      openMenu(rect, connections.filter(Boolean), { keyboard: true, cls: 'doc-menu' })
    } },
  ]
  if (window.offidiaMobile) items.push(...window.offidiaMobile.documentMenu())
  const opened = openMenu(rect, items.filter(Boolean), { keyboard: true, cls: 'doc-menu', minWidth: ui.sidebar.offsetWidth - 16,
    onClose: () => anchor.setAttribute('aria-expanded', 'false') })
  if (opened) anchor.setAttribute('aria-expanded', 'true')
}

