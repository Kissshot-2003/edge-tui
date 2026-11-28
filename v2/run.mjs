#!/usr/bin/env node
// edge-tui v2 —— 无浏览器终端浏览器
//
// 与 v1 的根本区别：v1 先付一整只 Chromium 的钱，再从里面抠出文字；
// v2 直接 HTTP 拿 HTML，语义重排成终端行。浏览器只在"必须执行 JS"时才值钱，
// 而不执行 JS 的页面占日常阅读的绝大多数。

import process from "node:process"
import fs from "node:fs"
import { execFile } from "node:child_process"
import { parseHTML } from "./src/html.js"
import { extractBlocks, fieldTextOf, fieldTextWithCaret } from "./src/box.js"
import { layout, layoutDetailed, linesToText, lineText } from "./src/flow.js"
import { createTerm, C, strWidth, truncateByWidth, truncateLeft } from "./src/term.js"
import { createKeyDecoder, BRACKET_PASTE_ON, BRACKET_PASTE_OFF } from "./src/keys.js"
import { MOUSE_ON, MOUSE_OFF, classifyMouse, hitTestRows } from "./src/mouse.js"

import { collectParams, buildGetUrl, encodeParams } from "./src/form.js"
import { recordHistory, listHistory, listBookmarks, toggleBookmark, removeBookmark, removeHistory, flush as flushStore, saveSession, loadSession, loadPrefs, savePrefs } from "./src/store.js"
import { fragmentOf, sameDocument as sameDocumentAs } from "./src/url.js"
import { createJar } from "./src/cookies.js"
import { suggestUrls, completionPool } from "./src/suggest.js"
import { hydrateMedia, collectMedia } from "./src/hydrate.js"
import { fetchPage, normalizeUrl, fetchBinary } from "./src/net.js"
import { moveLeft, moveRight, endPos, insertText, backspaceAt, deleteAt } from "./src/edit.js"
import { renderWithBrowser, findEdge, shutdownBrowser } from "./src/browser.js"

const ALT_ON = "\x1b[?1049h\x1b[H"
const ALT_OFF = "\x1b[?1049l"

const USAGE = [
  "edge-tui v2 — 无浏览器终端浏览器",
  "",
  "用法： node run.mjs [选项] [网址|搜索词]",
  "",
  "选项：",
  "  --dump            输出纯文本后退出",
  "  --links           列出页面所有链接",
  "  --stats           附带耗时/内存/行数（--out 时写到 .stats 文件）",
  "  --out=<file>      把输出写到文件",
  "  --width=<cols>    dump 时的排版宽度（默认 100）",
  "  --full            全文模式（不裁副栏）",
  "  --images          dump 时渲染图片（仅 PNG）",
  "  --browser         直接用 Edge 渲染（执行 JS）",
  "  --auto-browser    正文为空时自动升级到 Edge",
  "  --tty             非 TTY 环境也强制启动 TUI（测试用）",
  "  -h, --help        显示本帮助",
  "",
  "环境变量：",
  "  EDGE_TUI_DATA_DIR     覆盖数据目录（书签/历史/会话/Cookie）",
  "  EDGE_TUI_EDGE_PATH    指定 Edge/Chrome 可执行文件",
  "",
  "按键与操作：",
  "",
]
const HELP = [
  "edge-tui v2 · 按键",
  "",
  "  j / ↓ / 滚轮    下滚            k / ↑      上滚",
  "  d / PageDown    翻页            u / PageUp 上翻页",
  "  g / Home        页首            G / End    页尾",
  "",
  "  Tab / Shift+Tab 在链接与输入框之间循环（自动滚到可见）",
  "  Enter           打开链接 / 进入输入框 / 提交按钮",
  "  i               直接跳到本页第一个输入框并开始打字",
  "  输入模式        Enter 提交 · Esc 完成 · Tab 跳到下一个",
  "                  ← → 移动光标 · Home/End 行首尾 · Delete 删后一字 · Ctrl+U 清空",
  "",
  "  o / Ctrl+L      地址栏（输入网址或搜索词；Tab 从历史/书签补全）",
  "  b / ←           后退            f / →      前进",
  "  r               重新加载（带 ETag，304 时零流量）  R 强制刷新",
  "  /               页内查找        n / N      下一个 / 上一个命中",
  "  y               复制当前网址       B          收藏当前页",
  "  列表页          Tab 选中后按 d 删除该书签 / 历史记录",
  "  :               命令（b 书签 / h 历史 / o 网址 / q 退出）",
  "  Ctrl+E          用 Edge 渲染当前页（跑 JS，首次约 8–10s / 1.2GB）",
  "  :full           切换「正文模式 / 全文模式」（默认自动裁剪副栏）",
  "  --auto-browser  启动参数：网页正文为空时自动升级到 Edge",
  "",
  "  t / Ctrl+T      新建标签页      w / Ctrl+W 关闭标签页",
  "  [ / ]           上一个 / 下一个标签页",
  "  1 … 9           跳到第 N 个标签页",
  "",
  "  q / Ctrl+C      退出",
  "",
  "  鼠标：点链接打开、点输入框开始输入、滚轮滚动；Shift+拖选用终端自己的复制",
  "",
  "  此版本不执行 JavaScript。需要 JS 的站点会明确提示，而不是给你一个空页。",
]

function main() {
  const argv = process.argv.slice(2)
  const flags = { dump: false, links: false, stats: false, width: 0, url: "", out: "", tty: false, browser: false, auto: false, full: false, images: false }
  for (const a of argv) {
    if (a === "--dump") flags.dump = true
    else if (a === "--links") flags.links = true
    else if (a === "--stats") flags.stats = true
    else if (a === "--tty") flags.tty = true
    else if (a === "--browser") flags.browser = true
    else if (a === "--auto-browser") flags.auto = true
    else if (a === "--full") flags.full = true
    else if (a === "--images") flags.images = true
    else if (a.startsWith("--width=")) flags.width = Number(a.slice(8)) || 0
    else if (a.startsWith("--out=")) flags.out = a.slice(6)
    else if (a === "-h" || a === "--help") {
      console.log([...USAGE, ...HELP].join("\n"))
      return
    } else if (!a.startsWith("-")) flags.url = a
  }

  const startUrl = normalizeUrl(flags.url || "https://news.ycombinator.com")

  if (flags.dump || flags.links || (!process.stdout.isTTY && !flags.tty)) {
    runDump(startUrl, flags)
    return
  }
  runTui(startUrl, flags)
}

// ── 加载：抓取 → 解析 → 提取 → 排版 ────────────────────────────

// 从排版结果建立导航索引：链接/字段的文档顺序、所在行
export function indexLines(lines) {
  const linkOrder = []
  const focusOrder = []
  const linkLine = new Map()
  const fieldLine = new Map()
  const seenLink = new Set()
  const seenField = new Set()
  for (let i = 0; i < lines.length; i++) {
    for (const run of lines[i]) {
      const id = run.src?.link
      if (id && !seenLink.has(id)) {
        seenLink.add(id)
        linkOrder.push(id)
        linkLine.set(id, i)
        focusOrder.push({ kind: "link", id, line: i })
      }
      const fid = run.src?.field
      if (fid && !seenField.has(fid)) {
        seenField.add(fid)
        fieldLine.set(fid, i)
        focusOrder.push({ kind: "field", id: fid, line: i })
      }
    }
  }
  return { linkOrder, linkLine, fieldLine, focusOrder }
}

async function loadPage(url, width, { force = false, method = "GET", body = "", jar = null, viaBrowser = false, full = false } = {}) {
  const m0 = performance.now()
  let html = ""
  let finalUrl = url
  let bytes = 0
  let status = 200
  let revalidated = false
  let renderMode = "http"

  if (viaBrowser) {
    const r = await renderWithBrowser(url, {
      cookieList: jar ? jar.toBrowserCookies(url) : [],
    })
    html = r.html
    finalUrl = r.url || url
    bytes = Buffer.byteLength(html, "utf8")
    renderMode = "edge"
    if (jar && r.cookies?.length) jar.mergeBrowser(r.cookies, finalUrl)
  } else {
    const r = await fetchPage(url, { force, method, body, jar })
    html = r.html
    finalUrl = r.url
    bytes = r.bytes
    status = r.status
    revalidated = r.revalidated
  }
  const m1 = performance.now()
  // 「要不要 JS」的判断必须在丢掉 HTML 之前做完
  const htmlLen = html.length
  const scriptCount = (html.match(/<script[\s>]/gi) || []).length
  const doc = parseHTML(html)
  html = ""
  const m2 = performance.now()
  const ex = extractBlocks(doc, { url: finalUrl, mode: full ? "full" : "auto" })
  const m3 = performance.now()
  doc.root = null
  const { lines, blockStart } = layoutDetailed(ex.blocks, width, {
    fieldText: null,
  })
  const m4 = performance.now()
  let text = linesToText(lines)
  const anchorLine = new Map()
  ex.blocks.forEach((b, i) => {
    if (b.anchor) anchorLine.set(b.anchor, Math.max(0, blockStart[i]))
  })

  // 「空壳页」判定：不是你的代码坏了，是这个页面要 JS。
  // 不用「文字少于 N 字」一刀切 —— 那会把 example.com 这种真正的短页也判成空壳。
  const trimLen = text.trim().length
  const needsJs =
    trimLen < 60
      ? scriptCount > 0 || htmlLen > 8000
      : trimLen < 200 && scriptCount >= 5 && htmlLen > 40000
  if (needsJs) {
    const notice =
      renderMode === "edge"
        ? "⚠ Edge 渲染完这一页也几乎没有正文（可能需要登录/交互，或内容是图片）。"
        : "⚠ 正文近乎为空 —— 这个页面依赖 JavaScript。按 Ctrl+E 用 Edge 渲染。"
    lines.unshift([], [{ t: notice, w: strWidth(notice), fg: C.gold }], [])
    text = linesToText(lines)
  }

  const idx = indexLines(lines)

  return {
    url: finalUrl,
    title: ex.title || finalUrl,
    trimmed: ex.trimmed,
    full,
    lines,
    blocks: ex.blocks,
    links: ex.links,
    fields: ex.fields,
    forms: ex.forms,
    anchorLine,
    renderMode,
    needsJs,
    ...idx,
    textLen: text.length,
    metrics: {
      bytes,
      fetchMs: m1 - m0,
      parseMs: m2 - m1,
      extractMs: m3 - m2,
      layoutMs: m4 - m3,
      totalMs: performance.now() - m0,
      revalidated,
      status,
    },
  }
}
async function runDump(url, flags) {
  const width = flags.width || Number(process.env.COLUMNS) || 100
  const jar = createJar()
  jar.load()
  const emit = (s) => {
    if (flags.out) fs.writeFileSync(flags.out, s, "utf8")
    else process.stdout.write(s)
  }
  try {
    let page = await loadPage(url, width, { jar, viaBrowser: flags.browser, full: flags.full })
    if (flags.images && !page.error) {
      const cache = new Map()
      const media = collectMedia(page.blocks)
      await hydrateMedia(media, { pageUrl: page.url, jar, cache, maxCols: Math.max(20, width - 4), maxRows: 22 })
      page = {
        ...page,
        lines: layoutDetailed(page.blocks, width, { imageFor: (m) => cache.get(m.src) || null }).lines,
        imagesLoaded: [...cache.values()].filter(Boolean).length,
      }
    }
    if (flags.links) {
      let s = ""
      for (const l of page.links) s += `${l.id}\t${l.text || ""}\t${l.href}\n`
      emit(s)
      return
    }
    emit(linesToText(page.lines) + "\n")
    if (flags.stats) {
      const m = page.metrics
      const mem = process.memoryUsage()
      const maxRss = process.resourceUsage().maxRSS / 1024
      const report =
        `\n[stats] ${page.url}\n` +
        `  渲染     ${page.renderMode === "edge" ? "Edge（执行 JS）" : "HTTP"}\n` +
        `  HTTP     ${m.status}  ${(m.bytes / 1024).toFixed(0)}KB  ${m.fetchMs.toFixed(0)}ms` +
        (m.revalidated ? "  (304 复用)" : "") +
        `\n  解析     ${m.parseMs.toFixed(0)}ms\n  提取     ${m.extractMs.toFixed(0)}ms\n` +
        `  排版     ${m.layoutMs.toFixed(0)}ms\n  合计     ${m.totalMs.toFixed(0)}ms\n` +
        `  行数     ${page.lines.length}\n  链接     ${page.links.length}\n` +
        `  字段     ${(page.fields || []).length}（表单 ${(page.forms || []).length}）\n` +
        `  锚点     ${(page.anchorLine || new Map()).size}\n` +
        (flags.images ? `  图片     ${page.imagesLoaded || 0} 张已渲染\n` : "") +
        `  Cookie   ${jar.size}\n` +
        (page.trimmed ? `  正文     保留 ${(page.trimmed.ratio * 100).toFixed(0)}%（副栏 ${page.trimmed.removed} 字符已丢弃）\n` : "") +
        `  RSS      ${(mem.rss / 1048576).toFixed(1)}MB (峰值 ${maxRss.toFixed(1)}MB) heap ${(mem.heapUsed / 1048576).toFixed(1)}MB ext ${(mem.external / 1048576).toFixed(1)}MB\n`
      if (flags.out) fs.writeFileSync(flags.out + ".stats", report, "utf8")
      else console.error(report)
    }
  } catch (e) {
    console.error(`[错误] ${e.message}`)
    process.exitCode = 1
  } finally {
    jar.save()
    shutdownBrowser()
  }
}

// ── TUI ───────────────────────────────────────────────────────

function runTui(startUrl, flags = {}) {
  const term = createTerm()
  const out = process.stdout

  const state = {
    url: "",
    title: "",
    lines: [],
    links: [],
    fields: [],
    forms: [],
    fieldById: new Map(),
    linkOrder: [],
    linkLine: new Map(),
    fieldLine: new Map(),
    focusOrder: [],
    anchorLine: new Map(),
    focus: { kind: 0, id: 0 },
    scroll: 0,
    history: [],
    hidx: -1,
    status: "",
    loading: false,
    mode: "page",
    prompt: null,
    input: null,
    find: { q: "", hits: [], idx: 0 },
    page: null,
    tabs: [],
    tabIdx: 0,
    fullPage: false,
    imagesOn: false,
  }
  const jar = createJar()
  jar.load()
  const prefs = loadPrefs()
  state.imagesOn = !!prefs.imagesOn
  state.fullPage = !!prefs.fullPage
  // 图片按需加载：默认全是占位符，:images 打开才下载/解码
  const imageCache = new Map()
  let imageSeq = 0
  let loadSeq = 0

  const hasTabBar = () => state.tabs.length > 1

  const W = () => term.width
  const H = () => term.height
  const pageRows = () => Math.max(3, H() - 2 - (hasTabBar() ? 1 : 0))
  const pageWidth = () => Math.max(20, W())

  function maxScroll() {
    return Math.max(0, state.lines.length - pageRows())
  }

  function clampScroll() {
    state.scroll = Math.max(0, Math.min(state.scroll, maxScroll()))
  }

  const scrollBy = (dy) => {
    state.scroll += dy
    state.status = ""
    clampScroll()
  }

  // 同一 URL 再回来时接着上次的位置读（前进/后退时尤其需要）
  const scrollMemo = new Map()
  function rememberScroll() {
    if (!state.url || state.page?.error) return
    scrollMemo.delete(state.url)
    scrollMemo.set(state.url, state.scroll)
    while (scrollMemo.size > 200) scrollMemo.delete(scrollMemo.keys().next().value)
  }

  // ── 图片：按需下载 + 解码 + 渲染 ────────────────────────────

  async function hydrateImages() {
    const page = state.page
    if (!page || page.error || !page.blocks) return
    const media = collectMedia(page.blocks)
    const seq = ++imageSeq
    await hydrateMedia(media, {
      pageUrl: page.url,
      jar,
      cache: imageCache,
      maxCols: Math.min(72, pageWidth() - 4),
      maxRows: 22,
      onProgress: (done, total) => {
        if (seq !== imageSeq) return
        state.status = `图片 ${done}/${total}…`
        draw()
      },
    })
    if (seq !== imageSeq || state.page !== page) return
    relayout()
    state.status = `${media.length} 张图已就绪`
    draw()
  }

  function toggleImages() {
    state.imagesOn = !state.imagesOn
    savePrefs({ imagesOn: state.imagesOn, fullPage: state.fullPage })
    if (!state.imagesOn) {
      imageSeq++
      relayout()
      state.status = "图片已关闭（恢复占位符）"
      return draw()
    }
    state.status = "开始加载图片…"
    draw()
    hydrateImages()
  }

  function setTermTitle(t) {
    const clean = String(t || "").replace(/[\x00-\x1f\x7f]/g, " ").slice(0, 120)
    out.write(`\x1b]0;${clean}\x07`)
  }

  // ── 屏幕装配 ──

  function chromeRun(t, fg, bg, a) {
    return { t, w: strWidth(t), fg, bg, a }
  }

  function headerRow() {
    const w = W()
    const title = state.title || "edge-tui"
    const edgeTag = state.renderMode === "edge" ? "⚡" : ""
    const host = state.url.replace(/^https?:\/\//, "")
    const leftMax = Math.max(8, Math.floor(w * 0.55))
    const left = truncateByWidth(title, leftMax)
    const right = truncateLeft(host, Math.max(0, w - strWidth(left) - 4 - (edgeTag ? 2 : 0)))
    const padN = Math.max(1, w - 1 - strWidth(left) - strWidth(right) - 1 - (edgeTag ? 2 : 0))
    return [
      chromeRun(" ", C.fg, C.chrome),
      chromeRun(left, C.fg, C.chrome, "1"),
      ...(edgeTag ? [chromeRun(" " + edgeTag, C.gold, C.chrome)] : []),
      chromeRun(" ".repeat(padN), C.fg, C.chrome),
      chromeRun(right, C.weak, C.chrome),
      chromeRun(" ", C.fg, C.chrome),
    ]
  }

  function fieldDesc(f) {
    if (!f) return "输入框"
    return f.name || f.placeholder || f.label || (f.kind === "textarea" ? "多行输入" : "输入框")
  }

  function footerRow() {
    const w = W()
    let left
    if (state.mode === "prompt" && state.prompt) {
      left = `${state.prompt.label} ${state.prompt.value}▏`
    } else if (state.mode === "find") {
      left = `/ ${state.find.q}▏`
    } else if (state.mode === "input" && state.input) {
      const f = state.input.field
      left = `输入「${fieldDesc(f)}」: ${f.value}▏  （Enter 提交 · Esc 完成 · Ctrl+U 清空）`
    } else if (state.loading) {
      left = "加载中…"
    } else if (state.focus.kind === "field") {
      const f = state.fieldById.get(state.focus.id)
      left = `${fieldDesc(f)} — Enter 输入${f && f.kind === "submit" ? " / 提交" : ""}`
    } else if (state.focus.kind === "link") {
      const l = state.links.find((x) => x.id === state.focus.id)
      left = l ? `→ ${truncateByWidth(l.href, Math.max(10, w - 30))}` : ""
    } else {
      left = "j/k 滚动 · Tab 选择 · o 地址 · t 新标签 · / 查找 · ? 帮助 · q 退出"
    }
    left = truncateByWidth(left, Math.max(0, w - 12))

    let right
    if (state.loading) right = ""
    else if (state.mode === "find" && state.find.q) {
      right = state.find.hits.length ? `${state.find.idx + 1}/${state.find.hits.length}` : "无命中"
    } else if (state.mode === "prompt" && state.prompt && state.prompt.complete) {
      right = state.prompt.matches ? `Tab 补全 ${state.prompt.mi + 1}/${state.prompt.matches.length}` : "Tab 补全"
    } else if (state.mode === "input") {
      right = "Enter 提交"
    } else if (maxScroll() > 0) {
      const pct = Math.round((state.scroll / maxScroll()) * 100)
      right = state.scroll === 0 ? `顶 ${pct}%` : state.scroll >= maxScroll() ? `底 ${pct}%` : `${pct}%`
    } else {
      right = state.page ? `${state.links.length}链接${state.fields.length ? " " + state.fields.length + "字段" : ""}` : ""
    }
    if (state.status && state.mode === "page") right = state.status
    right = truncateByWidth(right, Math.max(0, w - strWidth(left) - 1))
    const padN = Math.max(0, w - strWidth(left) - strWidth(right) - 1)
    return [
      chromeRun(" " + left, C.dim, C.bgDeep),
      chromeRun(" ".repeat(padN), C.dim, C.bgDeep),
      chromeRun(right, C.weak, C.bgDeep),
      chromeRun(" ", C.dim, C.bgDeep),
    ]
  }

  // 查找高亮：只在可见行上做，按字符切 run
  function highlightFound(line, isCurrent) {
    const q = state.find.q
    if (!state.find.hits.length) return line
    const full = lineText(line)
    const lowFull = full.toLowerCase()
    const lowQ = q.toLowerCase()
    const marks = []
    let at = 0
    for (;;) {
      const k = lowFull.indexOf(lowQ, at)
      if (k < 0) break
      marks.push([k, k + q.length])
      at = k + Math.max(1, q.length)
    }
    if (!marks.length) return line
    const outr = []
    let pos = 0
    let mi = 0
    for (const r of line) {
      let t = r.t
      let off = pos
      const end = pos + t.length
      while (t.length) {
        while (mi < marks.length && marks[mi][1] <= off) mi++
        if (mi >= marks.length || marks[mi][0] >= end) {
          outr.push({ ...r, t, w: strWidth(t) })
          break
        }
        const [m0, m1] = marks[mi]
        if (off < m0) {
          const head = t.slice(0, m0 - off)
          outr.push({ ...r, t: head, w: strWidth(head) })
          t = t.slice(head.length)
          off += head.length
          continue
        }
        const cut = Math.min(m1, end)
        const mid = t.slice(0, cut - off)
        outr.push({ ...r, t: mid, w: strWidth(mid), bg: isCurrent ? C.accent : C.gold, fg: C.bg })
        t = t.slice(mid.length)
        off += mid.length
        if (off >= m1) mi++
      }
      pos = end
    }
    return outr
  }

  function focusRuns(line) {
    const f = state.focus
    if (!f.id) return line
    const key = f.kind === "link" ? "link" : "field"
    let touched = null
    for (let i = 0; i < line.length; i++) {
      const r = line[i]
      if (r.src?.[key] === f.id && r.bg === undefined) {
        if (!touched) touched = line.slice()
        touched[i] = { ...r, bg: C.gold, fg: C.bg, a: "1" }
      }
    }
    return touched || line
  }

  function bodyRows() {
    const rows = []
    const start = state.scroll
    const end = Math.min(state.lines.length, start + pageRows())
    for (let i = start; i < end; i++) {
      let line = state.lines[i]
      if (state.find.q && state.find.hits.length) line = highlightFound(line, i === state.find.hits[state.find.idx])
      line = focusRuns(line)
      rows.push(line)
    }
    while (rows.length < pageRows()) rows.push([])
    return rows
  }

  function tabBarRow() {
    const w = W()
    const runs = []
    let used = 1
    runs.push(chromeRun(" ", C.fg, C.chromeAlt))
    for (let i = 0; i < state.tabs.length; i++) {
      const t = state.tabs[i]
      const label = ` ${i + 1}:${truncateByWidth(t.title || t.url || "新标签页", 18)} `
      if (used + strWidth(label) > w - 1) break
      used += strWidth(label)
      const active = i === state.tabIdx
      runs.push(chromeRun(label, active ? C.bg : C.dim, active ? C.gold : C.chromeAlt, active ? "1" : undefined))
    }
    runs.push(chromeRun(" ".repeat(Math.max(0, w - used)), C.dim, C.chromeAlt))
    return runs
  }

  function draw() {
    const bar = hasTabBar() ? [tabBarRow()] : []
    if (state.mode === "help") {
      const helpLines = HELP.map((t) => [{ t, w: strWidth(t), fg: C.fg }])
      const rows = []
      for (let i = 0; i < pageRows(); i++) rows.push(helpLines[i] || [])
      term.render([headerRow(), ...bar, ...rows, footerRow()])
      return
    }
    term.render([headerRow(), ...bar, ...bodyRows(), footerRow()])
  }

  // ── 导航 ──

  function applyPage(page) {
    state.page = page
    state.url = page.url
    state.title = page.title
    state.lines = page.lines
    state.links = page.links || []
    state.fields = page.fields || []
    state.forms = page.forms || []
    state.fieldById = new Map(state.fields.map((f) => [f.id, f]))
    state.anchorLine = page.anchorLine || new Map()
    state.linkOrder = page.linkOrder || []
    state.linkLine = page.linkLine || new Map()
    state.fieldLine = page.fieldLine || new Map()
    state.focusOrder = page.focusOrder || []
    state.focus = { kind: 0, id: 0 }
    state.scroll = 0
    state.find = { q: "", hits: [], idx: 0 }
    state.renderMode = page.renderMode || "http"
    state.fullPage = !!page.full
  }

  // 只重排，不重新抓取：改表单值、终端宽度变化都走这里
  function relayout() {
    const page = state.page
    if (!page || page.error || !page.blocks) return
    const { lines, blockStart } = layoutDetailed(page.blocks, pageWidth(), {
      fieldText: (fid) => {
        const f = state.fieldById.get(fid)
        if (state.mode === "input" && state.input && state.input.field === f) return fieldTextWithCaret(f, state.input.pos)
        return fieldTextOf(f)
      },
      imageFor: (media) => (state.imagesOn && media && media.src ? imageCache.get(media.src) || null : null),
    })
    const anchorLine = new Map()
    page.blocks.forEach((b, i) => {
      if (b.anchor) anchorLine.set(b.anchor, Math.max(0, blockStart[i]))
    })
    state.lines = lines
    state.anchorLine = anchorLine
    page.lines = lines
    Object.assign(state, indexLines(lines))
    // 行变了，查找命中也要跟着重算（比如刚在字段里打了字）
    if (state.find.q) {
      const q = state.find.q.toLowerCase()
      const hits = []
      for (let i = 0; i < lines.length; i++) if (lineText(lines[i]).toLowerCase().includes(q)) hits.push(i)
      state.find.hits = hits
      state.find.idx = Math.min(state.find.idx, Math.max(0, hits.length - 1))
    }
  }

  async function load(url, { history = "push", force = false, method = "GET", body = "", viaBrowser = false, autoTry = true, full = state.fullPage, scrollTo = null } = {}) {
    // 同文档导航（页内锚点、或回到同一页）不重新抓：只挪滚动位置。
    // 浏览器的行为也是如此，而且这样「目录 → 点回来」不会白付一次网络。
    if (!viaBrowser && !force && method === "GET" && state.url && sameDocumentAs(url, state.url)) {
      const frag = fragmentOf(url)
      rememberScroll()
      state.mode = "page"
      state.input = null
      state.url = url
      if (history === "push") {
        state.history = state.history.slice(0, state.hidx + 1)
        state.history.push(url)
        state.hidx = state.history.length - 1
      } else if (history === "replace") {
        state.history[state.hidx] = url
      }
      const memo = scrollMemo.get(url)
      const at = frag ? state.anchorLine?.get(frag) : undefined
      state.scroll = memo !== undefined ? memo : at !== undefined ? Math.max(0, at - 2) : 0
      clampScroll()
      state.status = frag ? `#${frag}` : ""
      saveTab()
      draw()
      return
    }

    const my = ++loadSeq
    const myTab = state.tabs[state.tabIdx]
    rememberScroll()
    state.loading = true
    state.status = viaBrowser ? "正在用 Edge 渲染…" : ""
    state.mode = "page"
    state.input = null
    state.renderMode = viaBrowser ? "edge" : "http"
    draw()
    let page
    try {
      page = await loadPage(url, pageWidth(), { force, method, body, jar, viaBrowser, full })
    } catch (e) {
      page = errorPage(url, e)
      if (e?.code === "NO_BROWSER" || /Edge|CDP|WebSocket/.test(e?.message || "")) page.browserFailed = true
    }
    if (my !== loadSeq || state.tabs[state.tabIdx] !== myTab) return
    state.loading = false

    // 空壳页 + 允许自动升级 + 本机有 Edge → 自动再跑一遍 JS
    if (
      autoTry &&
      !viaBrowser &&
      !page.error &&
      page.needsJs &&
      flags.auto &&
      findEdge()
    ) {
      state.status = "正文为空，改用 Edge 渲染…"
      draw()
      return load(page.url, { history: "keep", viaBrowser: true, autoTry: false })
    }

    applyPage(page)
    if (!page.error) recordHistory(page.url, page.title)
    const frag = fragmentOf(page.url)
    const anchorAt = frag ? page.anchorLine?.get(frag) : undefined
    const remembered = scrollMemo.get(page.url)
    const want =
      scrollTo !== null && scrollTo !== undefined
        ? scrollTo
        : remembered !== undefined
          ? remembered
          : anchorAt !== undefined
            ? anchorAt - 2
            : 0
    state.scroll = Math.max(0, Math.min(want, maxScroll()))
    if (history === "push") {
      state.history = state.history.slice(0, state.hidx + 1)
      state.history.push(page.url)
      state.hidx = state.history.length - 1
    } else if (history === "replace") {
      state.history[state.hidx] = page.url
    }
    const m = page.metrics
    const tag = page.renderMode === "edge" ? "Edge " : ""
    state.status = page.error
      ? "失败"
      : `${tag}${(m.bytes / 1024).toFixed(0)}KB ${m.totalMs.toFixed(0)}ms${m.revalidated ? " 304" : ""}${page.trimmed ? " ·裁副栏" : ""}`
    setTermTitle(`${page.title || page.url} — edge-tui`)
    saveTab()
    draw()
    if (state.imagesOn && !page.error) hydrateImages()
  }

  function errorPage(url, e) {
    const msg = `加载失败：${url}`
    const detail = friendlyError(e)
    const lines = [
      [{ t: msg, w: strWidth(msg), fg: C.err, a: "1" }],
      [],
      [{ t: detail, w: strWidth(detail), fg: C.dim }],
      [],
      [{ t: "b 后退 · o 换个地址 · r 重试 · q 退出", w: strWidth("b 后退 · o 换个地址 · r 重试 · q 退出"), fg: C.weak }],
    ]
    return {
      url,
      title: "错误",
      lines,
      blocks: [],
      links: [],
      fields: [],
      forms: [],
      linkOrder: [],
      linkLine: new Map(),
      fieldLine: new Map(),
      focusOrder: [],
      anchorLine: new Map(),
      textLen: 0,
      metrics: { bytes: 0, totalMs: 0, status: 0, revalidated: false },
      error: true,
    }
  }

  function friendlyError(e) {
    const code = e?.code || e?.cause?.code || ""
    const map = {
      ENOTFOUND: "域名解析失败（DNS）——检查网址或网络",
      EAI_AGAIN: "DNS 临时失败——稍后重试",
      ECONNREFUSED: "连接被拒绝——服务端没在监听",
      ECONNRESET: "连接被重置——可能被防火墙/代理中断",
      ETIMEDOUT: "连接超时——网络不通或站点太慢",
      CERT_HAS_EXPIRED: "证书已过期",
      DEPTH_ZERO_SELF_SIGNED_CERT: "自签名证书（已拒绝）",
      ERR_TLS_CERT_ALTNAME_INVALID: "证书域名不匹配",
    }
    if (map[code]) return `${e.message}（${map[code]}）`
    if (e?.status === 401) return "HTTP 401：需要登录"
    if (e?.status === 403) return "HTTP 403：被站点拒绝（可能需要 Cookie/UA，或触发了反爬）"
    if (e?.status === 404) return "HTTP 404：页面不存在"
    if (e?.status === 429) return "HTTP 429：请求过于频繁（限流）"
    if (e?.status >= 500) return `HTTP ${e.status}：站点服务端错误`
    return String(e?.message || e)
  }

  function needJsNotice(page) {
    if (page.textLen >= 200) return
    const line = "⚠ 正文近乎为空 —— 这个页面可能依赖 JavaScript。v2 不执行 JS，请换一个入口或等浏览器后端（M3）。"
    page.lines.unshift([], [{ t: line, w: strWidth(line), fg: C.gold }], [])
  }

  function openLink(id) {
    const l = state.links.find((x) => x.id === id)
    if (!l) return
    // 同文档（含 #锚点）由 load() 走「不重抓、只移动位置」的快路径
    load(l.href, { history: "push" })
  }

  function scrollToFocus(item) {
    const ln = item.kind === "link" ? state.linkLine.get(item.id) : state.fieldLine.get(item.id)
    if (ln === undefined) return
    const r = pageRows()
    if (ln < state.scroll || ln >= state.scroll + r) {
      state.scroll = Math.max(0, Math.min(ln - Math.floor(r / 3), maxScroll()))
    }
  }

  function cycleFocus(dir) {
    const order = state.focusOrder
    if (!order.length) return
    const cur = state.focus
    const i = order.findIndex((x) => x.kind === cur.kind && x.id === cur.id)
    let n
    if (i < 0) n = dir > 0 ? 0 : order.length - 1
    else n = (i + dir + order.length) % order.length
    state.focus = { kind: order[n].kind, id: order[n].id }
    scrollToFocus(order[n])
  }

  function focusFirstField() {
    const item = state.focusOrder.find((x) => x.kind === "field" && fieldAcceptsText(state.fieldById.get(x.id)))
    if (!item) return false
    state.focus = { kind: "field", id: item.id }
    scrollToFocus(item)
    return true
  }

  function fieldAcceptsText(f) {
    return !!f && (f.kind === "text" || f.kind === "textarea")
  }

  function enterInput(f) {
    if (!fieldAcceptsText(f)) return
    state.mode = "input"
    state.input = { field: f, pos: endPos(f.value) }
    state.focus = { kind: "field", id: f.id }
    draw()
  }

  function commitInput() {
    state.mode = "page"
    state.input = null
    state.status = ""
    relayout()
    clampScroll()
    draw()
  }

  function submitForm(f) {
    const form = f && f.form ? state.forms.find((x) => x.id === f.form) : null
    if (!form) {
      state.status = "这个输入框没有所属表单"
      return draw()
    }
    const params = collectParams(form, (fid) => state.fieldById.get(fid))
    if (form.method === "post") {
      load(form.action, { history: "push", method: "POST", body: encodeParams(params) })
    } else {
      load(buildGetUrl(form.action, params), { history: "push" })
    }
  }

  function activateFocus() {
    const f = state.focus
    if (!f.id) {
      state.status = "先用 Tab 选中链接或输入框"
      return
    }
    if (f.kind === "link") {
      const l = state.links.find((x) => x.id === f.id)
      if (l) load(l.href, { history: "push" })
      return
    }
    const field = state.fieldById.get(f.id)
    if (!field) return
    if (field.kind === "submit") return submitForm(field)
    if (field.kind === "check" || field.kind === "radio") {
      field.value = field.value ? "" : field.value === "" ? "on" : ""
      relayout()
      draw()
      return
    }
    if (fieldAcceptsText(field)) return enterInput(field)
    // select：循环切换选项
    if (field.kind === "select" && field.options.length) {
      const i = field.options.findIndex((o) => o.value === field.value)
      field.value = field.options[(i + 1) % field.options.length].value
      relayout()
      draw()
    }
  }

  function inputKey(ev) {
    const f = state.input.field
    const cpLen = () => Array.from(f.value || "").length
    const applyEdit = (next) => {
      if (f.maxlength && f.maxlength > 0 && Array.from(next.value).length > f.maxlength) return
      f.value = next.value
      state.input.pos = next.pos
      relayout()
      scrollToFocus({ kind: "field", id: f.id })
      draw()
    }

    if (ev.name === "escape") return commitInput()
    if (ev.name === "return") {
      state.mode = "page"
      state.input = null
      relayout()
      clampScroll()
      submitForm(f)
      return
    }
    if (ev.name === "tab" || ev.name === "shift-tab") {
      relayout()
      const dir = ev.name === "tab" ? 1 : -1
      state.mode = "page"
      state.input = null
      cycleFocus(dir)
      draw()
      return
    }
    if (ev.name === "left") return applyEdit({ value: f.value, pos: moveLeft(f.value, state.input.pos) })
    if (ev.name === "right") return applyEdit({ value: f.value, pos: moveRight(f.value, state.input.pos) })
    if (ev.name === "home") return applyEdit({ value: f.value, pos: 0 })
    if (ev.name === "end") return applyEdit({ value: f.value, pos: cpLen() })
    if (ev.name === "backspace") return applyEdit(backspaceAt(f.value, state.input.pos))
    if (ev.name === "delete") return applyEdit(deleteAt(f.value, state.input.pos))
    if (ev.name === "paste") {
      const text = ev.text.replace(/[\r\n]+/g, " ")
      return applyEdit(insertText(f.value, state.input.pos, text))
    }
    if (ev.name === "char") {
      if (ev.ctrl && (ev.sequence === "u" || ev.sequence === "U")) return applyEdit({ value: "", pos: 0 })
      if (ev.ctrl && (ev.sequence === "a" || ev.sequence === "A")) return applyEdit({ value: f.value, pos: 0 })
      if (ev.ctrl && (ev.sequence === "e" || ev.sequence === "E")) return applyEdit({ value: f.value, pos: cpLen() })
      if (ev.ctrl) return
      return applyEdit(insertText(f.value, state.input.pos, ev.sequence))
    }
  }

  function gotoFind(i) {
    const f = state.find
    if (!f.hits.length) return
    f.idx = (i + f.hits.length) % f.hits.length
    const ln = f.hits[f.idx]
    const r = pageRows()
    if (ln < state.scroll || ln >= state.scroll + r) state.scroll = Math.max(0, Math.min(ln - 2, maxScroll()))
    state.status = `命中 ${f.idx + 1}/${f.hits.length}`
  }

  function runFind(q) {
    const needle = q.toLowerCase()
    const hits = []
    if (needle) {
      for (let i = 0; i < state.lines.length; i++) {
        if (lineText(state.lines[i]).toLowerCase().includes(needle)) hits.push(i)
      }
    }
    state.find = { q, hits, idx: 0 }
    if (hits.length) {
      // 从当前滚动位置往下找（浏览器行为），找不到再回到第一个
      const at = hits.findIndex((ln) => ln >= state.scroll)
      gotoFind(at >= 0 ? at : 0)
    }
    else state.status = "无命中"
  }

  // ── 按键 ──

  function startPrompt(label, value, onEnter, opts = {}) {
    state.mode = "prompt"
    state.prompt = { label, value, onEnter, complete: !!opts.complete, matches: null, mi: -1 }
    draw()
  }

  function promptMatches(p) {
    if (!p.matches) {
      const pool = completionPool(listHistory(200), listBookmarks())
      p.matches = suggestUrls(p.value, pool)
      p.mi = -1
    }
    return p.matches
  }

  const resetMatches = (p) => {
    p.matches = null
    p.mi = -1
  }

  function promptKey(ev) {
    const p = state.prompt
    if (ev.name === "escape") {
      state.mode = "page"
      state.prompt = null
      draw()
      return
    }
    if (ev.name === "return") {
      const v = p.value.trim()
      const fn = p.onEnter
      state.mode = "page"
      state.prompt = null
      if (v) fn(v)
      else draw()
      return
    }
    if (ev.name === "tab" && p.complete) {
      const m = promptMatches(p)
      if (m.length) {
        p.mi = (p.mi + 1) % m.length
        p.value = m[p.mi]
      }
      draw()
      return
    }
    if (ev.name === "backspace") {
      p.value = p.value.slice(0, -1)
      resetMatches(p)
      draw()
      return
    }
    if (ev.name === "paste") {
      p.value += ev.text.replace(/[\r\n]+/g, " ")
      resetMatches(p)
      draw()
      return
    }
    if (ev.name === "char" && ev.sequence && !ev.ctrl) {
      p.value += ev.sequence
      resetMatches(p)
      draw()
    }
  }

  function findKey(ev) {
    const f = state.find
    if (ev.name === "escape") {
      state.mode = "page"
      state.find = { q: "", hits: [], idx: 0 }
      draw()
      return
    }
    if (ev.name === "return") {
      state.mode = "page"
      runFind(f.q)
      draw()
      return
    }
    if (ev.name === "backspace") {
      f.q = f.q.slice(0, -1)
      draw()
      return
    }
    if (ev.name === "char" && ev.sequence && !ev.ctrl) {
      f.q += ev.sequence
      draw()
    }
  }

  function pageKey(ev) {
    const half = Math.max(1, Math.floor(pageRows() / 2))
    const full = pageRows()
    const ch = ev.name === "char" ? ev.sequence : ""
    if (ev.name === "ctrl-c") return quit()
    if (ev.name === "escape") {
      state.focus = { kind: 0, id: 0 }
      state.status = ""
      draw()
      return
    }
    switch (ev.name) {
      case "down":
        scrollBy(1)
        break
      case "up":
        scrollBy(-1)
        break
      case "pagedown":
        scrollBy(full)
        break
      case "pageup":
        scrollBy(-full)
        break
      case "home":
        state.scroll = 0
        state.status = ""
        break
      case "end":
        state.scroll = maxScroll()
        state.status = ""
        break
      case "tab":
        state.status = ""
        cycleFocus(1)
        break
      case "shift-tab":
        state.status = ""
        cycleFocus(-1)
        break
      case "right":
        return go(1)
      case "left":
        return go(-1)
      case "backspace":
        return go(-1)
      case "return":
        return activateFocus()
      case "char":
        break
      default:
        return
    }

    if (ev.name === "char") {
      const ctrl = !!ev.ctrl
      if (ctrl && (ch === "l" || ch === "L")) return startPrompt(":", state.url, (v) => load(normalizeUrl(v, state.url)), { complete: true })
      if (ctrl && (ch === "r" || ch === "R")) return reload(false)
      if (ctrl && (ch === "f" || ch === "F")) return startFind()
      if (ctrl && (ch === "t" || ch === "T")) return newTab()
      if (ctrl && ch === "e") return upgradeToBrowser()
      if (ctrl && (ch === "w" || ch === "W")) return closeTab()
      if (ctrl && ev.name === "char" && /^[1-9]$/.test(ch)) return switchTab(Number(ch) - 1)
      if (!ctrl) {
        if (ch === "j") scrollBy(1)
        else if (ch === "k") scrollBy(-1)
        else if (ch === "d") {
          if (state.page?.virtual && state.page.listKind) return deleteVirtualEntry()
          scrollBy(half)
        }
        else if (ch === "u") scrollBy(-half)
        else if (ch === " ") scrollBy(full)
        else if (ch === "g") {
          state.scroll = 0
          state.status = ""
        } else if (ch === "G") {
          state.scroll = maxScroll()
          state.status = ""
        } else if (ch === "b") return go(-1)
        else if (ch === "f") return go(1)
        else if (ch === "r") return reload(false)
        else if (ch === "R") return reload(true)
        else if (ch === "o") return startPrompt(":", "", (v) => load(normalizeUrl(v, state.url)), { complete: true })
        else if (ch === "/") return startFind()
        else if (ch === "i") {
          if (focusFirstField()) {
            const f = state.fieldById.get(state.focus.id)
            state.status = ""
            return enterInput(f)
          }
          state.status = "本页没有可输入的字段"
          return draw()
        } else if (ch === "t") return newTab()
        else if (ch === "w") return closeTab()
        else if (ch === "[") return switchTab(state.tabIdx - 1)
        else if (ch === "]") return switchTab(state.tabIdx + 1)
        else if (ch === "y") return copyUrl()
        else if (ch === "B") {
          if (!state.url || state.page?.virtual) {
            state.status = "这个页面不能收藏"
            return draw()
          }
          const on = toggleBookmark(state.url, state.title)
          state.status = on ? "已收藏" : "已取消收藏"
          return draw()
        } else if (ch === ":") return startCommand()
        else if (ch === "n") return gotoFind(state.find.idx + (state.find.hits.length ? 1 : 0))
        else if (ch === "N") return gotoFind(state.find.idx - 1)
        else if (ch === "?") {
          state.mode = "help"
          return draw()
        } else if (ch === "q") return quit()
        else if (/^[1-9]$/.test(ch) && state.tabs.length >= Number(ch)) {
          return switchTab(Number(ch) - 1)
        } else return
      } else return
    }

    clampScroll()
    draw()
  }

  function startFind() {
    state.mode = "find"
    state.find = { q: "", hits: [], idx: 0 }
    draw()
  }

  function go(dir) {
    const next = state.hidx + dir
    if (next < 0 || next >= state.history.length) {
      state.status = dir < 0 ? "没有更早的页面" : "没有更新的页面"
      return draw()
    }
    state.hidx = next
    load(state.history[next], { history: "keep" })
  }

  function reload(force) {
    if (!state.url) return
    load(state.url, { history: "keep", force })
  }

  function quit() {
    saveSessionNow()
    flushStore()
    jar.save()
    shutdownBrowser()
    out.write(MOUSE_OFF + BRACKET_PASTE_OFF)
    term.destroy()
    out.write(ALT_OFF)
    process.exit(0)
  }

  // ── 标签页：每个标签是一份完整的内存快照，切换不重新抓页 ──

  function freshTab(title) {
    return {
      url: "",
      title: title || "新标签页",
      lines: [],
      links: [],
      fields: [],
      forms: [],
      linkOrder: [],
      linkLine: new Map(),
      fieldLine: new Map(),
      focusOrder: [],
      anchorLine: new Map(),
      renderMode: "http",
      fullPage: false,
      focus: { kind: 0, id: 0 },
      scroll: 0,
      history: [],
      hidx: -1,
      page: null,
      find: { q: "", hits: [], idx: 0 },
      status: "",
    }
  }

  const TAB_KEYS = ["url", "title", "lines", "links", "fields", "forms", "linkOrder", "linkLine", "fieldLine", "focusOrder", "anchorLine", "renderMode", "fullPage", "page"]

  function saveTab() {
    const t = state.tabs[state.tabIdx]
    if (!t) return
    for (const k of TAB_KEYS) t[k] = state[k]
    t.focus = { ...state.focus }
    t.scroll = state.scroll
    t.history = state.history.slice()
    t.hidx = state.hidx
    t.find = { ...state.find, hits: state.find.hits.slice() }
    t.status = state.status
  }

  function restoreTab() {
    const tabs = state.tabs
    const tabIdx = state.tabIdx
    const t = tabs[tabIdx]
    if (!t) return
    Object.assign(state, t)
    state.tabs = tabs
    state.tabIdx = tabIdx
    state.fieldById = new Map((state.fields || []).map((f) => [f.id, f]))
    state.mode = "page"
    state.prompt = null
    state.input = null
    state.loading = false
  }

  function switchTab(i) {
    if (i < 0 || i >= state.tabs.length || i === state.tabIdx) return
    saveTab()
    state.tabIdx = i
    restoreTab()
    state.status = ""
    setTermTitle(`${state.title || state.url || "edge-tui"} — edge-tui`)
    // 会话恢复出来的标签只有 URL，没有内容 —— 第一次切过去才真正加载。
    // 先把 state.url 清掉：load() 会把「同文档导航」当成免抓取，那样会得到空页。
    if (!state.page && state.url) {
      const target = state.url
      const wantScroll = state.scroll || 0
      state.url = ""
      state.history = []
      state.hidx = -1
      load(target, { history: "push", scrollTo: wantScroll })
      saveSessionNow()
      return
    }
    draw()
    saveSessionNow()
    if (state.imagesOn && state.page && !state.page.error) hydrateImages()
  }

  // ── 会话：退出时存标签，启动时懒还原 ──────────────────────

  function sessionSnapshot() {
    const tabs = []
    state.tabs.forEach((t, i) => {
      const url = i === state.tabIdx ? state.url : t.url
      const title = i === state.tabIdx ? state.title : t.title
      const scroll = i === state.tabIdx ? state.scroll : t.scroll
      if (!url || url.startsWith("edge-tui://")) return
      tabs.push({ url, title: title || url, scroll: scroll || 0 })
    })
    const activeUrl = state.url
    let active = 0
    if (activeUrl) {
      const at = tabs.findIndex((t) => t.url === activeUrl)
      if (at >= 0) active = at
    }
    return { tabs: tabs.slice(0, 12), active }
  }

  function saveSessionNow() {
    const s = sessionSnapshot()
    if (s.tabs.length) saveSession(s)
  }

  function restoreLastSession() {
    if (flags.url) return false
    const s = loadSession()
    if (!s || !s.tabs.length) return false
    state.tabs = s.tabs.map((t) => {
      const tab = freshTab(t.title)
      tab.url = t.url
      tab.scroll = t.scroll || 0
      return tab
    })
    state.tabIdx = Math.min(Math.max(0, s.active), state.tabs.length - 1)
    restoreTab()
    // imagesOn / fullPage 是全局偏好，从 prefs.json 来，不从会话覆盖
    const cur = state.tabs[state.tabIdx]
    // 同上：清掉 url，避免被当成本文档导航
    const wantScroll = cur.scroll || 0
    state.url = ""
    load(cur.url, { history: "push", full: state.fullPage, scrollTo: wantScroll })
    return true
  }

  function newTab() {
    if (state.tabs.length >= 12) {
      state.status = "标签页上限 12"
      return draw()
    }
    startPrompt("新标签地址:", "", (v) => {
      saveTab()
      const t = freshTab("加载中…")
      state.tabs.splice(state.tabIdx + 1, 0, t)
      state.tabIdx++
      restoreTab()
      load(normalizeUrl(v, state.url), { history: "push" })
    }, { complete: true })
  }

  function closeTab() {
    if (state.tabs.length <= 1) return quit()
    const i = state.tabIdx
    state.tabs.splice(i, 1)
    state.tabIdx = Math.min(i, state.tabs.length - 1)
    restoreTab()
    state.status = ""
    draw()
  }

  function copyUrl() {
    if (!state.url) return
    const cmd = process.platform === "win32" ? "clip" : process.platform === "darwin" ? "pbcopy" : "xclip"
    const args = process.platform === "linux" ? ["-selection", "clipboard"] : []
    try {
      const p = execFile(cmd, args, (err) => {
        state.status = err ? "复制失败（缺少剪贴板工具）" : "网址已复制"
        draw()
      })
      p.stdin.end(state.url)
    } catch {
      state.status = "复制失败"
      draw()
    }
  }

  // ── 虚拟页：书签 / 历史 / 帮助列表 ──────────────────────────

  function makeListPage(title, entries, emptyHint, listKind) {
    const links = entries.map((e, i) => ({ id: i + 1, href: e.url, text: e.title || e.url }))
    const blocks = [
      {
        kind: "heading",
        level: 2,
        indent: 0,
        prefix: "",
        quote: 0,
        gap: 1,
        runs: [{ t: title, b: true, head: 2 }],
        level: 2,
      },
    ]
    if (!entries.length) {
      blocks.push({ kind: "flow", indent: 0, prefix: "", quote: 0, gap: 0, runs: [{ t: emptyHint, dim: true }], level: 0 })
    }
    entries.forEach((e, i) => {
      blocks.push({
        kind: "flow",
        indent: 0,
        prefix: "• ",
        quote: 0,
        gap: 0,
        runs: [{ t: e.title || e.url, link: i + 1 }],
        level: 0,
      })
      blocks.push({ kind: "flow", indent: 2, prefix: "", quote: 0, gap: 0, runs: [{ t: e.url, dim: true }], level: 0 })
    })
    const lines = layout(blocks, pageWidth())
    return {
      url: `edge-tui://${title}`,
      title,
      lines,
      blocks,
      links,
      fields: [],
      forms: [],
      anchorLine: new Map(),
      ...indexLines(lines),
      textLen: 1,
      metrics: { bytes: 0, totalMs: 0, status: 200, revalidated: false },
      virtual: true,
      listKind,
    }
  }

  function showVirtual(page) {
    rememberScroll()
    applyPage(page)
    state.status = ""
    saveTab()
    draw()
  }

  function showBookmarks() {
    showVirtual(makeListPage("书签", listBookmarks(), "还没有书签。在页面上按 B 收藏当前页。", "bookmarks"))
  }

  function showHistory() {
    showVirtual(makeListPage("历史", listHistory(100), "还没有历史记录。", "history"))
  }

  // 在书签/历史列表里删掉当前聚焦的一项
  function deleteVirtualEntry() {
    const page = state.page
    if (!page?.virtual || !page.listKind) return false
    const f = state.focus
    const link = f.kind === "link" ? state.links.find((l) => l.id === f.id) : null
    if (!link) {
      state.status = "先用 Tab 选中要删除的条目"
      draw()
      return true
    }
    const kind = page.listKind
    const ok = kind === "bookmarks" ? removeBookmark(link.href) : removeHistory(link.href)
    if (kind === "bookmarks") showBookmarks()
    else showHistory()
    state.status = ok ? "已删除" : "删除失败"
    draw()
    return true
  }

  function runCommand(line) {
    const parts = line.trim().split(/\s+/)
    const cmd = (parts[0] || "").toLowerCase()
    const arg = parts.slice(1).join(" ")
    switch (cmd) {
      case "b":
      case "bm":
      case "bookmark":
      case "bookmarks":
        return showBookmarks()
      case "h":
      case "history":
        return showHistory()
      case "o":
      case "open":
        if (arg) return load(normalizeUrl(arg, state.url))
        break
      case "q":
      case "quit":
        return quit()
      case "cookies":
      case "ck":
        if (arg === "clear") {
          jar.clear()
          jar.save()
          state.status = "已清除全部 Cookie"
        } else {
          state.status = `已存 ${jar.size} 条 Cookie（:cookies clear 清除）`
        }
        return draw()
      case "reload":
        return reload(false)
      case "browser":
      case "edge":
        return upgradeToBrowser()
      case "images":
      case "img":
        if (!state.url || state.page?.virtual) {
          state.status = "当前页没有图片"
          return draw()
        }
        return toggleImages()
      case "full":
        state.fullPage = !state.fullPage
        savePrefs({ imagesOn: state.imagesOn, fullPage: state.fullPage })
        state.status = state.fullPage ? "全文模式（不裁剪副栏）" : "正文模式（自动裁剪副栏）"
        if (state.url && !state.page?.virtual) return load(state.url, { history: "keep", full: state.fullPage })
        return draw()
      default:
        state.status = cmd ? `未知命令：${cmd}（可用 b / h / o <网址> / q）` : ""
        return draw()
    }
  }

  function startCommand() {
    startPrompt(":", "", (v) => runCommand(v))
  }

  function upgradeToBrowser() {
    if (!state.url || state.page?.virtual) {
      state.status = "当前页不能用 Edge 渲染"
      return draw()
    }
    if (!findEdge()) {
      state.status = "没找到 Edge / Chrome（可用 EDGE_TUI_EDGE_PATH 指定）"
      return draw()
    }
    load(state.url, { history: "keep", viaBrowser: true, autoTry: false })
  }

  function onMouse(ev) {
    if (!ev) return
    const kind = ev.kind
    if (kind === "wheelUp" || kind === "wheelDown") {
      scrollBy(kind === "wheelUp" ? -3 : 3)
      draw()
      return
    }
    if (kind !== "click" || ev.button !== 0) return
    const headerRows = 1 + (hasTabBar() ? 1 : 0)
    const rowIdx = ev.y - 1 - headerRows
    if (rowIdx < 0) return
    const rows = bodyRows()
    const hit = hitTestRows(rows, rowIdx, ev.x - 1)
    if (!hit) return
    if (hit.field) {
      const f = state.fieldById.get(hit.field)
      if (!f) return
      state.focus = { kind: "field", id: f.id }
      if (fieldAcceptsText(f)) enterInput(f)
      else {
        activateFocus()
        draw()
      }
      return
    }
    if (hit.link) {
      state.focus = { kind: "link", id: hit.link }
      openLink(hit.link)
    }
  }

  // ── 事件循环 ──

  const decoder = createKeyDecoder({ onMouse: classifyMouse })
  let escTimer = null

  function handleEvents(events) {
    for (const ev of events) {
      if (ev.name === "ctrl-c") {
        quit()
        continue
      }
      if (state.mode === "help") {
        if ((ev.name === "char" && (ev.sequence === "q" || ev.sequence === "?")) || ev.name === "escape" || ev.name === "return") {
          state.mode = "page"
          draw()
        }
        continue
      }
      if (ev.name === "mouse") {
        if (state.mode === "page") onMouse(ev)
        continue
      }
      if (state.mode === "prompt") promptKey(ev)
      else if (state.mode === "find") findKey(ev)
      else if (state.mode === "input") inputKey(ev)
      else pageKey(ev)
    }
  }

  process.stdin.setRawMode?.(true)
  process.stdin.resume()
  out.write(ALT_ON + MOUSE_ON + BRACKET_PASTE_ON)
  out.write("\x1b[?25l")

  process.stdin.on("data", (chunk) => {
    const events = decoder.push(chunk)
    if (decoder.pendingEscape()) {
      if (escTimer) clearTimeout(escTimer)
      escTimer = setTimeout(() => {
        escTimer = null
        const evs = decoder.flushEscape()
        if (evs.length) handleEvents(evs)
      }, 40)
    }
    if (events.length) handleEvents(events)
  })

  out.on("resize", () => {
    if (!state.page || state.page.error) return
    const saved = state.scroll
    relayout()
    state.scroll = saved
    clampScroll()
    term.clear()
    draw()
  })

  process.on("exit", () => {
    try {
      saveSessionNow()
      flushStore()
      jar.save()
      shutdownBrowser()
      out.write(MOUSE_OFF + BRACKET_PASTE_OFF + ALT_OFF)
    } catch {}
  })

  state.tabs = [freshTab("加载中…")]
  state.tabIdx = 0
  restoreTab()
  if (!restoreLastSession()) load(startUrl, { history: "push", full: !!flags.full })
}

if (!process.env.EDGE_TUI_NO_MAIN) main()

export { loadPage, runDump }
