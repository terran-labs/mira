/**
 * Runs a TypeScript tool the way the game's own build reads the source: node tools/with-vite.mjs <tool.ts> [its options].
 *
 * Plain `npx tsx` is enough for most tools. It is not for one that reaches the world's clock (src/world/sky/dayCycle.ts), as
 * everything about the Yetis does: that brings in the galaxy's view, whose shaders read `import.meta.env` while they load, and
 * only Vite provides it.
 */
import { resolve } from 'node:path'
import { runnerImport } from 'vite'

const tool = process.argv[2]
if (!tool) throw Error('Name the tool to run: node tools/with-vite.mjs tools/near-homes-report.ts')
await runnerImport(resolve(tool), { logLevel: 'error' })
