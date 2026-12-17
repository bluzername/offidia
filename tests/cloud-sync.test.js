// 클라우드 저장(Dropbox · Google Drive): 문서 메뉴의 통합 연결 메뉴에서 클라우드를 고른다. 공급자 주소는 가짜 서버로 가로챈다.
// 가짜 서버는 실제 API의 모양을 따른다: Dropbox는 PKCE 코드 교환 · rev 조건부 업로드(409 path/conflict) · Dropbox-API-Arg 머리글,
// Google은 기기 코드(authorization_pending → 허용) · headRevisionId · media/multipart 업로드.
// 확인하는 것: 로그인, 새로 올리기, 편집 → 실시간 업로드, 다른 기기의 수정 반영, 충돌(두 갈래), 토큰 갱신,
// 로그인 만료 → 끊고 임시본 → 다시 로그인, 새로고침 뒤 띠에서 묻고 잇기 · 자동 연결과 [중단] · 못 이으면 [다시 시도],
// 다른 문서 열기, 토큰이 문서 · 파일에 새지 않음.
const H = require('./lib/harness'), { ok, eq } = H
const crypto = require('crypto')
const APP_KEY = 'dbx-app-key-test'
const GID = 'test-client.apps.googleusercontent.com', GSECRET = 'GOCSPX-test-secret'
const GID_WEB = 'web-client.apps.googleusercontent.com' // 있는 클라이언트지만 유형이 "웹 애플리케이션"
const IGNORE = /ERR_NAME_NOT_RESOLVED|ERR_INTERNET_DISCONNECTED|ERR_FILE_NOT_FOUND|status of (400|401|404|409|428|503)/
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type, dropbox-api-arg, x-upload-content-type',
  'access-control-allow-methods': 'GET, POST, PATCH, PUT, OPTIONS', 'access-control-expose-headers': 'dropbox-api-result, location' }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms = 8000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await sleep(40) } return false }
const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const asciiJson = (o) => JSON.stringify(o).replace(/[\u007f-￿]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
const send = (route, status, body, extra = {}) => route.fulfill({ status, headers: { ...CORS, 'content-type': typeof body === 'string' ? 'application/octet-stream' : 'application/json', ...extra },
  body: typeof body === 'string' ? body : JSON.stringify(body) })
const DOC_OPEN = 'id="offidia-doc">'
function docBlock(html) { const i = html.indexOf(DOC_OPEN); if (i < 0) return null; const a = i + DOC_OPEN.length; return html.slice(a, html.indexOf('</script>', a)).trim() }
const docOf = (html) => { try { return JSON.parse(docBlock(html)) } catch { return null } }
function withDoc(html, doc) { const i = html.indexOf(DOC_OPEN) + DOC_OPEN.length, j = html.indexOf('</script>', i); return html.slice(0, i) + '\n' + JSON.stringify(doc).replace(/</g, '\\u003c') + '\n' + html.slice(j) }

// ---- 가짜 Dropbox ----
function fakeDropbox() {
  // delay: 토큰 밖 요청을 이만큼 늦게 답한다(잇는 중 띠를 보려고) · down: 503으로 답한다(잠시 장애)
  const D = { files: new Map(), seq: 1, access: new Set(), refresh: new Set(), codes: new Map(), log: [], beforeUpload: null, delay: 0, down: false }
  const rev = () => (D.seq++).toString(16).padStart(9, '0')
  const meta = (f) => ({ '.tag': 'file', id: f.id, name: f.name, path_lower: '/' + f.name.toLowerCase(), path_display: '/' + f.name, rev: f.rev,
    size: Buffer.byteLength(f.content), server_modified: new Date(f.mtime).toISOString().replace(/\.\d+Z$/, 'Z') })
  D.put = (name, content) => { const f = { id: 'id:' + crypto.randomBytes(6).toString('hex'), name, content, rev: rev(), mtime: Date.now() }; D.files.set(f.id, f); return f }
  D.change = (f, content) => { f.content = content; f.rev = rev(); f.mtime = Date.now() }
  const find = (p) => D.files.get(p) || [...D.files.values()].find((f) => '/' + f.name.toLowerCase() === String(p).toLowerCase())
  const notFound = { error_summary: 'path/not_found/..', error: { '.tag': 'path', path: { '.tag': 'not_found' } } }
  D.handle = async (route) => {
    const req = route.request(), url = new URL(req.url())
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS })
    const hdr = req.headers(), auth = (hdr.authorization || '').replace(/^Bearer /, ''), path = url.pathname
    const entry = { host: url.host, path, auth, arg: hdr['dropbox-api-arg'] || '', body: path === '/oauth2/token' ? req.postData() || '' : '', at: Date.now() }
    D.log.push(entry)
    if (path === '/oauth2/token') {
      const p = new URLSearchParams(entry.body)
      if (p.get('client_id') !== APP_KEY) return send(route, 400, { error: 'invalid_client', error_description: 'Invalid client_id' })
      if (p.get('grant_type') === 'authorization_code') {
        const ch = D.codes.get(p.get('code'))
        if (!ch || b64url(crypto.createHash('sha256').update(p.get('code_verifier') || '').digest()) !== ch) return send(route, 400, { error: 'invalid_grant', error_description: 'code doesn\'t exist or has expired' })
        D.codes.delete(p.get('code'))
        const acc = 'dbx-acc-' + D.seq++, ref = 'dbx-ref-' + D.seq++
        D.access.add(acc); D.refresh.add(ref)
        return send(route, 200, { access_token: acc, token_type: 'bearer', expires_in: 14400, refresh_token: ref, uid: '1', account_id: 'dbid:x' })
      }
      if (p.get('grant_type') === 'refresh_token') {
        if (!D.refresh.has(p.get('refresh_token'))) return send(route, 400, { error: 'invalid_grant', error_description: 'refresh token is invalid or revoked' })
        const acc = 'dbx-acc-' + D.seq++; D.access.add(acc)
        return send(route, 200, { access_token: acc, token_type: 'bearer', expires_in: 14400 })
      }
      return send(route, 400, { error: 'unsupported_grant_type' })
    }
    if (D.delay) await sleep(D.delay)
    if (D.down) return send(route, 503, 'service unavailable')
    if (!D.access.has(auth)) return send(route, 401, { error_summary: 'expired_access_token/..', error: { '.tag': 'expired_access_token' } })
    const json = () => { try { return JSON.parse(req.postData() || 'null') } catch { return null } }
    if (path === '/2/users/get_current_account') return send(route, 200, { email: 'me@example.com', name: { display_name: 'Me' } })
    if (path === '/2/auth/token/revoke') { D.access.delete(auth); return send(route, 200, null) }
    if (path === '/2/files/list_folder') return send(route, 200, { entries: [...D.files.values()].map(meta), cursor: 'c1', has_more: false })
    if (path === '/2/files/get_metadata') { const f = find((json() || {}).path); return f ? send(route, 200, meta(f)) : send(route, 409, notFound) }
    if (path === '/2/files/download') {
      const f = find(JSON.parse(entry.arg).path)
      return f ? send(route, 200, f.content, { 'dropbox-api-result': asciiJson(meta(f)) }) : send(route, 409, notFound)
    }
    if (path === '/2/files/upload') {
      const arg = JSON.parse(entry.arg), body = req.postDataBuffer().toString('utf8')
      if (D.beforeUpload) { const fn = D.beforeUpload; D.beforeUpload = null; fn() } // 다른 기기가 바로 앞서 저장한 것처럼
      const mode = arg.mode['.tag']
      if (mode === 'add') {
        let name = arg.path.replace(/^\//, '')
        for (let n = 1; find('/' + name); n++) name = arg.path.replace(/^\//, '').replace(/(\.html?)$/i, ` (${n})$1`)
        return send(route, 200, meta(D.put(name, body)))
      }
      const f = find(arg.path)
      if (mode === 'update' && (!f || f.rev !== arg.mode.update)) return send(route, 409, { error_summary: 'path/conflict/file/..', error: { '.tag': 'path', reason: { '.tag': 'conflict', conflict: { '.tag': 'file' } } } })
      if (!f) return send(route, 200, meta(D.put(arg.path.replace(/^\//, ''), body)))
      D.change(f, body)
      return send(route, 200, meta(f))
    }
    return send(route, 404, { error_summary: 'unknown endpoint' })
  }
  // 페이지가 [중단]으로 요청을 끊었으면 늦게 답할 곳이 없다: 그 fulfill 실패는 적어 두고 넘어간다
  const answer = D.handle
  D.handle = (route) => answer(route).catch((e) => { D.lateErrors = (D.lateErrors || 0) + 1; if (!D.delay) throw e })
  return D
}

// ---- 가짜 Google (OAuth 기기 코드 + Drive v3) ----
function fakeGoogle() {
  const G = { files: new Map(), seq: 1, access: new Set(), refresh: new Set(), polls: 0, log: [], beforeStat: null, sessions: new Map() }
  G.put = (name, content) => { const f = { id: 'g' + crypto.randomBytes(5).toString('hex'), name, content, rev: 'h' + G.seq++, version: 1, mtime: Date.now(), trashed: false }; G.files.set(f.id, f); return f }
  G.change = (f, content) => { f.content = content; f.rev = 'h' + G.seq++; f.version++; f.mtime = Date.now() }
  const meta = (f) => ({ id: f.id, name: f.name, size: String(Buffer.byteLength(f.content)), modifiedTime: new Date(f.mtime).toISOString(), headRevisionId: f.rev, version: String(f.version), trashed: f.trashed })
  const notFound = { error: { code: 404, message: 'File not found', errors: [{ reason: 'notFound' }] } }
  G.handle = async (route) => {
    const req = route.request(), url = new URL(req.url()), m = req.method()
    if (m === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS })
    const auth = (req.headers().authorization || '').replace(/^Bearer /, '')
    const entry = { m, host: url.host, path: url.pathname, q: url.search, auth, body: url.host === 'oauth2.googleapis.com' ? req.postData() || '' : '', at: Date.now() }
    G.log.push(entry)
    if (url.host === 'oauth2.googleapis.com') {
      const p = new URLSearchParams(entry.body)
      // 실제 Google 응답과 같은 문구: 유형이 틀린 클라이언트는 "Invalid client type.", 없는 ID는 "not found"
      if (p.get('client_id') === GID_WEB && url.pathname === '/device/code') return send(route, 401, { error: 'invalid_client', error_description: 'Invalid client type.' })
      if (p.get('client_id') !== GID) return send(route, 401, { error: 'invalid_client', error_description: 'The OAuth client was not found.' })
      if (url.pathname === '/device/code') {
        if (p.get('scope') !== 'https://www.googleapis.com/auth/drive.file') return send(route, 400, { error: 'invalid_scope' })
        return send(route, 200, { device_code: 'DEV-1', user_code: 'ABCD-EFGH', verification_url: 'https://www.google.com/device', expires_in: 1800, interval: 1 })
      }
      if (url.pathname === '/token') {
        if (p.get('client_secret') !== GSECRET) return send(route, 401, { error: 'invalid_client', error_description: 'Unauthorized' })
        if (p.get('grant_type') === 'urn:ietf:params:oauth:grant-type:device_code') {
          if (p.get('device_code') !== 'DEV-1') return send(route, 400, { error: 'invalid_grant' })
          if (++G.polls < 2) return send(route, 428, { error: 'authorization_pending', error_description: 'Precondition Required' })
          const acc = 'g-acc-' + G.seq++, ref = 'g-ref-' + G.seq++
          G.access.add(acc); G.refresh.add(ref)
          return send(route, 200, { access_token: acc, expires_in: 3599, refresh_token: ref, scope: 'https://www.googleapis.com/auth/drive.file', token_type: 'Bearer' })
        }
        if (p.get('grant_type') === 'refresh_token') {
          if (!G.refresh.has(p.get('refresh_token'))) return send(route, 400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' })
          const acc = 'g-acc-' + G.seq++; G.access.add(acc)
          return send(route, 200, { access_token: acc, expires_in: 3599, token_type: 'Bearer' })
        }
      }
      return send(route, 400, { error: 'unsupported_grant_type' })
    }
    const P = url.pathname
    // 이어 올리기 2단계: 받은 주소(upload_id)로 내용을 보낸다. 이 주소는 토큰 없이 쓴다
    if (url.searchParams.get('upload_id') && m === 'PUT') {
      const se = G.sessions.get(url.searchParams.get('upload_id'))
      if (!se) return send(route, 404, notFound)
      const body = req.postDataBuffer().toString('utf8')
      if (se.id) { const f = G.files.get(se.id); G.change(f, body); return send(route, 200, meta(f)) }
      return send(route, 200, meta(G.put(se.md.name, body)))
    }
    if (!G.access.has(auth)) return send(route, 401, { error: { code: 401, message: 'Request had invalid authentication credentials.', status: 'UNAUTHENTICATED' } })
    let mm
    // 이어 올리기 1단계: 세션을 열고 Location 머리글로 주소를 준다
    if ((mm = /^\/upload\/drive\/v3\/files(?:\/([^/]+))?$/.exec(P)) && url.searchParams.get('uploadType') === 'resumable') {
      const uid = 'U' + G.seq++, id = mm[1] ? decodeURIComponent(mm[1]) : null
      if (id && !G.files.get(id)) return send(route, 404, notFound)
      G.sessions.set(uid, { id, md: JSON.parse(req.postData() || '{}') })
      return route.fulfill({ status: 200, headers: { ...CORS, location: 'https://www.googleapis.com' + P + '?uploadType=resumable&upload_id=' + uid }, body: '' })
    }
    if (P === '/drive/v3/about') return send(route, 200, { user: { displayName: 'Me', emailAddress: 'me@gmail.com' } })
    if (P === '/drive/v3/files' && m === 'GET') {
      if (!/mimeType='text\/html'/.test(url.searchParams.get('q') || '')) return send(route, 400, { error: { code: 400, message: 'bad q' } })
      return send(route, 200, { files: [...G.files.values()].filter((f) => !f.trashed).sort((a, b) => b.mtime - a.mtime).map(meta) })
    }
    if ((mm = /^\/drive\/v3\/files\/([^/]+)$/.exec(P)) && m === 'GET') {
      const f = G.files.get(decodeURIComponent(mm[1]))
      if (!f) return send(route, 404, notFound)
      if (url.searchParams.get('alt') === 'media') return route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'text/html' }, body: f.content })
      if (G.beforeStat) { const fn = G.beforeStat; G.beforeStat = null; fn() }
      return send(route, 200, meta(f))
    }
    if ((mm = /^\/upload\/drive\/v3\/files\/([^/]+)$/.exec(P)) && m === 'PATCH' && url.searchParams.get('uploadType') === 'media') {
      const f = G.files.get(decodeURIComponent(mm[1]))
      if (!f) return send(route, 404, notFound)
      G.change(f, req.postDataBuffer().toString('utf8'))
      return send(route, 200, meta(f))
    }
    if (P === '/upload/drive/v3/files' && m === 'POST' && url.searchParams.get('uploadType') === 'multipart') {
      const b = /boundary=([^;]+)/.exec(req.headers()['content-type'] || '')[1], body = req.postDataBuffer().toString('utf8')
      const parts = body.split('--' + b).slice(1, 3).map((s) => s.slice(s.indexOf('\r\n\r\n') + 4).replace(/\r\n$/, ''))
      const md = JSON.parse(parts[0])
      if (md.mimeType !== 'text/html') return send(route, 400, { error: { code: 400, message: 'mimeType' } })
      return send(route, 200, meta(G.put(md.name, parts[1])))
    }
    return send(route, 404, notFound)
  }
  return G
}

;(async () => {
  const D = fakeDropbox()
  const T = await H.open({ kind: 'empty+hook', edit: true, ignore: IGNORE })
  const { page } = T
  await T.ctx.route(/^https:\/\/(api|content)\.dropboxapi\.com\//, D.handle)
  const ev = (s) => page.evaluate((x) => window.__ev(x), s)
  const status = () => page.evaluate(() => window.offidia.status())
  const ls = (k) => page.evaluate((x) => JSON.parse(localStorage.getItem(x) || 'null'), k)
  const docStr = () => page.evaluate(() => JSON.stringify(window.offidia.doc()))
  const addText = (t) => page.evaluate((x) => { const d = window.offidia.doc(); const p = d.pages.find((q) => q.id === d.home); p.blocks.unshift({ id: 'm-' + Math.random().toString(36).slice(2, 8), type: 'p', html: x }); return window.offidia.loadDoc(d) }, t)
  const toastText = () => page.evaluate(() => (document.querySelector('.toast:not([hidden])') || {}).textContent || '')
  const openMore = async () => { await page.click('.ws-name'); await page.waitForSelector('.menu') }
  const openConn = async () => { await page.click('.status'); await page.waitForSelector('.menu.conn-menu') }
  const primary = () => page.click('.modal .acts button.primary')
  const fast = () => ev('Object.assign(CLOUD_PACE, { write: 120, max: 500, again: 120, retry: 300, poll: 250 })')
  await fast()
  const homeId = (await page.evaluate(() => window.offidia.doc().docId))

  // ---- 메뉴 → 대화상자(드롭다운) ----
  await openMore()
  const item = await page.evaluate(() => { const its = [...document.querySelectorAll('.menu .item')]; const it = its.find((e) => e.textContent.includes('클라우드 / 파일 / WebDAV에 연결')); return it && { text: it.textContent, icon: (it.querySelector('svg') || {}).dataset?.icon, others: its.filter((e) => /클라우드에 연결|HTML 파일에 연결|문서 JSON 복사/.test(e.textContent)).length } })
  ok(item && /실시간 저장/.test(item.text), 'menu: one combined connection item', item)
  eq('menu: item uses the cloud icon', item && item.icon, 'cloud')
  eq('menu: no separate cloud / HTML file / JSON items', item && item.others, 0)
  await page.click('.menu .item:has-text("클라우드 / 파일 / WebDAV에 연결")')
  await page.click('.menu .item:has-text("클라우드 / 파일에 연결")')
  await page.waitForSelector('.modal')
  if (!(await page.$('.modal.cl-modal'))) await page.click('.modal .acts button:has-text("클라우드…")') // 연결 안내(파일 쓰기가 되는 브라우저) → 클라우드
  await page.waitForSelector('.modal.cl-modal')
  const localNote = await page.evaluate(() => (document.querySelector('.modal .cl-local') || {}).textContent || '')
  ok(/이 HTML 파일에는 저장되지 않습니다/.test(localNote) && /클라우드의 파일에만 저장/.test(localNote) && /연결하기 전 내용 그대로/.test(localNote), 'dialog: warns that this HTML file is not saved while connected', localNote)
  eq('dialog: the warning sits right under the intro', await page.evaluate(() => document.querySelector('.modal .cl-form').children[1].className), 'cl-local')
  eq('dialog: provider dropdown lists Dropbox and Google Drive', await page.evaluate(() => [...document.querySelectorAll('.cl-provider option')].map((o) => [o.value, o.textContent])), [['dropbox', 'Dropbox'], ['gdrive', 'Google Drive']])
  eq('dialog: Dropbox selected first', await page.inputValue('.cl-provider'), 'dropbox')
  eq('dialog: only the selected provider pane is shown', await page.evaluate(() => [...document.querySelectorAll('.cl-prov')].map((s) => [s.dataset.provider, s.hidden])), [['dropbox', false], ['gdrive', true]])
  ok(await page.evaluate(() => document.querySelector('.cl-prov[data-provider="dropbox"] details.cl-app').open), 'dialog: app setup is open when no app key is set')
  ok(await page.evaluate(() => document.activeElement && document.activeElement.matches('.cl-prov[data-provider="dropbox"] .cl-key')), 'dialog: focus starts in the empty app key field')
  const consoleLink = await page.evaluate(() => { const a = document.querySelector('.cl-prov[data-provider="dropbox"] .cl-link'); return a && [a.href, a.target, a.rel] })
  ok(consoleLink && consoleLink[0] === 'https://www.dropbox.com/developers/apps' && consoleLink[1] === '_blank' && /noopener/.test(consoleLink[2]), 'dialog: developer console opens in a new tab', consoleLink)
  await page.selectOption('.cl-provider', 'gdrive')
  eq('dropdown: switching shows the Google pane', await page.evaluate(() => [...document.querySelectorAll('.cl-prov')].map((s) => s.hidden)), [true, false])
  eq('dropdown: Google asks for client id and secret', await page.evaluate(() => [...document.querySelectorAll('.cl-prov[data-provider="gdrive"] .cl-key')].map((i) => [i.dataset.key, i.type])), [['clientId', 'text'], ['clientSecret', 'password']])
  await page.waitForTimeout(400); await page.screenshot({ path: H.tmp('shot-cloud-dialog-google.png') })
  await page.selectOption('.cl-provider', 'dropbox')
  await page.screenshot({ path: H.tmp('shot-cloud-dialog.png') })
  // 앱 키 없이 다음 → 안내하고 다시 연다
  await primary()
  await page.waitForFunction(() => /앱 키를 넣어야/.test((document.querySelector('.toast') || {}).textContent || ''))
  await page.waitForSelector('.modal.cl-modal')
  ok(true, 'no app key: dialog reopens with a hint')
  await page.fill('.cl-prov[data-provider="dropbox"] .cl-key', APP_KEY)
  await primary()

  // ---- Dropbox 로그인: PKCE · 리다이렉트 없음 · 코드 붙여넣기 ----
  await page.waitForSelector('.modal .cl-code-in')
  const href = await page.getAttribute('.modal .cl-open', 'href')
  const u = new URL(href)
  eq('login: authorize page', u.origin + u.pathname, 'https://www.dropbox.com/oauth2/authorize')
  eq('login: authorize params', ['client_id', 'response_type', 'token_access_type', 'code_challenge_method'].map((k) => u.searchParams.get(k)), [APP_KEY, 'code', 'offline', 'S256'])
  ok(!u.searchParams.has('redirect_uri') && /^[\w-]{43}$/.test(u.searchParams.get('code_challenge') || ''), 'login: no redirect_uri, S256 challenge present', href)
  eq('login: authorize link opens in a new tab', await page.evaluate(() => { const a = document.querySelector('.modal .cl-open'); return [a.target, /noopener/.test(a.rel)] }), ['_blank', true])
  await page.waitForTimeout(400); await page.screenshot({ path: H.tmp('shot-cloud-dropbox-login.png') })
  D.codes.set('CODE-OK', u.searchParams.get('code_challenge'))
  await page.fill('.cl-code-in', 'WRONG-CODE')
  await primary()
  await page.waitForSelector('.modal .cl-err')
  ok(/Dropbox 로그인 실패/.test(await page.textContent('.modal .cl-err')), 'login: a wrong code shows an error and asks again', await page.textContent('.modal .cl-err'))
  await page.fill('.cl-code-in', '  CODE-OK  ')
  await page.press('.cl-code-in', 'Enter')

  // ---- 파일 고르기: 새로 올리기 ----
  await page.waitForSelector('.modal .cl-files')
  const tokenReq = D.log.filter((l) => l.path === '/oauth2/token').map((l) => new URLSearchParams(l.body)).pop()
  ok(tokenReq && tokenReq.get('code') === 'CODE-OK' && tokenReq.get('code_verifier') && !tokenReq.has('client_secret') && !tokenReq.has('redirect_uri'), 'login: code exchanged with the PKCE verifier (no secret, no redirect)', tokenReq && [...tokenReq.keys()])
  eq('pick: only "new file" when the app folder is empty', await page.evaluate(() => document.querySelectorAll('.cl-file').length), 1)
  ok(/\.html$/.test(await page.inputValue('.cl-newname')), 'pick: new file name defaults to <title>.html', await page.inputValue('.cl-newname'))
  await page.fill('.cl-newname', '내 노트')
  await page.waitForTimeout(400); await page.screenshot({ path: H.tmp('shot-cloud-pick.png') })
  // 올리고 받는 동안: 알림이 아니라 위쪽 띠에 무엇을 하는지와 진행. 올리기는 멈출 수 없어 [중단]이 없고, 받기부터 [중단]
  const busy = () => page.evaluate(() => { const b = document.querySelector('.banner[data-kind="cloud-busy"]'); return b && !b.hidden && { text: b.querySelector('[role=status]').textContent, step: b.querySelector('.cl-bar-step').textContent, stop: !!b.querySelector('.cl-bar-stop:not([hidden])'), local: !!b.querySelector('.cl-bar-local') } })
  const progToast = () => page.evaluate(() => { const t = document.querySelector('.toast:not([hidden])'); return !!t && /올리는 중|내려받는 중/.test(t.textContent) })
  D.delay = 400
  await primary()
  await page.waitForFunction(() => document.querySelector('.banner[data-kind="cloud-busy"] .cl-bar-step')?.textContent.startsWith('새 파일로 올리기'))
  const upBar = await busy()
  ok(/Dropbox · 내 노트\.html에 연결하는 중…/.test(upBar.text), 'connect: uploading shown in the top banner, naming the file', upBar)
  eq('connect: no stop button while uploading, no "disconnect and edit"', [upBar.stop, upBar.local], [false, false])
  eq('connect: no progress toast while uploading', await progToast(), false)
  await page.waitForFunction(() => /파일 정보 확인|최신 내용 내려받기/.test(document.querySelector('.banner[data-kind="cloud-busy"] .cl-bar-step')?.textContent || ''))
  const downBar = await busy()
  eq('connect: then checking / downloading in the same banner, with a stop button', [downBar && downBar.stop, downBar && downBar.local], [true, false])
  eq('connect: no progress toast while downloading', await progToast(), false)
  await page.waitForTimeout(300); await page.screenshot({ path: H.tmp('shot-cloud-connect-busy.png'), clip: { x: 0, y: 0, width: 1300, height: 110 } })
  await page.waitForFunction(() => window.offidia.status().cloud === 'dropbox')
  D.delay = 0
  eq('connect: banner gone once connected', await busy(), null)
  const f = [...D.files.values()][0]
  eq('connect: one file in the app folder', [D.files.size, f && f.name], [1, '내 노트.html'])
  const addArg = D.log.find((l) => l.path === '/2/files/upload').arg
  ok(/^[\x20-\x7e]+$/.test(addArg) && addArg.includes('\\ub0b4') && JSON.parse(addArg).mode['.tag'] === 'add', 'connect: Dropbox-API-Arg is ASCII-escaped JSON (Korean name), mode add', addArg)
  eq('connect: uploaded file is a full offidia HTML with this document', [/^<!DOCTYPE html>/i.test(f.content), (docOf(f.content) || {}).docId], [true, homeId])
  const auth = await ls('offidia:cloud-auth:dropbox')
  ok(auth && /^dbx-ref-/.test(auth.refresh) && /^dbx-acc-/.test(auth.access) && auth.account === 'me@example.com', 'connect: tokens and account kept in this browser', auth)
  eq('connect: link remembered for this file', await ls('offidia:cloud-link:' + homeId), { p: 'dropbox', id: f.id, name: '내 노트.html', path: '/내 노트.html' })
  eq('connect: app key kept in this browser', await ls('offidia:cloud-apps'), { dropbox: { appKey: APP_KEY } })
  ok(/Dropbox · 내 노트\.html/.test(await page.textContent('.status')), 'status: shows "Dropbox · file name"', await page.textContent('.status'))
  ok(/Dropbox · 내 노트\.html에 연결했습니다/.test(await toastText()) && /이 HTML 파일이 아니라 클라우드에 저장됩니다/.test(await toastText()), 'connect: toast says edits now go to the cloud, not this HTML file', await toastText())
  ok(/이 HTML 파일에는 저장되지 않습니다/.test(await page.getAttribute('.status', 'title')), 'status: tooltip says this HTML file is not saved', await page.getAttribute('.status', 'title'))
  await page.screenshot({ path: H.tmp('shot-cloud-connected-toast.png') })
  await page.waitForTimeout(400); await page.screenshot({ path: H.tmp('shot-cloud-connected.png'), clip: { x: 0, y: 0, width: 1300, height: 60 } })

  // ---- 편집 → 실시간 업로드(rev 조건부) ----
  const rev0 = f.rev
  await addText('MARK-ONE')
  ok(await until(() => f.content.includes('MARK-ONE')), 'edit: change uploaded to Dropbox')
  const up = D.log.filter((l) => l.path === '/2/files/upload').pop()
  eq('edit: upload is conditional on the last seen rev', JSON.parse(up.arg).mode, { '.tag': 'update', update: rev0 })
  ok(JSON.parse(up.arg).strict_conflict === true && JSON.parse(up.arg).autorename === false, 'edit: strict_conflict on, autorename off', up.arg)
  await page.waitForFunction(() => !window.offidia.status().dirty)
  ok(/저장됨/.test(await page.textContent('.status')), 'edit: status returns to 저장됨', await page.textContent('.status'))
  eq('edit: no draft left once uploaded', await ls('offidia:draft:' + homeId), null)
  // Ctrl+S: 어디에 저장했는지와, 이 HTML 파일에는 저장되지 않는다는 것
  await page.keyboard.press('Control+s')
  ok(await until(async () => /Dropbox · 내 노트\.html에 저장했습니다/.test(await toastText()), 3000) && /이 HTML 파일에 저장되지 않습니다/.test(await toastText()), 'ctrl+s: toast names the cloud file and says this HTML file is not saved', await toastText())

  // ---- 다른 기기의 수정 → 저절로 반영 ----
  D.change(f, f.content.replace('MARK-ONE', 'MARK-REMOTE'))
  ok(await until(async () => (await docStr()).includes('MARK-REMOTE')), 'remote: change from another device appears here')
  ok(/클라우드에서 바뀐 내용을 불러왔습니다/.test(await toastText()), 'remote: toast says it came from the cloud', await toastText())

  // ---- 충돌: 다른 기기가 바로 앞서 저장 → 409 → 띠 → 내 버전으로 덮어쓰기 ----
  D.beforeUpload = () => D.change(f, f.content.replace('MARK-REMOTE', 'MARK-OTHER-DEVICE'))
  await addText('MARK-MINE')
  await page.waitForSelector('.banner:not([hidden]) button.primary')
  ok(/Dropbox · 내 노트\.html이\(가\) 다른 곳에서 바뀌었는데/.test(await page.textContent('.banner')), 'conflict: banner names the cloud file', await page.textContent('.banner'))
  ok(/클라우드와 충돌/.test(await page.textContent('.status')), 'conflict: status says 클라우드와 충돌', await page.textContent('.status'))
  ok(!f.content.includes('MARK-MINE'), 'conflict: the other device\'s save was not overwritten silently')
  await page.screenshot({ path: H.tmp('shot-cloud-conflict.png'), clip: { x: 0, y: 0, width: 1300, height: 120 } })
  await page.click('.banner button.primary')
  ok(await until(() => f.content.includes('MARK-MINE')), 'conflict: 내 버전으로 덮어쓰기 uploads my version')
  ok(f.content.includes('MARK-REMOTE') && !f.content.includes('MARK-OTHER-DEVICE'), 'conflict: cloud now holds exactly my version')

  // ---- 접근 토큰 만료 → 갱신 토큰으로 다시 받고 이어서 저장 ----
  const refreshes = () => D.log.filter((l) => l.path === '/oauth2/token' && /grant_type=refresh_token/.test(l.body)).length
  const r0 = refreshes()
  D.access.clear()
  await addText('MARK-AFTER-REFRESH')
  ok(await until(() => f.content.includes('MARK-AFTER-REFRESH')), 'token: expired access token refreshed, save goes through')
  ok(refreshes() > r0, 'token: refresh_token grant used', refreshes() - r0)
  const refreshReq = new URLSearchParams(D.log.filter((l) => /grant_type=refresh_token/.test(l.body)).pop().body)
  ok(refreshReq.get('client_id') === APP_KEY && !refreshReq.has('client_secret'), 'token: refresh without an app secret', [...refreshReq.keys()])
  await page.waitForFunction(() => !window.offidia.status().dirty)

  // ---- 로그인 만료(갱신 토큰 취소) → 끊고 임시본 → 다시 로그인하면 같은 파일에 잇는다 ----
  D.access.clear(); D.refresh.clear()
  await addText('MARK-DRAFT')
  await page.waitForFunction(() => !window.offidia.status().connected)
  await page.waitForFunction(() => /로그인이 만료됐거나/.test((document.querySelector('.toast') || {}).textContent || ''))
  ok(true, 'expired login: disconnects with a toast')
  eq('expired login: tokens dropped, link kept', [await ls('offidia:cloud-auth:dropbox'), !!(await ls('offidia:cloud-link:' + homeId))], [null, true])
  ok(await until(async () => JSON.stringify(await ls('offidia:draft:' + homeId) || '').includes('MARK-DRAFT'), 3000), 'expired login: unsaved change kept as a draft')
  ok(!f.content.includes('MARK-DRAFT'), 'expired login: nothing uploaded without a valid login')
  await page.click('.status')
  await page.waitForSelector('.modal.cl-modal')
  eq('relink: dialog preselects the linked provider', await page.inputValue('.cl-provider'), 'dropbox')
  ok(/로그인 전/.test(await page.textContent('.cl-prov[data-provider="dropbox"] .cl-acct')), 'relink: account shows logged out')
  await primary()
  await page.waitForSelector('.modal .cl-code-in')
  D.codes.set('CODE-2', new URL(await page.getAttribute('.modal .cl-open', 'href')).searchParams.get('code_challenge'))
  await page.fill('.cl-code-in', 'CODE-2')
  await primary()
  // 파일 고르기 없이 같은 파일로. 여기에 저장 안 된 변경이 있으니 어느 쪽을 남길지 묻는다(파일과 화면을 나란히)
  await page.waitForSelector('.modal h2:has-text("파일과 화면의 내용이 다릅니다")')
  eq('relink: skips the file list', await page.evaluate(() => !!document.querySelector('.cl-files')), false)
  eq('relink: both sides shown, screen marked as having unsaved changes', await page.evaluate(() => [...document.querySelectorAll('.modal .sc-side')].map((e) => [e.dataset.side, e.querySelector('.sc-name').textContent, e.querySelector('.sc-tag').textContent])),
    [['file', 'Dropbox · 내 노트.html', '이 화면을 연 뒤 바뀜'], ['screen', '이 창에 보이는 내용', '저장 안 된 변경 있음']])
  ok(/내용이 다른 페이지 1개/.test(await page.textContent('.modal .sc-diff')), 'relink: shows which pages differ', await page.textContent('.modal .sc-diff'))
  eq('relink: no recommended side when both changed', await page.evaluate(() => !!document.querySelector('.modal .sc-choose.primary')), false)
  await page.click('.modal .sc-side[data-side="screen"] .sc-choose')
  ok(await until(() => f.content.includes('MARK-DRAFT')), 'relink: my unsaved change uploaded to the same file')
  eq('relink: still one file', D.files.size, 1)
  ok(await until(async () => (await ls('offidia:draft:' + homeId)) === null, 3000), 'relink: draft cleared after upload')

  // ---- 토큰 · 앱 키는 문서 · 저장 파일에 들어가지 않는다 ----
  const secrets = [APP_KEY, ...D.refresh, ...D.access]
  const leak = await page.evaluate((s) => {
    const texts = { doc: JSON.stringify(window.offidia.doc()), docText: window.offidia.docText(), serialize: window.offidia.serialize() }
    return Object.entries(texts).filter(([, t]) => s.some((x) => t.includes(x))).map(([k]) => k)
  }, secrets)
  eq('no leak: tokens/app key not in doc, docText, serialized file', leak, [])
  ok(!secrets.some((x) => f.content.includes(x)), 'no leak: tokens/app key not in the cloud file')

  // ---- 새로고침: 바로 잇지 않고 띠에서 묻는다(이으면 화면이 클라우드 내용으로 바뀌므로) ----
  const bar = () => page.evaluate(() => { const b = document.querySelector('.banner'); return b.hidden ? '' : b.dataset.kind || '?' })
  const barText = () => page.evaluate(() => document.querySelector('.banner').textContent)
  const metaCalls = () => D.log.filter((l) => l.path === '/2/files/get_metadata').length
  let m0 = metaCalls()
  await page.reload()
  await page.waitForFunction(() => !!window.offidia)
  await page.waitForSelector('.banner[data-kind="cloud-ask"]')
  ok(/Dropbox · 내 노트\.html에 이어져 있습니다/.test(await barText()), 'reload: banner asks before connecting, naming the cloud file', await barText())
  ok(/클라우드에만 저장되므로 지금 보이는 내용은 최신이 아닐 수 있습니다/.test(await barText()), 'reload: banner says this file\'s own content may be out of date', await barText())
  await page.waitForTimeout(300)
  eq('reload: not connected while asking', (await status()).connected, false)
  eq('reload: no request to the cloud before answering', metaCalls(), m0)
  ok(!(await docStr()).includes('MARK-DRAFT'), 'reload: page keeps this file\'s own (stale) content while asking')
  eq('reload: no modal', await page.evaluate(() => !!document.querySelector('.modal-back')), false)
  ok(await page.evaluate(() => !document.querySelector('.cl-bar-auto').checked), 'ask: "다음부터 묻지 않고 연결" is off by default')
  await page.screenshot({ path: H.tmp('shot-cloud-ask.png'), clip: { x: 0, y: 0, width: 1300, height: 110 } })
  // 묻지 않기를 고르고 연결 → 잇는 동안 진행 상황과 [중단] → 클라우드의 최신 내용
  D.delay = 500
  await page.check('.cl-bar-auto')
  await page.click('.banner button.primary')
  await page.waitForSelector('.banner[data-kind="cloud-busy"] .cl-bar-stop')
  ok(/Dropbox · 내 노트\.html에 연결하는 중…/.test(await barText()) && /파일 정보 확인|최신 내용 내려받기/.test(await barText()), 'connect: banner shows progress and the current step', await barText())
  ok(await page.evaluate(() => !!document.querySelector('.banner .cl-spin')), 'connect: spinner shown')
  await page.screenshot({ path: H.tmp('shot-cloud-busy.png'), clip: { x: 0, y: 0, width: 1300, height: 110 } })
  ok(await until(async () => (await status()).cloud === 'dropbox', 10000), 'connect: reconnects to Dropbox after the user says yes')
  D.delay = 0
  ok((await docStr()).includes('MARK-DRAFT'), 'connect: shows the latest cloud content (local copy was stale)')
  eq('connect: banner gone', await bar(), '')
  ok(/최신 내용을 불러왔습니다/.test(await toastText()), 'connect: toast says the latest content was loaded', await toastText())
  ok(await until(() => page.evaluate(() => document.body.classList.contains('editing')), 3000), 'connect: edit mode resumes')
  eq('connect: "connect without asking" remembered on the link', (await ls('offidia:cloud-link:' + homeId)).auto, true)

  // ---- 다시 새로고침: 묻지 않고 잇되, 띠에 진행 상황과 [중단] → 중단하면 이 파일의 내용에 머문다 ----
  D.delay = 1500
  await page.reload()
  await page.waitForFunction(() => !!window.offidia)
  await page.waitForSelector('.banner[data-kind="cloud-busy"] .cl-bar-stop')
  ok(true, 'auto: connects without asking, with progress and a stop button')
  await page.click('.banner .cl-bar-stop')
  eq('stop: banner hidden at once', await bar(), '')
  ok(/다음에 열 때는 연결할지 먼저 묻습니다/.test(await toastText()), 'stop: toast says it will ask next time', await toastText())
  await page.waitForTimeout(1900) // 끊은 요청에 늦게 온 답이 화면을 바꾸지 않는지
  eq('stop: still not connected', (await status()).connected, false)
  ok(!(await docStr()).includes('MARK-DRAFT'), 'stop: page was not replaced by the cloud content')
  eq('stop: auto-connect turned off', (await ls('offidia:cloud-link:' + homeId)).auto, undefined)
  ok(!!(await ls('offidia:cloud-link:' + homeId)), 'stop: link itself kept')
  eq('stop: stays in view mode', await page.evaluate(() => document.body.classList.contains('editing')), false)
  // 문서 메뉴의 "클라우드 / 파일에 연결…"로 다시 잇기(파일에 쓸 수 없는 브라우저는 연결 대화상자의 길 — cloudConnectFlow): 같은 띠와 [중단].
  // 중단하면 받던 요청을 끊고 이 파일의 내용에 머문다
  void ev('void cloudConnectFlow(cloudLink())')
  await page.waitForSelector('.banner[data-kind="cloud-busy"] .cl-bar-stop')
  eq('menu connect: progress in the top banner, no "disconnect and edit" there', await page.evaluate(() => !!document.querySelector('.banner .cl-bar-local')), false)
  await page.click('.banner .cl-bar-stop')
  eq('menu connect stop: banner hidden at once', await bar(), '')
  ok(/클라우드 연결을 중단했습니다/.test(await toastText()), 'menu connect stop: toast', await toastText())
  await page.waitForTimeout(1900)
  eq('menu connect stop: still not connected', (await status()).connected, false)
  ok(!(await docStr()).includes('MARK-DRAFT'), 'menu connect stop: page was not replaced by the cloud content')
  ok(!!(await ls('offidia:cloud-link:' + homeId)), 'menu connect stop: link kept')
  D.delay = 0

  // ---- 이어 둔 파일이 있어도 ✏️ 편집은 묻지 않고 잇지 않는다: 연결 안내에서 고른다(다른 문서를 가져오려고 편집을 켰을 수 있다) ----
  m0 = metaCalls()
  await page.click('.mode-btn')
  await page.waitForSelector('.modal.sc-modal .sc-cloud')
  const linkDlg = await page.evaluate(() => ({ text: document.querySelector('.modal .sc-cloud').textContent, btns: [...document.querySelectorAll('.modal .acts button')].map((b) => b.textContent),
    primary: document.querySelector('.modal .acts button.primary').textContent, focus: document.activeElement.textContent }))
  ok(/Dropbox · 내 노트\.html에 이어져 있습니다/.test(linkDlg.text) && /최신 내용으로 바뀝니다/.test(linkDlg.text), 'edit: dialog names the linked cloud file and what reconnecting does', linkDlg)
  ok(/최신이 아닐 수 있습니다/.test(linkDlg.text), 'edit: dialog says this file\'s own content may be out of date', linkDlg.text)
  eq('edit: choices are cancel, edit without connecting, reconnect (default)', [linkDlg.btns, linkDlg.primary, linkDlg.focus], [['취소', '연결 없이 편집', 'Dropbox에 다시 연결'], 'Dropbox에 다시 연결', 'Dropbox에 다시 연결'])
  await page.screenshot({ path: H.tmp('shot-cloud-edit-choose.png') })
  await page.waitForTimeout(200)
  eq('edit: no request to the cloud while choosing', metaCalls(), m0)
  eq('edit: not connected while choosing', (await status()).connected, false)
  await page.click('.modal .acts button:has-text("취소")')
  eq('edit cancel: stays in view mode', await page.evaluate(() => document.body.classList.contains('editing')), false)
  // 연결 없이 편집: 이 파일의 내용 그대로 편집한다(다른 HTML 가져오기 등). 이어 둔 파일은 기억한 채
  await page.click('.mode-btn')
  await page.click('.modal .acts button:has-text("연결 없이 편집")')
  await page.waitForSelector('body.editing')
  eq('edit without connecting: not connected', (await status()).connected, false)
  ok(!(await docStr()).includes('MARK-DRAFT'), 'edit without connecting: this file\'s own content stays (not replaced by the cloud)')
  eq('edit without connecting: no request to the cloud', metaCalls(), m0)
  ok(!!(await ls('offidia:cloud-link:' + homeId)), 'edit without connecting: link kept for later')
  // 보기 모드로 나갔다가 다시 편집 → 이번에는 다시 연결(기본 단추) → 잇고 편집 모드
  await page.click('.mode-btn')
  await page.waitForFunction(() => !document.body.classList.contains('editing'))
  await page.click('.mode-btn')
  await page.waitForSelector('.modal.sc-modal .sc-cloud')
  await primary()
  ok(await until(async () => (await status()).cloud === 'dropbox', 10000), 'edit → reconnect: connects to the linked file')
  ok((await docStr()).includes('MARK-DRAFT'), 'edit → reconnect: latest cloud content shown')
  ok(await until(() => page.evaluate(() => document.body.classList.contains('editing')), 3000), 'edit → reconnect: edit mode')
  eq('edit → reconnect: auto-connect stays off', (await ls('offidia:cloud-link:' + homeId)).auto, undefined)

  // ---- 그다음 열 때는 다시 묻는다. 묻지 않기를 고르지 않고 연결 ----
  await page.reload()
  await page.waitForFunction(() => !!window.offidia)
  await page.waitForSelector('.banner[data-kind="cloud-ask"]')
  ok(true, 'after stop: asks again on the next open')
  await page.click('.banner button.primary')
  ok(await until(async () => (await status()).cloud === 'dropbox', 10000), 'ask again: connects')
  eq('ask again: auto stays off', (await ls('offidia:cloud-link:' + homeId)).auto, undefined)
  await fast()

  // ---- 연결된 뒤: 문서 메뉴에는 연결 항목이 없고, 상태 표시 드롭다운에 끊기 · 열 때 바로 연결 ----
  await openMore()
  eq('doc menu: no connection items once connected', await page.evaluate(() => [...document.querySelectorAll('.menu .item')].filter((e) => /연결/.test(e.textContent)).map((e) => e.textContent)), [])
  await page.keyboard.press('Escape')
  await openConn()
  eq('status menu: disconnect, auto-connect, save-to-this-file switch and download a copy', await page.evaluate(() => [...document.querySelectorAll('.menu.conn-menu .item .lb')].map((e) => e.firstChild.textContent)), ['클라우드 연결 끊기', '열 때 클라우드에 바로 연결', '이 HTML 파일에도 저장', '사본 다운로드'])
  eq('status menu: no header line', await page.evaluate(() => document.querySelectorAll('.menu.conn-menu .sec').length), 0)
  // 파일에 직접 쓸 수 없는 브라우저(noPicker): 이 HTML 파일에도 저장 스위치는 꺼진 채 누를 수 없고, 왜인지 덧글로 밝힌다
  eq('status menu: save-to-this-file switch is off, disabled, says why', await page.evaluate(() => { const it = [...document.querySelectorAll('.menu.conn-menu .item')].find((e) => e.textContent.includes('이 HTML 파일에도 저장')); return it && [it.getAttribute('role'), it.getAttribute('aria-checked'), it.classList.contains('off'), !!it.querySelector('.tgl:not(.on)'), it.querySelector('small').textContent] }),
    ['menuitemcheckbox', 'false', true, true, 'Chrome · Edge에서만 쓸 수 있습니다'])
  await page.waitForTimeout(400); await page.screenshot({ path: H.tmp('shot-cloud-conn-menu.png'), clip: { x: 800, y: 0, width: 500, height: 220 } })
  const autoItem = await page.evaluate(() => { const it = [...document.querySelectorAll('.menu .item')].find((e) => e.textContent.includes('열 때 클라우드에 바로 연결')); return it && it.getAttribute('aria-checked') })
  eq('menu: auto-connect switch shown, off', autoItem, 'false')
  await page.click('.menu .item:has-text("열 때 클라우드에 바로 연결")')
  eq('menu: toggle turns auto-connect on', (await ls('offidia:cloud-link:' + homeId)).auto, true)
  await openConn()
  eq('menu: switch now on', await page.evaluate(() => { const it = [...document.querySelectorAll('.menu .item')].find((e) => e.textContent.includes('열 때 클라우드에 바로 연결')); return it && [it.getAttribute('aria-checked'), !!it.querySelector('.tgl.on')] }), ['true', true])
  await page.keyboard.press('Escape')

  // ---- 자동 연결이 실패하면(잠시 장애) 띠에 이유와 [다시 시도] ----
  D.down = true
  await page.reload()
  await page.waitForFunction(() => !!window.offidia)
  await page.waitForSelector('.banner[data-kind="cloud-fail"]')
  ok(/Dropbox · 내 노트\.html에 연결하지 못했습니다\. Dropbox가 잠시 응답하지 않습니다/.test(await barText()), 'fail: banner says why', await barText())
  eq('fail: retry button', await page.textContent('.banner button.primary'), '다시 시도')
  await page.screenshot({ path: H.tmp('shot-cloud-fail.png'), clip: { x: 0, y: 0, width: 1300, height: 110 } })
  D.down = false
  await page.click('.banner button.primary')
  ok(await until(async () => (await status()).cloud === 'dropbox', 10000), 'fail: 다시 시도 connects once the cloud is back')
  eq('fail: banner gone after connecting', await bar(), '')

  // ---- 자동 연결인데 로그인이 풀려 있으면: 묻지 않으니 띠에 [로그인…] → 누르면 로그인 뒤 같은 파일에 잇는다 ----
  await page.evaluate(() => localStorage.removeItem('offidia:cloud-auth:dropbox'))
  m0 = metaCalls()
  await page.reload()
  await page.waitForFunction(() => !!window.offidia)
  await page.waitForSelector('.banner[data-kind="cloud-fail"]')
  ok(/다시 로그인해야 합니다/.test(await barText()), 'logged out: banner says a sign-in is needed', await barText())
  eq('logged out: button is 로그인…', await page.textContent('.banner button.primary'), '로그인…')
  eq('logged out: no login dialog until asked', await page.evaluate(() => !!document.querySelector('.modal-back')), false)
  await page.click('.banner button.primary')
  await page.waitForSelector('.modal.cl-modal')
  eq('logged out: dialog preselects Dropbox', await page.inputValue('.cl-provider'), 'dropbox')
  eq('logged out: banner hidden while the dialog leads', await bar(), '')
  await primary()
  await page.waitForSelector('.modal .cl-code-in')
  D.codes.set('CODE-3', new URL(await page.getAttribute('.modal .cl-open', 'href')).searchParams.get('code_challenge'))
  await page.fill('.cl-code-in', 'CODE-3')
  await primary()
  ok(await until(async () => (await status()).cloud === 'dropbox', 10000), 'logged out: signs in and reconnects to the same file')
  eq('logged out: still one file, auto kept', [D.files.size, (await ls('offidia:cloud-link:' + homeId)).auto], [1, true])
  await fast()

  // ---- 연결 끊기(상태 표시 드롭다운) ----
  const editLink = { ...(await ls('offidia:cloud-link:' + homeId)), auto: false }
  await openConn()
  ok(/Dropbox · 내 노트\.html/.test(await page.textContent('.menu .item:has-text("클라우드 연결 끊기")')), 'menu: disconnect item names the file')
  await page.click('.menu .item:has-text("클라우드 연결 끊기")')
  await page.waitForFunction(() => !window.offidia.status().connected)
  ok(/이 HTML 파일에는 클라우드에 저장한 변경이 들어 있지 않으니/.test(await toastText()), 'disconnect: toast says this HTML file lacks the cloud changes', await toastText())
  eq('disconnect: toast offers 저장…', await page.evaluate(() => (document.querySelector('.toast .toast-act') || {}).textContent), '저장…')
  await page.screenshot({ path: H.tmp('shot-cloud-disconnect.png') })
  eq('disconnect: link forgotten', await ls('offidia:cloud-link:' + homeId), null)
  ok(!!(await ls('offidia:cloud-auth:dropbox')), 'disconnect: stays logged in (only the file link is dropped)')
  const reloadLinked = async () => {
    await page.evaluate(([key, link]) => {
      localStorage.setItem(key, JSON.stringify(link))
      localStorage.removeItem(key.replace('cloud-link', 'mode'))
    }, ['offidia:cloud-link:' + homeId, editLink])
    await page.reload()
    await page.waitForSelector('.banner[data-kind="cloud-ask"]')
  }
  // 띠의 "연결 끊고 편집": 이어 둔 클라우드 파일을 잊고 이 파일의 내용을 편집한다(창의 "연결 없이 편집"은 기억한 채 이번에만 — 위에서 확인)
  await reloadLinked()
  m0 = metaCalls()
  await page.click('.banner[data-kind="cloud-ask"] .cl-bar-local')
  await page.waitForSelector('body.editing')
  eq('edit locally: forgets the link without requesting the cloud file', [await ls('offidia:cloud-link:' + homeId), metaCalls()], [null, m0])
  ok(!(await docStr()).includes('MARK-DRAFT'), 'edit locally: keeps the contents of the open HTML')
  ok(/클라우드에 저장한 최신 변경은 들어 있지 않을 수 있습니다/.test(await toastText()), 'edit locally: toast says the latest cloud changes may be missing', await toastText())

  await reloadLinked()
  D.delay = 500
  await page.click('.mode-btn')
  await page.click('.modal .acts .primary')
  await page.waitForFunction(() => document.querySelector('.cl-bar-step')?.textContent.includes('최신 내용 내려받기'))
  await page.click('.banner .cl-bar-local')
  await page.waitForSelector('body.editing')
  await page.waitForTimeout(700)
  eq('edit locally during download: no connection or remembered link', [(await status()).connected, await ls('offidia:cloud-link:' + homeId)], [false, null])
  ok(!(await docStr()).includes('MARK-DRAFT'), 'edit locally during download: late cloud response does not replace the document')
  D.delay = 0
  await addText('MARK-LOCAL-ONLY')
  ok(await until(async () => (await ls('offidia:draft:' + homeId))?.body.includes('MARK-LOCAL-ONLY'), 3000), 'edit locally: changes are kept in a browser draft')
  ok(!f.content.includes('MARK-LOCAL-ONLY'), 'edit locally: changes are not uploaded to the disconnected file')
  ok(!T.errs.length, 'no console errors (Dropbox)', T.errs.slice(0, 6))

  // ================= Google Drive: 기기 코드 · 다른 기기에서 올린 다른 문서 열기 =================
  const G = fakeGoogle()
  const B = await H.open({ kind: 'empty+hook', name: 'g.html', edit: true, ignore: IGNORE })
  const gp = B.page
  await B.ctx.route(/^https:\/\/(oauth2|www)\.googleapis\.com\//, G.handle)
  const gev = (s) => gp.evaluate((x) => window.__ev(x), s)
  const gls = (k) => gp.evaluate((x) => JSON.parse(localStorage.getItem(x) || 'null'), k)
  const gdoc = () => gp.evaluate(() => JSON.stringify(window.offidia.doc()))
  const gadd = (t) => gp.evaluate((x) => { const d = window.offidia.doc(); const p = d.pages.find((q) => q.id === d.home); p.blocks.unshift({ id: 'm-' + Math.random().toString(36).slice(2, 8), type: 'p', html: x }); return window.offidia.loadDoc(d) }, t)
  await gev('Object.assign(CLOUD_PACE, { write: 120, max: 500, again: 120, retry: 300, poll: 250 })')
  const gHome = await gp.evaluate(() => window.offidia.doc().docId)
  // 다른 기기가 올려 둔 "다른 문서"
  const seedDoc = await gp.evaluate(() => { const d = window.offidia.doc(); d.docId = 'drive-doc-1'; d.title = 'Drive 문서'; d.pages.find((p) => p.id === d.home).blocks.unshift({ id: 'seed-1', type: 'p', html: 'MARK-DRIVE-SEED' }); return d })
  const gf = G.put('Drive 문서.html', withDoc(H.targetHtml({ empty: true }), seedDoc))

  await gp.click('.ws-name'); await gp.waitForSelector('.menu')
  await gp.click('.menu .item:has-text("클라우드 / 파일 / WebDAV에 연결")')
  await gp.click('.menu .item:has-text("클라우드 / 파일에 연결")')
  await gp.waitForSelector('.modal')
  if (!(await gp.$('.modal.cl-modal'))) await gp.click('.modal .acts button:has-text("클라우드…")')
  await gp.waitForSelector('.modal.cl-modal')
  await gp.selectOption('.cl-provider', 'gdrive')
  const gKey = (k) => '.cl-prov[data-provider="gdrive"] .cl-key[data-key="' + k + '"]'
  // 앱 키가 틀리면 연결 화면을 원인과 함께 다시 연다 — 1) 유형이 웹 애플리케이션인 클라이언트
  await gp.fill(gKey('clientId'), GID_WEB)
  await gp.fill(gKey('clientSecret'), GSECRET)
  await gp.click('.modal .acts button.primary')
  await gp.waitForSelector('.modal.cl-modal .cl-keyerr')
  const kerr1 = await gp.evaluate(() => { const pane = document.querySelector('.cl-prov[data-provider="gdrive"]'); return { sel: document.querySelector('.cl-provider').value, shown: !pane.hidden, text: pane.querySelector('.cl-keyerr').textContent, open: pane.querySelector('details.cl-app').open, need: pane.querySelector('.cl-need').textContent, id: pane.querySelector('.cl-key[data-key="clientId"]').value, focus: document.activeElement && document.activeElement.dataset.key } })
  ok(kerr1.sel === 'gdrive' && kerr1.shown && kerr1.open && kerr1.need === '고쳐야 함' && kerr1.id === GID_WEB && kerr1.focus === 'clientId', 'google wrong client type: dialog reopens on Google with the app details open', kerr1)
  ok(/TV 및 입력 제한 기기/.test(kerr1.text) && /새로 만들/.test(kerr1.text) && !/Invalid client type/.test(kerr1.text), 'google wrong client type: says which type to create, not the raw error', kerr1.text)
  ok(!(await gls('offidia:cloud-auth:gdrive')), 'google wrong client type: not logged in')
  await gp.waitForTimeout(300); await gp.screenshot({ path: H.tmp('shot-cloud-google-type.png') })
  // 2) 없는 클라이언트 ID
  await gp.fill(gKey('clientId'), 'nope.apps.googleusercontent.com')
  await gp.click('.modal .acts button.primary')
  ok(await until(async () => /찾지 못했습니다/.test(await gp.evaluate(() => (document.querySelector('.modal .cl-keyerr') || {}).textContent || ''))), 'google unknown client id: says the id was not found')
  // 3) ID는 맞는데 보안 비밀이 다른 클라이언트의 것: 코드 창이 뜬 뒤 대기 단계에서 거절된다
  await gp.fill(gKey('clientId'), GID)
  await gp.fill(gKey('clientSecret'), 'GOCSPX-wrong')
  await gp.click('.modal .acts button.primary')
  await gp.waitForSelector('.modal .cl-usercode')
  ok(await until(async () => /보안 비밀/.test(await gp.evaluate(() => (document.querySelector('.modal.cl-modal .cl-keyerr') || {}).textContent || '')), 8000), 'google wrong secret: code window closes and the dialog asks for the secret again')
  eq('google wrong secret: no code window left behind', await gp.evaluate(() => document.querySelectorAll('.modal').length), 1)
  // 4) 맞는 값이면 그대로 이어서 로그인
  await gp.fill(gKey('clientSecret'), GSECRET)
  await gp.click('.modal .acts button.primary')
  await gp.waitForSelector('.modal .cl-usercode')
  eq('google: device code shown with the verification link', [await gp.textContent('.cl-usercode'), await gp.getAttribute('.modal .cl-open', 'href')], ['ABCD-EFGH', 'https://www.google.com/device'])
  await gp.waitForTimeout(400); await gp.screenshot({ path: H.tmp('shot-cloud-google-code.png') })
  // 허용을 기다리다(authorization_pending) 허용되면 창이 저절로 닫히고 파일 목록으로
  await gp.waitForSelector('.modal .cl-files', { timeout: 10000 })
  ok(G.polls >= 2, 'google: polled the token endpoint until approved', G.polls)
  const devReq = new URLSearchParams(G.log.find((l) => l.path === '/device/code').body)
  eq('google: asks only for drive.file', devReq.get('scope'), 'https://www.googleapis.com/auth/drive.file')
  const gAuth = await gls('offidia:cloud-auth:gdrive')
  ok(gAuth && /^g-ref-/.test(gAuth.refresh) && gAuth.account === 'me@gmail.com', 'google: tokens and account kept', gAuth)
  eq('google: file list shows the file made on another device', await gp.evaluate(() => [...document.querySelectorAll('.cl-file .cl-fname')].map((e) => e.textContent)), ['새 파일로 올리기', 'Drive 문서.html'])
  await gp.click('.cl-file:has-text("Drive 문서.html")')
  await gp.click('.modal .acts button.primary')
  await gp.waitForSelector('.modal h2:has-text("다른 문서가 들어 있는 파일입니다")')
  eq('google: other document — file side tagged, no page diff', await gp.evaluate(() => [document.querySelector('.modal .sc-side[data-side="file"] .sc-tag').textContent, !!document.querySelector('.modal .sc-diff')]), ['다른 문서', false])
  await gp.click('.modal .sc-side[data-side="file"] .sc-choose')
  await gp.waitForFunction(() => window.offidia.status().cloud === 'gdrive')
  eq('google: opened the other document', await gp.evaluate(() => [window.offidia.doc().docId, window.offidia.doc().title]), ['drive-doc-1', 'Drive 문서'])
  ok((await gdoc()).includes('MARK-DRIVE-SEED'), 'google: its content is shown')
  eq('google: link kept under this HTML file\'s own start id', (await gls('offidia:cloud-link:' + gHome) || {}).id, gf.id)

  // 편집 → 쓰기 직전 버전 확인 + media 업로드
  await gadd('MARK-G1')
  ok(await until(() => gf.content.includes('MARK-G1')), 'google: edit uploaded')
  const lastPatch = G.log.map((l, i) => [l, i]).filter(([l]) => l.m === 'PATCH').pop()
  const before = G.log.slice(0, lastPatch[1]).reverse().find((l) => l.path === '/drive/v3/files/' + gf.id)
  ok(lastPatch && /uploadType=media/.test(lastPatch[0].q) && before && /fields=/.test(before.q), 'google: version checked right before a media upload', lastPatch && lastPatch[0].q)
  // 다른 기기의 수정 → 반영
  G.change(gf, gf.content.replace('MARK-G1', 'MARK-G-REMOTE'))
  ok(await until(async () => (await gdoc()).includes('MARK-G-REMOTE')), 'google: remote change appears here')
  // 충돌: 쓰기 직전 확인에서 버전이 다르다 → 띠 → 파일 내용 불러오기
  await gev('clearInterval(F.poll)') // 감시를 멈춰 쓰기 직전 확인에서만 알아채게
  G.change(gf, gf.content.replace('MARK-G-REMOTE', 'MARK-G-OTHER'))
  await gadd('MARK-G-MINE')
  await gp.waitForSelector('.banner:not([hidden]) button:has-text("파일 내용 불러오기")')
  ok(/Google Drive · Drive 문서\.html/.test(await gp.textContent('.banner')), 'google conflict: banner names the Drive file', await gp.textContent('.banner'))
  ok(!gf.content.includes('MARK-G-MINE'), 'google conflict: not overwritten')
  await gp.click('.banner button:has-text("파일 내용 불러오기")')
  ok(await until(async () => { const s = await gdoc(); return s.includes('MARK-G-OTHER') && !s.includes('MARK-G-MINE') }), 'google conflict: 파일 내용 불러오기 shows the other device\'s version')
  await gev('startPolling()')

  // 새로고침: 이 파일(g.html)의 문서는 시작 문서다. 띠에서 묻고, 연결하면 이어 둔 Drive 문서를 불러온다
  await gp.reload()
  await gp.waitForFunction(() => !!window.offidia)
  await gp.waitForSelector('.banner[data-kind="cloud-ask"]')
  eq('google reload: asks first, start document still shown', await gp.evaluate(() => window.offidia.doc().docId), gHome)
  await gp.click('.banner button.primary')
  ok(await until(async () => (await gp.evaluate(() => window.offidia.status().cloud)) === 'gdrive', 10000), 'google reload: reconnects after the user says yes')
  eq('google reload: the linked Drive document is loaded', await gp.evaluate(() => window.offidia.doc().docId), 'drive-doc-1')
  ok((await gdoc()).includes('MARK-G-OTHER'), 'google reload: latest Drive content')
  eq('google reload: no dialog', await gp.evaluate(() => !!document.querySelector('.modal-back')), false)
  // 5MB가 넘는 파일(그림이 든 문서 등): 한 번에 올리지 않고 이어 올리기(resumable)로
  await gev('Object.assign(CLOUD_PACE, { write: 120, max: 500, again: 120, retry: 300, poll: 250 })')
  await gp.evaluate(() => { const d = window.offidia.doc(); d.pages.push({ id: 'big-page', title: 'BIG', icon: '', parent: null, blocks: [{ id: 'big-1', type: 'p', html: 'MARK-BIG ' + 'x'.repeat(5400000) }] }); return window.offidia.loadDoc(d) })
  ok(await until(() => gf.content.includes('MARK-BIG'), 20000), 'google: a file over 5MB is saved')
  const resum = G.log.filter((l) => /uploadType=resumable/.test(l.q))
  ok(resum.some((l) => l.m === 'PATCH' && !/upload_id/.test(l.q)) && resum.some((l) => l.m === 'PUT' && /upload_id=/.test(l.q) && !l.auth), 'google: over 5MB uses resumable upload (session, then PUT without the token)', resum.map((l) => l.m + ' ' + l.q))
  ok(!G.log.some((l) => l.m === 'PATCH' && /uploadType=media/.test(l.q) && l.at > resum[0].at), 'google: no simple upload for the big file')
  ok(!B.errs.length, 'no console errors (Google)', B.errs.slice(0, 6))

  // ================= 파일에 직접 쓸 수 있는 브라우저: 연결 안내에 "클라우드…" =================
  const C = await H.chromium.launch()
  const cctx = await C.newContext({ viewport: { width: 1300, height: 900 } })
  const cp = await cctx.newPage()
  await cp.goto(H.url(H.copy('fsa.html', 'empty')))
  await cp.waitForFunction(() => !!window.offidia)
  if (await cp.evaluate(() => typeof window.showOpenFilePicker === 'function')) {
    await cp.click('.mode-btn')
    await cp.waitForSelector('.modal .acts button:has-text("클라우드")')
    await cp.click('.modal .acts button:has-text("클라우드")')
    await cp.waitForSelector('.modal.cl-modal')
    ok(true, 'fsa: connect dialog offers 클라우드… which opens the cloud dialog')
    await cp.keyboard.press('Escape')
    // 이 파일이 클라우드 파일에 이어져 있으면: 같은 연결 안내가 그 파일을 밝히고 "다시 연결"이 기본, 파일 선택 · 연결 없이 편집도 고를 수 있다
    await cp.waitForFunction(() => !document.querySelector('.modal'))
    await cp.evaluate(() => { localStorage.setItem('offidia:cloud-link:' + window.offidia.doc().docId, JSON.stringify({ p: 'dropbox', id: 'id:x', name: '내 노트.html' })) })
    let cloudCalls = 0
    await cctx.route(/^https:\/\/(api|content)\.dropboxapi\.com\//, (r) => { cloudCalls++; return r.abort() })
    await cp.click('.mode-btn')
    await cp.waitForSelector('.modal.sc-modal .sc-cloud')
    const fd = await cp.evaluate(() => ({ title: document.querySelector('.modal h2').textContent, note: document.querySelector('.modal .sc-cloud').textContent, lines: [...document.querySelector('.modal .sc-form').children].filter((e) => !e.classList.contains('sc-import')).length, imp: !!document.querySelector('.modal .sc-form .sc-import .sc-link'),
      btns: [...document.querySelectorAll('.modal .acts button')].map((b) => b.textContent), primary: document.querySelector('.modal .acts button.primary').textContent }))
    ok(fd.title === '이 파일에 실시간 저장' && fd.lines === 1 && fd.imp && /Dropbox · 내 노트\.html에 이어져 있습니다/.test(fd.note), 'fsa linked: the usual connect dialog, one line naming the linked cloud file', fd)
    eq('fsa linked: reconnect is the default, file pick and edit without connecting stay', [fd.btns, fd.primary], [['취소', '연결 없이 편집', '파일 선택…', 'Dropbox에 다시 연결'], 'Dropbox에 다시 연결'])
    await cp.click('.modal .acts button:has-text("연결 없이 편집")')
    await cp.waitForSelector('body.editing')
    eq('fsa linked: edit without connecting — no cloud request, not connected', [cloudCalls, await cp.evaluate(() => window.offidia.status().connected)], [0, false])
  } else ok(true, 'fsa: (skipped: this Chromium has no showOpenFilePicker)')

  await H.closeAll(); process.exit(H.fails() ? 1 : 0)
})()
