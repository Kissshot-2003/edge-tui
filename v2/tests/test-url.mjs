import assert from "node:assert/strict"
import { fragmentOf, sameDocument, stripHash } from "../src/url.js"

let n = 0
const eq = (a, b, m) => {
  n++
  assert.equal(a, b, m)
}

eq(fragmentOf("https://a.test/x#sec"), "sec")
eq(fragmentOf("https://a.test/x#%E4%B8%AD%E6%96%87"), "中文", "百分号编码要解开")
eq(fragmentOf("https://a.test/x#bad%zz"), "bad%zz", "非法编码不炸，保留原文")
eq(fragmentOf("https://a.test/x"), "", "无锚点")
eq(fragmentOf("#only"), "only")

eq(sameDocument("https://A.TEST/x#a", "https://a.test/x#b"), true, "忽略 hash 与 host 大小写")
eq(sameDocument("https://a.test/x#a", "https://a.test/x#b"), true, "只差 hash 算同一文档")
eq(sameDocument("https://a.test/x", "https://a.test/x/"), false, "末尾斜杠是不同资源（与浏览器一致）")
eq(sameDocument("https://a.test/x", "https://a.test/y"), false)
eq(sameDocument("https://a.test/x", "http://a.test/x"), false, "协议不同不算同文档")
eq(sameDocument("nonsense", "https://a.test/"), false, "坏 URL 返回 false")

eq(stripHash("https://a.test/x#y"), "https://a.test/x")
eq(stripHash("https://a.test/x"), "https://a.test/x")

console.log(`test-url: ${n} 条通过`)
