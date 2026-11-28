// 地址栏补全：从历史 + 书签里按子串挑选，最近用过的优先
//
// 只做「包含匹配」而不做前缀匹配：地址栏里大家通常记得的是域名片段
// （"zhihu"、"github.com/xxx"），前缀匹配会漏掉太多。

export function suggestUrls(query, entries, limit = 12) {
  const q = String(query || "").trim().toLowerCase()
  const out = []
  const seen = new Set()
  for (const e of entries || []) {
    const url = typeof e === "string" ? e : e && e.url
    if (!url || seen.has(url)) continue
    if (q && !url.toLowerCase().includes(q)) continue
    seen.add(url)
    out.push(url)
    if (out.length >= limit) break
  }
  return out
}

/** 把历史和书签合成一个去重列表（历史在前，最近的优先） */
export function completionPool(history, bookmarks) {
  const out = []
  const seen = new Set()
  for (const h of history || []) {
    if (h && h.url && !seen.has(h.url)) {
      seen.add(h.url)
      out.push(h)
    }
  }
  for (const b of bookmarks || []) {
    if (b && b.url && !seen.has(b.url)) {
      seen.add(b.url)
      out.push(b)
    }
  }
  return out
}
