// ===================================================================
// 클라우드(또는 주소로 이은 WebDAV)에 연결된 동안 이 HTML 파일에도 함께 저장(고를 수 있다)
// ===================================================================
// 아래에서 "클라우드"라고 한 것은 주소로 이은 WebDAV 서버(sync-dav.js의 davConnectAddress)도 같다(mirrorRemote).
//   설정(mirror · ahead)은 클라우드면 이어 둔 클라우드 파일(cloud-link), WebDAV면 이은 주소의 기록(dav-link)에 남긴다(mirrorLink).
// 저장 대상(F.handle)은 그대로 클라우드다: 충돌 판단 · 다른 기기의 변경 반영 · 저장 안 된 변경(dirty)은 클라우드를 기준으로 한다.
// 이 설정을 켜면 같은 내용을 지금 연 이 HTML 파일에도 쓴다. 클라우드에 올리지 못하는 동안(오프라인)에도 이 파일에는 쓴다.
// · 켜기: 클라우드 연결 대화상자의 체크, 또는 연결 메뉴(상태 표시)의 "이 HTML 파일에도 저장" 스위치. 이 파일을 한 번 골라 쓰기 권한을 준다.
//   File System Access API가 있어야 하므로 file:// 로 연 데스크톱 Chrome · Edge에서만 보인다(mirrorAvailable).
//   켠 것은 이어 둔 클라우드 파일(cloud-link)에 mirror로 남아, 다시 이을 때도 켠다(mirrorResume).
// · 핸들은 IndexedDB에 "부팅 때 문서의 docId + 파일 이름"으로 기억한다. sync-connect.js가 이 파일에 직접 연결할 때 쓰는 자리와 같다.
//   다시 열 때 권한이 남아 있으면 묻지 않는다. 아니면 알림의 [허용…]을 누를 때 묻는다(브라우저는 클릭 안에서만 권한을 묻게 한다).
// · 쓰기: 변경을 LOCAL_PACE로 모아 쓴다. 문서 블록(큰 문서는 자산 블록까지)만 바꾸고 이 파일의 앱 코드(셸)는 바이트 그대로 둔다.
// · 다른 곳에서 이 파일을 고쳤으면(마지막으로 쓴 문서도, 클라우드의 문서도 아니다) 덮어쓰지 않고 멈춘 뒤 알린다([덮어쓰기]).
// · 이 파일이 클라우드보다 앞설 수 있다(오프라인이라 이 파일에만 썼다). 그때는 이어 둔 클라우드 파일에 ahead를 남긴다.
//   다시 열어 이을 때 클라우드 내용으로 말없이 바꾸지 않고, 저장 안 된 변경이 있을 때처럼 묻는다(sync-connect.js의 adopt).
// · 부팅 때 문서와 다른 문서(다른 기기에서 올린 클라우드 파일)를 이 파일에 쓰면, 다음에 열 때 이 파일의 docId가 바뀐다.
//   그래서 이어 둔 클라우드 파일과 핸들을 그 docId로도 남긴다(mirrorCarry). 그래야 다시 열어도 같은 클라우드 파일에 잇는다.
const MIRROR = {
  handle: null, // 지금 함께 쓰는 이 HTML 파일의 핸들
  known: null, // 이번에 쓴 적 있는 핸들(멈추거나 끊어도 남는다: 다시 켤 때 고르지 않게)
  shell: null, stamp: null, body: null, assets: null, // 이 파일의 셸 · 스탬프 · 마지막으로 쓴(읽은) 문서 블록과 자산 블록
  rev: -1, doc: null, // 이 파일에 마지막으로 쓴 화면의 상태(S.rev · S.doc)
  timer: 0, first: 0, chain: Promise.resolve(), queued: false, writing: false,
  error: null, stop: '', // stop: 켜 두었는데 쓰지 못하는 이유 — 'need' 권한 · 파일이 필요 · 'changed' 다른 곳에서 바뀜 · 'error' 쓰기 실패
  carried: '', // 부팅 때와 다른 docId로 이어 둔 클라우드 파일(또는 WebDAV 주소의 기록)을 남긴 localStorage 열쇠
}
const MIRROR_PREF = 'offidia:cloud-mirror' // 연결 대화상자의 체크를 마지막으로 고른 값
let cloudMirrorAsk = null // 연결 대화상자에서 고른 값(이번 연결): true 켜기 · false 끄기 · null 묻지 않았다(이어 둔 파일의 설정대로)

/** 이 HTML 파일에 쓸 수 있는 환경인가: file:// 로 연 데스크톱 브라우저(File System Access API) · 새 문서가 아니다(그 문서의 파일은 이 파일이 아니다) */
const mirrorAvailable = () => hasFsa && location.protocol === 'file:' && !!FILE_NAME && !window.offidiaMobile && !S.detached
/** 함께 저장할 수 있는 저장 대상: 클라우드, 또는 주소로 이은 WebDAV(이 페이지를 내준 서버의 파일은 이 파일 그 자체라 뺀다) */
const mirrorRemote = (hd = F.handle) => !!hd && (!!hd.cloud || (!!hd.dav && !!hd.davTarget))
/** 함께 저장 설정을 남기는 자리: 클라우드는 이어 둔 클라우드 파일(cloud-link), WebDAV는 이은 주소의 기록(dav-link — sync-dav.js) */
const mirrorLinkPrefix = (hd = F.handle) => (hd && hd.dav ? 'offidia:dav-link:' : 'offidia:cloud-link:')
const mirrorLinkKey = (docId = cloudHome || S.doc.docId, hd = F.handle) => mirrorLinkPrefix(hd) + docId
const mirrorLink = (hd = F.handle) => (hd && hd.dav ? davLink(hd) : cloudLink())
/** 이어 둔 클라우드 파일(WebDAV 주소)에 "이 HTML 파일에도 저장"이 켜져 있다 */
const mirrorLinked = (link = mirrorLink()) => !!(link && link.mirror) && mirrorAvailable()
/** 화면에 이 파일에 아직 쓰지 않은 변경이 있다 */
const mirrorPending = () => MIRROR.rev !== S.rev || MIRROR.doc !== S.doc
const mirrorKey = (docId) => docId + '\u001f' + FILE_NAME // sync-connect.js의 handleKey와 같은 모양

/** 이어 둔 클라우드 파일의 표시(mirror · ahead)를 켜고 끈다. 부팅 때와 다른 문서를 이 파일에 쓰고 있으면 그 docId의 자리도 고친다 */
function mirrorLinkSet(patch) {
  const l = mirrorLink()
  if (!l) return
  const n = { ...l }
  for (const [k, v] of Object.entries(patch)) { if (v) n[k] = true; else delete n[k] }
  if (JSON.stringify(n) === JSON.stringify(l)) return
  lsSet(mirrorLinkKey(), n)
  if (MIRROR.carried && MIRROR.carried.startsWith(mirrorLinkPrefix())) lsSet(MIRROR.carried, n)
}
/** 이 파일이 클라우드보다 앞서 있나(ahead)를 고친다: 이 파일에 쓴 마지막 상태가 클라우드에 저장된 것보다 새로우면 앞서 있다 */
function mirrorAheadCheck() {
  const l = mirrorLink()
  if (l && !!l.ahead !== MIRROR.rev > S.savedRev) mirrorLinkSet({ ahead: MIRROR.rev > S.savedRev })
}
/** 클라우드에 저장했다(sync-file.js의 writeNow): 이 파일이 앞서 있던 것을 걷는다 */
function mirrorCloudSaved() { if (mirrorLink()?.ahead) mirrorAheadCheck() }
/** adopt: 클라우드에 (다시) 이을 때 이 파일이 클라우드보다 앞서 있으면 저장 안 된 변경처럼 다룬다(클라우드 내용으로 말없이 바꾸지 않게) */
function cloudLocalAhead(hd) {
  if (!mirrorRemote(hd) || !mirrorAvailable()) return false
  const l = mirrorLink(hd)
  return !!(l && l.ahead && (!hd.cloud || (l.p === hd.cloud && l.id === hd.ref.id)))
}

async function mirrorPersist(hd, docId) { if (isRealHandle(hd)) { try { await idb('put', mirrorKey(docId), hd) } catch { /* 다음에 다시 고르면 된다 */ } } }
async function mirrorRecall() {
  if (!FILE_NAME) return null
  try { const x = await idb('get', mirrorKey(cloudHome)); return isRealHandle(x) && x.name === FILE_NAME ? x : null } catch { return null }
}
async function mirrorCanWrite(hd) { try { return (await hd.queryPermission({ mode: 'readwrite' })) === 'granted' } catch { return false } }
/** 부팅 때와 다른 문서를 이 파일에 썼다: 다음에 열 때의 docId로도 이어 둔 클라우드 파일과 핸들을 남긴다 */
function mirrorCarry(doc) {
  if (doc.docId === cloudHome) return
  const l = mirrorLink()
  if (!l) return
  const k = mirrorLinkKey(doc.docId)
  if (JSON.stringify(lsGet(k, null)) !== JSON.stringify(l)) lsSet(k, l)
  if (MIRROR.carried !== k) {
    if (MIRROR.carried) lsSet(MIRROR.carried, null) // 그사이 또 다른 문서를 불러왔다: 앞서 남긴 자리는 걷는다
    MIRROR.carried = k
    void mirrorPersist(MIRROR.handle, doc.docId)
  }
}
/** 클라우드 연결을 잊는다(cloudForget): 다른 docId로 남겨 둔 자리도 걷는다 */
function mirrorForgetCarried() { if (MIRROR.carried) { lsSet(MIRROR.carried, null); MIRROR.carried = '' } }

// ---- 켜기 · 다시 켜기 · 끄기 ----------------------------------------------------------
/**
 * hd를 함께 저장할 이 HTML 파일로 삼고 지금 화면을 쓴다.
 * how: 'auto' 기억한 핸들(이 파일이 아닌 듯하면 'other'를 돌려준다 — 부르는 쪽이 고르게 한다) · 'picked' 사용자가 고른 파일(다른 내용이면 덮어쓸지 묻는다)
 *      · 'force' 덮어쓰기로 고른 뒤(묻지 않는다)
 * 돌려주는 값: 'ok' 켜짐 · 'other' · false 취소 · 실패
 */
async function mirrorStart(hd, interactive, how = 'auto') {
  if (!(await ensureWrite(hd, interactive))) { if (interactive) toast(tt('쓰기 권한이 없어 이 HTML 파일에는 저장하지 않습니다'), 5000); return false }
  let file, r
  try { file = await hd.getFile(); r = await readDocFile(file) } catch (e) {
    if (interactive) toast(tt('파일을 읽을 수 없습니다: {error}', { error: cloudErrMsg(e) }), 5000)
    return false
  }
  if (!mirrorRemote()) return false // 기다리는 동안 클라우드 연결이 끊겼다
  if (r.body === null) {
    if (interactive) await modal({ title: tt('offidia 문서가 아닙니다'), body: tt('{name}에는 문서 블록(#{id})이 없습니다. 지금 열려 있는 이 HTML 파일을 선택하세요.', { name: hd.name, id: DOC_BLOCK_ID }) })
    return false
  }
  // 이 파일인가: 연 때(또는 마지막으로 쓴) 문서 블록이거나, 이미 클라우드와 같은 내용이다
  const same = (b) => b != null && normBlock(r.body) === normBlock(b)
  if (how !== 'force' && !(isOwnBlock(r.body) || same(MIRROR.body) || same(F.lastBody))) {
    if (how === 'auto') return 'other'
    if (!interactive) return false
    const go = await modal({ title: tt('다른 내용이 든 파일입니다'),
      body: tt('{name}에는 지금 연 이 HTML 파일과 다른 문서가 들어 있습니다. 함께 저장하면 그 파일의 내용이 지금 화면으로 바뀌고, 되돌릴 수 없습니다.', { name: hd.name }),
      actions: [{ label: tt('취소'), value: false }, { label: tt('덮어쓰고 함께 저장'), value: true, danger: true }] })
    if (!go || !mirrorRemote()) return false
  }
  clearTimeout(MIRROR.timer)
  Object.assign(MIRROR, { handle: hd, known: hd, shell: r.shell, stamp: stampOf(file), body: r.body, assets: r.assets, rev: -1, doc: null, first: 0, error: null, stop: '' })
  void mirrorPersist(hd, cloudHome)
  mirrorLinkSet({ mirror: true })
  renderStatus()
  await mirrorFlush() // 지금 화면을 바로 쓴다(이미 같으면 쓰지 않는다)
  return MIRROR.handle === hd ? 'ok' : false
}
/** 이 파일을 고르는 선택 창. 처음(기억한 핸들이 없을 때)에는 연결 안내처럼 이 파일의 경로를 클립보드에 넣는다 */
async function mirrorPick(startIn) {
  if (!startIn && IS_WINDOWS_PATH && (await copyQuiet(FILE_PATH))) toast(tt('이 파일의 경로를 복사했습니다. 선택 창의 파일 이름 칸에 Ctrl+V를 누르고 Enter를 누르세요.'), 8000)
  const opts = { id: PICKER_ID, multiple: false, types: [{ description: tt('offidia 문서 (HTML)'), accept: { 'text/html': ['.html', '.htm'] } }] }
  if (startIn) opts.startIn = startIn
  try { return (await window.showOpenFilePicker(opts))[0] || null } catch (e) {
    if (e.name === 'AbortError') return null
    if (startIn) { // 기억해 둔 파일이 옮겨졌거나 지워졌으면 시작 위치 없이 한 번 더
      try { return (await window.showOpenFilePicker({ ...opts, startIn: undefined }))[0] || null } catch (e2) { if (e2.name !== 'AbortError') toast(tt('파일을 열 수 없습니다: {error}', { error: e2.message })); return null }
    }
    toast(tt('파일을 열 수 없습니다: {error}', { error: e.message }))
    return null
  }
}
/** 켜기(사용자가 골랐다): 기억한 이 파일부터, 안 되면 이 파일을 고르게 한다. 켜졌으면 true */
async function mirrorEnable() {
  if (!mirrorRemote() || !mirrorAvailable()) return false
  if (MIRROR.handle) return true
  const known = MIRROR.known || (await mirrorRecall())
  if (known) {
    const r = await mirrorStart(known, true)
    if (r === 'ok') return true
    if (r !== 'other') return false
  }
  // 무엇을 고르는지 알리고, 단추를 누를 때(사용자 제스처 안에서) 선택 창을 연다: 연결하고 올리는 동안 제스처가 끝났을 수 있다
  const hd = await modal({ title: tt('이 HTML 파일에도 저장'),
    body: h('p', { class: 'sc-lead', html: byKind(F.handle, tt('지금 연 <b>{name}</b>을(를) 고르면 클라우드에 저장할 때 이 파일에도 함께 저장합니다.', { name: escapeHtml(FILE_NAME) }),
      tt('지금 연 <b>{name}</b>을(를) 고르면 서버에 저장할 때 이 파일에도 함께 저장합니다.', { name: escapeHtml(FILE_NAME) })) }),
    actions: [{ label: tt('취소'), value: null }, { label: tt('파일 선택…'), primary: true, run: () => mirrorPick(known) }] })
  if (!hd) return false
  return (await mirrorStart(hd, true, 'picked')) === 'ok'
}
/** 클라우드에 (다시) 이은 뒤: 이어 둔 파일에 켜 두었으면 다시 켠다. 권한이 남아 있으면 묻지 않는다.
 *  사용자가 고른 연결(interactive)이면 바로 묻고, 저절로 이은 것이면 알림의 [허용…]을 누를 때 묻는다 */
async function mirrorResume(interactive) {
  if (MIRROR.handle || !mirrorRemote() || !mirrorLinked()) return
  const known = MIRROR.known || (await mirrorRecall())
  if (known && (await mirrorCanWrite(known)) && (await mirrorStart(known, false)) === 'ok') return
  if (MIRROR.handle || !mirrorRemote()) return
  if (interactive) { if (!(await mirrorEnable()) && !MIRROR.handle) { MIRROR.stop = 'need'; renderStatus() } return }
  MIRROR.stop = 'need'
  renderStatus()
  toastAction(tt('이 HTML 파일에도 함께 저장하려면 쓰기 권한을 허용하세요'), tt('허용…'), () => void mirrorEnable(), 12000)
}
/** 쓰지 못해 멈춘다(켜 둔 것은 남는다): 알리고, 다시 시작할 길을 준다 */
function mirrorHalt(why) {
  clearTimeout(MIRROR.timer)
  MIRROR.handle = null
  MIRROR.stop = why
  renderStatus()
  if (why === 'changed') toastAction(tt('이 HTML 파일이 다른 곳에서 바뀌어 함께 저장을 멈췄습니다. 그 파일은 덮어쓰지 않았습니다.'), tt('덮어쓰기'), () => void mirrorOverwrite(), 10000)
  else toastAction(tt('이 HTML 파일에 저장하지 못해 함께 저장을 멈췄습니다: {error}', { error: cloudErrMsg(MIRROR.error) }), tt('다시 시도'), () => void mirrorEnable(), 10000)
}
/** 다른 곳에서 바뀐 이 파일을 지금 화면으로 덮어쓰고 다시 함께 저장한다(알림의 [덮어쓰기]) */
async function mirrorOverwrite() {
  if (!MIRROR.known || MIRROR.handle || !mirrorRemote()) return
  if ((await mirrorStart(MIRROR.known, true, 'force')) === 'ok') toast(tt('이 HTML 파일을 지금 화면으로 덮어쓰고 다시 함께 저장합니다'), 4000)
}
/** 끄기(연결 메뉴): 이 파일에는 더 쓰지 않는다. 이 파일이 클라우드보다 앞서 있다는 표시(ahead)는 클라우드에 저장할 때 걷힌다 */
function mirrorDisable() {
  clearTimeout(MIRROR.timer)
  Object.assign(MIRROR, { handle: null, stop: '', error: null, first: 0 })
  mirrorLinkSet({ mirror: false })
  renderStatus()
  toast(byKind(F.handle || {}, tt('이제 이 HTML 파일에는 저장하지 않습니다. 편집 내용은 클라우드에만 저장됩니다.'), tt('이제 이 HTML 파일에는 저장하지 않습니다. 편집 내용은 서버에만 저장됩니다.')), 4000)
}
/** 클라우드 연결이 끊겼다(disconnect): 이 파일에도 쓰지 않는다. 켜 둔 것은 이어 둔 파일에 남아, 다시 이으면 켠다 */
function mirrorStop() {
  clearTimeout(MIRROR.timer)
  Object.assign(MIRROR, { handle: null, stop: '', error: null, first: 0 })
}

// ---- 쓰기 ------------------------------------------------------------------
const mirrorPace = () => (F.size < BIG_PACE.at ? LOCAL_PACE : { ...LOCAL_PACE, write: BIG_PACE.write, max: BIG_PACE.max, again: BIG_PACE.again })
function mirrorSchedule(delay) {
  if (!MIRROR.handle || MIRROR.stop) return
  const p = mirrorPace()
  if (!MIRROR.first) MIRROR.first = Date.now()
  clearTimeout(MIRROR.timer)
  MIRROR.timer = setTimeout(mirrorFlush, Date.now() - MIRROR.first > p.max ? 0 : delay == null ? p.write : delay)
}
function mirrorFlush() {
  clearTimeout(MIRROR.timer)
  if (MIRROR.queued) return MIRROR.chain
  MIRROR.queued = true
  const t = MIRROR.chain.then(() => { MIRROR.queued = false; return mirrorWrite() })
  MIRROR.chain = t.catch(() => {})
  return t
}
async function mirrorWrite() {
  const hd = MIRROR.handle
  if (!hd || MIRROR.stop || !mirrorPending()) { MIRROR.first = 0; return }
  const rev = S.rev, doc = S.doc, live = () => MIRROR.handle === hd
  MIRROR.writing = true
  try {
    const file = await hd.getFile()
    if (!live()) return
    if (!sameStamp(MIRROR.stamp, file)) {
      // 마지막으로 쓴 뒤 이 파일이 바뀌었다. 같은 문서를 쓴 것(다른 창) · 앱 코드만 바뀐 것(업데이트 적용)이면 새 셸을 받아 잇고,
      // 다른 문서가 들어 있으면(다른 프로그램이 고쳤다) 덮어쓰지 않고 멈춘다
      const r = await readDocFile(file)
      if (!live()) return
      const same = (b) => b != null && r.body != null && normBlock(r.body) === normBlock(b)
      if (!(same(MIRROR.body) || same(F.lastBody))) { mirrorHalt('changed'); return }
      Object.assign(MIRROR, { shell: r.shell, body: r.body, assets: r.assets, stamp: stampOf(file) })
    }
    const o = docOut(MIRROR.shell, doc)
    if (normBlock(o.body) !== normBlock(MIRROR.body) || !sameAssets(o.lastAssets, MIRROR.assets)) {
      // 클라우드에 아직 없는 내용을 쓴다: 쓰기 전에 남긴다(쓰는 중에 창이 닫혀도 다음에 열 때 말없이 클라우드 내용으로 바꾸지 않게)
      if (S.savedRev < rev) mirrorLinkSet({ ahead: true })
      const data = await docOutData(o)
      if (!live()) return
      const w = await hd.createWritable()
      try { await writeChunked(w, data) } catch (err) { try { await w.abort() } catch { /* 무시 */ } throw err }
      await w.close()
      const after = await hd.getFile()
      if (!live()) return
      MIRROR.stamp = stampOf(after)
    }
    Object.assign(MIRROR, { shell: o.shell, body: o.body, assets: o.lastAssets, rev, doc, error: null })
    ownBody = o.body // 이 페이지 자신의 파일이 지금 담은 문서: 이 파일에 직접 다시 이을 때 알아본다(sync-connect.js의 isOwnBlock)
    mirrorAheadCheck()
    mirrorCarry(doc)
  } catch (err) {
    if (!live()) return
    const first = !MIRROR.error
    MIRROR.error = err
    console.warn('[offidia] 이 HTML 파일에 저장 실패', err && err.message)
    if (err && /^(NotAllowedError|SecurityError|NotFoundError)$/.test(err.name)) mirrorHalt('error') // 다시 해도 같다: 사용자가 다시 시작한다
    // 그 밖(다른 프로그램이 파일을 잡고 있다 …)은 잠시 뒤 다시 쓴다. 조용히 넘기지 않고 처음 한 번 알린다(상태 표시에도 멈춤으로 보인다)
    else if (first) toast(tt('이 HTML 파일에 저장하지 못했습니다. 잠시 뒤 다시 시도합니다: {error}', { error: cloudErrMsg(err) }), 6000)
  } finally {
    MIRROR.writing = false
    if (live()) {
      if (mirrorPending()) mirrorSchedule(MIRROR.error ? LOCAL_PACE.retry : mirrorPace().again)
      else MIRROR.first = 0
    }
    renderStatus()
  }
}

// ---- 상태 표시 · 연결 메뉴 ------------------------------------------------------------
/** 켜 두었는데 쓰지 못하는 이유(메뉴의 덧글) */
const mirrorWhy = () => (MIRROR.stop === 'changed' ? tt('다른 곳에서 바뀌어 멈춤') : MIRROR.stop === 'error' || MIRROR.error ? tt('저장하지 못해 멈춤') : tt('쓰기 권한이 필요합니다'))
/** 이 HTML 파일에 지금 잘 쓰고 있다(켜져 있고, 마지막 쓰기가 실패하지 않았다) */
const mirrorOk = () => !!MIRROR.handle && !MIRROR.error
/** 상태 표시의 저장 대상 뒤에 붙는 말: 함께 저장 중이면 "+ 이 파일", 켜 두었는데 멈췄거나 쓰지 못하고 있으면 "· 이 파일 저장 멈춤" */
function mirrorStatusTag() {
  if (!mirrorRemote()) return ''
  return mirrorOk() ? ' + ' + tt('이 파일') : mirrorLinked() ? ' · ' + tt('이 파일 저장 멈춤') : ''
}
/** 이 환경에서는 함께 저장할 수 없는 이유(꺼진 채 누를 수 없는 스위치의 덧글 — mirrorAvailable) */
const mirrorNoWhy = () => (!hasFsa ? tt('Chrome · Edge에서만 쓸 수 있습니다') : S.detached ? tt('새 문서는 이 HTML 파일과 따로입니다') : tt('로컬 파일로 열었을 때만 쓸 수 있습니다'))
/** 연결 메뉴의 "이 HTML 파일" 항목: 켜고 끄는 스위치(켜면 이 파일을 골라 함께 저장), 멈췄으면 다시 시작.
 *  쓸 수 없는 환경이면 꺼진 스위치를 누를 수 없게 두고 이유를 단다: 이 파일에는 저장되지 않는다는 것을 메뉴에서 알 수 있게 */
function mirrorMenuItems() {
  if (!mirrorRemote() || window.offidiaMobile) return []
  if (!mirrorAvailable()) return [{ label: tt('이 HTML 파일에도 저장'), icon: 'file-text', toggle: false, off: true, hint: mirrorNoWhy() }]
  const on = mirrorOk(), wanted = mirrorLinked()
  const enabled = (ok) => { if (ok) toast(mirrorOnText(), 4000) }
  return [
    { label: tt('이 HTML 파일에도 저장'), icon: 'file-text', toggle: wanted, hint: on ? FILE_NAME : wanted ? mirrorWhy() : byKind(F.handle, tt('클라우드와 함께 이 파일에도 저장'), tt('서버와 함께 이 파일에도 저장')),
      action: () => {
        if (wanted) { mirrorDisable(); return }
        void mirrorEnable().then(enabled)
      } },
    // 멈췄으면 다시 켜고, 켜져 있는데 쓰기가 실패하고 있으면 지금 다시 써 본다
    wanted && !on && { label: tt('이 HTML 파일에 다시 저장 시작'), icon: 'refresh-cw',
      action: () => { if (MIRROR.handle) void mirrorFlush(); else void mirrorEnable().then(enabled) } },
  ].filter(Boolean)
}
/** 함께 저장을 켰을 때 알리는 글 */
const mirrorOnText = () => byKind(F.handle || {}, tt('이제 편집 내용을 클라우드와 이 HTML 파일에 함께 저장합니다'), tt('이제 편집 내용을 서버와 이 HTML 파일에 함께 저장합니다'))
/** 클라우드 · WebDAV 주소에 이은 뒤: 연결 대화상자에서 고른 대로 켜거나 끈다. 대화상자를 거치지 않았으면 이어 둔 설정대로(cloudMirrorAsk) */
async function mirrorApplyAsk() {
  if (cloudMirrorAsk === true) await mirrorEnable()
  else if (cloudMirrorAsk === false) mirrorLinkSet({ mirror: false })
  else await mirrorResume(true)
}
/** 연결 대화상자의 체크 줄(맨 아래, 단추 바로 위): 켜면 위쪽의 경고(이 HTML 파일에는 저장되지 않는다 — cloudLocalNote)를 감춘다.
 *  처음에는 이어 둔 파일의 설정, 없으면 마지막으로 고른 값 */
function cloudMirrorRow(note) {
  if (!mirrorAvailable()) return null
  const link = cloudLink()
  const box = h('input', { type: 'checkbox', class: 'cl-mirror-box' })
  box.checked = link ? !!link.mirror : !!lsGet(MIRROR_PREF, false)
  const sync = () => { if (note) note.hidden = box.checked }
  box.addEventListener('change', sync)
  sync()
  const el = h('label', { class: 'cl-mirror' }, box, h('span', null, h('b', null, tt('이 HTML 파일에도 함께 저장')),
    h('span', { class: 'x-note' }, tt('위에서 고른 곳과 함께 지금 연 {name}에도 편집 내용을 저장합니다. 연결한 뒤 이 파일을 한 번 골라 쓰기 권한을 줍니다.', { name: FILE_NAME }))))
  return { el, value: () => box.checked }
}
