import assert from "node:assert/strict"
import { parseHTML, decodeEntities, textContent } from "../src/html.js"

let n = 0
const ok = (cond, msg) => {
  n++
  assert.ok(cond, msg)
}
const eq = (a, b, msg) => {
  n++
  assert.equal(a, b, msg)
}

// 实体
eq(decodeEntities("a &amp; b"), "a & b")
eq(decodeEntities("&#x4e2d;&#25991;"), "中文")
eq(decodeEntities("&nbsp;"), "\u00a0")
eq(decodeEntities("&unknown;"), "&unknown;")
eq(decodeEntities("&lt;div&gt;"), "<div>")

// 隐式闭合：p / li / td
{
  const d = parseHTML("<body><p>a<p>b</p><ul><li>x<li>y</ul></body>")
  const body = d.root.children[0]
  eq(body.children.filter((c) => c.tag === "p").length, 2, "两个 p")
  const ul = body.children.find((c) => c.tag === "ul")
  eq(ul.children.filter((c) => c.tag === "li").length, 2, "两个 li")
}

{
  const d = parseHTML("<table><tr><td>a<td>b<tr><td>c</table>")
  const rows = d.root.children[0].children
  eq(rows.length, 2, "两行")
  eq(rows[0].children.length, 2, "第一行两格")
  eq(rows[1].children.length, 1, "第二行一格")
}

// 原始文本：script 里的标签不能被当成结构
{
  const d = parseHTML('<script>if (a<b) document.write("<p>x</p>")</script><p>真</p>')
  eq(d.root.children.length, 2, "script + p")
  eq(d.root.children[0].tag, "script")
  ok(textContent(d.root.children[0]).includes("<p>x</p>"), "script 原样保留")
  eq(d.root.children[1].tag, "p")
}

// 属性：引号 / 无引号 / 空值 / 自闭合
{
  const d = parseHTML('<div id="a" class=box data-x="1" hidden><img src=/x.png alt="图"><br/></div>')
  const div = d.root.children[0]
  eq(div.attrs.id, "a")
  eq(div.attrs.class, "box")
  eq(div.attrs.hidden, "", "布尔属性")
  eq(div.attrs["data-x"], undefined, "data-* 被丢弃")
  const img = div.children[0]
  eq(img.attrs.src, "/x.png")
  eq(img.attrs.alt, "图")
  eq(div.children[1].tag, "br")
}

// 标题与 base
{
  const d = parseHTML('<head><title>标题 &amp; 副题</title><base href="https://e.com/a/"></head>')
  eq(d.title, "标题 & 副题")
  eq(d.baseHref, "https://e.com/a/")
}

// 游离的结束标签不能把树搞坏
{
  const d = parseHTML("<div>a</span></div></div><p>b")
  eq(textContent(d.root), "ab")
  eq(d.root.children.length, 2)
}

// 注释 / doctype / CDATA
{
  const d = parseHTML("<!doctype html><!-- x --><p>a<!--y-->b</p>")
  eq(textContent(d.root), "ab")
}

// 未闭合标签不丢内容
{
  const d = parseHTML("<div><p>hello")
  eq(textContent(d.root).trim(), "hello")
}

console.log(`test-html: ${n} 条通过`)
