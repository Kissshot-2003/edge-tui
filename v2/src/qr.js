// 二维码：从位图识别模块矩阵 → 1 模块 = 1 字符
//
// 移植自 v1 的 src/qr.js（那边依赖 pngjs；这里改成直接吃 RGBA，
// 由 src/png.js 提供像素）。核心思路没变：
//   1. 亮度二值化（阈值取 min/max 中点，适应深浅主题）
//   2. 取暗像素外接框 = 符号本体（静区是亮的，自然被切掉）
//   3. 对候选模块数 n（21..177）逐一切格采样，看哪一档"每格要么全黑要么全白"
//   4. 三个 7×7 定位角做硬校验，杜绝把照片/图标误判成二维码
//
// 为什么要 1:1 而不是降采样：终端里二维码只要丢一个模块就可能扫不出来，
// 而 1 模块 = 1 字符刚好能塞进 100 列的终端（version 10 以下是 57 模块）。

const BLACK = [0, 0, 0]
const WHITE = [255, 255, 255]

export function isQrCandidate(alt, w, h) {
  if (/二维码|扫码|扫一扫|条码|qr\s*code|barcode/i.test(String(alt || ""))) return true
  if (!w || !h) return false
  const min = Math.min(w, h)
  const max = Math.max(w, h)
  if (min >= 88 && min <= 520 && max - min <= Math.max(6, max * 0.08)) return true
  return false
}

/**
 * @param {Uint8Array} data RGBA
 * @returns {{n:number, bits:string, purity:number, src:string}|null}
 */
export function qrFromRgba(data, w, h) {
  if (!w || !h) return null
  const N = w * h
  if (N < 15 * 15) return null

  const lum = new Uint8Array(N)
  let lo = 255
  let hi = 0
  for (let i = 0; i < N; i++) {
    const L = (data[i * 4] * 299 + data[i * 4 + 1] * 587 + data[i * 4 + 2] * 114) / 1000
    lum[i] = L
    if (L < lo) lo = L
    if (L > hi) hi = L
  }
  if (hi - lo < 50) return null

  const mid = (lo + hi) / 2
  const bin = new Uint8Array(N)
  for (let i = 0; i < N; i++) bin[i] = lum[i] < mid ? 1 : 0

  let x0 = w
  let y0 = h
  let x1 = -1
  let y1 = -1
  for (let y = 0; y < h; y++) {
    const row = y * w
    for (let x = 0; x < w; x++) {
      if (!bin[row + x]) continue
      if (x < x0) x0 = x
      if (x > x1) x1 = x
      if (y < y0) y0 = y
      if (y > y1) y1 = y
    }
  }
  if (x1 < 0) return null
  const bw = x1 - x0 + 1
  const bh = y1 - y0 + 1
  if (bw < 15 || bh < 15) return null
  if (Math.abs(bw - bh) / Math.max(bw, bh) > 0.12) return null

  const sample = (n) => {
    const mw = bw / n
    const mh = bh / n
    if (mw < 1.2 || mh < 1.2) return null
    const bits = new Uint8Array(n * n)
    let purity = 0
    const r = 0.21
    for (let gy = 0; gy < n; gy++) {
      for (let gx = 0; gx < n; gx++) {
        const ix0 = Math.floor(x0 + (gx + 0.5 - r) * mw)
        const ix1 = Math.max(ix0 + 1, Math.ceil(x0 + (gx + 0.5 + r) * mw))
        const iy0 = Math.floor(y0 + (gy + 0.5 - r) * mh)
        const iy1 = Math.max(iy0 + 1, Math.ceil(y0 + (gy + 0.5 + r) * mh))
        let s = 0
        let c = 0
        for (let py = iy0; py < iy1 && py < h; py++) {
          const row = py * w
          for (let px = ix0; px < ix1 && px < w; px++) {
            s += bin[row + px]
            c++
          }
        }
        if (!c) return null
        const v = s / c
        bits[gy * n + gx] = v > 0.5 ? 1 : 0
        purity += Math.abs(v - 0.5) * 2
      }
    }
    return { n, bits, purity: purity / (n * n) }
  }

  let best = null
  for (let n = 21; n <= 177; n += 4) {
    const t = sample(n)
    if (t && (!best || t.purity > best.purity)) best = t
  }
  if (!best || best.purity < 0.72) return null

  const n = best.n
  const b = best.bits
  const finderOK = (ox, oy) => {
    for (let y = 0; y < 7; y++) {
      for (let x = 0; x < 7; x++) {
        const ring = x === 0 || x === 6 || y === 0 || y === 6
        const core = x >= 2 && x <= 4 && y >= 2 && y <= 4
        if (b[(oy + y) * n + (ox + x)] !== (ring || core ? 1 : 0)) return false
      }
    }
    return true
  }
  if (!finderOK(0, 0) || !finderOK(n - 7, 0) || !finderOK(0, n - 7)) return null

  let s = ""
  for (let i = 0; i < n * n; i++) s += b[i] ? "1" : "0"
  return { n, bits: s, purity: best.purity, src: w + "x" + h }
}

/**
 * 模块矩阵 → 终端单元格（half 模式：1 模块 = 1 字符宽 × 半字符高）。
 * 强制黑前景/白背景：深色主题下反色码很多扫码器不认。
 */
export function qrToCells(qr, { margin = 2 } = {}) {
  const n = qr.n
  const S = n + margin * 2
  const at = (x, y) => {
    const ix = x - margin
    const iy = y - margin
    if (ix < 0 || iy < 0 || ix >= n || iy >= n) return 0
    return qr.bits.charCodeAt(iy * n + ix) === 49 ? 1 : 0
  }
  const cols = S
  const rows = Math.ceil(S / 2)
  const ch = new Array(cols * rows)
  const fg = new Array(cols * rows)
  const bg = new Array(cols * rows)
  for (let r = 0; r < rows; r++) {
    for (let x = 0; x < cols; x++) {
      const top = at(x, r * 2)
      const bot = r * 2 + 1 < S ? at(x, r * 2 + 1) : 0
      const i = r * cols + x
      if (top && bot) {
        ch[i] = "█"
        fg[i] = BLACK
        bg[i] = WHITE
      } else if (top) {
        ch[i] = "▀"
        fg[i] = BLACK
        bg[i] = WHITE
      } else if (bot) {
        ch[i] = "▄"
        fg[i] = BLACK
        bg[i] = WHITE
      } else {
        ch[i] = " "
        fg[i] = WHITE
        bg[i] = WHITE
      }
    }
  }
  return { cols, rows, ch, fg, bg, n }
}
