import assert from "node:assert/strict"
import { qrFromRgba, qrToCells, isQrCandidate } from "../src/qr.js"
import { makeQrMatrix, qrToPng } from "./png-fixture.mjs"

let n = 0
const eq = (a, b, m) => {
  n++
  assert.equal(a, b, m)
}
const ok = (c, m) => {
  n++
  assert.ok(c, m)
}

// 候选判定
ok(isQrCandidate("扫码登录", 0, 0), "alt 提到二维码")
ok(isQrCandidate("", 200, 200), "近正方形中等尺寸")
ok(!isQrCandidate("", 600, 600), "太大不像码")
ok(!isQrCandidate("架构图", 800, 300), "长宽比差太多")

// 合成 21×21 二维码 → 识别出 n=21，三个定位角通过
{
  const qr = makeQrMatrix()
  const img = qrToPng(qr, 4, 4)
  const got = qrFromRgba(img.data, img.width, img.height)
  ok(got, "识别成功")
  eq(got.n, 21, "version 1 = 21 模块")
  eq(got.bits.length, 441)
  ok(got.purity > 0.9, "纯度: " + got.purity.toFixed(2))
  // 能还原成单元格（1 模块 = 1 字符宽）
  const cells = qrToCells(got, { margin: 2 })
  eq(cells.cols, 25, "21 + 两侧静区 2")
  eq(cells.rows, 13, "25 行模块折半")
  ok(cells.ch.includes("█") && cells.ch.includes("▀"), "用到黑块字符")
  eq(cells.fg[cells.cols * 3 + 2].join(","), "0,0,0", "定位角是黑")
  eq(cells.bg[cells.cols * 3 + 2].join(","), "255,255,255", "背景是白")
}

// 渐变照片 → 不误判
{
  const w = 120
  const h = 120
  const data = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4
      data[o] = Math.round((x / w) * 255)
      data[o + 1] = Math.round((y / h) * 255)
      data[o + 2] = 128
      data[o + 3] = 255
    }
  }
  eq(qrFromRgba(data, w, h), null)
}

// 纯白/纯黑 → null（没有对比度）
{
  const w = 50
  const h = 50
  const white = new Uint8Array(w * h * 4).fill(255)
  eq(qrFromRgba(white, w, h), null)
}

console.log(`test-qr: ${n} 条通过`)
