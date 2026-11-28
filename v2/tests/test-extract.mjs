import assert from "node:assert/strict"
import { parseHTML } from "../src/html.js"
import { extractBlocks, analyzeContent, pickContentRoot } from "../src/box.js"

let n = 0
const ok = (c, m) => {
  n++
  assert.ok(c, m)
}
const eq = (a, b, m) => {
  n++
  assert.equal(a, b, m)
}

const URL_ = "https://site.test/post"
const ex = (html, mode = "auto") => extractBlocks(parseHTML(html), { url: URL_, mode })
const textOf = (page) => page.blocks.map((b) => (b.runs || []).map((r) => r.t).join("")).join("\n")

const LONG = "这是正文段落，用来模拟真实文章的密度与长度，包含标点、术语和解释。".repeat(4)
const SIDE = "公告：本站将于本周六凌晨进行例行维护，期间可能短暂不可用，请提前保存草稿。".repeat(3)

const ARTICLE = `<!doctype html><html><body>
<h1>深入理解终端渲染</h1>
<div class="wrap">
  <div class="post-body">
    <p>${LONG}</p>
    <p>${LONG}</p>
    <p>${LONG}</p>
  </div>
  <div class="extra-panel">
    <p>${SIDE}</p>
    <p>${SIDE}</p>
  </div>
</div>
</body></html>`

// 1. 有副栏时：默认裁掉副栏，但保留容器外的标题
{
  const page = ex(ARTICLE)
  ok(page.trimmed, "发生裁剪")
  const text = textOf(page)
  ok(text.includes("深入理解终端渲染"), "容器外的 h1 被补回来")
  ok(text.includes("这是正文段落"), "正文保留")
  ok(!text.includes("例行维护"), "副栏被裁掉")
  ok(page.trimmed.ratio > 0.2 && page.trimmed.ratio < 1, "保留比例合理: " + page.trimmed.ratio)
  ok(page.trimmed.removed >= 150, "丢弃量记录: " + page.trimmed.removed)
}

// 2. 全文模式：副栏还在
{
  const page = ex(ARTICLE, "full")
  eq(page.trimmed, null, "full 模式没有裁剪元数据")
  ok(textOf(page).includes("例行维护"), "全文模式保留副栏")
}

// 3. 列表页（全是链接）不裁
{
  const html =
    "<body><div>" +
    Array.from({ length: 40 }, (_, i) => `<p><a href="/n/${i}">第 ${i} 条新闻标题链接文本</a></p>`).join("") +
    "</div></body>"
  const page = ex(html)
  eq(page.trimmed, null, "链接密度高 → 不裁")
}

// 4. 短页不裁（正文容器太小）
{
  const page = ex("<body><h1>短页</h1><p>只有一句话。</p></body>")
  eq(page.trimmed, null, "页面太短 → 不裁")
}

// 5. analyzeContent 的诊断字段能用
{
  const doc = parseHTML(ARTICLE)
  const a = analyzeContent(doc.root)
  ok(a.candidates.length >= 2, "候选数: " + a.candidates.length)
  ok(a.candidates[0].score >= a.candidates[a.candidates.length - 1].score, "候选按分数排序")
  ok(a.trim && a.reason === "ok", "判定与原因")
  ok(a.bodyText > 0 && a.best && a.best.linkDensity < 0.5, "最佳候选链接密度低")
  const picked = pickContentRoot(doc.root)
  ok(picked && picked.node && picked.trim, "pickContentRoot 返回可用的根")
}

// 6. 没有任何候选容器（纯 <p> 平铺）时不裁，也不炸
{
  const page = ex("<body>" + `<p>${LONG}</p>`.repeat(6) + "</body>")
  eq(page.trimmed, null, "无候选 → 整页")
  ok(textOf(page).includes("这是正文段落"))
}

// 7. 副栏量不够时不动刀（避免为了 5% 的噪声切掉结构）
{
  const tiny = `<body><div class="post-body"><p>${LONG.repeat(4)}</p></div><div class="extra"><p>一点点说明文字。</p></div></body>`
  eq(ex(tiny).trimmed, null, "副栏太小 → 不裁")
}

console.log(`test-extract: ${n} 条通过`)
