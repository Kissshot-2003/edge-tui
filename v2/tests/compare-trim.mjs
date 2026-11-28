// 正文抽取对比：同一页面在 auto / full 下的行数、字符数、丢字比例
// 用法：node v2/tests/compare-trim.mjs [url...]
process.env.EDGE_TUI_NO_MAIN = "1"
const { loadPage } = await import("file:///C:/%E9%80%9A%E7%94%A8%E5%B7%A5%E7%A8%8B/edge-tui/v2/run.mjs")

const urls = process.argv.slice(2)
if (!urls.length) {
  console.error("用法: node v2/tests/compare-trim.mjs <url> [url...]")
  process.exit(1)
}

const pad = (s, n) => String(s).padEnd(n)
console.log(pad("站点", 34) + pad("auto 行", 9) + pad("full 行", 9) + pad("保留", 8) + pad("丢弃字符", 10) + "裁剪")
for (const url of urls) {
  let auto, full
  try {
    auto = await loadPage(url, 100, { full: false })
    full = await loadPage(url, 100, { full: true })
  } catch (e) {
    console.log(pad(url, 34) + "ERR " + e.message)
    continue
  }
  const t = auto.trimmed
  console.log(
    pad(url.replace(/^https?:\/\//, "").slice(0, 33), 34) +
      pad(auto.lines.length, 9) +
      pad(full.lines.length, 9) +
      pad(t ? (t.ratio * 100).toFixed(0) + "%" : "100%", 8) +
      pad(t ? t.removed : 0, 10) +
      (t ? "是" : "否")
  )
}
