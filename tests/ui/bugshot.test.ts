import { readFileSync } from "node:fs"
import type { PerformanceSnapshot } from "../../src/core/performance"
import { afterEach, expect, it, vi } from 'vitest'
import { composeBugshot, bugshotSections } from '../../src/ui/bugshot'
import '../../src/fx/post/params'

afterEach(() => vi.unstubAllGlobals())

it('keeps the full scene intact and paints diagnostics only in the appended column', () => {
  const ctx = { drawImage: vi.fn(), translate: vi.fn(), scale: vi.fn(), fillRect: vi.fn(),
    measureText: () => ({ width: 24 }), fillText: vi.fn() }
  const canvas = { getContext: () => ctx, width: 0, height: 0 }
  vi.stubGlobal('document', { createElement: () => canvas })
  const frame = { width: 1440, height: 900 } as HTMLCanvasElement
  composeBugshot(frame, [['Build', 'Version: v26.12.123']])
  expect([canvas.width, canvas.height]).toEqual([1810, 900])
  expect(ctx.drawImage.mock.calls).toEqual([[frame, 0, 0]])
  expect(ctx.translate).toHaveBeenCalledWith(1440, 0)
  expect(ctx.fillText.mock.calls.map(row => row[0])).toEqual(['Build', 'Version: v26.12.123'])
})

it('keeps world and build details when performance sampling is unavailable', () => {
  vi.stubGlobal('innerWidth', 390)
  vi.stubGlobal('innerHeight', 844)
  vi.stubGlobal('devicePixelRatio', 2)
  const rows = bugshotSections(null, ['Seed 7'], new Date(0)).flat()
  expect(rows).toEqual(expect.arrayContaining(['Build', 'FPS unavailable', 'Seed 7', 'Viewport 390 × 844 · DPR 2']))
})

it("places a diagnostic capture control on the pause bar and routes it to the current frame", () => {
  const shell = readFileSync(new URL("../../src/ui/Shell.ts", import.meta.url), "utf8")
  expect(shell).toMatch(/class="pause-bugshot liquid-glass" data-shot-preview/)
  expect(shell).toMatch(/querySelector\("\.pause-bugshot"\).*takeShot\("bugshot"\)/)
  expect(shell).toContain("this.game.snapshot({ full: true })")
})

it("reports the last eligible play sample and the selected quality", () => {
  vi.stubGlobal("innerWidth", 1440)
  vi.stubGlobal("innerHeight", 900)
  vi.stubGlobal("devicePixelRatio", 1)
  const sample = { frameMs: 20, p90Ms: 24, p95Ms: 25, draws: 0, drawCalls: 15, triangles: 400, frames: 50, stalls: 1 }
  const snapshot = { environment: { backend: "webgl", adapter: "Test GPU" },
    quality: { level: 3, auto: true, pixelRatio: 1, post: 0, shadows: 1 }, history: [sample], pipelines: { live: 8 } } as unknown as PerformanceSnapshot
  const rows = bugshotSections(snapshot, ["Seed 7"], new Date(0), {
    fps: 50, drawCalls: 15, triangles: 400, postTier: 'base',
  }).flat()
  expect(rows).toEqual(expect.arrayContaining(["50 FPS · mean 20.0 ms", "p90 / p95: 24.0 / 25.0 ms",
    "15 draws · 400 triangles", "Live pipelines: 8", "Renderer: WebGL 2", "Test GPU",
    "Post setting on · graph base · governor budget 0"]))
})
