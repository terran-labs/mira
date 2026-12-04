import { describe, expect, it, afterEach } from 'vitest'
import { params } from '../../shared/params'
import {
  lobbyCrispMaxDpr,
  lobbyIdleFps,
  lobbyPhoneScaleMax,
  lobbyQualityPolicy,
  lobbyRenderScaleMax,
  lobbyThermal2Scale,
  lobbyThermal3Scale,
} from '../../src/ui/galaxy/lobbyQuality'
import { applyQualityFloor, countFrame, createQualityState, levelOf, qualityScale } from '../../src/ui/quality/ladder'
import { crispSubRect } from '../../src/ui/brand/wordmarkCrisp'

describe('lobby quality policy', () => {
  afterEach(() => {
    for (const p of [lobbyRenderScaleMax, lobbyPhoneScaleMax, lobbyThermal2Scale, lobbyThermal3Scale, lobbyCrispMaxDpr, lobbyIdleFps]) {
      params.set(p.def.id, p.def.default)
    }
  })

  it('scales render cap monotonically across graphics levels without sub-CSS blur or still-freeze', () => {
    const min = lobbyQualityPolicy(0, null, true, true)
    expect(min.ratioCap).toBeGreaterThanOrEqual(1.0)
    expect(min.crispAllowed).toBe(true)
    expect(min.still).toBe(false)
    expect(min.ladderFloor).toBe(0)

    const med = lobbyQualityPolicy(2, null, true, true)
    expect(med.ratioCap).toBeGreaterThan(min.ratioCap)
    expect(med.crispAllowed).toBe(true)
    expect(med.still).toBe(false)

    const highPhone = lobbyQualityPolicy(3, null, true, true)
    const highDesktop = lobbyQualityPolicy(3, null, false, true)
    expect(highPhone.ratioCap).toBe(lobbyPhoneScaleMax.value)
    expect(highDesktop.ratioCap).toBe(lobbyRenderScaleMax.value)
    expect(highPhone.crispAllowed).toBe(true)
    expect(highPhone.crispMaxDpr).toBeLessThanOrEqual(2.5)
  })

  it('caps scale gracefully on Android thermal status 2, 3, and 4+', () => {
    const t2 = lobbyQualityPolicy(3, 2, true, true)
    expect(t2.ratioCap).toBeLessThanOrEqual(lobbyThermal2Scale.value)
    expect(t2.ratioCap).toBeGreaterThanOrEqual(1.0)
    expect(t2.crispAllowed).toBe(true)
    expect(t2.ladderFloor).toBe(0)
    expect(t2.still).toBe(false)

    const t3 = lobbyQualityPolicy(3, 3, true, true)
    expect(t3.ratioCap).toBeLessThanOrEqual(lobbyThermal3Scale.value)
    expect(t3.crispAllowed).toBe(true)
    expect(t3.idleMs).toBeGreaterThan(t2.idleMs)
    expect(t3.still).toBe(false)

    const t4 = lobbyQualityPolicy(3, 4, true, true)
    expect(t4.crispAllowed).toBe(false)
    expect(t4.still).toBe(true)

    const guardOff = lobbyQualityPolicy(3, 3, true, false)
    expect(guardOff.ratioCap).toBe(lobbyPhoneScaleMax.value)
    expect(guardOff.crispAllowed).toBe(true)
    expect(guardOff.still).toBe(false)
  })
})

describe('lobby quality ladder', () => {
  it('reduces render scale on step 1 and respects quality floor', () => {
    const state = createQualityState(0)
    // Simulate warm-up (2500 ms) + one slow window (1000 ms) at 25 ms/frame
    let now = 0
    countFrame(state, now)
    for (let i = 0; i < 160; i++) countFrame(state, now += 25)
    expect(levelOf(state)).toBeGreaterThanOrEqual(1)
    expect(applyQualityFloor(state, 2)).toBe(true)
    expect(levelOf(state)).toBeGreaterThanOrEqual(2)
    // Calm frames must not climb below the floor
    for (let i = 0; i < 600; i++) countFrame(state, now += 16)
    expect(levelOf(state)).toBe(2)
    expect(qualityScale()).toBeGreaterThan(0)
  })
})

describe('WordmarkCrisp sub-rectangle', () => {
  it('sizes canvas strictly to the padded letter box with exact bottom-up WebGL origin', () => {
    const rect = crispSubRect({ x: 240, y: 80, width: 420, height: 110 }, 932, 567, 2.5)
    expect(rect).not.toBeNull()
    expect(rect!.fullWidth).toBe(Math.round(932 * 2.5))
    expect(rect!.fullHeight).toBe(Math.round(567 * 2.5))
    // Far smaller than the full host canvas
    expect(rect!.width * rect!.height).toBeLessThan(rect!.fullWidth * rect!.fullHeight * 0.25)
    // Top-down + bottom-up pixel alignment check: top of sub-canvas maps to fullHeight - yTop
    const yTop = Math.round(rect!.cssTop * 2.5)
    expect(rect!.originY + rect!.height + yTop).toBe(rect!.fullHeight)
  })
})
