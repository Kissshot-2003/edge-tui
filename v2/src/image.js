// 图片 → 终端字符画
//
// 用「上半块」▀ 一格画两个像素：前景色是上半像素、背景色是下半像素。
// 这样 1 个字符 = 1 列 × 2 像素，行数减半，比纯 ASCII 灰度图清晰得多，
// 而且不依赖字体里的方块字形（▀ 在几乎所有等宽字体里都有）。
//
// 降采样用盒平均（box filter）：缩小时比最近邻少很多噪点，
// 二维码这类高对比图也能保住结构（真正的二维码走 qr.js 的 1:1 通路）。

const TRANSPARENT = 16 // alpha 低于这个值当作透明

/** 双线性/盒平均降采样到指定像素尺寸 */
export function resample(img, pw, ph) {
  const { width: sw, height: sh, data } = img
  const out = new Uint8Array(pw * ph * 4)
  for (let y = 0; y < ph; y++) {
    const y0 = Math.floor((y * sh) / ph)
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * sh) / ph))
    for (let x = 0; x < pw; x++) {
      const x0 = Math.floor((x * sw) / pw)
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * sw) / pw))
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      let n = 0
      for (let sy = y0; sy < y1 && sy < sh; sy++) {
        for (let sx = x0; sx < x1 && sx < sw; sx++) {
          const i = (sy * sw + sx) * 4
          const al = data[i + 3]
          r += data[i] * al
          g += data[i + 1] * al
          b += data[i + 2] * al
          a += al
          n++
        }
      }
      const o = (y * pw + x) * 4
      if (!n || a === 0) {
        out[o + 3] = 0
        continue
      }
      // 预乘后再除，避免透明边缘发黑
      out[o] = Math.round(r / a)
      out[o + 1] = Math.round(g / a)
      out[o + 2] = Math.round(b / a)
      out[o + 3] = Math.round(a / n)
    }
  }
  return { width: pw, height: ph, data: out }
}

/**
 * 选择字符尺寸并渲染。
 * @param {{width:number,height:number,data:Uint8Array}} img
 * @param {{maxCols:number, maxRows:number}} box
 * @returns {{cols:number, rows:number, ch:string[], fg:Array, bg:Array}}
 */
export function renderArt(img, { maxCols = 60, maxRows = 24 } = {}) {
  const margin = 2
  // 每个字符格承载 2 个像素行
  const pxRows = Math.max(2, maxRows * 2)
  let cols = Math.min(Math.max(1, img.width), Math.max(1, maxCols - margin * 2))
  let rowsPx = Math.round((cols * img.height) / img.width)
  if (rowsPx > pxRows) {
    rowsPx = pxRows
    cols = Math.max(1, Math.round((rowsPx * img.width) / img.height))
  }
  if (rowsPx < 2) rowsPx = 2
  const small = resample(img, cols, rowsPx)
  const rows = Math.ceil(rowsPx / 2)
  const W = cols + margin * 2
  const ch = new Array(W * rows).fill(" ")
  const fg = new Array(W * rows).fill(null)
  const bg = new Array(W * rows).fill(null)

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const topI = (r * 2 * cols + c) * 4
      const botI = ((r * 2 + 1) * cols + c) * 4
      const topA = r * 2 < rowsPx ? small.data[topI + 3] : 0
      const botA = r * 2 + 1 < rowsPx ? small.data[botI + 3] : 0
      const idx = r * W + (c + margin)
      if (topA < TRANSPARENT && botA < TRANSPARENT) {
        ch[idx] = " "
        continue
      }
      const top = topA >= TRANSPARENT ? [small.data[topI], small.data[topI + 1], small.data[topI + 2]] : null
      const bot = botA >= TRANSPARENT ? [small.data[botI], small.data[botI + 1], small.data[botI + 2]] : null
      if (top && bot) {
        ch[idx] = "▀"
        fg[idx] = top
        bg[idx] = bot
      } else if (top) {
        ch[idx] = "▀"
        fg[idx] = top
      } else {
        ch[idx] = "▄"
        fg[idx] = bot
      }
    }
  }
  return { cols: W, rows, ch, fg, bg }
}

const sameColor = (a, b) => a === b || (Array.isArray(a) && Array.isArray(b) && a[0] === b[0] && a[1] === b[1] && a[2] === b[2])

/** 把 cells 转成 flow 的行结构（runs） */
export function cellsToRuns(cells, indent = 0) {
  const out = []
  for (let r = 0; r < cells.rows; r++) {
    const line = []
    if (indent > 0) line.push({ t: " ".repeat(indent), w: indent, fg: null, src: { block: 0, link: 0, field: 0 } })
    for (let c = 0; c < cells.cols; c++) {
      const i = r * cells.cols + c
      const t = cells.ch[i] || " "
      const fg = cells.fg[i]
      const bg = cells.bg[i]
      const last = line[line.length - 1]
      if (last && sameColor(last.fg ?? null, fg) && sameColor(last.bg ?? null, bg) && t !== " ") {
        last.t += t
        last.w += 1
        continue
      }
      line.push({ t, w: 1, fg: fg || undefined, bg: bg || undefined, src: { block: 0, link: 0, field: 0 } })
    }
    out.push(line)
  }
  return out
}
