// ---- 연결: 파일 핸들 얻기, 권한, 기억 --------------------------------------------
// 핸들은 IndexedDB에 docId+파일 이름으로 기억해, 다음에 열 때는 파일 선택 없이 권한 확인만 한다.
// 주의: file:// 에서 열린 HTML들은 IndexedDB 저장소를 공유한다(Chrome). 그래서 되살린 핸들은
// 이름이 지금 파일과 같고, 그 파일의 문서 docId가 지금 문서와 같을 때만 쓴다(adopt에서 검사).
function idb(op, key, val) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('offidia-handles', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('h')
    req.onerror = () => reject(req.error)
    req.onsuccess = () => {
      const db = req.result
      try {
        const tx = db.transaction('h', op === 'get' ? 'readonly' : 'readwrite')
        const st = tx.objectStore('h')
        const r = op === 'get' ? st.get(key) : op === 'put' ? st.put(val, key) : st.delete(key)
        r.onsuccess = () => resolve(r.result)
        r.onerror = () => reject(r.error)
        tx.oncomplete = () => db.close()
      } catch (err) { db.close(); reject(err) }
    }
  })
}
const handleKey = (name) => S.doc.docId + '\u001f' + name
const isRealHandle = (x) => typeof FileSystemFileHandle !== 'undefined' && x instanceof FileSystemFileHandle
async function persistHandle(handle) { if (isRealHandle(handle)) { try { await idb('put', handleKey(handle.name), handle) } catch { /* 다음에 다시 고르면 된다 */ } } }
async function forgetHandle(name) { try { await idb('delete', handleKey(name)) } catch { /* 무시 */ } }
async function rememberedHandle() {
  if (!hasFsa || !FILE_NAME) return null
  try { const x = await idb('get', handleKey(FILE_NAME)); return isRealHandle(x) && x.name === FILE_NAME ? x : null } catch { return null }
}
async function ensureWrite(handle, interactive) {
  try { if ((await handle.queryPermission({ mode: 'readwrite' })) === 'granted') return true } catch { /* 무시 */ }
  if (!interactive) return false
  // 사용자가 거절하면 그대로 따른다. 요청 자체가 실패했을 때(사용자 제스처 만료)만 아래에서 다시 묻는다.
  try { return (await handle.requestPermission({ mode: 'readwrite' })) === 'granted' } catch { /* 제스처 만료 */ }
  // 새 클릭(사용자 제스처) 안에서 한 번 더 요청한다
  return !!(await modal({ title: tt('쓰기 권한 허용'), body: tt('{name}에 편집 내용을 저장하려면 쓰기 권한이 필요합니다.', { name: handle.name }),
    actions: [{ label: tt('취소'), value: false }, { label: tt('권한 허용'), primary: true,
      run: () => handle.requestPermission({ mode: 'readwrite' }).then((p) => p === 'granted', () => false) }] }))
}
// 이 페이지 자신의 파일이 마지막으로 담고 있던 문서 블록: 연 때의 글(BOOT_BLOCK)과, 그 파일에 이어 읽고 쓴 마지막 글(연결을 끊을 때 남긴다).
// 기억한 핸들(IndexedDB)은 docId와 파일 이름으로만 찾는다. file:// 로 연 HTML들은 저장소를 함께 쓰므로, 이름과 docId가 같은
// 다른 폴더의 파일(같은 배포본에서 나온 사본, 시작 문서 그대로인 다른 빌드)이 기억돼 있을 수 있다. 그 파일에 이으면 그 문서가
// 화면을 덮고 편집이 그 파일에 저장된다. 그래서 기억한 핸들은 이 글과 같은 파일일 때만 쓴다(adopt의 own).
let ownBody = null
const isOwnBlock = (b) => b != null && (normBlock(b) === normBlock(BOOT_BLOCK) || (ownBody != null && normBlock(b) === normBlock(ownBody)))
/**
 * 핸들을 이 문서의 저장 대상으로 삼는다. 저장 대상을 정하는 일과 내용을 맞추는 일을 나눠서 한다:
 *  1. 파일을 읽어 지금 화면과 견준다.
 *  2. 내용이 같으면 그대로 잇는다. 다르면 어느 쪽으로 맞출지 정한다 —
 *     · 빈 문서 블록(새 셸): 지금 문서를 써 넣는다.
 *     · 파일은 이 화면이 열 때(마지막으로 이어 쓸 때) 그대로이고 바뀐 것은 화면뿐(같은 문서 · 저장 안 된 변경): 화면의 변경을 저장한다.
 *     · 이미 정해 둔 대상에 다시 잇고(trusted · own) 바뀐 것은 파일뿐: 파일 내용으로 맞춘다(감시가 외부 변경을 불러오는 것과 같다).
 *     · 그 밖에는 묻는다(askSync): 파일과 화면을 나란히 보이고, 불러올지 덮어쓸지 사용자가 고른다.
 *       interactive가 아니면 묻지 않고, 물어야 할 상황이면 연결하지 않는다.
 *  3. 고른 대로 맞춘 뒤 저장 대상으로 삼고, interactive면 무엇을 했는지 알린다.
 * trusted: 이 파일에서 직접 이어 둔 대상(클라우드)이라 다른 문서가 들어 있어도 저장 안 된 변경이 없으면 묻지 않고 불러온다.
 * own: 기억한 핸들 — 이 페이지 자신의 파일(isOwnBlock)이 아니면 묻지도 잇지도 않고 false(부르는 쪽이 파일 선택으로 넘어간다).
 * 묻지 않고(interactive가 아닐 때) 이 파일에 없던 문서를 불러오면 S.carried에 남긴다: 위쪽의 [버리기]로 이 파일의 문서로 돌아간다.
 */
async function adopt(handle, interactive, trusted = false, own = false) {
  // 클라우드에서 이 HTML 파일로 옮겨 온다: 함께 저장하던 것(cloud-mirror.js)을 마저 써서 이 파일이 지금 화면과 같게 한 뒤 읽는다
  if (!handle.cloud && MIRROR.handle) { try { await mirrorFlush() } catch { /* 아래에서 견줘 묻는다 */ } }
  if (!(await ensureWrite(handle, interactive))) { if (interactive) toast(tt('쓰기 권한이 없어 연결하지 못했습니다')); return false }
  let file, r
  try { file = await handle.getFile(); r = await readDocFile(file) } catch (err) { // 큰 파일은 조각으로 읽는다
    if (interactive && !handle.signal?.aborted) toast(tt('파일을 읽을 수 없습니다: {error}', { error: err.message || err.name }))
    return false
  }
  if (handle.signal?.aborted) return false
  const block = r.body
  if (own && !isOwnBlock(block)) return false
  const say = (title, body) => interactive && modal({ title, body, actions: [{ label: tt('확인'), value: true, primary: true }] })
  if (block === null) { await say(tt('offidia 문서가 아닙니다'), tt('{name}에는 문서 블록(#{id})이 없습니다. 지금 열려 있는 이 HTML 파일을 선택하세요.', { name: handle.name, id: DOC_BLOCK_ID })); return false }
  const disk = block ? parseDocText(block, r.assets) : null
  if (block && !disk) { await say(tt('문서를 읽을 수 없습니다'), tt('{name}의 문서 JSON이 손상되어 있어 연결하지 않았습니다. 파일을 고친 뒤 다시 시도하세요.', { name: handle.name })); return false }
  // how: 무엇을 했는지(알림 글) — same 내용이 같음 · empty 빈 파일에 씀 · mine 화면의 변경을 씀 · sync 파일을 따라감 · load/overwrite 사용자가 고름
  let action = disk ? 'keep' : 'overwrite', how = disk ? 'same' : 'empty'
  if (disk && !docSame(disk, S.doc)) {
    // mine: 화면에 이 파일(클라우드)에 없는 변경이 있다. 이 HTML 파일에만 쓰고 클라우드에는 아직 올리지 못한 변경도 그렇다(cloudLocalAhead)
    const sameDoc = disk.docId === S.doc.docId, mine = dirty() || cloudLocalAhead(handle), known = isOwnBlock(block)
    if (sameDoc && known && mine) { action = 'overwrite'; how = 'mine' }
    else if ((sameDoc || trusted) && !mine && (trusted || own || !interactive)) { action = 'load'; how = 'sync' }
    else if (!interactive) return false
    else {
      action = await askSync(handle, file, disk, { sameDoc, mine, changed: !known })
      if (!action) return false
      how = action
    }
  }
  if (handle.signal?.aborted) return false
  disconnect(false)
  if (!handle.cloud) cloudForget() // 저장 대상은 하나: 로컬 파일을 고르면 다음에 열 때도 클라우드가 아니라 이 파일에 잇는다
  F.handle = handle
  F.shell = r.shell
  F.stamp = F.seen = stampOf(file)
  F.lastBody = block
  F.lastAssets = r.assets
  F.size = file.size || 0
  F.own = !handle.cloud && !handle.davTarget && isOwnBlock(block) // 주소로 이은 WebDAV 파일은 같은 문서여도 이 페이지 자신의 파일이 아니다
  if (action === 'load') {
    applyDisk(disk, r, file)
    // 서버(sync-dav.js)의 파일은 이 페이지 자신의 파일이다: 서버 쪽이 더 새로웠을 뿐 다른 곳에서 이어 온 문서가 아니다
    S.carried = !interactive && !handle.dav && !isOwnBlock(block) ? { from: handle.cloud ? CLOUD[handle.cloud].name : handle.name, cloud: !!handle.cloud } : null
  }
  if (action === 'overwrite') S.savedRev = -1
  void persistHandle(handle)
  startPolling()
  renderStatus()
  if (dirty()) flush()
  // 무엇을 했는지 알린다. 클라우드는 부르는 쪽(cloud-ui.js · cloud-core.js)이 알리고, 기억한 이 파일에 말없이 다시 이은 것은 알리지 않는다
  if (interactive && !handle.cloud && !(own && how === 'same')) {
    const name = handleLabel(handle)
    toast(how === 'same' ? tt('{name}에 연결했습니다. 편집 내용이 실시간으로 저장됩니다', { name })
      : how === 'empty' ? tt('{name}에 지금 문서를 저장하고 연결했습니다', { name })
        : how === 'mine' ? tt('저장 안 된 변경을 {name}에 저장하고 연결했습니다', { name })
          : how === 'overwrite' ? tt('{name}을(를) 지금 화면 내용으로 덮어쓰고 연결했습니다', { name })
            : how === 'load' ? tt('{name}의 내용을 불러오고 연결했습니다. Ctrl+Z로 이전 화면으로 돌아갈 수 있습니다', { name })
              : tt('{name}의 최신 내용을 불러오고 연결했습니다', { name }), how === 'same' || how === 'sync' ? 3500 : 5000)
  }
  return true
}

// ---- 내용 맞추기: 고른 파일과 지금 화면이 다를 때 ------------------------------------------
// 어느 쪽 내용을 남길지는 사용자가 고른다. 양쪽을 나란히 보여(문서 · 마지막 편집 · 페이지 수 · 무엇이 바뀌었는지)
// 무엇이 덮어써지는지 알고 고르게 한다. 고르는 단추는 그 쪽 카드 안에 둔다: 아래 단추 줄에 "불러오기 · 덮어쓰기"를 두면
// 카드 이름(파일 · 지금 화면)과 단추 이름 · 자리가 맞지 않아 어느 단추가 어느 쪽을 남기는지 헷갈렸다.
// 처음 초점(Enter)은 되돌릴 수 있는 "파일 내용 남기기"(Ctrl+Z)다.
const syncWhen = (ms) => { if (!ms) return ''; try { return new Date(ms).toLocaleString(UI_DATE_LOCALE, { dateStyle: 'medium', timeStyle: 'short' }) } catch { return new Date(ms).toLocaleString() } }
const docEdited = (doc) => { const t = Date.parse(doc && doc.modified); return Number.isFinite(t) ? t : 0 }
/** 두 문서의 페이지 차이(파일에 저장되는 모양 기준): 파일에만 · 화면에만 있는 페이지, 양쪽에 있지만 내용이 다른 페이지 */
function pageDiff(fileDoc, screenDoc) {
  const pages = (d) => { try { return new Map(JSON.parse(docText(d, true)).pages.map((p) => [p.id, p])) } catch { return new Map() } }
  const a = pages(fileDoc), b = pages(screenDoc), out = { onlyFile: [], onlyScreen: [], changed: [] }
  for (const [id, p] of a) { const q = b.get(id); if (!q) out.onlyFile.push(p); else if (JSON.stringify(p) !== JSON.stringify(q)) out.changed.push(q) }
  for (const [id, q] of b) if (!a.has(id)) out.onlyScreen.push(q)
  return out
}
/**
 * 파일과 화면 중 어느 쪽으로 맞출지 묻는다. 'load'(화면 ← 파일) · 'overwrite'(파일 ← 화면) · null(취소)
 * st: { sameDoc 같은 문서인가, mine 화면에 저장 안 된 변경이 있나, changed 파일이 이 화면이 열 때와 달라졌나 }
 */
function askSync(handle, file, disk, st) {
  const label = handleLabel(handle)
  const fileAt = docEdited(disk) || file.lastModified || 0, screenAt = docEdited(S.doc)
  const newer = fileAt && screenAt && fileAt !== screenAt ? (fileAt > screenAt ? 'file' : 'screen') : ''
  let close = null // modal의 onOpen이 넘겨준다: 카드 안 단추로 닫는다
  // pick: 이 쪽을 남기는 단추 { label, value, cls, then(누르면 무슨 일이 생기는지) }
  const card = (side, head, sub, doc, at, tags, pick) => h('section', { class: 'sc-side', dataset: { side } },
    h('div', { class: 'sc-head' }, h('b', null, head), newer === side && h('span', { class: 'sc-newer' }, tt('더 최근'))),
    h('div', { class: 'sc-name', title: sub }, sub),
    h('dl', { class: 'sc-meta' },
      h('dt', null, tt('문서')), h('dd', null, doc.title || tt('제목 없음')),
      h('dt', null, tt('마지막 편집')), h('dd', null, syncWhen(at) || '—'),
      h('dt', null, tt('페이지')), h('dd', null, String(doc.pages.length))),
    h('div', { class: 'sc-tags' }, tags.filter(Boolean).map(([cls, text]) => h('span', { class: 'sc-tag ' + cls }, text))),
    h('div', { class: 'sc-pick' },
      h('p', { class: 'sc-then' }, pick.then),
      h('button', { class: 'sc-choose' + (pick.cls ? ' ' + pick.cls : ''), dataset: { pick: pick.value }, onclick: () => close && close(pick.value) }, pick.label)))
  const fileTags = [!st.sameDoc ? ['warn', tt('다른 문서')] : st.changed ? ['warn', tt('이 화면을 연 뒤 바뀜')] : ['', tt('이 화면을 열 때와 같음')]]
  const screenTags = [st.mine ? ['warn', tt('저장 안 된 변경 있음')] : ['', tt('저장 안 된 변경 없음')]]
  // 같은 문서면 무엇이 다른지 페이지 단위로 보인다
  let diff = null
  if (st.sameDoc) {
    const d = pageDiff(disk, S.doc)
    const names = (list) => list.slice(0, 3).map((p) => '“' + (p.title || tt('제목 없음')) + '”').join(', ') + (list.length > 3 ? ' ' + tt('외 {n}개', { n: list.length - 3 }) : '')
    const rows = [
      d.onlyFile.length && [tt('파일에만 있는 페이지 {n}개', { n: d.onlyFile.length }), names(d.onlyFile)],
      d.onlyScreen.length && [tt('화면에만 있는 페이지 {n}개', { n: d.onlyScreen.length }), names(d.onlyScreen)],
      d.changed.length && [tt('내용이 다른 페이지 {n}개', { n: d.changed.length }), names(d.changed)],
    ].filter(Boolean)
    diff = h('div', { class: 'sc-diff' }, h('b', null, tt('다른 곳')),
      rows.length ? h('ul', null, rows.map(([a, b]) => h('li', null, h('span', null, a), ' ', h('span', { class: 'sc-pages' }, b))))
        : h('p', { class: 'x-note' }, tt('페이지 내용은 같고, 문서 이름 · 휴지통 · 기록 같은 문서 설정만 다릅니다.')))
  }
  // 상황 설명과 권하는 쪽: 화면에 변경이 없고 파일만 달라졌으면 파일을 불러오는 것이 맞다
  const recommendLoad = st.sameDoc && !st.mine && st.changed
  const lead = !st.sameDoc ? tt('{name}에는 다른 문서(“{title}”)가 들어 있습니다. 이 파일을 저장할 곳으로 정하기 전에, 어느 쪽 내용을 남길지 고르세요.', { name: label, title: disk.title || tt('제목 없음') })
    : st.changed && st.mine ? tt('{name}이(가) 이 화면을 연 뒤에 바뀌었고, 화면에도 저장 안 된 변경이 있습니다. 한쪽을 고르면 다른 쪽의 변경은 사라집니다.', { name: label })
      : recommendLoad ? tt('{name}이(가) 이 화면을 연 뒤에 바뀌었습니다. 화면에는 저장 안 된 변경이 없으니 파일 내용을 남기면 됩니다.', { name: label })
        : tt('{name}의 내용이 지금 화면과 다릅니다. 이 파일을 저장할 곳으로 정하기 전에, 어느 쪽 내용을 남길지 고르세요.', { name: label })
  const body = h('div', { class: 'x-form sc-form' },
    h('p', { class: 'sc-lead' }, lead),
    h('div', { class: 'sc-sides' },
      card('file', tt('파일'), label, disk, fileAt, fileTags,
        { label: tt('파일 내용 남기기'), value: 'load', cls: recommendLoad ? 'primary' : '', then: tt('화면이 이 내용으로 바뀝니다. Ctrl+Z로 되돌릴 수 있습니다.') }),
      card('screen', tt('지금 화면'), tt('이 창에 보이는 내용'), S.doc, screenAt, screenTags,
        { label: tt('지금 화면 내용 남기기'), value: 'overwrite', cls: 'danger', then: tt('파일이 이 내용으로 덮어써집니다. 파일에 있던 내용은 되돌릴 수 없습니다.') })),
    diff)
  return modal({ title: st.sameDoc ? tt('파일과 화면의 내용이 다릅니다') : tt('다른 문서가 들어 있는 파일입니다'), body,
    actions: [{ label: tt('취소'), value: null }],
    onOpen: ({ el, close: c }) => {
      close = c
      const m = $('.modal', el); if (m) m.classList.add('sc-modal')
      // 처음 초점은 되돌릴 수 있는 쪽(파일 내용 남기기): Enter로 덮어쓰지 않게
      const b = $('.sc-choose[data-pick="load"]', el); if (b) b.focus()
    } })
}
// 파일 선택 창의 시작 위치.
// 이 API는 경로 문자열로 시작 폴더를 정할 수 없다(startIn은 정해진 폴더 이름이나 이미 가진 핸들만 받는다).
// file:// 로 연 페이지는 자기 자신의 핸들이 없으므로 처음에는 "이 파일이 있는 폴더"를 지정할 수 없다. 그래서:
//  · 기억해 둔 핸들이 있으면 startIn으로 넘긴다 → 그 파일이 있는 폴더에서 열린다.
//  · 선택 창 id를 파일마다 따로 둔다 → 브라우저가 파일별로 마지막 폴더를 기억한다.
//  · 처음에는 이 파일의 전체 경로를 클립보드에 넣어, 파일 이름 칸에 붙여넣고 Enter로 바로 열 수 있게 한다.
const PICKER_ID = 'offidia-' + cyrb53(location.origin + location.pathname).toString(36) // 영숫자·-·_ 32자 이내
/** file:// 로 열렸을 때 이 파일의 운영체제 경로. 다른 프로토콜이면 ''. */
const FILE_PATH = (() => {
  if (location.protocol !== 'file:') return ''
  try {
    const p = decodeURIComponent(location.pathname)
    if (location.host) return '\\\\' + location.host + p.replace(/\//g, '\\') // \\서버\공유\…
    if (/^\/[A-Za-z]:\//.test(p)) return p.slice(1).replace(/\//g, '\\') // C:\…
    return p // macOS, Linux
  } catch { return '' }
})()
const IS_WINDOWS_PATH = /^([A-Za-z]:\\|\\\\)/.test(FILE_PATH)
function copyQuiet(text) {
  try { if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text).then(() => true, () => false) } catch { /* 무시 */ }
  return Promise.resolve(false)
}
async function pickAndAdopt(startHandle) {
  const opts = { id: PICKER_ID, multiple: false,
    types: [{ description: tt('offidia 문서 (HTML)'), accept: { 'text/html': ['.html', '.htm'] } }] }
  if (startHandle) opts.startIn = startHandle
  let handle
  try {
    [handle] = await window.showOpenFilePicker(opts)
  } catch (err) {
    if (err.name === 'AbortError') return false
    if (!startHandle) { toast(tt('파일을 열 수 없습니다: {error}', { error: err.message })); return false }
    // 기억해 둔 파일이 옮겨졌거나 지워졌으면 시작 위치 없이 한 번 더
    try { [handle] = await window.showOpenFilePicker({ ...opts, startIn: undefined }) } catch (e2) {
      if (e2.name !== 'AbortError') toast(tt('파일을 열 수 없습니다: {error}', { error: e2.message }))
      return false
    }
  }
  const other = await pickedNotDoc(handle)
  if (other) return notDocPicked(other)
  return adopt(handle, true)
}
/** 선택 창에서 고른 파일이 offidia 문서가 아니면(Markdown · 보통 HTML · Word …) 그 File, 문서(빈 셸 포함)거나 읽지 못하면 null(adopt가 맡는다).
 *  쓰기 권한을 묻기 전에 선택 창이 준 읽기 권한으로 본다: 문서가 아닌 파일에 쓰기 권한을 묻지 않게. HTML이 아니면 열어 보지 않는다 */
async function pickedNotDoc(handle) {
  try {
    const file = await handle.getFile(), ext = extOf(file.name)
    if ((ext === 'html' || ext === 'htm') && (await readDocFile(file, { assets: false })).body !== null) return null
    return file
  } catch { return null }
}
/** 연결 선택 창에서 offidia 문서가 아닌 파일을 골랐다(편집 단추를 "파일 열기"로 알고 Markdown을 고르는 일이 흔하다).
 *  가져올 수 있는 파일이면 가져올지 묻는다: { file } 가져오기 · false 취소. 아니면 이 HTML 파일을 고르라고만 알린다 */
async function notDocPicked(file) {
  if (!IMPORT_KINDS.test(extOf(file.name))) {
    await modal({ title: tt('offidia 문서가 아닙니다'), body: tt('{name}에는 문서 블록(#{id})이 없습니다. 지금 열려 있는 이 HTML 파일을 선택하세요.', { name: file.name, id: DOC_BLOCK_ID }),
      actions: [{ label: tt('확인'), value: true, primary: true }] })
    return false
  }
  const v = await modal({ title: tt('offidia 문서가 아닙니다'), body: h('div', { class: 'x-form sc-form' },
    h('p', { class: 'sc-lead' }, ttParts('{name}은(는) 편집 내용을 저장할 offidia 문서가 아닙니다. 이 파일의 내용은 이 문서에 페이지로 가져올 수 있습니다.', { name: h('b', null, file.name) })),
    h('p', { class: 'x-note' }, tt('실시간으로 저장하려면 지금 열려 있는 이 HTML 파일을 고르세요. 가져오기는 문서 메뉴의 “가져오기…”에서도 할 수 있습니다.'))),
  actions: [{ label: tt('취소'), value: null }, { label: tt('페이지로 가져오기'), value: 'import', primary: true }],
  onOpen: ({ el }) => { const m = $('.modal', el); if (m) m.classList.add('sc-modal') } })
  return v === 'import' ? { file } : false
}
/** 연결 안내에서 가져오기로 돌렸다(문서가 아닌 파일을 골랐거나 [가져오기…]를 눌렀다). 저장할 곳은 아직 정하지 않았으므로
 *  연결 없이 편집으로 들어가 run을 부른다(나중에 연결하거나 Ctrl+S). 가져오기가 다시 편집 모드로 들어가며 이 안내를 또 띄우지 않게 먼저 들어간다.
 *  돌려주는 값은 connectFlow의 것: 편집 단추로 왔으면 false(연결 없이 편집), 아니면 null(Ctrl+S가 사본을 내려받지 않게) */
function importRoute(why, run) {
  if (S.mode !== 'edit') setMode('edit')
  run()
  return why === 'edit' ? false : null
}
/** 연결 안내의 끝줄: 편집 단추의 [파일 선택…]을 "파일 열기"로 알고 Markdown 등을 고르는 일이 흔하다(GitHub 이슈 #2).
 *  다른 파일을 열려는 사람은 여기서 가져오기로 간다. 누르면 안내가 'import'로 닫힌다(connectModalOpen) */
function connectImportNote() {
  const link = h('button', { type: 'button', class: 'sc-link' }, tt('가져오기…'))
  return h('p', { class: 'x-note sc-import' }, ttParts('Markdown · Word 같은 다른 파일을 열려면 {import}를 쓰세요. 이 문서에 페이지로 들어옵니다.', { import: link }))
}
/** 연결 안내(파일 · 서버)를 열 때: 넓은 모양으로 하고, 가져오기 줄을 누르면 'import'로 닫는다 */
function connectModalOpen({ el, close }) {
  const m = $('.modal', el); if (m) m.classList.add('sc-modal')
  const a = $('.sc-import .sc-link', el); if (a) a.addEventListener('click', () => close('import'))
}
/** 연결 안내의 다른 길: 어디서 열었는지에 따라 하나(편집 → 연결 없이 편집 · Ctrl+S → 사본 다운로드), 메뉴 · 상태 표시면 없다. 고르면 false를 돌려준다 */
function connectAlt(why) {
  return why === 'edit' ? { label: tt('연결 없이 편집'), value: 'alt', note: tt('연결 없이 편집하면 변경은 이 브라우저에 임시로 보관됩니다. 나중에 연결하거나 Ctrl+S로 새 파일을 내려받아 저장하세요.') }
    : why === 'save' ? { label: tt('사본 다운로드'), value: 'alt', note: tt('사본 다운로드는 지금 내용이 담긴 새 HTML 파일을 내려받습니다. 연결하지 않으므로 이 파일은 바뀌지 않습니다.') }
      : null
}
/** 연결 안내의 클라우드 단추: 이 파일이 이어 둔 클라우드 파일이 있으면 그 파일에 다시 잇는 단추(어디인지 밝힌다), 없으면 클라우드 연결 대화상자를 여는 단추 */
function connectCloudAction(primary = false) {
  const link = cloudLink()
  return { label: link ? tt('{service}에 다시 연결', { service: CLOUD[link.p].name }) : tt('클라우드…'), value: 'cloud', primary }
}
/** 연결 안내의 한 줄: 이어 둔 클라우드 파일이 있으면 어디인지, 이 파일의 내용은 예전 것일 수 있다는 것(편집은 클라우드에만 저장됐다), 다시 이으면 무슨 일이 일어나는지. 없으면 null */
function connectCloudNote() {
  const link = cloudLink()
  if (!link) return null
  // 이 HTML 파일에도 함께 저장해 왔으면(cloud-mirror.js) 이 파일은 이 기기에서 고친 데까지는 최신이다
  if (mirrorLinked(link)) return h('p', { class: 'sc-lead sc-cloud' }, ttParts('이 파일은 {target}에 이어져 있고, 편집 내용을 이 파일에도 함께 저장합니다. 연결하면 다른 기기에서 고친 내용도 불러옵니다.', { target: h('b', null, cloudTarget(link)) }))
  return h('p', { class: 'sc-lead sc-cloud' }, ttParts('이 파일은 {target}에 이어져 있습니다. 편집 내용은 클라우드에만 저장되므로 지금 보이는 이 파일의 내용은 최신이 아닐 수 있습니다. 다시 연결하면 화면이 클라우드의 최신 내용으로 바뀝니다.', { target: h('b', null, cloudTarget(link)) }))
}
/** 연결 안내에서 클라우드를 골랐다: 이어 둔 파일이 있으면 다시 잇고(띠에 진행 상황과 [중단]), 없으면 클라우드 연결 대화상자. true 연결됨 · null 못 이음 · 중단 · 취소 */
async function connectCloud() {
  const link = cloudLink()
  const ok = link && !F.handle && !cloudDraftPending() ? await cloudResume(true) : await cloudConnectFlow(link)
  return ok ? true : null
}
/** 파일에 직접 쓸 수 없는 브라우저인데 이 파일이 클라우드 파일에 이어져 있다: 다시 이을지, 다른 길(연결 없이 편집)로 갈지 고른다 */
async function cloudLinkFlow(why) {
  const alt = connectAlt(why)
  const v = await modal({ title: tt('클라우드에 이어 둔 파일'), body: h('div', { class: 'x-form sc-form' }, connectCloudNote()),
    actions: [{ label: tt('취소'), value: null }, alt, connectCloudAction(true)].filter(Boolean),
    onOpen: ({ el }) => { const m = $('.modal', el); if (m) m.classList.add('sc-modal') } })
  if (v === 'cloud') return connectCloud()
  return v === 'alt' ? false : null
}
/**
 * 연결 안내: 편집 내용을 저장할 파일을 정한다. 본문은 한 줄이고 고를 수 있는 것은 단추가 말한다. 끝에 "다른 파일을 열려면 [가져오기…]" 한 줄을 둔다
 * ([파일 선택…]을 "파일 열기"로 알고 Markdown을 고르는 일이 흔하다 — 골라도 pickAndAdopt가 가져오기를 권하지만, 그 전에 길을 알린다).
 * 고른 파일과 화면의 내용 맞추기(다르면 묻기)는 adopt가 그때 한다.
 * 새 문서(S.detached)는 이 파일이 아니라 새 파일이나 클라우드에 처음 저장한다(newDocSaveFlow).
 * http(s)로 연 페이지는 그 서버가 WebDAV 쓰기를 받으면 서버판 안내(davConnectFlow), 아니고 파일에도 쓸 수 없는 브라우저면 바로 클라우드로 간다.
 * 이 파일이 클라우드 파일에 이어져 있으면(cloudLink) 어느 안내든 그 파일을 밝히고 "다시 연결"을 기본 단추로 둔다. 다시 이으면 화면이
 * 클라우드의 내용으로 바뀌므로 묻지 않고 잇지 않는다(다른 문서를 가져오려고 편집을 켰을 수도 있다). 파일에 쓸 수 없는 브라우저는 cloudLinkFlow.
 * why: 어디서 열었나 — 'edit' 편집 모드로(연결 없이 편집) · 'save' Ctrl+S(사본 다운로드) · 'connect' 메뉴 · 상태 표시(다른 길 없음)
 * davAsked: 부르는 쪽이 방금 서버에 물었다(enterEdit). 로그인 창을 취소했으면 다시 묻지 않는다(창이 두 번 뜨지 않게)
 * 돌려주는 값: true 연결됨 · false 다른 길을 골랐다(연결 없이 편집 · 사본 다운로드) · null 취소
 */
async function connectFlow(why = 'connect', davAsked = false) {
  if (S.detached) return newDocSaveFlow(why)
  // http(s)로 연 페이지: 그 서버가 WebDAV 쓰기를 받으면 이 파일 대신 서버의 이 파일에 잇는다(sync-dav.js)
  if (davAsked ? DAV.state === 'yes' : await davDetect(true)) return davConnectFlow(why)
  // 서버가 쓰기를 받지 않거나 로그인하지 않았고, 파일에도 쓸 수 없는 브라우저: 서버판 안내로 온 길이 원래 가던 곳으로(Ctrl+S는 사본 다운로드)
  if (!hasFsa && davEligible() && why === 'save') return false
  if (!hasFsa && cloudLink() && connectAlt(why)) return cloudLinkFlow(why) // 이어 둔 클라우드 파일: 다시 이을지 먼저 고른다
  if (!hasFsa && davEligible()) return (await cloudConnectFlow(cloudLink())) ? true : null
  const name = FILE_NAME || tt('이 HTML 파일')
  const startHandle = await rememberedHandle()
  const alt = connectAlt(why), linked = !!cloudLink()
  // 본문은 한 줄: 이어 둔 클라우드 파일이 있으면 그것을, 없으면 이 파일을 고르라고만 한다(무엇을 고를 수 있는지는 단추가 말한다).
  // 끝줄은 다른 파일을 열려는 사람을 가져오기로 보낸다
  const v = await modal({ title: tt('이 파일에 실시간 저장'), body: h('div', { class: 'x-form sc-form' },
    linked ? connectCloudNote() : h('p', { class: 'sc-lead', html: tt('지금 연 <b>{name}</b>을(를) 고르면 편집 내용이 그 파일에 실시간으로 저장됩니다.', { name: escapeHtml(name) }) }),
    connectImportNote()),
  // 이어 둔 클라우드 파일이 있으면 그 파일에 다시 잇는 것이 기본(맨 끝 · 포커스), 없으면 파일 선택이 기본
  actions: [{ label: tt('취소'), value: null }, alt, ...(linked ? [{ label: tt('파일 선택…'), value: 'pick' }, connectCloudAction(true)]
    : [connectCloudAction(), { label: tt('파일 선택…'), value: 'pick', primary: true }])].filter(Boolean),
  onOpen: connectModalOpen })
  if (v === 'import') return importRoute(why, openImportDialog)
  if (v === 'pick') return connectLocalFile(startHandle, why)
  if (v === 'cloud') return connectCloud()
  return v === 'alt' ? false : null
}
async function connectLocalFile(startHandle, why = 'connect') {
  const copyPath = !startHandle && IS_WINDOWS_PATH
  // 처음(기억한 핸들이 없을 때)에는 이 파일의 경로를 클립보드에 넣어, 선택 창의 파일 이름 칸에 붙여 넣고 Enter로 바로 열게 한다. 클릭(사용자 제스처) 안에서, 선택 창을 열기 전에
  if (copyPath && (await copyQuiet(FILE_PATH))) toast(tt('이 파일의 경로를 복사했습니다. 선택 창의 파일 이름 칸에 Ctrl+V를 누르고 Enter를 누르세요.'), 8000)
  const r = await pickAndAdopt(startHandle)
  // 문서가 아닌 파일(Markdown …)을 골랐고 가져오기를 골랐다. offidia JSON 문서는 고르기 창으로, 나머지는 importFiles
  if (r && r.file) return importRoute(why, () => void offidiaRouteFiles([r.file], { frontmatter: !!lsGet(IMPORT_KEY, {}).frontmatter }))
  return r ? true : null
}
/** 새 문서(S.detached)의 연결 안내: 지금 열린 HTML 파일이 아니라 새 파일이나 클라우드에 처음 저장한다(그 파일의 문서를 덮어쓰지 않게).
 *  why · 돌려주는 값은 connectFlow와 같다: true 연결됨 · false 다른 길(연결 없이 편집 · 사본 다운로드) · null 취소. */
async function newDocSaveFlow(why = 'connect') {
  const alt = connectAlt(why)
  const v = await modal({ title: tt('새 문서 저장'), body: h('div', null,
    h('p', null, tt('이 문서는 아직 어디에도 저장되지 않은 새 문서입니다. 새 HTML 파일로 저장하면 이후의 편집 내용이 그 파일에 실시간으로 저장됩니다.')),
    h('p', null, tt('지금 열려 있는 HTML 파일과 그 안의 문서는 바뀌지 않습니다.')),
    alt && h('p', null, alt.note)),
  actions: [{ label: tt('취소'), value: null }, alt, connectCloudAction(), { label: tt('새 파일로 저장…'), value: 'save', primary: true }].filter(Boolean) })
  if (v === 'save') return (await saveAsNewFile()) ? true : null
  if (v === 'cloud') return connectCloud()
  return v === 'alt' ? false : null
}
/** 지금 문서를 담은 새 HTML 파일을 만들고(저장 위치를 고른다) 그 파일에 잇는다. 이후 편집은 그 파일에 실시간으로 저장된다. */
async function saveAsNewFile() {
  if (typeof window.showSaveFilePicker !== 'function') { await downloadCopy(); return false }
  let handle
  try {
    handle = await window.showSaveFilePicker({ id: PICKER_ID, suggestedName: fileSafe(S.doc.title) + '.html',
      types: [{ description: tt('offidia 문서 (HTML)'), accept: { 'text/html': ['.html', '.htm'] } }] })
  } catch (err) {
    if (err.name !== 'AbortError') toast(tt('파일을 저장할 수 없습니다: {error}', { error: err.message }))
    return false
  }
  try {
    const data = await docOutData(docOut(pristineShell(), S.doc)) // 큰 문서는 Blob(core-fileformat.js)
    const w = await handle.createWritable()
    await w.write(data)
    await w.close()
  } catch (err) { toast(tt('파일을 저장할 수 없습니다: {error}', { error: err.message || err.name })); return false }
  if (!(await adopt(handle, true))) return false
  toast(tt('{name}에 저장했습니다. 이제 이 파일에 실시간으로 저장됩니다.', { name: handle.name }), 4000)
  return true
}
function disconnect(forget) {
  clearInterval(F.poll)
  clearTimeout(F.timer)
  const old = F.handle
  if (old && F.own && F.lastBody != null) ownBody = F.lastBody // 이 페이지 자신의 파일: 끊은 뒤 다시 이을 때 알아보게
  Object.assign(F, { handle: null, shell: null, stamp: null, seen: null, lastBody: null, lastAssets: null, size: 0, conflict: null, error: null, firstPending: 0, own: false })
  mirrorStop() // 클라우드와 함께 이 HTML 파일에 쓰던 것도 멈춘다(켜 둔 것은 이어 둔 파일에 남는다 — cloud-mirror.js)
  hideBanner()
  if (forget && old) {
    if (old.cloud) cloudForget()
    else if (old.dav && !old.davTarget) davSetOff(true)
    else if (!old.dav) void forgetHandle(old.name)
  }
  renderStatus()
}
