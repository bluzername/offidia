// ---- 클라우드 저장: 연결 대화상자, 로그인, 파일 고르기, 메뉴 --------------------------------
// 흐름: 저장할 곳 고르기(드롭다운 · 처음이면 앱 키) → 로그인(한 번) → 쓸 파일 고르기(새로 올리기 또는 다른 기기에서 올린 파일)
//   → adopt로 저장 대상으로 삼는다. 이어 둔 파일이 있으면(link) 로그인만 다시 하고 그 파일에 잇는다.
const CLOUD_IDS = ['dropbox', 'gdrive']
const CLOUD_LAST = 'offidia:cloud-last'
const cloudWhen = (ms) => (ms ? new Date(ms).toLocaleString(UI_DATE_LOCALE) : '')
const cloudSize = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + 'MB' : Math.max(1, Math.round(n / 1024)) + 'KB')

/** 클라우드에 잇는다. link: 다시 이을 파일(로그인만 다시). true: 연결됨 */
async function cloudConnectFlow(link = null, signal = null, choose = false) {
  cloudMirrorAsk = null // 연결 대화상자를 거치면 거기서 고른 값(이 HTML 파일에도 함께 저장 — cloud-mirror.js)
  let id = link && CLOUD[link.p] ? link.p : null
  if (choose || !(id && cloudReady(id) && cloudAuth(id))) {
    // 앱 키 때문에 로그인이 막히면(클라이언트 유형 · ID · 보안 비밀) 연결 화면을 원인과 함께 다시 열어 고치게 한다
    let keyErr = null
    for (;;) {
      id = await cloudDialog(keyErr ? keyErr.id : id, keyErr)
      if (!id || signal?.aborted) return false
      if (typeof id === 'object') return cloudOtherConnect(id)
      if (cloudAuth(id)) break
      const r = await cloudLogin(id)
      if (r === true) break
      if (r && r.appKey) { keyErr = { id, msg: r.appKey }; continue }
      return false
    }
  }
  if (signal?.aborted) return false
  const relink = !!(link && link.p === id)
  const hd = relink ? cloudHandle(id, link, signal) : await cloudChooseFile(id)
  if (!hd || signal?.aborted) return false
  // 잇는 동안(파일 정보 확인 · 내려받기) 위쪽 띠에 진행과 [중단]을 보인다. 다시 잇기(cloudResume)가 부른 것이면 [중단]은 그것을 멈춘다.
  // 대화상자에서 고른 파일이면 여기서 끊을 신호를 만든다
  let own = null
  if (relink && signal) hd.onStep = (step, size, prog) => cloudBusyBar(link, step, size, prog)
  else {
    own = new AbortController(); hd.signal = own.signal
    const at = { p: id, name: hd.name }, stop = () => { own.abort(); cloudBarHide(); toast(tt('클라우드 연결을 중단했습니다'), 3500) }
    hd.onStep = (step, size, prog) => cloudBusyBar(at, step, size, prog, stop)
  }
  if (F.handle && !F.handle.cloud && dirty()) { try { await flush() } catch { /* 로컬 파일에 못 써도 클라우드로 옮긴다 */ } }
  const ok = await adopt(hd, true, relink)
  if (own && !own.signal.aborted) cloudBarHide()
  if (!ok) return false
  hd.signal = null; hd.onStep = null
  cloudRemember(hd)
  if (S.mode === 'edit') lsSet(modeKey(), 'edit')
  // 이 HTML 파일에도 함께 저장(cloud-mirror.js): 대화상자에서 고른 대로, 대화상자를 거치지 않았으면 이어 둔 파일의 설정대로
  await mirrorApplyAsk()
  if (F.handle !== hd) return true // 함께 저장을 묻는 동안 연결이 바뀌었다
  // 저장 대상이 이 HTML 파일에서 클라우드로 바뀌었다: 이 파일에는 더 이상 저장되지 않는다는 것까지 알린다(cloudLocalNote).
  // 이 파일에도 함께 저장하면 그렇게 알린다
  if (window.offidiaMobile) toast(tt('{target}에 연결했습니다. 편집 내용이 실시간으로 저장됩니다', { target: handleLabel(hd) }), 4000)
  else if (MIRROR.handle) toast(tt('{target}에 연결했습니다. 편집 내용이 클라우드와 이 HTML 파일에 함께 저장됩니다', { target: handleLabel(hd) }), 6000)
  else toast(tt('{target}에 연결했습니다. 이제 편집 내용은 이 HTML 파일이 아니라 클라우드에 저장됩니다', { target: handleLabel(hd) }), 6000)
  return true
}

/** 대화상자에서 클라우드가 아닌 곳(WebDAV 주소 · 로컬 파일 · 이 페이지를 내준 서버)을 골랐다: 그곳에 잇는다.
 *  WebDAV 주소면 클라우드처럼 고른 대로 이 HTML 파일에도 함께 저장한다(cloud-mirror.js) */
async function cloudOtherConnect(other) {
  const ok = await other.connect()
  if (!ok || !mirrorRemote()) return ok
  const hd = F.handle
  await mirrorApplyAsk()
  if (F.handle === hd && MIRROR.handle) toast(tt('{target}에 연결했습니다. 편집 내용이 서버와 이 HTML 파일에 함께 저장됩니다', { target: handleLabel(hd) }), 6000)
  return ok
}

/** 저장할 곳(드롭다운) · 앱 키 · 계정. 고른 공급자 id 또는 null. keyErr: { id, msg } 앱 키를 고쳐야 하는 이유(그 칸에 보이고 등록 정보를 펼친다) */
function cloudDialog(preset, keyErr = null) {
  const last = lsGet(CLOUD_LAST, '')
  const other = {}
  if (!window.offidiaMobile) {
    other.webdav = { name:'WebDAV', ...davAddressPane() }
    if (hasFsa || S.detached) other.local = {
      name:tt('로컬 파일'),
      el:h('p',{class:'x-note'}, S.detached ? tt('이 문서는 아직 어디에도 저장되지 않은 새 문서입니다. 새 HTML 파일로 저장하면 이후의 편집 내용이 그 파일에 실시간으로 저장됩니다.') :
        tt('지금 연 <b>{name}</b>을(를) 고르면 편집 내용이 그 파일에 실시간으로 저장됩니다.',{name:FILE_NAME}).replace(/<\/?b>/g,'')),
      connect:async()=>S.detached ? saveAsNewFile() : connectLocalFile(await rememberedHandle())
    }
    if (davMaybe()) other.host = { name:location.host, el:h('p',null,tt('서버에 실시간 저장')), connect:()=>davConnect(true) }
  }
  const ids = [...CLOUD_IDS, ...Object.keys(other)]
  const sel = h('select', { class:'cl-provider','aria-label':tt('저장할 곳') },
    ids.map(id=>h('option',{value:id},(other[id] || CLOUD[id]).name)))
  sel.value = ids.includes(preset) ? preset : ids.includes(last) ? last : CLOUD_IDS[0]
  const panes = CLOUD_IDS.map(id=>cloudPane(id,keyErr?.id === id ? keyErr.msg : ''))
  let primary
  const show = () => {
    for (const p of panes) p.el.hidden = p.id !== sel.value
    for (const [id,p] of Object.entries(other)) p.el.hidden = id !== sel.value
    const special = !!other[sel.value]
    // 이 HTML 파일에도 함께 저장: 클라우드와 WebDAV 주소에서(로컬 파일 · 이 페이지를 내준 서버는 이 파일에 바로 저장한다)
    if (both) both.el.hidden = special && sel.value !== 'webdav'
    if (note) note.hidden = special || !!both?.value()
    intro.hidden = foot.hidden = special
    if (!primary) return
    primary.textContent = sel.value === 'local' ? (S.detached ? tt('새 파일로 저장…') : tt('파일 선택…')) : special ? tt('연결') : tt('다음')
  }
  sel.addEventListener('change', () => { show(); const field = panes.find(p=>p.id===sel.value)?.first(); if (field) field.focus() })
  // 이 HTML 파일에는 저장되지 않는다는 경고(소개 바로 아래)와, 단추 줄 바로 위의 "이 HTML 파일에도 함께 저장" 체크(켜면 경고를 감춘다 — cloud-mirror.js).
  // 체크는 스크롤되는 폼 밖, 단추 바로 위에 둔다(onOpen): 앱 등록 안내가 펼쳐져 폼이 길어도 늘 보이게
  const note = cloudLocalNote(), both = cloudMirrorRow(note)
  const intro = h('p', { class: 'x-note' }, tt('편집 내용이 클라우드의 HTML 파일에 바로 저장되고, 다른 기기에서 열어 둔 화면에도 몇 초 안에 반영됩니다. 서버나 동기화 프로그램은 쓰지 않습니다.'))
  const foot = h('p', { class: 'x-note' }, tt('로그인 정보와 앱 키는 이 브라우저에만 저장되고 HTML 파일 · 내보내기에는 들어가지 않습니다. 로컬 파일로 열면 같은 브라우저로 연 다른 HTML 파일도 이 저장소를 함께 쓰므로, 권한은 offidia 파일로만 좁혀 받습니다.'))
  const body = h('div', { class: 'x-form cl-form' },
    intro,
    note,
    h('label', { class: 'x-row' }, h('span', null, tt('저장할 곳')), sel),
    Object.values(other).map(p=>p.el),
    panes.map((p) => p.el),
    foot)
  show()
  body.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing || !e.target.classList.contains('cl-key')) return
    e.preventDefault()
    const btn = body.closest('.modal') && body.closest('.modal').querySelector('.acts .primary')
    if (btn) btn.click()
  })
  return modal({ title: tt('실시간 저장'), body, actions: [{ label: tt('취소') }, { label: tt('다음'), primary: true, run: () => {
    if (other[sel.value]) {
      if (both && !both.el.hidden) { cloudMirrorAsk = both.value(); lsSet(MIRROR_PREF, cloudMirrorAsk) }
      return other[sel.value]
    }
    for (const p of panes) cloudSaveApp(p.id, p.value())
    lsSet(CLOUD_LAST, sel.value)
    if (both) { cloudMirrorAsk = both.value(); lsSet(MIRROR_PREF, cloudMirrorAsk) }
    return sel.value
  } }], onOpen: ({el})=>{
    $('.modal',el).classList.add('cl-modal')
    primary = $('.acts .primary',el)
    if (both) $('.modal>.acts',el).before(both.el)
    show()
    const need = panes.find(p=>p.id===sel.value && p.first())
    if (need) need.first().focus()
  } })
    .then((id) => {
      if (typeof id === 'string' && !cloudReady(id)) { toast(tt('{service} 앱 키를 넣어야 연결할 수 있습니다', { service: CLOUD[id].name }), 4000); return cloudDialog(id) }
      return id
    })
}
/** 연결하기 전에 알린다: 연결된 동안은 클라우드에만 쓰므로(cloud-core.js) 지금 연 HTML 파일은 연결하기 전 내용 그대로 남는다.
 *  흔히 로컬 파일에도 저장되는 줄 알고 그 파일을 다른 곳에 옮기거나 다시 연다. 모바일 앱은 문서를 기기에 따로 두므로 빼 둔다 */
function cloudLocalNote() {
  if (window.offidiaMobile) return null
  return h('div', { class: 'cl-local', role: 'note' }, svgIcon('triangle-alert'),
    h('div', null, h('b', null, tt('이 HTML 파일에는 저장되지 않습니다')),
      h('p', null, tt('연결한 뒤의 편집 내용은 클라우드의 파일에만 저장되고, 지금 연 이 HTML 파일은 연결하기 전 내용 그대로 남습니다. 이 브라우저에서 이 파일을 다시 열면 클라우드에 다시 연결해 최신 내용을 볼 수 있습니다.'))))
}
/** 공급자 한 곳의 칸: 계정 줄(로그아웃) · 앱 등록 정보(코드에 키가 없을 때). keyErr: 앱 키 문제(보이고 등록 정보를 펼친다) */
function cloudPane(id, keyErr = '') {
  const P = CLOUD[id], app = cloudApp(id), builtin = cloudBuiltin(id)
  const acct = h('span', { class: 'cl-acct' })
  const out = h('button', { type: 'button', class: 'cl-logout' }, tt('로그아웃'))
  const paint = () => {
    const a = cloudAuth(id)
    acct.textContent = a ? tt('로그인됨') + (a.account ? ' · ' + a.account : '') : tt('로그인 전')
    acct.classList.toggle('on', !!a)
    out.hidden = !a
  }
  out.addEventListener('click', async () => { await cloudLogout(id); paint() })
  const inputs = builtin ? [] : P.fields.map((f) => h('input', { type: f.secret ? 'password' : 'text', class: 'cl-key', value: app[f.key] || '', placeholder: f.hint || '',
    autocomplete: 'off', spellcheck: 'false', 'aria-label': `${P.name} ${f.label}`, dataset: { key: f.key }, 'data-lpignore': 'true', 'data-1p-ignore': 'true' }))
  const ready = cloudReady(id)
  const setup = builtin ? null : h('details', { class: 'cl-app', open: !ready || !!keyErr },
    h('summary', null, tt('앱 등록 정보') + ' ', h('span', { class: 'cl-need' + (ready && !keyErr ? ' on' : '') }, keyErr ? tt('고쳐야 함') : ready ? tt('입력됨') : tt('처음 한 번 필요'))),
    h('ol', { class: 'cl-steps' }, P.setup.map((s) => h('li', null, s))),
    h('a', { class: 'cl-link', href: P.consoleUrl, target: '_blank', rel: 'noopener noreferrer' }, tt('{name} 열기', { name: P.consoleName }) + ' ', svgIcon('arrow-up-right')),
    P.fields.map((f, i) => h('label', { class: 'cl-field' }, h('span', null, f.label), inputs[i])))
  const el = h('section', { class: 'cl-prov', dataset: { provider: id } },
    h('div', { class: 'cl-head' }, h('b', null, P.name), acct, out),
    h('p', { class: 'x-note' }, P.blurb),
    keyErr && h('p', { class: 'cl-err cl-keyerr', role: 'alert' }, keyErr),
    builtin && keyErr && h('p', { class: 'x-note' }, tt('앱 키가 코드(CLOUD_BUILTIN)에 적혀 있어 여기서 바꿀 수 없습니다. 코드의 값을 고친 뒤 다시 빌드하세요.')),
    setup)
  paint()
  return { id, el, value: () => Object.fromEntries(inputs.map((i) => [i.dataset.key, i.value.trim()])), first: () => inputs.find((i) => !i.value.trim()) || (keyErr ? inputs[0] || null : null) }
}
async function cloudLogout(id) {
  const a = cloudAuth(id)
  if (F.handle && F.handle.cloud === id) { disconnect(false); toast(tt('{service}에서 로그아웃해 연결을 끊었습니다', { service: CLOUD[id].name })) }
  cloudSetAuth(id, null)
  if (a && CLOUD[id].revoke) { try { await CLOUD[id].revoke(a) } catch { /* 토큰은 이미 지웠다 */ } }
}

// ---- 로그인 ----
/** true: 로그인됨 · false: 취소/실패(알림으로 알렸다) · { appKey: 이유 }: 앱 키를 고쳐야 한다 */
async function cloudLogin(id) {
  const P = CLOUD[id], app = cloudApp(id)
  let t
  try { t = P.login === 'device' ? await cloudDeviceLogin(id, app) : await cloudCodeLogin(id, app) } catch (e) {
    if (e && e.name === 'AppKeyError') { if (toastEl && !toastEl.hidden) moHide(toastEl); return { appKey: cloudErrMsg(e) } } // “준비하는 중…”을 걷고 연결 화면에서 알린다
    toast(cloudErrMsg(e), 5000); return false
  }
  if (!t) return false
  cloudSetAuth(id, t)
  try { const name = await P.account(); if (name) cloudSetAuth(id, { ...cloudAuth(id), account: name }) } catch { /* 이름은 없어도 된다 */ }
  return true
}
/** Dropbox: 허용 페이지를 새 탭에서 열고, 거기서 받은 코드를 붙여넣는다(틀리면 다시 묻는다) */
async function cloudCodeLogin(id, app) {
  const P = CLOUD[id], st = await P.authStart(app)
  let err = ''
  for (;;) {
    const input = h('input', { type: 'text', class: 'cl-code-in', placeholder: tt('받은 코드를 붙여넣기'), autocomplete: 'off', spellcheck: 'false', 'aria-label': tt('허용 코드') })
    const body = h('div', { class: 'x-form cl-login' },
      h('ol', { class: 'cl-steps' },
        h('li', null, h('a', { class: 'cl-open', href: st.url, target: '_blank', rel: 'noopener noreferrer' }, tt('{service}에서 허용하기', { service: P.name }) + ' ', svgIcon('arrow-up-right')),
          h('div', { class: 'x-note' }, tt('새 탭에서 열립니다. 로그인하고 “허용”을 누르세요.'))),
        h('li', null, tt('허용하면 나오는 코드를 복사해 붙여넣으세요.'), input)),
      err && h('p', { class: 'cl-err', role: 'alert' }, err))
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing) return
      e.preventDefault()
      const btn = body.closest('.modal') && body.closest('.modal').querySelector('.acts .primary')
      if (btn) btn.click()
    })
    const code = await modal({ title: tt('{service} 로그인', { service: P.name }), body, actions: [{ label: tt('취소') }, { label: tt('로그인'), primary: true, run: () => input.value.trim() }],
      onOpen: () => input.focus() })
    if (code == null) return null
    if (!code) { err = tt('코드를 붙여넣으세요'); continue }
    toast(tt('{service}에 로그인하는 중…', { service: P.name }))
    try { return await P.authFinish(app, st, code) } catch (e) { err = cloudErrMsg(e) }
  }
}
/** Google: 기기 코드를 보여 주고, 사용자가 google.com/device에서 허용할 때까지 묻는다. 허용하면 창이 저절로 닫힌다 */
async function cloudDeviceLogin(id, app) {
  const P = CLOUD[id]
  toast(tt('{service} 로그인을 준비하는 중…', { service: P.name }))
  const st = await P.deviceStart(app)
  let result = null, fail = null, stop = false, close = null
  const wait = h('p', { class: 'cl-wait', role: 'status' }, tt('허용을 기다리는 중…'))
  const body = h('div', { class: 'x-form cl-login' },
    h('ol', { class: 'cl-steps' },
      h('li', null, h('a', { class: 'cl-open', href: st.url, target: '_blank', rel: 'noopener noreferrer' }, tt('{name} 열기', { name: st.url.replace(/^https?:\/\/(www\.)?/, '') }) + ' ', svgIcon('arrow-up-right'))),
      h('li', null, tt('아래 코드를 넣고, offidia가 만든 Drive 파일을 보고 고치도록 허용하세요.'),
        h('div', { class: 'cl-codebox' }, h('span', { class: 'cl-usercode' }, st.code),
          h('button', { type: 'button', class: 'cl-copy', onclick: () => copyText(st.code, tt('코드를 복사했습니다')) }, svgIcon('copy'), tt('복사'))))),
    wait)
  const done = modal({ title: tt('{service} 로그인', { service: P.name }), body, actions: [{ label: tt('취소') }], onOpen: (m) => { close = m.close } })
  void (async () => {
    let gap = st.interval * 1000
    while (!stop && Date.now() < st.until) {
      await new Promise((r) => setTimeout(r, gap))
      if (stop) return
      try {
        const r = await P.devicePoll(app, st)
        if (r.done) { result = r.done; if (close) close(true); return }
        if (r.slower) gap += 5000
      } catch (e) {
        if (e && e.name === 'NetworkError') continue
        if (e && e.name === 'AppKeyError') { fail = e; if (close) close(false); return } // 연결 화면에서 고치게 한다
        wait.textContent = cloudErrMsg(e); wait.classList.add('err'); return
      }
    }
    if (!stop && !result) { wait.textContent = tt('코드가 만료되었습니다. 닫고 다시 시도하세요.'); wait.classList.add('err') }
  })()
  const v = await done
  stop = true
  if (fail) throw fail
  return v === true ? result : null
}

// ---- 쓸 파일 고르기 ----
/** 새로 올리기(지금 문서) 또는 이미 있는 파일 → 클라우드 핸들. 취소 · 실패면 null */
async function cloudChooseFile(id) {
  const P = CLOUD[id]
  let files
  try { files = await P.list() } catch (e) { toast(cloudErrMsg(e), 5000); return null }
  const def = fileSafe(S.doc.title || 'offidia') + '.html'
  const name = h('input', { type: 'text', class: 'cl-newname', value: def, spellcheck: 'false', 'aria-label': tt('새 파일 이름') })
  const radio = (v, checked) => h('input', { type: 'radio', name: 'cl-file', value: v, checked })
  const fresh = h('label', { class: 'cl-file new' }, radio('', true), h('span', { class: 'cl-fname' }, tt('새 파일로 올리기')), name)
  name.addEventListener('focus', () => { $('input', fresh).checked = true })
  const body = h('div', { class: 'x-form cl-pick' },
    h('p', { class: 'x-note' }, tt('{where}입니다. 지금 문서를 새로 올리거나, 다른 기기에서 올린 파일을 고르세요.', { where: P.where })),
    h('div', { class: 'cl-files', role: 'radiogroup', 'aria-label': tt('쓸 파일') }, fresh,
      files.map((f) => h('label', { class: 'cl-file', title: f.name }, radio(f.id, false),
        h('span', { class: 'cl-fname' }, f.name), h('span', { class: 'cl-fmeta' }, [cloudWhen(f.modified), f.size ? cloudSize(f.size) : ''].filter(Boolean).join(' · '))))),
    !files.length && h('p', { class: 'x-note' }, tt('아직 올린 파일이 없습니다.')))
  const pick = await modal({ title: tt('{service}에서 쓸 파일', { service: P.name }), body, actions: [{ label: tt('취소') }, { label: tt('연결'), primary: true, run: () => {
    const v = ($('input[name="cl-file"]:checked', body) || {}).value
    return v ? { id: v } : { name: name.value.trim() || def }
  } }], onOpen: ({ el }) => { const m = $('.modal', el); if (m) m.classList.add('cl-modal') } })
  if (!pick) return null
  if (pick.id) return cloudHandle(id, files.find((f) => f.id === pick.id))
  const fname = fileSafe(pick.name.replace(/\.html?$/i, '')) + '.html'
  // 알림이 아니라 위쪽 띠에 올리는 중과 올린 비율 · 남은 시간을 보인다(sync-progress.js). 올리기는 멈출 수 없어 [중단]이 없다
  const at = { p: id, name: fname }, bar = (size, prog) => cloudBusyBar(at, 'write', size, prog)
  bar(0)
  let size = 0
  const prog = saveTracker(() => bar(size, prog))
  try {
    const data = await docOutData(docOut(F.shell || pristineShell(), S.doc)) // 큰 문서는 Blob(core-fileformat.js)
    size = typeof data === 'string' ? new Blob([data]).size : data.size
    bar(size)
    return cloudHandle(id, await P.create(fname, data, (sent, total) => prog.progress(sent, total)))
  } catch (e) { toast(cloudErrMsg(e), 5000); return null } finally {
    prog.stop()
    if (bannerKind() === 'cloud-busy') { cloudBarHide(); renderStatus() } // 이어서 받을 때(cloudConnectFlow) [중단]이 달린 띠를 새로 그린다
  }
}

// ---- 다시 잇기 띠: 묻기 · 진행 · 실패 (cloud-core.js의 cloudStartup · cloudResume이 띄운다) ----------
const cloudTarget = (link) => CLOUD[link.p].name + ' · ' + link.name
const cloudBarOn = () => /^cloud-/.test(bannerKind())
function cloudBarHide() { if (cloudBarOn()) hideBanner() }
const cloudLocalEditLabel = () => tt('연결 끊고 편집')
function cloudEditLocally() {
  cloudStop(false)
  cloudDeclined = true; cloudWantEdit = false
  const wasOn = !!F.handle?.cloud // 이어져 있었으면 화면은 클라우드의 최신 내용, 아니면 이 파일에 든 (예전일 수 있는) 내용이다
  if (wasOn) disconnect(true)
  else cloudForget()
  cloudBarHide()
  setMode('edit')
  if (dirty()) scheduleDraft()
  toast(wasOn ? tt('연결 없이 편집하면 변경은 이 브라우저에 임시로 보관됩니다. 나중에 연결하거나 Ctrl+S로 새 파일을 내려받아 저장하세요.')
    : tt('이 파일에 든 내용으로 편집합니다. 클라우드에 저장한 최신 변경은 들어 있지 않을 수 있습니다. 변경은 이 브라우저에 임시로 보관되니 Ctrl+S로 저장하세요.'), 7000)
}
const cloudLocalEditButton = () => h('button', { class: 'cl-bar-local', onclick: cloudEditLocally }, cloudLocalEditLabel())
/** 열 때 묻기: 이 파일이 이어 둔 클라우드 파일에 지금 이을까? */
function cloudAskBar(link) {
  const auto = h('input', { type: 'checkbox', class: 'cl-bar-auto' })
  showBanner('cloud-ask', [h('span', { class: 'cl-bar-ic' }, svgIcon('cloud')),
    // 연결된 동안은 클라우드에만 썼으므로 이 파일의 내용은 예전 것일 수 있다: 지금 화면이 무엇인지 밝힌다.
    // 이 파일에도 함께 저장해 왔으면(cloud-mirror.js) 이 기기에서 고친 데까지는 최신이고, 다른 기기의 변경은 이으면 불러온다
    h('span', { class: 'grow' }, mirrorLinked(link)
      ? ttParts('이 파일은 {target}에 이어져 있고, 편집 내용을 이 파일에도 함께 저장합니다. 연결하면 다른 기기에서 고친 내용도 불러옵니다.', { target: h('b', null, cloudTarget(link)) })
      : ttParts('이 파일은 {target}에 이어져 있습니다. 편집 내용은 클라우드에만 저장되므로 지금 보이는 내용은 최신이 아닐 수 있습니다. 연결하면 최신 내용으로 바뀝니다.', { target: h('b', null, cloudTarget(link)) })),
    h('label', { class: 'cl-bar-check' }, auto, tt('다음부터 묻지 않고 연결')),
    h('button', { onclick: () => {
      cloudBarHide(); cloudDeclined = true; cloudWantEdit = false
      toast(tt('클라우드에 연결하지 않고 이 파일에 든 내용을 보여 줍니다(최신이 아닐 수 있습니다). ✏️ 편집을 누르면 연결할지 고를 수 있습니다.'), 5000)
    } }, tt('나중에')),
    cloudLocalEditButton(),
    h('button', { class: 'primary', onclick: () => { void cloudResume(true, auto.checked ? { setAuto: true } : {}) } }, tt('연결'))])
}
let cloudBusyTarget = '' // 띠가 잇고 있는 곳: 상태 표시의 "동기화 중…" 뒤에 보인다(sync-file.js의 syncingNow)
/** 잇는 동안: 무엇을 하는지와 [중단]. 단계만 바뀌면 글만 고친다 */
// step: 'stat' 파일 정보 확인 · 'read' 내려받기 · 'write' 새 파일로 올리기(연결 대화상자 — cloudChooseFile)
// prog: 받거나 올리는 동안의 진행(sync-progress.js의 loadTracker · saveTracker). 비율의 막대와 '20% · 약 8초 남음'을 [중단] 앞에 보인다(progressBand).
// stop: [중단]이 할 일. 없으면 다시 잇기(cloudResume)를 멈추고, [연결 끊고 편집]도 둔다. 있으면(연결 대화상자에서 고른 파일) [중단]만.
//   올리기는 멈출 수 없어 단추를 두지 않는다. 올린 뒤 받을 때는 띠를 새로 그려 [중단]을 단다(cloudChooseFile이 올린 띠를 걷는다)
function cloudBusyBar(link, step, size, prog, stop = null) {
  const what = step === 'read' ? (size ? tt('최신 내용 내려받기 · {size}', { size: cloudSize(size) }) : tt('최신 내용 내려받기'))
    : step === 'write' ? (size ? tt('새 파일로 올리기 · {size}', { size: cloudSize(size) }) : tt('새 파일로 올리기', null, 'step')) : tt('파일 정보 확인')
  const fresh = bannerKind() !== 'cloud-busy', write = step === 'write'
  cloudBusyTarget = cloudTarget(link)
  progressBand('cloud-busy', () => ttParts('{target}에 연결하는 중…', { target: h('b', null, cloudTarget(link)) }), what, step === 'read' || write ? prog : null,
    write ? tt('새 파일로 올리기', null, 'step') : tt('최신 내용 내려받기'),
    () => (write ? [] : [h('button', { class: 'cl-bar-stop', onclick: stop || (() => cloudStop()) }, svgIcon('x'), tt('중단')), !stop && cloudLocalEditButton()].filter(Boolean)))
  if (fresh) renderStatus() // 상태 표시도 "동기화 중…"으로
}
/** 묻지 않고 잇다가 못 이었다: 이유와 [다시 시도](로그인이 필요하면 [로그인…]). 다시 시도는 물어 가며 잇는다 */
function cloudFailBar(link, msg, login = false) {
  showBanner('cloud-fail', [h('span', null, svgIcon('triangle-alert')),
    h('span', { class: 'grow' }, ttParts('{target}에 연결하지 못했습니다.', { target: h('b', null, cloudTarget(link)) }), ' ', msg),
    h('button', { onclick: () => { cloudBarHide(); cloudDeclined = true; cloudWantEdit = false } }, tt('닫기')),
    cloudLocalEditButton(),
    h('button', { class: 'primary', onclick: () => { void cloudResume(true) } }, login ? tt('로그인…') : tt('다시 시도'))])
}

// ---- 연결 메뉴(상태 표시를 누르면 여는 드롭다운, sync-file.js의 openConnMenu) ----
/** 클라우드에 이어져 있을 때만: 연결 끊기(잇기는 문서 메뉴의 “클라우드 / 파일에 연결…”) */
function cloudMenuItem() {
  if (!F.handle || !F.handle.cloud) return null
  return { label: tt('클라우드 연결 끊기'), icon: 'cloud-off', hint: handleLabel(F.handle), action: async () => {
    // 이 HTML 파일에도 함께 저장해 왔으면(cloud-mirror.js) 남은 변경을 마저 쓰고, 끊은 뒤에는 이 파일에 이어 계속 저장한다
    const local = MIRROR.handle
    if (local) { try { await mirrorFlush() } catch { /* 아래에서 이 파일에 이으며 다시 견준다 */ } }
    if (!F.handle || !F.handle.cloud) return
    disconnect(true)
    if (local && (await adopt(local, false, false, true))) { toast(tt('클라우드 연결을 끊었습니다. 이제 편집 내용은 이 HTML 파일에 저장됩니다.'), 5000); return }
    // 화면에는 클라우드의 최신 내용이 있지만 이 HTML 파일은 연결하기 전 그대로다. 끊으면 이어 둔 것도 잊으므로 다시 열면 예전 내용만 보인다
    if (window.offidiaMobile) toast(tt('클라우드 연결을 끊었습니다. 이후 편집 내용은 이 브라우저에 임시로 보관됩니다'), 4000)
    else toastAction(tt('클라우드 연결을 끊었습니다. 이 HTML 파일에는 클라우드에 저장한 변경이 들어 있지 않으니, 남기려면 저장하세요.'), tt('저장…'), () => void saveNow(), 9000)
  } }
}
/** 연결 메뉴의 클라우드 항목 끝: 이 HTML 파일에도 함께 저장 스위치(cloud-mirror.js — 켜 있는지가 이 파일에 저장되는지를 말한다),
 *  지금(최신) 내용을 새 파일로 내려받기 */
function cloudCopyMenuItems() {
  if (!F.handle || !F.handle.cloud || window.offidiaMobile) return []
  return [...mirrorMenuItems(), { label: tt('사본 다운로드'), icon: 'save', hint: tt('지금 내용이 담긴 새 HTML 파일'), action: downloadCopy }]
}
/** 이어 둔 클라우드 파일이 있을 때: 열 때 묻지 않고 바로 잇기(스위치) */
function cloudAutoMenuItem() {
  const link = cloudLink()
  if (!link) return null
  return { label: tt('열 때 클라우드에 바로 연결'), icon: 'refresh-cw', toggle: !!link.auto, hint: link.auto ? cloudTarget(link) : tt('끄면 열 때마다 먼저 묻습니다'), action: () => {
    cloudSetAuto(!link.auto)
    toast(link.auto ? tt('다음에 열 때는 클라우드에 연결할지 먼저 묻습니다') : tt('다음부터 열 때 묻지 않고 {target}에 연결합니다', { target: cloudTarget(link) }), 4000)
  } }
}
