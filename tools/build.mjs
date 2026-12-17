#!/usr/bin/env node
// src/ → offidia.html (빌드). Node 내장 모듈만 쓴다. 변환·축소 없이 정해진 순서대로 이어 붙이기만 한다.
//
//   node tools/build.mjs              src를 묶어 저장소 루트의 offidia.html 을 쓴다
//   node tools/build.mjs --check      루트 offidia.html 이 src와 같은지만 본다(다르면 종료 코드 1)
//   node tools/build.mjs --keep-doc   지금 offidia.html 에 들어 있는 문서(#offidia-doc)와 제목(<title>)은 그대로 두고 앱만 새로 묶는다
//   node tools/build.mjs --reset-doc  지금 offidia.html 의 문서를 버리고 시작 문서(src/doc.json)로 묶는다
//   --out <파일>  결과를 다른 곳에 쓴다      --src <폴더>  다른 src 폴더를 쓴다
//
// 개발 안내
// - 고치는 곳은 src/ 다. 루트의 offidia.html 은 빌드 결과물이니 직접 고치지 않는다.
//   offidia.html 은 버전 관리하지 않는다(.gitignore). 커밋하는 것은 src/ 뿐이고, 받은 쪽은 node tools/build.mjs 로 만든다.
// - 구조
//     src/index.html    뼈대(head, 머리 주석, body). <!--@build:doc--> <!--@build:css--> <!--@build:js--> 줄이
//                       각각 문서, CSS, JS가 들어갈 자리다. 스크립트를 감싸는 'use strict'; (() => { … })(); 도 여기 있다.
//     src/doc.json      시작 문서(#offidia-doc 블록의 내용). "<" 는 < 로 적는다.
//     src/css/*.css     영역별 스타일.   순서: src/css/order.txt
//     src/js/*.js       영역별 스크립트. 순서: src/js/order.txt
// - JS 조각은 모듈이 아니다. 전부 한 <script>의 한 함수 안에 순서대로 이어 붙으므로 같은 스코프를 나눠 쓴다.
//   import/export 를 쓰지 않고, 최상위 이름(function, const, let)은 전체에서 하나뿐이어야 한다(빌드가 겹침을 검사한다).
// - 순서 규칙: order.txt 에 적힌 순서가 곧 실행 순서다. 함수 선언은 어디에 있어도 되지만, 최상위 const/let 과
//   최상위 실행문(defineBlock 등록, 목록에 끼워 넣기 등)은 쓰는 쪽보다 앞에 있어야 한다. 기존 순서는 바꾸지 않는다.
// - 파일 추가: src/js(또는 src/css)에 파일을 만들고, order.txt 의 들어갈 자리에 이름을 한 줄 더한다.
//   order.txt 에 없는 파일이 폴더에 있으면 빌드가 실패한다. 줄 끝은 LF, 파일은 줄바꿈으로 끝낸다.
//   새 기능은 관련 있는 조각 바로 뒤에 새 파일로 두면 병행 작업끼리 덜 겹친다.
// - 문서 보존: 앱은 편집 모드에서 자기 파일의 #offidia-doc 블록을 다시 쓴다. 그래서 루트 offidia.html 을 열어
//   글을 썼다면 그 안의 문서는 src/doc.json 과 다르다. 이때 빌드는 덮어쓰지 않고 멈춘다.
//   문서를 살리려면 --keep-doc, 버리고 시작 문서로 되돌리려면 --reset-doc.
// - 단일 offidia.html 로 받은 변경(앱 코드를 직접 고친 사본 등)은 node tools/split.mjs <파일> 로 src에 다시 펼친다.
// - 아이콘: 화면 아이콘은 src/js/icons-data.js(Lucide 중 쓰는 것만, 자동 생성)의 SVG 다. 새 아이콘 이름을 쓰면
//   node tools/icons.mjs <icons.json> 으로 다시 만든다. 쓰는데 묶음에 없는 이름이 있으면 빌드가 멈춘다.
// - 이모지 그림: 이모지 아이콘은 src/js/twemoji-data.js(소스에 적힌 이모지의 Twemoji SVG를 압축한 것, 자동 생성)로 그린다.
//   EMOJI_DATA 등에 새 이모지를 적으면 node tools/twemoji.mjs <svg 폴더> 로 다시 만든다. 빠진 것은 경고만 한다(글꼴로 그려진다).
// - 다국어: 화면 글은 tt('한국어 원문', vars) 로 쓰고 번역은 src/js/i18n-<언어>.js 에 둔다(규칙은 src/js/i18n.js 머리 주석).
//   시작 문서(src/doc.json)의 언어판은 src/js/demo-<언어>.js 다: 배포본 그대로인 문서를 열면 화면 언어로 옮겨 보인다.
//   node tools/i18n.mjs 가 빠진 번역과 tt()로 감싸지 않은 한글 문자열을 보이고, --sync 로 사전 자리를 정리한다.
// - 버전: src/js/core-base.js 의 APP_VERSION 은 '주.부.x' 틀이고, 빌드가 x 를 리비전 수(git rev-list --count HEAD)로 채운다.
//   그래서 커밋하고 나면 같은 src 라도 결과물의 버전 줄이 달라진다(--check 가 알려 준다). 릴리즈는 node tools/release.mjs(Publish).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { MARK, VERSION_RE, DOC_OPEN, DOC_CLOSE, assemble, appVersion, revisionCount } from './assemble.mjs'
import { missingIcons } from './icons.mjs'
import { missingEmoji } from './twemoji.mjs'
import { i18nReport } from './i18n.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const opt = { src: path.join(root, 'src'), out: path.join(root, 'offidia.html'), check: false, keepDoc: false, resetDoc: false }
for (let i = 0; i < args.length; i++) {
  const a = args[i]
  if (a === '--check') opt.check = true
  else if (a === '--keep-doc') opt.keepDoc = true
  else if (a === '--reset-doc') opt.resetDoc = true
  else if (a === '--out') opt.out = path.resolve(args[++i])
  else if (a === '--src') opt.src = path.resolve(args[++i])
  else die(`모르는 옵션: ${a}`, 2)
}
if (opt.keepDoc && opt.resetDoc) die('--keep-doc 과 --reset-doc 은 함께 쓸 수 없습니다.', 2)

function die(msg, code = 1) { console.error('빌드 실패: ' + msg); process.exit(code) }
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16)
const rel = (p) => path.relative(process.cwd(), p) || p

// 앱 버전: src 의 틀(주.부.x)에 리비전 수를 넣는다(tools/assemble.mjs). 한 번 정해 모든 조립에 같은 값을 쓴다
let version, built
try {
  const rev = revisionCount(opt.src)
  version = appVersion(opt.src, rev)
  if (rev == null) console.warn(`알림: git 리비전 수를 알 수 없어 버전 끝자리를 0으로 둡니다(${version}).`)
  built = assemble(opt.src, undefined, { version })
} catch (e) { die(e.message) }

// ---- 검사 ----
const errors = []
function checkDoc(doc, label) {
  if (!doc.trim()) { console.warn(`알림: ${label}이(가) 비어 있습니다(앱이 내장 시작 문서로 부팅합니다).`); return }
  try {
    const d = JSON.parse(doc)
    if (!d || d.format !== 'offidia/notes' || !Array.isArray(d.pages)) errors.push(`${label}: offidia 문서 형식이 아닙니다(format, pages).`)
  } catch (e) { errors.push(`${label}: JSON으로 읽히지 않습니다: ${e.message}`) }
  if (doc.includes('<')) errors.push(`${label}: "<" 글자가 그대로 들어 있습니다. \\u003c 로 적어야 문서 블록이 스스로 닫히지 않습니다.`)
}
checkDoc(built.doc, 'src/doc.json')
for (const p of built.css) if (/<\/style/i.test(p.text)) errors.push(`css/${p.name}: 닫는 style 태그 글자가 들어 있습니다.`)
for (const p of built.js) if (/<\/script/i.test(p.text)) errors.push(`js/${p.name}: 닫는 script 태그 글자가 들어 있습니다(SCRIPT_CLOSE를 쓰세요).`)

// 최상위 선언 겹침: 조각들이 한 스코프를 나눠 쓰므로 같은 이름의 function 이 둘이면 뒤의 것이 조용히 이긴다.
const decl = new Map()
for (const p of built.js) {
  p.text.split('\n').forEach((line, i) => {
    const m = /^(?:async\s+)?function\*?\s+([\w$]+)|^(?:const|let|var|class)\s+([\w$]+)/.exec(line)
    if (!m) return
    const name = m[1] || m[2]
    if (!decl.has(name)) decl.set(name, [])
    decl.get(name).push(`js/${p.name}:${i + 1}`)
  })
}
for (const [name, where] of decl) if (where.length > 1) errors.push(`최상위 선언이 겹칩니다: ${name} (${where.join(', ')})`)

// 아이콘: 소스가 부르는 이름이 icons-data.js 에 다 있어야 한다(없으면 빈 아이콘이 된다). 더하려면 node tools/icons.mjs <icons.json>
for (const [name, where] of missingIcons(path.join(opt.src, 'js'))) errors.push(`icons-data.js 에 없는 아이콘: ${name} (${where.join(', ')}) — node tools/icons.mjs 로 다시 만드세요`)
// 이모지 그림: 소스에 적힌 이모지가 twemoji-data.js 에 없으면 글꼴로 그려진다(멈추지는 않는다). 더하려면 node tools/twemoji.mjs <svg 폴더>
{
  const miss = missingEmoji(opt.src)
  if (miss.length) console.warn(`알림: twemoji-data.js 에 없는 이모지 ${miss.length}개(글꼴로 그려집니다): ${miss.slice(0, 12).map(([em, w]) => `${em} ${w[0]}`).join(', ')}${miss.length > 12 ? ' …' : ''} — node tools/twemoji.mjs 로 다시 만드세요`)
}

// 다국어: tt()의 첫 인자가 문자열 리터럴인지, 이름 tt 를 지역 이름으로 가리지 않는지, 번역의 자리 표시가 원문과 맞는지(오류).
// 빠진 번역과 tt()로 감싸지 않은 한글 문자열은 알리기만 한다. 자세히는 node tools/i18n.mjs
{
  let r = null
  try { r = i18nReport(opt.src) } catch (e) { errors.push('다국어 검사: ' + e.message) }
  if (r) {
    errors.push(...r.errors)
    const miss = Object.entries(r.langs).filter(([, L]) => L.missing.length).map(([lang, L]) => `${lang} ${L.missing.length}개`)
    if (miss.length) console.warn(`알림: 빠진 번역 ${miss.join(', ')} (원문이 그대로 보입니다) — node tools/i18n.mjs --sync 로 자리를 만들고 채우세요`)
    if (r.loose.length) console.warn(`알림: tt()로 감싸지 않은 한글 문자열 ${r.loose.length}개 — node tools/i18n.mjs 로 확인하세요(번역하지 않을 글이면 그 줄에 // i18n-ignore)`)
    // 시작 문서(데모): doc.json 이 사전을 만든 뒤에 바뀌었으면 데모가 한국어로만 보인다
    for (const [lang, L] of Object.entries((r.demo && r.demo.langs) || {})) {
      const what = [L.stale && 'src/doc.json 이 바뀌어 지문이 맞지 않음(데모를 옮기지 않습니다)', L.missing.length && `빠진 번역 ${L.missing.length}개`, L.missingAssets.length && `옮기지 않은 글 에셋 ${L.missingAssets.join(', ')}`].filter(Boolean)
      if (what.length) console.warn(`알림: 시작 문서 demo-${lang}.js — ${what.join(' · ')} — node tools/i18n.mjs --sync 로 맞추고 채우세요`)
    }
  }
}

// 문법: 뼈대의 껍데기까지 합친 스크립트 전체를 node --check 로 본다. 오류 줄은 조각 파일의 줄로 바꿔 알려 준다.
{
  const at = built.shell.indexOf(MARK.js)
  const open = built.shell.lastIndexOf('<script>\n', at)
  const close = built.shell.indexOf('</script>', at)
  if (open < 0 || close < 0) errors.push('src/index.html: <!--@build:js--> 가 <script> 안에 있지 않습니다.')
  else {
    const head = built.shell.slice(open + '<script>\n'.length, at)
    const body = head + built.js.map((p) => p.text).join('') + built.shell.slice(at + MARK.js.length, close)
    const tmp = path.join(os.tmpdir(), `offidia-build-${process.pid}-${Date.now()}.js`)
    fs.writeFileSync(tmp, body)
    const r = spawnSync(process.execPath, ['--check', tmp], { encoding: 'utf8', timeout: 60000 })
    fs.rmSync(tmp, { force: true })
    if (r.error) errors.push('node --check 를 돌리지 못했습니다: ' + r.error.message)
    else if (r.status !== 0) {
      const text = (r.stderr || '').split(tmp).join('<script>')
      const m = /<script>:(\d+)/.exec(text)
      let where = ''
      if (m) {
        let n = Number(m[1]) - (head.split('\n').length - 1)
        if (n < 1) where = 'src/index.html (스크립트 머리)'
        else {
          where = 'src/index.html (스크립트 꼬리)'
          for (const p of built.js) { if (n <= p.lines) { where = `src/js/${p.name}:${n}`; break } n -= p.lines }
        }
      }
      errors.push(`스크립트 문법 오류${where ? ' → ' + where : ''}\n${text.trim().split('\n').slice(0, 6).join('\n')}`)
    }
  }
}
if (errors.length) die('\n- ' + errors.join('\n- '))

const summary = `버전 ${version}, css ${built.css.length}개, js ${built.js.length}개, ${Buffer.byteLength(built.html)}바이트, sha256 ${sha(built.html)}`
// 지금 결과물은 바이트로 읽는다: 큰 문서는 그림 · 파일을 문서 블록 뒤의 자산 블록에 따로 담아(src/js/core-fileformat.js) 글 하나의 상한
// (약 5억 3천만 자)보다 클 수 있다. 문서 블록의 글만 글로 꺼내고, 자산 블록은 바이트 그대로 옮긴다.
const ASSET_TAG = Buffer.from('<script type="application/offidia' + '+asset"')
/** 결과물(Buffer) → { doc: 문서 블록의 글(여는 태그 다음 줄부터 닫는 태그 앞까지), assets: 문서 블록 바로 뒤에 이어진 자산 블록들의 바이트 }. 블록이 없으면 null */
function splitOut(buf) {
  const open = Buffer.from(DOC_OPEN), close = Buffer.from(DOC_CLOSE)
  const i = buf.indexOf(open)
  if (i < 0) return null
  const a = i + open.length, j = buf.indexOf(close, a)
  if (j < 0) return null
  const after = j + close.length
  let k = after
  for (;;) {
    let p = k
    while (p < buf.length && buf[p] <= 32) p++
    if (!buf.subarray(p, p + ASSET_TAG.length).equals(ASSET_TAG)) break
    const e = buf.indexOf(close, p)
    if (e < 0) break
    k = e + close.length
  }
  return { doc: buf.toString('utf8', a, j), assets: buf.subarray(after, k), head: buf.toString('utf8', 0, i) }
}
const existingBuf = fs.existsSync(opt.out) ? fs.readFileSync(opt.out) : null
const existingOut = existingBuf && splitOut(existingBuf)
const existingDoc = existingOut ? existingOut.doc : null
const existingAssets = existingOut ? existingOut.assets : Buffer.alloc(0)
/** 지금 결과물을 글로(--check가 견주고 다른 곳을 보일 때). 글 하나의 상한을 넘는 큰 문서면 null */
const existingText = () => { try { return existingBuf.toString('utf8') } catch { return null } }
/** 지금 결과물이 "문서만 다른" 같은 빌드인가 */
const sameButDoc = () => existingDoc != null && !existingAssets.length && Buffer.from(assemble(opt.src, existingDoc, { version }).html).equals(existingBuf)

// ---- --check ----
if (opt.check) {
  if (existingBuf == null) die(`${rel(opt.out)} 이(가) 없습니다.`)
  if (existingBuf.equals(Buffer.from(built.html))) { console.log(`일치: ${rel(opt.out)} = src (${summary})`); process.exit(0) }
  const existing = existingText()
  if (existing == null || existingAssets.length) die(`${rel(opt.out)} 에 큰 문서(자산 블록)가 들어 있어 src와 다릅니다. 배포본으로 되돌리려면 --reset-doc 으로 빌드하세요.`)
  if (sameButDoc()) die(`${rel(opt.out)} 의 문서(#offidia-doc)가 src/doc.json 과 다릅니다(앱 부분은 같음). 배포본으로 되돌리려면 --reset-doc 으로 빌드하세요.`)
  const unversion = (s) => s.replace(VERSION_RE, '')
  if (unversion(existing) === unversion(built.html)) die(`${rel(opt.out)} 의 앱 버전만 다릅니다(빌드한 뒤 커밋이 늘었음 → 지금은 ${version}). node tools/build.mjs 로 다시 묶으세요.`)
  const a = existing.split('\n'), b = built.html.split('\n')
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  die(`${rel(opt.out)} 이(가) src와 다릅니다(처음 다른 곳: ${i + 1}번째 줄). node tools/build.mjs 로 다시 묶거나, offidia.html 쪽이 최신이면 node tools/split.mjs 로 src를 다시 만드세요.`)
}

// ---- 쓰기 ----
let html = built.html, assets = Buffer.alloc(0) // assets: 보존한 자산 블록들(문서 블록 바로 뒤에 다시 넣는다)
if (existingBuf != null && existingDoc != null && (existingDoc !== built.doc || existingAssets.length)) {
  if (opt.keepDoc) {
    html = assemble(opt.src, existingDoc, { version }).html
    assets = existingAssets
    // 앱은 문서 블록과 함께 <title>(문서 제목, 이미 이스케이프됨)도 다시 쓴다. 문서만 살리면 제목이 뼈대의 것으로 돌아가므로 같이 옮긴다.
    // 첫 <title> 이 head 의 것이다(JS 안의 내보내기용 <title> 은 그 뒤에 온다).
    const title = /<title>([^<]*)<\/title>/.exec(existingOut.head)
    if (title) html = html.replace(/<title>[^<]*<\/title>/, () => title[0])
    if (existingDoc.trim()) { try { JSON.parse(existingDoc) } catch (e) { console.warn('경고: 보존한 문서가 JSON으로 읽히지 않습니다: ' + e.message) } }
    console.log('문서 보존: 기존 파일의 #offidia-doc' + (assets.length ? '과 자산 블록' : '') + ' 과 <title> 을 그대로 두었습니다(배포본과 다르므로 --check 는 통과하지 않습니다).')
  } else if (!opt.resetDoc) {
    die(`${rel(opt.out)} 에 src/doc.json 과 다른 문서가 들어 있어 덮어쓰지 않았습니다.\n` +
      '  문서를 그대로 두고 앱만 새로 묶으려면:  node tools/build.mjs --keep-doc\n' +
      '  문서를 버리고 시작 문서로 묶으려면:    node tools/build.mjs --reset-doc', 3)
  }
} else if (existingBuf != null && existingDoc == null && opt.keepDoc) die(`${rel(opt.out)} 에서 문서 블록을 찾지 못해 --keep-doc 을 할 수 없습니다.`)

let out = Buffer.from(html)
if (assets.length) { // 문서 블록의 닫는 태그 바로 뒤에
  const at = html.indexOf(DOC_OPEN), end = Buffer.byteLength(html.slice(0, html.indexOf(DOC_CLOSE, at + DOC_OPEN.length) + DOC_CLOSE.length))
  out = Buffer.concat([out.subarray(0, end), assets, out.subarray(end)])
}
// 결과가 지금 파일과 바이트까지 같아도 언제나 다시 쓴다(건너뛰면 빌드가 안 된 것처럼 보인다). 같았으면 그렇다고 덧붙인다
const same = !!existingBuf && existingBuf.equals(out)
fs.writeFileSync(opt.out, out)
console.log(`빌드: ${rel(opt.out)} (${html === built.html ? summary : `버전 ${version}, css ${built.css.length}개, js ${built.js.length}개, ${out.length}바이트, 문서 보존`})${same ? ' · 앞과 같은 내용을 다시 씀' : ''}`)
