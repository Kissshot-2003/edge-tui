// 表单提交：把「字段当前值」变成一次真实请求
//
// 单独成模块是为了可测：GET 的 query 拼装和复选框/提交按钮的语义
// 是那种「看起来显然、实际总有例外」的东西（空值要不要发？同名多值？）

export function collectParams(form, getField) {
  const params = []
  for (const fid of form.fields) {
    const f = getField(fid)
    if (!f || !f.name) continue
    if (f.kind === "submit" || f.kind === "button" || f.kind === "reset") continue
    if (f.kind === "check" || f.kind === "radio") {
      if (f.value) params.push([f.name, f.value === "on" ? f.value || "on" : f.value])
      continue
    }
    params.push([f.name, f.value || ""])
  }
  return params
}

export function buildGetUrl(action, params) {
  let u
  try {
    u = new URL(action)
  } catch {
    return action
  }
  // 表单 GET 会**替换**掉 action 里原有的 query（浏览器的行为）
  u.search = ""
  for (const [k, v] of params) u.searchParams.append(k, v)
  return u.href
}

export function encodeParams(params) {
  const usp = new URLSearchParams()
  for (const [k, v] of params) usp.append(k, v)
  return usp.toString()
}
