import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { coreChromeOptions } from './lib/core-browser.mjs'

test('core Chrome checks request Metal without losing case-specific flags', () => {
  const autoplay = '--autoplay-policy=no-user-gesture-required'
  const { args } = coreChromeOptions([autoplay])
  assert.ok(args.includes('--use-angle=metal'))
  assert.ok(args.includes(autoplay))
})

// Run the real CLI, including its exit status, with a stand-in page and no Nexus launcher.
test('the switch check requests Metal and rejects zero and four draws, but accepts five', () => {
  const script = `
    import { chromium } from 'playwright-core'
    const game = { backend: 'webgl', renderer: { backend: {} }, quality: {
      setLevel() {}, getPerformanceSnapshot: () => ({ environment: { adapter: 'google / swiftshader' } }),
    } }
    globalThis.window = { mira: globalThis.mira = { game, params: { set() {}, get: () => ({ value: 3 }) } } }
    const draws = [0, 4]
    const page = {
      on() {}, goto() {}, close() {}, waitForTimeout() {}, async waitForFunction() {},
      locator: () => ({ waitFor() {} }),
      evaluate(fn, arg) {
        if (typeof arg !== 'string') return fn(arg)
        const drawn = draws.shift() ?? 5
        return { from: 'buggy', to: arg, drawn, deviceLost: drawn === 0, pipelines: 0, built: [],
          orbitYawDeg: 30, orbitPitchDeg: 0, yawDeg: 0, pitchDeg: 0, spans: [] }
      },
    }
    chromium.launch = async ({ args }) => {
      if (!args.includes('--use-angle=metal')) throw Error('Chrome was left to choose its renderer')
      return { newPage: () => page, close() {} }
    }
    await import('./vehicle-switch-cost.mjs')
  `
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script, '--', '--levels=3', '--backends=webgl'], {
    cwd: new URL('.', import.meta.url), encoding: 'utf8', env: { ...process.env, MIRA_URL: 'https://example.invalid/' },
  })
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stdout, /INVALID: .*google \/ swiftshader, device lost.*0 frames drawn/)
  assert.match(result.stdout, /INVALID: .*google \/ swiftshader\).*4 frames drawn/)
  assert.match(result.stdout, /INVALID: 2 problems above/)
  assert.match(result.stdout, /: pipelines 0, frames drawn 5/)
})
