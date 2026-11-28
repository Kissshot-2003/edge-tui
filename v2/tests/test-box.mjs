import assert from "node:assert/strict"
import { parseHTML } from "../src/html.js"
import { extractBlocks, resolveUrl } from "../src/box.js"

let n = 0
const ok = (c, m) => {
  n++
  assert.ok(c, m)
}
const eq = (a, b, m) => {
  n++
  assert.equal(a, b, m)
}

const ex = (html, url = "https://site.test/dir/page") =>
  extractBlocks(parseHTML(html), { url })

const textOf = (b) => (b.runs || []).map((r) => r.t).join("")

// URL 解析
eq(resolveUrl("https://a.test/x/y", "/z"), "https://a.test/z")
eq(resolveUrl("https://a.test/x/y", "z"), "https://a.test/x/z")
eq(resolveUrl("https://a.test/x/y", "https://b.test/"), "https://b.test/")
eq(resolveUrl("https://a.test/", "javascript:void(0)"), "")
eq(resolveUrl("https://a.test/", "mailto:a@b.c"), "")

// 站点外壳（nav/header/footer/aside/role=navigation）不占正文
{
  const r = ex(`<body>
    <nav>菜单一 菜单二</nav>
    <header>站点标题</header>
    <aside>侧栏广告</aside>
    <footer>版权信息</footer>
    <div role="navigation">面包屑</div>
    <main><h1>正文标题</h1><p>正文段落</p></main>
  </body>`)
  const all = r.blocks.map(textOf).join("\n")
  ok(!all.includes("菜单一"), "nav 被跳过")
  ok(!all.includes("站点标题"), "站点 header 被跳过")
  ok(!all.includes("侧栏广告"), "aside 被跳过")
  ok(!all.includes("版权信息"), "footer 被跳过")
  ok(!all.includes("面包屑"), "role=navigation 被跳过")
  ok(all.includes("正文标题") && all.includes("正文段落"), "main 保留")
}

// 文章内的 header 保留
{
  const r = ex("<article><header><h2>文章标题</h2></header><p>正文</p></article>")
  ok(r.blocks.map(textOf).join(" ").includes("文章标题"), "article header 保留")
}

// 标题级别
{
  const r = ex("<h1>A</h1><h3>B</h3>")
  eq(r.blocks[0].kind, "heading")
  eq(r.blocks[0].level, 1)
  eq(r.blocks[1].level, 3)
}

// 链接：绝对化、去重 id、只收有 href 的
{
  const r = ex('<p><a href="/a">甲</a> <a>无链接</a> <a href="/b">乙</a></p>')
  eq(r.links.length, 2)
  eq(r.links[0].href, "https://site.test/a")
  eq(r.links[0].text, "甲")
  const runs = r.blocks[0].runs
  ok(runs.some((x) => x.link === 1 && x.t.includes("甲")), "链接 run 带 id")
  ok(runs.some((x) => x.t.includes("无链接") && !x.link), "无 href 不计链接")
}

// 媒体：alt 变占位，svg 丢弃
{
  const r = ex('<p><img src="/a.png" alt="架构图"><svg><path d="M0 0"/></svg></p>')
  const t = r.blocks.map(textOf).join("")
  ok(t.includes("[图: 架构图]"), "图片占位")
  ok(r.links.length === 0, "img 不是链接")
}

// 列表：有序 / 无序 / 嵌套缩进
{
  const r = ex("<ul><li>一</li><li>二<ul><li>内</li></ul></li></ul><ol><li>甲</li><li>乙</li></ol>")
  const items = r.blocks.filter((b) => b.prefix)
  ok(items.some((b) => b.prefix === "• " && textOf(b).includes("一")), "无序项")
  ok(items.some((b) => b.prefix === "1. " && textOf(b).includes("甲")), "有序项从 1 开始")
  ok(items.some((b) => b.indent >= 4 && textOf(b).includes("内")), "嵌套项缩进")
}

// 代码块保空白
{
  const r = ex("<pre>  a = 1\n  b = 2\n\n  c = 3</pre>")
  const pre = r.blocks.find((b) => b.kind === "pre")
  ok(pre && pre.text.includes("  a = 1"), "pre 保留缩进")
  ok(pre.text.includes("\n\n"), "pre 保留空行")
}

// 表格
{
  const r = ex("<table><tr><th>名</th><th>值</th></tr><tr><td>a</td><td>1</td></tr></table>")
  const t = r.blocks.find((b) => b.kind === "table")
  eq(t.rows.length, 2)
  eq(t.rows[0].length, 2)
  eq(t.rows[1][0].map((x) => x.t).join(""), "a")
}

// 隐藏元素
{
  const r = ex('<p>可见</p><div style="display:none">隐藏A</div><p hidden>隐藏B</p><span aria-hidden="true">隐藏C</span>')
  const t = r.blocks.map(textOf).join("")
  ok(t.includes("可见"))
  ok(!t.includes("隐藏A") && !t.includes("隐藏B") && !t.includes("隐藏C"), "三种隐藏都跳过")
}

// 表单控件占位
{
  const r = ex('<form><input name="q" placeholder="搜索"><input type="checkbox" checked><button>提交</button></form>')
  const t = r.blocks.map(textOf).join(" ")
  ok(t.includes("[搜索]"), "输入框占位")
  ok(t.includes("[x]"), "勾选框")
  ok(t.includes("[ 提交 ]"), "按钮")
}

// 重复标签（自定义元素常见）去重
{
  const r = ex("<button><span>下载</span><span>下载</span></button>")
  const t = r.blocks.map(textOf).join("")
  eq((t.match(/下载/g) || []).length, 1, "重复文本只留一份")
}

// 文本预算：超长正文被截断而不是把内存吃满
{
  const big = "<p>" + "词".repeat(400000) + "</p>"
  const r = ex(big)
  const len = r.blocks.map(textOf).join("").length
  ok(len <= 620000, "截断生效: " + len)
}

// 不在表单里的控件只当文字，不进 Tab 焦点（否则满页死按钮）
{
  const r = ex('<input placeholder="搜索"><button>Go</button><input type="submit" value="发">')
  eq(r.fields.length, 0, "无表单 → 不产生字段")
  eq(r.forms.length, 0)
  const t = r.blocks.map(textOf).join(" ")
  ok(t.includes("[ 搜索 ]") && t.includes("[ Go ]") && t.includes("[ 发 ]"), "降级成占位文字")
}

// 表格：colspan / rowspan 网格化
{
  const r = ex(`<table>
    <tr><th colspan="2">合并表头</th><th>第三列</th></tr>
    <tr><td rowspan="2">竖跨</td><td>b1</td><td>c1</td></tr>
    <tr><td>b2</td><td>c2</td></tr>
  </table>`)
  const t = r.blocks.find((b) => b.kind === "table")
  eq(t.rows.length, 3, "三行")
  for (const row of t.rows) eq(row.length, 3, "每行三格（含占位）")
  eq(t.rows[0][0].map((x) => x.t).join(""), "合并表头")
  eq(t.rows[0][1].length, 0, "colspan 的第二格是占位")
  eq(t.rows[1][0].map((x) => x.t).join(""), "竖跨")
  eq(t.rows[2][0].length, 0, "rowspan 的第二行首格是占位")
  eq(t.rows[2][1].map((x) => x.t).join(""), "b2", "占位后单元格不错位")
  ok(t.rows[0][0].some((x) => x.b), "表头加粗")
}

console.log(`test-box: ${n} 条通过`)
