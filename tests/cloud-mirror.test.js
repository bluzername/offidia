// 클라우드에 연결된 동안 이 HTML 파일에도 함께 저장(cloud-mirror.js). 클라우드는 가짜 Dropbox, 이 HTML 파일은 디스크의 사본에
// 읽고 쓰는 가짜 파일 핸들(선택 창 대신)로 흉내 낸다. 사본에 실제로 쓰므로 새로고침하면 이 파일에 쓴 내용으로 열린다.
// 확인하는 것:
// - 연결 대화상자의 "이 HTML 파일에도 함께 저장" 체크(켜면 경고가 감춰진다) → 연결 뒤 이 파일을 골라 함께 저장
// - 편집이 클라우드와 이 파일에 함께 저장된다(앱 코드는 그대로) · 상태 표시 · Ctrl+S 알림
// - 오프라인이면 이 파일에만 쓰고 "앞서 있음"을 남긴다 → 다시 열어 이을 때 클라우드 내용으로 말없이 바꾸지 않고 묻는다
// - 저절로 다시 이으면 권한을 알림의 [허용…]에서 묻는다 · 그 전까지 상태 표시에 "이 파일 저장 멈춤"
// - 다른 곳에서 이 파일을 고쳤으면 덮어쓰지 않고 멈춘다 → [덮어쓰기]
// - 연결 메뉴에서 끄고 켜기 · 클라우드 연결을 끊으면 이 파일에 이어 계속 저장
// - WebDAV 주소로 이을 때도 같은 체크(대화상자 맨 아래, 단추 바로 위) → 서버와 이 파일에 함께 · 오프라인 · 메뉴 · 끊으면 이 파일에
const H = require('./lib/harness'), { ok, eq } = H
const fs = require('fs'), crypto = require('crypto')
const APP_KEY = 'dbx-app-key-mirror'
const IGNORE = /ERR_NAME_NOT_RESOLVED|ERR_INTERNET_DISCONNECTED|ERR_FILE_NOT_FOUND|status of (400|401|404|409|503)/
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type, dropbox-api-arg',
  'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-expose-headers': 'dropbox-api-result' }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms = 8000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await sleep(40) } return false }
const asciiJson = (o) => JSON.stringify(o).replace(/[\u007f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
const send = (route, status, body, extra = {}) => route.fulfill({ status, headers: { ...CORS, 'content-type': typeof body === 'string' ? 'application/octet-stream' : 'application/json', ...extra },
  body: typeof body === 'string' ? body : JSON.stringify(body) })
const DOC_OPEN = 'id="offidia-doc">'
function docBlock(html) { const i = html.indexOf(DOC_OPEN); if (i < 0) return null; const a = i + DOC_OPEN.length; return html.slice(a, html.indexOf('</script>', a)).trim() }

// ---- 가짜 Dropbox(cloud-sync.test.js의 것을 줄였다: 로그인은 토큰을 미리 넣어 건너뛴다) ----
function fakeDropbox() {
  const D = { files: new Map(), seq: 1, access: new Set(['dbx-acc-0']), down: false, log: [] }
  const rev = () => (D.seq++).toString(16).padStart(9, '0')
  const meta = (f) => ({ '.tag': 'file', id: f.id, name: f.name, path_lower: '/' + f.name.toLowerCase(), path_display: '/' + f.name, rev: f.rev,
    size: Buffer.byteLength(f.content), server_modified: new Date(f.mtime).toISOString().replace(/\.\d+Z$/, 'Z') })
  D.put = (name, content) => { const f = { id: 'id:' + crypto.randomBytes(6).toString('hex'), name, content, rev: rev(), mtime: Date.now() }; D.files.set(f.id, f); return f }
  const find = (p) => D.files.get(p) || [...D.files.values()].find((f) => '/' + f.name.toLowerCase() === String(p).toLowerCase())
  const notFound = { error_summary: 'path/not_found/..', error: { '.tag': 'path', path: { '.tag': 'not_found' } } }
  D.handle = async (route) => {
    const req = route.request(), url = new URL(req.url())
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS })
    const hdr = req.headers(), auth = (hdr.authorization || '').replace(/^Bearer /, ''), path = url.pathname
    D.log.push(path)
    if (D.down) return send(route, 503, 'service unavailable')
    if (!D.access.has(auth)) return send(route, 401, { error_summary: 'expired_access_token/..', error: { '.tag': 'expired_access_token' } })
    const json = () => { try { return JSON.parse(req.postData() || 'null') } catch { return null } }
    if (path === '/2/files/list_folder') return send(route, 200, { entries: [...D.files.values()].map(meta), cursor: 'c1', has_more: false })
    if (path === '/2/files/get_metadata') { const f = find((json() || {}).path); return f ? send(route, 200, meta(f)) : send(route, 409, notFound) }
    if (path === '/2/files/download') {
      const f = find(JSON.parse(hdr['dropbox-api-arg']).path)
      return f ? send(route, 200, f.content, { 'dropbox-api-result': asciiJson(meta(f)) }) : send(route, 409, notFound)
    }
    if (path === '/2/files/upload') {
      const arg = JSON.parse(hdr['dropbox-api-arg']), body = req.postDataBuffer().toString('utf8'), mode = arg.mode['.tag']
      if (mode === 'add') return send(route, 200, meta(D.put(arg.path.replace(/^\//, ''), body)))
      const f = find(arg.path)
      if (mode === 'update' && (!f || f.rev !== arg.mode.update)) return send(route, 409, { error_summary: 'path/conflict/file/..', error: { '.tag': 'path', reason: { '.tag': 'conflict', conflict: { '.tag': 'file' } } } })
      f.content = body; f.rev = rev(); f.mtime = Date.now()
      return send(route, 200, meta(f))
    }
    return send(route, 404, { error_summary: 'unknown endpoint' })
  }
  return D
}

// ---- 이 HTML 파일: 선택 창 대신 디스크의 사본을 읽고 쓰는 가짜 핸들 ----
// window.__pickOK가 참일 때만 고른 것으로 돌려준다(아니면 취소). 고를 때마다 __pickCalls를 센다
const FAKE_PICKER = () => {
  window.__pickCalls = 0
  window.__pickOK = false
  const name = decodeURIComponent(location.pathname.split('/').pop())
  const handle = { kind: 'file', name,
    queryPermission: async () => 'granted', requestPermission: async () => 'granted', isSameEntry: async () => false,
    getFile: async () => { const r = await window.__localRead(); return new File([r.text], name, { lastModified: r.mtime }) },
    createWritable: async () => {
      const parts = []
      return { write: async (d) => { parts.push(typeof d === 'string' ? d : await d.text()) }, close: async () => { await window.__localWrite(parts.join('')) }, abort: async () => {} }
    } }
  window.showOpenFilePicker = async () => {
    window.__pickCalls++
    if (!window.__pickOK) { const e = new Error('The user aborted a request.'); e.name = 'AbortError'; throw e }
    return [handle]
  }
}

;(async () => {
  const file = H.copy('mirror.html', 'empty+hook')
  const shellHead = fs.readFileSync(file, 'utf8').slice(0, 2000) // 앱 코드(셸)는 바이트 그대로 남아야 한다
  let mtime = 1000, writes = 0, failNext = 0
  const local = () => fs.readFileSync(file, 'utf8')
  const externalWrite = (text) => { fs.writeFileSync(file, text); mtime += 1000 }
  const D = fakeDropbox()
  const br = await H.chromium.launch()
  const ctx = await br.newContext({ viewport: { width: 1300, height: 900 } })
  await ctx.exposeBinding('__localRead', () => ({ text: local(), mtime }))
  await ctx.exposeBinding('__localWrite', (src, text) => {
    if (failNext) { failNext--; throw new Error('EBUSY: file is locked by another program') } // 다른 프로그램이 파일을 잡고 있는 것처럼
    fs.writeFileSync(file, text); mtime += 1000; writes++
  })
  await ctx.addInitScript(FAKE_PICKER)
  await ctx.route(/^https:\/\/(api|content)\.dropboxapi\.com\//, D.handle)
  const page = await ctx.newPage(); page.setDefaultTimeout(8000)
  const errs = H.watchErrors(page, { ignore: IGNORE })
  await page.goto(H.url(file)); await page.waitForFunction(() => !!window.offidia)
  const ev = (s) => page.evaluate((x) => window.__ev(x), s)
  const status = () => page.evaluate(() => window.offidia.status())
  const ls = (k) => page.evaluate((x) => JSON.parse(localStorage.getItem(x) || 'null'), k)
  const docStr = () => page.evaluate(() => JSON.stringify(window.offidia.doc()))
  const addText = (t) => page.evaluate((x) => { const d = window.offidia.doc(); const p = d.pages.find((q) => q.id === d.home); p.blocks.unshift({ id: 'm-' + Math.random().toString(36).slice(2, 8), type: 'p', html: x }); return window.offidia.loadDoc(d) }, t)
  const toastText = () => page.evaluate(() => (document.querySelector('.toast:not([hidden])') || {}).textContent || '')
  const primary = () => page.click('.modal .acts button.primary')
  const pick = (v = true) => page.evaluate((x) => { window.__pickOK = x }, v)
  const statusText = () => page.textContent('.status')
  // 연결 대화상자의 "이 HTML 파일에도 함께 저장" 줄: 보이는지 · 단추 줄 바로 앞인지(스크롤되는 폼 밖) · 화면에서 단추 바로 위에 보이는지
  const mirrorRowAt = () => page.evaluate(() => {
    const r = document.querySelector('.modal .cl-mirror'), acts = document.querySelector('.modal .acts')
    if (!r) return null
    const gap = acts.getBoundingClientRect().top - r.getBoundingClientRect().bottom
    return { shown: !r.hidden, last: acts.previousElementSibling === r && !r.closest('.cl-form'), aboveButtons: gap >= 0 && gap < 40 }
  })
  const reload = async () => { await ev('S.reloading = true'); await page.reload(); await page.waitForFunction(() => !!window.offidia) }
  const openConn = async () => { await page.click('.status'); await page.waitForSelector('.menu.conn-menu') }
  const menuItems = () => page.evaluate(() => [...document.querySelectorAll('.menu.conn-menu .sec, .menu.conn-menu .item')].map((e) => (e.classList.contains('sec') ? '# ' + e.textContent : e.querySelector('.lb').firstChild.textContent + (e.getAttribute('aria-checked') === 'true' ? ' ✓' : ''))))
  const homeId = await page.evaluate(() => window.offidia.doc().docId)
  const linkKey = 'offidia:cloud-link:' + homeId
  await page.evaluate((k) => {
    localStorage.setItem('offidia:cloud-apps', JSON.stringify({ dropbox: { appKey: k } }))
    localStorage.setItem('offidia:cloud-auth:dropbox', JSON.stringify({ refresh: 'dbx-ref-0', access: 'dbx-acc-0', exp: Date.now() + 36e5, account: 'me@example.com' }))
  }, APP_KEY)
  await ev('Object.assign(CLOUD_PACE, { write: 120, max: 500, again: 120, retry: 300, poll: 250 })')
  // 편집으로 들어가면 연결 안내가 뜬다(파일에 쓸 수 있는 브라우저): 기다리지 않고 "연결 없이 편집"을 누른다
  await page.evaluate(() => { void window.offidia.setMode('edit') })
  await page.click('.modal .acts button:has-text("연결 없이 편집")')
  await page.waitForSelector('body.editing')

  // ---- 연결 대화상자: "이 HTML 파일에도 함께 저장" 체크 ----
  void ev('void cloudConnectFlow(null)')
  await page.waitForSelector('.modal.cl-modal')
  const row = await page.evaluate(() => { const r = document.querySelector('.modal .cl-mirror'); return r && { text: r.textContent, checked: r.querySelector('input').checked, warn: !document.querySelector('.modal .cl-local').hidden } })
  ok(row && /이 HTML 파일에도 함께 저장/.test(row.text) && /mirror\.html/.test(row.text), 'dialog: offers saving to this HTML file too, naming it', row)
  eq('dialog: off by default, warning shown', row && [row.checked, row.warn], [false, true])
  eq('dialog: the row sits at the bottom, right above the buttons (not above the dropdown)', await mirrorRowAt(), { shown: true, last: true, aboveButtons: true })
  await page.click('.modal .cl-mirror input')
  eq('dialog: checking it hides the "not saved to this HTML file" warning', await page.evaluate(() => document.querySelector('.modal .cl-local').hidden), true)
  await page.waitForTimeout(300); await page.screenshot({ path: H.tmp('shot-mirror-dialog.png') })
  await primary()
  await page.waitForSelector('.modal .cl-files')
  await primary() // 새 파일로 올리기
  // 연결 뒤 이 파일을 고르게 한다(올리는 동안 클릭 제스처가 끝났을 수 있어 단추로 연다)
  await page.waitForSelector('.modal h2:text-is("이 HTML 파일에도 저장")')
  ok(/mirror\.html/.test(await page.textContent('.modal')), 'enable: asks to choose this file, naming it', await page.textContent('.modal'))
  await pick()
  await primary()
  ok(await until(async () => (await status()).mirror.on), 'enable: saving to this file is on')
  const f = [...D.files.values()][0]
  eq('enable: connected to the new Dropbox file', [(await status()).cloud, D.files.size], ['dropbox', 1])
  ok(/클라우드와 이 HTML 파일에 함께 저장됩니다/.test(await toastText()), 'enable: toast says edits go to both', await toastText())
  eq('enable: remembered on the link (mirror)', (await ls(linkKey)).mirror, true)
  eq('enable: remembered as the dialog default', await ls('offidia:cloud-mirror'), true)
  ok(/\+ 이 파일/.test(await statusText()), 'status: shows "+ 이 파일"', await statusText())
  ok(/이 HTML 파일에 실시간으로 저장됩니다/.test(await page.getAttribute('.status', 'title')), 'status: tooltip says this HTML file is saved too', await page.getAttribute('.status', 'title'))
  await page.screenshot({ path: H.tmp('shot-mirror-status.png'), clip: { x: 0, y: 0, width: 1300, height: 60 } })

  // ---- 편집 → 클라우드와 이 파일에 함께 ----
  await addText('MARK-A')
  ok(await until(() => f.content.includes('MARK-A') && local().includes('MARK-A')), 'edit: saved to Dropbox and to this HTML file')
  ok(local().startsWith(shellHead), 'edit: this file keeps its own app code byte for byte')
  eq('edit: this file holds the same document as the cloud', JSON.parse(docBlock(local())).pages.length, JSON.parse(docBlock(f.content)).pages.length)
  await page.keyboard.press('Control+s')
  ok(await until(async () => /Dropbox · .*과\(와\) 이 HTML 파일에 저장했습니다/.test(await toastText()), 3000), 'ctrl+s: toast names the cloud file and this HTML file', await toastText())
  eq('edit: not ahead of the cloud', (await ls(linkKey)).ahead, undefined)

  // ---- 연결 메뉴: 머리와 켜고 끄기 ----
  await openConn()
  const items = await menuItems()
  eq('menu: no header, switches for auto-connect (off) and this file (on), then download', items, ['클라우드 연결 끊기', '열 때 클라우드에 바로 연결', '이 HTML 파일에도 저장 ✓', '사본 다운로드'])
  eq('menu: this-file switch drawn on', await page.evaluate(() => { const it = [...document.querySelectorAll('.menu.conn-menu .item')].find((e) => e.textContent.includes('이 HTML 파일에도 저장')); return it && [it.getAttribute('role'), !!it.querySelector('.tgl.on'), !it.classList.contains('off')] }), ['menuitemcheckbox', true, true])
  await page.waitForTimeout(400); await page.screenshot({ path: H.tmp('shot-mirror-menu.png'), clip: { x: 700, y: 0, width: 600, height: 300 } })
  await page.click('.menu.conn-menu .item:has-text("이 HTML 파일에도 저장")')
  ok(/이 HTML 파일에는 저장하지 않습니다/.test(await toastText()), 'menu off: toast', await toastText())
  eq('menu off: not saving, link forgets it', [(await status()).mirror.on, (await ls(linkKey)).mirror], [false, undefined])
  await addText('MARK-OFF')
  ok(await until(() => f.content.includes('MARK-OFF')), 'menu off: still saved to the cloud')
  await sleep(600)
  ok(!local().includes('MARK-OFF'), 'menu off: not written to this file')
  ok(!/이 파일/.test(await statusText()), 'menu off: status shows the cloud only', await statusText())
  const picks = await page.evaluate(() => window.__pickCalls)
  await openConn()
  await page.click('.menu.conn-menu .item:has-text("이 HTML 파일에도 저장")')
  ok(await until(async () => (await status()).mirror.on && local().includes('MARK-OFF')), 'menu on: back on and catches up with the screen')
  eq('menu on: reuses the file chosen before (no picker)', await page.evaluate(() => window.__pickCalls), picks)

  // ---- 잠깐 쓰지 못함(파일이 잡혀 있다): 알리고, 상태 표시에 멈춤, 잠시 뒤 다시 써서 따라잡는다 ----
  failNext = 1
  await addText('MARK-RETRY')
  ok(await until(async () => /이 HTML 파일에 저장하지 못했습니다. 잠시 뒤 다시 시도합니다/.test(await toastText()), 3000), 'busy file: toast says it will retry', await toastText())
  ok(/이 파일 저장 멈춤/.test(await statusText()), 'busy file: status shows saving to this file is paused', await statusText())
  ok(await until(() => local().includes('MARK-RETRY'), 8000), 'busy file: written once the file is free')
  ok(await until(async () => /\+ 이 파일/.test(await statusText()), 3000), 'busy file: status back to "+ 이 파일"', await statusText())

  // ---- 오프라인: 이 파일에만 쓰고 "앞서 있음"을 남긴다 ----
  D.down = true
  await addText('MARK-OFFLINE')
  ok(await until(() => local().includes('MARK-OFFLINE')), 'offline: still saved to this HTML file')
  ok(!f.content.includes('MARK-OFFLINE'), 'offline: not in the cloud')
  ok(await until(async () => (await ls(linkKey)).ahead === true, 3000), 'offline: link marks this file as ahead of the cloud')

  // ---- 다시 열기: 이 파일의 내용(앞선 내용)으로 열리고, 이을 때 클라우드 내용으로 말없이 바꾸지 않는다 ----
  await reload()
  await page.waitForSelector('.banner[data-kind="cloud-ask"]')
  ok((await docStr()).includes('MARK-OFFLINE'), 'reopen: this file opens with what was saved to it')
  ok(/이 파일에도 함께 저장합니다/.test(await page.textContent('.banner')), 'reopen: banner says this file is saved too', await page.textContent('.banner'))
  D.down = false
  await ev('Object.assign(CLOUD_PACE, { write: 120, max: 500, again: 120, retry: 300, poll: 250 })')
  await page.click('.banner button.primary')
  await page.waitForSelector('.modal h2:has-text("파일과 화면의 내용이 다릅니다")')
  eq('reopen: asks which side to keep, screen marked as having unsaved changes', await page.evaluate(() => [...document.querySelectorAll('.modal .sc-side')].map((e) => [e.dataset.side, e.querySelector('.sc-tag').textContent])),
    [['file', '이 화면을 연 뒤 바뀜'], ['screen', '저장 안 된 변경 있음']])
  await page.click('.modal .sc-choose[data-pick="overwrite"]') // 화면 카드의 "지금 화면 내용 남기기"
  ok(await until(() => f.content.includes('MARK-OFFLINE')), 'reopen: this file\'s newer content uploaded to the cloud')
  // 이 파일의 핸들은 이 브라우저에 남지 않았다(가짜 핸들): 사용자가 고른 연결이라 바로 고르게 한다
  await page.waitForSelector('.modal h2:text-is("이 HTML 파일에도 저장")')
  await pick()
  await primary()
  ok(await until(async () => (await status()).mirror.on), 'reopen: saving to this file is back on')
  ok(await until(async () => (await ls(linkKey)).ahead === undefined, 3000), 'reopen: no longer ahead once the cloud has it')

  // ---- 저절로 다시 잇기: 권한은 알림의 [허용…]에서 ----
  await page.evaluate((k) => { const l = JSON.parse(localStorage.getItem(k)); l.auto = true; localStorage.setItem(k, JSON.stringify(l)) }, linkKey)
  await reload()
  ok(await until(async () => (await status()).cloud === 'dropbox', 10000), 'auto: reconnects to Dropbox without asking')
  ok(await until(async () => /쓰기 권한을 허용하세요/.test(await toastText()), 3000), 'auto: toast asks to allow writing to this file', await toastText())
  eq('auto: no modal before the user clicks', await page.evaluate(() => !!document.querySelector('.modal-back')), false)
  eq('auto: waiting for permission', (await status()).mirror, { on: false, stop: 'need', rev: -1 })
  ok(/이 파일 저장 멈춤/.test(await statusText()), 'auto: status says saving to this file is paused', await statusText())
  await page.screenshot({ path: H.tmp('shot-mirror-need.png') })
  await page.click('.toast .toast-act')
  await page.waitForSelector('.modal h2:text-is("이 HTML 파일에도 저장")')
  await pick() // 새로 연 페이지: 가짜 선택 창도 다시 허락한다
  await primary()
  ok(await until(async () => (await status()).mirror.on), 'auto: on after the user allows it')
  await ev('Object.assign(CLOUD_PACE, { write: 120, max: 500, again: 120, retry: 300, poll: 250 })')

  // ---- 다른 곳에서 이 파일을 고쳤다: 덮어쓰지 않고 멈춘다 → [덮어쓰기] ----
  const ext = local().replace('MARK-OFFLINE', 'MARK-EXTERNAL')
  externalWrite(ext)
  await addText('MARK-AFTER-EXT')
  ok(await until(async () => (await status()).mirror.stop === 'changed'), 'external: saving to this file stops')
  ok(/다른 곳에서 바뀌어/.test(await toastText()), 'external: toast says it changed elsewhere', await toastText())
  ok(local().includes('MARK-EXTERNAL') && !local().includes('MARK-AFTER-EXT'), 'external: the other change was not overwritten')
  ok(await until(() => f.content.includes('MARK-AFTER-EXT')), 'external: the cloud still gets the edit')
  await openConn()
  ok((await menuItems()).includes('이 HTML 파일에 다시 저장 시작'), 'external: menu offers to resume', await menuItems())
  await page.keyboard.press('Escape')
  await page.click('.toast .toast-act')
  ok(await until(() => local().includes('MARK-AFTER-EXT') && !local().includes('MARK-EXTERNAL')), 'external: [덮어쓰기] writes the screen to this file')
  eq('external: back on', (await status()).mirror.on, true)

  // ---- 클라우드 연결 끊기: 이 파일에 이어 계속 저장 ----
  await addText('MARK-BEFORE-OFF')
  await openConn()
  await page.click('.menu.conn-menu .item:has-text("클라우드 연결 끊기")')
  ok(await until(async () => { const s = await status(); return s.connected && !s.cloud && s.file === 'mirror.html' }), 'disconnect: now saving to this HTML file')
  ok(local().includes('MARK-BEFORE-OFF'), 'disconnect: pending edit written to this file first')
  ok(/이제 편집 내용은 이 HTML 파일에 저장됩니다/.test(await toastText()), 'disconnect: toast says edits now go to this file', await toastText())
  eq('disconnect: link forgotten', await ls(linkKey), null)
  await addText('MARK-LOCAL-ONLY')
  ok(await until(() => local().includes('MARK-LOCAL-ONLY')), 'disconnect: later edits saved to this file')
  ok(!f.content.includes('MARK-LOCAL-ONLY'), 'disconnect: not to the cloud')

  // ---- WebDAV 주소: 같은 체크가 보이고(단추 바로 위), 서버와 이 파일에 함께 저장한다 ----
  // 가짜 WebDAV 서버: 강한 ETag · If-Match · CORS(이 파일은 file:// 라 다른 출처). 처음 내용은 지금 이 파일과 같다(같은 문서)
  const davAddr = 'https://dav-mirror.test/notes.html', davKey = 'offidia:dav-link:' + homeId
  const W = { content: local(), tag: 1, down: false }
  const davCors = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, HEAD, PUT',
    'access-control-allow-headers': 'Content-Type, If-Match', 'access-control-expose-headers': 'ETag' }
  await ctx.route(davAddr, async (route) => {
    const req = route.request(), m = req.method(), tag = '"w' + W.tag + '"'
    if (m === 'OPTIONS') return route.fulfill({ status: 204, headers: davCors })
    if (W.down) return route.fulfill({ status: 503, headers: davCors, body: 'down' })
    if (m === 'GET' || m === 'HEAD') return route.fulfill({ status: 200, headers: { ...davCors, etag: tag, 'content-type': 'text/html; charset=utf-8' }, body: W.content })
    if (m === 'PUT') {
      if ((await req.allHeaders())['if-match'] !== tag) return route.fulfill({ status: 412, headers: davCors })
      W.content = req.postDataBuffer().toString('utf8'); W.tag++
      return route.fulfill({ status: 204, headers: { ...davCors, etag: '"w' + W.tag + '"' } })
    }
    return route.fulfill({ status: 405, headers: davCors })
  })
  void ev('void cloudConnectFlow(null, null, true)')
  await page.waitForSelector('.modal.cl-modal')
  await page.selectOption('.cl-provider', 'webdav')
  eq('webdav dialog: offers saving to this HTML file too, at the bottom right above the buttons', await mirrorRowAt(), { shown: true, last: true, aboveButtons: true })
  await page.selectOption('.cl-provider', 'local')
  eq('webdav dialog: not offered for this local file itself', (await mirrorRowAt()).shown, false)
  await page.selectOption('.cl-provider', 'webdav')
  if (!(await page.isChecked('.modal .cl-mirror input'))) await page.click('.modal .cl-mirror input')
  await page.getByLabel('WebDAV 문서 주소').fill(davAddr)
  await page.waitForTimeout(300); await page.screenshot({ path: H.tmp('shot-mirror-dav-dialog.png') })
  eq('webdav dialog: the button says connect', await page.textContent('.modal .acts button.primary'), '연결')
  await primary()
  ok(await until(async () => { const s = await status(); return s.dav && s.mirror.on }), 'webdav: connected to the address and saving to this file too (file chosen before, no picker)')
  ok(/서버와 이 HTML 파일에 함께 저장됩니다/.test(await toastText()), 'webdav: toast says edits go to the server and this file', await toastText())
  eq('webdav: remembered for the address (mirror)', await ls(davKey), { url: davAddr, mirror: true })
  ok(/dav-mirror\.test · notes\.html \+ 이 파일/.test(await statusText()), 'webdav status: shows "+ 이 파일"', await statusText())
  ok(/이 HTML 파일에 실시간으로 저장됩니다/.test(await page.getAttribute('.status', 'title')), 'webdav status: tooltip says this HTML file is saved too', await page.getAttribute('.status', 'title'))
  await addText('MARK-DAV')
  ok(await until(() => W.content.includes('MARK-DAV') && local().includes('MARK-DAV')), 'webdav edit: saved to the server and to this HTML file')
  ok(local().startsWith(shellHead), 'webdav edit: this file keeps its own app code byte for byte')

  await openConn()
  eq('webdav menu: disconnect, then the this-file switch (on)', await menuItems(), ['서버 연결 끊기', '이 HTML 파일에도 저장 ✓'])
  await page.click('.menu.conn-menu .item:has-text("이 HTML 파일에도 저장")')
  ok(/편집 내용은 서버에만 저장됩니다/.test(await toastText()), 'webdav menu off: toast says the server only', await toastText())
  eq('webdav menu off: not saving, record forgets it', [(await status()).mirror.on, (await ls(davKey)).mirror], [false, undefined])
  await addText('MARK-DAV-OFF')
  ok(await until(() => W.content.includes('MARK-DAV-OFF')), 'webdav menu off: still saved to the server')
  await sleep(600)
  ok(!local().includes('MARK-DAV-OFF'), 'webdav menu off: not written to this file')
  await openConn()
  await page.click('.menu.conn-menu .item:has-text("이 HTML 파일에도 저장")')
  ok(await until(async () => (await status()).mirror.on && local().includes('MARK-DAV-OFF')), 'webdav menu on: back on and catches up')
  ok(await until(async () => /서버와 이 HTML 파일에 함께 저장합니다/.test(await toastText()), 3000), 'webdav menu on: toast', await toastText())

  // 서버가 멈췄다: 이 파일에만 쓰고 앞서 있음을 남긴다 → 서버가 돌아오면 올리고 걷는다
  W.down = true
  await addText('MARK-DAV-OFFLINE')
  ok(await until(() => local().includes('MARK-DAV-OFFLINE')), 'webdav offline: still saved to this HTML file')
  ok(!W.content.includes('MARK-DAV-OFFLINE'), 'webdav offline: not on the server')
  ok(await until(async () => (await ls(davKey)).ahead === true, 3000), 'webdav offline: record marks this file as ahead of the server')
  W.down = false
  ok(await until(() => W.content.includes('MARK-DAV-OFFLINE'), 15000), 'webdav back: the server gets the edit')
  ok(await until(async () => (await ls(davKey)).ahead === undefined, 3000), 'webdav back: no longer ahead')

  await addText('MARK-DAV-BEFORE-OFF')
  await openConn()
  await page.click('.menu.conn-menu .item:has-text("서버 연결 끊기")')
  ok(await until(async () => { const s = await status(); return s.connected && !s.dav && s.file === 'mirror.html' }), 'webdav disconnect: now saving to this HTML file')
  ok(local().includes('MARK-DAV-BEFORE-OFF'), 'webdav disconnect: pending edit written to this file first')
  ok(await until(async () => /서버 연결을 끊었습니다. 이제 편집 내용은 이 HTML 파일에 저장됩니다/.test(await toastText()), 3000), 'webdav disconnect: toast says edits now go to this file', await toastText())
  await addText('MARK-DAV-LOCAL-ONLY')
  ok(await until(() => local().includes('MARK-DAV-LOCAL-ONLY')), 'webdav disconnect: later edits saved to this file')
  ok(!W.content.includes('MARK-DAV-LOCAL-ONLY'), 'webdav disconnect: not to the server')

  ok(!errs.length, 'no console errors', errs.slice(0, 6))
  console.log('local writes:', writes)
  await H.closeAll(); process.exit(H.fails() ? 1 : 0)
})()
