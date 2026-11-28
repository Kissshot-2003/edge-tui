// URL 小工具：锚点判断
//
// 「点了目录里的 #章节，应该原地跳，而不是重新抓一遍整页」——
// 这个判断只有两行，但边界不少：百分号编码、大小写 host、
// 默认端口、末尾斜杠，都交给 URL 规范化处理。

export function fragmentOf(href) {
  const i = String(href || "").indexOf("#")
  if (i < 0) return ""
  const raw = href.slice(i + 1)
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

/** 两个 URL 是否指向同一文档（忽略 hash） */
export function sameDocument(a, b) {
  try {
    const ua = new URL(a)
    const ub = new URL(b)
    ua.hash = ""
    ub.hash = ""
    return ua.href === ub.href
  } catch {
    return false
  }
}

export function stripHash(href) {
  const i = String(href || "").indexOf("#")
  return i < 0 ? href : href.slice(0, i)
}
