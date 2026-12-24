// Mira's checks ask Playwright for channel 'chrome', which on macOS means only
// /Applications/Google Chrome.app. We install nothing system wide on Nexus, so in our own copy of
// node_modules that channel points at nexus-chrome-exec, which picks the browser Playwright downloaded.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
const exe = join(homedir(), 'mira-runner/nexus-chrome-exec')
if (!existsSync(exe)) throw new Error(`no ${exe}`)
const file = join(process.argv[2], 'node_modules/playwright-core/lib/coreBundle.js')
const before = readFileSync(file, 'utf8')
// The original path, or the one an earlier version of this script wrote.
const paths = [...before.matchAll(/"[^"\n]*(?:\/MacOS\/Google Chrome(?: for Testing)?|\/nexus-chrome-exec)"/g)]
if (paths.length !== 1) throw new Error(`Playwright changed: its Chrome path was found ${paths.length} times`)
writeFileSync(file, before.replace(paths[0][0], () => JSON.stringify(exe)))
console.log(`channel chrome -> ${exe}`)
