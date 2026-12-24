import { describe, expect, it } from 'vitest'
import { crispSubRect } from '../../src/ui/brand/wordmarkCrisp'
import { planeWipeAtHeight } from '../../src/ui/brand/wordmarkScene'
import { c2Omega, c2Redirect, c2Rest, c2SpringStep } from '../../src/ui/galaxy/cameraEase'
import { covered } from '../../src/ui/galaxy/labels'
import {
  lobbyCrispMaxDpr,
  lobbyIdleFps,
  lobbyPhoneScaleMax,
  lobbyRelief,
  lobbyReliefExaggeration,
  lobbyRenderScaleMax,
  lobbyThermal2Scale,
  lobbyThermal3Scale,
} from '../../src/ui/galaxy/lobbyQuality'
import { pickTwin, projectTwins } from '../../src/ui/galaxy/twinProjection'

describe('lobbyQuality param classification and galaxy/brand edge guards', () => {
  it('classifies all 8 lobbyQuality params as hidden internal caps or Planets scene settings', () => {
    for (const p of [lobbyRenderScaleMax, lobbyPhoneScaleMax, lobbyThermal2Scale, lobbyThermal3Scale, lobbyCrispMaxDpr, lobbyIdleFps]) {
      expect(p.def.hidden, p.def.id).toBe(true)
    }
    for (const p of [lobbyRelief, lobbyReliefExaggeration]) {
      expect(p.def.hidden, p.def.id).toBeFalsy()
      expect(p.def.lobbyGroup, p.def.id).toBe('Planets')
    }
  })

  it('crispSubRect returns null cleanly on 0x0 host, zero ratio, or non-finite inputs', () => {
    expect(crispSubRect({ x: 10, y: 10, width: 100, height: 40 }, 0, 0, 2)).toBeNull()
    expect(crispSubRect({ x: 10, y: 10, width: 100, height: 40 }, 800, 600, 0)).toBeNull()
    expect(crispSubRect({ x: Number.NaN, y: 10, width: 100, height: 40 }, 800, 600, 2)).toBeNull()
    const valid = crispSubRect({ x: 10, y: 10, width: 100, height: 40 }, 800, 600, 2)
    expect(valid).not.toBeNull()
    expect(valid!.width).toBeGreaterThan(0)
    expect(valid!.height).toBeGreaterThan(0)
  })

  it('c2SpringStep, c2Redirect, c2Omega, planeWipeAtHeight, covered, and twinProjection stay finite on edge inputs', () => {
    expect(Number.isFinite(c2Omega(Number.NaN))).toBe(true)
    const stepped = c2SpringStep(c2Rest(Number.NaN), 5, 4, 1 / 60)
    expect(Number.isFinite(stepped.value + stepped.velocity + stepped.acceleration)).toBe(true)
    const redirected = c2Redirect({ value: 1, velocity: Number.NaN, acceleration: Number.NaN }, 2, 4)
    expect(Number.isFinite(redirected.value + redirected.velocity + redirected.acceleration)).toBe(true)

    expect(planeWipeAtHeight(Number.NaN, 10, 0.12)).toBe(1)
    expect(planeWipeAtHeight(0, Number.NaN, 0.12)).toBe(1)

    expect(covered({ x: 0, y: 0, radius: 10 }, { x: 20 - 1e-12, y: 0, radius: 10 })).toBeGreaterThanOrEqual(0)
    expect(Number.isFinite(covered({ x: Number.NaN, y: 0, radius: 10 }, { x: 0, y: 0, radius: 10 }))).toBe(true)

    const sun = { x: 0, y: 0, radius: 10, depth: 50 }
    expect(projectTwins([{ id: 'alpine', x: 50, y: 50, radius: 10, visible: true, depth: 10 }], sun, 0, 0, () => true)).toEqual([])
    expect(projectTwins([{ id: 'alpine', x: Number.NaN, y: 50, radius: 10, visible: true, depth: 10 }], sun, 800, 600, () => true)).toEqual([])
    expect(pickTwin([], [], sun, Number.NaN, 0, 12, false)).toBeUndefined()
  })
})
