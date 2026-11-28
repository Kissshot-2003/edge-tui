// 测试用：生成最小 PNG（只依赖 zlib，不引入 pngjs）
import zlib from "node:zlib"

let TABLE = null
function crcTable() {
  if (TABLE) return TABLE
  TABLE = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    TABLE[n] = c >>> 0
  }
  return TABLE
}

function crc32(buf) {
  const t = crcTable()
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = t[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, "latin1")
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([len, typeBuf, data, crc])
}

/**
 * @param {number} w
 * @param {number} h
 * @param {Uint8Array} rgba w*h*4
 * @param {{filter?: 0|1|2|3|4, interlace?: number}} opts
 */
export function makePng(w, h, rgba, { filter = 0, interlace = 0 } = {}) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8
  ihdr[9] = 6 // RGBA
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = interlace

  const stride = w * 4
  const raw = Buffer.alloc((stride + 1) * h)
  let p = 0
  for (let y = 0; y < h; y++) {
    raw[p++] = filter
    const row = rgba.subarray(y * stride, (y + 1) * stride)
    for (let i = 0; i < stride; i++) {
      const a = i >= 4 ? row[i - 4] : 0
      const b = y > 0 ? rgba[(y - 1) * stride + i] : 0
      const c = y > 0 && i >= 4 ? rgba[(y - 1) * stride + i - 4] : 0
      let v = row[i]
      if (filter === 1) v = (v - a) & 0xff
      else if (filter === 2) v = (v - b) & 0xff
      else if (filter === 3) v = (v - ((a + b) >> 1)) & 0xff
      else if (filter === 4) {
        const pp = a + b - c
        const pa = Math.abs(pp - a)
        const pb = Math.abs(pp - b)
        const pc = Math.abs(pp - c)
        const pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c
        v = (v - pred) & 0xff
      }
      raw[p++] = v
    }
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ])
}

/** 生成一个能通过二维码定位角校验的合成矩阵（21×21，version 1） */
export function makeQrMatrix() {
  const n = 21
  const bits = new Uint8Array(n * n)
  const set = (x, y, v) => {
    if (x >= 0 && y >= 0 && x < n && y < n) bits[y * n + x] = v ? 1 : 0
  }
  const finder = (ox, oy) => {
    for (let y = 0; y < 7; y++) {
      for (let x = 0; x < 7; x++) {
        const ring = x === 0 || x === 6 || y === 0 || y === 6
        const core = x >= 2 && x <= 4 && y >= 2 && y <= 4
        set(ox + x, oy + y, ring || core)
      }
    }
  }
  finder(0, 0)
  finder(n - 7, 0)
  finder(0, n - 7)
  // 中间填点伪随机数据（避开三个定位角）
  let seed = 12345
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const inFinder = (x < 8 && y < 8) || (x >= n - 8 && y < 8) || (x < 8 && y >= n - 8)
      if (inFinder) continue
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      bits[y * n + x] = (seed >> 16) & 1
    }
  }
  return { n, bits }
}

/** 把二维码矩阵放大成 RGBA 位图（含静区） */
export function qrToPng(qr, scale = 4, quiet = 4) {
  const size = (qr.n + quiet * 2) * scale
  const data = new Uint8Array(size * size * 4).fill(255)
  for (let my = 0; my < qr.n; my++) {
    for (let mx = 0; mx < qr.n; mx++) {
      if (!qr.bits[my * qr.n + mx]) continue
      for (let y = 0; y < scale; y++) {
        for (let x = 0; x < scale; x++) {
          const px = (mx + quiet) * scale + x
          const py = (my + quiet) * scale + y
          const o = (py * size + px) * 4
          data[o] = data[o + 1] = data[o + 2] = 0
        }
      }
    }
  }
  return { width: size, height: size, data }
}
