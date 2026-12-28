/**
 * Steering and stability invariants for a buggy on water (src/vehicles/skip.ts, liquidHull.ts,
 * lava.ts). How tight it turns or how high it bobs is tuning, reported separately.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { initPhysics } from '../../src/core/physics'
import { BUGGY_TOP_PER_SPEED } from '../../src/vehicles/lava'
import { buggySpeed } from '../../src/vehicles/buggyParams'
import { skipAngle } from '../../src/vehicles/skip'
import * as buggy from '../vehicles/miraScenarios'
import { pitchRoll } from '../vehicles/liquidScenarios'
import { coastFor, skipLaunch, type SkipRun } from './waterSkipScenarios'
import { setWeatherClock } from '../../src/world/weather'

beforeAll(initPhysics)
/** A sea state the skip tests use (water-skip.test.ts, issue 55). */
const WAVES_AT = Date.parse('2026-11-29T02:48:00Z') / 1000
const course = (l: { x: number; z: number }) => Math.atan2(l.x, -l.z)
const turned = (from: number, to: number) => { let d = to - from; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return d }

/** Which way full lock `steer` turns the buggy's path on dry ground (the sign every surface must share). */
async function dryWay(steer: number): Promise<number> {
  const { bed, b } = await buggy.cruise(15)
  const c0 = course(b.body.linvel())
  b.input.x = steer
  bed.run(1)
  return Math.sign(turned(c0, course(b.body.linvel())))
}

/** The path's turn (radians) over `seconds` of full lock `steer`, from a run already on the water. */
function waterTurn(run: SkipRun, steer: number, seconds: number): number {
  const c0 = course(run.v.body.linvel())
  run.v.input.x = steer
  coastFor(run, seconds)
  return turned(c0, course(run.v.body.linvel()))
}

describe('steering on water', () => {
  it('full lock turns the path the way it does on dry ground while skimming, skipping, and wallowing', async () => {
    const top = BUGGY_TOP_PER_SPEED * buggySpeed.value
    for (const steer of [1, -1]) {
      const way = await dryWay(steer)
      expect(way).not.toBe(0)
      const skim = skipLaunch('buggy', top, skipAngle.value / 3, { throttle: 1 })
      const skipping = skipLaunch('buggy', 50, skipAngle.value / 3, { throttle: 1 })
      const wallow = skipLaunch('buggy', (p) => p * 1.5, skipAngle.value / 3, { throttle: 1 })
      try {
        coastFor(skim, 2); coastFor(skipping, 1); coastFor(wallow, 20)
        for (const run of [skim, skipping, wallow]) {
          const d = waterTurn(run, steer, 3)
          expect(Math.sign(d)).toBe(way)
          expect(Math.abs(d)).toBeGreaterThan(0.05)
          expect(run.trace.every((s) => s.finite)).toBe(true)
        }
      } finally { skim.dispose(); skipping.dispose(); wallow.dispose() }
    }
  })

  it('straight entry at 50 m/s rocks on its tyres but never capsizes or turns round, on flat water or sea waves', () => {
    // Issue 78: each tyre's strike rocks, rolls and yaws a skipping buggy (how much is tuning,
    // water.buggy.wheelTorque, skipSteady and skegGrip, reported by tools/buggy-skip-probe.ts).
    // What must hold: it never lands on its roof, never spins round to face back, and is on its
    // wheels again once the skipping is over. Sea states pinned, so the waves are the same each run.
    try {
      for (const clock of [WAVES_AT, WAVES_AT + 97, WAVES_AT + 291]) for (const waves of [undefined, 'sea'] as const) {
        if (!waves && clock !== WAVES_AT) continue
        setWeatherClock(() => clock)
        for (const throttle of [0, 1]) {
          const run = skipLaunch('buggy', 50, skipAngle.value / 3, { throttle, waves })
          try {
            let maxAbsYaw = 0, minUp = 1
            for (let i = 0; i < 24; i++) {
              coastFor(run, 0.25)
              const pr = pitchRoll(run.v)
              maxAbsYaw = Math.max(maxAbsYaw, Math.abs(pr.yaw))
              minUp = Math.min(minUp, pr.up)
            }
            coastFor(run, 6)
            expect(maxAbsYaw).toBeLessThan(90)
            expect(minUp).toBeGreaterThan(0)
            expect(pitchRoll(run.v).up).toBeGreaterThan(0.7)
            expect(run.trace.every((s) => s.finite)).toBe(true)
          } finally { run.dispose() }
        }
      }
    } finally { setWeatherClock(() => Date.now() / 1000) }
  })

  it('moderate 30 deg yawed touchdowns at 50 m/s stay upright, while 60 deg broadside entries catch and float back upright (#1316)', () => {
    for (const yawDeg of [30, 60]) {
      const run = skipLaunch('buggy', 50, skipAngle.value / 3, { throttle: 0 })
      try {
        const a = (yawDeg * Math.PI) / 180
        run.v.body.setRotation({ x: 0, y: Math.sin(a / 2), z: 0, w: Math.cos(a / 2) }, true)
        let minUp = 1
        for (let i = 0; i < 40; i++) {
          coastFor(run, 0.1)
          minUp = Math.min(minUp, pitchRoll(run.v).up)
        }
        coastFor(run, 8)
        if (yawDeg <= 30) {
          expect(minUp).toBeGreaterThan(0.7)
        } else {
          // Broadside entry at 50 m/s catches water and rolls sideways, then floats back upright under buoyancy.
          expect(minUp).toBeLessThan(0.3)
          expect(pitchRoll(run.v).up).toBeGreaterThan(0.7)
        }
        expect(run.trace.every((s) => s.finite)).toBe(true)
      } finally { run.dispose() }
    }
  })

  it('wallowing flat out rides higher than coasting at rest', () => {
    const powered = skipLaunch('buggy', (p) => p * 1.5, skipAngle.value / 3, { throttle: 1 })
    const idle = skipLaunch('buggy', (p) => p * 1.5, skipAngle.value / 3, { throttle: 0 })
    try {
      coastFor(powered, 20); coastFor(idle, 20)
      const nP = powered.trace.length, nI = idle.trace.length
      coastFor(powered, 8); coastFor(idle, 8)
      const mean = (xs: typeof powered.trace) => xs.reduce((a, s) => a + s.y, 0) / xs.length
      expect(mean(powered.trace.slice(nP))).toBeGreaterThan(mean(idle.trace.slice(nI)))
      expect(powered.trace.every((s) => s.finite)).toBe(true)
      expect(idle.trace.every((s) => s.finite)).toBe(true)
    } finally { powered.dispose(); idle.dispose() }
  })
})
