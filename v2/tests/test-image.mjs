import assert from "node:assert/strict"
import { resample, renderArt, cellsToRuns } from "../src/image.js"

let n = 0
const eq = (a, b, m) => {
  n++
  assert.equal(a, b, m)
}
const ok = (c, m) => {
  n++
  assert.ok(c, m)
}

function solid(w, h, rgba) {
  const data = new Uint8Array(w * h * 4)
  for (let i = 0; i < w * h; i++) data.set(rgba, i * 4)
  return { width: w, height: h, data }
}

// 盒平均：黑白棋盘缩一半 → 灰色
{
  const w = 4
  const h = 4
  const data = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = (x + y) % 2 ? 255 : 0
      const o = (y * w + x) * 4
      data[o] = data[o + 1] = data[o + 2] = v
      data[o + 3] = 255
    }
  }
  const small = resample({ width: w, height: h, data }, 2, 2)
  eq(small.width, 2)
  for (let i = 0; i < 4; i++) ok(Math.abs(small.data[i * 4] - 127) <= 1, "两黑两白平均成 ~127（实际 " + small.data[i * 4] + "）")
}

// 尺寸选择：宽 1000 高 500 的图，限制 40 列 10 行 → 宽 40、行数减半后再限
{
  const img = solid(1000, 500, [10, 20, 30, 255])
  const cells = renderArt(img, { maxCols: 44, maxRows: 10 })
  ok(cells.cols <= 44 + 4, "列宽受限: " + cells.cols)
  ok(cells.rows <= 10, "行数受限: " + cells.rows)
  ok(cells.rows >= 1)
}

// 全不透明 → 全用 ▀（上色=fg，下色=bg）
{
  const cells = renderArt(solid(2, 2, [200, 100, 50, 255]), { maxCols: 10, maxRows: 5 })
  eq(cells.cols, 2 + 4, "左右各留 2 列白边")
  eq(cells.rows, 1, "2 像素高 = 1 行")
  const middle = cells.ch[2]
  eq(middle, "▀")
  eq(cells.fg[2].join(","), "200,100,50")
  eq(cells.bg[2].join(","), "200,100,50")
  eq(cells.ch[0], " ", "边距是空格")
}

// 全透明 → 什么都不画（让终端背景透出来）
{
  const cells = renderArt(solid(4, 4, [0, 0, 0, 0]), { maxCols: 10, maxRows: 5 })
  ok(cells.ch.every((c) => c === " "), "全透明不产生色块")
  ok(cells.fg.every((f) => f === null))
}

// 上下不同色 → fg/bg 分开
{
  const data = new Uint8Array(1 * 2 * 4)
  data.set([255, 0, 0, 255], 0)
  data.set([0, 0, 255, 255], 4)
  const cells = renderArt({ width: 1, height: 2, data }, { maxCols: 10, maxRows: 5 })
  const i = 2
  eq(cells.ch[i], "▀")
  eq(cells.fg[i].join(","), "255,0,0")
  eq(cells.bg[i].join(","), "0,0,255")
}

// cellsToRuns：同色合并、缩进、空格
{
  const cells = { cols: 3, rows: 1, ch: ["a", "a", " "], fg: [[1, 2, 3], [1, 2, 3], null], bg: [null, null, null] }
  const lines = cellsToRuns(cells, 2)
  eq(lines.length, 1)
  const line = lines[0]
  eq(line[0].t, "  ", "缩进")
  eq(line[1].t, "aa", "同色合并")
  eq(line[1].w, 2)
}

console.log(`test-image: ${n} 条通过`)
