import assert from "node:assert/strict"
import { parseHTML } from "../src/html.js"
import { extractBlocks } from "../src/box.js"
import { layout, layoutDetailed, linesToText, lineText } from "../src/flow.js"
import { strWidth } from "../src/term.js"

let n = 0
const ok = (c, m) => {
  n++
  assert.ok(c, m)
}
const eq = (a, b, m) => {
  n++
  assert.equal(a, b, m)
}

const build = (html, width) => layout(extractBlocks(parseHTML(html), { url: "https://t.test/" }).blocks, width)
const maxW = (lines) => Math.max(0, ...lines.map((ln) => ln.reduce((s, r) => s + (r.w ?? strWidth(r.t)), 0)))

// 行宽绝不超过窗口（含缩进/项目符号/表格）
{
  const html =
    "<h1>标题标题标题标题标题标题</h1>" +
    "<p>" + "很长的中文段落。".repeat(20) + "</p>" +
    "<ul><li>" + "嵌套列表内容。".repeat(12) + "</li></ul>" +
    "<blockquote>" + "引用里的长句子。".repeat(10) + "</blockquote>"
  for (const w of [20, 40, 80, 120]) {
    const lines = build(html, w)
    ok(maxW(lines) <= w, `宽度 ${w} 未溢出（实际 ${maxW(lines)}）`)
  }
}

// CJK 每字可断：20 列中文 60 字至少 3 行
{
  const lines = build("<p>" + "中".repeat(60) + "</p>", 20)
  ok(lines.length >= 3, "中文折行行数 " + lines.length)
  for (const ln of lines) ok(lineText(ln).replace(/\s/g, "").length <= 20, "每行 ≤20 字")
}

// 拉丁词不从中间断开（有 CJK 边界时）
{
  const lines = build("<p>请求（request）由客户端发起</p>", 14)
  const broken = lines.some((ln) => /req$/i.test(lineText(ln).trim()))
  ok(!broken, "不在 request 中间断开: " + JSON.stringify(lines.map(lineText)))
}

// 项目符号悬挂缩进：续行与首行文字对齐
{
  const lines = build("<ul><li>" + "一二三四五六七八九十".repeat(3) + "</li></ul>", 20)
  ok(lineText(lines[0]).startsWith("  • "), "首行有项目符号")
  ok(/^\s{4,}/.test(lineText(lines[1])), "续行悬挂缩进: " + JSON.stringify(lineText(lines[1])))
}

// 表格对齐：两列同时出现分隔符
{
  const lines = build("<table><tr><th>名称</th><th>值</th></tr><tr><td>a</td><td>1</td></tr></table>", 40)
  const txt = linesToText(lines)
  ok(txt.includes("名称") && txt.includes("│") && txt.includes("1"), "表格渲染")
  ok(maxW(lines) <= 40, "表格不溢出")
}

// 超宽表格退化为折行而不是丢列
{
  const long = "<table><tr><td>" + "甲".repeat(50) + "</td><td>" + "乙".repeat(50) + "</td></tr></table>"
  const lines = build(long, 30)
  const txt = linesToText(lines).replace(/\s/g, "")
  ok(txt.includes("甲") && txt.includes("乙"), "超宽表格两列都保留")
  ok(maxW(lines) <= 30, "超宽表格不溢出")
}

// pre 保留缩进与空行
{
  const lines = build("<pre>  a\n\n  b</pre>", 40)
  eq(lineText(lines[0]), "    a", "pre 缩进 + 全局缩进")
  ok(lines.some((l) => l.length === 0), "pre 空行")
}

// 长 URL 不产生空行
{
  const lines = build("<p>https://example.test/" + "x".repeat(120) + "</p>", 40)
  ok(lines.every((l) => lineText(l).trim().length > 0), "长单词无空行")
  ok(maxW(lines) <= 40, "长单词不溢出")
}

// 锚点：标题 id 记在块上，layoutDetailed 能给出它的起始行
{
  const blocks = extractBlocks(parseHTML('<p>前言</p><h2 id="sec">章节</h2><p>正文</p>'), { url: "https://t.test/" }).blocks
  const { lines, blockStart } = layoutDetailed(blocks, 40)
  const bi = blocks.findIndex((b) => b.anchor === "sec")
  ok(bi >= 0, "标题块带 anchor")
  const at = blockStart[bi]
  ok(at >= 0, "blockStart 有值")
  ok(lineText(lines[at]).includes("章节") || lineText(lines[at + 1] || []).includes("章节"), "起始行对上标题")
}

console.log(`test-flow: ${n} 条通过`)
