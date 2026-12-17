// ===================================================================
// F. 편집 모드의 핵심: 이 HTML 파일과 실시간 동기화 (File System Access API)
// ===================================================================
// · 쓰기: 변경 → 400ms 디바운스(연속 입력 중에도 최대 2초) → 디스크의 실제 바이트에서 문서를 뺀 셸(F.shell)에
//   문서 블록(큰 문서는 + 자산 블록 — core-fileformat.js)만 다시 넣어 쓴다. 앱 코드는 바이트 그대로 남는다.
// · 스탬프: 파일 시스템이 알려 주는 lastModified+size. 쓰기 직전에 다시 읽어 우리가 마지막으로 본 것과
//   다르면 쓰지 않는다 — 다른 프로그램(편집기, AI 에이전트)의 수정을 덮어쓰지 않기 위해서.
// · 감시: 1초마다 스탬프를 확인. 바뀌었고 여기 변경이 없으면 자동으로 다시 불러오고,
//   양쪽 다 바뀌었으면 어느 쪽을 남길지 묻는다. 문서 블록이 깨져 있으면(누가 고치는 중) 기다린다.
// · 모든 디스크 읽기/쓰기는 diskTask로 한 줄로 세운다: 우리 쓰기를 외부 수정으로 착각하지 않게.
// · 클라우드(cloud-core.js) · 서버(sync-dav.js): F.handle이 그 파일이면 스탬프는 서버의 버전(rev)이고, 쓰기는 handle.save가
//   "마지막으로 본 버전일 때만" 한다(어긋나면 ConflictError → 아래 외부 변경 처리). 간격은 handle.pace를 따른다.
// · 진행: 쓰기가 오래 걸리면 상태 표시에 보낸 비율과 남은 시간을 보인다(sync-progress.js). handle.save는 셋째 인자로 onProgress를 받는다.
const hasFsa = typeof window.showOpenFilePicker === 'function'
const F = {
  // shell: 파일에서 문서를 뺀 셸(문서 블록이 비고 자산 블록이 없다) · lastBody · lastAssets: 파일에 마지막으로 있던 문서 블록의 글과 자산 블록들 · size: 그 문서의 크기
  handle: null, shell: null, stamp: null, seen: null, lastBody: null, lastAssets: null, size: 0, chain: Promise.resolve(),
  timer: 0, firstPending: 0, flushQueued: false, pollQueued: false, writing: false,
  conflict: null, error: null, savedAt: null, poll: 0,
  own: false, // 이은 곳이 이 페이지 자신의 파일인가(sync-connect.js의 isOwnBlock)
  prog: null, // 지금 쓰는 저장의 진행(sync-progress.js의 saveTracker) — 상태 표시가 보낸 비율 · 남은 시간을 보인다
  load: null, // 이은 곳에서 바뀐 내용을 내려받는 진행(sync-progress.js의 loadTracker) — 상태 표시가 받은 비율 · 남은 시간을 보인다
  join: null, // 저장 대상으로 삼으려고 다른 곳(클라우드 · 서버)에서 내려받는 진행(loadTracker) — 상태 표시가 "동기화 중…"이다
}
const stampOf = (f) => (f ? (f.rev != null ? { r: f.rev, s: f.size } : { m: f.lastModified, s: f.size }) : null)
const sameStamp = (a, f) => !!a && !!f && (a.r != null || f.rev != null ? a.r === f.rev : a.m === f.lastModified && a.s === f.size)
const normBlock = (s) => (s || '').replace(/\r\n/g, '\n').trim()
function diskTask(fn) { const t = F.chain.then(fn); F.chain = t.catch(() => {}); return t }
// 저장 · 감시 간격(ms): write 디바운스, max 연속 입력 중 최대 대기, again 쓰는 동안 들어온 변경, retry 실패 뒤, poll 감시
const LOCAL_PACE = { write: 400, max: 2000, again: 250, retry: 3000, poll: 1000 }
// 큰 문서(at 글자 이상)는 저장 한 번에 파일 전체(수백 MB)를 다시 쓴다: 그보다 자주 쓰지 않는다
const BIG_PACE = { at: 256e6, write: 3000, max: 15000, again: 3000 }
const pace = () => {
  const p = (F.handle && F.handle.pace) || LOCAL_PACE
  return F.size < BIG_PACE.at ? p : { ...p, write: Math.max(p.write, BIG_PACE.write), max: Math.max(p.max, BIG_PACE.max), again: Math.max(p.again, BIG_PACE.again) }
}
/** 상태 · 알림에 보일 저장 대상 이름: 로컬은 파일 이름, 클라우드는 "Dropbox · 파일 이름", 서버는 "호스트 · 파일 이름" */
const handleLabel = (hd) => (!hd ? '' : hd.cloud ? CLOUD[hd.cloud].name + ' · ' + hd.name
  : hd.dav ? (hd.davTarget ? new URL(hd.davTarget).host : location.host) + ' · ' + hd.name : hd.name)
/** 저장 대상의 종류에 맞는 글을 고른다: 클라우드 · 서버(WebDAV) · 로컬 파일 */
const byKind = (hd, cloud, dav, disk) => (hd.cloud ? cloud : hd.dav ? dav : disk)

/**
 * 지금 다른 곳과 내용을 맞추는 중이면 { label: 어디와, prog: 진행(없을 수 있다) }, 아니면 null. 상태 표시가 "동기화 중…"으로 보인다.
 * · 연결이 끊겼다가(F.error — "연결 끊김 · 다시 시도 중") 다시 저장하는 중이고, 진행이 보일 만큼 오래 걸린다(빨리 실패하는 다시 시도는 깜박이지 않게)
 * · 클라우드에 잇는 중이다(위쪽 띠 — cloud-ui.js의 cloudBusyBar). 이미 클라우드에 이어져 있으면 그 상태를 보인다
 * · 저장 대상으로 삼으려고 내려받는 중이다(F.join — 서버 · 다른 파일)
 */
function syncingNow() {
  if (F.handle && F.error && F.writing && F.prog && F.prog.shown) return { label: handleLabel(F.handle), prog: F.prog }
  if (bannerKind() === 'cloud-busy' && !(F.handle && F.handle.cloud)) return { label: cloudBusyTarget, prog: F.join }
  if (F.join && F.join.shown) return { label: F.join.label, prog: F.join }
  return null
}
function renderStatus() {
  if (!ui.status) return
  let cls = '', text
  const sync = syncingNow()
  if (sync) { cls = 'busy'; const b = sync.prog ? sync.prog.brief() : ''; text = tt('동기화 중…') + (b ? ' ' + b : '') }
  else if (!F.handle && window.offidiaMobile) {
    const linked = window.offidiaMobile.storageStatus()
    cls = dirty() || linked === 'pending' ? 'busy' : 'ok'
    text = dirty() ? tt('저장 중…') : linked === 'pending'
      ? tt('기기에 저장됨 · 동기화 대기') : tt('저장됨')
  } else if (!F.handle) {
    text = DAV.state === 'yes' ? tt('서버에 연결 안 됨') : hasFsa ? tt('파일에 연결 안 됨') : tt('연결 안 됨')
    if (dirty()) { cls = 'warn'; text += ' · ' + tt('저장 안 된 변경 (Ctrl+S)') }
  } else if (F.conflict) {
    cls = 'bad'
    text = F.conflict.kind === 'invalid' ? byKind(F.handle, tt('클라우드 문서를 읽을 수 없음'), tt('서버 문서를 읽을 수 없음'), tt('디스크 문서를 읽을 수 없음'))
      : byKind(F.handle, tt('클라우드와 충돌'), tt('서버와 충돌'), tt('디스크와 충돌'))
  }
  else if (F.error) { cls = 'bad'; text = F.error.name === 'NetworkError' ? tt('연결 끊김 · 다시 시도 중') : docTooBigErr(F.error) ? tt('문서가 너무 커서 저장하지 못함 · 눌러서 나누기') : tt('저장 실패 · 다시 시도 중') }
  else if (!F.writing && F.load && F.load.shown) { cls = 'busy'; text = F.load.loadText() } // 다른 곳에서 바뀐 큰 문서를 받는 중
  else if (F.writing || dirty()) { cls = 'busy'; text = (F.writing && F.prog && F.prog.text()) || tt('저장 중…') }
  else { cls = 'ok'; text = F.savedAt ? tt('저장됨 {time}', { time: F.savedAt.toLocaleTimeString(UI_DATE_LOCALE) }) : tt('저장됨') }
  // 오래 걸리는 저장 · 내려받기: 비율의 막대와 툴팁의 보낸(받은) 양 · 속도(sync-progress.js)
  const busy = cls !== 'busy' ? null : sync ? sync.prog : F.writing ? F.prog : F.load
  const prog = busy && busy.shown ? busy : null, frac = prog ? prog.frac() : -1
  // 동기화 중에는 보기 모드에서도 보인다(오른쪽 위에서 진행을 볼 수 있게 — syncing이 edit-only를 이긴다)
  ui.status.className = 'status edit-only ' + cls + (sync ? ' syncing' : '')
  // 클라우드 · WebDAV 주소: 이 HTML 파일에도 함께 저장하는지(cloud-mirror.js), 켜 두었는데 멈췄는지, 저장하지 않는지를 밝힌다
  ui.status.title = (sync ? tt('{target}과(와) 동기화하는 중입니다', { target: sync.label })
    : F.handle ? (mirrorRemote() && !window.offidiaMobile ? (mirrorOk() ? tt('편집 내용이 {name}과(와) 이 HTML 파일에 실시간으로 저장됩니다.', { name: handleLabel(F.handle) })
    : mirrorLinked() ? tt('편집 내용이 {name}에 실시간으로 저장됩니다. 이 HTML 파일에는 지금 저장하지 못하고 있습니다. 상태 표시를 눌러 다시 시작하세요.', { name: handleLabel(F.handle) })
      : tt('편집 내용이 {name}에 실시간으로 저장됩니다. 이 HTML 파일에는 저장되지 않습니다.', { name: handleLabel(F.handle) }))
    : tt('편집 내용이 {name}에 실시간으로 저장됩니다', { name: handleLabel(F.handle) }))
    : window.offidiaMobile ? tt('문서 설정')
    : DAV.state === 'yes' ? tt('눌러서 이 페이지를 내준 서버나 클라우드에 연결') : hasFsa ? tt('눌러서 이 HTML 파일이나 클라우드에 연결') : tt('눌러서 클라우드(Dropbox · Google Drive)에 연결'))
    + (prog && prog.detail() ? '\n' + prog.detail() : '')
  ui.status.style.cursor = 'pointer'
  if (F.handle) ui.status.setAttribute('aria-haspopup', 'menu')
  else ui.status.removeAttribute('aria-haspopup')
  const pct = Math.floor(frac * 100), where = sync ? sync.label : F.handle ? handleLabel(F.handle) + mirrorStatusTag() : ''
  ui.status.replaceChildren(...[h('span', { class: 'dot' }), h('span', null, text),
    frac >= 0 && h('span', { class: 'sbar', role: 'progressbar', 'aria-label': sync ? tt('동기화 중…') : tt('저장 중…'), 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct) },
      h('i', { style: 'width:' + pct + '%' })),
    where && h('span', { style: 'color:var(--faint)' }, '· ' + where)].filter(Boolean))
}
function onStatusClick() {
  if (!F.handle && syncingNow()) return // 잇는 중이다: 멈추려면 위쪽 띠의 [중단]
  if (F.handle && docTooBigErr(F.error)) { void splitFlow(); return } // 크기 때문에 저장하지 못했다: 나누기(doc-split.js)
  if (F.handle) { openConnMenu(); return }
  if (window.offidiaMobile) { openDocumentMenu(ui.status); return }
  if (hasFsa || davMaybe()) connectFlow()
  else cloudConnectFlow(cloudLink())
}
/** 이어져 있을 때 상태 표시를 누르면: 연결 메뉴(끊기, 클라우드면 열 때 바로 연결 · 이 HTML 파일에도 저장 스위치 · 사본 다운로드,
 *  WebDAV 주소면 이 HTML 파일에도 저장 스위치) */
function openConnMenu() {
  const hd = F.handle
  openMenu(ui.status.getBoundingClientRect(), [
    hd.cloud ? cloudMenuItem()
      : hd.dav ? { label: tt('서버 연결 끊기'), icon: '⛓', hint: handleLabel(hd), action: async () => {
        // 이 HTML 파일에도 함께 저장해 왔으면(cloud-mirror.js) 남은 변경을 마저 쓰고, 끊은 뒤에는 이 파일에 이어 계속 저장한다(클라우드와 같다)
        const local = MIRROR.handle
        if (local) { try { await mirrorFlush() } catch { /* 아래에서 이 파일에 이으며 다시 견준다 */ } }
        if (F.handle !== hd) return
        disconnect(true)
        if (local && (await adopt(local, false, false, true))) { toast(tt('서버 연결을 끊었습니다. 이제 편집 내용은 이 HTML 파일에 저장됩니다.'), 5000); return }
        toast(tt('서버 연결을 끊었습니다. 이후 편집 내용은 이 브라우저에 임시로 보관되고, 다음에 열 때도 서버에 저절로 잇지 않습니다'), 5000)
      } }
        : { label: tt('파일 연결 끊기'), icon: '⛓', hint: hd.name, action: () => { disconnect(true); toast(tt('파일 연결을 끊었습니다')) } },
    hd.cloud && cloudAutoMenuItem(),
    ...cloudCopyMenuItems(),
    ...(hd.dav ? mirrorMenuItems() : []),
  ].filter(Boolean), { keyboard: true, cls: 'conn-menu' })
}

// ---- 쓰기 ------------------------------------------------------------------
function scheduleWrite(delay = pace().write) {
  if (!F.handle || F.conflict) return
  if (!F.firstPending) F.firstPending = Date.now()
  clearTimeout(F.timer)
  F.timer = setTimeout(flush, Date.now() - F.firstPending > pace().max ? 0 : delay)
}
function flush() {
  clearTimeout(F.timer)
  if (F.flushQueued) return F.chain
  F.flushQueued = true
  return diskTask(async () => { F.flushQueued = false; await writeNow() })
}
async function writeNow() {
  const handle = F.handle
  if (!handle || F.conflict || !dirty()) { F.firstPending = 0; renderStatus(); return }
  const rev = S.rev
  F.writing = true
  // 진행: 오래 걸리는 저장이면 상태 표시가 보낸 비율과 남은 시간을 보인다(sync-progress.js). 짧은 저장은 그대로 "저장 중…"
  // 연결이 끊겼다가(저장 · 읽기 실패) 다시 쓰는 것이면 상태 표시는 "동기화 중…"(syncingNow)이고, 클라우드 · 서버면 위쪽 띠에도 알린다(syncRetryBand)
  const retry = !!F.error && !docTooBigErr(F.error) && !!handle.save
  const prog = F.prog = saveTracker((t) => { if (retry && F.handle === handle) syncRetryBand(handle, t); renderStatus() }), onProgress = (sent, total) => prog.progress(sent, total)
  renderStatus()
  try {
    // 저장할 데이터: 작은 문서는 HTML 글 하나, 큰 문서는 Blob(문서 블록 + 자산 블록들 — 문자열 하나로 합치지 않는다)
    const o = docOut(F.shell, S.doc), data = await docOutData(o)
    if (F.handle !== handle) return
    let after
    if (handle.save) {
      // 클라우드 · 서버: 미리 확인하지 않고 "마지막으로 본 버전일 때만" 쓴다. 그 사이 바뀌었으면 ConflictError(아래 catch)
      after = await handle.save(data, F.stamp, onProgress)
    } else {
      const file = await handle.getFile()
      if (!sameStamp(F.stamp, file)) { F.seen = stampOf(file); await diskChanged(handle, file); return }
      const w = await handle.createWritable()
      try { await writeChunked(w, data, onProgress) } catch (err) { try { await w.abort() } catch { /* 무시 */ } throw err }
      await w.close()
      after = await handle.getFile()
    }
    if (F.handle !== handle) return
    F.stamp = F.seen = stampOf(after)
    F.shell = o.shell
    F.lastBody = o.body
    F.lastAssets = o.lastAssets
    F.size = o.size
    F.error = null
    F.savedAt = new Date()
    if (S.rev === rev) { S.savedRev = rev; F.firstPending = 0; clearDraft() } // 쓰는 동안 들어온 변경은 다음 쓰기로(임시본도 그때 지운다)
    if (mirrorRemote(handle)) mirrorCloudSaved() // 이 HTML 파일이 클라우드보다 앞서 있던 것을 걷는다(cloud-mirror.js)
    docSizeSeen(o.size) // 문서 하나에 담을 수 있는 크기에 가까우면 알린다(doc-split.js)
  } catch (err) {
    if (F.handle !== handle) return
    if (err && err.name === 'ConflictError') { // 클라우드 · 서버: 다른 곳에서 먼저 저장했다 → 외부 변경과 같은 처리
      try {
        const file = await handle.getFile()
        if (F.handle === handle) { F.seen = stampOf(file); await diskChanged(handle, file) }
      } catch (e2) { if (F.handle === handle) F.error = e2 }
      return
    }
    F.error = err
    // 큰 문서의 자산 Blob을 다시 쓰다 실패했을 수 있다: 다음 쓰기는 새로 만든다(오프라인 · 권한은 Blob과 상관없다)
    if (!err || !/^(NetworkError|NotAllowedError|SecurityError)$/.test(err.name)) ASSET_BLOBS.clear()
    if (docTooBigErr(err)) { console.warn('[offidia] 저장 실패: 문서가 너무 큼', err.message); void docTooBig('save'); return } // 다시 시도해도 같다: 나눌 때까지 멈춘다
    // 예상되는 실패(오프라인, 클라우드 로그인 만료 · 서버 권한 · 파일 없음)는 알림으로 다루므로 경고로만 남긴다
    if (err && (err.name === 'NetworkError' || (handle.save && (err.name === 'NotAllowedError' || err.name === 'NotFoundError')))) console.warn('[offidia] 저장 실패', err.message)
    else console.error('[offidia] 저장 실패', err)
    if (err && (err.name === 'NotAllowedError' || err.name === 'SecurityError')) {
      toast(byKind(handle, handle.cloud && tt('{service} 로그인이 만료됐거나 권한이 없습니다. 상태 표시를 눌러 다시 연결하세요. {detail}', { service: CLOUD[handle.cloud].name, detail: cloudErrMsg(err) }),
        tt('서버에 저장할 권한이 없습니다. 상태 표시를 눌러 다시 연결하세요. {detail}', { detail: cloudErrMsg(err) }),
        tt('파일 쓰기 권한이 없습니다. 상태 표시를 눌러 다시 연결하세요.')), 6000)
      disconnect(false); scheduleDraft() // 저장 못 한 변경은 이 브라우저의 임시본으로
    } else if (err && err.name === 'NotFoundError') {
      toast(byKind(handle, tt('클라우드의 파일을 찾을 수 없습니다(이동 · 삭제?). 다시 연결하거나 사본을 내려받으세요.'),
        tt('서버에서 파일을 찾을 수 없습니다(이동 · 삭제?). 다시 연결하거나 사본을 내려받으세요.'),
        tt('연결된 파일을 찾을 수 없습니다(이동/삭제?). 다시 연결하거나 사본을 내려받으세요.')), 6000)
      disconnect(false); scheduleDraft()
    }
  } finally {
    F.writing = false
    prog.stop()
    if (F.prog === prog) F.prog = null
    if (retry) syncRetryBandHide()
    renderStatus()
    if (F.handle === handle && !F.conflict && dirty() && !docTooBigErr(F.error)) scheduleWrite(F.error ? pace().retry : pace().again)
  }
}

// ---- 외부 변경 감지 -------------------------------------------------------------
async function diskChanged(handle, file) {
  const r = await readDocFile(file) // 큰 파일은 조각으로 읽는다
  if (F.handle !== handle) return
  if (r.body !== null && normBlock(r.body) === normBlock(F.lastBody) && sameAssets(r.assets, F.lastAssets)) {
    // 문서는 그대로 — 앱 코드나 시각만 바뀌었다. 새 셸을 받아들이고 계속 쓴다.
    const codeChanged = r.shell !== F.shell
    F.shell = r.shell
    F.stamp = stampOf(file)
    if (codeChanged) toast(tt('파일의 앱 코드가 바뀌었습니다. 새로고침하면 새 코드가 적용됩니다.'), 5000)
    return
  }
  const incoming = r.body ? parseDocText(r.body, r.assets) : null
  if (!incoming) { F.conflict = { kind: 'invalid' }; showConflict(); renderStatus(); return }
  if (!dirty()) { applyDisk(incoming, r, file); toast(byKind(handle, tt('클라우드에서 바뀐 내용을 불러왔습니다'), tt('서버에서 바뀐 내용을 불러왔습니다'), tt('파일에서 바뀐 내용을 불러왔습니다'))); return }
  F.conflict = { kind: 'both' }
  showConflict()
  renderStatus()
}
/** 디스크의 문서를 화면에 반영. 실행 취소로 이전 상태로 돌아갈 수 있다. r: 그 파일을 읽은 것(readDocFile) */
function applyDisk(incoming, r, file) {
  const caret = captureCaret(), scroll = ui.scroller.scrollTop
  endRun()
  checkpoint()
  incoming.assets = { ...S.doc.assets, ...incoming.assets }
  S.doc = incoming
  S.rev++
  S.savedRev = S.rev
  F.shell = r.shell
  F.stamp = F.seen = stampOf(file)
  F.lastBody = r.body
  F.lastAssets = r.assets
  F.size = (file && file.size) || 0
  F.conflict = null
  F.error = null
  F.savedAt = new Date()
  hideBanner()
  closeMenu(); hideFmt()
  if (!pageById(S.pageId)) S.pageId = S.doc.home
  renderAll()
  ui.scroller.scrollTop = scroll
  if (caret) focusEditable(caret.key, caret.offset)
  clearDraft()
  mirrorSchedule() // 이 HTML 파일에도 함께 저장 중이면 불러온 내용을 쓴다(cloud-mirror.js)
}
function startPolling() { clearInterval(F.poll); F.poll = setInterval(pollDisk, pace().poll) }
function pollDisk() {
  if (!F.handle || F.pollQueued || F.flushQueued || F.writing || document.hidden) return
  F.pollQueued = true
  diskTask(async () => {
    F.pollQueued = false
    const handle = F.handle
    if (!handle) return
    let file
    try { file = await handle.getFile() } catch (err) {
      if (handle.save && err && err.name === 'NotAllowedError') { // 로그인이 풀렸거나 서버가 읽기를 막았다: 끊고 임시본으로
        toast(handle.cloud ? tt('{service} 로그인이 만료됐거나 권한이 없습니다. 상태 표시를 눌러 다시 연결하세요.', { service: CLOUD[handle.cloud].name })
          : tt('서버가 파일 읽기를 허락하지 않습니다. 상태 표시를 눌러 다시 연결하세요. {detail}', { detail: cloudErrMsg(err) }), 6000)
        disconnect(false); scheduleDraft()
        return
      }
      if (!F.error) {
        F.error = err; renderStatus()
        const error = err.message || err.name
        toast(byKind(handle, tt('클라우드의 파일을 읽을 수 없습니다: {error}', { error }), tt('서버의 파일을 읽을 수 없습니다: {error}', { error }), tt('연결된 파일을 읽을 수 없습니다: {error}', { error })), 5000)
      }
      return
    }
    // 읽기가 다시 되면 감시 중에 난 오류를 걷는다(저장 안 된 변경이 있으면 쓰기가 다시 시도하며 걷는다)
    const hadError = !!F.error
    if (F.error && (F.error.name === 'NotFoundError' || !dirty())) F.error = null
    if (sameStamp(F.seen, file)) { if (hadError && !F.error) renderStatus(); return }
    F.seen = stampOf(file)
    F.conflict = null
    await diskChanged(handle, file)
    if (!F.conflict) hideBanner()
    renderStatus()
    if (!F.conflict && dirty()) scheduleWrite()
  })
}
function showConflict() {
  const c = F.conflict
  if (!c || !F.handle) return hideBanner()
  const name = handleLabel(F.handle)
  const msg = c.kind === 'invalid'
    ? tt('{name}의 문서 블록을 읽을 수 없습니다. 다른 프로그램이 고치는 중이거나 JSON이 깨졌습니다. 파일이 바로잡히면 자동으로 다시 불러오며, 그동안 저장은 멈춥니다.', { name })
    : tt('{name}이(가) 다른 곳에서 바뀌었는데, 여기에도 아직 저장되지 않은 변경이 있습니다.', { name })
  showBanner('conflict', [h('span', null, svgIcon('triangle-alert')), h('span', { class: 'grow' }, msg),
    c.kind === 'both' && h('button', { onclick: () => resolveConflict('disk') }, tt('파일 내용 불러오기')),
    h('button', { class: 'primary', onclick: () => resolveConflict('mine') }, tt('내 버전으로 덮어쓰기'))])
}
// 위쪽 띠는 하나를 돌려 쓴다(임시본 · 충돌 · 클라우드 다시 잇기 …). kind로 지금 무엇을 묻는 띠인지 적어 둔다
// 클라우드에 잇는 띠(cloud-busy)가 걷히거나 다른 띠로 바뀌면 상태 표시의 "동기화 중…"도 거둔다(syncingNow)
function showBanner(kind, children) {
  const was = bannerKind()
  ui.banner.replaceChildren(...children.filter(Boolean)); ui.banner.dataset.kind = kind; ui.banner.hidden = false
  if (was === 'cloud-busy' && kind !== was) renderStatus()
}
function hideBanner() {
  if (!ui.banner) return
  const was = bannerKind()
  ui.banner.hidden = true; ui.banner.textContent = ''; delete ui.banner.dataset.kind
  if (was === 'cloud-busy') renderStatus()
}
const bannerKind = () => (ui.banner && !ui.banner.hidden && ui.banner.dataset.kind) || ''
function resolveConflict(which) {
  return diskTask(async () => {
    const handle = F.handle
    if (!handle) return
    const file = await handle.getFile(), r = await readDocFile(file)
    if (which === 'disk') {
      const incoming = r.body ? parseDocText(r.body, r.assets) : null
      if (!incoming) { toast(tt('파일의 문서를 읽을 수 없습니다')); return }
      applyDisk(incoming, r, file)
      toast(tt('파일 내용을 불러왔습니다. Ctrl+Z로 내 버전으로 돌아갈 수 있습니다.'), 4000)
    } else {
      if (r.body !== null) F.shell = r.shell // 셸이 망가졌으면 마지막으로 알던 셸로 파일 전체를 복구한다
      F.stamp = F.seen = stampOf(file)
      F.conflict = null
      hideBanner()
      if (!dirty()) S.savedRev = -1
    }
  }).then(() => { renderStatus(); if (which === 'mine') flush() }, (e) => { toast(tt('파일을 읽지 못했습니다: {error}', { error: cloudErrMsg(e) }), 5000) })
}

