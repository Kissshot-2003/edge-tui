// 输入行内编辑：按「码点」而不是 UTF-16 码元移动光标
//
// 为什么单独成文件：把中文/emoji 一刀切成半个代理对，是终端输入里最隐蔽的 bug ——
// 屏幕上会出现 `\uFFFD`，但请求照发，服务端拿到的是一串坏字节。这里所有操作
// 都先 Array.from 再改，位置也按码点计。

const toChars = (s) => Array.from(String(s ?? ""))

export function clampPos(value, pos) {
  const n = toChars(value).length
  const p = Number(pos)
  if (!Number.isFinite(p)) return n
  return Math.max(0, Math.min(Math.trunc(p), n))
}

export function moveLeft(value, pos) {
  return Math.max(0, clampPos(value, pos) - 1)
}

export function moveRight(value, pos) {
  return Math.min(toChars(value).length, clampPos(value, pos) + 1)
}

export function homePos() {
  return 0
}

export function endPos(value) {
  return toChars(value).length
}

export function insertText(value, pos, text) {
  const a = toChars(value)
  const p = clampPos(value, pos)
  const ins = toChars(text)
  if (!ins.length) return { value, pos: p }
  a.splice(p, 0, ...ins)
  return { value: a.join(""), pos: p + ins.length }
}

export function backspaceAt(value, pos) {
  const a = toChars(value)
  const p = clampPos(value, pos)
  if (p <= 0) return { value, pos: 0 }
  a.splice(p - 1, 1)
  return { value: a.join(""), pos: p - 1 }
}

export function deleteAt(value, pos) {
  const a = toChars(value)
  const p = clampPos(value, pos)
  if (p >= a.length) return { value, pos: p }
  a.splice(p, 1)
  return { value: a.join(""), pos: p }
}

export function sliceAround(value, pos) {
  const a = toChars(value)
  const p = clampPos(value, pos)
  return { before: a.slice(0, p).join(""), after: a.slice(p).join("") }
}
