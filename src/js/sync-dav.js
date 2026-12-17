// ===================================================================
// 서버 저장: 이 페이지를 내준 WebDAV 서버에, 이 파일 그 자리로 실시간 저장한다
// ===================================================================
// offidia.html을 WebDAV 서버(Apache · nginx의 dav 모듈, Caddy, rclone serve webdav, dufs …)에 올려 두고 http(s)로 열면,
// 편집 내용을 그 주소에 PUT으로 다시 쓴다. TiddlyWiki의 PUT saver와 같은 방식이다.
// · 알아보기: 페이지 주소에 OPTIONS를 보내 DAV 머리글이 오면 쓸 수 있는 서버로 본다(davDetect).
//   부팅 때는 인증 정보를 싣지 않고 묻는다. 그래야 브라우저 로그인 창이 뜨지 않는다. 401이 오면:
//     페이지도 로그인해서 열었으면(HEAD도 401) 브라우저가 인증 정보를 이미 갖고 있으니, 실어서 다시 묻는다(창이 뜨지 않는다).
//     페이지는 로그인 없이 열렸으면 지금 물을 때 로그인 창이 뜬다. 그래서 편집하려 할 때(interactive) 묻는다.
// · 같은 출처라 CORS가 필요 없고, 로그인은 브라우저의 HTTP 인증이 맡는다. offidia는 아이디 · 비밀번호를 받지도 저장하지도 않는다.
// · 저장 엔진(sync-file.js)은 그대로 쓴다. 클라우드처럼 "파일 핸들처럼 생긴 것"(davHandle)을 F.handle에 꽂는다.
//     스탬프(rev)는 ETag다(없으면 Last-Modified). 정보는 HEAD, 읽기는 GET, 쓰기는 PUT으로 한다.
//     쓰기는 If-Match: <마지막으로 본 ETag>를 붙인다. 그 사이 다른 곳에서 저장했으면 412 → ConflictError(기존 충돌 처리).
// · 서버마다 다른 점을 견딘다:
//     압축이 ETag를 바꾼다(Apache mod_deflate는 "…-gzip", nginx gzip은 W/"…"). 표시를 떼어 원래 ETag로 쓴다(davTag).
//     그래도 버전이 그대로인데 412가 오면 그 서버는 If-Match를 맞추지 못한다. 그때부터는 쓰기 직전에 HEAD로 확인한다
//     (Google Drive와 같은 방식이라 확인과 쓰기 사이의 짧은 틈은 남는다). ETag가 없는 서버도 그렇게 한다.
//     PUT 응답에 ETag가 없으면 HEAD로 새 버전을 읽는다. 크기가 우리가 쓴 것과 다르면(다른 곳에서 곧바로 또 저장했다)
//     버전을 "모름"(?…)으로 둔다. 다음 감시 · 쓰기가 서버의 내용을 다시 견준다.
//     ETag도 Last-Modified도 주지 않는 서버에서는 다른 곳의 변경을 알아채지 못한다(마지막에 쓴 쪽이 남는다).
// · 서버에 올리지 못한 변경은 클라우드처럼 이 브라우저의 임시본에도 남긴다(app-mode-save.js의 draftWanted).
// · 상태 표시 메뉴에서 연결을 끊으면 이 주소에는 다음에 열 때도 저절로 잇지 않는다(localStorage offidia:dav-off:<경로>).
//   연결 안내에서 다시 이으면 지운다.
const DAV_PAGE = /^https?:$/.test(location.protocol)
// 저장 · 감시 간격(ms): 저장마다 파일 전체를 올리고 감시는 HEAD 한 번이라, 로컬보다 느긋하고 클라우드보다는 조금 빠르게 둔다
const DAV_PACE = { write: 800, max: 4000, again: 400, retry: 5000, poll: 3000 }
const DAV_TIMEOUT = 20000, DAV_UPLOAD_TIMEOUT = 120000
// state: '' 아직 모름(연결 실패면 다음에 다시 묻는다) · 'yes' 쓸 수 있음 · 'no' 아님 · 'auth' 로그인해야 알 수 있다
// ifMatch: 이 서버가 If-Match를 제대로 맞추는가. 아니면 쓰기 직전에 확인한다
const DAV = { state: '', ifMatch: true }
const davUrl = () => location.origin + location.pathname
const davOffKey = () => 'offidia:dav-off:' + location.pathname
const davOff = () => !!lsGet(davOffKey(), false)
const davSetOff = (on) => lsSet(davOffKey(), on ? true : null)
/** 이 페이지를 서버에 저장할 수 있는 모양인가: http(s)로 열렸고, 주소가 파일을 가리키며(…/폴더/ 꼴이 아니다), 새 문서가 아니다 */
const davEligible = () => DAV_PAGE && !!FILE_NAME && !S.detached
/** 이 페이지를 내준 서버가 WebDAV 쓰기를 받는다(또는 로그인하면 받을 수도 있다): 잇기 입구가 서버판 연결 안내로 간다 */
const davMaybe = () => davEligible() && (DAV.state === 'yes' || DAV.state === 'auth')

/** 이 페이지 주소로 요청한다. 브라우저의 인증 정보는 기본으로 싣는다(same-origin). 본문까지 읽어 돌려준다. 연결 실패는 NetworkError.
 *  progress: 올리기에서 보낸 바이트를 progress(loaded, total)로 알린다(저장 진행 — sync-progress.js의 xhrSend, 시간 제한은 마지막 진행부터).
 *  다른 출처의 주소(target)는 넘겨주기(redirect)를 막아야 해서 그대로 fetch로 보낸다: 진행은 모른다고 알린다(progress(0, 0)).
 *  내려받기(본문이 없는 요청)에서는 받은 바이트를 알리고 시간 제한을 마지막 조각부터 잰다(readBody. size: 미리 아는 크기) */
async function davFetch(method, opt = {}, target) {
  const { timeout = DAV_TIMEOUT, credentials = 'same-origin', headers, body, as, progress, size } = opt
  if (progress && body != null) {
    if (!target) {
      try { return await xhrSend(davUrl(), { method, headers, body, timeout, progress }) } catch (e) {
        throw cloudError('NetworkError', e && e.name === 'TimeoutError' ? tt('서버가 응답하지 않습니다(시간 초과)') : tt('서버에 연결할 수 없습니다(네트워크를 확인하세요)'))
      }
    }
    progress(0, 0)
  }
  const ctl = new AbortController()
  let timer = 0
  const arm = () => { clearTimeout(timer); timer = setTimeout(() => ctl.abort(), timeout) }
  arm()
  try {
    // GET은 다시 확인만 하고(no-cache) 브라우저 캐시의 같은 버전을 쓴다: 방금 연 페이지라면 304로 내려받지 않고 끝난다
    const requestHeaders = target?.authorization ? { ...headers, Authorization: target.authorization } : headers
    const r = await fetch(target?.url || davUrl(), { method, headers: requestHeaders, body,
      credentials: target ? 'omit' : credentials, redirect: target ? 'error' : 'follow',
      cache: method === 'GET' ? 'no-cache' : 'no-store', signal: ctl.signal })
    return { status: r.status, ok: r.ok, headers: r.headers, body: r.ok && progress ? await readBody(r, { as, total: size, progress, alive: arm })
      : as === 'blob' && r.ok ? await r.blob() : await r.text() }
  } catch (e) {
    throw cloudError('NetworkError', e && e.name === 'AbortError' ? tt('서버가 응답하지 않습니다(시간 초과)') : tt('서버에 연결할 수 없습니다(네트워크를 확인하세요)'))
  } finally { clearTimeout(timer) }
}
/** ETag → 견주고 If-Match에 쓸 값. 압축이 붙인 표시를 뗀다: W/"x"(nginx gzip) → "x", "x-gzip" · "x;gzip"(Apache mod_deflate) → "x" */
function davTag(v) {
  const s = str(v).trim().replace(/^W\//, '')
  return /^".*"$/.test(s) ? s.replace(/[-;](gzip|br|deflate|zstd)"$/, '"') : ''
}
/** 응답 머리글 → 파일 정보. rev: ETag, 없으면 Last-Modified(초 단위). size는 압축되지 않은 응답의 길이만 믿는다 */
function davMeta(hd, target) {
  const raw = hd.get('etag')?.trim() || ''
  const tag = target ? (/^"[^"]*"$/.test(raw) ? raw : '') : davTag(raw)
  const modified = Date.parse(hd.get('last-modified') || '') || 0
  return { rev: tag || (modified ? 'm' + modified : ''), size: hd.get('content-encoding') ? 0 : +hd.get('content-length') || 0, modified }
}
const davConflict = () => cloudError('ConflictError', tt('서버의 파일이 그 사이 다른 곳에서 바뀌었습니다'))
/** 실패 응답 → 알맞은 오류(sync-file.js가 이름으로 나눠 다룬다) */
function davCheck(res, what) {
  if (res.ok) return res
  const s = res.status
  if (s === 412) throw davConflict()
  if (s === 401) throw cloudError('NotAllowedError', tt('서버에 로그인해야 합니다 (HTTP 401)'))
  if (s === 403 || s === 405) throw cloudError('NotAllowedError', tt('서버가 이 요청을 허락하지 않습니다 (HTTP {status})', { status: s }))
  if (s === 404 || s === 410) throw cloudError('NotFoundError', tt('서버에서 파일을 찾을 수 없습니다'))
  if (s === 507) throw cloudError('QuotaExceededError', tt('서버의 저장 공간이 부족합니다'))
  if (s === 423) throw cloudError('NetworkError', tt('서버에서 파일이 잠겨 있습니다. 잠시 뒤 다시 시도합니다'))
  if (s === 408 || s === 429 || s >= 500) throw cloudError('NetworkError', tt('서버가 잠시 응답하지 않습니다'))
  throw new Error(tt('서버 {what} 실패: HTTP {status}', { what, status: s }))
}
async function davStat(target) { return davMeta(davCheck(await davFetch('HEAD', {}, target), tt('파일 정보', null, 'op')).headers, target) }
/** onProgress(got, total): 받은 바이트(내려받기 진행). size: 미리 아는 크기(HEAD) */
async function davRead(target, as, onProgress, size) {
  const res = davCheck(await davFetch('GET', { timeout: DAV_UPLOAD_TIMEOUT, as, progress: onProgress, size }, target), tt('내려받기', null, 'op'))
  return { text: res.body, ...davMeta(res.headers, target), size: utf8Len(res.body) }
}
/** 마지막으로 본 버전(rev)일 때만 쓴다. 그 사이 바뀌었으면 ConflictError. 돌려주는 값: 새 파일 정보. onProgress(sent, total): 올린 바이트 */
async function davWrite(data, rev, target, onProgress) {
  const len = utf8Len(data)
  const put = (match) => davFetch('PUT', { timeout: DAV_UPLOAD_TIMEOUT, body: data, progress: onProgress,
    headers: { 'Content-Type': 'text/html; charset=utf-8', ...(match ? { 'If-Match': match } : null) } }, target)
  if (target) {
    if (!rev?.startsWith('"')) throw new Error(tt('안전하게 저장하려면 서버가 강한 ETag를 제공해야 합니다.'))
    const res = davCheck(await put(rev), tt('저장', null, 'op'))
    const meta = davMeta(res.headers, target)
    if (meta.rev.startsWith('"')) return { ...meta, size: len }
    const current = await davRead(target, typeof data === 'string' ? undefined : 'blob')
    if (typeof data === 'string') {
      if (current.text !== data) throw davConflict()
    } else {
      if (current.size !== len) throw davConflict()
      const chunk = 1 << 20
      for (let offset = 0; offset < len; offset += chunk) {
        const [sent, received] = await Promise.all([data, current.text].map(
          (blob) => blob.slice(offset, offset + chunk).arrayBuffer()))
        const bytes = new Uint8Array(received)
        if (new Uint8Array(sent).some((byte, i) => byte !== bytes[i])) throw davConflict()
      }
    }
    return current
  }
  // 쓰기 직전에 확인하는 길: ETag가 없거나(Last-Modified), 버전을 모르거나(?…), 서버가 If-Match를 맞추지 못한다
  const precheck = async () => { if ((await davStat()).rev !== rev) throw davConflict() }
  let res
  if (rev && DAV.ifMatch && rev.startsWith('"')) {
    res = await put(rev)
    if (res.status === 412) {
      await precheck() // 버전이 정말 바뀌었으면 여기서 ConflictError
      DAV.ifMatch = false // 버전은 그대로인데 412: 이 서버는 If-Match를 맞추지 못한다. 이제부터는 쓰기 직전에 확인한다
      res = await put(null)
    }
  } else {
    if (rev) await precheck()
    res = await put(null)
  }
  davCheck(res, tt('저장', null, 'op'))
  const tag = davTag(res.headers.get('etag'))
  if (tag) return { rev: tag, size: len, modified: Date.parse(res.headers.get('last-modified') || '') || Date.now() }
  const m = await davStat()
  // 크기가 다르면 우리가 쓴 뒤 다른 곳에서 곧바로 또 저장했다: 버전을 "모름"으로 둬, 다음 감시 · 쓰기가 내용을 견주게 한다
  return m.size && m.size !== len ? { ...m, rev: '?' + m.rev } : m
}

// ---- 서버 파일 = 파일 핸들처럼 생긴 것(sync-file.js · sync-connect.js가 쓰는 모양은 cloud-core.js의 cloudHandle과 같다) ----
function davHandle(target, initial) {
  const hd = {
    kind: 'file', dav: true, davTarget: target?.url, name: target?.name || FILE_NAME, pace: DAV_PACE,
    async queryPermission() { return 'granted' }, // 권한은 서버가 쓰기 요청마다 정한다(HTTP 인증)
    async requestPermission() { return 'granted' },
    async getFile() {
      const cached = initial
      initial = null
      const m = cached || await davStat(target)
      const read = async (as) => {
        let r = cached
        if (!r) { // 받는 동안 받은 비율 · 남은 시간을 보인다(상태 표시 · 알림 — sync-progress.js의 loadTracker)
          const prog = loadTracker(hd, m.size)
          try { r = await davRead(target, as, (got, total) => prog.progress(got, total), m.size) } finally { prog.stop() }
        }
        file.rev = r.rev; file.size = r.size; file.lastModified = r.modified
        if (!cached) return r.text
        return as === 'blob' ? cached.text : cached.text.text()
      }
      const file = { name: hd.name, size: m.size, lastModified: m.modified, rev: m.rev,
        // 내려받은 응답의 버전으로 스탬프를 맞춘다(정보를 본 뒤 내려받기 전에 또 바뀌었을 수 있다)
        text: () => read(), blob: () => read('blob') }
      return file
    },
    async save(data, stamp, onProgress) {
      const m = await davWrite(data, stamp && stamp.r, target, onProgress)
      return { name: hd.name, size: m.size, lastModified: m.modified, rev: m.rev }
    },
  }
  return hd
}

const davAddressKey = () => 'offidia:dav-address:' + (cloudHome || S.doc.docId)
// 주소로 이은 곳의 기록 { url, mirror?, ahead? }: 이 HTML 파일에도 함께 저장하는지 · 이 파일이 서버보다 앞서 있는지(cloud-mirror.js).
// 클라우드의 cloud-link와 같은 자리(부팅 때 문서의 docId)에 둔다. 주소는 물음표 뒤(토큰이 들 수 있다)를 빼고 견준다
const davLinkKey = () => 'offidia:dav-link:' + (cloudHome || S.doc.docId)
const davLinkUrl = (href) => { try { const u = new URL(href); return u.origin + u.pathname } catch { return '' } }
function davLink(hd = F.handle) {
  const l = lsGet(davLinkKey(), null), url = hd && hd.davTarget ? davLinkUrl(hd.davTarget) : ''
  return url && isObj(l) && l.url === url ? l : null
}
/** 주소로 이었다: 같은 주소의 기록은 그대로 두고(함께 저장 설정), 다른 주소면 새로 쓴다 */
function davLinkSet(hd) {
  if (!davLink(hd)) lsSet(davLinkKey(), { url: davLinkUrl(hd.davTarget) })
}

function davAddressPane() {
  const address = h('input', { type: 'url', value: lsGet(davAddressKey(), ''), placeholder: 'https://server.example/offidia.html' })
  const user = h('input', { autocomplete: 'username' })
  const password = h('input', { type: 'password', autocomplete: 'current-password' })
  const row = (label, input) => h('label', { class: 'cl-field' }, h('span', null, label), input)
  const body = h('div', { class: 'x-form cl-form' },
    row(tt('WebDAV 문서 주소'), address), row(tt('사용자 이름 (선택)'), user), row(tt('비밀번호 (선택)'), password),
    h('p', { class: 'x-note' }, tt('다른 출처에 연결하려면 서버에서 CORS를 허용해야 합니다. 로그인 정보는 이 연결에만 사용합니다.')))
  return { el:body, connect:()=>davConnectAddress(address,user,password) }
}
async function davConnectAddress(address,user,password) {
  try {
    let url
    try { url = new URL(address.value.trim()) } catch { /* 아래에서 주소 오류 안내 */ }
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.hash || url.pathname.endsWith('/')) {
      throw new Error(tt('사용자 정보나 앵커가 없는 HTTPS 문서 주소를 입력하세요.'))
    }
    const username = user.value
    const secret = password.value
    if (username.includes(':') || (!username && secret)) throw new Error(tt('WebDAV 사용자 이름과 비밀번호를 확인하세요.'))
    const authorization = username
      ? 'Basic ' + btoa(Array.from(new TextEncoder().encode(username + ':' + secret), byte => String.fromCharCode(byte)).join(''))
      : ''
    const target = { url: url.href, name: decodeURIComponent(url.pathname.split('/').pop()), authorization }
    const initial = await davRead(target, 'blob')
    if (!initial.rev.startsWith('"')) throw new Error(tt('문서를 읽었지만 안전하게 저장하려면 서버가 강한 ETag를 제공하고 CORS에서 노출해야 합니다.'))
    const parsed = await readDocFile(initial.text, { assets: false })
    if (!parseDocText(parsed.body || '')) throw new Error(tt('주소에 올바른 Offidia HTML 문서가 없습니다.'))
    if (F.handle && dirty()) {
      await flush()
      if (dirty()) throw new Error(tt('현재 문서의 변경을 먼저 저장하세요.'))
    }
    const hd = davHandle(target, initial)
    if (!(await adopt(hd, true))) return false
    davLinkSet(hd)
    if (!url.search) lsSet(davAddressKey(), url.href)
    return true
  } catch (error) {
    const message = error.name === 'NetworkError' ? tt('WebDAV 주소에 연결할 수 없습니다. HTTPS 주소와 서버의 CORS 설정을 확인하세요.') : error.message
    await modal({ title: tt('WebDAV 연결 실패'), body: message })
    return false
  } finally { password.value = '' }
}

// ---- 알아보기 · 잇기 ----------------------------------------------------------------
/**
 * 이 페이지를 내준 서버가 WebDAV 쓰기를 받는지 알아본다. 한 번 정해지면 기억한다.
 * interactive가 아니면 브라우저 로그인 창이 뜰 수 있는 요청은 보내지 않는다(머리 주석).
 */
async function davDetect(interactive) {
  if (!davEligible() || DAV.state === 'no') return false
  if (DAV.state === 'yes') return true
  if (DAV.state === 'auth' && !interactive) return false
  try {
    let res = await davFetch('OPTIONS', { credentials: 'omit' })
    if (res.status === 401) {
      if (!interactive && (await davFetch('HEAD', { credentials: 'omit' })).status !== 401) { DAV.state = 'auth'; return false }
      res = await davFetch('OPTIONS')
    }
    DAV.state = res.ok && str(res.headers.get('dav')).trim() ? 'yes' : res.status === 401 ? 'auth' : 'no'
  } catch { /* 연결 실패: 정하지 않고 다음에 다시 묻는다 */ }
  return DAV.state === 'yes'
}
/**
 * 서버의 이 파일을 저장 대상으로 삼는다. 이 페이지 자신의 파일이라 서버 쪽이 더 새로우면(그 사이 다른 곳에서 저장했다)
 * 저장 안 된 변경이 없을 때 묻지 않고 불러온다(adopt의 trusted). 잇고 나면 연결을 끊어 둔 표시(davOff)를 지운다.
 */
async function davConnect(interactive) {
  const ok = await adopt(davHandle(), interactive, true)
  if (ok) davSetOff(false)
  return ok
}
/** 연결 안내(서버판): 이 페이지를 내준 서버에 잇는다. why · 돌려주는 값은 connectFlow와 같다 */
async function davConnectFlow(why = 'connect') {
  const alt = connectAlt(why), linked = !!cloudLink()
  const v = await modal({ title: tt('서버에 실시간 저장'), body: h('div', { class: 'x-form sc-form' },
    connectCloudNote(),
    h('p', { class: 'sc-lead', html: tt('이 페이지를 내준 서버(<b>{host}</b>)가 WebDAV로 파일 쓰기를 받습니다. 연결하면 편집 내용이 서버의 <b>{name}</b>에 바로 저장되고, 다른 곳에서 이 파일을 고치면 몇 초 안에 화면에 반영됩니다.',
      { host: escapeHtml(location.host), name: escapeHtml(FILE_NAME) }) }),
    h('p', { class: 'x-note' }, tt('서버가 로그인을 요구하면 브라우저가 아이디와 비밀번호를 묻습니다. offidia는 로그인 정보를 받거나 저장하지 않습니다.')),
    alt && h('p', { class: 'x-note' }, alt.note),
    connectImportNote()), // 다른 파일을 열려는 사람은 가져오기로(sync-connect.js connectFlow와 같다)
  // 이어 둔 클라우드 파일이 있으면 그 파일에 다시 잇는 것이 기본(sync-connect.js connectFlow와 같다)
  actions: [{ label: tt('취소'), value: null }, alt, ...(linked ? [{ label: tt('서버에 연결'), value: 'dav' }, connectCloudAction(true)]
    : [connectCloudAction(), { label: tt('서버에 연결'), value: 'dav', primary: true }])].filter(Boolean),
  onOpen: connectModalOpen })
  if (v === 'import') return importRoute(why, openImportDialog)
  if (v === 'dav') return (await davConnect(true)) ? true : null
  if (v === 'cloud') return connectCloud()
  return v === 'alt' ? false : null
}
