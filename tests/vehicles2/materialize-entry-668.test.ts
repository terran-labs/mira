/**
 * Elevated world-entry materialization -> drop -> settle bounce invariants (#668).
 *
 * Owner feedback (13 December 2026):
 *  "All vehicles should materialize a little bit higher, floating in the air above the
 *   materialization point, when they're entering the world, so that they then drop down
 *   and bounce a little bit."
 *
 * What must stay true across every registered vehicle (Buggy, Omega, Cyber, Hovercraft, Jet, Rey):
 *  - World-entry materialization starts visibly elevated above rest height (~1.05 m at default
 *    `materialize.hover = 1.5`), pinned motionless during the staged arrival and scan hold.
 *  - On release, physics alone drops the vehicle (zero teleports/resets) cleanly onto the ground:
 *    sprung/cushioned vehicles rebound slightly with a natural bounce, Jet lands cleanly on its
 *    deployed tricycle gear, Rey lands upright on foot, and every vehicle settles upright with
 *    finite pose and zero tunneling on both Earth and Moon gravity.
 *  - Stacked arrivals above an occupied pad preserve their higher vertical placement.
 *  - `src/main.ts` wires `worldEntryMaterializeOptions()` (never hardcoding `hover: 0`) while
 *    keeping saved-pose resume (`restoreOnEntry`) ahead of materialization for AGENTS.md no-reset.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { params } from '../../shared/params'
import { VEHICLE_KINDS, createVehicle } from '../../src/vehicles'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { Rey } from '../../src/vehicles/rey/Rey'
import {
  Materialize, WORLD_ENTRY_HOVER_SHARE, headingOf, restHeight,
  worldEntryHover, worldEntryMaterializeOptions,
} from '../../src/vehicles/effects/Materialize'
import { materializeHover } from '../../src/vehicles/effects/materializeParams'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

const KINDS = VEHICLE_KINDS.map(k => k.kind)
const SPRUNG = new Set(['buggy', 'omega', 'cyber'])
const qScratch = new T.Quaternion()
const axisScratch = new T.Vector3()
const upOf = (v: Vehicle) =>
  axisScratch.set(0, 1, 0).applyQuaternion(qScratch.copy(v.body.rotation())).y
const finite = (v: Vehicle) => {
  const p = v.body.translation(), w = v.body.angvel(), l = v.body.linvel()
  return [p.x, p.y, p.z, w.x, w.y, w.z, l.x, l.y, l.z].every(Number.isFinite)
}

function makeWorld(kind: (typeof KINDS)[number], gravity = 9.81, heading = 0.6) {
  const h = harness(gravity)
  const v = createVehicle(h.game, h.terrain, kind, new T.Vector3(0, 0.5, 0), heading)
  v.isLocal = false
  const m = new Materialize(h.game, h.terrain)
  const systems = [v, m]
  const step = (n = 1, each?: (i: number) => void) => {
    for (let i = 0; i < n; i++) {
      for (const s of systems) s.fixedUpdate?.(FIXED_DT)
      h.world.step()
      for (const s of systems) s.postPhysics?.(FIXED_DT)
      each?.(i)
    }
  }
  return { h, v, m, step }
}

describe('world-entry materialization elevation contract (#668)', () => {
  it('computes elevated hover cleanly from materialize.hover and builds staged stacked options', () => {
    const def = worldEntryHover()
    expect(def).toBeCloseTo(materializeHover.def.default * WORLD_ENTRY_HOVER_SHARE, 6)
    expect(def).toBeGreaterThan(0.8)
    expect(def).toBeLessThan(1.3)

    expect(worldEntryHover(0)).toBe(0)
    expect(worldEntryHover(2.0)).toBeCloseTo(2.0 * WORLD_ENTRY_HOVER_SHARE, 6)
    expect(worldEntryHover(-1)).toBe(0)
    expect(worldEntryHover(Number.NaN)).toBe(0)

    const opts = worldEntryMaterializeOptions()
    expect(opts.stagedArrival).toBe(true)
    expect(opts.stack).toBe(true)
    expect(opts.hover).toBeCloseTo(def, 6)
    expect(opts.heading).toBeUndefined()

    const withHeading = worldEntryMaterializeOptions(1.25)
    expect(withHeading.heading).toBe(1.25)
  })

  it('wires worldEntryMaterializeOptions() in src/main.ts without hover: 0 while preserving saved-pose resume', () => {
    const src = readFileSync(resolve(__dirname, '../../src/main.ts'), 'utf8')
    const start = src.indexOf('shell.onPrepareWorldArrival =')
    expect(start).toBeGreaterThan(-1)
    // The whole function, however long it grows: it ends at the first closing brace at its own indent.
    const block = src.slice(start, src.indexOf('\n  }\n', start))
    expect(block).toContain('sessionResume?.restoreOnEntry(true)')
    expect(block).toContain('worldEntryMaterializeOptions()')
    expect(block).not.toContain('hover: 0')
  })
})

describe.each(KINDS)('%s elevated world-entry drop and settle (#668)', kind => {
  it('floats above the pad while materializing, drops under physics with bounce/settle, and stays upright', async () => {
    const { h, v, m, step } = makeWorld(kind, 9.81, 0.55)
    try {
      const rest = restHeight(v)
      const hover = worldEntryHover()
      const expectedHoldY = rest + hover
      const holdSeconds = 1.1
      const holdSteps = Math.round(holdSeconds / FIXED_DT)

      const done = m.begin(v, { ...worldEntryMaterializeOptions(), holdSeconds })
      // Staged phase (camera diving in): pinned motionless above rest height.
      step(15)
      expect(m.isHeld(v)).toBe(true)
      expect(v.body.translation().y).toBeCloseTo(expectedHoldY, 4)
      expect(upOf(v)).toBeGreaterThan(0.99)
      expect(headingOf(v.body.rotation())).toBeCloseTo(0.55, 3)

      // Reveal and run through the materialization hold.
      m.revealArrival(v)
      step(holdSteps - 2)
      expect(m.isHeld(v)).toBe(true)
      expect(v.body.translation().y).toBeCloseTo(expectedHoldY, 4)
      step(4)
      await done
      expect(m.isHeld(v)).toBe(false)
      expect(v.body.isDynamic()).toBe(true)

      // Watch for any non-physics position writes after release (AGENTS.md no-reset rule).
      let teleports = 0
      const origSet = v.body.setTranslation.bind(v.body)
      v.body.setTranslation = (p, wake) => { teleports++; origSet(p, wake) }

      let minY = Infinity
      let minVy = 0
      let maxReboundAfterTrough = 0
      let sawUpwardAfterImpact = false
      let hitTrough = false

      for (let i = 0; i < 160; i++) {
        step(1)
        const y = v.body.translation().y
        const vy = v.body.linvel().y
        minVy = Math.min(minVy, vy)
        if (y < minY) {
          minY = y
          if (minVy < -2.0) hitTrough = true
        } else if (hitTrough) {
          maxReboundAfterTrough = Math.max(maxReboundAfterTrough, y - minY)
          if (vy > 0.1) sawUpwardAfterImpact = true
        }
        expect(finite(v)).toBe(true)
      }

      const settledY = v.body.translation().y
      expect(teleports).toBe(0)
      // Dropped decisively from the elevated hold point under gravity (Hovercraft's magnetic cushion starts catching early).
      expect(minVy).toBeLessThan(kind === 'hovercraft' ? -1.0 : -2.5)
      expect(settledY).toBeLessThan(expectedHoldY - hover * 0.5)
      // Zero tunneling into the ground.
      expect(minY).toBeGreaterThan(0.1)
      // Sprung wheeled vehicles produce a clean, tactile settle bounce after landing impact; Hovercraft lands onto its damped magnetic cushion.
      if (SPRUNG.has(kind)) {
        expect(sawUpwardAfterImpact || maxReboundAfterTrough > 0.02).toBe(true)
      }
      if (v instanceof Rey) {
        expect(v.isHoverboarding).toBe(false)
      }
      // Settles cleanly upright and finite.
      expect(upOf(v)).toBeGreaterThan(0.9)
      expect(finite(v)).toBe(true)
    } finally {
      m.dispose()
      v.dispose()
      h.world.free()
    }
  })
})

describe('Moon gravity and stacked-pad preservation (#668)', () => {
  it.each(KINDS)('%s drops smoothly and settles upright on low-gravity Moon without floating away', async kind => {
    const { h, v, m, step } = makeWorld(kind, 1.62, 0)
    try {
      const holdY = restHeight(v) + worldEntryHover()
      const done = m.begin(v, { ...worldEntryMaterializeOptions(), holdSeconds: 1.1 })
      m.revealArrival(v)
      step(60)
      await done
      expect(m.isHeld(v)).toBe(false)
      // Moon fall from ~1.05 m takes ~1.14 s; step 4 s to land and settle cleanly.
      step(200)
      expect(v.body.translation().y).toBeLessThan(holdY - 0.5)
      expect(v.body.translation().y).toBeGreaterThan(0.1)
      expect(upOf(v)).toBeGreaterThan(0.9)
      expect(finite(v)).toBe(true)
    } finally {
      m.dispose()
      v.dispose()
      h.world.free()
    }
  })

  it('preserves higher vertical placement when a stacked arrival sits above an occupied pad', () => {
    const { h, v, m, step } = makeWorld('omega', 9.81, 0)
    try {
      const stackedY = restHeight(v) + 3.5
      v.teleport(new T.Vector3(0, stackedY, 0), 0)
      void m.begin(v, worldEntryMaterializeOptions())
      step(5)
      expect(v.body.translation().y).toBeGreaterThanOrEqual(stackedY - 1e-4)
    } finally {
      m.dispose()
      v.dispose()
      h.world.free()
    }
  })
})
