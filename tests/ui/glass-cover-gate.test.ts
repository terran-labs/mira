import { afterEach, expect, it, vi } from 'vitest'
import { createGlassCoverGate } from '../../src/ui/glassCoverGate'
import { PRESET_IDS, QualityController, type QualityLevel } from '../../src/core/quality'
import { params } from '../../shared/params'
import '../../src/fx/params'
import '../../src/fx/post/params'

// The bug this catches: on a Pixel 11 Pro at Cinematic with Auto on, a governor step that lowered
// post.taauScale raised the full-screen "Applying Liquid glass" cover over a moving vehicle for
// about 20 s (24 December 2026). Nothing the player did not ask for may cover the game.
function gate(prepared = false) {
  const cover = vi.fn()
  const runs: (() => void)[] = []
  const g = createGlassCoverGate({ eligible: () => true, prepared: () => prepared, cover }, run => runs.push(run))
  return { g, cover, flush: () => { for (const run of runs.splice(0)) run() } }
}

it('an Auto step that changes a post setting raises no cover, even onto an unprepared glass graph', () => {
  const { g, cover, flush } = gate(false)
  g.postChanged(true); g.postChanged(true)
  flush()
  expect(cover).not.toHaveBeenCalled()
})

it("the player's own post change still prepares an unprepared glass graph behind the cover, once", () => {
  const { g, cover, flush } = gate(false)
  g.postChanged(false); g.postChanged(true); g.postChanged(false)
  flush()
  expect(cover).toHaveBeenCalledOnce()
  // The next governor step starts clean: the player's earlier change does not carry over.
  g.postChanged(true)
  flush()
  expect(cover).toHaveBeenCalledOnce()
})

// The same two invariants on a real controller, wired as main.ts wires them: a level the governor
// moves to on its own (down, or up as a climb) writes that level's post values and raises no cover;
// the same level chosen by the player does.
const memory = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) }, removeItem: (k: string) => { m.delete(k) } } }
async function wired() {
  vi.stubGlobal('window', { localStorage: memory(), sessionStorage: memory(), devicePixelRatio: 2, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true })
  vi.stubGlobal('document', { hidden: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('navigator', { userAgent: 'anything', maxTouchPoints: 5, gpu: { requestAdapter: async () => ({ isFallbackAdapter: false, limits: { maxTextureDimension2D: 16384 } }) } })
  vi.stubGlobal('location', { search: '' })
  const quality = new QualityController()
  await quality.initialize()
  quality.setLevel(4)
  const { g, cover, flush } = gate(false)
  let postWrites = 0
  const stop = params.onChange(id => { if (id.startsWith('post.')) { postWrites++; g.postChanged(quality.governorWriting) } })
  flush(); cover.mockClear(); postWrites = 0
  return { quality, cover, flush, stop, writes: () => postWrites }
}
afterEach(() => {
  vi.unstubAllGlobals()
  params.set('gfx.quality', 4)
  for (const id of PRESET_IDS) { const def = params.get(id)?.def; if (def) params.set(id, def.default) }
})

it.each([[2, 'down'], [5, 'up, as a climb']] as const)('Auto moving the level to %i (%s) raises no cover', async (level, _direction) => {
  const { quality, cover, flush, stop, writes } = await wired()
  try {
    quality.abandonClimb(level as QualityLevel, 4, false)
    expect(writes()).toBeGreaterThan(0)
    flush()
    expect(cover).not.toHaveBeenCalled()
    expect(quality.governorWriting).toBe(false)
  } finally { stop() }
})

it('the player choosing that level still raises the cover', async () => {
  const { quality, cover, flush, stop, writes } = await wired()
  try {
    quality.setLevel(2)
    expect(writes()).toBeGreaterThan(0)
    flush()
    expect(cover).toHaveBeenCalledOnce()
  } finally { stop() }
})
