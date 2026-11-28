import assert from "node:assert/strict"
import { parseHTML } from "../src/html.js"
import { extractBlocks, fieldTextOf } from "../src/box.js"
import { layout, lineText } from "../src/flow.js"
import { collectParams, buildGetUrl, encodeParams } from "../src/form.js"

let n = 0
const ok = (c, m) => {
  n++
  assert.ok(c, m)
}
const eq = (a, b, m) => {
  n++
  assert.equal(a, b, m)
}

const ex = (html, url = "https://site.test/dir/page") => extractBlocks(parseHTML(html), { url })
const byId = (page) => new Map(page.fields.map((f) => [f.id, f]))

// 字段提取
{
  const page = ex(`<form action="/search" method="get" name="s">
    <input type="hidden" name="t" value="1">
    <input name="q" placeholder="搜索">
    <input type="checkbox" name="safe" checked value="1">
    <select name="lang"><option value="zh">中文</option><option value="en" selected>English</option></select>
    <textarea name="note">默认文本</textarea>
    <button type="submit">搜索一下</button>
  </form>`)
  eq(page.forms.length, 1)
  const form = page.forms[0]
  eq(form.action, "https://site.test/search")
  eq(form.method, "get")
  // hidden 不进字段（也不进表单）
  eq(page.fields.length, 5, "text/check/select/textarea/submit = 5 个字段（hidden 被丢）")
  const f = byId(page)
  const text = page.fields.find((x) => x.kind === "text")
  eq(text.name, "q")
  eq(text.placeholder, "搜索")
  const check = page.fields.find((x) => x.kind === "check")
  eq(check.value, "1", "勾选时 value 生效")
  const sel = page.fields.find((x) => x.kind === "select")
  eq(sel.value, "en", "selected 选项生效")
  const ta = page.fields.find((x) => x.kind === "textarea")
  eq(ta.value, "默认文本")
  const sub = page.fields.find((x) => x.kind === "submit")
  eq(sub.label, "搜索一下")
  ok(form.fields.includes(text.id) && form.fields.includes(sub.id), "字段归属表单")
  void f
}

// 占位文本
{
  const page = ex('<form action="/s"><input name="q" placeholder="搜索"><button>提交</button></form>')
  const text = page.fields.find((x) => x.kind === "text")
  eq(fieldTextOf(text), "[搜索]")
  text.value = "中文"
  eq(fieldTextOf(text), "[中文]")
  const sub = page.fields.find((x) => x.kind === "submit")
  eq(fieldTextOf(sub), "[ 提交 ]")
}

// 排版：字段带 src.field，值变化后重排能反映
{
  const page = ex('<form action="/s"><input name="q" placeholder="搜索"></form>')
  const f = page.fields[0]
  const plain = layout(page.blocks, 60)
  ok(plain[0].some((r) => r.src?.field === f.id), "run 带 field 标记")
  ok(lineText(plain[0]).includes("[搜索]"))
  const typed = layout(page.blocks, 60, { fieldText: (id) => (id === f.id ? "[已输入]" : "") })
  ok(lineText(typed[0]).includes("[已输入]"), "按当前值重排")
}

// 参数收集：提交按钮不发、空值发、勾选才发
{
  const page = ex(`<form action="/s"><input name="q"><input type="checkbox" name="c" value="1">
    <input type="checkbox" name="d" checked value="1"><button name="go" value="x">Go</button></form>`)
  const f = byId(page)
  const form = page.forms[0]
  const params = collectParams(form, (id) => f.get(id))
  eq(params.length, 2, "空文本框 + 已勾选 = 2 条")
  eq(params.find((p) => p[0] === "q")[1], "")
  eq(params.find((p) => p[0] === "d")[1], "1")
  ok(!params.some((p) => p[0] === "go"), "提交按钮不进 query")
}

// GET URL：替换原有 query、正确编码
{
  const url = buildGetUrl("https://site.test/s?old=1", [["q", "中文 词"], ["p", "2"]])
  const u = new URL(url)
  eq(u.searchParams.get("q"), "中文 词")
  eq(u.searchParams.get("p"), "2")
  eq(u.searchParams.has("old"), false, "原 query 被替换")
}

// POST 编码
eq(encodeParams([["q", "a b"], ["x", "1"]]), "q=a+b&x=1")

// 无 name 的输入不提交
{
  const page = ex('<form action="/s"><input placeholder="无名字"><input name="q"></form>')
  const f = byId(page)
  const params = collectParams(page.forms[0], (id) => f.get(id))
  eq(params.length, 1)
  eq(params[0][0], "q")
}

console.log(`test-form: ${n} 条通过`)
