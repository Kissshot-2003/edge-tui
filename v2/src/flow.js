// 语义块 → 终端行
//
// 这里唯一真正难的只有「折行」：CJK 可在任意字符处断，拉丁词不能在其中断，
// 空格要折叠，缩进要悬挂。其余全是样式映射。

import { C, strWidth } from "./term.js"
import { cellsToRuns } from "./image.js"

const MAX_TABLE_COL = 40

function styleOf(r) {
  const a = []
  let fg = C.text
  if (r.head) {
    fg = r.head <= 2 ? C.gold : C.fg
    a.push("1")
  }
  if (r.code) fg = C.cyan
  if (r.dim) fg = C.weak
  if (r.b) {
    if (!r.head) fg = C.fg
    a.push("1")
  }
  if (r.i) a.push("3")
  if (r.link) {
    fg = C.blue
    a.push("4")
  }
  return { fg, a: a.length ? a.join("") : undefined }
}

function makeRun(r, t, blockIdx) {
  const st = styleOf(r)
  return {
    t,
    w: strWidth(t),
    fg: st.fg,
    a: st.a,
    src: { block: blockIdx, link: r.link || 0, field: r.field || 0 },
  }
}

function sameStyle(a, b) {
  return (
    a.fg === b.fg &&
    a.a === b.a &&
    (a.src?.link || 0) === (b.src?.link || 0) &&
    (a.src?.field || 0) === (b.src?.field || 0) &&
    (a.src?.block || 0) === (b.src?.block || 0)
  )
}

function push(out, line, run) {
  const last = line[line.length - 1]
  if (last && sameStyle(last, run)) {
    last.t += run.t
    last.w += run.w
    return
  }
  line.push(run)
}

function takeByWidth(s, room) {
  let w = 0
  let i = 0
  for (const ch of s) {
    const cw = strWidth(ch)
    if (w + cw > room) break
    w += cw
    i += ch.length
  }
  return s.slice(0, i)
}

const WORD = /[A-Za-z0-9_'’\-]/
const isWord = (ch) => (ch ? WORD.test(ch) : false)

// 中文标点的断行禁则：这些字符不该出现在行首，开括号不该出现在行尾
const NO_START = new Set(Array.from("。，、；：！？）】》」』〉·…—%”’"))
const NO_END = new Set(Array.from("（【《「『〈“‘"))

function dropLast(s) {
  const a = Array.from(s)
  a.pop()
  return a.join("")
}

function lastChar(s) {
  const a = Array.from(s)
  return a.length ? a[a.length - 1] : ""
}

function adjustBreak(piece, rest) {
  let p = piece
  const next = rest[p.length] || ""
  if (next && NO_START.has(next)) {
    let guard = 0
    while (p.length > 0 && guard++ < 4) {
      const n2 = rest[p.length]
      if (!n2 || !NO_START.has(n2)) break
      p = dropLast(p)
    }
  }
  let guard = 0
  while (p.length > 0 && NO_END.has(lastChar(p)) && guard++ < 4) p = dropLast(p)
  return p
}

// 折行切点：尽量别把拉丁词劈成两半（「请求（req / est）」比「请求（ / request）」难读）。
// 若切口落在词中间，就回退到最近的 CJK/标点边界；回退不了才硬切。
function takeFit(s, room) {
  const piece = takeByWidth(s, room)
  if (piece.length >= s.length) return piece
  if (!isWord(piece.slice(-1)) || !isWord(s[piece.length])) return piece
  const arr = Array.from(piece)
  let cut = -1
  for (let i = arr.length - 1; i >= 0; i--) {
    if (!isWord(arr[i])) {
      cut = i + 1
      break
    }
  }
  if (cut <= 0 || cut >= arr.length) return piece
  return arr.slice(0, cut).join("")
}

function wrapInto(out, runs, opt) {
  const { width, indent = 0, prefix = "", quote = 0, blockIdx = 0, contPad } = opt
  const qw = quote ? 2 : 0
  const ind = Math.max(0, Math.min(indent, width - 10))
  const prefixW = strWidth(prefix)
  const pad = (n) => (n > 0 ? [{ t: " ".repeat(n), w: n, fg: C.text, src: { block: blockIdx, link: 0 } }] : [])
  const qrun = () => (quote ? [{ t: "│ ", w: 2, fg: C.borderDim, src: { block: blockIdx, link: 0 } }] : [])
  // 每行都必须拿到**新的** run 对象：push() 会把同款式 run 合并（就地 += 文本），
  // 共享同一个缩进 run 会让它越变越长 —— 所有行一起长。
  const mkLead = (first) => [
    ...qrun(),
    ...pad(ind + (first ? 0 : contPad === undefined ? prefixW : contPad)),
    ...(first && prefixW ? [{ t: prefix, w: prefixW, fg: C.dim, src: { block: blockIdx, link: 0 } }] : []),
  ]
  const leadW0 = qw + ind + prefixW
  const leadWN = qw + ind + (contPad === undefined ? prefixW : contPad)

  let line = mkLead(true)
  let w = leadW0
  let curLeadW = leadW0
  let pendingSpace = false
  let has = false

  const newline = () => {
    out.push(line)
    line = mkLead(false)
    w = leadWN
    curLeadW = leadWN
    has = false
  }

  const append = (run) => {
    push(out, line, run)
    w += run.w
    if (run.t.trim()) has = true
  }

  const addText = (text, r) => {
    // 整词换行：这个词能放进一整行，只是放不进当前行剩余空间 → 先换行。
    // 不做这一步就会把 "ANSI" 劈成 "AN" / "SI"。
    // 只对「像词的东西」生效：CJK 段可以在任意字处断，提前换行只会留下豁口。
    if (has && w > curLeadW && isWord(text[0])) {
      const ww = strWidth(text)
      if (ww <= Math.min(32, width - curLeadW) && w + ww > width) newline()
    }
    let rest = text
    while (rest) {
      const room = width - w
      if (room <= 0) {
        newline()
        continue
      }
      const piece = strWidth(rest) <= room ? rest : adjustBreak(takeFit(rest, room), rest)
      if (!piece) {
        newline()
        continue
      }
      append(makeRun(r, piece, blockIdx))
      rest = rest.slice(piece.length)
      if (rest) newline()
    }
  }

  for (const r of runs) {
    if (r.br) {
      newline()
      pendingSpace = false
      continue
    }
    if (r.raw) {
      addText(r.t, r)          // pre 内容：空格是内容，不能折叠
      continue
    }
    const parts = r.t.split(/(\s+)/)
    for (const part of parts) {
      if (!part) continue
      if (/^\s+$/.test(part)) {
        pendingSpace = true
        continue
      }
      if (pendingSpace && has && w + 1 <= width) {
        append({ t: " ", w: 1, fg: C.text, src: { block: blockIdx, link: 0 } })
      }
      pendingSpace = false
      addText(part, r)
    }
  }
  out.push(line)
}

function runsWidth(runs) {
  let w = 0
  for (const r of runs) w += r.w !== undefined ? r.w : strWidth(r.t)
  return w
}

function clipRuns(runs, to) {
  const out = []
  let w = 0
  for (const r of runs) {
    if (w >= to) break
    if (w + r.w <= to) {
      out.push(r)
      w += r.w
      continue
    }
    const piece = takeByWidth(r.t, to - w)
    if (piece) out.push({ ...r, t: piece, w: strWidth(piece) })
    break
  }
  return out
}

function tableInto(out, block, width, blockIdx, prep) {
  const sep = " │ "
  const indent = Math.min(block.indent || 0, width - 10)
  const avail = width - indent
  const rows = block.rows.map((row) => row.map(prep))
  const nCols = rows.reduce((m, r) => Math.max(m, r.length), 0)
  const colW = new Array(nCols).fill(0)
  for (const row of rows) {
    for (let c = 0; c < row.length; c++) {
      const w = runsWidth(row[c])
      colW[c] = Math.max(colW[c], Math.min(w, MAX_TABLE_COL))
    }
  }
  const sepW = strWidth(sep) * Math.max(0, nCols - 1)
  const total = colW.reduce((a, b) => a + b, 0) + sepW
  const aligned = total <= avail && nCols > 1

  for (const row of rows) {
    if (aligned) {
      const line = []
      for (let c = 0; c < nCols; c++) {
        const cell = row[c] || []
        const clipped = clipRuns(cell, colW[c])
        for (const r of clipped) push(out, line, r)
        const cw = runsWidth(clipped)
        if (cw < colW[c]) push(out, line, { t: " ".repeat(colW[c] - cw), w: colW[c] - cw, fg: C.text, src: { block: blockIdx, link: 0 } })
        if (c < nCols - 1) push(out, line, { t: sep, w: strWidth(sep), fg: C.borderDim, src: { block: blockIdx, link: 0 } })
      }
      out.push([{ t: " ".repeat(indent), w: indent, fg: C.text, src: { block: blockIdx, link: 0 } }, ...line])
      continue
    }
    const flat = []
    for (let c = 0; c < row.length; c++) {
      if (c) flat.push({ t: sep, w: strWidth(sep), fg: C.borderDim, src: { block: blockIdx, link: 0 } })
      for (const r of row[c]) flat.push(r)
    }
    if (flat.length) wrapInto(out, flat, { width, indent, blockIdx })
  }
}

export function layoutDetailed(blocks, width, opts = {}) {
  const out = []
  const blockStart = new Array(blocks.length).fill(-1)
  const pageWidth = Math.max(20, width | 0)
  const fieldText = opts.fieldText || null
  const imageFor = opts.imageFor || null
  // 表单字段是「活的」：每次重排按当前值重新生成文本，块本身保持只读
  const prep = (runs) => {
    if (!fieldText || !runs) return runs
    let copy = null
    for (let i = 0; i < runs.length; i++) {
      const r = runs[i]
      if (r.field) {
        if (!copy) copy = runs.slice()
        // raw：字段里的空格算内容（"[ 输入 ]" 不该被折叠成 "[ 输入 ]"）
        copy[i] = { ...r, t: fieldText(r.field), raw: true }
      }
    }
    return copy || runs
  }

  for (let bi = 0; bi < blocks.length; bi++) {
    const b = blocks[bi]
    blockStart[bi] = out.length
    const gap = b.gap === undefined ? 1 : b.gap
    if (out.length && gap > 0 && out[out.length - 1].length) out.push([])

    if (b.kind === "pre") {
      const indent = Math.min((b.indent || 0) + 2, pageWidth - 10)
      const text = (b.text || "").replace(/\t/g, "    ")
      for (const ln of text.split("\n")) {
        if (!ln.trim()) {
          out.push([])
          continue
        }
        wrapInto(out, [{ t: ln, code: true, raw: true }], {
          width: pageWidth,
          indent,
          quote: b.quote,
          blockIdx: bi,
          contPad: 2,
        })
      }
      continue
    }

    if (b.kind === "hr") {
      const qr = b.quote ? [{ t: "│ ", w: 2, fg: C.borderDim, src: { block: bi, link: 0 } }] : []
      out.push([...qr, { t: "─".repeat(Math.max(1, pageWidth - (b.quote ? 2 : 0))), w: pageWidth - (b.quote ? 2 : 0), fg: C.borderDim, src: { block: bi, link: 0 } }])
      continue
    }

    if (b.kind === "table") {
      if (b.rows && b.rows.length) tableInto(out, b, pageWidth, bi, prep)
      continue
    }

    // 单张图 + 已解码 → 画字符画（图片关闭时仍是 [图: alt] 占位）
    const cells = b.media && imageFor ? imageFor(b.media) : null
    if (cells) {
      const ind = Math.min(b.indent || 0, pageWidth - 10)
      for (const line of cellsToRuns(cells, ind)) out.push(line)
      if (b.media.alt) {
        const cap = " ".repeat(ind) + `[图: ${b.media.alt}]`
        out.push([{ t: cap, w: strWidth(cap), fg: C.weak, src: { block: bi, link: 0 } }])
      }
      continue
    }

    wrapInto(out, prep(b.runs || []), {
      width: pageWidth,
      indent: b.indent || 0,
      prefix: b.prefix || "",
      quote: b.quote || 0,
      blockIdx: bi,
    })
  }

  while (out.length && !out[out.length - 1].length) out.pop()
  return { lines: out, blockStart }
}

export function layout(blocks, width, opts = {}) {
  return layoutDetailed(blocks, width, opts).lines
}

export function linesToText(lines) {
  return lines.map((ln) => ln.map((r) => r.t).join("")).join("\n")
}

export function lineText(line) {
  let s = ""
  for (const r of line) s += r.t
  return s
}

export { runsWidth }
