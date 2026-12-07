import { describe, expect, it, vi } from 'vitest'
import { TERRAIN_LOD_CAPS, TERRAIN_LOD_RADII, terrainDetailDistance } from '../../shared/terrainLod'
import { bindStepRange } from '../../src/ui/inspector/stepRange'
import { statusLines } from '../../src/ui/PerformancePanel'

function slider(stops: readonly number[], format: (value: number) => string) {
  const input = Object.assign(new EventTarget(), { value: '', valueAsNumber: 0, setAttribute: vi.fn() })
  const output = { textContent: '' }
  const apply = vi.fn()
  const range = bindStepRange(input as unknown as HTMLInputElement, output as HTMLOutputElement, stops, format, apply)
  function drag(index: number) {
    input.valueAsNumber = index
    input.dispatchEvent(new Event('input'))
  }
  return { input, output, apply, range, drag }
}

describe('terrain detail controls', () => {
  it('announces the spacing-dependent distance while choosing only supported radii', () => {
    let spacing = 2
    const { input, output, apply, range, drag } = slider(TERRAIN_LOD_RADII, r => terrainDetailDistance(r, spacing) + ' m')
    const radius = TERRAIN_LOD_RADII[2]
    drag(2)
    expect(apply).toHaveBeenLastCalledWith(radius)
    expect(output.textContent).toBe(radius * spacing + ' m')
    spacing = .5
    range.sync(radius)
    expect(input.value).toBe('2')
    expect(input.setAttribute).toHaveBeenLastCalledWith('aria-valuetext', radius * spacing + ' m')
    expect(apply).toHaveBeenCalledTimes(1)
  })

  it('keeps the uncapped choice distinct from the smallest supported distant cell', () => {
    const { range, input, output, apply, drag } = slider(TERRAIN_LOD_CAPS, cap => cap ? cap + ' m' : 'No cap')
    for (const [index, cap] of TERRAIN_LOD_CAPS.entries()) {
      drag(index)
      expect(apply).toHaveBeenLastCalledWith(cap)
      expect(output.textContent).toBe(cap ? cap + ' m' : 'No cap')
    }
    range.sync(0)
    expect(input.value).toBe(String(TERRAIN_LOD_CAPS.indexOf(0)))
    expect(output.textContent).toBe('No cap')
  })

  it('names the terrain distance when the governor reduces it', () => {
    expect(statusLines({ name: 'High', easing: 'terrain' })[0]).toContain('Terrain detail distance reduced automatically')
  })
})
