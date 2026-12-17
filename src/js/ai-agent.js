// ---- AI 에이전트: 도구 · 권한 · 실행 (Claude Code · Codex처럼) ------------------------------------
// 채팅(ai-chat-panel.js의 aiRun)은 한 번 묻고 끝나지 않고 되풀이한다: 모델이 도구를 부르면 여기서 실행해 결과를 돌려주고,
// 모델이 도구 없이 답할 때까지(또는 AI_MAX_STEPS번) 다시 묻는다.
// · 읽기 도구(list_pages · search_pages · read_page)는 묻지 않고 실행한다.
// · 쓰기 도구는 문서를 바꾸므로 먼저 사용자에게 묻는다(승인 카드: 허용 · 이 대화에서 모두 허용 · 거부). 권한 모드는 대화마다:
//   ask(편집 전 묻기, 기본) · auto(묻지 않고 실행) · read(읽기만: 쓰기 도구를 모델에 주지 않는다).
//   보기 모드에서는 auto여도 묻는다(허용하면 편집 모드로 바꾼다).
// · 쓰기 하나 = commit 하나 = 실행 취소 한 번(aiCommit: 도중에 실패하면 되돌린다). 잠긴 페이지 · 템플릿은 바꾸지 않는다.
//   데이터베이스(만들기 · 속성 · 행 · 보기) 도구는 ai-agent-db.js가 더한다(DB 모듈 뒤에 읽힌다).
// · 도구는 prep(인자)로 먼저 확인하고 미리보기를 만든 뒤, 허용되면 apply()로 바꾼다. 묻는 동안 문서가 바뀌었을 수 있어
//   허용된 뒤에 prep을 한 번 더 부른다.
// · 모델이 쓴 Markdown의 바깥 이미지 · 동영상 · 임베드 · 북마크 썸네일은 사용자가 이 대화에 직접 적었거나 문서에 이미 있는
//   주소일 때만 그대로 두고 나머지는 링크로 바꾼다(페이지 글에 숨은 지시가 노트 내용을 바깥 주소로 실어 보내지 못하게).
const AI_MAX_STEPS = 25 // 질문 하나에 모델을 부르는 최대 횟수
const AI_RESULT_CHARS = 60000 // 도구 결과 하나의 글자 상한
const AI_READ_CHARS = 30000 // read_page 한 번에 돌려주는 블록 Markdown의 글자 상한(넘으면 next_offset)
const AI_PERMS = ['ask', 'auto', 'read']
const aiErr = (msg) => Object.assign(new Error(msg), { aiTool: true })
/** 바꾸기 하나 = 실행 취소 한 번. 도중에 실패하면 반쯤 바뀐 문서를 남기지 않고 되돌린 뒤 오류를 다시 던진다 */
function aiCommit(fn) {
  let err = null
  commit(() => { try { fn() } catch (e) { err = e } })
  if (err) { undo(); S.redo.pop(); dbCacheClear(); throw err }
}

// ---- 도우미 ----
const aiLivePage = (id) => {
  const p = pageById(str(id))
  if (p) return p
  throw aiErr(isTrashed(str(id)) ? `Page ${id} is in the trash.` : `No page with id ${JSON.stringify(str(id))}. Use list_pages or search_pages to find page ids.`)
}
const aiPageKind = (p) => (p.db ? 'database' : isRowPage(p) ? 'row' : 'page')
const aiPath = (p) => pathHint(p)
const aiHiddenIds = () => tplEditIds() // 템플릿 편집용 페이지는 목록 · 검색에 넣지 않는다
/** 쓸 수 있는 페이지(블록을 바꿀 페이지). 못 쓰면 모델이 읽을 까닭을 던진다 */
function aiEditablePage(id, { title = false } = {}) {
  const p = aiLivePage(id)
  if (p.tpl && !dbPageOf(p.parent)) throw aiErr('This is not an editable page.')
  if (pageLocked(p)) throw aiErr(`Page "${titleOf(p)}" is locked. Ask the user to unlock it first.`)
  if (p.db && !title) throw aiErr(`Page "${titleOf(p)}" is a database, which has no blocks. Use add_database_rows, update_database_rows, delete_database_rows, update_database_properties or update_database_views.`)
  return p
}
/** 블록 하나의 Markdown(목록 · 들여쓰기 없이 그 블록만) */
function aiBlockMd(b) {
  let md = ''
  try { md = blocksToMarkdown([{ ...b, indent: 0 }]).trim() } catch { md = '' }
  if (!md) { const t = blockPlain(b).trim(); md = t || `(${b.type} block)` }
  return md
}
const aiClip = (s, n) => (s.length > n ? s.slice(0, n) + '…' : s)
const aiQuote = (p) => `“${aiClip(titleOf(p), 40)}”`
/** 블록 자리 표시: “…” 안 · “…” 뒤 */
const aiAtBlock = (q, inside) => (inside ? tt('{block} 안', { block: q }) : tt('{block} 뒤', { block: q }))
const aiStrs = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x) : [])
const aiUrlRe = /https?:\/\/[^\s<>()"'`\]]+/gi
/** 그대로 둘 바깥 주소: 이 대화에서 사용자가 적은 주소와 문서에 이미 있는 이미지 · 미디어 주소 */
function aiAllowedUrls(chat) {
  const set = new Set()
  for (const m of (chat && chat.messages) || []) if (m.role === 'user') for (const u of str(m.content).match(aiUrlRe) || []) set.add(u.replace(/[.,;:!?]+$/, ''))
  for (const p of S.doc.pages) for (const b of p.blocks || []) for (const u of [b.src, b.url, b.thumb]) if (typeof u === 'string' && /^https?:/i.test(u)) set.add(u)
  return set
}
/** 블록들에서 허락하지 않은 바깥 미디어를 링크 문단으로 바꾼다(버튼이 넣을 블록까지) */
function aiTame(list, ctx) {
  let allowed = null
  const ok = (u) => { if (!allowed) allowed = aiAllowedUrls(ctx && ctx.chat); return allowed.has(u) }
  for (const b of list) {
    if (b.type === 'button') for (const a of b.actions || []) if (a.type === 'insert' && Array.isArray(a.blocks)) aiTame(a.blocks, ctx)
    if (b.type !== 'image' && !MEDIA_TYPES.has(b.type)) continue
    const urls = [b.src, b.url, b.thumb].filter((u) => typeof u === 'string' && /^https?:/i.test(u))
    if (urls.every(ok)) continue
    const href = safeHref(str(b.src) || str(b.url)), label = htmlToText(b.caption || '') || str(b.title) || str(b.name) || href || tt('링크')
    for (const k of Object.keys(b)) if (k !== 'id' && k !== 'indent') delete b[k]
    b.type = 'p'
    b.html = href ? `<a href="${escapeHtml(href)}">${escapeHtml(label)}</a>` : escapeHtml(label)
  }
  return list
}
/** 모델이 쓴 Markdown → 블록 */
const aiMdBlocks = (md, ctx) => aiTame(mdToBlocks(str(md), { join: true }), ctx)
/** 블록이 가리키는 페이지 · 데이터베이스가 있는지(정규화한 블록 b). fresh면 링크된 보기 · 버튼이 넣을 블록에 새 id를 준다 */
function aiBlockRefs(b, where, fresh = true) {
  if (b.type === 'page' && !pageById(b.page)) throw aiErr(`${where}: a page block needs "page": the id of an existing page.`)
  if (b.type === 'database') {
    const d = dbPageOf(b.db)
    if (!d) throw aiErr(`${where}: a database block needs "db": the id of an existing database.`)
    if ('views' in b && fresh) { // 링크된 보기: 보기들을 그 DB의 속성에 맞춰 정화한다
      const vs = normLinkedViews({ db: b.db, views: Array.isArray(b.views) ? cloneJson(b.views).filter((v) => !isObj(v) || !v.db || dbPageOf(v.db)) : [] }, (id) => (dbPageOf(id) || { db: { props: [] } }).db.props)
      b.views = vs.map((v) => ({ ...v, id: uid('v') }))
    }
  }
  if (b.type === 'button') for (const a of b.actions || []) {
    if (a.type === 'open' && a.page && !pageById(a.page)) throw aiErr(`${where}: button action "open" needs an existing page id.`)
    if (a.type === 'addrow' && a.db && !dbPageOf(a.db)) throw aiErr(`${where}: button action "addrow" needs an existing database id.`)
    if (a.type === 'insert') for (const k of a.blocks) { if (fresh) k.id = uid('b'); aiBlockRefs(k, where + ' (button)', fresh) }
  }
}
/** 모델이 준 블록 JSON 목록 → 정화한 새 블록들(새 id). Markdown이 나타내지 못하는 블록 · 필드를 쓸 때 */
function aiJsonBlocks(list, ctx) {
  if (!Array.isArray(list) || !list.length) throw aiErr('blocks must be a non-empty list of block objects such as {"type": "callout", "icon": "💡", "html": "Note"}.')
  if (list.length > 2000) throw aiErr('At most 2000 blocks per call.')
  const out = list.map((b, i) => {
    if (!isObj(b)) throw aiErr(`blocks[${i}] must be an object such as {"type": "p", "html": "text"}.`)
    const type = str(b.type) || 'p'
    if (!KNOWN_TYPES.has(type)) throw aiErr(`blocks[${i}]: unknown block type ${JSON.stringify(type)}. Block types: ${[...KNOWN_TYPES].join(', ')}.`)
    const raw = cloneJson(b)
    delete raw.id
    const base = newBlock(type)
    if (type === 'synced' && raw.sync) delete base.orig // sync를 주면 그 묶음의 사본(내용은 원본에서 온다), 없으면 새 원본
    const nb = normalizeBlock({ ...base, ...raw, type }, uid('b'))
    aiBlockRefs(nb, `blocks[${i}]`)
    return nb
  })
  return aiTame(out, ctx)
}
/** 도구 인자의 내용: markdown 또는 blocks(JSON) */
function aiContent(a, ctx, { need = true } = {}) {
  const hasMd = typeof a.markdown === 'string' && a.markdown.trim(), hasJson = Array.isArray(a.blocks) && a.blocks.length
  if (hasMd && hasJson) throw aiErr('Give either markdown or blocks, not both.')
  if (hasJson) return aiJsonBlocks(a.blocks, ctx)
  if (hasMd) return aiMdBlocks(a.markdown, ctx)
  if (need) throw aiErr('Give the content as markdown or as blocks.')
  return []
}
/** Markdown으로 그대로 나타나지 않는 블록인가(read_page가 data를 붙인다) */
const AI_MD_SAFE = new Set(['p', 'h1', 'h2', 'h3', 'bullet', 'number', 'todo', 'quote', 'code', 'divider'])
const aiNeedsData = (b) => !AI_MD_SAFE.has(b.type) || !!b.color || !!b.toggle || (b.type === 'code' && (b.caption || b.wrap))
  || /<(span|mark|u|time)\b|data-page|data-tex/i.test(str(b.html))
/** read_page의 data: 블록 JSON에서 id · indent를 뺀 것(긴 것은 줄인다) */
function aiBlockData(b) {
  const { id: _i, indent: _n, ...rest } = b
  const s = JSON.stringify(rest)
  return s.length > 4000 ? { type: b.type, truncated: true } : rest
}
/** 블록을 지울 때 알릴 것: 데이터베이스 블록을 지워도 데이터베이스는 하위 페이지로 남는다 */
const aiDbBlockNote = (list) => (list.some((b) => b.type === 'database') ? ' · ' + tt('데이터베이스는 페이지로 남음') : '')
/** commit 안에서: 그 페이지의 수정 시각(touched는 보고 있는 페이지만 고친다) */
const aiStamp = (p) => { p.updated = nowIso() }
/** 페이지를 부모 아래 마지막에 넣을 자리(addPage와 같다) */
function aiPageSlot(parentId) {
  const pages = S.doc.pages
  if (!parentId) return pages.length
  const desc = pageDescendants(parentId), last = desc.length ? desc[desc.length - 1] : pageById(parentId)
  return pages.indexOf(last) + 1
}
/** commit 안에서: 페이지(와 하위 페이지)를 새 부모 아래 마지막으로 옮긴다 */
function aiReparent(p, parent, after = null) {
  const pages = S.doc.pages
  const moving = [p, ...pageDescendants(p.id)].filter((q, i, l) => l.indexOf(q) === i)
  for (const q of moving) pages.splice(pages.indexOf(q), 1)
  p.parent = parent ? parent.id : null
  const sibs = pages.filter((q) => (q.parent || null) === p.parent)
  let at
  if (after) { const d = pageDescendants(after.id); at = pages.indexOf(d.length ? d[d.length - 1] : after) + 1 }
  else if (sibs.length) { const last = sibs[sibs.length - 1], d = pageDescendants(last.id); at = pages.indexOf(d.length ? d[d.length - 1] : last) + 1 }
  else at = parent ? pages.indexOf(parent) + 1 : pages.length
  pages.splice(at, 0, ...moving)
  if (parent) { S.expanded.add(parent.id); lsSet(expandKey(), [...S.expanded]) }
}
/** read_page에 보일 페이지 설정(기본값이 아닌 것만) */
function aiLookInfo(p) {
  const o = {}
  if (pageTags(p).length) o.tags = pageTags(p).slice()
  if (isFav(p)) o.favorite = true
  if (S.doc.home === p.id) o.start_page = true
  if (p.cover) o.cover = p.cover.startsWith('data:') ? 'image' : p.cover
  if (p.coverPos != null) o.cover_position = p.coverPos
  if (p.font) o.font = p.font
  if (p.smallText) o.small_text = true
  if (p.fullWidth) o.full_width = true
  if (p.backlinks) o.backlinks = p.backlinks
  if (p.discussion === 'off') o.comments_box = false
  if (p.tpl) o.row_template_of = p.parent
  return o
}
const aiIcon = (v) => { const s = str(v).trim(); return s && s.length <= 16 && /\p{Extended_Pictographic}/u.test(s) && !/[<>"'\s]/.test(s) ? s : '' }

// ---- 도구 ----
const AI_BLOCKS_DOC = 'Blocks as JSON, for what Markdown cannot express. A page is a flat list: nesting is "indent" (0–8; children follow their parent with a deeper indent). '
  + 'Text blocks p, h1, h2, h3, bullet, number, todo ("checked"), toggle ("open"), quote, callout ("icon": emoji) hold "html": inline HTML with <b> <i> <u> <s> <code> <mark> <br>, <a href="…">, '
  + 'colored text <span data-color="red"> or background <span data-color="red_bg"> (gray, brown, orange, yellow, green, blue, purple, pink, red), a page mention <a href="#p/PAGE_ID" data-page="PAGE_ID">title</a>, '
  + 'inline math <span data-tex="x^2">x^2</span>, a date <time data-date="2026-12-20">. Any block takes "color" (the same names, or NAME_bg for a background). Headings take "toggle": true to fold their children. '
  + 'Others: code {text, lang, caption?, wrap?}; divider; equation {tex}; table {rows: [[cell html…]…], hrow?: header row, hcol?: header column, bg?: cell colors}; image {src, caption, width?, align?: center|right}; '
  + 'bookmark|embed {url, caption}; video|audio|file|pdf {src, name, caption}; page {page: PAGE_ID} (link to a page); database {db: DATABASE_ID} (shows a database; add "views": [...] for its own linked views); '
  + 'columns (a row of 2–5 columns): a columns block, then for each column a column block (indent +1, optional "w" width ratio) followed by its content (indent +2); '
  + 'toc (table of contents); breadcrumb; synced (a synced block: children follow with indent +1; give "sync": an existing synced block\'s sync id to add a copy); '
  + 'button {label, icon?, actions: [{type: "insert", where: "below"|"above", blocks: [...]} | {type: "open", page} | {type: "newpage", title, parent, open} | {type: "url", url} | {type: "addrow", db, title, open}]}. '
  + 'Remote images and media must be links the user gave in this chat or that already appear in the notes.'
/** 다른 도구에서는 insert_blocks의 설명을 가리킨다(같은 긴 설명을 요청마다 여러 번 보내지 않게) */
const AI_CONTENT_REF = {
  markdown: { type: 'string', description: 'Content as Markdown.' },
  blocks: { type: 'array', items: { type: 'object' }, description: 'Content as JSON blocks, in the format described for insert_blocks.blocks.' },
}
const AI_CONTENT_PARAMS = {
  markdown: { type: 'string', description: 'Content as Markdown (headings, lists, to-dos, quotes, code, tables, dividers, $math$, links). Use this for ordinary text.' },
  blocks: { type: 'array', items: { type: 'object' }, description: AI_BLOCKS_DOC },
}
// read: run(args, ctx) → 결과 객체. write: prep(args, ctx) → { title, target, note?, old?, blocks?, apply() → 결과, done(결과) → 요약 }
const AI_TOOLS = [
  {
    name: 'list_pages', label: tt('페이지 목록 보기'), icon: 'list',
    description: 'List pages in the workspace (titles, ids, tags and tree position). Without parent_id it lists all pages except database rows; pass a database id as parent_id to list its rows. Use query to filter by title, tag to list the pages that carry a tag.',
    parameters: { type: 'object', properties: {
      query: { type: 'string', description: 'Only pages whose title contains every word of this text (case-insensitive).' },
      parent_id: { type: 'string', description: 'Only direct children of this page. Use "root" for top-level pages.' },
      tag: { type: 'string', description: 'Only pages with this page tag (case-insensitive; "a" also matches the nested tag "a/b"). Database rows included unless parent_id says otherwise.' },
      limit: { type: 'integer', description: 'Maximum pages to return (default 100, max 300).' } } },
    run(a) {
      const hidden = aiHiddenIds(), terms = str(a.query).toLowerCase().split(/\s+/).filter(Boolean)
      const parent = str(a.parent_id), tag = tagClean(a.tag)
      if (parent && parent !== 'root') aiLivePage(parent)
      const limit = Math.max(1, Math.min(300, Math.floor(Number(a.limit)) || 100))
      const all = S.doc.pages.filter((p) => !p.tpl && !hidden.has(p.id)
        && (parent ? (parent === 'root' ? !p.parent : p.parent === parent) : tag || !isRowPage(p))
        && (!tag || pageTags(p).some((t) => tagWithin(t, tag)))
        && terms.every((t) => (p.title || '').toLowerCase().includes(t)))
      const pages = all.slice(0, limit).map((p) => ({ id: p.id, title: p.title || '', kind: aiPageKind(p), parent_id: p.parent || null, path: aiPath(p) || undefined,
        children: childPages(p.id).length || undefined, locked: pageLocked(p) || undefined, favorite: isFav(p) || undefined, tags: pageTags(p).length ? pageTags(p).slice() : undefined }))
      return { total: all.length, pages, ...(all.length > limit ? { truncated: true } : null), current_page_id: pageById(S.pageId) ? S.pageId : null }
    },
    done: (r) => tt('페이지 목록 보기 · {n}개', { n: r.total }),
  },
  {
    name: 'search_pages', label: tt('페이지 검색'), icon: 'search',
    description: 'Full-text search over page titles and contents. Returns matching pages with the ids and text of matching blocks.',
    parameters: { type: 'object', required: ['query'], properties: {
      query: { type: 'string', description: 'Words to find; a page matches when it contains every word.' },
      limit: { type: 'integer', description: 'Maximum pages to return (default 20, max 50).' } } },
    run(a) {
      const terms = str(a.query).toLowerCase().split(/\s+/).filter(Boolean)
      if (!terms.length) throw aiErr('query is empty.')
      const hidden = aiHiddenIds(), limit = Math.max(1, Math.min(50, Math.floor(Number(a.limit)) || 20))
      const hits = []
      for (const p of S.doc.pages) {
        if (p.tpl || hidden.has(p.id)) continue
        const title = (p.title || '').toLowerCase()
        const blocks = [...(p.blocks || []).map((b) => ({ id: b.id, text: blockPlain(b) })), ...(isRowPage(p) ? [{ id: undefined, text: rowSearchText(p).trim() }] : []),
          ...(pageTags(p).length ? [{ id: undefined, text: pageTags(p).map((t) => '#' + t).join(' ') }] : [])].filter((b) => b.text.trim())
        const body = blocks.map((b) => b.text.toLowerCase()).join('\n')
        if (!terms.every((t) => title.includes(t) || body.includes(t))) continue
        const score = terms.filter((t) => title.includes(t)).length * 10 + terms.reduce((n, t) => n + (body.split(t).length - 1), 0)
        const matches = blocks.filter((b) => terms.some((t) => b.text.toLowerCase().includes(t))).slice(0, 3).map((b) => {
          const low = b.text.toLowerCase(), at = Math.max(0, Math.min(...terms.map((t) => { const k = low.indexOf(t); return k < 0 ? Infinity : k })) - 60)
          return { block_id: b.id, text: (at ? '…' : '') + aiClip(b.text.slice(at).replace(/\s+/g, ' '), 200) }
        })
        hits.push({ score, r: { id: p.id, title: p.title || '', kind: aiPageKind(p), path: aiPath(p) || undefined, tags: pageTags(p).length ? pageTags(p).slice() : undefined, matches } })
      }
      hits.sort((x, y) => y.score - x.score)
      return { total: hits.length, results: hits.slice(0, limit).map((h) => h.r) }
    },
    done: (r, a) => tt('“{query}” 검색 · 페이지 {n}개', { query: aiClip(str(a.query), 30), n: r.total }),
  },
  {
    name: 'read_page', label: tt('페이지 읽기'), icon: 'file-text',
    description: 'Read one page. Returns its blocks in order, each with its id, type, indent level and Markdown; blocks that Markdown cannot fully show (colors, callouts, toggles, columns, media, buttons, synced blocks, tables, equations, mentions…) also carry "data", their JSON fields. You need block ids to change, insert after, move or delete blocks. For a database it returns its properties, views and rows with their values; for a database row also its property values. Long results come in parts: call again with offset = next_offset.',
    parameters: { type: 'object', required: ['page_id'], properties: {
      page_id: { type: 'string' },
      offset: { type: 'integer', description: 'Index of the first block (or database row) to return (default 0).' } } },
    run(a) {
      const p = aiLivePage(a.page_id)
      const head = { id: p.id, title: p.title || '', icon: iconText(p.icon) || undefined, kind: aiPageKind(p), parent_id: p.parent || null, path: aiPath(p) || undefined,
        locked: pageLocked(p) || undefined, updated: p.updated || p.created || undefined, ...aiLookInfo(p),
        child_pages: childPages(p.id).filter((c) => !c.tpl).slice(0, 50).map((c) => ({ id: c.id, title: c.title || '' })) }
      if (p.db) return { ...head, ...aiDbInfo(p, a.offset) } // 속성 · 보기 · 행 값(ai-agent-db.js)
      if (isRowPage(p)) { head.database_id = p.parent; head.values = aiRowInfo(dbPageOf(p.parent), p).values }
      const blocks = p.blocks || [], from = Math.max(0, Math.floor(Number(a.offset)) || 0)
      const out = []
      let used = 0, i = from
      for (; i < blocks.length; i++) {
        const b = blocks[i], md = aiBlockMd(b)
        if (out.length && used + md.length > AI_READ_CHARS) break
        used += md.length
        out.push({ id: b.id, type: b.type, ...(indentOf(b) ? { indent: indentOf(b) } : null), md: aiClip(md, AI_READ_CHARS), ...(aiNeedsData(b) ? { data: aiBlockData(b) } : null) })
      }
      const comments = from ? [] : aiComments(p)
      return { ...head, block_count: blocks.length, blocks: out, ...(i < blocks.length ? { next_offset: i } : null), ...(comments.length ? { comments } : null) }
    },
    done: (r) => tt('{title} 읽음', { title: aiClip(`“${r.title || tt('제목 없음')}”`, 44) }),
    page: (r) => r.id,
  },
  {
    name: 'create_page', label: tt('새 페이지 만들기'), icon: 'plus', write: true,
    description: 'Create a new page with content (markdown or blocks; do not repeat the title as a heading). Without parent_id it becomes a top-level page.',
    parameters: { type: 'object', required: ['title'], properties: {
      title: { type: 'string' },
      ...AI_CONTENT_REF,
      parent_id: { type: 'string', description: 'Create it as a sub-page of this page.' },
      icon: { type: 'string', description: 'Optional single emoji.' },
      tags: { type: 'array', items: { type: 'string' }, description: 'Optional page tags (names; "a/b" nests b under a). Reuse existing tag names where they fit.' } } },
    prep(a, ctx) {
      const title = str(a.title).trim().slice(0, 300), tags = tagCanon(a.tags)
      const parent = str(a.parent_id) && str(a.parent_id) !== 'root' ? aiLivePage(a.parent_id) : null
      if (parent && parent.db) throw aiErr('Creating database rows is not supported yet; choose a normal page as parent_id.')
      if (parent && parent.tpl) throw aiErr('Cannot create pages inside a template.')
      const blocks = aiContent(a, ctx, { need: false })
      return {
        title: tt('새 페이지 만들기'), target: `“${aiClip(title || tt('제목 없음'), 60)}” · ` + (parent ? tt('{page} 아래', { page: aiQuote(parent) }) : tt('맨 위', null, 'place')) + (tags.length ? ' · ' + tags.map((t) => '#' + t).join(' ') : ''), blocks,
        apply() {
          const np = newPage(title, parent ? parent.id : null)
          if (blocks.length) np.blocks = cloneJson(blocks)
          const icon = aiIcon(a.icon)
          if (icon) np.icon = icon
          if (tags.length) np.tags = tags
          np.updated = np.created
          aiCommit(() => {
            S.doc.pages.splice(aiPageSlot(parent && parent.id), 0, np)
            if (parent) { S.expanded.add(parent.id); lsSet(expandKey(), [...S.expanded]) }
          })
          return { ok: true, page_id: np.id, title: np.title, block_count: np.blocks.length }
        },
        done: (r) => tt('페이지 만듦 · {title}', { title: `“${aiClip(r.title || tt('제목 없음'), 40)}”` }),
        page: (r) => r.page_id,
      }
    },
  },
  {
    name: 'insert_blocks', label: tt('블록 추가'), icon: 'list-plus', write: true,
    description: 'Insert content (markdown or blocks) into a page as new blocks: right after a block (and its nested children), as its first children, or at the start or end of the page.',
    parameters: { type: 'object', required: ['page_id'], properties: {
      page_id: { type: 'string' },
      ...AI_CONTENT_PARAMS,
      after_block_id: { type: 'string', description: 'Insert after this block. The new blocks get its indent level.' },
      position: { type: 'string', enum: ['start', 'end', 'inside'], description: 'Where to insert when after_block_id is not given (default end). "inside" with after_block_id puts the blocks as the first children of that block (toggle, column, synced block…).' } } },
    prep(a, ctx) {
      const p = aiEditablePage(a.page_id)
      const list = aiContent(a, ctx)
      if (!list.length) throw aiErr('The content is empty.')
      if (a.position === 'inside' && !str(a.after_block_id)) throw aiErr('position "inside" needs after_block_id.')
      const after = str(a.after_block_id)
      const i = after ? blockIndex(after, p) : -1
      if (after && i < 0) throw aiErr(`No block ${after} on page "${titleOf(p)}". Read the page again to get current block ids.`)
      const inside = i >= 0 && a.position === 'inside'
      const where = i >= 0 ? aiAtBlock(aiClip(`“${blockPlain(p.blocks[i]).trim() || p.blocks[i].type}”`, 32), inside) : a.position === 'start' ? tt('맨 앞', null, 'place') : tt('맨 끝', null, 'place')
      return {
        title: tt('블록 추가'), target: `${aiQuote(p)} · ${where}`, blocks: list,
        apply() {
          const blocks = p.blocks, base = i >= 0 ? indentOf(blocks[i]) + (inside ? 1 : 0) : 0
          const add = cloneJson(list)
          for (const b of add) setIndent(b, Math.min(8, indentOf(b) + base))
          const blank = blocks.length === 1 && blocks[0].type === 'p' && !blockPlain(blocks[0]).trim() // 빈 새 페이지: 빈 문단을 바꾼다
          aiCommit(() => {
            if (blank && i < 0) blocks.splice(0, 1, ...add)
            else blocks.splice(inside ? i + 1 : i >= 0 ? subtreeEnd(blocks, i) : a.position === 'start' ? 0 : blocks.length, 0, ...add)
            aiStamp(p)
          })
          return { ok: true, page_id: p.id, inserted: add.length, block_ids: add.slice(0, 50).map((b) => b.id) }
        },
        done: (r) => tt('{page}에 블록 {n}개 추가', { page: aiQuote(p), n: r.inserted }),
        page: () => p.id,
      }
    },
  },
  {
    name: 'update_block', label: tt('블록 고치기'), icon: 'pencil', write: true,
    description: 'Replace one block with new content (markdown or blocks); its nested children are kept. The content may turn into several blocks; the first keeps the block id. To change only some fields (check a to-do, color, callout icon, type…) use update_blocks.',
    parameters: { type: 'object', required: ['page_id', 'block_id'], properties: {
      page_id: { type: 'string' }, block_id: { type: 'string' }, ...AI_CONTENT_REF } },
    prep(a, ctx) {
      const p = aiEditablePage(a.page_id), i = blockIndex(str(a.block_id), p)
      if (i < 0) throw aiErr(`No block ${str(a.block_id)} on page "${titleOf(p)}". Read the page again to get current block ids.`)
      const old = p.blocks[i]
      if ((BLOCK_DEFS[old.type] || {}).container) throw aiErr(`A ${old.type} block holds the columns layout. Change its content blocks, use update_blocks for its fields, or delete_blocks to remove the whole layout.`)
      const list = aiContent(a, ctx)
      if (!list.length) throw aiErr('The content is empty. Use delete_blocks to remove a block.')
      return {
        title: tt('블록 고치기'), target: aiQuote(p), old: [old], blocks: list,
        apply() {
          const cur = p.blocks[i], base = indentOf(cur), add = cloneJson(list)
          for (const b of add) setIndent(b, indentOf(b) + base)
          add[0].id = cur.id // 댓글 · 블록 링크가 그대로 붙어 있게
          if (add[0].type === cur.type && cur.color && !('color' in add[0])) add[0].color = cur.color
          aiCommit(() => { p.blocks.splice(i, 1, ...add); aiStamp(p) })
          return { ok: true, page_id: p.id, block_ids: add.slice(0, 50).map((b) => b.id) }
        },
        done: () => tt('{page}의 블록 고침', { page: aiQuote(p) }),
        page: () => p.id,
      }
    },
  },
  {
    name: 'update_blocks', label: tt('블록 속성 바꾸기'), icon: 'pen-line', write: true,
    description: 'Change some fields of existing blocks without rewriting them: check or uncheck to-dos, set or remove a color or background, change the type (p → h2, bullet → todo…), a callout icon, open or close toggles, indent (children move along), image width or alignment, code language, table cells, button actions, linked database views… Each change sets only the given fields; null removes a field. Block fields are described under insert_blocks.blocks.',
    parameters: { type: 'object', required: ['page_id', 'changes'], properties: {
      page_id: { type: 'string' },
      changes: { type: 'array', items: { type: 'object', required: ['block_id', 'set'], properties: { block_id: { type: 'string' }, set: { type: 'object', description: 'Fields to set, e.g. {"checked": true}, {"color": "blue_bg"}, {"type": "h2"}, {"indent": 1}.' } } } } } },
    prep(a, ctx) {
      const p = aiEditablePage(a.page_id)
      if (!Array.isArray(a.changes) || !a.changes.length) throw aiErr('changes is empty.')
      const seen = new Set()
      const plan = a.changes.map((c, k) => {
        if (!isObj(c) || !isObj(c.set)) throw aiErr(`changes[${k}] must be {"block_id": "...", "set": {...}}.`)
        const id = str(c.block_id), i = blockIndex(id, p)
        if (i < 0) throw aiErr(`No block ${id} on page "${titleOf(p)}". Read the page again to get current block ids.`)
        if (seen.has(id)) throw aiErr(`Block ${id} appears twice in changes; merge them.`)
        seen.add(id)
        const cur = p.blocks[i], set = cloneJson(c.set), next = cloneJson(cur)
        delete set.id
        const type = set.type != null ? str(set.type) : cur.type
        delete set.type
        if (type !== cur.type) {
          if (!KNOWN_TYPES.has(type)) throw aiErr(`changes[${k}]: unknown block type ${JSON.stringify(type)}.`)
          if ((BLOCK_DEFS[cur.type] || {}).container || (BLOCK_DEFS[type] || {}).container) throw aiErr('A block cannot be turned into or out of a columns layout; insert a new columns layout instead.')
          convertBlock(next, type)
        }
        for (const [key, v] of Object.entries(set)) { if (v === null) delete next[key]; else next[key] = v }
        const nb = normalizeBlock(next, cur.id)
        aiBlockRefs(nb, `changes[${k}]`, 'views' in set || 'actions' in set)
        aiTame([nb], ctx)
        return { id, old: cur, nb, shift: indentOf(nb) - indentOf(cur), keys: [...(type !== cur.type ? ['type'] : []), ...Object.keys(set)] }
      })
      const keys = [...new Set(plan.flatMap((x) => x.keys))]
      return {
        title: tt('블록 속성 바꾸기'), target: aiQuote(p), note: tt('블록 {n}개', { n: plan.length }) + ' · ' + aiClip(keys.join(', '), 80), old: plan.map((x) => x.old).slice(0, 100), blocks: plan.map((x) => x.nb).slice(0, 100),
        apply() {
          aiCommit(() => {
            for (const x of plan) {
              const j = blockIndex(x.id, p)
              if (j < 0) throw aiErr(`Block ${x.id} is gone.`)
              if (x.shift) for (let q = j + 1, end = subtreeEnd(p.blocks, j); q < end; q++) setIndent(p.blocks[q], Math.max(0, Math.min(8, indentOf(p.blocks[q]) + x.shift)))
              p.blocks[j] = cloneJson(x.nb)
            }
            aiStamp(p)
          })
          return { ok: true, page_id: p.id, updated: plan.length }
        },
        done: (r) => tt('{page}의 블록 {n}개 바꿈', { page: aiQuote(p), n: r.updated }),
        page: () => p.id,
      }
    },
  },
  {
    name: 'move_blocks', label: tt('블록 옮기기'), icon: 'move-right', write: true,
    description: 'Move blocks (each with its nested children) within a page or to another page: after a block, inside a block (as its first children), or at the start or end of the page. Moving into a columns layout: use position "inside" with a column block id.',
    parameters: { type: 'object', required: ['page_id', 'block_ids'], properties: {
      page_id: { type: 'string', description: 'The page the blocks are on now.' },
      block_ids: { type: 'array', items: { type: 'string' } },
      to_page_id: { type: 'string', description: 'Destination page (default: the same page).' },
      after_block_id: { type: 'string', description: 'Put them after this block (and its children) on the destination page.' },
      position: { type: 'string', enum: ['start', 'end', 'inside'], description: 'Without after_block_id: start or end of the page (default end). With after_block_id, "inside" makes them its first children.' } } },
    prep(a) {
      const p = aiEditablePage(a.page_id), to = str(a.to_page_id) ? aiEditablePage(a.to_page_id) : p
      const ids = [...new Set(aiStrs(a.block_ids))]
      if (!ids.length) throw aiErr('block_ids is empty.')
      const missing = ids.filter((id) => blockIndex(id, p) < 0)
      if (missing.length) throw aiErr(`No block(s) ${missing.join(', ')} on page "${titleOf(p)}". Read the page again to get current block ids.`)
      if (to !== p && ids.some((id) => id.includes('@'))) throw aiErr('These blocks are inside a synced copy; move the synced block itself or edit the original.')
      const moving = new Set(), heads = []
      for (const id of ids.slice().sort((x, y) => blockIndex(x, p) - blockIndex(y, p))) {
        if (moving.has(id)) continue
        const i = blockIndex(id, p)
        heads.push(id)
        for (let j = i, end = subtreeEnd(p.blocks, i); j < end; j++) moving.add(p.blocks[j].id)
      }
      const after = str(a.after_block_id), inside = a.position === 'inside'
      if (inside && !after) throw aiErr('position "inside" needs after_block_id.')
      if (after && blockIndex(after, to) < 0) throw aiErr(`No block ${after} on page "${titleOf(to)}".`)
      if (after && to === p && moving.has(after)) throw aiErr('Cannot move blocks after or inside themselves.')
      const list = p.blocks.filter((b) => moving.has(b.id))
      const where = after ? aiAtBlock(aiClip(`“${blockPlain(to.blocks[blockIndex(after, to)]).trim() || to.blocks[blockIndex(after, to)].type}”`, 32), inside) : a.position === 'start' ? tt('맨 앞', null, 'place') : tt('맨 끝', null, 'place')
      return {
        title: tt('블록 옮기기'), target: `${aiQuote(p)}${to !== p ? ' → ' + aiQuote(to) : ''} · ${where}`, note: tt('블록 {n}개', { n: list.length }), old: list.slice(0, 100),
        apply() {
          aiCommit(() => {
            const chunks = heads.map((id) => { const i = blockIndex(id, p); return p.blocks.slice(i, subtreeEnd(p.blocks, i)) })
            p.blocks = p.blocks.filter((b) => !moving.has(b.id))
            const dest = to.blocks, k = after ? blockIndex(after, to) : -1
            const base = k >= 0 ? indentOf(dest[k]) + (inside ? 1 : 0) : 0
            const add = []
            for (const c of chunks) { const d0 = indentOf(c[0]); for (const b of c) { setIndent(b, Math.max(0, Math.min(8, indentOf(b) - d0 + base))); add.push(b) } }
            const blank = to !== p && dest.length === 1 && dest[0].type === 'p' && !blockPlain(dest[0]).trim()
            if (blank && k < 0) dest.splice(0, 1, ...add)
            else dest.splice(inside ? k + 1 : k >= 0 ? subtreeEnd(dest, k) : a.position === 'start' ? 0 : dest.length, 0, ...add)
            if (!p.blocks.length) p.blocks.push(newBlock('p'))
            afterBlocksMoved(p, to, add) // 다른 페이지로: 딸린 하위 페이지 · 인라인 데이터베이스와 댓글도 함께 간다
            aiStamp(p); aiStamp(to)
            dbCacheClear()
          })
          return { ok: true, page_id: to.id, moved: list.length }
        },
        done: (r) => tt('블록 {n}개 옮김', { n: r.moved }) + (to !== p ? ` · ${aiQuote(p)} → ${aiQuote(to)}` : ` · ${aiQuote(p)}`),
        page: () => to.id,
      }
    },
  },
  {
    name: 'replace_page_content', label: tt('페이지 내용 전체 바꾸기'), icon: 'file-pen-line', write: true,
    description: 'Replace the whole body of a page with new content (markdown or blocks) to rewrite, translate or restructure it. Blocks left out are gone (keep a database, file or button by passing its "data" from read_page in blocks), so prefer update_block / update_blocks for small edits.',
    parameters: { type: 'object', required: ['page_id'], properties: { page_id: { type: 'string' }, ...AI_CONTENT_REF } },
    prep(a, ctx) {
      const p = aiEditablePage(a.page_id)
      const list = aiContent(a, ctx, { need: false })
      const lostDb = aiDbBlockNote(p.blocks.filter((b) => b.type === 'database' && !list.some((n) => n.type === 'database' && n.db === b.db)))
      return {
        title: tt('페이지 내용 전체 바꾸기'), target: aiQuote(p), note: tt('블록 {from}개 → {to}개', { from: p.blocks.length, to: Math.max(1, list.length) }) + lostDb, old: p.blocks.slice(0, 200), blocks: list,
        apply() {
          const add = list.length ? cloneJson(list) : [newBlock('p')]
          aiCommit(() => { p.blocks = add; aiStamp(p) })
          return { ok: true, page_id: p.id, block_count: add.length }
        },
        done: (r) => tt('{page} 내용 바꿈 · 블록 {n}개', { page: aiQuote(p), n: r.block_count }),
        page: () => p.id,
      }
    },
  },
  {
    name: 'delete_blocks', label: tt('블록 삭제'), icon: 'eraser', write: true,
    description: 'Delete blocks from a page. By default a block\'s nested children are deleted with it.',
    parameters: { type: 'object', required: ['page_id', 'block_ids'], properties: {
      page_id: { type: 'string' }, block_ids: { type: 'array', items: { type: 'string' } },
      with_children: { type: 'boolean', description: 'Also delete nested children (default true). If false they move up a level.' } } },
    prep(a) {
      const p = aiEditablePage(a.page_id), ids = aiStrs(a.block_ids), kids = a.with_children !== false
      if (!ids.length) throw aiErr('block_ids is empty.')
      const missing = ids.filter((id) => blockIndex(id, p) < 0)
      if (missing.length) throw aiErr(`No block(s) ${missing.join(', ')} on page "${titleOf(p)}". Read the page again to get current block ids.`)
      const doomed = new Set()
      for (const id of ids) { const i = blockIndex(id, p); for (let j = i, end = kids ? subtreeEnd(p.blocks, i) : i + 1; j < end; j++) doomed.add(p.blocks[j].id) }
      const gone = p.blocks.filter((b) => doomed.has(b.id))
      return {
        title: tt('블록 삭제'), target: aiQuote(p), note: tt('블록 {n}개', { n: gone.length }) + aiDbBlockNote(gone), old: gone,
        apply() {
          aiCommit(() => {
            if (!kids) for (const id of ids) { const i = blockIndex(id, p); if (i < 0) continue; for (let j = i + 1, end = subtreeEnd(p.blocks, i); j < end; j++) setIndent(p.blocks[j], indentOf(p.blocks[j]) - 1) }
            p.blocks = p.blocks.filter((b) => !doomed.has(b.id))
            if (!p.blocks.length) p.blocks.push(newBlock('p'))
            aiStamp(p)
          })
          return { ok: true, page_id: p.id, deleted: doomed.size }
        },
        done: (r) => tt('{page}에서 블록 {n}개 삭제', { page: aiQuote(p), n: r.deleted }),
        page: () => p.id,
      }
    },
  },
  {
    name: 'update_page', label: tt('페이지 설정 바꾸기'), icon: 'type', write: true,
    description: 'Change a page\'s title, icon, tags, cover and look (works for databases too): font, small text, full width, lock, backlinks and comment box. Only the given fields change. Unlocking always asks the user.',
    parameters: { type: 'object', required: ['page_id'], properties: {
      page_id: { type: 'string' }, title: { type: 'string' },
      icon: { type: 'string', description: 'A single emoji, an image link the user gave, or "" to remove the icon.' },
      cover: { type: 'string', description: `"preset:NAME" (${Object.keys(COVER_PRESETS).join(', ')}), an image link the user gave, or "" to remove the cover.` },
      cover_position: { type: 'integer', description: 'Vertical position of the cover image, 0 (top) to 100 (bottom); default 50.' },
      font: { type: 'string', enum: ['default', 'serif', 'mono'] },
      small_text: { type: 'boolean' }, full_width: { type: 'boolean' },
      locked: { type: 'boolean', description: 'Lock the page against edits, or unlock it.' },
      backlinks: { type: 'string', enum: ['collapsed', 'open', 'off'], description: 'How the list of pages linking here is shown.' },
      comments_box: { type: 'boolean', description: 'Show the comment box at the top of the page.' },
      tags: { type: 'array', items: { type: 'string' }, description: 'Replace all page tags with these names ([] removes them). Reuse existing tag names where they fit; "a/b" nests b under a.' },
      add_tags: { type: 'array', items: { type: 'string' }, description: 'Page tags to add, keeping the others.' },
      remove_tags: { type: 'array', items: { type: 'string' }, description: 'Page tags to remove (case-insensitive).' } } },
    prep(a, ctx) {
      const p = aiLivePage(a.page_id)
      if (p.tpl) throw aiErr('This page is a database template; use update_row_template.')
      const set = {}, bits = []
      if (Array.isArray(a.tags) || Array.isArray(a.add_tags) || Array.isArray(a.remove_tags)) {
        const drop = new Set(tagList(a.remove_tags).map((t) => t.toLowerCase()))
        const next = tagCanon([...(Array.isArray(a.tags) ? a.tags : pageTags(p)), ...(Array.isArray(a.add_tags) ? a.add_tags : [])], pageTags(p)).filter((t) => !drop.has(t.toLowerCase()))
        if (next.join('\n') !== pageTags(p).join('\n')) { set.tags = next; bits.push(next.length ? tt('태그 → {tags}', { tags: aiClip(next.map((t) => '#' + t).join(' '), 60) }) : tt('태그 없앰')) }
      }
      if (typeof a.title === 'string') { set.title = a.title.trim().slice(0, 300); if (set.title !== p.title) bits.push(tt('이름 → {name}', { name: `“${aiClip(set.title || tt('제목 없음'), 40)}”` })) }
      if (typeof a.icon === 'string') {
        const v = a.icon.trim(), img = /^https?:/i.test(v) ? v : v.startsWith('asset:') && S.doc.assets[v.slice(6)] ? v : ''
        if (img && /^https?:/i.test(img) && !aiAllowedUrls(ctx.chat).has(img)) throw aiErr('The icon image must be a link the user gave in this chat or one already in the notes.')
        set.icon = img || aiIcon(v)
        if (v && !set.icon) throw aiErr('icon must be a single emoji or an image link.')
        bits.push(tt('아이콘 → {icon}', { icon: img ? tt('이미지') : set.icon || tt('없음') }))
      }
      if (typeof a.cover === 'string') {
        const v = a.cover.trim()
        if (v.startsWith('preset:')) { if (!COVER_PRESETS[v.slice(7)]) throw aiErr(`Unknown cover preset. Presets: ${Object.keys(COVER_PRESETS).join(', ')}.`) }
        else if (/^https?:/i.test(v)) { if (!aiAllowedUrls(ctx.chat).has(v)) throw aiErr('The cover image must be a link the user gave in this chat or one already in the notes; otherwise use a preset.') }
        else if (v.startsWith('asset:')) { if (!S.doc.assets[v.slice(6)]) throw aiErr('No such image in this file.') }
        else if (v) throw aiErr('cover must be "preset:NAME", an image link, or "".')
        set.cover = v
        bits.push(v ? tt('커버 → {cover}', { cover: v.startsWith('preset:') ? v.slice(7) : tt('이미지') }) : tt('커버 없앰'))
      }
      if (a.cover_position != null) { const n = Number(a.cover_position); if (!Number.isFinite(n)) throw aiErr('cover_position must be 0–100.'); set.coverPos = Math.max(0, Math.min(100, Math.round(n))); bits.push(tt('커버 위치 {pos}', { pos: set.coverPos })) }
      if (a.font != null) { if (!['default', 'serif', 'mono'].includes(a.font)) throw aiErr('font must be default, serif or mono.'); set.font = a.font === 'default' ? '' : a.font; bits.push(tt('글꼴 → {font}', { font: a.font })) }
      if (a.small_text != null) { set.smallText = !!a.small_text; bits.push(set.smallText ? tt('작은 텍스트 켬') : tt('작은 텍스트 끔')) }
      if (a.full_width != null) { set.fullWidth = !!a.full_width; bits.push(set.fullWidth ? tt('전체 너비 켬') : tt('전체 너비 끔')) }
      if (a.locked != null) { set.locked = !!a.locked; bits.push(set.locked ? tt('잠금') : tt('잠금 풀기')) }
      if (a.backlinks != null) { if (!['collapsed', 'open', 'off'].includes(a.backlinks)) throw aiErr('backlinks must be collapsed, open or off.'); set.backlinks = a.backlinks === 'collapsed' ? '' : a.backlinks; bits.push(tt('백링크 → {mode}', { mode: a.backlinks })) }
      if (a.comments_box != null) { set.discussion = a.comments_box ? '' : 'off'; bits.push(a.comments_box ? tt('댓글 칸 보이기') : tt('댓글 칸 숨기기')) }
      if (!Object.keys(set).length) throw aiErr('Nothing to change.')
      const unlock = set.locked === false && !!p.locked
      if (pageLocked(p) && !unlock) throw aiErr(`Page "${titleOf(p)}" is locked. Unlock it first (locked: false), which asks the user.`)
      if (trashedPage(p.id) === p) throw aiErr('This page is in the trash.')
      const was = titleOf(p)
      return {
        title: unlock ? tt('페이지 잠금 풀기') : tt('페이지 설정 바꾸기'), target: `“${aiClip(was, 40)}” · ${bits.join(' · ')}`, ask: unlock,
        apply() {
          aiCommit(() => {
            for (const [k, v] of Object.entries(set)) { if (k === 'tags') setPageTags(p, v); else if (v === '' && k !== 'title' && k !== 'icon' || v === false) delete p[k]; else p[k] = v }
            normalizePageLook(p)
            aiStamp(p)
          })
          return { ok: true, page_id: p.id, title: p.title }
        },
        done: (r) => (set.title != null && set.title !== was && bits.length === 1 ? tt('페이지 이름 바꿈 · “{from}” → “{to}”', { from: aiClip(was, 30), to: aiClip(r.title || tt('제목 없음'), 30) }) : `${aiQuote(p)} · ${aiClip(bits.join(' · '), 60)}`),
        page: () => p.id,
      }
    },
  },
  {
    name: 'move_page', label: tt('페이지 옮기기'), icon: 'move-right', write: true,
    description: 'Move a page (with its sub-pages) under another page or to the top level, first, last or right after one of the new parent\'s child pages. Moving a page into a database makes it a row of that database; moving a row out makes it a normal page (its property values stay only for properties of a database it returns to).',
    parameters: { type: 'object', required: ['page_id'], properties: {
      page_id: { type: 'string' },
      parent_id: { type: 'string', description: 'New parent page or database id, or "root" for the top level. Can be left out when after_page_id is given.' },
      after_page_id: { type: 'string', description: 'Place it right after this sibling page.' },
      position: { type: 'string', enum: ['first', 'last'], description: 'Without after_page_id: first or last among the new siblings (default last).' } } },
    prep(a) {
      const p = aiLivePage(a.page_id)
      if (p.tpl) throw aiErr('Row templates stay in their database.')
      if (p.db && p.parent && (pageById(p.parent).blocks || []).some((b) => b.type === 'database' && b.db === p.id)) throw aiErr(`Database "${titleOf(p)}" is shown inline on its parent page; move that database block with move_blocks instead (the database follows its block).`)
      const after = str(a.after_page_id) ? aiLivePage(a.after_page_id) : null
      const pid = str(a.parent_id) || (after ? after.parent || 'root' : p.parent ? '' : '')
      if (!pid && !after && !a.position) throw aiErr('Give parent_id (a page id, or "root" for the top level), after_page_id or position.')
      const parent = pid === 'root' || (!pid && !p.parent) ? null : pid ? aiLivePage(pid) : pageById(p.parent)
      if (parent && (parent.id === p.id || pageDescendants(p.id).some((d) => d.id === parent.id))) throw aiErr('Cannot move a page inside itself or its own sub-pages.')
      if (parent && parent.tpl) throw aiErr('Cannot move a page into a template.')
      if (parent && parent.db && p.db) throw aiErr('A database cannot become a row of another database.')
      if (after && (after.id === p.id || (after.parent || null) !== (parent ? parent.id : null))) throw aiErr('after_page_id must be another child page of the new parent.')
      const from = p.parent ? pageById(p.parent) : null
      const becomes = parent && parent.db && (!from || from.id !== parent.id) ? ' · ' + tt('행이 됨') : from && from.db && (!parent || parent.id !== from.id) ? ' · ' + tt('보통 페이지가 됨') : ''
      return {
        title: tt('페이지 옮기기'), target: `${aiQuote(p)} · ${from ? aiQuote(from) : tt('맨 위', null, 'place')} → ${parent ? tt('{page} 아래', { page: aiQuote(parent) }) : tt('맨 위', null, 'place')}` + (after ? ' · ' + tt('{page} 다음', { page: aiQuote(after) }) : a.position === 'first' ? ' · ' + tt('맨 앞', null, 'place') : '') + becomes,
        apply() {
          aiCommit(() => {
            const was = p.parent
            aiReparent(p, parent, after)
            if (!after && a.position === 'first') {
              const sibs = S.doc.pages.filter((q) => (q.parent || null) === (p.parent || null) && q !== p)
              if (sibs.length) { const moving = [p, ...pageDescendants(p.id)]; const pages = S.doc.pages; for (const q of moving) pages.splice(pages.indexOf(q), 1); pages.splice(pages.indexOf(sibs[0]), 0, ...moving) }
            }
            const d = p.parent !== was && dbPageOf(p.parent)
            if (d) { if (!isObj(p.props)) p.props = {}; afterRowInsert(d, p) } // 데이터베이스 안으로: 행이 된다(ID 번호 · 양방향 관계)
            p.updated = nowIso()
            dbCacheClear()
          })
          return { ok: true, page_id: p.id, parent_id: p.parent, kind: aiPageKind(p) }
        },
        done: () => (parent ? tt('{page}을(를) {parent} 아래로 옮김', { page: aiQuote(p), parent: aiQuote(parent) }) : tt('{page}을(를) 맨 위로 옮김', { page: aiQuote(p) })),
        page: () => p.id,
      }
    },
  },
  {
    name: 'turn_into_page', label: tt('블록을 하위 페이지로'), icon: 'file-text', write: true,
    description: 'Turn blocks into sub-pages: each block\'s text becomes the title of a new sub-page, its nested children become that page\'s body, and a link to the page is left in its place.',
    parameters: { type: 'object', required: ['page_id', 'block_ids'], properties: { page_id: { type: 'string' }, block_ids: { type: 'array', items: { type: 'string' } } } },
    prep(a) {
      const p = aiEditablePage(a.page_id), ids = [...new Set(aiStrs(a.block_ids))]
      if (!ids.length) throw aiErr('block_ids is empty.')
      const heads = ids.map((id) => { const i = blockIndex(id, p); if (i < 0) throw aiErr(`No block ${id} on page "${titleOf(p)}".`); const b = p.blocks[i]; if (!isRich(b.type) && b.type !== 'code') throw aiErr(`Block ${id} (${b.type}) has no text to become a page title.`); return b })
      return {
        title: tt('블록을 하위 페이지로'), target: `${aiQuote(p)} · ${heads.slice(0, 4).map((b) => `“${aiClip(blockPlain(b).trim() || tt('제목 없음'), 24)}”`).join(', ')}${heads.length > 4 ? ' ' + tt('외 {n}개', { n: heads.length - 4 }) : ''}`,
        apply() {
          const made = []
          aiCommit(() => {
            const blocks = p.blocks
            for (const h0 of heads) {
              const b = blocks.find((x) => x.id === h0.id)
              if (!b) continue
              const i = blocks.indexOf(b), ind = indentOf(b)
              const kids = blocks.splice(i + 1, subtreeEnd(blocks, i) - i - 1)
              for (const k of kids) setIndent(k, indentOf(k) - ind - 1)
              const title = (b.type === 'code' ? (b.text || '').split('\n')[0] : htmlToText(b.html || '')).replace(/\s+/g, ' ').trim()
              const np = newPage(title, p.id)
              if (kids.length) np.blocks = kids
              S.doc.pages.splice(aiPageSlot(p.id), 0, np)
              convertBlock(b, 'page')
              b.page = np.id
              afterBlocksMoved(p, np, kids)
              made.push(np.id)
            }
            S.expanded.add(p.id); lsSet(expandKey(), [...S.expanded])
            aiStamp(p)
          })
          return { ok: true, page_id: p.id, new_page_ids: made }
        },
        done: (r) => tt('{page}의 블록 {n}개를 하위 페이지로', { page: aiQuote(p), n: r.new_page_ids.length }),
        page: () => p.id,
      }
    },
  },
  {
    name: 'delete_page', label: tt('페이지를 휴지통으로'), icon: 'trash-2', write: true,
    description: 'Move a page and its sub-pages to the trash (the user can restore it from the trash).',
    parameters: { type: 'object', required: ['page_id'], properties: { page_id: { type: 'string' } } },
    prep(a) {
      const p = aiLivePage(a.page_id)
      if (p.tpl) throw aiErr('Cannot delete a template.')
      if (pageLocked(p)) throw aiErr(`Page "${titleOf(p)}" is locked. Ask the user to unlock it first.`)
      const n = pageDescendants(p.id).length
      return {
        title: tt('페이지를 휴지통으로'), target: aiQuote(p) + (n ? ' · ' + tt('하위 페이지 {n}개 포함', { n }) : ''),
        apply() {
          const e = trashPage(p.id)
          if (!e) throw aiErr('Could not move the page to the trash.')
          return { ok: true, page_id: p.id, trashed_pages: e.pages.length }
        },
        done: () => tt('{page}을(를) 휴지통으로 옮김', { page: aiQuote(p) }),
      }
    },
  },
]
const AI_TOOL = Object.fromEntries(AI_TOOLS.map((t) => [t.name, t]))
/** 도구를 더한다(ai-agent-db.js). 순서대로 모델에 보인다 */
function aiAddTools(list) { for (const t of list) { AI_TOOLS.push(t); AI_TOOL[t.name] = t } }
/** 부른 이름의 도구 정의: 기본 도구(ai-agent-db.js · ai-agent-more.js가 더한 것 포함) 또는 MCP 도구(ai-mcp.js) */
function aiAgentToolDef(name) { return AI_TOOL[name] || (typeof aiMcpToolDef === 'function' ? aiMcpToolDef(name) : null) }
/** 모델에 줄 도구 목록. read 모드면 읽기 도구만. images: false면 이미지를 보는 도구(view_images)를 뺀다(이미지를 못 읽는 모델) */
function aiToolSpecs(perm, { images = true } = {}) {
  const own = AI_TOOLS.filter((t) => (perm !== 'read' || !t.write) && (images || !t.images)).map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }))
  return typeof aiMcpToolSpecs === 'function' ? own.concat(aiMcpToolSpecs(perm)) : own
}

// ---- 실행 ----
const aiResultText = (r) => { const s = JSON.stringify(r); return s.length > AI_RESULT_CHARS ? s.slice(0, AI_RESULT_CHARS) + '…(truncated)' : s }
/** 도구 호출 하나를 실행한다. ask(미리보기) → Promise<{ kind: 'allow'|'always'|'deny'|'stop', feedback? }>는 묻기가 필요할 때 부른다.
 *  읽기 도구의 run은 약속을 돌려줘도 된다. 결과의 _images(모델에 보일 그림 [{ url, label }])는 결과에서 떼어 images로 준다.
 *  돌려주는 값: { status: 'done'|'error'|'denied'|'stopped', result(모델에 돌려줄 것), summary(화면), detail?, page?, feedback?, images? } */
async function aiExecTool(call, { chat, perm, ask, signal = null }) {
  const name = str(call && call.function && call.function.name), def = aiAgentToolDef(name)
  const fail = (msg) => ({ status: 'error', result: { ok: false, error: msg }, summary: tt('{tool} 실패', { tool: def ? def.label : name || tt('도구') }), detail: msg })
  if (!def) return fail(`Unknown tool ${JSON.stringify(name)}.`)
  let args = {}
  const raw = str(call.function.arguments).trim()
  if (raw) { try { args = JSON.parse(raw) } catch { return fail('The tool arguments are not valid JSON.') } }
  if (!isObj(args)) args = {}
  const ctx = { chat }
  try {
    // MCP 도구(ai-mcp.js): 이 파일 밖의 서버를 부른다. 문서를 바꾸지 않으니 편집 모드로 바꾸지 않고 실행 취소 기록도 남기지 않는다.
    // 쓰기 도구처럼 읽기만 모드에서는 막고, 이 대화에서 MCP 도구를 모두 허용(chat.mcpAuto)했을 때만 묻지 않고 부른다.
    // 편집 권한의 'auto'(편집 자동 허용)는 문서 편집에만 적용된다. 보기 모드에서도 묻기만 하면 된다
    if (def.mcp) {
      if (perm === 'read') return fail('This chat is read-only. The user can allow external tools from the permission button under the message box.')
      if (!chat || chat.mcpAuto !== true) {
        const a = aiMcpToolApproval(name, args, def), title = `${a.title} · ${a.target}`
        const d = await ask(a)
        if (d.kind === 'stop') return { status: 'stopped', summary: title, result: { ok: false, error: 'The user stopped the assistant before answering. Nothing was sent.' } }
        if (d.kind === 'deny') {
          const fb = str(d.feedback).trim()
          return { status: 'denied', feedback: fb || undefined, summary: title,
            result: { ok: false, denied: true, message: 'The user denied this tool call. Do not retry it.' + (fb ? ' The user said: ' + fb : ' Stop and wait for the user.') } }
        }
      }
      if (signal && signal.aborted) return { status: 'stopped', summary: def.label, result: { ok: false, error: 'The user stopped the assistant.' } }
      const r = await aiMcpCallById(def.serverId, def.toolName, args, { signal, endpoint: def.endpoint })
      if (r.isError) { const text = r.text || tt('도구가 오류를 돌려주었습니다'); return { status: 'error', summary: tt('{tool} 실패', { tool: def.label }), result: { ok: false, error: text }, detail: aiClip(text, 1000) } }
      return { status: 'done', result: { ok: true, text: r.text }, summary: def.label }
    }
    if (!def.write) {
      const r = await def.run(args, ctx)
      const images = isObj(r) && Array.isArray(r._images) ? r._images : null
      if (isObj(r)) delete r._images
      return { status: 'done', result: r, summary: def.done ? def.done(r, args) : name, page: def.page ? def.page(r) : undefined, ...(images && images.length ? { images } : null) }
    }
    if (perm === 'read') return fail('This chat is read-only. The user can allow edits from the permission button under the message box.')
    let plan = def.prep(args, ctx)
    if (perm !== 'auto' || S.mode !== 'edit' || plan.ask) { // plan.ask: 잠금 풀기 · 영구 삭제처럼 늘 묻는 것
      const d = await ask({ name, icon: def.icon, title: plan.title, target: plan.target, note: plan.note, old: plan.old, blocks: plan.blocks, view: S.mode !== 'edit' })
      if (d.kind === 'stop') return { status: 'stopped', summary: `${plan.title} · ${plan.target}`, result: { ok: false, error: 'The user stopped the assistant before answering. Nothing was changed.' } }
      if (d.kind === 'deny') {
        const fb = str(d.feedback).trim()
        return { status: 'denied', feedback: fb || undefined, summary: `${plan.title} · ${plan.target}`,
          result: { ok: false, denied: true, message: 'The user denied this action. Do not retry it.' + (fb ? ' The user said: ' + fb : ' Stop and wait for the user.') } }
      }
      if (S.mode !== 'edit') {
        await enterEdit()
        if (signal && signal.aborted) return { status: 'stopped', summary: `${plan.title} · ${plan.target}`, result: { ok: false, error: 'The user stopped the assistant. Nothing was changed.' } }
        if (S.mode !== 'edit') return fail('Edit mode is off and could not be turned on, so nothing was changed.')
      }
      plan = def.prep(args, ctx) // 묻는 동안 문서가 바뀌었을 수 있다
    }
    const r = plan.apply()
    return { status: 'done', result: r, summary: plan.done ? plan.done(r) : name, page: plan.page ? plan.page(r) : undefined }
  } catch (e) {
    if (e && e.aiTool) return fail(e.message)
    if (def.mcp && (e && (e.mcp || e.name === 'AbortError' || (signal && signal.aborted)))) {
      if (e.name === 'AbortError' || (signal && signal.aborted)) return { status: 'stopped', summary: def.label, result: { ok: false, error: 'The user stopped the assistant.' } }
      return fail(e.message)
    }
    console.error(e)
    return fail('The tool failed: ' + ((e && e.message) || 'unknown error'))
  }
}
