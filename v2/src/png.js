// 最小 PNG 解码器（零依赖）
//
// 只解静态图里最常见的那些：非隔行、8-bit（16-bit 取高位），
// 灰度 / 真彩 / 调色板 / 带 alpha 五种 colorType。
// 隔行（Adam7）和 APNG 直接返回 null —— 上层当"这张图不支持"处理，
// 比悄悄解出错色要诚实。

import zlib from "node:zlib"

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const MAX_PIXELS = 4_000_000

function paeth(a, b, c) {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

/**
 * @param {Buffer|Uint8Array} buf
 * @returns {{width:number, height:number, data:Uint8Array}|null}
 */
export function decodePng(buf) {
  if (!buf || buf.length < 8 + 25) return null
  for (let i = 0; i < 8; i++) if (buf[i] !== SIG[i]) return null

  let off = 8
  let ihdr = null
  let plte = null
  let trns = null
  const idat = []

  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off)
    const type = buf.toString("latin1", off + 4, off + 8)
    const body = buf.subarray(off + 8, off + 8 + len)
    if (body.length < len) return null
    if (type === "IHDR") {
      if (len < 13) return null
      ihdr = {
        width: body.readUInt32BE(0),
        height: body.readUInt32BE(4),
        depth: body[8],
        colorType: body[9],
        compression: body[10],
        filter: body[11],
        interlace: body[12],
      }
    } else if (type === "PLTE") {
      plte = body
    } else if (type === "tRNS") {
      trns = body
    } else if (type === "IDAT") {
      idat.push(body)
    } else if (type === "IEND") {
      break
    }
    off += 12 + len // length + type + data + crc
  }

  if (!ihdr || !idat.length) return null
  const { width, height, depth, colorType, interlace, compression } = ihdr
  if (!width || !height || width * height > MAX_PIXELS) return null
  if (interlace !== 0) return null
  if (compression !== 0) return null
  if (![0, 2, 3, 4, 6].includes(colorType)) return null
  if (![8, 16].includes(depth)) return null
  if (colorType === 3 && !plte) return null

  const channels = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : 4
  const bytesPerSample = depth === 16 ? 2 : 1
  const bpp = channels * bytesPerSample
  const stride = width * bpp

  let raw
  try {
    raw = zlib.inflateSync(Buffer.concat(idat))
  } catch {
    return null
  }
  if (raw.length < (stride + 1) * height) return null

  // 反滤波（逐行）
  const out = Buffer.alloc(stride * height)
  let pos = 0
  for (let y = 0; y < height; y++) {
    const filter = raw[pos++]
    const line = raw.subarray(pos, pos + stride)
    pos += stride
    const cur = out.subarray(y * stride, (y + 1) * stride)
    const prev = y > 0 ? out.subarray((y - 1) * stride, y * stride) : null
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0
      const b = prev ? prev[x] : 0
      const c = prev && x >= bpp ? prev[x - bpp] : 0
      let v = line[x]
      if (filter === 1) v += a
      else if (filter === 2) v += b
      else if (filter === 3) v += (a + b) >> 1
      else if (filter === 4) v += paeth(a, b, c)
      else if (filter !== 0) return null
      cur[x] = v & 0xff
    }
  }

  const rgba = new Uint8Array(width * height * 4)
  const sample = (rowBase, i) => {
    if (bytesPerSample === 1) return out[rowBase + i]
    // 16-bit：取高字节（视觉上足够，且省一半内存）
    return out[rowBase + i * 2]
  }

  for (let y = 0; y < height; y++) {
    const rowBase = y * stride
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4
      if (colorType === 0) {
        const g = sample(rowBase, x)
        rgba[o] = rgba[o + 1] = rgba[o + 2] = g
        rgba[o + 3] = 255
      } else if (colorType === 4) {
        const g = sample(rowBase, x * 2)
        rgba[o] = rgba[o + 1] = rgba[o + 2] = g
        rgba[o + 3] = sample(rowBase, x * 2 + 1)
      } else if (colorType === 2) {
        rgba[o] = sample(rowBase, x * 3)
        rgba[o + 1] = sample(rowBase, x * 3 + 1)
        rgba[o + 2] = sample(rowBase, x * 3 + 2)
        rgba[o + 3] = 255
      } else if (colorType === 6) {
        rgba[o] = sample(rowBase, x * 4)
        rgba[o + 1] = sample(rowBase, x * 4 + 1)
        rgba[o + 2] = sample(rowBase, x * 4 + 2)
        rgba[o + 3] = sample(rowBase, x * 4 + 3)
      } else {
        // 调色板
        const idx = out[rowBase + x]
        const p = idx * 3
        rgba[o] = plte[p]
        rgba[o + 1] = plte[p + 1]
        rgba[o + 2] = plte[p + 2]
        rgba[o + 3] = trns && idx < trns.length ? trns[idx] : 255
      }
    }
  }

  return { width, height, data: rgba }
}
