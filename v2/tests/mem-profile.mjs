// 内存分段剖析：抓取 / 解析 / 提取 / 排版 各阶段 heap 增量
// 用法：node v2/tests/mem-profile.mjs <url> [width]
import { fetchPage } from "../src/net.js"
import { parseHTML } from "../src/html.js"
import { extractBlocks } from "../src/box.js"
import { layout } from "../src/flow.js"

const url = process.argv[2] || "https://developer.mozilla.org/zh-CN/docs/Web/HTTP/Overview"
const width = Number(process.argv[3]) || 100

const mb = (n) => (n / 1048576).toFixed(1) + "MB"
const snap = (label) => {
  const m = process.memoryUsage()
  console.log(
    String(label).padEnd(14) +
      "heap " + mb(m.heapUsed).padEnd(9) +
      "rss " + mb(m.rss).padEnd(9) +
      "ext " + mb(m.external)
  )
}

snap("起始")
const r = await fetchPage(url)
snap("抓取后(" + (r.bytes / 1024).toFixed(0) + "KB)")
const doc = parseHTML(r.html)
snap("解析后")
const html = r.html
r.html = ""
const ex = extractBlocks(doc, { url: r.url })
snap("提取后(" + ex.blocks.length + "块)")
doc.root = null
snap("丢树后")
const lines = layout(ex.blocks, width)
snap("排版后(" + lines.length + "行)")
globalThis.gc?.()
snap("gc后")
