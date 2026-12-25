import { readFileSync } from "node:fs"
import type { PerformanceSnapshot } from "../../src/core/performance"
import { afterEach, expect, it, vi } from 'vitest'
import { composeBugshot, bugshotSections } from '../../src/ui/bugshot'
import { encodeShot } from '../../src/ui/screenshot'
import '../../src/fx/post/params'

afterEach(() => vi.unstubAllGlobals())

it('marks the lower-left of the full-size scene and paints diagnostics in the appended column', () => {
  const ctx = { drawImage: vi.fn(), translate: vi.fn(), scale: vi.fn(), fillRect: vi.fn(),
    save: vi.fn(), restore: vi.fn(), getImageData: () => ({ data: new Uint8ClampedArray([8, 10, 12, 255]) }),
    measureText: () => ({ width: 24 }), fillText: vi.fn(), strokeText: vi.fn(), stroke: vi.fn(), fill: vi.fn() }
  const getContext = vi.fn(() => ctx)
  const canvas = { getContext, width: 0, height: 0 }
  vi.stubGlobal('Path2D', class {})
  vi.stubGlobal('document', { createElement: () => canvas })
  const frame = { width: 1440, height: 900 } as HTMLCanvasElement
  composeBugshot(frame, [['Build', 'Version: v26.12.123']])
  expect(getContext).toHaveBeenCalledWith('2d', { willReadFrequently: true })
  expect(canvas.width).toBeGreaterThan(frame.width)
  expect(canvas.height).toBe(frame.height)
  expect(ctx.drawImage.mock.calls).toEqual([[frame, 0, 0]])
  const [[markX, markY], [diagnosticsX, diagnosticsY]] = ctx.translate.mock.calls
  expect(markX).toBeGreaterThan(0)
  expect(markX).toBeLessThan(frame.width / 2)
  expect(markY).toBeGreaterThan(frame.height / 2)
  expect([diagnosticsX, diagnosticsY]).toEqual([frame.width, 0])
  expect(ctx.fillText.mock.calls.map(row => row[0])).toEqual(['.cc', 'Build', 'Version: v26.12.123'])
})

it('keeps world and build details when performance sampling is unavailable', () => {
  vi.stubGlobal('innerWidth', 390)
  vi.stubGlobal('innerHeight', 844)
  vi.stubGlobal('devicePixelRatio', 2)
  const rows = bugshotSections(null, ['Seed 7'], new Date(0)).flat()
  expect(rows).toEqual(expect.arrayContaining(['Build', 'FPS unavailable', 'Seed 7', 'Viewport 390 × 844 · DPR 2']))
})

it("orders Bugshot directly above Ultrashot and Report a bug directly left of Daydream (#682)", () => {
  const shell = readFileSync(new URL("../../src/ui/Shell.ts", import.meta.url), "utf8")

  const capturesBlock = shell.match(/<div class="pause-captures">([\s\S]*?)<\/div>\s*<div class="pause-utility">/)?.[1] ?? ""
  const captureClasses = [...capturesBlock.matchAll(/<button[^>]*class="(pause-[a-z]+)/g)].map(m => m[1])
  expect(captureClasses).toEqual(["pause-bugshot", "pause-ultrashot", "pause-shot"])

  const utilityBlock = shell.match(/<div class="pause-utility">([\s\S]*?)<\/div>/)?.[1] ?? ""
  const utilityClasses = [...utilityBlock.matchAll(/<button[^>]*class="(pause-[a-z]+)/g)].map(m => m[1])
  expect(utilityClasses).toEqual(["pause-exit", "pause-about", "pause-switch", "pause-report", "pause-daydream"])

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
    "15 draws · 400 triangles", "Live pipelines: 8", "Builds in view after reveal: 0 (0 under the veil)", "Renderer: WebGL 2", "Test GPU",
    "Post setting on · graph base · governor budget 0"]))
})

it('asks for a canvas that is quick to read back when it encodes a shot', async () => {
  const ctx = {} as CanvasRenderingContext2D
  const getContext = vi.fn(() => ctx)
  const mark = vi.fn()
  const frame = {
    width: 320,
    height: 180,
    getContext,
    toBlob: (cb: (b: Blob | null) => void) => cb(new Blob()),
  } as unknown as HTMLCanvasElement
  await encodeShot(frame, mark)
  expect(getContext).toHaveBeenCalledWith('2d', { willReadFrequently: true })
  expect(mark).toHaveBeenCalledWith(ctx, 320, 180)
})
