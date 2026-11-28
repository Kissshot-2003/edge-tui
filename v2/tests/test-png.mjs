import assert from "node:assert/strict"
import { decodePng } from "../src/png.js"
import { makePng, makeQrMatrix, qrToPng } from "./png-fixture.mjs"

let n = 0
const eq = (a, b, m) => {
  n++
  assert.equal(a, b, m)
}
const ok = (c, m) => {
  n++
  assert.ok(c, m)
}

// 2×2 RGBA，逐滤镜解码
const rgba = new Uint8Array([
  255, 0, 0, 255, /**/ 0, 255, 0, 255,
  0, 0, 255, 255, /**/ 255, 255, 0, 128,
])
for (const filter of [0, 1, 2, 3, 4]) {
  const img = decodePng(makePng(2, 2, rgba, { filter }))
  ok(img, `filter=${filter} 解码成功`)
  eq(img.width, 2)
  eq(img.height, 2)
  eq([...img.data.slice(0, 4)].join(","), "255,0,0,255", `filter=${filter} 第一像素`)
  eq([...img.data.slice(12, 16)].join(","), "255,255,0,128", `filter=${filter} 第四像素 alpha`)
}

// 非 PNG / 空
eq(decodePng(Buffer.from("not a png")), null)
eq(decodePng(Buffer.alloc(0)), null)

// 隔行直接放弃（诚实失败，不出错色）
eq(decodePng(makePng(1, 1, new Uint8Array([0, 0, 0, 255]), { interlace: 1 })), null)

// 截断的 IDAT 不崩
{
  const png = makePng(2, 2, rgba)
  eq(decodePng(png.subarray(0, 40)), null)
}

// 尺寸上限
{
  const ihdrHack = makePng(2, 2, rgba)
  ihdrHack.writeUInt32BE(99999, 8 + 8) // width
  eq(decodePng(ihdrHack), null, "超大尺寸拒绝")
}

// QR 位图能解出 21×21
{
  const qr = makeQrMatrix()
  const img = qrToPng(qr, 4, 4)
  const decoded = decodePng(makePng(img.width, img.height, img.data))
  ok(decoded, "QR PNG 解码")
  eq(decoded.width, img.width)
}

console.log(`test-png: ${n} 条通过`)
