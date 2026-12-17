<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/logo-dark.svg">
  <img src="docs/media/logo.svg" alt="offidia logo: a book with a serif A on its cover" width="260">
</picture>

**A complete note-taking app in a single HTML file.**<br>
Your notes, the viewer and the editor travel together. Open the file in a browser and start writing:


no server, no install, no account, no subscription.

<a href="https://cr545l.github.io/offidia/"><img src="docs/media/try-in-browser.svg" height="56" alt="Try it in your browser"></a>&nbsp;&nbsp;
<a href="https://github.com/cr545l/offidia/releases/latest/download/offidia.html"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/media/download-dark.svg"><img src="docs/media/download.svg" height="56" alt="Download offidia.html (latest release)"></picture></a>

[![Latest release](https://img.shields.io/github/v/release/cr545l/offidia?label=release&color=2383e2)](https://github.com/cr545l/offidia/releases/latest)
![One file](https://img.shields.io/badge/app-one%20HTML%20file-555)
![Runtime dependencies: 0](https://img.shields.io/badge/runtime%20dependencies-0-2ea44f)

<a href="https://cr545l.github.io/offidia/">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/hero-dark.png">
    <img src="docs/media/hero-light.png" alt="offidia: a page with a cover image, the page tree in the sidebar and an English sample document" width="900">
  </picture>
</a>

</div>

> [!NOTE]
> The interface comes in English, Korean, Simplified Chinese and Japanese. It follows your browser's language; to switch, open
> **Settings** (the gear at the bottom of the sidebar, or **Ctrl+,**) and choose **Language** under **Preferences**.

## Why offidia

- **One file is the whole app.** `offidia.html` holds the editor and your document. Copy it, mail it,
  keep it on a USB stick or in git. Whoever opens it gets both the notes and the app that edits them.
- **It saves into itself.** In Chrome or Edge, press **✏️ Edit** and pick the same file once.
  From then on every change is written back into the file as you type. Only the document block is
  rewritten; the app code stays byte-for-byte the same.
- **The document is plain JSON.** It sits in a `<script type="application/offidia+json">` block, so a text
  editor, a script or an AI agent can read and change it. An editor that has the file open notices the
  change and reloads it.
- **It works offline.** Writing, search, databases, Mermaid diagrams and TeX math run on built-in code.
  Only things that point at the web, such as embeds or image links, need a connection.

## Feature tour

### Write in blocks

Type `/` for the block menu (English names work: `/h2`, `/todo`, `/code`), or use Markdown at the start of
a line: `#`, `-`, `1.`, `[]`, `>`, `>>` (toggle), ` ``` ` and `---`. Inside a line, `**bold**`, `*italic*`,
`~~strike~~`, `` `code` `` and `$$math$$` turn into formatting as you type. Select text to get the
formatting toolbar: bold, italic, underline, strike, code, highlight, link, comment, math and colors.

The top bar shows **● Saved · offidia.html**: the edit has already been written to the file.

![Typing a heading with the slash menu, a bullet with Markdown shortcuts, a to-do, then highlighting text from the toolbar and checking the to-do](docs/media/editing.gif)

### Databases with many views

A database is a set of pages with properties. Show the same rows as a **table, board, list, gallery,
calendar, timeline** (day to year), **chart** (bar, line, donut), **form** or **feed**.

- Properties: text, number, select, multi-select, status, date and date ranges, checkbox, URL, email,
  phone, files, created and edited time, auto ID, **formula**, **relation**, **rollup** and **button**.
- Filters with and/or groups, multi-level sorts, grouping, frozen and wrapped columns, and per-column totals,
  averages and counts.
- Sub-items, dependencies on the timeline, row templates, automations, linked views on other pages,
  and CSV import, export and merge.

![Switching the Launch Plan database between table, board, calendar, timeline and chart views](docs/media/db-views.gif)

### Every row is a page

Drag a card to change its status. Open a row in a side peek, a centered window or as a full page,
edit its properties there, and write notes in its body.

![Dragging a card to another column on the board, opening a row in the side peek and changing its status](docs/media/db-board.gif)

### Code, diagrams and math

Syntax-highlighted code, Mermaid flowcharts and sequence diagrams, TeX equations (block and inline), simple
tables, multi-column layouts, toggles and toggle headings, callouts, quotes, buttons, synced blocks, a table of
contents and breadcrumbs. Media blocks cover images, video, audio, files, PDFs, web bookmarks and embeds
(YouTube, Vimeo, Figma, Google Maps, CodePen).

![Scrolling through the Block Gallery page: code, a Mermaid diagram, an equation, a table, columns and a toggle heading being folded](docs/media/blocks.gif)

### Find anything

**Ctrl+P** searches titles, text, comments and database values, and narrows results by scope, location,
type and date. Backlinks, favorites and recently visited pages keep related notes one click away.

![Opening search from the sidebar, typing "launch" and jumping to a matching database row](docs/media/search.gif)

### Make it yours

Covers (colors, gradients, your own images) with adjustable position, emoji, line icons (the full Lucide set, in any
text color) or image icons, serif or monospace fonts, small text, full width, page lock, and light or dark themes
(**Ctrl+Shift+L**).

![Adding a gradient cover to a page, then switching the theme to dark from the document menu](docs/media/look.gif)

### Bring your notes in

Click the **Import** button at the bottom of the sidebar and choose files or a whole folder. In edit mode you can
also drop them on the window.

- **Notion**: an export zip (Markdown & CSV or HTML), or **From Notion…**, which skips the zip. Paste the secret of
  a Notion internal integration and offidia reads the pages you shared with it straight from the Notion API:
  sub-pages, databases with their property types, relations and views, linked views, and uploaded images and files.
  Notion's built-in icons become the closest line icon in the same color. The browser talks to Notion directly;
  there is no server in between. If an import is cut off, running it again reuses what was already downloaded.
- **Obsidian**: the vault folder (**Choose folder…**) or its zip. Wikilinks, callouts, highlights, embedded
  attachments and folder notes come along, and Bases become databases with their views and filters.
- **Another offidia notebook**: **From offidia…** lists the pages of another `offidia.html` so you can pick
  the ones to bring over. Links to pages you leave behind become plain text, and the notebook's page templates
  and custom emoji can come too.
- **A folder** of notes becomes a page, with its subfolders as sub-pages.
- Markdown and plain text, HTML, CSV/TSV (as a new database), Word (`.docx`) and Evernote (`.enex`).

While a long import runs, fold its window away and keep writing, or open a read-only preview of the pages read so
far. Everything goes into the document at once at the end, and a single undo takes it back out.

![Importing an Obsidian vault folder: notes with wikilinks, a callout and an image, and a Base that becomes a database with two views](docs/media/import.gif)

![Picking two pages from another offidia notebook in the From offidia dialog and importing them with their sub-pages and rows](docs/media/import-offidia.gif)

### Take them out

**Export** writes a page, a page with its sub-pages, or everything as Markdown (databases as CSV),
HTML or PDF, zipped when there is more than one file. **Download a copy** saves a new `offidia.html` with your
current notes inside. Both are in the document menu: click the notebook name at the bottom of the sidebar.

### Let AI do the editing

Open the AI chat with the button at the bottom-right or **Ctrl+J**, then ask about the page or hand it a task.
The AI works with the same building blocks you do: it reads pages, writes and rearranges blocks, creates and
moves pages, adds rows and changes properties and views in databases, and leaves comments. Before each change it
shows what will be added or replaced and waits for **Allow**, **Allow all in this chat** or **Deny**. Set the
button under the input to **Read only** to keep it from changing anything. Each change is one step in the
undo history, so **Ctrl+Z** takes it back.

The chat starts with the current page; add other pages with `@`. Attach images with the paperclip button, or paste
or drop them into the chat; the AI can also look at the images in your pages (screenshots, diagrams, scanned text)
when a question needs them. It uses your own OpenAI or OpenRouter API key, or a local model server such as Ollama or
LM Studio (Settings › **AI** › **AI provider**). The key, the chat history and attached images stay in your browser and
are never written into the file. A local server keeps everything on your computer and works offline; allow the page
in its CORS setting (Ollama: `OLLAMA_ORIGINS=*`, LM Studio: **Enable CORS**) and give the model a context length of
32k tokens or more. To use images with a local server, pick a model that reads images (a vision model).

To use tools from an MCP server (Streamable HTTP), open the model menu › **MCP servers…**, enter the server URL
and an optional Bearer token, check the connection and pick the tools to enable. MCP tools ask for permission
before every call like write tools, are hidden in **Read only** mode, and are never undone by **Ctrl+Z** because
they act outside the file. The browser calls the server directly, so the server must allow this page with CORS.
Addresses and tokens stay in the browser and are never written into the file.

![Asking the AI chat to summarize Weekly Sync and move its action items to Launch Plan: it reads both pages, asks before adding a summary callout and three rows, and the new tasks appear in the Launch Plan table](docs/media/ai-chat.gif)

### Let other tools edit the file

Because the document is JSON inside the file, anything that can write a file can update your notes.
Here a small script opens the same `offidia.html` through its own file handle and rewrites only the
document block: first it adds a task, then it marks two tasks done. The open editor checks the file every
second, reloads the change and says **Loaded changes from the file**.
If both sides changed, it asks which version to keep.

![A script adds a "Write the README" task and completes two others by editing the file; the board updates without a page refresh](docs/media/agent.gif)

### And more

- **Comments** on a selection, a block or the whole page, with replies and resolve.
- **Version history**: snapshots are kept while you edit; compare an old version with the current one and restore it.
- **Trash** for deleted pages and their sub-pages, cleaned up after 30 days by default.
- **Templates**: meeting notes, to-do list, journal, project plan, reading list and weekly plan, plus your own pages saved as templates.
- **Mentions**: link pages with `[[` or `@`, insert dates with `@today` or `@tomorrow` and set reminders
  that show up in the sidebar **Inbox**, add emoji with `:name:`.
- **Cloud saving**: choose **Connect to cloud / file / WebDAV…** in the document menu to save to Dropbox or Google Drive
  as you type, straight from the browser. You register your own Dropbox or Google app once and enter its credentials.
  While connected, edits are saved **only to the cloud file**: the HTML file you opened keeps the content it had before
  you connected. Open that file again in the same browser and it offers to reconnect and load the latest content;
  to keep a local copy of the latest content, use **Download a copy**.
- **WebDAV server saving**: put `offidia.html` on a WebDAV server (for example Apache `mod_dav`, rclone `serve webdav`
  or WsgiDAV) and open it from there. offidia sends an `OPTIONS` request for the file, and if the server answers with a
  `DAV` header, every edit is written back to the same address with `PUT`, guarded by `If-Match` so a save made
  elsewhere is never overwritten silently. Sign-in is left to the browser's own HTTP authentication; offidia never
  sees or stores your password. This works in any browser, including Firefox and Safari.
- **Connect by WebDAV URL**: use the same document menu to enter the direct HTTPS URL of an existing Offidia HTML file.
  For a cross-origin connection, the server must allow CORS requests for `GET`, `HEAD`, and `PUT`, allow
  `Authorization`, `If-Match`, and `Content-Type` request headers, and expose a strong `ETag`.
  The last address without a query string is remembered for the next connection. Optional basic-auth credentials
  stay in memory for the current connection.
- **Undo and redo**, including imports and version restores.

## Getting started

1. Download `offidia.html` from the [latest release](https://github.com/cr545l/offidia/releases/latest),
   or build it yourself: clone this repository and run `node tools/build.mjs` (Node.js only, no packages).
2. Open it in **Chrome** or **Edge**.
3. Click **✏️ Edit** in the top-right corner and choose the same `offidia.html` file to allow writing to it.
   Your changes are now saved into the file as you type. Next time you open it, the browser only asks to confirm the permission.

Firefox and Safari do not have the File System Access API, so they cannot write back into the file.
Edit as usual and press **Ctrl+S** to download an updated copy; until then, unsaved changes are kept in the browser.
If you open the file from a WebDAV server instead, any browser saves straight back to the server (see **WebDAV server saving** above).

To keep separate notebooks, copy the file. Each copy carries its own document.

> [!TIP]
> **Keeping your notebook in Google Drive?** Drive does not preview HTML files. Install
> [Drive HTML Viewer](https://chromewebstore.google.com/detail/drive-html-viewer/ekibjoidfdomfnaifepmdnjloapjmknl)
> for Chrome and `offidia.html` opens rendered right in Drive, so you can use your notes without downloading the file first.

## Updating

When a newer release is out, a **New version 1.5.0** badge appears in the top bar.
Click it to read the release notes, then press **Update**:

- If the page is connected to its file (Chrome or Edge), offidia downloads the new app, puts your current
  document into it, writes the result back into the same file and reopens it. Only the app part changes;
  your notes come along as they are, including edits that were not saved yet.
- If the page is not connected yet, the browser first asks for write access to the file, the same way
  **✏️ Edit** does.
- If the page was opened from a WebDAV server and is connected to it, the new version is written back to the same
  address on the server and the page reloads.
- In Firefox and Safari, or when the page was opened from a web address, you get a new `offidia.html`
  with your document inside. Replace your old file with it.

offidia asks GitHub for the latest release a few seconds after it opens, at most once every 12 hours,
and remembers the answer, so the badge also shows offline. You can turn this off in Settings ›
**About · Updates**, where **Check for updates** also lives. If the download fails, get `offidia.html` from the releases
page and choose it with **From a downloaded file…**.

## Keyboard shortcuts

Press **Ctrl+Shift+/** in the app for the full list, or see Settings › **Keyboard shortcuts**. On a Mac, use ⌘ instead of Ctrl.

| Action | Shortcut |
| --- | --- |
| Search pages | Ctrl+P |
| Back / forward | Ctrl+[ / Ctrl+] |
| Go to the parent page | Ctrl+Shift+U |
| Show or hide the sidebar | Ctrl+\ |
| Light / dark theme | Ctrl+Shift+L |
| Save now | Ctrl+S |
| Settings | Ctrl+, |
| Version history / save a version now | Ctrl+Alt+H / Ctrl+Alt+S |
| Block menu | `/` |
| Turn into text, heading 1–3, to-do, bullet, numbered, toggle, code | Ctrl+Shift+0…8 (or Ctrl+Alt+0…8) |
| Indent / outdent | Tab / Shift+Tab |
| Move block up / down | Ctrl+Shift+↑ / ↓ |
| Duplicate block | Ctrl+D |
| Check a to-do, open or close a toggle | Ctrl+Enter |
| Comment | Ctrl+Shift+M |
| Bold, italic, underline, code, link | Ctrl+B, I, U, E, K |
| Strikethrough / highlight | Ctrl+Shift+S / Ctrl+Shift+H |
| Inline math | Ctrl+Shift+E |
| Undo / redo | Ctrl+Z / Ctrl+Shift+Z |

## For scripts and AI agents

### The document block

```html
<script type="application/offidia+json" id="offidia-doc">
{"format":"offidia/notes","version":1,"docId":"…","title":"…","home":"p-home","pages":[…],"assets":{…}}
</script>
```

- Every `<` inside the JSON is written as `\u003c`, so the block can never close itself early.
- A large document (more than 64 MB of images and files) keeps each image or file in its own block right
  after the document block, and its JSON has no `"assets"`:
  `<script type="application/offidia+asset" data-key="img-…">data:image/webp;base64,…</script>`.
  Each block holds one asset, so one file can hold gigabytes without hitting the browser's string limit.
- A page is `{ "id", "title", "icon", "parent", "blocks": [...] }`. A database is a page with a `db` field
  (`{ "props", "views" }`); its child pages are the rows, with their values in `props`.
- Blocks look like `{ "type": "p", "html": "…" }`, `{ "type": "code", "text": "…", "lang": "js" }` or
  `{ "type": "equation", "tex": "…" }`. Nesting uses `indent`.
- The comment at the top of `offidia.html` documents every field: blocks, mentions, dates, comments,
  databases, trash, templates and history.

### `window.offidia`

```js
offidia.version            // '1.4.41': major.minor.revision
offidia.doc()              // a deep copy of the document
offidia.loadDoc(json)      // replace the whole document (can be undone)
offidia.setMode('edit')    // or 'view'
offidia.status()           // { mode, connected, file, dirty, conflict, error, … }
offidia.flush()            // write pending changes to the file now
offidia.exportFiles({ format: 'md', scope: 'all' })   // [{ name, data }] without downloading
offidia.importFiles(files) // import File objects, like the Import dialog
offidia.importOffidia(file, { only: ['p-…'] })  // merge picked pages from another offidia document
offidia.importNotion({ token })                  // import from the Notion API
// also: serialize(), docText(), export(), zip(), isTrashed(), livePages(), trash.*, templates.*, history.*
```

## Development

`offidia.html` is a build output and is not committed. Edit the files in `src/` and rebuild.

```text
src/
  index.html    page skeleton with build markers
  doc.json      starter document
  css/*.css     styles, in the order listed in css/order.txt
  js/*.js       scripts, in the order listed in js/order.txt (joined into one scope, no modules)
tools/
  build.mjs     src/ → offidia.html
  split.mjs     offidia.html → src/ (for changes that arrive as a single file)
  test.mjs      runs tests/*.test.js in headless Chromium
  icons.mjs     regenerates the bundled Lucide icons (the UI subset, and with tags.json the full page-icon set)
  twemoji.mjs   regenerates the bundled Twemoji images for the emoji the app uses
  i18n.mjs      checks the translation dictionaries for missing or unused strings (--sync rewrites them)
  release.mjs   publishes a GitHub release (the Publish command)
  release-notes.mjs  release notes: from commit subjects, or written by OpenAI in GitHub Actions
```

```bash
node tools/build.mjs              # build offidia.html from src/
node tools/build.mjs --check      # exit 1 if offidia.html does not match src/
node tools/build.mjs --keep-doc   # rebuild the app but keep the document already in offidia.html
node tools/build.mjs --reset-doc  # rebuild with the starter document from src/doc.json
```

The build uses only Node built-ins. The tests need `playwright-core`, installed outside the repository:

```bash
mkdir ~/offidia-pw && cd ~/offidia-pw && npm init -y && npm i playwright-core
npx playwright-core install chromium
NODE_PATH=~/offidia-pw/node_modules node tools/test.mjs   # run from the repository root
```

## Support

If offidia is useful to you, you can buy me a coffee. It helps me keep improving it.

<a href="https://buymeacoffee.com/cr545l7"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me a Coffee" height="50"></a>
