/**
 * Hovercraft steep-dune skirt cushioning, crest-hop flow, and angled-landing invariants (#1366).
 *
 * What must stay true:
 *  1. Driving at speed with W held across rolling steep Desert dunes (Seed 645987) stays upright
 *     instead of accidentally front-flipping off crest hops.
 *  2. High-speed steep dune-foot (24 deg) and water-to-shore (22 deg) entries cushion the bow
 *     smoothly without rigid hull nose-snags or severe speed collapse.
 *  3. Crest hops stay composed when throttle is held across the lip, while deliberate mid-air
 *     pitch (releasing/changing W/S, preserving #1361 pitch sign) and roll respond cleanly.
 *  4. Hard angled touchdowns on sloped banks catch smoothly on the cushion without harsh hull
 *     slaps, keeping upright stability and finite state.
 *  5. Setting hover.duneCushion = 0 cleanly disables the added dune lookahead and closing damper
 *     headroom without NaNs or regressions.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import {
  FIXED_DT, GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics, markTerrainFloor,
} from '../../src/core/physics'
import { applyChannelDefaults, params } from '../../shared/params'
import { hoverStunts } from '../../shared/previewParams'
import { Hovercraft, hoverDuneCushion, padForce } from '../../src/vehicles/Hovercraft'
import { generateTerrain } from '../../src/world/terrain/generate'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { createTerrainCollider } from '../../src/world/terrain/collider'
import { spawnPointAt } from '../../src/world/terrain/spawn'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => {
  applyChannelDefaults('production')
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

const qS = new T.Quaternion(), vS = new T.Vector3()
const upOf = (v: Hovercraft) => vS.set(0, 1, 0).applyQuaternion(qS.copy(v.body.rotation())).y
const pitchDeg = (v: Hovercraft) =>
  Math.asin(T.MathUtils.clamp(vS.set(0, 0, -1).applyQuaternion(qS.copy(v.body.rotation())).y, -1, 1)) * T.MathUtils.RAD2DEG
const rollDeg = (v: Hovercraft) =>
  Math.asin(T.MathUtils.clamp(vS.set(1, 0, 0).applyQuaternion(qS.copy(v.body.rotation())).y, -1, 1)) * T.MathUtils.RAD2DEG
const finite = (v: Hovercraft) => {
  const p = v.body.translation(), w = v.body.angvel(), l = v.body.linvel()
  return [p.x, p.y, p.z, w.x, w.y, w.z, l.x, l.y, l.z].every(Number.isFinite)
}

function hasHullHit(world: RAPIER.World, v: Hovercraft): boolean {
  const c = v.body.collider(0)
  let hit = false
  world.contactPairsWith(c, other => {
    if (hit || other.parent() === v.body) return
    world.contactPair(c, other, m => { if (m.numSolverContacts() > 0) hit = true })
  })
  return hit
}

describe('Hovercraft steep-dune cushioning, crest-hop flow, and angled landings (#1366)', () => {
  it('glides upright across steep Desert Seed 645987 dunes with W held continuously', () => {
    params.set(hoverStunts.def.id, 1)
    const recipe = planetById('desert')!
    const h = harness(9.81, false)
    const data = generateTerrain(645987, { ...settingsForRecipe(recipe), spaceBases: 0 })
    const sampler = new HeightSampler(data)
    h.terrain.heightAt = (x, z) => sampler.heightAt(x, z)
    h.terrain.normalAt = (x, z, out) => sampler.normalAt(x, z, out)
    createTerrainCollider(h.world, data)
    h.world.step()
    const spawn = spawnPointAt(sampler, 0)

    try {
      for (const k of [0, 2, 4, 6]) {
        const heading = (k * Math.PI) / 4
        const v = new Hovercraft(h.game, h.terrain, new T.Vector3(spawn.x, spawn.y + 1, spawn.z), heading)
        v.isLocal = false
        try {
          h.step(v, 90)
          const dir = new T.Vector3(0, 0, -1).applyAxisAngle(new T.Vector3(0, 1, 0), heading)
          v.body.setLinvel({ x: dir.x * 45, y: 0, z: dir.z * 45 }, true)
          v.input.y = 1
          let minUp = 1
          for (let i = 0; i < 480; i++) {
            h.step(v)
            minUp = Math.min(minUp, upOf(v))
          }
          expect(finite(v)).toBe(true)
          expect(minUp).toBeGreaterThan(0.35)
          expect(upOf(v)).toBeGreaterThan(0.75)
        } finally {
          v.dispose()
        }
      }
    } finally {
      h.world.free()
    }
  })

  it.each([
    ['dune-foot', 45, 24],
    ['water-shore', 40, 22],
  ] as const)('cushions high-speed %s entry (%i m/s into %i deg slope) without hull nose-snags', (mode, spd0, slopeDeg) => {
    params.set(hoverStunts.def.id, 1)
    const h = harness(9.81, false)
    const tanS = Math.tan(slopeDeg * T.MathUtils.DEG2RAD)
    const shoreZ = -40
    const heightAt = (_x: number, z: number) => (z < shoreZ ? (shoreZ - z) * tanS : (mode === 'water-shore' ? -6 : 0))
    const normalAt = (_x: number, z: number, out: T.Vector3) => {
      if (z < shoreZ) return out.set(0, Math.cos(slopeDeg * T.MathUtils.DEG2RAD), Math.sin(slopeDeg * T.MathUtils.DEG2RAD))
      return out.set(0, 1, 0)
    }
    h.terrain.heightAt = heightAt
    h.terrain.normalAt = normalAt
    if (mode === 'water-shore') {
      h.terrain.liquidHeightAt = (_x, z) => (z >= shoreZ ? 0 : -100)
      h.terrain.liquidKindAt = (_x, z) => (z >= shoreZ ? 'water' : null)
    }
    if (mode === 'dune-foot') {
      markTerrainFloor(h.world.createCollider(RAPIER.ColliderDesc.cuboid(100, 0.5, 60)
        .setTranslation(0, -0.5, shoreZ + 60).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))))
    }
    const tilt = new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), slopeDeg * T.MathUtils.DEG2RAD)
    const n = new T.Vector3(0, 1, 0).applyQuaternion(tilt)
    const bankLen = 100
    const bankCenter = new T.Vector3(
      0,
      (bankLen / 2) * Math.sin(slopeDeg * T.MathUtils.DEG2RAD),
      shoreZ - (bankLen / 2) * Math.cos(slopeDeg * T.MathUtils.DEG2RAD),
    ).addScaledVector(n, -0.5)
    markTerrainFloor(h.world.createCollider(RAPIER.ColliderDesc.cuboid(100, 0.5, bankLen / 2)
      .setTranslation(bankCenter.x, bankCenter.y, bankCenter.z).setRotation(tilt)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))))
    h.world.step()

    const v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 1.5, 10), 0)
    v.isLocal = false
    try {
      h.step(v, 90)
      v.body.setLinvel({ x: 0, y: 0, z: -spd0 }, true)
      v.input.y = 1
      let hullHits = 0, minClear = Infinity, minSpd: number = spd0, maxG = 0
      let prevV = v.body.linvel()
      for (let i = 0; i < 180; i++) {
        h.step(v)
        if (hasHullHit(h.world, v)) hullHits++
        const p = v.body.translation(), lv = v.body.linvel()
        const dv = Math.hypot(lv.x - prevV.x, lv.y - prevV.y, lv.z - prevV.z) / FIXED_DT / 9.81
        if (dv > maxG) maxG = dv
        prevV = lv
        const surf = Math.max(heightAt(p.x, p.z), mode === 'water-shore' && p.z >= shoreZ ? 0 : -100)
        minClear = Math.min(minClear, p.y - surf)
        if (p.z < shoreZ + 6 && p.z > shoreZ - 25) minSpd = Math.min(minSpd, Math.hypot(lv.x, lv.y, lv.z))
      }
      expect(finite(v)).toBe(true)
      expect(hullHits).toBeLessThanOrEqual(mode === 'water-shore' ? 0 : 2)
      expect(maxG).toBeLessThan(18)
      expect(minClear).toBeGreaterThan(0.15)
      expect(minSpd / spd0).toBeGreaterThan(0.85)
      expect(upOf(v)).toBeGreaterThan(0.85)
    } finally {
      v.dispose(); h.world.free()
    }
  })

  it('keeps held throttle calm over crest hops while arming crisp deliberate mid-air pitch and roll', () => {
    params.set(hoverStunts.def.id, 1)

    const runHop = (cmd: 'held-W' | 'pitch-up' | 'roll-right') => {
      const h = harness()
      const v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 3.2, 0), 0)
      v.isLocal = false
      v.body.setLinvel({ x: 0, y: 5.5, z: -40 }, true)
      let maxPitch = -90, minPitch = 90, maxRoll = 0, minUpLand = 1
      try {
        for (let i = 0; i < 150; i++) {
          if (cmd === 'held-W' && i < 65) v.input.y = 1
          else if (cmd === 'pitch-up' && i >= 2 && i < 57) v.input.y = -1
          else if (cmd === 'roll-right' && i < 55) v.input.x = 1
          else { v.input.y = 0; v.input.x = 0 }
          h.step(v)
          const pd = pitchDeg(v), rd = Math.abs(rollDeg(v))
          if (pd > maxPitch) maxPitch = pd
          if (pd < minPitch) minPitch = pd
          if (rd > maxRoll) maxRoll = rd
          if (i > 60) minUpLand = Math.min(minUpLand, upOf(v))
        }
        expect(finite(v)).toBe(true)
        return { maxPitch, minPitch, maxRoll, minUpLand }
      } finally {
        v.dispose(); h.world.free()
      }
    }

    // Holding W off a crest does not accidentally pitch nose-down into a front-flip.
    const heldW = runHop('held-W')
    expect(heldW.minPitch).toBeGreaterThan(-20)
    expect(heldW.minUpLand).toBeGreaterThan(0.9)

    // Deliberate mid-air S pitches nose-up (preserving #1361 Hovercraft pitch sign) with responsive authority.
    const pitchUp = runHop('pitch-up')
    expect(pitchUp.maxPitch).toBeGreaterThan(10)
    expect(pitchUp.minUpLand).toBeGreaterThan(0.85)

    // Deliberate mid-air roll responds cleanly and catches upright on landing.
    const rollRight = runHop('roll-right')
    expect(rollRight.maxRoll).toBeGreaterThan(18)
    expect(rollRight.minUpLand).toBeGreaterThan(0.85)
  })

  it('catches hard angled touchdowns on a 15-degree bank without harsh hull slaps', () => {
    params.set(hoverStunts.def.id, 1)
    const h = harness(9.81, false)
    const rad = 15 * T.MathUtils.DEG2RAD
    const tilt = new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), rad)
    const n = new T.Vector3(0, 1, 0).applyQuaternion(tilt)
    h.terrain.heightAt = (x, z) => -(x * n.x + z * n.z) / n.y
    h.terrain.normalAt = (_x, _z, out) => out.copy(n)
    markTerrainFloor(h.world.createCollider(RAPIER.ColliderDesc.cuboid(200, 0.5, 200)
      .setRotation(tilt).setTranslation(-n.x / 2, -n.y / 2, -n.z / 2)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))))
    h.world.step()

    const v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 2.5, 0), 0)
    v.isLocal = false
    v.body.setRotation(new T.Quaternion().setFromEuler(new T.Euler(-22 * T.MathUtils.DEG2RAD, 0, -32 * T.MathUtils.DEG2RAD, 'YXZ')), true)
    v.body.setLinvel({ x: 0, y: -13, z: -30 }, true)
    try {
      let hullHits = 0, minUp = 1
      for (let i = 0; i < 180; i++) {
        h.step(v)
        if (hasHullHit(h.world, v)) hullHits++
        minUp = Math.min(minUp, upOf(v))
      }
      expect(finite(v)).toBe(true)
      expect(hullHits).toBeLessThanOrEqual(1)
      expect(minUp).toBeGreaterThan(0.75)
      expect(upOf(v)).toBeGreaterThan(0.92)
    } finally {
      v.dispose(); h.world.free()
    }
  })

  it('adds closing-only impact damping headroom via padForce and disables cleanly at hover.duneCushion = 0', () => {
    // Closing rate (< 0) gets extra dissipative headroom when closingHeadroom > 0; static/opening does not.
    const staticBase = padForce(0.25, 0, 1, 0)
    const staticHead = padForce(0.25, 0, 1, 0.75)
    expect(staticHead).toBe(staticBase)
    const openBase = padForce(0.25, 6, 1, 0)
    const openHead = padForce(0.25, 6, 1, 0.75)
    expect(openHead).toBe(openBase)
    const closeBase = padForce(0.25, -10, 1, 0)
    const closeHead = padForce(0.25, -10, 1, 0.75)
    expect(closeHead).toBeGreaterThan(closeBase)

    params.set(hoverDuneCushion.def.id, 0)
    const h = harness()
    const v = new Hovercraft(h.game, h.terrain, new T.Vector3(0, 2, 0), 0)
    v.isLocal = false
    try {
      h.step(v, 90)
      v.input.y = 1
      h.step(v, 60)
      expect(finite(v)).toBe(true)
      expect(upOf(v)).toBeGreaterThan(0.9)
    } finally {
      v.dispose(); h.world.free()
    }
  })
})
