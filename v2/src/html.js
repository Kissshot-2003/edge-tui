// 容错 HTML 解析：tokenizer + 栈式树构建，零依赖
//
// 目标不是「符合规范的 DOM」，而是「真实网页上不崩、不丢正文」。
// 因此只做三件事：正确切 token、按浏览器的隐式闭合规则收拾残局、
// 把后续要用的属性留下来（其余属性在解析期就丢掉，省内存）。

const VOID = new Set(
  "area base br col embed hr img input link meta param source track wbr".split(" ")
)

// 内容不按标签解析的元素
const RAW = new Set("script style textarea title xmp noembed noframes".split(" "))

// 这些标签开始前先收掉当前的 p（浏览器的 "close p in button scope" 简化版）
const P_CLOSERS = new Set(
  ("address article aside blockquote details dialog dir div dl fieldset figcaption figure footer " +
    "form h1 h2 h3 h4 h5 h6 header hgroup hr main menu nav ol p pre section table ul").split(" ")
)

const HEADINGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"])

const CLOSES = {
  p: ["p"],
  li: ["li"],
  dt: ["dt", "dd"],
  dd: ["dt", "dd"],
  tr: ["tr", "td", "th"],
  td: ["td", "th"],
  th: ["td", "th"],
  thead: ["thead", "tbody", "tfoot"],
  tbody: ["thead", "tbody", "tfoot"],
  tfoot: ["thead", "tbody", "tfoot"],
  option: ["option"],
  optgroup: ["optgroup"],
  a: ["a"],
  h1: [...HEADINGS],
  h2: [...HEADINGS],
  h3: [...HEADINGS],
  h4: [...HEADINGS],
  h5: [...HEADINGS],
  h6: [...HEADINGS],
}

// 只保留后续管线真正会读的属性。data-* / 内联 SVG 路径 / 事件属性全部丢弃，
// 大页面上这一条能省掉一半以上的节点内存。
const KEEP_ATTRS = new Set(
  ("href src alt title class style id name type value placeholder action method colspan rowspan " +
    "hidden aria-hidden aria-label role rel for checked selected disabled readonly content " +
    "charset http-equiv lang datetime srcset sizes poster label start reversed width height").split(" ")
)

const ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0",
  copy: "\u00a9", reg: "\u00ae", trade: "\u2122", hellip: "\u2026",
  mdash: "\u2014", ndash: "\u2013", lsquo: "\u2018", rsquo: "\u2019",
  ldquo: "\u201c", rdquo: "\u201d", laquo: "\u00ab", raquo: "\u00bb",
  bull: "\u2022", middot: "\u00b7", dagger: "\u2020", Dagger: "\u2021",
  sect: "\u00a7", para: "\u00b6", deg: "\u00b0", plusmn: "\u00b1",
  times: "\u00d7", divide: "\u00f7", frac12: "\u00bd", frac14: "\u00bc",
  frac34: "\u00be", sup1: "\u00b9", sup2: "\u00b2", sup3: "\u00b3",
  micro: "\u00b5", alpha: "\u03b1", beta: "\u03b2", gamma: "\u03b3",
  delta: "\u03b4", epsilon: "\u03b5", lambda: "\u03bb", mu: "\u03bc",
  pi: "\u03c0", sigma: "\u03c3", omega: "\u03c9", Delta: "\u0394",
  Omega: "\u03a9", larr: "\u2190", uarr: "\u2191", rarr: "\u2192",
  darr: "\u2193", harr: "\u2194", lArr: "\u21d0", rArr: "\u21d2",
  hArr: "\u21d4", forall: "\u2200", exist: "\u2203", empty: "\u2205",
  isin: "\u2208", notin: "\u2209", ni: "\u220b", prod: "\u220f",
  sum: "\u2211", minus: "\u2212", radic: "\u221a", infin: "\u221e",
  ang: "\u2220", and: "\u2227", or: "\u2228", cap: "\u2229",
  cup: "\u222a", int: "\u222b", there4: "\u2234", sim: "\u223c",
  cong: "\u2245", asymp: "\u2248", ne: "\u2260", equiv: "\u2261",
  le: "\u2264", ge: "\u2265", sub: "\u2282", sup: "\u2283",
  nsub: "\u2284", sube: "\u2286", supe: "\u2287", oplus: "\u2295",
  otimes: "\u2297", perp: "\u22a5", sdot: "\u22c5", lceil: "\u2308",
  rceil: "\u2309", lfloor: "\u230a", rfloor: "\u230b", loz: "\u25ca",
  spades: "\u2660", clubs: "\u2663", hearts: "\u2665", diams: "\u2666",
  ensp: "\u2002", emsp: "\u2003", thinsp: "\u2009", zwnj: "\u200c",
  zwj: "\u200d", lrm: "\u200e", rlm: "\u200f", shy: "\u00ad",
  check: "\u2713", cross: "\u2717", star: "\u2606", starf: "\u2605",
  iexcl: "\u00a1", iquest: "\u00bf", cent: "\u00a2", pound: "\u00a3",
  curren: "\u00a4", yen: "\u00a5", euro: "\u20ac", brvbar: "\u00a6",
  uml: "\u00a8", ordf: "\u00aa", ordm: "\u00ba", not: "\u00ac",
  macr: "\u00af", acute: "\u00b4", cedil: "\u00b8", sup: "\u2283",
  aacute: "\u00e1", agrave: "\u00e0", acirc: "\u00e2", auml: "\u00e4",
  atilde: "\u00e3", aring: "\u00e5", aelig: "\u00e6", ccedil: "\u00e7",
  eacute: "\u00e9", egrave: "\u00e8", ecirc: "\u00ea", euml: "\u00eb",
  iacute: "\u00ed", igrave: "\u00ec", icirc: "\u00ee", iuml: "\u00ef",
  ntilde: "\u00f1", oacute: "\u00f3", ograve: "\u00f2", ocirc: "\u00f4",
  ouml: "\u00f6", otilde: "\u00f5", oslash: "\u00f8", uacute: "\u00fa",
  ugrave: "\u00f9", ucirc: "\u00fb", uuml: "\u00fc", yacute: "\u00fd",
  yuml: "\u00ff", szlig: "\u00df", Aacute: "\u00c1", Agrave: "\u00c0",
  Ccedil: "\u00c7", Eacute: "\u00c9", Ntilde: "\u00d1", Ouml: "\u00d6",
  Uuml: "\u00dc",
}

export function decodeEntities(s) {
  if (!s || s.indexOf("&") < 0) return s
  return s.replace(/&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]{1,31});/g, (m, body) => {
    if (body[0] === "#") {
      const cp =
        body[1] === "x" || body[1] === "X"
          ? parseInt(body.slice(2), 16)
          : parseInt(body.slice(1), 10)
      if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff) return ""
      if (cp >= 0xd800 && cp <= 0xdfff) return ""
      try {
        return String.fromCodePoint(cp)
      } catch {
        return ""
      }
    }
    const v = ENTITIES[body]
    return v === undefined ? m : v
  })
}

function isSpace(c) {
  return c === 32 || c === 9 || c === 10 || c === 12 || c === 13
}

function isAlpha(c) {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122)
}

/**
 * @param {string} html
 * @returns {{root:object, title:string, baseHref:string, charset:string}}
 */
export function parseHTML(html) {
  const root = { tag: "#root", attrs: EMPTY_ATTRS, children: [], parent: null }
  const stack = [root]
  const doc = { root, title: "", baseHref: "", charset: "" }
  const len = html.length
  let i = 0

  const top = () => stack[stack.length - 1]

  function append(node) {
    const p = top()
    node.parent = p
    p.children.push(node)
  }

  function appendText(t) {
    if (!t) return
    const p = top()
    const last = p.children[p.children.length - 1]
    if (last && last.t !== undefined) last.t += t
    else p.children.push({ t })
  }

  function popThrough(tag) {
    for (let k = stack.length - 1; k > 0; k--) {
      if (stack[k].tag === tag) {
        stack.length = k
        return true
      }
    }
    return false
  }


  while (i < len) {
    const lt = html.indexOf("<", i)
    if (lt < 0) {
      appendText(decodeEntities(html.slice(i)))
      break
    }
    if (lt > i) appendText(decodeEntities(html.slice(i, lt)))
    i = lt
    const next = html.charCodeAt(i + 1)

    // <!-- 注释 -->
    if (html.startsWith("<!--", i)) {
      const end = html.indexOf("-->", i + 4)
      i = end < 0 ? len : end + 3
      continue
    }
    // <!DOCTYPE ...> / <![CDATA[...]]>
    if (next === 33) {
      if (html.startsWith("<![CDATA[", i)) {
        const end = html.indexOf("]]>", i + 9)
        appendText(html.slice(i + 9, end < 0 ? len : end))
        i = end < 0 ? len : end + 3
        continue
      }
      const end = html.indexOf(">", i + 2)
      i = end < 0 ? len : end + 1
      continue
    }
    // </tag>
    if (next === 47) {
      let j = i + 2
      while (j < len && !isSpace(html.charCodeAt(j)) && html[j] !== ">") j++
      const name = html.slice(i + 2, j).toLowerCase()
      const end = html.indexOf(">", j)
      i = end < 0 ? len : end + 1
      if (!name || VOID.has(name)) continue
      popThrough(name)
      continue
    }
    // < 后面不是标签名 → 当正文
    if (!isAlpha(next)) {
      appendText("<")
      i++
      continue
    }

    // <tag attrs>
    let j = i + 1
    while (j < len) {
      const c = html.charCodeAt(j)
      if (isSpace(c) || c === 47 || c === 62) break
      j++
    }
    const tag = html.slice(i + 1, j).toLowerCase()
    const tagEnd = findTagEnd(html, j, len)
    let k = tagEnd
    while (k > j && isSpace(html.charCodeAt(k - 1))) k--
    const selfClose = k > j && html[k - 1] === "/"
    const attrs = parseAttrs(html, j, tagEnd)
    i = tagEnd < len ? tagEnd + 1 : len

    if (tag === "meta") {
      if (attrs.charset && !doc.charset) doc.charset = attrs.charset
      const ce = attrs["http-equiv"]
      if (ce && ce.toLowerCase() === "content-type" && attrs.content && !doc.charset) {
        const m = /charset=([\w-]+)/i.exec(attrs.content)
        if (m) doc.charset = m[1]
      }
    } else if (tag === "base") {
      if (attrs.href && !doc.baseHref) doc.baseHref = attrs.href
    }

    if (VOID.has(tag) || selfClose) {
      append({ tag, attrs, children: [], parent: null })
      continue
    }

    // 原始文本元素：整段内容按纯文本收，不再解析标签
    if (RAW.has(tag)) {
      const closeAt = findRawClose(html, i, tag)
      const content = html.slice(i, closeAt < 0 ? len : closeAt)
      if (tag === "title") {
        doc.title = collapse(decodeEntities(content)).trim()
      } else if (tag === "textarea") {
        const n = { tag, attrs, children: [{ t: decodeEntities(content) }], parent: null }
        append(n)
      } else {
        append({ tag, attrs, children: [{ t: content }], parent: null })
      }
      i = closeAt < 0 ? len : closeAt
      if (i < len) {
        const gt = html.indexOf(">", i)
        i = gt < 0 ? len : gt + 1
      }
      continue
    }

    // 隐式闭合
    if (P_CLOSERS.has(tag)) {
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].tag === "p") {
          stack.length = k
          break
        }
      }
    }
    const closes = CLOSES[tag]
    if (closes) {
      while (stack.length > 1 && closes.includes(top().tag)) stack.pop()
    }

    const node = { tag, attrs, children: [], parent: null }
    append(node)
    stack.push(node)
  }

  return doc
}

const EMPTY_ATTRS = Object.freeze({})

function findTagEnd(html, from, len) {
  let q = 0
  for (let k = from; k < len; k++) {
    const c = html.charCodeAt(k)
    if (q) {
      if (c === q) q = 0
      continue
    }
    if (c === 34 || c === 39) {
      q = c
      continue
    }
    if (c === 62) return k
  }
  return len
}

// 大小写不敏感地找 </tag，且不复制整页字符串
function findRawClose(html, from, tag) {
  const L = tag.length
  const n = html.length
  let k = from
  while (k < n) {
    k = html.indexOf("</", k)
    if (k < 0) return -1
    if (k + 2 + L > n) return -1
    let ok = true
    for (let m = 0; m < L; m++) {
      if ((html.charCodeAt(k + 2 + m) | 32) !== tag.charCodeAt(m)) {
        ok = false
        break
      }
    }
    if (ok) {
      const after = html.charCodeAt(k + 2 + L)
      if (after === 62 || isSpace(after) || after === 47) return k
    }
    k += 2
  }
  return -1
}

// 解析属性；游标语义改为「在 [start, end) 内」。
function parseAttrs(html, start, end) {
  let j = start
  let attrs = null
  while (j < end) {
    while (j < end && isSpace(html.charCodeAt(j))) j++
    if (j >= end) break
    if (html[j] === "/") {
      j++
      continue
    }
    const nameStart = j
    while (j < end) {
      const c = html.charCodeAt(j)
      if (isSpace(c) || c === 61) break
      if (c === 47 && (j + 1 >= end || html.charCodeAt(j + 1) === 62)) break
      j++
    }
    if (j === nameStart) {
      j++
      continue
    }
    const name = html.slice(nameStart, j).toLowerCase()
    while (j < end && isSpace(html.charCodeAt(j))) j++
    let value = ""
    if (html[j] === "=") {
      j++
      while (j < end && isSpace(html.charCodeAt(j))) j++
      const q = html[j]
      if (q === '"' || q === "'") {
        const close = html.indexOf(q, j + 1)
        const stop = close < 0 || close > end ? end : close
        value = html.slice(j + 1, stop)
        j = stop + 1
      } else {
        const vs = j
        while (j < end) {
          const c = html.charCodeAt(j)
          if (isSpace(c)) break
          j++
        }
        value = html.slice(vs, j)
      }
    }
    if (attrs === null) attrs = {}
    if (KEEP_ATTRS.has(name) || name.startsWith("aria-")) {
      attrs[name] = decodeEntities(value)
    }
  }
  return attrs === null ? EMPTY_ATTRS : attrs
}

function collapse(s) {
  return s.replace(/[\s\u00a0]+/g, " ")
}

export function textContent(node) {
  if (node.t !== undefined) return node.t
  let s = ""
  const kids = node.children
  for (let k = 0; k < kids.length; k++) s += textContent(kids[k])
  return s
}

export { VOID, RAW, HEADINGS }
