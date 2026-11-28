// DOM 树 → 语义块序列
//
// 关键取舍：**不做 CSS 盒模型**。浏览器的几何值（x/y/w/h）对终端毫无意义，
// 真正决定「读得懂」的是语义：这是标题、这是正文、这是链接、这是表格。
// 所以按标签 + ARIA 定级，按文档顺序出块 —— w3m/lynx 走了 25 年的稳态路线。
// 代价是丢掉视觉版式（多栏、右对齐、绝对定位），换来零浏览器依赖。

const SKIP = new Set([
  "script", "style", "head", "template", "svg", "math", "iframe",
  "object", "embed", "audio", "video", "track", "source", "colgroup",
  "map", "area", "base", "meta", "link", "param", "dialog",
  // 站点外壳：菜单 / 页眉 / 页脚 / 侧栏。正文几乎不会放在这里，
  // 而它们在一屏里能占掉 80% —— 这是「打开就像网站导航」的头号原因。
  "nav", "footer", "aside",
])

const BLOCK = new Set([
  "address", "article", "aside", "blockquote", "body", "center", "details",
  "dd", "div", "dl", "dt", "fieldset", "figcaption", "figure", "footer",
  "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hgroup", "html",
  "li", "main", "menu", "nav", "ol", "p", "pre", "section", "summary",
  "table", "tbody", "td", "tfoot", "th", "thead", "tr", "ul", "caption",
])

const MAX_TEXT = 600_000
const MAX_LINKS = 4000

export function resolveUrl(base, href) {
  if (!href) return ""
  const h = href.trim()
  if (!h) return ""
  const low = h.toLowerCase()
  if (low.startsWith("javascript:") || low.startsWith("data:") || low.startsWith("blob:")) return ""
  if (low.startsWith("mailto:") || low.startsWith("tel:")) return ""
  try {
    return new URL(h, base).href
  } catch {
    return ""
  }
}
/** 字段的显示文本：布局层和状态栏共用同一套规则 */
export function fieldTextOf(f) {
  if (!f) return ""
  if (f.kind === "check") return f.value ? "[x]" : "[ ]"
  if (f.kind === "radio") return f.value ? "(o)" : "( )"
  if (f.kind === "submit") return `[ ${f.label || "提交"} ]`
  if (f.kind === "select") {
    const opt = (f.options || []).find((o) => o.value === f.value) || (f.options || [])[0]
    return `[ ${opt ? opt.text : "选择"} ▾ ]`
  }
  const shown = f.value || f.placeholder || ""
  if (shown) return `[${shown.slice(0, 40)}]`
  return "[ 输入 ]"
}

/**
 * 带光标的字段文本（编辑态）。pos 用码点计；传 null 表示不显示光标。
 */
export function fieldTextWithCaret(f, pos) {
  if (!f) return ""
  if (pos === null || pos === undefined) return fieldTextOf(f)
  if (f.kind !== "text" && f.kind !== "textarea") return fieldTextOf(f)
  const chars = Array.from(String(f.value || ""))
  const p = Math.max(0, Math.min(Number(pos) || 0, chars.length))
  return `[${chars.slice(0, p).join("")}▏${chars.slice(p).join("")}]`
}

// 样板区域：广告 / 订阅 / 分享 / Cookie 提示 / 侧栏 / 面包屑。
// 现代站点很少用 <aside> 了，都是一堆 class —— 只认语义标签会被埋掉。
// 只对块级容器生效，且要求 class 里出现明确的词（分隔符边界），避免误伤 "add-to-cart"。
const BOILER = /(^|[-_ ])(ads?|adv|advert|advertisement|sponsor|sponsored|promo|promotion|newsletter|subscribe|subscription|social|share|sharing|cookie|consent|breadcrumb|sidebar|masthead|toolbar|banner|popup|modal|paywall)([-_ ]|$)/i
const BOILER_TAGS = new Set(["div", "section", "ul", "ol", "table", "form", "dl", "figure"])

function isBoilerplate(n) {
  if (!BOILER_TAGS.has(n.tag)) return false
  const cls = n.attrs.class
  return !!cls && BOILER.test(cls)
}

function isHidden(n) {
  const a = n.attrs
  if (a.hidden !== undefined) return true
  if (a["aria-hidden"] === "true") return true
  const st = a.style
  if (st) {
    if (/display\s*:\s*none/i.test(st)) return true
    if (/visibility\s*:\s*hidden/i.test(st)) return true
  }
  // 无障碍工具类：给读屏软件用的，视觉上隐藏（"跳到主要内容"这类）。
  // 用子串匹配，因为各家写法不一：visually-hidden / InternalVisuallyHidden / sr-only。
  const cls = a.class
  if (cls) {
    if (/(visually[-_]?hidden|sr[-_]?only|screen[-_]?reader[-_]?text|skip[-_]?link)/i.test(cls)) return true
    // 通用隐藏工具类（Bootstrap 的 d-none、各种 hidden/hide/is-hidden）
    if (/(^|\s)(d-none|is-hidden|hide|hidden)(\s|$)/i.test(cls)) return true
  }
  return false
}

// ── 正文抽取（Readability-lite）─────────────────────────────────
//
// 为什么需要它：语义标签（nav/main/article）只有现代站点会好好用。
// 大量中文站点是「一堆 div + class」，靠标签根本分不出正文和副栏。
// 这里用一次后序遍历把每个容器的统计量算出来，再按 Readability 的思路打分：
//
//   正文 = 文字多、段落多、标点密、链接少
//   副栏 = 文字少、链接密（导航/标签云/推荐位）
//
// 只做「选择根节点」，不做 DOM 改写 —— 后面还是同一条 walk 管线。

const CAND_TAGS = new Set(["div", "article", "section", "main", "td", "table"])

const NEG_CLASS =
  /(comment|sidebar|footer|footnote|nav\b|navbar|menu|share|related|recommend|promo|banner|advert|\bads?\b|cookie|consent|breadcrumb|masthead|toolbar|modal|popup|subscribe|newsletter|pagination|pager|tags?-\b|social)/i
const POS_CLASS = /(article|content|post|entry|main|story|markdown|prose|body-text|read)/i

function punctCount(s) {
  let n = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    // ，。！？；：、,.!?;:　以及中文引号
    if (
      c === 0x2c || c === 0x2e || c === 0x21 || c === 0x3f || c === 0x3b || c === 0x3a ||
      c === 0xff0c || c === 0x3002 || c === 0xff01 || c === 0xff1f || c === 0xff1b ||
      c === 0xff1a || c === 0x3001
    ) n++
  }
  return n
}

function textLenOf(s) {
  return s.replace(/\s+/g, "").length
}

/** 后序统计：每个节点的文字量 / 链接文字量 / 段落数 / 标点密度 */
function computeStats(root) {
  const memo = new WeakMap()
  const st = (n) => {
    const hit = memo.get(n)
    if (hit) return hit
    let text = 0
    let link = 0
    let p = 0
    let punct = 0
    if (n.t !== undefined) {
      text = textLenOf(n.t)
      punct = punctCount(n.t)
    } else if (n.tag && SKIP.has(n.tag)) {
      // 脚本/样式/导航等不计入正文统计
    } else {
      const kids = n.children || []
      for (let i = 0; i < kids.length; i++) {
        const s = st(kids[i])
        text += s.text
        link += s.link
        p += s.p
        punct += s.punct
      }
      if (n.tag === "a" && n.attrs && n.attrs.href) link = text
      if (n.tag === "p" && text >= 20) p++
      if (n.tag === "blockquote" && text >= 60) p++
    }
    const s = { text, link, p, punct }
    memo.set(n, s)
    return s
  }
  st(root)
  return { memo, get: st }
}

function scoreNode(n, s) {
  if (!s || s.text < 200) return -Infinity
  const cls = String((n.attrs && (n.attrs.class || n.attrs.id)) || "")
  let score = s.text * 0.22 + s.p * 45 + Math.min(s.punct, 120) * 3
  if (n.tag === "article") score += 120
  else if (n.tag === "main") score += 100
  else if (n.tag === "section") score += 30
  else if (n.tag === "td") score += 10
  if (POS_CLASS.test(cls)) score += 80
  if (NEG_CLASS.test(cls)) score -= 320
  // 链接密度高 = 更像导航/列表，而不是正文
  const linkDensity = s.text ? s.link / s.text : 0
  score -= linkDensity * s.text * 1.1
  return score
}

export function analyzeContent(root) {
  const { get } = computeStats(root)
  const bodyStats = get(root)
  const out = {
    bodyText: bodyStats.text,
    candidates: [],
    best: null,
    trim: false,
    reason: "",
  }
  if (bodyStats.text < 400) {
    out.reason = "页面太短"
    return out
  }

  const collect = (n) => {
    if (n.t !== undefined) return
    if (n.tag && SKIP.has(n.tag)) return
    if (n.tag && CAND_TAGS.has(n.tag)) {
      const s = get(n)
      if (s.text >= 200) {
        out.candidates.push({
          node: n,
          stats: s,
          score: scoreNode(n, s),
          tag: n.tag,
          cls: String((n.attrs && (n.attrs.class || n.attrs.id)) || "").slice(0, 60),
        })
      }
    }
    for (const c of n.children || []) collect(c)
  }
  collect(root)

  if (!out.candidates.length) {
    out.reason = "没有候选容器"
    return out
  }
  out.candidates.sort((a, b) => b.score - a.score)
  let best = out.candidates[0]

  // 下钻：外层「大 wrapper」往往只是把正文和副栏一起包着。
  // 只要某个子候选承载了父级 ≥55% 的文字，就继续往里走 —— 直到走到真正的正文容器。
  for (let guard = 0; guard < 12; guard++) {
    const ps = get(best.node)
    let child = null
    for (const c of best.node.children || []) {
      if (!c.tag || SKIP.has(c.tag) || !CAND_TAGS.has(c.tag)) continue
      const cs = get(c)
      if (cs.text < 200 || cs.text < ps.text * 0.55) continue
      const sc = scoreNode(c, cs)
      if (!child || sc > child.score) child = { node: c, stats: cs, score: sc, tag: c.tag, cls: String((c.attrs && (c.attrs.class || c.attrs.id)) || "").slice(0, 60) }
    }
    if (!child) break
    best = child
  }

  const s = best.stats
  const linkDensity = s.text ? s.link / s.text : 0
  const junk = bodyStats.text - s.text
  const ratio = s.text / bodyStats.text
  out.best = { ...best, ratio, linkDensity, junk }

  if (linkDensity > 0.5) {
    out.reason = `链接密度 ${(linkDensity * 100).toFixed(0)}%（列表页）`
    return out
  }
  if (ratio < 0.2) {
    out.reason = `候选只占 ${(ratio * 100).toFixed(0)}%（多半是卡片）`
    return out
  }
  if (junk < Math.max(150, bodyStats.text * 0.15)) {
    out.reason = `可丢的副栏只有 ${junk} 字符`
    return out
  }

  // 页首第一个 h1/h2（不在导航里）补回来：很多站点的标题在正文容器之外
  let titleNode = null
  const findTitle = (n, inChrome) => {
    if (titleNode || n.t !== undefined) return
    const chrome = inChrome || n.tag === "nav" || n.tag === "header" || n.tag === "footer" || n.tag === "aside"
    if (!chrome && (n.tag === "h1" || n.tag === "h2") && get(n).text >= 2 && !inside(n, best.node)) {
      titleNode = n
      return
    }
    for (const c of n.children || []) findTitle(c, chrome)
  }
  findTitle(root, false)

  out.trim = true
  out.reason = "ok"
  out.titleNode = titleNode
  out.node = best.node
  out.stats = s
  out.bodyStats = bodyStats
  out.ratio = ratio
  out.junk = junk
  return out
}

export function pickContentRoot(root) {
  const a = analyzeContent(root)
  return a.trim ? a : null
}

function inside(n, ancestor) {
  let p = n.parent
  while (p) {
    if (p === ancestor) return true
    p = p.parent
  }
  return false
}

/**
 * @param {object} doc   parseHTML 的返回值
 * @param {{url:string, mode?: "auto"|"full"}} opts
 * @returns {{title:string, url:string, base:string, blocks:Array, links:Array}}
 */
export function extractBlocks(doc, { url, mode = "auto" }) {
  const base = resolveUrl(url, doc.baseHref) || url
  const trim = mode === "full" ? null : pickContentRoot(doc.root)
  const blocks = []
  const links = []
  const fields = []
  const forms = []
  let curForm = null
  let fieldSeq = 0
  let buf = []
  let pendingSpace = false
  let curIndent = 0
  let curPrefix = ""
  let curQuote = 0
  let textBudget = MAX_TEXT
  let inCell = false
  const ctx = { list: null, main: 0 }

  const style = { b: false, i: false, code: false, link: 0, dim: false, head: 0 }

  function pushRun(t, st) {
    if (!t) return
    if (pendingSpace && buf.length) {
      t = " " + t
      pendingSpace = false
    }
    const s = st || style
    const last = buf[buf.length - 1]
    if (
      last &&
      last.b === s.b &&
      last.i === s.i &&
      last.code === s.code &&
      last.link === s.link &&
      last.dim === s.dim &&
      last.head === s.head &&
      (last.field || 0) === (s.field || 0)
    ) {
      last.t += t
      return
    }
    buf.push({ t, b: s.b, i: s.i, code: s.code, link: s.link, dim: s.dim, head: s.head, field: s.field || 0 })
  }

  function addText(raw) {
    if (!raw || textBudget <= 0) return
    textBudget -= raw.length
    let s = raw.replace(/[\s\u00a0\u200b]+/g, " ")
    if (!s) return
    if (s === " ") {
      pendingSpace = true
      return
    }
    const lead = s.charCodeAt(0) === 32
    const trail = s.charCodeAt(s.length - 1) === 32
    const body = s.trim()
    if (!body) {
      pendingSpace = true
      return
    }
    if (lead) pendingSpace = true
    pushRun(body)
    pendingSpace = trail
  }

  function addSpace() {
    pendingSpace = true
  }

  function trimRuns(runs) {
    let out = runs
    if (out.length && out[0].t.startsWith(" ")) {
      out[0] = { ...out[0], t: out[0].t.replace(/^ +/, "") }
      if (!out[0].t) out.shift()
    }
    if (out.length) {
      const last = out[out.length - 1]
      const t = last.t.replace(/ +$/, "")
      if (t !== last.t) {
        if (!t) out.pop()
        else out[out.length - 1] = { ...last, t }
      }
    }
    return out
  }

  function flush(opts = {}) {
    if (inCell) {
      // 单元格里出现的块边界只当空格，不打断收集
      if (buf.length) pendingSpace = true
      return
    }
    const runs = trimRuns(buf)
    pendingSpace = false
    buf = []
    if (!runs.length && !opts.force) return
    // 一个块里只有一张图 → 记下它，开启图片时这里要换成字符画
    const media = runs.length === 1 && runs[0].media ? runs[0].media : undefined
    blocks.push({
      kind: opts.kind || "flow",
      indent: curIndent,
      prefix: opts.prefix !== undefined ? opts.prefix : curPrefix || "",
      quote: curQuote,
      gap: opts.gap === undefined ? 1 : opts.gap,
      runs,
      media,
      level: opts.level || 0,
    })
    curPrefix = ""
  }

  // 单元格内收集：块级内容降级成空格分隔的行内 runs
  function captureInline(node) {
    const savedBuf = buf
    const savedSpace = pendingSpace
    buf = []
    pendingSpace = false
    const savedCell = inCell
    inCell = true
    walkChildren(node)
    inCell = savedCell
    const runs = trimRuns(buf)
    buf = savedBuf
    pendingSpace = savedSpace
    return runs
  }

  function addLink(href, textHint) {
    if (links.length >= MAX_LINKS) return 0
    const abs = resolveUrl(base, href)
    if (!abs) return 0
    const id = links.length + 1
    links.push({ id, href: abs, text: textHint || "" })
    return id
  }

  function withStyle(patch, fn) {
    const saved = { ...style }
    Object.assign(style, patch)
    const out = fn()
    Object.assign(style, saved)
    return out
  }

  function mediaPlaceholder(n) {
    const a = n.attrs
    const alt = (a.alt || a["aria-label"] || a.title || "").replace(/\\s+/g, " ").trim()
    const srcAttr = a.src || (a.srcset ? String(a.srcset).split(",")[0].trim().split(/\\s+/)[0] : "")
    const abs = srcAttr ? resolveUrl(base, srcAttr) : ""
    // 没有 alt 也没有 src 的图（占位符/装饰）直接跳过
    if (!alt && !abs) return
    const label = alt.length > 60 ? alt.slice(0, 59) + "…" : alt || "图片"
    pushRawRun(`[图: ${label}]`, {
      media: { src: abs, alt, w: Number(a.width) || 0, h: Number(a.height) || 0 },
    })
    addSpace()
  }

  // 图片占位要带元数据（src/alt/尺寸），但不能和普通文字 run 合并
  function pushRawRun(t, extra) {
    if (pendingSpace && buf.length) {
      t = " " + t
      pendingSpace = false
    }
    buf.push({ t, b: false, i: false, code: false, link: 0, dim: true, head: 0, field: 0, raw: true, ...extra })
  }

  function pushCaptured(runs) {
    for (const r of runs) {
      pushRun(r.t, { ...style, b: r.b, i: r.i, code: r.code, dim: r.dim, link: r.link, head: r.head, field: r.field })
    }
  }

  // ── 表单 ────────────────────────────────────────────────

  function newField(spec) {
    const id = ++fieldSeq
    const f = { id, ...spec, form: curForm ? curForm.id : 0 }
    fields.push(f)
    if (curForm) curForm.fields.push(id)
    return f
  }

  function fieldText(f) {
    return fieldTextOf(f)
  }

  function pushField(f) {
    const text = fieldText(f)
    f.text = text
    pushRun(text, { ...style, dim: f.kind !== "submit", field: f.id })
    addSpace()
  }

  function controlPlaceholder(n) {
    const a = n.attrs
    const tag = n.tag
    // 不在 <form> 里的控件基本是 JS 按钮/搜索框，我们提交不了 ——
    // 渲染成普通占位文字，别混进 Tab 焦点顺序里制造"点了没反应"。
    const inForm = !!curForm
    function plain(text) {
      withStyle({ dim: true }, () => addText(text))
      addSpace()
    }
    if (tag === "input") {
      const type = (a.type || "text").toLowerCase()
      if (type === "hidden") return
      const name = a.name || ""
      if (type === "checkbox" || type === "radio") {
        if (!inForm) return plain(a.checked !== undefined ? "[x]" : "[ ]")
        const f = newField({
          kind: type === "radio" ? "radio" : "check",
          name,
          value: a.checked !== undefined ? a.value || "on" : "",
          checked: a.checked !== undefined,
        })
        pushField(f)
        return
      }
      if (type === "submit" || type === "button" || type === "reset" || type === "image") {
        const label = a.value || (type === "submit" ? "提交" : "按钮")
        if (!inForm) return plain(`[ ${label} ]`)
        const f = newField({
          kind: type === "reset" ? "reset" : "submit",
          name,
          value: a.value || "",
          label,
        })
        pushField(f)
        return
      }
      if (type === "file") return plain("[ 选择文件 ]")
      const ph = a.placeholder || a["aria-label"] || a.title || ""
      if (!inForm) return plain(`[ ${ph || "输入"} ]`)
      const f = newField({
        kind: "text",
        type,
        name,
        value: a.value || "",
        placeholder: ph,
        maxlength: Number(a.maxlength) || 0,
      })
      pushField(f)
      return
    }
    if (tag === "textarea") {
      const ph = a.placeholder || a["aria-label"] || ""
      if (!inForm) return plain(`[ ${ph || "多行输入"} ]`)
      const f = newField({
        kind: "textarea",
        name: a.name || "",
        value: inlineText(n).trim() || a.value || "",
        placeholder: ph,
      })
      pushField(f)
      return
    }
    if (tag === "select") {
      const options = []
      collectOptions(n, options)
      const sel = options.find((o) => o.selected) || options[0]
      if (!inForm) return plain(`[ ${sel ? sel.text : "选择"} ▾ ]`)
      const f = newField({
        kind: "select",
        name: a.name || "",
        options,
        value: sel ? sel.value : "",
      })
      pushField(f)
      return
    }
    if (tag === "button") {
      // 自定义元素常把标签写两遍（aria-label + 子节点文本），去掉重复的一半
      const runs = captureInline(n)
      const text = runs.map((r) => r.t).join("").trim()
      const half = Math.floor(text.length / 2)
      const label = half > 1 && text.slice(0, half).trim() === text.slice(half).trim() ? text.slice(0, half).trim() : text
      if (!inForm || (a.type || "").toLowerCase() === "button") return plain(label ? `[ ${label} ]` : "")
      const f = newField({ kind: "submit", name: a.name || "", label })
      pushField(f)
    }
  }

  function collectOptions(n, out) {
    for (const c of n.children) {
      if (c.tag === "option") {
        const text = inlineText(c) || c.attrs.value || ""
        out.push({ value: c.attrs.value !== undefined ? c.attrs.value : text, text: text.slice(0, 30), selected: c.attrs.selected !== undefined })
      } else if (c.children) {
        collectOptions(c, out)
      }
    }
  }


  function inlineText(n) {
    if (n.t !== undefined) return n.t.replace(/\s+/g, " ").trim()
    let s = ""
    for (const c of n.children) s += (s ? " " : "") + inlineText(c)
    return s
  }

  function walkChildren(n) {
    const kids = n.children
    for (let k = 0; k < kids.length; k++) {
      const c = kids[k]
      // 相邻链接（标签云、话题列表）在 HTML 里常常没有空白，浏览器靠 CSS 隔开。
      // 文本模式必须补一个空格，否则会粘成 "ansibrowsercdp..."。
      if (k > 0 && isInlineLink(c) && isInlineLink(kids[k - 1])) addSpace()
      walk(c)
    }
  }

  function isInlineLink(n) {
    return n && n.tag === "a" && n.attrs && n.attrs.href
  }

  function preText(n) {
    let s = ""
    const walkPre = (x) => {
      if (x.t !== undefined) {
        s += x.t
        return
      }
      if (x.tag === "br") {
        s += "\n"
        return
      }
      for (const c of x.children) walkPre(c)
      if (BLOCK.has(x.tag) && !s.endsWith("\n")) s += "\n"
    }
    walkPre(n)
    return s.replace(/\n{3,}/g, "\n\n").replace(/^\n+|\n+$/g, "")
  }

  function isRowCell(n) {
    return n.tag === "td" || n.tag === "th"
  }

  function directRows(table, out = []) {
    for (const c of table.children) {
      if (c.tag === "tr") out.push(c)
      else if (c.children && (c.tag === "thead" || c.tag === "tbody" || c.tag === "tfoot")) directRows(c, out)
      else if (c.tag === "table") continue
    }
    return out
  }

  function extractTable(n) {
    flush()
    // 网格化：colspan/rowspan 会占掉后面若干格。占位用空数组表示「这一格被别处跨了」，
    // 这样列对齐仍然成立，而不是把后面的单元格挤到左边。
    const grid = []
    const ensureRow = (y) => {
      while (grid.length <= y) grid.push([])
    }
    let y = 0
    for (const tr of directRows(n)) {
      ensureRow(y)
      let x = 0
      for (const td of tr.children) {
        if (!isRowCell(td)) continue
        if (td.attrs && td.attrs.hidden !== undefined) continue
        while (grid[y][x] !== undefined) x++
        const cs = Math.max(1, Math.min(8, Number(td.attrs.colspan) || 1))
        const rs = Math.max(1, Math.min(50, Number(td.attrs.rowspan) || 1))
        const isHead = td.tag === "th"
        const runs = isHead ? withStyle({ b: true }, () => captureInline(td)) : captureInline(td)
        grid[y][x] = runs
        for (let c = 1; c < cs; c++) grid[y][x + c] = []
        for (let r = 1; r < rs; r++) {
          ensureRow(y + r)
          for (let c = 0; c < cs; c++) grid[y + r][x + c] = []
        }
        x += cs
      }
      y++
      if (grid.length >= 400) break
    }
    // 整行都是占位（被上方的 rowspan 吃掉了）就不必渲染
    const rows = grid.filter((row) => row.some((c) => c && c.length))
    if (rows.length) {
      blocks.push({
        kind: "table",
        indent: curIndent,
        prefix: "",
        quote: curQuote,
        gap: 1,
        rows,
        runs: [],
        level: 0,
      })
    }
  }

  function walk(n) {
    if (n.t !== undefined) {
      addText(n.t)
      return
    }
    const tag = n.tag
    if (SKIP.has(tag)) return
    if (isHidden(n)) return
    if (isBoilerplate(n)) return
    const a = n.attrs || {}
    const role = (a.role || "").toLowerCase()
    if (role === "navigation" || role === "banner" || role === "contentinfo" || role === "complementary") return

    switch (tag) {
      case "header":
        // 站点级 header 是导航；文章内的 header 常常就是标题
        if (ctx.main > 0) {
          flush()
          walkChildren(n)
          flush()
        }
        return
      case "body":
      case "html":
      case "center":
      case "fieldset":
      case "details":
      case "summary":
      case "figure":
      case "figcaption":
        flush()
        walkChildren(n)
        return

      case "h1":
      case "h2":
      case "h3":
      case "h4":
      case "h5":
      case "h6": {
        flush()
        const level = Number(tag[1])
        withStyle({ head: level, b: true }, () => walkChildren(n))
        flush({ kind: "heading", level, gap: 1 })
        if (a.id && blocks.length) blocks[blocks.length - 1].anchor = a.id
        return
      }

      case "p":
        flush()
        walkChildren(n)
        flush()
        return

      case "form": {
        flush()
        const action = resolveUrl(base, a.action || url) || url
        const method = (a.method || "get").toLowerCase() === "post" ? "post" : "get"
        const form = {
          id: forms.length + 1,
          action,
          method,
          fields: [],
          label: (a["aria-label"] || a.name || a.id || "").slice(0, 40),
        }
        forms.push(form)
        const savedForm = curForm
        curForm = form
        walkChildren(n)
        curForm = savedForm
        flush()
        return
      }

      case "div":
      case "section":
      case "article":
      case "main":
        flush()
        ctx.main++
        walkChildren(n)
        flush()
        ctx.main--
        return
      case "hgroup":
      case "address":
      case "menu":
        flush()
        walkChildren(n)
        flush()
        return

      case "blockquote": {
        flush()
        curIndent += 2
        curQuote++
        walkChildren(n)
        flush({ gap: 1 })
        curQuote--
        curIndent -= 2
        return
      }

      case "ul":
      case "ol": {
        flush()
        const savedIndent = curIndent
        const savedList = ctx.list
        curIndent += 2
        let idx = Number(a.start) || 1
        for (const li of n.children) {
          if (li.tag === "li") {
            const prefix = tag === "ol" ? `${idx++}. ` : "• "
            listItem(li, prefix)
          } else if (li.tag === "ul" || li.tag === "ol") {
            walk(li)
          } else if (li.t !== undefined && li.t.trim()) {
            curPrefix = tag === "ol" ? `${idx++}. ` : "• "
            addText(li.t)
            flush({ gap: 0 })
          }
        }
        curIndent = savedIndent
        ctx.list = savedList
        return
      }

      case "li":
        listItem(n, "• ")
        return

      case "dl":
        flush()
        curIndent += 2
        walkChildren(n)
        curIndent -= 2
        return
      case "dt": {
        flush()
        withStyle({ b: true }, () => walkChildren(n))
        flush({ gap: 0 })
        return
      }
      case "dd":
        flush()
        curIndent += 2
        walkChildren(n)
        flush()
        curIndent -= 2
        return

      case "pre":
        flush()
        blocks.push({
          kind: "pre",
          indent: curIndent,
          prefix: "",
          quote: curQuote,
          gap: 1,
          text: preText(n),
          runs: [],
          level: 0,
        })
        return

      case "table":
        extractTable(n)
        flush()
        return
      case "caption": {
        flush()
        withStyle({ dim: true }, () => walkChildren(n))
        flush({ gap: 0 })
        return
      }
      case "thead":
      case "tbody":
      case "tfoot":
      case "tr":
      case "td":
      case "th":
        walkChildren(n)
        return

      case "hr":
        flush()
        blocks.push({ kind: "hr", indent: 0, prefix: "", quote: curQuote, gap: 1, runs: [], level: 0 })
        return

      case "br":
        if (buf.length) buf.push({ t: " ", br: true })
        else addSpace()
        return

      case "a": {
        const href = a.href
        if (!href) {
          walkChildren(n)
          return
        }
        // <a name="x"> 是旧式锚点，现代站点基本用标题 id，这里不单独处理
        const textHint = inlineText(n).slice(0, 80)
        // 「跳到主要内容」这类锚点跳转是屏幕阅读器用的，正文里不需要
        if (/^(skip to|skip navigation|跳到|跳转到|跳至|跳到主要)/i.test(textHint) && href.startsWith("#")) {
          return
        }
        const id = addLink(href, textHint)
        if (!id) {
          walkChildren(n)
          return
        }
        withStyle({ link: id }, () => walkChildren(n))
        return
      }

      case "img":
        mediaPlaceholder(n)
        return
      case "picture":
        walkChildren(n)
        return
      case "input":
      case "select":
      case "textarea":
      case "button":
        controlPlaceholder(n)
        return
      case "label":
        walkChildren(n)
        addSpace()
        return

      case "code":
      case "kbd":
      case "samp":
      case "tt":
        withStyle({ code: true }, () => walkChildren(n))
        return
      case "b":
      case "strong":
        withStyle({ b: true }, () => walkChildren(n))
        return
      case "em":
      case "i":
      case "cite":
      case "var":
        withStyle({ i: true }, () => walkChildren(n))
        return
      case "small":
      case "del":
      case "s":
      case "strike":
      case "sub":
      case "sup":
      case "time":
        withStyle({ dim: true }, () => walkChildren(n))
        return
      case "abbr":
      case "acronym":
        walkChildren(n)
        return
      case "iframe":
      case "canvas":
        return
      case "noscript":
        walkChildren(n)
        return
      default:
        if (BLOCK.has(tag)) {
          flush()
          walkChildren(n)
          flush()
        } else {
          walkChildren(n)
        }
    }
  }

  function listItem(li, prefix) {
    flush()
    const savedIndent = curIndent
    let first = true
    const emit = (gap) => {
      flush({ prefix: first ? prefix : "", gap })
      first = false
    }
    // li 内部可能有嵌套列表：先冲出当前文本，再用同一缩进继续
    const kids = li.children
    for (let k = 0; k < kids.length; k++) {
      const c = kids[k]
      if (c.tag === "ul" || c.tag === "ol") {
        emit(0)
        walk(c)
      } else if (c.tag === "p" || c.tag === "div") {
        if (buf.length) emit(0)
        walkChildren(c)
        emit(0)
      } else {
        walk(c)
      }
    }
    emit(0)
    curIndent = savedIndent
  }

  if (trim) {
    if (trim.titleNode) walk(trim.titleNode)
    walk(trim.node)
  } else {
    walk(doc.root)
  }
  flush({ gap: 0 })

  return {
    title: doc.title || "",
    url,
    base,
    blocks,
    links,
    fields,
    forms: forms.filter((f) => f.fields.length > 0),
    trimmed: trim
      ? { ratio: trim.ratio, keptText: trim.stats.text, bodyText: trim.bodyStats.text, removed: trim.junk }
      : null,
  }
}

export { BLOCK, SKIP }
