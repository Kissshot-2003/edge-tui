import assert from "node:assert/strict"
import {
  clampPos,
  moveLeft,
  moveRight,
  endPos,
  insertText,
  backspaceAt,
  deleteAt,
  sliceAround,
} from "../src/edit.js"
import { fieldTextWithCaret, fieldTextOf } from "../src/box.js"

let n = 0
const eq = (a, b, m) => {
  n++
  assert.equal(a, b, m)
}
const ok = (c, m) => {
  n++
  assert.ok(c, m)
}
const deep = (a, b, m) => {
  n++
  assert.deepEqual(a, b, m)
}

// 基本移动
eq(endPos("abc"), 3)
eq(moveLeft("abc", 0), 0, "左移到头")
eq(moveRight("abc", 3), 3, "右移到尾")
eq(moveLeft("abc", 2), 1)
eq(clampPos("abc", 99), 3)
eq(clampPos("abc", -5), 0)
eq(clampPos("abc", NaN), 3, "NaN 归到末尾")

// 插入 / 退格 / 删除
deep(insertText("ac", 1, "b"), { value: "abc", pos: 2 })
deep(insertText("", 0, "你"), { value: "你", pos: 1 }, "中文按 1 个码点")
deep(backspaceAt("abc", 2), { value: "ac", pos: 1 })
deep(backspaceAt("abc", 0), { value: "abc", pos: 0 }, "行首退格无副作用")
deep(deleteAt("abc", 1), { value: "ac", pos: 1 })
deep(deleteAt("abc", 3), { value: "abc", pos: 3 }, "行尾 delete 无副作用")

// 中文 / emoji 不能切坏代理对
{
  const v = "终端🚀渲染"
  const chars = Array.from(v)
  eq(chars.length, 5, "码点数")
  eq(moveRight(v, 2), 3)
  const ins = insertText(v, 3, "A")
  eq(ins.value, "终端🚀A渲染", "在 emoji 后插入")
  const del = backspaceAt(v, 3)
  eq(del.value, "终端渲染", "整颗 emoji 被删掉，不留半个代理对")
  ok(!del.value.includes("\uFFFD"))
}

// sliceAround 给渲染用
deep(sliceAround("abcd", 2), { before: "ab", after: "cd" })

// 光标渲染
{
  const f = { kind: "text", value: "abc", placeholder: "" }
  eq(fieldTextWithCaret(f, 1), "[a▏bc]")
  eq(fieldTextWithCaret(f, 0), "[▏abc]")
  eq(fieldTextWithCaret(f, 3), "[abc▏]")
  eq(fieldTextWithCaret(f, null), fieldTextOf(f), "非编辑态不带光标")
  const empty = { kind: "text", value: "", placeholder: "搜索" }
  eq(fieldTextWithCaret(empty, 0), "[▏]", "编辑空字段显示光标")
  eq(fieldTextOf(empty), "[搜索]", "非编辑态显示占位词")
  const sub = { kind: "submit", label: "提交" }
  eq(fieldTextWithCaret(sub, 0), "[ 提交 ]", "按钮不显示光标")
  const cn = { kind: "text", value: "中文", placeholder: "" }
  eq(fieldTextWithCaret(cn, 1), "[中▏文]")
}

console.log(`test-edit: ${n} 条通过`)
