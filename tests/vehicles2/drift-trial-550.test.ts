// #550 powered drift trial. The trial may change only a held or just-released throttle-on e-brake:
// the service brake, creep, reverse and plain driving must stay bit for bit stock, and a held
// pull must keep every build upright, finite and on its wheels. Stock-by-default across both
// beta and production channels (#680) via `vehicle.ebrakeDriftTrial`.
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params, vehicleEbrakeDriftTrial } from '../../shared/params'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { createVehicle, type VehicleKind } from '../../src/vehicles'
import { DRIFT_TRIAL_TUNES, DriftTrialState, FRONT_STEER_SUSTAINED_S, driftTrialEnabled, setDriftTrial } from '../../src/vehicles/chassis/DriftTrial'
import { harness } from './harness'

const BUILDS: [VehicleKind, number][] = [['buggy', 0], ['omega', 0], ['omega', 1], ['omega', 3], ['cyber', 0], ['cyber', 1], ['cyber', 3]]
type Drive = (t: number) => { x: number; y: number; brakes: boolean }

function run(kind: VehicleKind, config: number, trial: boolean, entry: number, drive: Drive, seconds: number) {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
  setDriftTrial(trial)
  const h = harness()
  const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, 1.5, 0), 0, config, false)
  v.isLocal = false
  try {
    const b = v.body
    for (let i = 0; i < Math.round(1 / FIXED_DT); i++) { v.input.x = 0; v.input.y = 0; v.input.brakes = false; h.step(v) }
    for (let i = 0; i < Math.round(25 / FIXED_DT); i++) {
      const l = b.linvel()
      if (Math.hypot(l.x, l.z) >= entry) break
      v.input.x = 0; v.input.y = 1; v.input.brakes = false; h.step(v)
    }
    let minGrounded = Infinity
    for (let i = 0; i < Math.round(seconds / FIXED_DT); i++) {
      const c = drive(i * FIXED_DT)
      v.input.x = c.x; v.input.y = c.y; v.input.brakes = c.brakes
      h.step(v)
      const a = v as unknown as { wheelsGrounded?: number; getWheelEffects?: () => readonly { grounded: boolean }[] }
      minGrounded = Math.min(minGrounded, a.wheelsGrounded ?? (a.getWheelEffects?.() ?? []).filter(e => e.grounded).length)
    }
    const p = b.translation(), l = b.linvel(), q = b.rotation()
    return { p: [p.x, p.y, p.z], speed: Math.hypot(l.x, l.z), upY: 1 - 2 * (q.x * q.x + q.z * q.z), minGrounded }
  } finally { v.dispose(); h.world.free(); setDriftTrial(false) }
}

beforeAll(async () => { await initPhysics() })
afterEach(() => setDriftTrial(false))

describe('drift trial state', () => {
  it('is stock by default and syncs with vehicle.ebrakeDriftTrial parameter', () => {
    expect(vehicleEbrakeDriftTrial.def.default).toBe(false)
    expect(driftTrialEnabled()).toBe(false)
    params.set('vehicle.ebrakeDriftTrial', true)
    expect(driftTrialEnabled()).toBe(true)
    setDriftTrial(false)
    expect(vehicleEbrakeDriftTrial.value).toBe(false)
  })

  it('is stock while the trial is off and guards non-finite inputs', () => {
    const s = new DriftTrialState()
    for (let i = 0; i < 300; i++) {
      s.step('omega.leviathan', i < 200, false, 1 / 60)
      expect(s.lock()).toBe(1)
      expect(s.releaseGrip(0.4)).toBe(1)
    }
    setDriftTrial(true)
    const g = new DriftTrialState()
    g.step('cyber.leviathan', true, false, Number.NaN)
    g.noteRearSlip(Number.NaN)
    expect(Number.isFinite(g.lock())).toBe(true)
    expect(Number.isFinite(g.rearGrip(Number.NaN))).toBe(true)
    expect(Number.isFinite(g.releaseGrip(Number.NaN))).toBe(true)
    expect(Number.isFinite(g.frontSteer())).toBe(true)
  })

  it('keeps the stock bite, eases the drag, and ramps the grip back after release', () => {
    setDriftTrial(true)
    const keep = DRIFT_TRIAL_TUNES['cyber.leviathan']
    DRIFT_TRIAL_TUNES['cyber.leviathan'] = { bite: 0.45, fade: 0.7, sustain: 0.15, release: 0.45 }
    try {
      const s = new DriftTrialState()
      s.step('cyber.leviathan', true, false, 0.1)
      expect(s.lock()).toBe(1)
      for (let i = 0; i < 30; i++) s.step('cyber.leviathan', true, false, 0.1)
      expect(s.lock()).toBeLessThan(0.5)
      s.step('cyber.leviathan', false, false, 1 / 60)
      const first = s.releaseGrip(0.4)
      expect(first).toBeLessThan(1)
      for (let i = 0; i < 60; i++) s.step('cyber.leviathan', false, false, 1 / 60)
      expect(s.releaseGrip(0.4)).toBe(1)
      s.step('cyber.leviathan', true, false, 0.5)
      s.step('cyber.leviathan', false, true, 1 / 60)
      expect(s.releaseGrip(0.4)).toBe(1)
    } finally { DRIFT_TRIAL_TUNES['cyber.leviathan'] = keep }
  })
})

describe('sustained rear side grip', () => {
  it('is the stock loose grip when off, during the bite, and with no side setting', () => {
    const s = new DriftTrialState()
    s.step('omega.leviathan', true, false, 2)
    expect(s.rearGrip(0.4)).toBe(0.4)
    setDriftTrial(true)
    const bite = new DriftTrialState()
    bite.step('omega.leviathan', true, false, 0.1)
    expect(bite.rearGrip(0.4)).toBe(0.4)
    const keep = DRIFT_TRIAL_TUNES['omega.leviathan']
    try {
      DRIFT_TRIAL_TUNES['omega.leviathan'] = { ...keep, side: undefined }
      s.step('omega.leviathan', true, false, 2)
      expect(s.rearGrip(0.4)).toBe(0.4)
    } finally { DRIFT_TRIAL_TUNES['omega.leviathan'] = keep }
  })
  it('eases toward its setting after the bite and never past full grip', () => {
    setDriftTrial(true)
    const keep = DRIFT_TRIAL_TUNES['cyber.leviathan']
    try {
      DRIFT_TRIAL_TUNES['cyber.leviathan'] = { ...keep, side: 0.75 }
      const s = new DriftTrialState()
      s.step('cyber.leviathan', true, false, 0.01)
      expect(s.rearGrip(0.4)).toBe(0.4)
      s.step('cyber.leviathan', true, false, 0.2)
      expect(s.rearGrip(0.4)).toBeLessThan(0.4)
      s.step('cyber.leviathan', true, false, 5)
      expect(s.rearGrip(0.4)).toBeCloseTo(0.3)
      DRIFT_TRIAL_TUNES['cyber.leviathan'] = { ...keep, side: 4 }
      expect(s.rearGrip(0.4)).toBe(1)
    } finally { DRIFT_TRIAL_TUNES['cyber.leviathan'] = keep }
  })
})

describe('front steering under a sustained pull (#550 comparison)', () => {
  it('is stock when off, during the bite, unset, before the tail breaks loose, and the moment the pull ends', () => {
    const keep = DRIFT_TRIAL_TUNES['cyber.leviathan']
    try {
      const s = new DriftTrialState()
      s.step('cyber.leviathan', true, false, 2)
      expect(s.frontSteer()).toBe(1)
      setDriftTrial(true)
      s.step('cyber.leviathan', true, false, 2)
      expect(s.frontSteer(), 'unset in the shipped tune').toBe(1)
      DRIFT_TRIAL_TUNES['cyber.leviathan'] = { ...keep, frontSteer: 0.8 }
      const t = new DriftTrialState()
      t.step('cyber.leviathan', true, false, keep.bite * 0.5)
      expect(t.frontSteer(), 'during the bite').toBe(1)
      t.step('cyber.leviathan', true, false, keep.bite + keep.fade)
      expect(t.frontSteer(), 'past the bite but never broken loose').toBe(1)
      t.noteRearSlip(4 * Math.PI / 180)
      expect(t.frontSteer(), 'a little slip is not breakaway').toBe(1)
      t.noteRearSlip(10 * Math.PI / 180)
      expect(t.frontSteer(), 'eases in from the moment it breaks loose').toBe(1)
      t.step('cyber.leviathan', true, false, FRONT_STEER_SUSTAINED_S + keep.fade)
      expect(t.frontSteer()).toBeCloseTo(0.8)
      // A pull that has broken loose but lasts no longer than FRONT_STEER_SUSTAINED_S steers as stock.
      const short = new DriftTrialState()
      for (let k = 0; k < Math.round(FRONT_STEER_SUSTAINED_S / FIXED_DT); k++) {
        short.step('cyber.leviathan', true, false, FIXED_DT)
        short.noteRearSlip(20 * Math.PI / 180)
        expect(short.frontSteer(), `a short pull at ${((k + 1) * FIXED_DT).toFixed(2)} s`).toBe(1)
      }
      t.step('cyber.leviathan', false, false, 1 / 60)
      expect(t.frontSteer(), 'released').toBe(1)
      t.step('cyber.leviathan', true, false, keep.bite + keep.fade)
      expect(t.frontSteer(), 'a new pull starts tight again').toBe(1)
    } finally { DRIFT_TRIAL_TUNES['cyber.leviathan'] = keep }
  })
})

describe.each([['omega', 3], ['cyber', 3]] as [VehicleKind, number][])('%s config %i with a front steering reduction set', (kind, config) => {
  const build = kind === 'omega' ? 'omega.leviathan' : 'cyber.leviathan'
  const same: [string, number, Drive][] = [
    ['straight service brake', 20, () => ({ x: 0, y: 0, brakes: true })],
    ['service brake while steering', 20, () => ({ x: 1, y: 0, brakes: true })],
    ['reverse from rest', 0, () => ({ x: 0.5, y: -1, brakes: false })],
    ['creep below the gate', 0, () => ({ x: 1, y: 1, brakes: true })],
    ['plain powered turn', 20, () => ({ x: 1, y: 1, brakes: false })],
  ]
  it.each(same)('%s is unchanged', (_name, entry, drive) => {
    const keep = DRIFT_TRIAL_TUNES[build]
    try {
      DRIFT_TRIAL_TUNES[build] = { ...keep, frontSteer: 0.8 }
      expect(run(kind, config, true, entry, drive, 3)).toEqual(run(kind, config, false, entry, drive, 3))
    } finally { DRIFT_TRIAL_TUNES[build] = keep }
  })
  it('a half-second pulse at speed steers and drives exactly as the rear-only trial', () => {
    // Powered e-brake for the first 0.5 s at 30 m/s, then powered: the front reduction is for sustained pulls only.
    const pulse: Drive = t => ({ x: 1, y: 1, brakes: t < FRONT_STEER_SUSTAINED_S })
    const keep = DRIFT_TRIAL_TUNES[build]
    try {
      const rearOnly = run(kind, config, true, 30, pulse, 3)
      DRIFT_TRIAL_TUNES[build] = { ...keep, frontSteer: 0.8 }
      expect(run(kind, config, true, 30, pulse, 3)).toEqual(rearOnly)
    } finally { DRIFT_TRIAL_TUNES[build] = keep }
  })
  it('a held 3 s e-brake drift carries substantially more speed than stock on Leviathan 6x6', () => {
    const hold: Drive = () => ({ x: 1, y: 1, brakes: true })
    const stock = run(kind, config, false, 30, hold, 3)
    const trial = run(kind, config, true, 30, hold, 3)
    expect(trial.speed).toBeGreaterThan(stock.speed * 1.5)
    expect(trial.upY).toBeGreaterThan(0.7)
  })
})

describe.each(BUILDS)('%s config %i under the drift trial', (kind, config) => {
  const same: [string, number, Drive][] = [
    ['straight service brake', 20, () => ({ x: 0, y: 0, brakes: true })],
    ['service brake while steering', 20, () => ({ x: 1, y: 0, brakes: true })],
    ['reverse from rest', 0, () => ({ x: 0.5, y: -1, brakes: false })],
    ['creep below the gate', 0, () => ({ x: 1, y: 1, brakes: true })],
    ['plain powered turn', 20, () => ({ x: 1, y: 1, brakes: false })],
  ]
  it.each(same)('%s is unchanged', (_name, entry, drive) => {
    expect(run(kind, config, true, entry, drive, 3)).toEqual(run(kind, config, false, entry, drive, 3))
  })
  it('a held powered pull at speed stays upright, finite and on its wheels', () => {
    const r = run(kind, config, true, 28, () => ({ x: 1, y: 1, brakes: true }), 4)
    expect(r.p.every(Number.isFinite)).toBe(true)
    expect(r.upY).toBeGreaterThan(0.7)
    expect(r.minGrounded).toBeGreaterThanOrEqual(2)
  })
})
