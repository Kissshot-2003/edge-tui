// 锚点体检：统计页内锚点链接有多少能在锚点表里命中
// 用法：node v2/tests/check-anchors.mjs <url>
process.env.EDGE_TUI_NO_MAIN = "1"
const { loadPage } = await import("../run.mjs")
const { fragmentOf, sameDocument } = await import("../src/url.js")
const page = await loadPage(process.argv[2], 100)
let total = 0
let hit = 0
const miss = []
for (const l of page.links) {
  const f = fragmentOf(l.href)
  if (!f || !sameDocument(l.href, page.url)) continue
  total++
  if (page.anchorLine.has(f)) hit++
  else miss.push(f)
}
console.log(`页内锚点链接 ${total}，命中 ${hit}，未命中 ${miss.length}`)
for (const m of miss.slice(0, 8)) console.log("  miss:", JSON.stringify(m))
console.log("锚点表样本:", JSON.stringify([...page.anchorLine.keys()].slice(0, 5)))
