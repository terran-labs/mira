/**
 * Hovercraft handling, submarine plane/dive control, physical uprighting and submerged HUD invariants (#676).
 *
 * What must stay true:
 *  1. High-speed forward pitch: at ~200 km/h (55.6 m/s) over flat ground or open water (in both
 *     production and beta maglev channels), the craft pitches slightly nose-down rather than
 *     leaning backward, while brief low-speed launch squat still works.
 *  2. Yaw rotation speed & smooth accel/decel: default turn rate is 100 deg/s (brake-turn 175 deg/s),
 *     yaw winds up and winds down smoothly via stepYawCommand instead of snapping on frame 1, and
 *     reversals stay responsive and bounded.
 *  3. Submarine W/S level plane & E/Q elevation/pitch: W and S travel on a level plane; stationary
 *     E/Q translates vertically with near-zero pitch; moving E/Q gently pitches nose up/down.
 *  4. Faster physical uprighting: upside-down hovercraft in water (both sub mode and floating)
 *     rolls briskly upright purely via Rapier torque (zero teleports/resets), while #565 mid-air
 *     breaches keep zero artificial air torque and lava/dry-land hulls never auto-flip.
 *  5. Submerged HUD controls & hints: touchscreen shows arrow buttons (↑ / ↓, Surface / Dive) on
 *     the right-hand cluster only while submerged; desktop shows E Q Surface / dive directly above
 *     Esc Unlock controls and keeps it visible while submerged.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { swell } from '../../shared/hoverSubParams'
import { applyChannelDefaults, params } from '../../shared/params'
import { hoverStunts, hoverSubMode } from '../../shared/previewParams'
import {
  DEFAULT_YAW_COMMAND, maglevSpeedPitchTrim, stepYawCommand,
} from '../../src/vehicles/chassis/ChassisStability'
import {
  HOVER_PRESETS, Hovercraft, hoverBrakeTurnBoost, hoverMaglevFeel, hoverTurnRate,
} from '../../src/vehicles/Hovercraft'
import { helpEntries, type HelpState } from '../../src/ui/ContextHelp'
import { touchHelp, vehicleHelp } from '../../src/ui/VehicleHelp'
import { PilotingHints } from '../../src/ui/PilotingHints'
import { emptyInput } from '../../src/core/Input'
import { TouchControls } from '../../src/ui/TouchControls'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => {
  applyChannelDefaults('production')
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

const qScratch = new T.Quaternion()
const axisOf = (v: Hovercraft, x: number, y: number, z: number) =>
  new T.Vector3(x, y, z).applyQuaternion(qScratch.copy(v.body.rotation()))
const upOf = (v: Hovercraft) => axisOf(v, 0, 1, 0).y
/** Degrees nose up (positive = nose lifted, negative = nose pitched forward/down). */
const pitchUpDeg = (v: Hovercraft) =>
  Math.asin(T.MathUtils.clamp(axisOf(v, 0, 0, -1).y, -1, 1)) * T.MathUtils.RAD2DEG
const yawRateOf = (v: Hovercraft) => axisOf(v, 0, 1, 0).dot(v.body.angvel())
const finite = (v: Hovercraft) => {
  const p = v.body.translation(), w = v.body.angvel(), l = v.body.linvel()
  return [p.x, p.y, p.z, w.x, w.y, w.z, l.x, l.y, l.z].every(Number.isFinite)
}

describe('Hovercraft high-speed forward pitch (#676)', () => {
  it.each([
    ['ground', 0],
    ['ground', 1],
    ['water', 1],
  ] as const)('pitches slightly forward (nose-down) at 200 km/h over %s with maglevFeel=%i', (surface, feel) => {
    params.set(hoverMaglevFeel.def.id, feel)
    params.set(hoverStunts.def.id, 1)
    const h = surface === 'water' ? harness(9.81, false) : harness()
    if (surface === 'water') {
      h.terrain.heightAt = () => -30
      h.terrain.liquidHeightAt = () => 5
      h.terrain.liquidKindAt = () => 'water'
    }
    const v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, surface === 'water' ? 7 : 2, 0))
    v.isLocal = false
    try {
      h.step(v, 120)
      // 200 km/h = 55.56 m/s
      v.body.setLinvel({ x: 0, y: 0, z: -55.56 }, true)
      v.input.y = 1
      let pitchSum = 0, n = 0, minUp = 1
      for (let i = 0; i < 180; i++) {
        h.step(v)
        minUp = Math.min(minUp, upOf(v))
        if (i >= 60) { pitchSum += pitchUpDeg(v); n++ }
      }
      const meanPitch = pitchSum / n
      expect(finite(v)).toBe(true)
      expect(minUp).toBeGreaterThan(0.9)
      // Must pitch forward (negative nose-up), never leaning backwards, while staying comfortably clear of nose-scrape.
      expect(meanPitch).toBeLessThan(-1.0)
      expect(meanPitch).toBeGreaterThan(-10.0)
      expect(maglevSpeedPitchTrim(0.5, 1)).toBeGreaterThan(0.1)
      expect(maglevSpeedPitchTrim(0.05, 1)).toBe(0)
    } finally { v.dispose(); h.world.free() }
  })
})

describe('Hovercraft yaw rate and smooth acceleration/deceleration (#676)', () => {
  it('sets faster default turn rate (100 deg/s, 175 deg/s brake-turn) and Gentle preset 64 deg/s', () => {
    expect(hoverTurnRate.def.default).toBe(100)
    expect(hoverTurnRate.def.max).toBe(180)
    expect(hoverBrakeTurnBoost.def.default).toBe(1.75)
    expect(hoverTurnRate.def.default * hoverBrakeTurnBoost.def.default).toBeCloseTo(175, 5)
    const gentle = HOVER_PRESETS.find(p => p.name === 'Gentle')
    expect(gentle?.values['hover.turnRate']).toBe(64)
  })

  it('winds up and winds down yaw smoothly via stepYawCommand with faster reversal', () => {
    const target = 100 * T.MathUtils.DEG2RAD
    let cmd = 0
    const samples: number[] = []
    for (let i = 0; i < 60; i++) {
      cmd = stepYawCommand(cmd, -target, false, 1 / 60, DEFAULT_YAW_COMMAND)
      samples.push(-cmd)
    }
    // Smooth progressive wind-up: early ticks are a fraction of target, reaching full speed smoothly.
    expect(samples[2]).toBeGreaterThan(0.05)
    expect(samples[2]).toBeLessThan(target * 0.25)
    expect(samples[15]).toBeGreaterThan(samples[2])
    expect(samples[15]).toBeLessThan(target * 0.85)
    expect(samples[59]).toBeCloseTo(target, 4)

    // Releasing stick decelerates smoothly rather than dropping to 0 in one tick.
    const after3Release = -stepYawCommand(stepYawCommand(stepYawCommand(cmd, 0, false, 1 / 60), 0, false, 1 / 60), 0, false, 1 / 60)
    expect(after3Release).toBeLessThan(target)
    expect(after3Release).toBeGreaterThan(target * 0.5)

    // Reversing direction changes faster than neutral release.
    const reverseStep = Math.abs(stepYawCommand(cmd, target, false, 1 / 60) - cmd)
    const releaseStep = Math.abs(stepYawCommand(cmd, 0, false, 1 / 60) - cmd)
    expect(reverseStep).toBeGreaterThan(releaseStep)

    // Live hovercraft yaw ramps cleanly up and coasts smoothly down on release.
    const h = harness()
    const v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 2, 0))
    v.isLocal = false
    try {
      h.step(v, 120)
      v.input.x = 1
      h.step(v, 6)
      const earlyYaw = -yawRateOf(v)
      h.step(v, 80)
      const steadyYaw = -yawRateOf(v)
      expect(earlyYaw).toBeGreaterThan(0.05)
      expect(earlyYaw).toBeLessThan(steadyYaw * 0.45)
      expect(steadyYaw).toBeCloseTo(target, 1)

      v.input.x = 0
      h.step(v, 8)
      const coastYaw = -yawRateOf(v)
      expect(coastYaw).toBeGreaterThan(steadyYaw * 0.25)
      expect(coastYaw).toBeLessThan(steadyYaw * 0.95)
      h.step(v, 90)
      expect(Math.abs(yawRateOf(v))).toBeLessThan(0.05)
      expect(finite(v)).toBe(true)
    } finally { v.dispose(); h.world.free() }
  })
})

describe('Hovercraft submarine level plane, E/Q elevation/pitch, and physical uprighting (#676)', () => {
  function subScene(y: number, roll = 0, pitch = 0) {
    params.set(hoverSubMode.def.id, 1)
    // Calm water: the rocking swell (#716) has its own test.
    params.set(swell.def.id, 0)
    const h = harness(9.81, false)
    h.terrain.heightAt = () => -60
    h.terrain.liquidKindAt = () => 'water'
    h.terrain.liquidHeightAt = () => 40
    const v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, y, 0))
    v.isLocal = false
    v.wingsOpen = true
    if (roll !== 0 || pitch !== 0) {
      const rot = new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), pitch)
        .multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), roll))
      v.body.setRotation(rot, true)
    }
    return { ...h, v, dispose() { v.dispose(); h.world.free() } }
  }

  it('travels on a level plane under W (forward) and S (reverse)', () => {
    for (const dir of [1, -1] as const) {
      const h = subScene(20)
      try {
        h.step(h.v, 5)
        const startY = h.v.body.translation().y
        h.v.input.y = dir
        let maxAbsPitch = 0
        for (let i = 0; i < 180; i++) {
          h.step(h.v)
          maxAbsPitch = Math.max(maxAbsPitch, Math.abs(pitchUpDeg(h.v)))
        }
        const vel = h.v.body.linvel()
        const endY = h.v.body.translation().y
        expect(-vel.z * dir).toBeGreaterThan(5)
        expect(maxAbsPitch).toBeLessThan(3.5)
        expect(Math.abs(endY - startY)).toBeLessThan(1.0)
        expect(finite(h.v)).toBe(true)
      } finally { h.dispose() }
    }
  })

  it('rises and sinks near level when stationary or reversing on E/Q', () => {
    // The ballast tanks take hover.sub.ballastTime to fill (#716), so the rise eases in. Pitch while
    // moving forward follows the path, held by tests/vehicles2/hover-sub-grace-716.test.ts.
    for (const trim of [1, -1] as const) {
      const h = subScene(20)
      try {
        h.step(h.v, 5)
        const startY = h.v.body.translation().y
        h.v.input.z = trim
        let maxAbsPitch = 0
        for (let i = 0; i < 3 / FIXED_DT; i++) {
          h.step(h.v)
          maxAbsPitch = Math.max(maxAbsPitch, Math.abs(pitchUpDeg(h.v)))
        }
        const deltaY = h.v.body.translation().y - startY
        expect(deltaY * trim).toBeGreaterThan(2)
        expect(maxAbsPitch).toBeLessThan(8)
        expect(finite(h.v)).toBe(true)
      } finally { h.dispose() }
    }

    // Reversing (S) + E translates vertically without the nose pitching up (#676).
    {
      const h = subScene(20)
      try {
        h.v.body.setLinvel({ x: 0, y: 0, z: 8 }, true)
        const startY = h.v.body.translation().y
        h.v.input.y = -1
        h.v.input.z = 1
        let maxAbsPitch = 0
        for (let i = 0; i < 3 / FIXED_DT; i++) {
          h.step(h.v)
          maxAbsPitch = Math.max(maxAbsPitch, Math.abs(pitchUpDeg(h.v)))
        }
        // Going backward the planes hold the hull level, so the foils resist the climb: it rises,
        // more slowly than from rest (#716).
        expect(h.v.body.translation().y - startY).toBeGreaterThan(1)
        expect(maxAbsPitch).toBeLessThan(8)
        expect(finite(h.v)).toBe(true)
      } finally { h.dispose() }
    }
  })

  it('rolls upside-down hovercraft briskly upright in water via pure physics torque (sub and floating), never teleporting', () => {
    // 1. Submarine mode upside-down after splashdown: rolls upright within ~1.3 s with zero setTranslation/teleport writes.
    const hSub = subScene(32, Math.PI)
    try {
      const writes: string[] = []
      const origSetPos = hSub.v.body.setTranslation.bind(hSub.v.body)
      hSub.v.body.setTranslation = (p, w) => { writes.push('setTranslation'); origSetPos(p, w) }
      const origSetRot = hSub.v.body.setRotation.bind(hSub.v.body)
      hSub.v.body.setRotation = (r, w) => { writes.push('setRotation'); origSetRot(r, w) }

      hSub.step(hSub.v, 80) // ~1.33 s
      expect(writes).toEqual([])
      expect(upOf(hSub.v)).toBeGreaterThan(0.85)
      expect(finite(hSub.v)).toBe(true)
    } finally { hSub.dispose() }

    // 2. Floating non-sub hovercraft capsized in water: rolls upright via water-keel torque with zero teleports.
    const hFloat = harness(9.81, false)
    hFloat.terrain.heightAt = () => -30
    hFloat.terrain.liquidKindAt = () => 'water'
    hFloat.terrain.liquidHeightAt = () => 10
    const vFloat = new Hovercraft(hFloat.game, hFloat.terrain, new T.Vector3(0, 9.8, 0))
    vFloat.isLocal = false
    vFloat.body.setRotation(new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), Math.PI), true)
    try {
      const writes: string[] = []
      const origSetRot = vFloat.body.setRotation.bind(vFloat.body)
      vFloat.body.setRotation = (r, w) => { writes.push('setRotation'); origSetRot(r, w) }

      hFloat.step(vFloat, 110) // ~1.8 s
      expect(writes).toEqual([])
      expect(upOf(vFloat)).toBeGreaterThan(0.85)
      expect(finite(vFloat)).toBe(true)
    } finally { vFloat.dispose(); hFloat.world.free() }
  })
})

describe('Submerged hovercraft HUD controls and hints (#676)', () => {
  it('shows persistent E Q trim above Switch to hover and Unlock controls, with arrow caps on touch', () => {
    const base: HelpState = {
      kind: 'hovercraft', touch: false, locked: true, zorbed: false, flight: false,
      canFlip: false, sunk: null, liftOff: false, jetIntro: false, subMode: 'sub',
    }
    const ride = new PilotingHints()
    const input = emptyInput()
    ride.observe('hovercraft', input, null, true)
    ride.observe('hovercraft', { ...input, z: 1 }, null, true)

    const desktop = helpEntries({ ...base, performed: ride.performed })
    const trimIdx = desktop.findIndex(r => r.id === 'hovercraft.trim')
    const modeIdx = desktop.findIndex(r => r.id === 'hovercraft.mode')
    const unlockIdx = desktop.findIndex(r => r.id === 'unlock')
    expect(trimIdx).toBeGreaterThanOrEqual(0)
    expect(trimIdx).toBe(modeIdx - 1)
    expect(modeIdx).toBe(unlockIdx - 1)
    expect(desktop[trimIdx]).toMatchObject({ caps: ['E', 'Q'], text: 'Surface / dive' })
    expect(desktop[trimIdx].learned).toBeFalsy()
    expect(desktop[modeIdx]).toMatchObject({ caps: ['SP'], text: 'Switch to hover' })

    const touch = helpEntries({ ...base, touch: true, locked: false })
    const touchTrim = touch.find(r => r.id === 'hovercraft.trim')
    expect(touchTrim).toMatchObject({ caps: ['↑', '↓'], text: 'Surface / dive' })

    // Above water (not submerged): trim hint does not appear.
    expect(helpEntries({ ...base, subMode: 'dive' }).some(r => r.id === 'hovercraft.trim')).toBe(false)
    expect(helpEntries({ ...base, subMode: null }).some(r => r.id === 'hovercraft.trim')).toBe(false)

    // Full vehicle/touch help strings match the new submerged arrow & surface/dive wording (#676).
    expect(vehicleHelp('hovercraft', true).join(' ')).toContain('surface / dive')
    expect(touchHelp('hovercraft', true)).toContain('↑ surfaces')
    expect(touchHelp('hovercraft', true)).toContain('↓ dives')
    expect(touchHelp('hovercraft', true)).not.toContain('THR +')
  })

  it('switches touchscreen right-hand throttle buttons to ↑ / ↓ Surface / Dive only while submerged', () => {
    const makeBtn = (action: string) => {
      const attrs = new Map<string, string>()
      const classes = new Set<string>()
      const label = { textContent: '' }
      return {
        dataset: { action },
        hidden: true,
        textContent: '',
        attrs,
        classes,
        label,
        querySelector: (sel: string) => (sel === '.glass-press-label' ? label : null),
        getAttribute: (k: string) => attrs.get(k) ?? null,
        setAttribute: (k: string, v: string) => { attrs.set(k, v) },
        removeAttribute: (k: string) => { attrs.delete(k) },
        classList: {
          toggle: (c: string, force?: boolean) => {
            if (force === undefined) { if (classes.has(c)) classes.delete(c); else classes.add(c) }
            else if (force) classes.add(c)
            else classes.delete(c)
          },
          contains: (c: string) => classes.has(c),
        },
      }
    }
    const prevDoc = globalThis.document
    const rootStyleProps = new Map<string, string>()
    globalThis.document = {
      documentElement: { style: { setProperty: (k: string, v: string) => { rootStyleProps.set(k, v) } } },
    } as unknown as Document
    try {
      const upBtn = makeBtn('throttleUp')
      const downBtn = makeBtn('throttleDown')
      const specialBtn = makeBtn('special')
      const element = { dataset: {} as Record<string, string>, toggleAttribute() {} }
      const controls = Object.assign(Object.create(TouchControls.prototype), {
        element,
        kind: 'hovercraft',
        config: 0,
        input: { state: { zorb: false } },
        throttleButtons: [upBtn, downBtn],
        specialButton: specialBtn,
        trimResetters: [],
        hoverSubEnabled: false,
        hoverSubActive: false,
        hoverCanDive: false,
      }) as TouchControls

      // Above water: throttle arrows remain hidden.
      controls.setHoverSub(true, false, true)
      expect(upBtn.hidden).toBe(true)
      expect(downBtn.hidden).toBe(true)
      expect(upBtn.classes.has('is-sub-arrow')).toBe(false)

      // Submerged: show ↑ / ↓ with Surface / Dive aria-labels and is-sub-arrow styling.
      controls.setHoverSub(true, true, false)
      expect(upBtn.hidden).toBe(false)
      expect(downBtn.hidden).toBe(false)
      expect(upBtn.label.textContent).toBe('↑')
      expect(downBtn.label.textContent).toBe('↓')
      expect(upBtn.attrs.get('aria-label')).toBe('Surface')
      expect(downBtn.attrs.get('aria-label')).toBe('Dive')
      expect(upBtn.classes.has('is-sub-arrow')).toBe(true)
      expect(downBtn.classes.has('is-sub-arrow')).toBe(true)

      // Back to hover: hidden again and class cleared.
      controls.setHoverSub(true, false, false)
      expect(upBtn.hidden).toBe(true)
      expect(downBtn.hidden).toBe(true)
      expect(upBtn.classes.has('is-sub-arrow')).toBe(false)

      // Jet keeps THR + / THR − untouched.
      ;(controls as unknown as { kind: string }).kind = 'jet'
      ;(controls as unknown as { syncModeButtons(): void }).syncModeButtons()
      expect(upBtn.hidden).toBe(false)
      expect(upBtn.label.textContent).toBe('THR +')
      expect(downBtn.label.textContent).toBe('THR −')
      expect(upBtn.classes.has('is-sub-arrow')).toBe(false)
    } finally {
      globalThis.document = prevDoc
    }
  })
})
