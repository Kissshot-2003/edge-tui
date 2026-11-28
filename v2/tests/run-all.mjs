// 跑全部测试：逐个起子进程，失败即停
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

const dir = import.meta.dirname
const only = process.argv.slice(2)
const files = fs
  .readdirSync(dir)
  .filter((f) => /^test-.*\.mjs$/.test(f))
  .filter((f) => (only.length ? only.some((o) => f.includes(o)) : true))
  .sort()

let failed = 0
for (const f of files) {
  const t0 = Date.now()
  const r = spawnSync(process.execPath, [path.join(dir, f)], { stdio: "inherit", timeout: 180000 })
  const ms = Date.now() - t0
  if (r.status !== 0) {
    failed++
    console.log(`✗ ${f}  (${ms}ms)`)
  } else {
    console.log(`✓ ${f}  (${ms}ms)`)
  }
}
console.log(failed ? `\n${failed}/${files.length} 个套件失败` : `\n全部 ${files.length} 个套件通过`)
process.exit(failed ? 1 : 0)
