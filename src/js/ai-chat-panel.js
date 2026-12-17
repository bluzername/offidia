// ---- AI 채팅 창 (노션 AI 채팅처럼) -------------------------------------------------------
// · 오른쪽 아래 둥근 단추(또는 Ctrl+J)로 연다. 떠 있는 창(오른쪽 아래) ↔ 오른쪽 고정 창(본문이 좁아진다, 끌어서 너비 조절).
// · 머리: 대화 제목(누르면 최근 대화 · 새 채팅 · 삭제) · 새 채팅 · 고정/띄우기 · 닫기.
// · 빈 대화: 인사와 제안(요약 · 질문 · 번역 · 할 일 찾기 · 인사이트). 키가 없으면 프로바이더 설정으로 안내한다.
// · 입력: 첨부 이미지(클립 단추 · 붙여넣기 · 끌어 놓기 — ai-images.js) · 맥락 칩(지금 페이지 · @로 더한 페이지, ×로 뺀다)
//   · 여러 줄 입력(Enter 보내기, Shift+Enter 줄바꿈, @ 페이지 추가)
//   · 모델 단추(키가 있는 프로바이더 사이 바꾸기, 설정 열기) · 편집 권한 단추(편집 전 묻기 · 자동 허용 · 읽기만) · 이미지 첨부 · 보내기/중지.
// · 에이전트 루프(aiRun): 모델이 도구를 부르면 실행하고(ai-agent.js) 결과를 돌려주며, 도구 없이 답할 때까지 되풀이한다.
//   질문 하나의 답(여러 단계)은 한 덩어리(.ai-a)로 그리고, 도구 호출은 그 안에 단계 줄(.ai-step)로 보인다.
// · 편집 권한: 쓰기 도구는 승인 카드(.ai-ask)로 묻는다 — 허용 · 이 대화에서 모두 허용 · 거부(Esc).
//   묻는 동안 입력칸에 적어 보내면 거부하고 그 말을 모델에 전한다(모델은 그 말대로 이어 간다). 거부만 하면 거기서 멈춘다.
// · 응답: 받는 대로 그린다. 복사 · 다시 생성 · 페이지에 추가(편집 모드, 마지막으로 글을 고치던 블록 뒤 또는 페이지 끝).
// 창을 닫아도 받던 응답 · 작업은 이어 간다(허용을 기다리면 알림). 창 모양(띄움/고정, 너비)만 이 브라우저에 기억한다.
const AC = { fab: null, el: null, open: false, mode: 'float', w: 400, chat: null, cur: true, extra: [], imgs: [], busy: null, lastBlock: null, live: null, frame: 0, pinned: true, perm: 'ask', p: {} }
const AI_NOTOOLS_NOTE = tt('이 모델은 도구 호출을 지원하지 않아 페이지를 직접 읽거나 바꿀 수 없습니다. 작업을 맡기려면 도구를 지원하는 모델로 바꾸세요.')
/** 지금 모델이 도구를 못 쓰는 줄 알면(못 씀 · 채팅 불가) 그 판정. 모르거나 쓰면 '' */
const aiNoToolsNow = (p) => { const t = p ? aiToolSupport(p.id, aiModelOf(p)).tools : ''; return t === 'no' || t === 'nochat' ? t : '' }
const AI_PERM_UI = {
  ask: { icon: 'pen-line', label: tt('편집 전 묻기'), hint: tt('페이지를 바꾸기 전에 허용을 묻습니다') },
  auto: { icon: 'zap', label: tt('편집 자동 허용'), hint: tt('이 대화에서는 묻지 않고 바꿉니다') },
  read: { icon: 'eye', label: tt('읽기만'), hint: tt('AI가 페이지를 읽기만 하고 바꾸지 않습니다') },
}
const AI_PLACEHOLDER = tt('AI에게 묻거나 작업을 맡기세요. @로 페이지 추가')

/** renderAll 끝에서 부른다: 처음이면 단추를 만들고, 열려 있으면 맥락 칩과 "페이지에 추가" 상태를 맞춘다 */
function aiChatSync() {
  if (!AC.fab) aiChatInit()
  if (!AC.el || !AC.open) return
  if (!AC.chat || !AC.chat.messages.length) aiRender() // 빈 대화의 제안은 지금 페이지를 따른다
  else { aiPaintChips(); aiPaintInsert() }
}
function aiChatInit() {
  AC.fab = h('button', { class: 'ai-fab', type: 'button', 'aria-label': tt('AI 채팅 열기'), onclick: () => aiChatOpen() }, svgIcon('sparkles'))
  hoverTip(AC.fab, tt('<b>AI에게 묻기</b><br>이 페이지에 대해 묻거나 작업 맡기기 · Ctrl+J'))
  document.body.append(AC.fab)
  const u = lsGet(AI_UI_KEY, {})
  AC.mode = isObj(u) && u.mode === 'side' ? 'side' : 'float'
  AC.w = isObj(u) && u.w >= 320 && u.w <= 900 ? u.w : 400
  // "페이지에 추가"의 자리: 마지막으로 글을 고치던 블록
  ui.page.addEventListener('focusin', (e) => { const row = e.target.closest && e.target.closest('.blk[data-id]'); if (row) AC.lastBlock = { page: S.pageId, id: row.dataset.id } })
}
const aiSaveUi = () => lsSet(AI_UI_KEY, { mode: AC.mode, w: Math.round(AC.w) })
function aiChatToggle() { if (AC.open) aiChatClose(); else aiChatOpen() }
function aiChatOpen() {
  if (!AC.fab) aiChatInit()
  if (!AC.el) { aiBuildPanel(); aiImgGcSoon(5000) } // 처음 열 때 한 번: 지운 대화의 첨부 그림을 치운다
  if (!AC.open) { AC.open = true; aiMount() }
  aiRender()
  AC.p.input.focus()
}
function aiChatClose() {
  if (!AC.open) return
  AC.open = false
  closePop(); closeMenu()
  if (moOn()) {
    const rect = AC.el.getBoundingClientRect()
    if (rect.width) moGhost(AC.el, rect)?.classList.add('mo-ai-exit')
    moDrawerSpace(AC.el, ui.main, false)
  }
  AC.el.remove()
  document.body.classList.remove('ai-open', 'ai-docked')
}
/** 지금 모양(띄움/고정)대로 창을 붙인다 */
function aiMount() {
  $('.mo-ai-exit')?.remove()
  const wasDocked = AC.el.isConnected && AC.el.classList.contains('ai-side')
  if (wasDocked && AC.mode === 'float') moDrawerSpace(AC.el, ui.main, false)
  const side = AC.mode === 'side'
  AC.el.classList.toggle('ai-side', side)
  AC.el.classList.toggle('ai-float', !side)
  AC.el.style.setProperty('--ai-w', AC.w + 'px')
  if (side) $('#app').append(AC.el); else document.body.append(AC.el)
  if (side && !wasDocked) moDrawerSpace(AC.el, ui.main, true)
  document.body.classList.add('ai-open')
  document.body.classList.toggle('ai-docked', side)
  AC.p.dock.replaceChildren(side ? svgIcon('picture-in-picture-2') : svgIcon('panel-right'))
  AC.p.dock.title = side ? tt('떠 있는 창으로') : tt('오른쪽에 고정')
}
function aiSetMode(mode) {
  AC.mode = mode
  aiSaveUi()
  const focused = document.activeElement
  aiMount()
  if (AC.el.contains(focused)) focused.focus({ preventScroll: true })
}

// ---- 창 만들기 ----
function aiBuildPanel() {
  const btn = (icon, title, onclick, cls = '') => h('button', { type: 'button', class: 'ai-ib ' + cls, title, 'aria-label': title, onclick }, icon)
  const P = AC.p
  P.title = h('button', { type: 'button', class: 'ai-title', title: tt('최근 대화'), onclick: (e) => aiHistoryMenu(e.currentTarget) }, h('span', null), svgIcon('chevron-down'))
  P.dock = btn(svgIcon('panel-right'), tt('오른쪽에 고정'), () => aiSetMode(AC.mode === 'side' ? 'float' : 'side'))
  P.list = h('div', { class: 'ai-list', role: 'log', 'aria-live': 'polite' })
  P.list.addEventListener('scroll', () => { AC.pinned = P.list.scrollHeight - P.list.scrollTop - P.list.clientHeight < 40 }, { passive: true })
  P.chips = h('div', { class: 'ai-chips' })
  P.input = h('textarea', { class: 'ai-input', rows: '1', spellcheck: 'false', 'aria-label': tt('AI에게 보낼 메시지'), placeholder: AI_PLACEHOLDER })
  P.model = h('button', { type: 'button', class: 'ai-model-btn', title: tt('프로바이더 · 모델'), onclick: (e) => aiModelMenu(e.currentTarget) })
  P.perm = h('button', { type: 'button', class: 'ai-perm-btn', onclick: (e) => aiPermMenu(e.currentTarget) })
  P.send = h('button', { type: 'button', class: 'ai-send', onclick: () => (AC.busy && !aiFeedbackReady() ? aiStop() : aiSend(P.input.value)) })
  P.atts = h('div', { class: 'ai-atts', hidden: true })
  P.attach = h('button', { type: 'button', class: 'ai-ib ai-attach', onclick: () => pickImages(aiAttachFiles) }, svgIcon('paperclip'))
  const rz = h('div', { class: 'ai-rz', title: tt('끌어서 너비 조절'), onpointerdown: aiResizeStart })
  AC.el = h('section', { class: 'ai-panel', role: 'dialog', 'aria-label': tt('AI 채팅') }, rz,
    h('header', { class: 'ai-top' }, P.title, h('span', { class: 'ai-grow' }),
      btn(svgIcon('square-pen'), tt('새 채팅'), () => aiStartChat()), P.dock, btn(svgIcon('x'), tt('닫기 (Esc)'), aiChatClose)),
    P.list,
    h('div', { class: 'ai-compose', onmousedown: (e) => { if (e.target === e.currentTarget) { e.preventDefault(); P.input.focus() } } },
      P.atts, P.chips, P.input, h('div', { class: 'ai-cbar' }, P.model, P.perm, h('span', { class: 'ai-grow' }), P.attach, P.send)))
  aiWireAttach()
  P.input.addEventListener('input', (e) => {
    aiAutosize()
    aiPaintSend()
    // 줄 처음이나 빈칸 뒤의 @ → 페이지 고르기. 고르면 그 @는 지운다
    const at = P.input.selectionStart
    if (e.data === '@' && (at < 2 || /\s/.test(P.input.value[at - 2]))) aiPickPage(P.input, at - 1)
  })
  AC.el.addEventListener('keydown', aiPanelKeydown)
  AC.el.addEventListener('focusin', aiPaintModel) // ⋯ 메뉴에서 설정을 바꾼 뒤에도 맞게
  // 맥락 칩의 페이지 이름을 누르면 그 페이지로
  AC.el.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('a[href^="#p/"]')
    if (a && AC.el.contains(a) && !(e.ctrlKey || e.metaKey)) { e.preventDefault(); location.hash = a.getAttribute('href') }
  })
}
function aiPanelKeydown(e) {
  const t = e.target, mod = e.ctrlKey || e.metaKey
  if (menu && menu.keyboard) return // 모델 · 기록 메뉴의 화살표 · Enter · Esc는 메뉴가 받는다
  if (e.key === 'Escape' && !e.isComposing) { // 허용을 기다리는 중이면 거부(창은 그대로)
    e.preventDefault(); e.stopPropagation()
    if (pop) closePop(); else if (AC.busy && AC.busy.wait) aiAnswer({ kind: 'deny' }); else aiChatClose()
    return
  }
  if (t === AC.p.input) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); aiSend(AC.p.input.value) }
    // 입력칸의 키는 문서 쪽(실행 취소 · 블록 전체 선택 · 행 삭제 …)으로 보내지 않는다. Ctrl 단축키(검색 · 저장 · Ctrl+J)만 통과
    if (!mod || /^[zya]$/i.test(e.key)) e.stopPropagation()
  }
}
function aiAutosize() {
  const el = AC.p.input
  el.style.height = 'auto'
  el.style.height = Math.min(el.scrollHeight, 200) + 'px'
}
function aiResizeStart(e) {
  if (e.button !== 0 || AC.mode !== 'side') return
  e.preventDefault()
  const x0 = e.clientX, w0 = AC.el.offsetWidth, max = Math.max(320, Math.min(900, innerWidth - 360))
  const move = (ev) => { AC.w = Math.max(320, Math.min(max, w0 + x0 - ev.clientX)); AC.el.style.setProperty('--ai-w', AC.w + 'px') }
  const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); document.body.classList.remove('db-resizing'); aiSaveUi() }
  document.body.classList.add('db-resizing')
  addEventListener('pointermove', move); addEventListener('pointerup', up)
}

// ---- 그리기 ----
function aiRender() {
  if (!AC.el) return
  const P = AC.p, chat = AC.chat
  const had = AC.el.contains(document.activeElement) // 누른 단추가 다시 그려져 사라지면 초점은 입력칸으로
  P.title.firstChild.textContent = (chat && chat.title) || tt('새 AI 채팅')
  AC.live = null
  if (!chat || !chat.messages.length) P.list.replaceChildren(aiHelloEl())
  else P.list.replaceChildren(...aiTurnEls(chat))
  aiPaintAtts(); aiPaintChips(); aiPaintModel(); aiPaintPerm(); aiPaintSend(); aiPaintInsert()
  P.list.scrollTop = P.list.scrollHeight
  AC.pinned = true
  if (had && AC.open && !AC.el.contains(document.activeElement)) {
    const yes = !P.input.value.trim() && P.list.querySelector('.ai-ask .ai-ask-b.primary') // 허용을 물으면 그 단추로(Enter 허용 · Esc 거부)
    if (yes) yes.focus({ preventScroll: true }); else P.input.focus({ preventScroll: true })
  }
}
/** 대화 → 화면 줄들: 사용자 말풍선, 그리고 그 질문에 대한 답(assistant · tool 메시지들)을 한 덩어리로 */
function aiTurnEls(chat) {
  const out = [], results = new Map()
  for (const m of chat.messages) if (m.role === 'tool') results.set(m.tool_call_id, m)
  let turn = null
  chat.messages.forEach((m, i) => {
    if (m.role === 'user') { turn = null; out.push(aiUserEl(m)); return }
    if (m.role !== 'assistant') return
    if (!turn) { turn = []; out.push(turn) }
    turn.push(m)
  })
  const lastTurn = out[out.length - 1]
  return out.map((x) => (Array.isArray(x) ? aiTurnEl(x, results, x === lastTurn) : x))
}
function aiHelloEl() {
  const p = aiProvider(), cur = AC.cur && curPage()
  const hasText = !!cur && (cur.db || (cur.blocks || []).some((b) => blockPlain(b).trim()))
  const sug = (icon, label, run) => h('button', { type: 'button', class: 'ai-sug', onclick: run }, icon, h('span', null, label))
  const ask = (q) => () => aiSend(q)
  const fill = (q) => () => { AC.p.input.value = q; aiAutosize(); aiPaintSend(); AC.p.input.focus(); AC.p.input.setSelectionRange(q.length, q.length) }
  // 한국어 · 영어 화면: 페이지가 대부분 한국어면 영어로, 아니면 한국어로 옮기자고 한다(언어 이름과 요청 문장은 화면 언어로).
  // 중국어 · 일본어 화면: 페이지가 이미 그 글자로 쓰였으면 영어로, 아니면 화면 언어로
  const text = cur ? (cur.title || '') + ' ' + (cur.blocks || []).map(blockPlain).join(' ') : ''
  const own = { zh: [/[\u4e00-\u9fff]/g, tt('중국어')], ja: [/[\u3040-\u30ff\u4e00-\u9fff]/g, tt('일본어')] }[UI_LANG]
  const lang = own ? (aiMostlyIn(text, own[0]) ? tt('영어') : own[1]) : cur && aiMostlyKorean(text) ? tt('영어') : tt('한국어')
  const list = hasText ? [
    sug(svgIcon('text'), tt('이 페이지 요약하기'), ask(tt('이 페이지를 요약해 줘.'))),
    sug(svgIcon('message-circle-question-mark'), tt('이 페이지에 대해 질문하기'), () => AC.p.input.focus()),
    sug(svgIcon('languages'), tt('이 페이지를 {lang}로 번역하기', { lang }), ask(tt('이 페이지를 {lang}로 번역해 줘.', { lang }))),
    sug(svgIcon('list-checks'), tt('할 일 찾기'), ask(tt('이 페이지에서 해야 할 일(액션 아이템)을 찾아 담당자 · 기한이 있으면 함께 체크리스트로 정리해 줘.'))),
    sug(svgIcon('lightbulb'), tt('인사이트 분석하기'), ask(tt('이 페이지의 핵심 인사이트, 빠진 점, 다음 단계를 분석해 줘.'))),
  ] : [
    sug(svgIcon('pen-line'), tt('초안 쓰기'), fill(tt('이 페이지에 다음 주제로 초안을 써 줘: '))),
    sug(svgIcon('lightbulb'), tt('아이디어 브레인스토밍'), fill(tt('다음 주제로 아이디어 10개를 이 페이지에 정리해 줘: '))),
    sug(svgIcon('list-checks'), tt('계획 세우기'), fill(tt('다음 목표를 위한 단계별 계획을 이 페이지에 세워 줘: '))),
    sug(svgIcon('plus'), tt('하위 페이지 만들기'), fill(tt('이 페이지 아래에 다음 하위 페이지들을 만들어 줘: '))),
  ]
  return h('div', { class: 'ai-hello' },
    h('div', { class: 'ai-avatar' }, svgIcon('sparkles')),
    h('h3', null, tt('무엇을 도와드릴까요?')),
    p ? null : h('div', { class: 'ai-nokey' },
      h('p', null, tt('AI를 쓰려면 OpenAI · OpenRouter API 키를 넣거나 로컬 모델(Ollama · LM Studio)을 연결하세요. 설정은 이 브라우저에만 저장됩니다.')),
      h('button', { type: 'button', class: 'ai-pill', onclick: aiOpenSettings }, svgIcon('key-round'), tt('AI 프로바이더 설정'))),
    // 도구를 못 쓰는 모델이면 미리 알린다(질문에 답만 한다)
    p && aiNoToolsNow(p) ? h('div', { class: 'ai-nokey ai-notools' },
      h('p', null, aiNoToolsNow(p) === 'nochat' ? tt('지금 모델({model})은 채팅 모델이 아닙니다. 설정에서 다른 모델을 고르세요.', { model: aiModelOf(p) })
        : tt('지금 모델({model})은 도구를 못 써서 질문에 답만 하고 페이지를 읽거나 바꾸지 못합니다. 작업을 맡기려면 도구를 쓰는 모델로 바꾸세요.', { model: aiModelOf(p) })),
      h('button', { type: 'button', class: 'ai-pill', onclick: aiOpenSettings }, svgIcon('settings'), tt('모델 바꾸기'))) : null,
    h('div', { class: 'ai-sugs' }, list))
}
const aiMostlyKorean = (t) => { const ko = (t.match(/[가-힯]/g) || []).length, en = (t.match(/[a-z]/gi) || []).length; return ko * 2 >= en }
/** 글이 대부분 re의 글자(중국어 · 일본어)인가: 그 글자가 있고, 한글 · 로마자보다 많다(한 글자가 낱말 하나쯤이라 2배로 센다) */
const aiMostlyIn = (t, re) => { const n = (t.match(re) || []).length, other = (t.match(/[a-z가-힯]/gi) || []).length; return n > 0 && n * 2 >= other }
function aiUserEl(m) {
  const ctx = Array.isArray(m.ctx) && m.ctx.length ? h('div', { class: 'ai-uctx' }, m.ctx.map((c) => h('span', null, svgIcon('file-text'), c.title || tt('제목 없음')))) : null
  const imgs = aiCleanImgs(m.images)
  return h('div', { class: 'ai-u' }, imgs.length ? h('div', { class: 'ai-uimgs' }, imgs.map((im) => aiImgThumb(im))) : null,
    m.content || !imgs.length ? h('div', { class: 'ai-bubble' }, m.content) : null, ctx)
}
/** 질문 하나에 대한 답: 단계(assistant 메시지)마다 글 · 도구 단계 줄, 끝에 동작 단추 */
function aiTurnEl(items, results, last) {
  const busy = !!AC.busy && last && AC.busy.chat === AC.chat
  const el = h('div', { class: 'ai-a' + (busy ? ' busy' : '') }, h('div', { class: 'ai-who' }, svgIcon('sparkles'), h('span', null, items[0].model || 'AI')))
  for (const m of items) {
    const live = busy && AC.busy.msg === m && AC.busy.phase === 'stream'
    if (m.content || live) {
      const md = h('div', { class: 'ai-md' })
      if (m.content) aiFillMd(md, m.content)
      if (live) { AC.live = { el, md, msg: m }; if (!m.content) md.append(aiDots()) }
      el.append(md)
    }
    const calls = Array.isArray(m.tool_calls) ? m.tool_calls : []
    if (calls.length) el.append(h('div', { class: 'ai-steps' }, calls.map((c) => aiStepEl(c, results.get(c.id), busy))))
    if (m.note) el.append(h('div', { class: 'ai-note' }, m.note))
    if (m.error) el.append(h('div', { class: 'ai-err', role: 'alert' }, svgIcon('triangle-alert'), h('span', null, m.error),
      // 오류 글은 기록(localStorage)에 남으므로 예전 한국어 글과 영어 글을 모두 알아본다
      /키가 맞지|권한|모델|API key|permission|model name/i.test(m.error) ? h('button', { type: 'button', class: 'ai-link-btn', onclick: aiOpenSettings }, tt('설정 열기')) : null))
    if (m.stopped) el.append(h('div', { class: 'ai-note' }, tt('응답을 멈췄습니다')))
  }
  if (!busy) el.append(aiBotActs(items, last))
  return el
}
const AI_STEP_WORD = { denied: tt('거부함'), skipped: tt('건너뜀'), stopped: tt('중단됨') }
/** 도구 호출 한 줄: 아이콘 · 무엇을 했는지 · 열기. 허용을 묻는 중이면 승인 카드 */
function aiStepEl(call, res, busy) {
  const name = call.function.name, def = aiAgentToolDef(name), label = def ? def.label : name
  // 서버 설정이 지워졌거나 다시 연결하기 전(기록을 다시 그릴 때)에도 MCP 도구 줄은 외부 도구 모양을 지킨다
  const mcp = !def && name.startsWith('mcp__'), write = def ? !!def.write : mcp
  if (res && res.status === 'ask' && res.ask) return aiAskEl(res.ask)
  const st = res && res.status !== 'ask' && res.status !== 'run' ? res.status : busy ? 'run' : 'stopped'
  const word = AI_STEP_WORD[st]
  const text = (word ? word + ' · ' : '') + ((res && res.summary) || label)
  const open = res && res.page && st === 'done' && pageById(res.page) ? h('a', { class: 'ai-step-open', href: '#p/' + res.page }, tt('열기')) : null
  return h('div', { class: 'ai-step ' + st + (write ? ' w' : ''), dataset: { tool: name } },
    h('div', { class: 'ai-step-r' }, st === 'run' ? h('span', { class: 'ai-spin', 'aria-hidden': 'true' }) : svgIcon(st === 'error' ? 'triangle-alert' : st === 'denied' ? 'ban' : (def && def.icon) || (mcp ? 'globe' : 'sparkles')),
      h('span', { class: 'ai-step-t' }, text), open),
    res && res.detail && st === 'error' ? h('div', { class: 'ai-step-d' }, res.detail) : null,
    res && res.feedback ? h('div', { class: 'ai-step-fb' }, res.feedback) : null)
}
/** 승인 카드: 무엇을 어디에 바꾸는지와 미리보기(지금 → 바뀐 뒤), 허용 · 이 대화에서 모두 허용 · 거부 */
function aiAskEl(a) {
  const mcp = !!a.mcp // MCP 도구(ai-mcp.js): 문서가 아니라 이 파일 밖의 서버를 바꾼다
  const box = (cls, label, blocks) => { const md = h('div', { class: 'ai-md' }); aiFillBlocks(md, blocks); return h('div', { class: 'ai-prev ' + cls }, h('div', { class: 'ai-prev-l' }, label), md) }
  const btn = (label, kind, cls, title) => h('button', { type: 'button', class: 'ai-ask-b ' + cls, title, onclick: () => aiAnswer({ kind }) }, label)
  const old = mcp ? null : a.old && a.old.length ? a.old : null, add = a.blocks && a.blocks.length ? a.blocks : null
  return h('div', { class: 'ai-ask' + (mcp ? ' mcp' : ''), role: 'group', 'aria-label': mcp ? tt('MCP 도구 실행 허용 요청') : tt('AI 편집 허용 요청'), dataset: { tool: a.name } },
    h('div', { class: 'ai-ask-h' }, svgIcon(a.icon || 'pencil'), h('b', null, a.title)),
    h('div', { class: 'ai-ask-t' }, a.target),
    a.note ? h('div', { class: 'ai-ask-n' }, a.note) : null,
    a.view ? h('div', { class: 'ai-ask-n warn' }, tt('지금은 보기 모드입니다. 허용하면 편집 모드로 바꿉니다.')) : null,
    old ? box('old', add ? tt('지금', null, 'before') : tt('지울 내용'), old) : null,
    add ? box('new', old ? tt('바뀐 뒤') : mcp ? tt('요청 인자') : tt('넣을 내용'), add) : null,
    h('div', { class: 'ai-ask-q' }, mcp ? tt('외부 MCP 서버로 이 요청을 보내려고 합니다. 허용할까요?') : tt('AI가 문서를 바꾸려고 합니다. 허용할까요?')),
    h('div', { class: 'ai-ask-bs' },
      btn(tt('허용'), 'allow', 'primary', tt('이번만 허용 (Enter)')),
      btn(tt('이 대화에서 모두 허용'), 'always', '', mcp ? tt('이 대화에서는 더 묻지 않고 실행합니다') : tt('이 대화에서는 더 묻지 않고 바꿉니다')),
      btn(tt('거부'), 'deny', 'danger', tt('거부하고 멈춤 (Esc)'))),
    h('div', { class: 'ai-ask-hint' }, mcp ? tt('이 요청은 이 파일 밖의 서버에서 실행되며 Ctrl+Z로 되돌릴 수 없습니다. 다르게 하려면 아래에 적어 보내세요.')
      : tt('바꾼 것은 Ctrl+Z로 되돌릴 수 있습니다. 다르게 하려면 아래에 적어 보내세요.')))
}
const aiDots = () => h('span', { class: 'ai-dots', 'aria-label': tt('응답을 기다리는 중') }, h('i'), h('i'), h('i'))
/** 답 끝의 단추: 복사 · 다시 생성(마지막 답만) · 페이지에 추가. 글은 그 답의 마지막 단계 글 */
function aiBotActs(items, last) {
  const m = [...items].reverse().find((x) => x.content)
  const act = (icon, label, onclick, cls = '') => h('button', { type: 'button', class: 'ai-act ' + cls, title: label, 'aria-label': label, onclick }, icon)
  return h('div', { class: 'ai-acts' },
    m ? act(svgIcon('copy'), tt('복사'), () => copyText(m.content, tt('응답을 복사했습니다'))) : null,
    last ? act(svgIcon('refresh-cw'), tt('다시 생성'), aiRetry) : null,
    m ? h('button', { type: 'button', class: 'ai-act ai-ins', onclick: () => aiInsert(m) }, svgIcon('list-plus'), h('span', null, tt('페이지에 추가'))) : null)
}
/** 받는 중인 응답만 다시 그린다(한 프레임에 한 번) */
function aiPaintLive() {
  if (AC.frame) return
  AC.frame = requestAnimationFrame(() => {
    AC.frame = 0
    const L = AC.live
    if (!L || !L.md.isConnected) return
    aiFillMd(L.md, L.msg.content)
    if (!L.msg.content) L.md.append(aiDots())
    if (AC.pinned) AC.p.list.scrollTop = AC.p.list.scrollHeight
  })
}
function aiPaintChips() {
  const P = AC.p
  if (!P.chips) return
  const cur = curPage()
  const chip = (p, onx, isCur) => h('span', { class: 'ai-chip' + (isCur ? ' cur' : ''), title: isCur ? tt('지금 페이지(페이지를 옮기면 따라갑니다)') : pathHint(p) || p.title || '' },
    h('a', { href: '#p/' + p.id }, h('span', { class: 'ai-pi' }, pageIcon(p)), h('span', { class: 'ai-pt' }, p.title || tt('제목 없음'))),
    h('button', { type: 'button', class: 'ai-x', title: tt('맥락에서 빼기'), 'aria-label': tt('맥락에서 빼기'), onclick: onx }, svgIcon('x')))
  AC.extra = AC.extra.filter((id) => pageById(id) && !(AC.cur && cur && id === cur.id))
  P.chips.replaceChildren(
    ...(AC.cur && cur ? [chip(cur, () => { AC.cur = false; aiPaintChips(); P.input.focus() }, true)] : []),
    ...AC.extra.map((id) => chip(pageById(id), () => { AC.extra = AC.extra.filter((x) => x !== id); aiPaintChips(); P.input.focus() })),
    h('button', { type: 'button', class: 'ai-add', title: tt('맥락에 페이지 추가 (@)'), onclick: (e) => aiPickPage(e.currentTarget) }, svgIcon('at-sign'),
      AC.cur || AC.extra.length ? null : h('span', null, tt('페이지 추가'))))
}
function aiPaintModel() {
  const p = aiProvider(), s = p && aiToolSupport(p.id, aiModelOf(p)), bad = aiNoToolsNow(p)
  // 그대로면 다시 그리지 않는다: 창에 초점이 들어올 때(focusin)도 부르는데, 누르는 중인 글자를 갈아 끼우면 click이 오지 않는다
  const sig = p ? `${p.id}|${aiModelOf(p)}|${s.tools}|${s.from}|${aiVisionSupport(p.id, aiModelOf(p))}` : ''
  if (AC.p.model.dataset.sig === sig && AC.p.model.firstChild) return
  AC.p.model.dataset.sig = sig
  AC.p.model.replaceChildren(svgIcon(bad ? 'ban' : 'sparkles'), h('span', null, p ? `${p.name} · ${aiModelOf(p)}` : tt('프로바이더 설정 필요')), svgIcon('chevron-down'))
  AC.p.model.classList.toggle('no-tools', !!bad)
  AC.p.model.title = tt('프로바이더 · 모델') + (s ? ' · ' + AI_TOOLS_UI[s.tools].text : '') + (p && aiVisionSupport(p.id, aiModelOf(p)) === 'no' ? ' · ' + tt('이미지 못 읽음') : '')
}
/** 허용을 묻는 중에 입력칸에 글이 있으면: 보내기 = 거부하고 그 말을 전하기 */
const aiFeedbackReady = () => !!(AC.busy && AC.busy.wait && AC.p.input && AC.p.input.value.trim())
function aiPaintSend() {
  const P = AC.p
  if (!P.send) return
  const fb = aiFeedbackReady(), stop = !!AC.busy && !fb
  P.send.replaceChildren(stop ? svgIcon('square') : svgIcon('arrow-up'))
  P.send.title = fb ? tt('거부하고 이렇게 하라고 알려 주기 (Enter)') : stop ? tt('응답 멈추기') : tt('보내기 (Enter)')
  P.send.setAttribute('aria-label', P.send.title)
  P.send.classList.toggle('stop', stop)
  P.send.disabled = !AC.busy && !P.input.value.trim() && !AC.imgs.length
  P.input.placeholder = AC.busy && AC.busy.wait ? tt('거부하고 다르게 하라고 알려 주세요…') : AI_PLACEHOLDER
}
const aiPerm = () => (AC.chat && AI_PERMS.includes(AC.chat.perm) ? AC.chat.perm : AC.perm)
function aiPaintPerm() {
  const P = AC.p
  if (!P.perm) return
  const u = AI_PERM_UI[aiPerm()]
  P.perm.replaceChildren(svgIcon(u.icon), h('span', null, u.label), svgIcon('chevron-down'))
  P.perm.title = tt('편집 권한') + ' · ' + u.hint
  P.perm.dataset.perm = aiPerm()
}
function aiPaintInsert() {
  if (!AC.el) return
  const why = aiInsertBlocked()
  for (const b of AC.el.querySelectorAll('.ai-ins')) { b.disabled = !!why; b.title = why || tt('응답을 페이지에 블록으로 추가 (실행 취소 가능)') }
}

// ---- 동작 ----
function aiContextPages() {
  const cur = curPage(), out = []
  if (AC.cur && cur) out.push(cur)
  for (const id of AC.extra) { const p = pageById(id); if (p && !out.includes(p)) out.push(p) }
  return out
}
function aiStartChat() {
  aiStop()
  AC.chat = null
  AC.cur = true; AC.extra = []; AC.imgs = []; AC.perm = 'ask'
  AC.p.input.value = ''; aiAutosize()
  aiRender()
  AC.p.input.focus()
}
function aiSend(text) {
  text = str(text).trim()
  if (AC.busy) { // 허용을 묻는 중: 거부하고 그 말을 모델에 전한다(첨부 그림은 입력칸에 남는다)
    if (AC.busy.wait && text) { AC.p.input.value = ''; aiAutosize(); aiAnswer({ kind: 'deny', feedback: text }) }
    return
  }
  if (!text && !AC.imgs.length) return
  const p = aiProvider()
  if (!p) { aiRender(); toast(tt('먼저 AI 프로바이더를 설정하세요')); aiOpenSettings(); return }
  if (!aiModelOf(p)) { toast(tt('AI 프로바이더 설정에서 모델을 고르세요')); aiOpenSettings(); return } // 로컬 서버에 모델이 없다
  if (!AC.chat) AC.chat = aiNewChat(AC.perm)
  const pages = aiContextPages(), imgs = AC.imgs
  AC.chat.messages.push({ role: 'user', content: text, at: nowIso(), ...(pages.length ? { ctx: pages.map((q) => ({ id: q.id, title: q.title || tt('제목 없음') })) } : null),
    ...(imgs.length ? { images: imgs.map(({ key, w, h, name }) => ({ key, w, h, ...(name ? { name } : null) })) } : null) })
  if (!AC.chat.title) AC.chat.title = (text || tt('이미지 {n}장', { n: imgs.length })).replace(/\s+/g, ' ').slice(0, 60)
  AC.p.input.value = ''; aiAutosize()
  AC.imgs = []
  if (imgs.length) { void aiImgPut(imgs); aiSaveChat(AC.chat) } // 그림을 가리키는 기록을 먼저 남긴다(다른 탭의 치우기가 지우지 않게)
  void aiRun(p, pages)
}
/** 에이전트 루프: 묻고 → 도구를 부르면 실행해 결과를 붙이고 → 다시 묻는다. 도구 없이 답하거나, 실패 · 멈춤 · 거부이거나,
 *  AI_MAX_STEPS번이면 끝. 맥락 페이지는 단계마다 다시 읽는다(도구가 바꿨을 수 있다). */
async function aiRun(p, pages) {
  const chat = AC.chat, model = aiModelOf(p)
  const ctl = typeof AbortController === 'function' ? new AbortController() : null
  const busy = AC.busy = { ctl, chat, msg: null, phase: 'stream', wait: null }
  if (AC.chat === chat) aiPaintSend() // 연결을 기다리는 동안에도 멈춤 단추를 보인다
  try {
    for (let step = 1; ; step++) {
      const perm = AI_PERMS.includes(chat.perm) ? chat.perm : 'ask'
      // MCP 서버의 도구 목록을 맞춘다(설정이 없거나 읽기만 모드면 곧바로 지나간다). 연결을 기다리는 중에 멈추면 응답 없이 끝낸다
      if (perm !== 'read' && !aiNoToolsNow(p) && typeof aiMcpSync === 'function') {
        await aiMcpSync({ signal: ctl ? ctl.signal : null })
        if (ctl && ctl.signal.aborted) { chat.messages.push({ role: 'assistant', content: '', at: nowIso(), model: `${p.name} · ${model}`, stopped: true }); break }
      }
      const vision = aiVisionSupport(p.id, model) !== 'no'
      const tools = aiNoToolsNow(p) ? null : aiToolSpecs(perm, { images: vision }) // 도구를 못 쓰는 줄 아는 모델에는 보내지 않는다
      const msg = { role: 'assistant', content: '', at: nowIso(), model: `${p.name} · ${model}` }
      chat.messages.push(msg)
      busy.msg = msg; busy.phase = 'stream'
      if (AC.chat === chat) aiRender()
      if (step === 1) await aiImgLoadChat(chat) // 지난 질문에 붙인 그림(이 브라우저의 IndexedDB). 기다리는 동안에도 질문과 응답 자리는 보인다
      const history = aiApiMessages(chat.messages.slice(0, -1), { reasoning: p.id })
      let r
      try {
        r = await aiChatStream(p, model, [{ role: 'system', content: aiSystemPrompt(pages, tools ? perm : null, { vision: !!tools && vision }) }, ...history],
          { signal: ctl ? ctl.signal : undefined, tools, onDelta: (t) => { msg.content += t; if (AC.chat === chat) aiPaintLive() } })
      } catch (e) {
        if (ctl && ctl.signal.aborted) msg.stopped = true
        else msg.error = (e && e.message) || tt('응답을 받지 못했습니다')
        break
      }
      // 써 본 결과를 기억한다(모델을 고를 때 보인다). 도구 없이 답하면 대화마다 한 번 알린다
      if (r.noTools) aiLearnTools(p.id, model, 'no')
      else if (r.toolsOk && aiToolSupport(p.id, model).from !== 'tried') aiLearnTools(p.id, model, 'yes')
      if ((r.noTools || !tools) && !chat.messages.some((m) => m.note === AI_NOTOOLS_NOTE)) msg.note = AI_NOTOOLS_NOTE
      if (r.noImages && aiVisionSupport(p.id, model) !== 'no') aiLearnVision(p.id, model, 'no')
      else if (r.imagesOk && aiVisionSupport(p.id, model) !== 'yes') aiLearnVision(p.id, model, 'yes')
      if (r.noImages && !chat.messages.some((m) => m.note === AI_NOIMG_NOTE)) msg.note = msg.note ? msg.note + ' ' + AI_NOIMG_NOTE : AI_NOIMG_NOTE
      if ((r.noTools || r.noImages) && AC.chat === chat) { aiPaintModel(); aiPaintAtts() }
      if (!r.toolCalls.length) { if (!msg.content.trim()) msg.error = tt('빈 응답을 받았습니다'); break }
      msg.tool_calls = r.toolCalls
      if (r.reasoning) msg.reasoning_details = r.reasoning // 이 질문이 끝날 때까지만 둔다(다음 단계 요청에 돌려준다)
      if (r.items) msg.resp_items = r.items
      busy.phase = 'tools'
      const go = await aiRunTools(chat, msg, ctl)
      chat.updated = nowIso()
      aiSaveChat(chat)
      if (!go) break
      if (step >= AI_MAX_STEPS) { msg.note = tt('한 번에 {n}단계까지만 진행합니다. 이어서 하려면 “계속”이라고 보내세요.', { n: AI_MAX_STEPS }); break }
    }
  } finally {
    if (AC.busy === busy) AC.busy = null
    for (const m of chat.messages) { delete m.reasoning_details; delete m.resp_items; AI_TOOL_IMGS.delete(m) } // 다음 질문부터는 필요 없고, 크기만 차지한다
    chat.updated = nowIso()
    aiSaveChat(chat)
    if (AC.chat === chat) aiRender(); else aiPaintSend()
  }
}
/** 한 단계의 도구 호출들을 차례로 실행하고 결과(tool 메시지)를 붙인다. 이어서 모델에 물을지(true) 돌려준다.
 *  거부되면 나머지는 건너뛴다(거부하며 남긴 말이 있으면 이어서 묻고, 없으면 멈춘다). 멈추면 나머지는 중단됨으로 채운다. */
async function aiRunTools(chat, msg, ctl) {
  let skip = '', go = true
  for (const call of msg.tool_calls) {
    const def = aiAgentToolDef(call.function.name)
    const res = { role: 'tool', tool_call_id: call.id, name: call.function.name, content: '', at: nowIso(), status: 'run' }
    chat.messages.push(res)
    const stopped = ctl && ctl.signal.aborted
    if (skip || stopped) {
      Object.assign(res, { status: stopped ? 'stopped' : 'skipped', summary: def ? def.label : call.function.name,
        content: JSON.stringify({ ok: false, error: stopped ? 'The user stopped the assistant.' : 'Skipped because the user denied an earlier action.' }) })
      continue
    }
    const out = await aiExecTool(call, { chat, perm: AI_PERMS.includes(chat.perm) ? chat.perm : 'ask', ask: (a) => aiAsk(chat, res, a, ctl), signal: ctl && ctl.signal })
    delete res.ask
    if (out.images) AI_TOOL_IMGS.set(res, out.images) // 다음 단계 요청에 싣는다(기록에는 남기지 않는다)
    Object.assign(res, { status: out.status, content: aiResultText(out.result), summary: out.summary,
      ...(out.detail ? { detail: out.detail } : null), ...(out.page ? { page: out.page } : null), ...(out.feedback ? { feedback: out.feedback } : null) })
    if (out.status === 'denied') { skip = 'denied'; if (!out.feedback) go = false }
    if (out.status === 'stopped') { skip = 'stopped'; go = false }
    if (AC.chat === chat) aiRender()
  }
  if (ctl && ctl.signal.aborted) { go = false; msg.stopped = true }
  return go
}
/** 허용을 묻는다: 승인 카드를 그리고 답(aiAnswer) 또는 멈춤을 기다린다 */
function aiAsk(chat, res, a, ctl) {
  return new Promise((resolve) => {
    const busy = AC.busy
    const w = { res, finish: null }
    const onAbort = () => w.finish({ kind: 'stop' })
    w.finish = (d) => {
      if (!busy || busy.wait !== w) return
      busy.wait = null
      if (ctl) ctl.signal.removeEventListener('abort', onAbort)
      resolve(d)
    }
    res.status = 'ask'; res.ask = a
    busy.wait = w
    if (ctl) ctl.signal.addEventListener('abort', onAbort)
    if (AC.chat === chat && AC.open) {
      aiRender()
      // 채팅에 있던 초점은 허용 단추로(Enter 허용 · Esc 거부). 입력칸에 쓰던 글이 있으면 그대로 둔다
      const yes = AC.p.list.querySelector('.ai-ask .ai-ask-b.primary')
      if (yes && AC.el.contains(document.activeElement) && !AC.p.input.value.trim()) yes.focus({ preventScroll: true })
    } else toastAction(a && a.mcp ? tt('AI가 외부 도구 실행 허용을 기다립니다') : tt('AI가 문서를 바꾸려고 허용을 기다립니다'), tt('보기'), () => { if (AC.chat !== chat) { AC.chat = chat; AC.perm = chat.perm } aiChatOpen() }, 10000)
  })
}
/** 승인 카드의 답: allow · always(이 대화는 이제 묻지 않는다) · deny(feedback이 있으면 모델에 전하고 이어 간다)
 *  MCP 도구의 'always'는 편집 권한이 아니라 이 대화의 MCP 자동 허용(chat.mcpAuto)만 켠다 */
function aiAnswer(d) {
  const busy = AC.busy, w = busy && busy.wait
  if (!w) return
  if (d.kind === 'always') {
    if (w.res && w.res.ask && w.res.ask.mcp) busy.chat.mcpAuto = true
    else { busy.chat.perm = 'auto'; if (AC.chat === busy.chat) AC.perm = 'auto'; aiPaintPerm() }
  }
  w.finish(d)
}
function aiStop() { if (AC.busy && AC.busy.ctl) AC.busy.ctl.abort() }
/** 마지막 답(단계 · 도구 결과 모두)을 지우고 그 질문을 그때의 맥락으로 다시 보낸다. 이미 바꾼 문서는 그대로다(Ctrl+Z로 되돌린다) */
function aiRetry() {
  const chat = AC.chat
  if (!chat || AC.busy) return
  const p = aiProvider()
  if (!p || !aiModelOf(p)) { aiOpenSettings(); return }
  while (chat.messages.length && chat.messages[chat.messages.length - 1].role !== 'user') chat.messages.pop()
  const q = chat.messages[chat.messages.length - 1]
  if (!q) return
  const pages = (q.ctx || []).map((c) => pageById(c.id)).filter(Boolean)
  void aiRun(p, pages)
}
function aiInsert(m) {
  const r = aiInsertToPage(m.content, AC.lastBlock)
  if (!r) return
  AC.lastBlock = { page: r.page, id: r.id } // 이어서 넣으면 그 아래로
  toast(tt('블록 {n}개를 페이지에 추가했습니다 (Ctrl+Z로 되돌리기)', { n: r.count }))
}
/** 설정 창 › AI 를 연다. 고친 값은 곧바로 저장되고, 아래 'offidia:ai-settings' 로 이 창을 다시 그린다 */
function aiOpenSettings() { openAiSettings() }
function aiOpenMcpSettings() {
  Promise.resolve(openMcpSettings()).then(() => { if (AC.el) aiRender() })
}
// 설정 창에서 프로바이더 · 키 · 모델을 고치면: 모델 단추와(대화가 비었으면) 첫 안내를 다시 그린다. 답을 받는 중이면 단추만
window.addEventListener('offidia:ai-settings', () => {
  if (!AC.el) return
  if (AC.busy || (AC.chat && AC.chat.messages.length)) aiPaintModel()
  else aiRender()
})
function aiLoadChat(id) {
  const c = aiLoadChats().find((x) => x.id === id)
  if (!c) return
  if (!(AC.chat && AC.chat.id === id)) { aiStop(); AC.chat = c; AC.perm = c.perm } // 다른 대화로 가면 받던 응답은 멈춘다(멈춘 데까지 저장)
  aiRender()
  AC.p.input.focus()
}

// ---- 메뉴 · 고르기 ----
function aiHistoryMenu(anchor) {
  const chats = aiLoadChats(), curId = AC.chat && AC.chat.id
  const items = [{ label: tt('새 채팅'), icon: 'square-pen', action: aiStartChat }]
  if (chats.length) items.push({ section: tt('최근 대화') }, ...chats.map((c) => ({ label: c.title || tt('제목 없는 대화'), hint: cmTime(c.updated || c.created), checked: c.id === curId, action: () => aiLoadChat(c.id) })))
  if (AC.chat && AC.chat.messages.length) items.push({ section: tt('이 대화') }, { label: tt('이 대화 삭제'), icon: '🗑', danger: true, action: () => {
    const id = AC.chat.id
    aiStop(); aiDeleteChat(id); aiStartChat(); toast(tt('대화를 삭제했습니다'))
  } })
  openMenu(anchor.getBoundingClientRect(), items, { keyboard: true, cls: 'ai-menu' })
}
function aiModelMenu(anchor) {
  const s = aiSettings(), cur = aiProvider()
  const items = [{ section: tt('프로바이더 · 모델') }]
  for (const id of AI_IDS) {
    const p = aiProvider(id)
    if (!p) continue
    const t = aiToolSupport(id, aiModelOf(p)).tools, noImg = aiVisionSupport(id, aiModelOf(p)) === 'no'
    items.push({ label: `${p.name} · ${aiModelOf(p)}`, hint: (p.model ? tt('설정한 모델') : tt('기본 모델')) + ' · ' + AI_TOOLS_UI[t].short + (noImg ? ' · ' + tt('이미지 못 읽음') : ''), icon: t === 'no' || t === 'nochat' ? 'ban' : 'sparkles', checked: cur && cur.id === id,
      action: () => { aiSaveSettings({ ...s, active: id }); aiPaintModel(); aiPaintAtts(); if (!AC.chat || !AC.chat.messages.length) aiRender() } })
  }
  if (items.length === 1) items.push({ label: tt('설정한 프로바이더가 없습니다'), off: true })
  items.push({ section: tt('설정') }, { label: tt('모델 · 키 설정…'), icon: 'key-round', action: aiOpenSettings },
    { label: tt('MCP 서버…'), icon: 'globe', action: aiOpenMcpSettings })
  openMenu(anchor.getBoundingClientRect(), items, { keyboard: true, cls: 'ai-menu' })
}
/** 편집 권한: 편집 전 묻기(기본) · 편집 자동 허용 · 읽기만. 대화마다 기억한다(새 채팅은 늘 묻기부터) */
function aiPermMenu(anchor) {
  const cur = aiPerm()
  const items = [{ section: tt('편집 권한') }, ...AI_PERMS.map((k) => ({ label: AI_PERM_UI[k].label, hint: AI_PERM_UI[k].hint, icon: AI_PERM_UI[k].icon, checked: k === cur, action: () => aiSetPerm(k) }))]
  openMenu(anchor.getBoundingClientRect(), items, { keyboard: true, cls: 'ai-menu ai-perm-menu' })
}
function aiSetPerm(k) {
  if (!AI_PERMS.includes(k)) return
  AC.perm = k
  if (AC.chat) { AC.chat.perm = k; if (AC.chat.messages.length && !AC.busy) aiSaveChat(AC.chat) }
  aiPaintPerm()
  // 묻는 중에 자동 허용으로 바꾸면 그 요청도 허용, 읽기만으로 바꾸면 거부
  if (AC.busy && AC.busy.wait && AC.busy.chat === AC.chat && k !== 'ask') aiAnswer({ kind: k === 'auto' ? 'allow' : 'deny' })
}
/** 맥락에 넣을 페이지 고르기. atPos: 입력칸의 @ 자리(고르면 그 @를 지운다) */
function aiPickPage(anchor, atPos = -1) {
  const input = h('input', { type: 'text', class: 'pq', placeholder: tt('맥락에 넣을 페이지 검색'), spellcheck: 'false', 'aria-label': tt('페이지 검색') })
  const listEl = h('div', { class: 'olist' })
  let found = [], active = 0
  const pick = (p) => {
    closePop()
    if (!p) return
    const cur = curPage()
    if (cur && p.id === cur.id) AC.cur = true
    else if (!AC.extra.includes(p.id)) AC.extra.push(p.id)
    const ta = AC.p.input
    if (atPos >= 0 && ta.value[atPos] === '@') { ta.value = ta.value.slice(0, atPos) + ta.value.slice(atPos + 1); ta.setSelectionRange(atPos, atPos) }
    aiPaintChips(); aiPaintSend()
    ta.focus()
  }
  const paint = () => Array.from(listEl.children).forEach((el, i) => el.classList.toggle('active', i === active))
  const fill = () => {
    const q = input.value.trim().toLowerCase(), cur = curPage()
    const inCtx = new Set(aiContextPages().map((p) => p.id))
    found = S.doc.pages.filter((p) => !p.tpl && !inCtx.has(p.id) && (!q || (p.title || tt('제목 없음')).toLowerCase().includes(q)))
      .sort((a, b) => (cur && a.id === cur.id ? -1 : cur && b.id === cur.id ? 1 : str(b.updated || b.created).localeCompare(str(a.updated || a.created)))).slice(0, 30)
    active = 0
    listEl.replaceChildren(...found.map((p, i) => h('div', { class: 'oi', onmousedown: (e) => e.preventDefault(), onclick: () => pick(p), onmousemove: () => { if (active !== i) { active = i; paint() } } },
      h('span', null, pageIcon(p)),
      h('span', { style: 'min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap' }, p.title || tt('제목 없음'),
        cur && p.id === cur.id ? h('small', { style: 'color:var(--faint);margin-left:6px' }, tt('지금 페이지'))
          : pathHint(p) ? h('small', { style: 'color:var(--faint);margin-left:6px' }, pathHint(p)) : null))))
    if (!found.length) listEl.append(h('div', { class: 'pad', style: 'color:var(--faint)' }, tt('더할 페이지가 없습니다')))
    paint()
  }
  input.addEventListener('input', fill)
  input.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!found.length) return
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + found.length) % found.length
      paint()
      listEl.children[active].scrollIntoView({ block: 'nearest' })
    } else if (e.key === 'Enter') { e.preventDefault(); pick(found[active]) }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePop(); AC.p.input.focus() }
  })
  fill()
  const rect = anchor.getBoundingClientRect()
  openPop({ getBoundingClientRect: () => rect }, () => h('div', null, h('div', { class: 'sec' }, tt('맥락에 페이지 추가')), input, listEl), { focus: '.pq', cls: 'ai-pick' })
}
