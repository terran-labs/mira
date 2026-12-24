import { expect, it, vi } from 'vitest'
import { createGlassCoverGate } from '../../src/ui/glassCoverGate'
import { QualityController } from '../../src/core/quality'
import { params } from '../../shared/params'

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

it('the quality controller marks exactly the parameter writes of an uncovered governor step', () => {
  const quality = new QualityController()
  const seen: boolean[] = []
  const stop = params.onChange(id => { if (id === 'post.taauScale') seen.push(quality.governorStepInPlay) })
  try {
    const apply = (quality as unknown as { apply(by?: string, covered?: boolean): void; write(id: string, value: number): void })
    const original = Number(params.get('post.taauScale')!.value)
    const other = original > 0.7 ? 0.65 : 0.85
    const step = (by: string, covered: boolean | undefined, value: number) => {
      const applySettings = vi.spyOn(quality as unknown as { applySettings(): void }, 'applySettings')
        .mockImplementation(() => apply.write('post.taauScale', value))
      try {
        if (covered === undefined) apply.apply(by)
        else apply.apply(by, covered)
      } finally { applySettings.mockRestore() }
    }
    step('governor', undefined, other)
    step('governor', true, original)
    step('player', undefined, other)
    apply.write('post.taauScale', original)
    expect(seen).toEqual([true, false, false, false])
    expect(quality.governorStepInPlay).toBe(false)
  } finally { stop() }
})
