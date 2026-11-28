import assert from "node:assert/strict"
import { suggestUrls, completionPool } from "../src/suggest.js"

let n = 0
const eq = (a, b, m) => {
  n++
  assert.deepEqual(a, b, m)
}
const ok = (c, m) => {
  n++
  assert.ok(c, m)
}

const hist = [
  { url: "https://github.com/Kissshot-2003/edge-tui", title: "edge-tui" },
  { url: "https://www.zhihu.com/", title: "知乎" },
  { url: "https://cn.bing.com/search?q=x", title: "搜索" },
]
const bms = [
  { url: "https://www.zhihu.com/", title: "知乎（重复）" },
  { url: "https://developer.mozilla.org/zh-CN/", title: "MDN" },
]

const pool = completionPool(hist, bms)
eq(pool.length, 4, "合并去重后 4 条（zhihu 只留一次）")
eq(pool[0].url, hist[0].url, "历史在前、最近的优先")

eq(suggestUrls("github", pool).length, 1)
eq(suggestUrls("GITHUB", pool)[0], hist[0].url, "大小写不敏感")
eq(suggestUrls("zhihu", pool)[0], "https://www.zhihu.com/", "书签也能被搜到")
eq(suggestUrls("  ", pool).length, 4, "空查询返回全部")
eq(suggestUrls("不存在", pool).length, 0)
eq(suggestUrls("", pool, 2).length, 2, "limit 生效")

// 输入是字符串数组也支持
eq(suggestUrls("a", ["https://a.test/", "https://b.test/"]).length, 1)
// 脏数据不炸
ok(suggestUrls("x", [null, {}, { url: "" }]).length === 0)

console.log(`test-suggest: ${n} 条通过`)
