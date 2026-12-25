#!/usr/bin/env node
/**
 * Which browser a release check really starts, asked of the browser itself (#1103).
 *
 *   node tools/lib/browser-build.mjs chrome webkit
 *   -> {"chrome":"Chrome/143.0.7499.40 (/Applications/Google Chrome.app/Contents/MacOS/Google Chrome)",
 *       "webkit":"WebKit 26.0 (Playwright build 2227)"}
 *
 * The checks ask Playwright for channel 'chrome' and for its own WebKit. What that starts depends
 * on the machine: installed Chrome on the release Mac, Chromium's headless shell where the channel
 * has been pointed at one. On 24 December 2026 a run on a substituted browser left the same receipt
 * as a run on installed Chrome. So the name is not read from a setting: each browser is started the
 * way the checks start it and asked what it is: its product name, and the program its own process
 * is running. A headless shell answers HeadlessChrome and names its own file.
 *
 * A browser that cannot be started is an error: the exit code is 1 and nothing is printed to stdout.
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Playwright's own build number for a browser it downloads, or '' when it cannot be read. */
function playwrightBuild(name) {
  try {
    const pkg = createRequire(import.meta.url).resolve('playwright-core/package.json')
    const list = JSON.parse(readFileSync(join(dirname(pkg), 'browsers.json'), 'utf8')).browsers
    return String(list.find((b) => b.name === name)?.revision ?? '')
  } catch {
    return ''
  }
}

/** " (<the file the browser's own process runs>)", or '' when that cannot be read. */
async function programOf(session) {
  try {
    const { processInfo } = await session.send('SystemInfo.getProcessInfo')
    const pid = processInfo.find((p) => p.type === 'browser')?.id
    if (!Number.isInteger(pid)) return ''
    const ps = spawnSync('ps', ['-o', 'comm=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000 })
    const file = ps.status === 0 ? ps.stdout.trim() : ''
    return file ? ` (${file})` : ''
  } catch {
    return ''
  }
}

/**
 * A plain sentence when what channel 'chrome' started is not installed Chrome, or '' when it is
 * (or when the build does not say). A substituted browser is recorded, never refused: the checks
 * that need a real browser fail on their own.
 */
export function substitutedBrowserNote(name, build) {
  if (name !== 'chrome' || !build) return ''
  const text = String(build)
  if (/HeadlessChrome|headless[-_ ]shell/i.test(text)) return `the checks asked for channel 'chrome' and got a headless shell: ${text}`
  const file = /\((\/.*)\)\s*$/.exec(text)?.[1]
  if (file && !/\/Google Chrome\.app\//.test(file)) return `the checks asked for channel 'chrome' and got another program: ${text}`
  return ''
}

/** Start each named browser as the release checks do and return what it says it is. */
export async function browserBuilds(names) {
  const { chromium, webkit } = await import('playwright-core')
  const out = {}
  for (const name of names) {
    if (name === 'chrome') {
      const browser = await chromium.launch({ channel: 'chrome', headless: true })
      try {
        const session = await browser.newBrowserCDPSession()
        const product = (await session.send('Browser.getVersion')).product || `Chrome/${browser.version()}`
        out.chrome = `${product}${await programOf(session)}`
      } finally {
        await browser.close()
      }
    } else if (name === 'webkit') {
      const browser = await webkit.launch()
      try {
        const build = playwrightBuild('webkit')
        out.webkit = `WebKit ${browser.version()}${build ? ` (Playwright build ${build})` : ''}`
      } finally {
        await browser.close()
      }
    } else {
      throw new Error(`unknown browser: ${name} (chrome or webkit)`)
    }
  }
  return out
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    console.log(JSON.stringify(await browserBuilds(process.argv.slice(2))))
  } catch (error) {
    console.error(String(error?.message ?? error).split('\n')[0])
    process.exit(1)
  }
}
