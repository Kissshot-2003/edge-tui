import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "edge-v2-store-"))
process.env.EDGE_TUI_DATA_DIR = dir

const store = await import("../src/store.js")

let n = 0
const ok = (c, m) => {
  n++
  assert.ok(c, m)
}
const eq = (a, b, m) => {
  n++
  assert.equal(a, b, m)
}

eq(store.dataDir(), dir, "数据目录可覆盖（测试不污染真实配置）")

// 历史：去重 + 最新在前
store.recordHistory("https://a.test/1", "A1")
store.recordHistory("https://a.test/2", "A2")
store.recordHistory("https://a.test/1", "A1")
const hist = store.listHistory()
eq(hist.length, 2, "重复 URL 去重")
eq(hist[0].url, "https://a.test/1", "最近的排最前")

// 连续相同不重复写
store.recordHistory("https://a.test/1", "A1")
eq(store.listHistory().length, 2)

// 虚拟页不进历史
store.recordHistory("edge-tui://bookmarks", "书签")
eq(store.listHistory().length, 2, "虚拟页被忽略")

// 书签
ok(store.toggleBookmark("https://b.test/x", "B") === true, "首次收藏返回 true")
ok(store.isBookmarked("https://b.test/x"))
ok(store.toggleBookmark("https://b.test/x", "B") === false, "再次切换取消收藏")
ok(!store.isBookmarked("https://b.test/x"))
store.addBookmark("https://b.test/x", "B")
ok(store.addBookmark("https://b.test/x", "B") === false, "重复收藏返回 false")
ok(!store.addBookmark("edge-tui://history", "历史"), "虚拟页不能收藏")

// 落盘 + 重新读盘
ok(store.flush(), "flush 写盘")
const file = path.join(dir, "state.json")
ok(fs.existsSync(file), "state.json 存在")
store._reset()
eq(store.listBookmarks().length, 1, "重新读盘后书签还在")
eq(store.listHistory().length, 2, "重新读盘后历史还在")
eq(store.listBookmarks()[0].title, "B")

// 坏文件不炸
fs.writeFileSync(file, "{ 这不是 json", "utf8")
store._reset()
eq(store.listBookmarks().length, 0, "坏文件回退成空状态")

// 偏好：默认关闭、写盘重读、坏文件兜底
eq(store.loadPrefs().imagesOn, false, "默认不开图片")
eq(store.loadPrefs().fullPage, false, "默认不开全文")
ok(store.savePrefs({ imagesOn: true, fullPage: true }), "保存偏好")
eq(store.loadPrefs().imagesOn, true)
eq(store.loadPrefs().fullPage, true)
fs.writeFileSync(path.join(dir, "prefs.json"), "{ 坏掉了", "utf8")
eq(store.loadPrefs().imagesOn, false, "坏文件回退默认")

// 历史上限
for (let i = 0; i < 620; i++) store.recordHistory("https://c.test/" + i, "C" + i)
eq(store.listHistory(1000).length, 500, "历史上限 500")

fs.rmSync(dir, { recursive: true, force: true })
console.log(`test-store: ${n} 条通过`)
