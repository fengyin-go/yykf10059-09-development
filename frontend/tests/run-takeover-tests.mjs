// 用 esbuild 把 TS 测试即时打包成 ESM 再在 Node 中运行，无需引入额外测试框架。
// 用法：node tests/run-takeover-tests.mjs [测试文件名(默认 handover-takeover.test.ts)]
import { build } from 'esbuild'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'
import { rm } from 'node:fs/promises'

const root = dirname(fileURLToPath(import.meta.url))
const testFile = process.argv[2] ?? 'handover-takeover.test.ts'
const entry = join(root, testFile)
const outfile = join(root, `.${testFile.replace(/[\\/]/g, '-')}.bundle.mjs`)

await build({
  entryPoints: [entry],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  outfile,
  alias: { '@': join(root, '..', 'src') },
  logLevel: 'warning',
})

try {
  await import(pathToFileURL(outfile).href)
} finally {
  await rm(outfile, { force: true })
}
