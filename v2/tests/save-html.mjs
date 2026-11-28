import fs from "node:fs"
import { fetchPage } from "../src/net.js"

const r = await fetchPage(process.argv[2], { force: true })
fs.writeFileSync(process.argv[3], r.html, "utf8")
console.log("saved", r.html.length, "chars ->", process.argv[3])
