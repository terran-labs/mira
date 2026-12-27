/**
 * Ride camera at night: useful road reach without foreground white-out (#912).
 *
 * Bugs these catch:
 *   - flat road past ~10 m stays near black from the seat because h/d^2 falloff and
 *     #858's flat 0.35 dim strangle the beam at driving distances (20..45 m);
 *   - recovering far reach brings back #858's foreground white-out under the nose or
 *     on Rey's chest;
 *   - Ride-camera reach, far recovery, or grazing lift leaks into Orbit or remote bots;
 *   - rough-ground grazing lift bleeds light onto backfaces (hills facing away) or
 *     produces non-finite values;
 *   - HeadlightSpot or poolLight shaders fail WGSL/GLSL compilation.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { uniform } from 'three/tsl'
import { LAMP_POSES, type LampPose } from '../../src/vehicles/effects/lamps'
import {
  RIDE_LAMP_OFF,
  rideDistanceEnvelope,
  rideGrazingIncidence,
  rideLamp,
  rideLampDim,
  rideLampFar,
  rideLampGraze,
  rideLampNear,
  rideLampPose,
  rideLampReach,
  rideLampThrow,
  rideLampView,
  rideNearFade,
} from '../../src/vehicles/effects/rideLamp'
import { HeadlightSpot } from '../../src/vehicles/effects/headlightSpot'
import { GroundPools, type PoolSource } from '../../src/vehicles/effects/pools'
import {
  clearActivePoolLight,
  evalPoolGroundRadiance,
  evalPoolLightAt,
  getActivePoolLight,
} from '../../src/vehicles/effects/poolLight'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { useMattePlantLighting } from '../../src/world/terrain/vegBlend'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

const SIX_VEHICLES = ['buggy', 'omega', 'cyber', 'hovercraft', 'jet', 'rey'] as const

const saved = {
  look: rideLamp.value,
  near: rideLampNear.value,
  throw: rideLampThrow.value,
  reach: rideLampReach.value,
  dim: rideLampDim.value,
  far: rideLampFar.value,
  graze: rideLampGraze.value,
}

afterEach(() => {
  rideLamp.value = saved.look
  rideLampNear.value = saved.near
  rideLampThrow.value = saved.throw
  rideLampReach.value = saved.reach
  rideLampDim.value = saved.dim
  rideLampFar.value = saved.far
  rideLampGraze.value = saved.graze
  clearActivePoolLight()
})

/** Flat-ground direct irradiance factor at `g` metres ahead (mirrors HeadlightSpot and GroundPools). */
function flatRoadResponse(
  pose: LampPose,
  g: number,
  near0: number,
  near1: number,
  gain: number,
  farRatio: number,
  graze: number,
): number {
  const h = pose.restHeight
  const d = Math.hypot(g, h)
  if (d >= pose.reach) return 0
  const axis = Math.hypot(pose.landing, h)
  const cos = (g * pose.landing + h * h) / (d * axis)
  const edge = Math.cos(pose.spread)
  const t = Math.min(1, Math.max(0, (cos - edge) / (1 - edge)))
  const spot = t * t * (3 - 2 * t)
  const dr2 = (d * d) / (pose.reach * pose.reach)
  const cut = (1 - dr2 * dr2) * (1 - dr2 * dr2)
  const env = rideDistanceEnvelope(d, near0, near1, farRatio)
  const geomNL = h / d
  const effNL = rideGrazingIncidence(geomNL, d, near1, graze)
  return gain * env * spot * cut * (1 / d) * effNL
}

function peakResponse(
  pose: LampPose,
  near0: number,
  near1: number,
  gain: number,
  farRatio: number,
  graze: number,
): { at: number; peak: number } {
  let at = 0
  let peak = 0
  for (let g = 0.25; g < pose.reach; g += 0.25) {
    const v = flatRoadResponse(pose, g, near0, near1, gain, farRatio, graze)
    if (v > peak) { peak = v; at = g }
  }
  return { at, peak }
}

describe('Ride camera night road reach (#912)', () => {
  it('leaves Orbit camera and remote vehicles bit-for-bit untouched', () => {
    for (const look of [0, 1, 2, 3, 4]) {
      rideLamp.value = look
      expect({ ...rideLampView(false) }).toEqual(RIDE_LAMP_OFF)
    }
    const spot = new HeadlightSpot()
    expect(spot.rideNear.toArray()).toEqual([RIDE_LAMP_OFF.near0, RIDE_LAMP_OFF.near1])
    expect(spot.rideFar.toArray()).toEqual([RIDE_LAMP_OFF.farRatio, RIDE_LAMP_OFF.graze])
    for (const d of [0, 1, 6, 20, 45]) {
      expect(rideDistanceEnvelope(d, RIDE_LAMP_OFF.near0, RIDE_LAMP_OFF.near1, 5)).toBe(1)
      expect(rideGrazingIncidence(0.05, d, RIDE_LAMP_OFF.near1, 0)).toBe(0.05)
    }
    for (const kind of SIX_VEHICLES) {
      expect(rideLampPose(LAMP_POSES[kind], RIDE_LAMP_OFF)).toBe(LAMP_POSES[kind])
    }
  })

  it('never bleeds grazing lift onto backfaces or produces non-finite values', () => {
    for (const geomNL of [-1, -0.3, -1e-6, 0, Number.NaN]) {
      expect(rideGrazingIncidence(geomNL, 25, 6, 1)).toBe(0)
    }
    for (const geomNL of [0.02, 0.05, 0.15, 0.5, 0.9, 1]) {
      const lifted = rideGrazingIncidence(geomNL, 30, 6, 1)
      expect(Number.isFinite(lifted)).toBe(true)
      expect(lifted).toBeGreaterThanOrEqual(geomNL)
      expect(lifted).toBeLessThanOrEqual(1)
    }
    // Near the bumper (<= 3 m), grazing lift stays inactive so foreground stays quiet.
    expect(rideGrazingIncidence(0.3, 3, 6, 1)).toBeCloseTo(0.3, 6)
  })

  it.each(SIX_VEHICLES)('%s: illuminates useful driving road (20..45 m) without returning #858 foreground white-out', (kind) => {
    const pose = LAMP_POSES[kind]
    const view = rideLampView(true)
    const aimed = rideLampPose(pose, view)

    expect(aimed.reach).toBeGreaterThan(pose.reach)
    expect(view.farRatio).toBeGreaterThan(1)
    expect(view.graze).toBeGreaterThan(0)

    const orbit = peakResponse(pose, RIDE_LAMP_OFF.near0, RIDE_LAMP_OFF.near1, 1, 1, 0)
    const ride = peakResponse(aimed, view.near0, view.near1, view.gain, view.farRatio, view.graze)
    // Anti-white-out (#858): peak stays well below Orbit's foreground glare and sits ahead in the road.
    expect(ride.peak).toBeLessThan(orbit.peak * 0.4)
    expect(ride.at).toBeGreaterThan(Math.max(orbit.at + 5, 8))
    // Foreground right under the nose/feet (2.5 m) remains strongly suppressed vs Orbit.
    const orbitNear = flatRoadResponse(pose, 2.5, RIDE_LAMP_OFF.near0, RIDE_LAMP_OFF.near1, 1, 1, 0)
    const rideNear = flatRoadResponse(aimed, 2.5, view.near0, view.near1, view.gain, view.farRatio, view.graze)
    expect(rideNear).toBeLessThan(orbitNear * 0.2)

    // Useful road reach (#912): 20 m and 35 m ahead read far brighter than #858's flat-dim baseline,
    // and 45 m remains visibly lit.
    const oldAimed: LampPose = { ...pose, landing: pose.landing * view.landing, spread: pose.spread * view.spread }
    for (const g of [20, 35]) {
      const old858 = flatRoadResponse(oldAimed, g, view.near0, view.near1, view.gain, 1, 0)
      const now912 = flatRoadResponse(aimed, g, view.near0, view.near1, view.gain, view.farRatio, view.graze)
      expect(now912, `${kind} at ${g} m`).toBeGreaterThan(old858 * 5)
    }
    const at45 = flatRoadResponse(aimed, 45, view.near0, view.near1, view.gain, view.farRatio, view.graze)
    expect(at45, `${kind} at 45 m`).toBeGreaterThan(0)
  })

  it.each(SIX_VEHICLES)('%s: GroundPools and shared poolLight recover far-road illumination without touching remote bots', (kind) => {
    const pose = LAMP_POSES[kind]
    const view = rideLampView(true)
    const aimed = rideLampPose(pose, view)
    const pools = new GroundPools(4)
    try {
      const localObj = new T.Object3D()
      localObj.position.set(0, pose.restHeight - pose.y, 0)
      localObj.updateMatrixWorld(true)
      const localSrc: PoolSource = {
        object: localObj,
        pose: aimed,
        size: 1,
        strength: 0.125 * view.gain,
        near0: view.near0,
        near1: view.near1,
        farRatio: view.farRatio,
        graze: view.graze,
        local: true,
      }
      pools.update([localSrc], new T.Vector3(0, 2, 4), () => 0, (_x, _z, out) => { out.r = 0.08; out.g = 0.12; out.b = 0.06 })
      expect(pools.drawn).toBe(1)

      const state = getActivePoolLight()
      expect(state.farRatio).toBeCloseTo(view.farRatio, 5)
      expect(state.graze).toBeCloseTo(view.graze, 5)

      // Grass/road at 25 m and 35 m ahead receives real light through poolLight and GroundPools twin.
      const s25 = evalPoolLightAt(0, 0.1, pose.z - 25, state)
      const s35 = evalPoolLightAt(0, 0.1, pose.z - 35, state)
      expect(s25.irradiance).toBeGreaterThan(0)
      expect(s35.irradiance).toBeGreaterThan(0)

      const g25 = evalPoolGroundRadiance(0, 0, pose.z - 25, 0, 1, 0, 0.08, 0.12, 0.06, state)
      const g25No912 = evalPoolGroundRadiance(0, 0, pose.z - 25, 0, 1, 0, 0.08, 0.12, 0.06, {
        ...state,
        invReachSq: 1 / (pose.reach * pose.reach),
        farRatio: 1,
        graze: 0,
      })
      expect(g25[1]).toBeGreaterThan(g25No912[1] * 5)

      // Foreground near fade still suppresses 2 m ahead vs 15 m ahead.
      const g2 = evalPoolGroundRadiance(0, 0, pose.z - 2, 0, 1, 0, 0.08, 0.12, 0.06, state)
      const g15 = evalPoolGroundRadiance(0, 0, pose.z - 15, 0, 1, 0, 0.08, 0.12, 0.06, state)
      expect(g2[1]).toBeLessThan(g15[1])

      // Remote bot pool without farRatio/graze stays strictly at its raw strength.
      const botObj = new T.Object3D()
      botObj.position.set(0, pose.restHeight - pose.y, 0)
      botObj.updateMatrixWorld(true)
      pools.update(
        [{ object: botObj, pose, size: 1, strength: 0.125 }],
        new T.Vector3(0, 2, 4),
        () => 0,
        (_x, _z, out) => { out.r = 0.08; out.g = 0.12; out.b = 0.06 },
      )
      const strAttr = pools.mesh.geometry.getAttribute('poolStrength')
      const idxAttr = pools.mesh.geometry.getIndex()!
      const drawCount = pools.mesh.geometry.drawRange.count
      expect(drawCount).toBeGreaterThan(0)
      for (let k = 0; k < drawCount; k++) {
        const s = strAttr.getX(idxAttr.getX(k))
        expect(s).toBeCloseTo(0.125, 5)
      }
      expect(getActivePoolLight().intensity).toBe(0)
    } finally {
      pools.dispose()
    }
  })

  it('compiles HeadlightSpot terrain and poolLight plant shaders cleanly in WGSL and GLSL with zero scope errors', () => {
    const spots: HeadlightSpot[] = []
    for (const x of [-0.6, 0.6]) {
      const spot = new HeadlightSpot(0xfffde0, 100, 90, Math.PI / 6 * 0.65, 1, 1)
      spot.position.set(x, 1.1, -1.8)
      spot.target.position.set(x, 0, -25)
      spot.rideNear.set(0.9, 6)
      spot.rideFar.set(3.5, 1)
      spots.push(spot)
    }
    const terrain = createTerrainMaterial()
    const geom = new T.PlaneGeometry(16, 16, 2, 2)
    geom.rotateX(-Math.PI / 2)
    const count = geom.attributes.position.count
    geom.setAttribute('volcanic', new T.BufferAttribute(new Float32Array(count), 1))
    geom.setAttribute('road', new T.BufferAttribute(new Float32Array(count).fill(100), 1))
    geom.setAttribute('cavity', new T.BufferAttribute(new Float32Array(count), 1))
    const terrainMesh = new T.Mesh(geom, terrain.material)

    const plantMat = new T.MeshStandardNodeMaterial({ color: 0x336622 })
    useMattePlantLighting(plantMat, uniform(0.5))
    const plantMesh = new T.Mesh(new T.PlaneGeometry(1, 1), plantMat)

    try {
      for (const [Builder, lang] of [[T.WGSLNodeBuilder, 'wgsl'], [T.GLSLNodeBuilder, 'glsl']] as const) {
        const tStages = buildStages(terrainMesh, Builder, spots)
        expect(shaderScopeErrors(tStages.vertex, tStages.fragment, lang), `terrain ${lang}`).toEqual([])
        const pStages = buildStages(plantMesh, Builder, [])
        expect(shaderScopeErrors(pStages.vertex, pStages.fragment, lang), `plant ${lang}`).toEqual([])
      }
    } finally {
      terrain.dispose()
      geom.dispose()
      plantMat.dispose()
      plantMesh.geometry.dispose()
    }
  })

  it('keeps rideNearFade strictly continuous and monotonic across near0..near1', () => {
    let prev = -1
    for (let d = 0; d <= 10; d += 0.25) {
      const v = rideNearFade(d, 0.9, 6)
      expect(v).toBeGreaterThanOrEqual(prev)
      prev = v
    }
    expect(rideNearFade(0.5, 0.9, 6)).toBe(0)
    expect(rideNearFade(6.5, 0.9, 6)).toBe(1)
  })

  it('tapers dry-road reach, farRatio, and graze off smoothly under water while keeping #858 anti-white-out intact', () => {
    const dry = { ...rideLampView(true, undefined, 0) }
    const halfWet = { ...rideLampView(true, undefined, 0.5) }
    const wet = { ...rideLampView(true, undefined, 1) }

    expect(dry.reach).toBeGreaterThan(1)
    expect(dry.farRatio).toBeGreaterThan(1)
    expect(dry.graze).toBeGreaterThan(0)

    // Monotonic smooth taper through the waterline.
    expect(halfWet.reach).toBeCloseTo(1 + (dry.reach - 1) * 0.5, 5)
    expect(halfWet.farRatio).toBeCloseTo(1 + (dry.farRatio - 1) * 0.5, 5)
    expect(halfWet.graze).toBeCloseTo(dry.graze * 0.5, 5)

    // Fully submerged: #912 dry-road boost is off so underwaterReachScale/rangeGain never double-stack,
    // while #858's near fade, landing, spread, and dim stay intact.
    expect(wet.reach).toBe(1)
    expect(wet.farRatio).toBe(1)
    expect(wet.graze).toBe(0)
    expect(wet.near0).toBe(dry.near0)
    expect(wet.near1).toBe(dry.near1)
    expect(wet.landing).toBe(dry.landing)
    expect(wet.spread).toBe(dry.spread)
    expect(wet.gain).toBe(dry.gain)
  })

  it.each(SIX_VEHICLES)('%s: underwater GroundPools never step-double past 4 m or double-stack dry farRatio/graze', (kind) => {
    const pose = LAMP_POSES[kind]
    const wetView = { ...rideLampView(true, undefined, 1) }
    const dryView = { ...rideLampView(true, undefined, 0) }
    const wetAimed = rideLampPose(pose, wetView)
    const pools = new GroundPools(4)
    try {
      const obj = new T.Object3D()
      // Vehicle seated on a -4 m seabed under 0 m sea surface (lamps ~3 m deep).
      const bedY = -4
      obj.position.set(0, bedY + pose.restHeight - pose.y, 0)
      obj.updateMatrixWorld(true)
      const baseStrength = 0.125 * wetView.gain
      // Pass raw dry farRatio/graze to also verify GroundPools' own underwater defense-in-depth.
      const src: PoolSource = {
        object: obj,
        pose: wetAimed,
        size: 1,
        strength: baseStrength,
        near0: wetView.near0,
        near1: wetView.near1,
        farRatio: dryView.farRatio,
        graze: dryView.graze,
        local: true,
      }
      pools.update(
        [src],
        new T.Vector3(0, bedY + 1.5, 3),
        () => 0, // water surface at y = 0
        (_x, _z, out) => { out.r = 0.25; out.g = 0.35; out.b = 0.30 },
        4,
        0,
        () => bedY, // seabed at y = -4
      )
      expect(pools.drawn).toBe(1)

      // Active poolLight must have damped underwater farRatio=1 and graze=0.
      const state = getActivePoolLight()
      expect(state.farRatio).toBeCloseTo(1, 5)
      expect(state.graze).toBeCloseTo(0, 5)

      // Verify pool mesh stays at native 4 m terrain pitch (never step-doubled to 8 m) and
      // vertex strength stays bounded <= baseStrength (no 28x farRatio*graze underwater blowout).
      const posAttr = pools.mesh.geometry.getAttribute('position')
      const strAttr = pools.mesh.geometry.getAttribute('poolStrength')
      const idxAttr = pools.mesh.geometry.getIndex()!
      const drawCount = pools.mesh.geometry.drawRange.count
      expect(drawCount).toBeGreaterThan(0)
      let minStep = Infinity
      let maxStrength = 0
      for (let k = 0; k < drawCount; k += 3) {
        const i0 = idxAttr.getX(k), i1 = idxAttr.getX(k + 1), i2 = idxAttr.getX(k + 2)
        const dx = Math.abs(posAttr.getX(i2) - posAttr.getX(i0))
        const dz = Math.abs(posAttr.getZ(i1) - posAttr.getZ(i0))
        if (dx > 1e-3 && dx < minStep) minStep = dx
        if (dz > 1e-3 && dz < minStep) minStep = dz
        maxStrength = Math.max(maxStrength, strAttr.getX(i0), strAttr.getX(i1), strAttr.getX(i2))
      }
      expect(minStep, `${kind} underwater pool pitch`).toBeCloseTo(4, 4)
      expect(maxStrength, `${kind} underwater vertex strength`).toBeLessThanOrEqual(baseStrength + 1e-5)
    } finally {
      pools.dispose()
    }
  })

  it.each(SIX_VEHICLES)('%s: rough hilly night land keeps GroundPools at native 4 m pitch and avoids crest graze spikes', (kind) => {
    const pose = LAMP_POSES[kind]
    const view = { ...rideLampView(true, undefined, 0) }
    const aimed = rideLampPose(pose, view)
    const pools = new GroundPools(4)
    try {
      // Rolling hills with 4 m amplitude crests along the beam.
      const hillAt = (x: number, z: number) => 2.2 * Math.sin(z * 0.14) + 1.4 * Math.cos(x * 0.11)
      const obj = new T.Object3D()
      obj.position.set(0, hillAt(0, 0) + pose.restHeight - pose.y, 0)
      obj.updateMatrixWorld(true)
      const baseStrength = 0.125 * view.gain
      pools.update(
        [{
          object: obj,
          pose: aimed,
          size: 1,
          strength: baseStrength,
          near0: view.near0,
          near1: view.near1,
          farRatio: view.farRatio,
          graze: view.graze,
          local: true,
        }],
        new T.Vector3(0, hillAt(0, 0) + 2, 4),
        hillAt,
        (_x, _z, out) => { out.r = 0.08; out.g = 0.12; out.b = 0.06 },
        4,
        0,
        hillAt,
      )
      expect(pools.drawn).toBe(1)
      const posAttr = pools.mesh.geometry.getAttribute('position')
      const idxAttr = pools.mesh.geometry.getIndex()!
      const drawCount = pools.mesh.geometry.drawRange.count
      let minStep = Infinity
      for (let k = 0; k < drawCount; k += 3) {
        const i0 = idxAttr.getX(k), i1 = idxAttr.getX(k + 1), i2 = idxAttr.getX(k + 2)
        const dx = Math.abs(posAttr.getX(i2) - posAttr.getX(i0))
        const dz = Math.abs(posAttr.getZ(i1) - posAttr.getZ(i0))
        if (dx > 1e-3 && dx < minStep) minStep = dx
        if (dz > 1e-3 && dz < minStep) minStep = dz
      }
      // Never step-doubles past 4 m on rough hills (stays at native 4 m or refines to 2 m when curved).
      expect(minStep, `${kind} hilly land pool pitch`).toBeLessThanOrEqual(4 + 1e-4)
      expect(minStep, `${kind} hilly land pool pitch`).toBeGreaterThanOrEqual(2 - 1e-4)
    } finally {
      pools.dispose()
    }
  })

  it('refines local GroundPools to 2 m pitch on steep #1352 curved slopes while staying at 4 m on flat roads', () => {
    const pose = LAMP_POSES.buggy
    const view = { ...rideLampView(true, undefined, 0) }
    const aimed = rideLampPose(pose, view)
    const pools = new GroundPools(4)
    try {
      // Synthetic steep terrain with +0.8 m sub-cell bicubic bulge at 2 m midpoints inside 4 m cells
      // (mimicking #1352 Phase 2 BICUBIC_STEEP_CLAMP on steep Tropic slopes).
      const curvedSteepAt = (x: number, z: number) => {
        const base = Math.max(0, -(z + 10) * 1.1)
        const fx = ((x % 4) + 4) % 4 / 4
        const fz = ((z % 4) + 4) % 4 / 4
        const bulge = 0.8 * Math.sin(fx * Math.PI) * Math.sin(fz * Math.PI)
        return base + bulge
      }
      const obj = new T.Object3D()
      obj.position.set(0, curvedSteepAt(0, 0) + pose.restHeight - pose.y, 0)
      obj.updateMatrixWorld(true)
      const src: PoolSource = {
        object: obj,
        pose: aimed,
        size: 1,
        strength: 0.125 * view.gain,
        near0: view.near0,
        near1: view.near1,
        farRatio: view.farRatio,
        graze: view.graze,
        local: true,
      }
      pools.update([src], new T.Vector3(0, 2, 4), curvedSteepAt, (_x, _z, out) => { out.r = 0.08; out.g = 0.12; out.b = 0.06 }, 4, 0, curvedSteepAt)
      expect(pools.drawn).toBe(1)
      const posAttr = pools.mesh.geometry.getAttribute('position')
      const idxAttr = pools.mesh.geometry.getIndex()!
      const drawCount = pools.mesh.geometry.drawRange.count
      let minStep = Infinity
      let maxLift = 0
      for (let k = 0; k < drawCount; k += 3) {
        const i0 = idxAttr.getX(k), i1 = idxAttr.getX(k + 1), i2 = idxAttr.getX(k + 2)
        const dx = Math.abs(posAttr.getX(i2) - posAttr.getX(i0))
        const dz = Math.abs(posAttr.getZ(i1) - posAttr.getZ(i0))
        if (dx > 1e-3 && dx < minStep) minStep = dx
        if (dz > 1e-3 && dz < minStep) minStep = dz
        const lift0 = posAttr.getY(i0) - curvedSteepAt(posAttr.getX(i0), posAttr.getZ(i0))
        if (lift0 > maxLift) maxLift = lift0
      }
      expect(minStep).toBeCloseTo(2, 4)
      // Minimal vertical lift on steep 2 m patches prevents silhouette overhang double-draw (#912).
      expect(maxLift).toBeLessThanOrEqual(0.01)

      // On flat ground with zero sub-cell sag, pitch stays at lean 4 m with standard 0.06 m lift.
      obj.position.set(0, pose.restHeight - pose.y, 0)
      obj.updateMatrixWorld(true)
      pools.update([src], new T.Vector3(0, 2, 4), () => 0, (_x, _z, out) => { out.r = 0.08; out.g = 0.12; out.b = 0.06 }, 4, 0, () => 0)
      const drawFlat = pools.mesh.geometry.drawRange.count
      let flatStep = Infinity
      let flatLift = 0
      for (let k = 0; k < drawFlat; k += 3) {
        const i0 = idxAttr.getX(k), i1 = idxAttr.getX(k + 1), i2 = idxAttr.getX(k + 2)
        const dx = Math.abs(posAttr.getX(i2) - posAttr.getX(i0))
        const dz = Math.abs(posAttr.getZ(i1) - posAttr.getZ(i0))
        if (dx > 1e-3 && dx < flatStep) flatStep = dx
        if (dz > 1e-3 && dz < flatStep) flatStep = dz
        const lift0 = posAttr.getY(i0)
        if (lift0 > flatLift) flatLift = lift0
      }
      expect(flatStep).toBeCloseTo(4, 4)
      expect(flatLift).toBeCloseTo(0.06, 4)
    } finally {
      pools.dispose()
    }
  })

  it('splits shoreline GroundPools by exact signed water depth (poolWaterDelta) and keeps dry-air far-shore submerged beds free of dry grazing boost', () => {
    const pose = LAMP_POSES.buggy
    const view = { ...rideLampView(true, undefined, 0) }
    const aimed = rideLampPose(pose, view)
    const pools = new GroundPools(2)
    try {
      // Shore running along z = -40: dry pad/beach near the car (z >= -12), water channel (-40 < z < -12),
      // rising far island shore for z <= -40 with water level at y = 0.
      const groundAt = (_x: number, z: number) => {
        if (z > -12) return 1.5
        if (z < -40) return (-40 - z) * 0.4
        return -1.5
      }
      const waterTopAt = (x: number, z: number) => Math.max(groundAt(x, z), 0)
      const obj = new T.Object3D()
      obj.position.set(0, groundAt(0, 0) + pose.restHeight - pose.y, 0)
      obj.updateMatrixWorld(true)
      const src: PoolSource = {
        object: obj,
        pose: aimed,
        size: 1,
        strength: 0.125 * view.gain,
        near0: view.near0,
        near1: view.near1,
        farRatio: view.farRatio,
        graze: view.graze,
        local: true,
      }
      pools.update([src], new T.Vector3(0, 3, 4), waterTopAt, (_x, _z, out) => { out.r = 0.2; out.g = 0.2; out.b = 0.2 }, 4, 0, groundAt)
      expect(pools.drawn).toBe(1)

      const posAttr = pools.mesh.geometry.getAttribute('position')
      const slopeAttr = pools.mesh.geometry.getAttribute('poolSlope')
      const beneathAttr = pools.mesh.geometry.getAttribute('poolBeneath')
      const deltaAttr = pools.mesh.geometry.getAttribute('poolWaterDelta')
      const strAttr = pools.mesh.geometry.getAttribute('poolStrength')
      const idxAttr = pools.mesh.geometry.getIndex()!
      const drawCount = pools.mesh.geometry.drawRange.count
      let shoreDryCount = 0, wetCount = 0, farShoreWetCount = 0
      const seen = new Set<number>()
      for (let k = 0; k < drawCount; k++) {
        const i = idxAttr.getX(k)
        if (seen.has(i)) continue
        seen.add(i)
        const x = posAttr.getX(i), z = posAttr.getZ(i)
        const g = groundAt(x, z)
        const beneath = beneathAttr.getX(i)
        const delta = deltaAttr.getX(i)
        const wetScale = slopeAttr.getZ(i)
        if (g < -0.01) {
          wetCount++
          expect(beneath).toBe(1)
          // Submerged vertex carries exact positive water depth (waterY - groundY = 0 - g).
          expect(delta).toBeCloseTo(-g, 3)
          // Vertex poolStrength preserves full dry farRatio (no dry-side dip above the waterline),
          // while per-fragment attenuation poolStrength * min(poolSlope.z, 1) damps submerged
          // fragments back to 1x plain strength (<= 0.125 * view.gain) with zero dry grazing boost.
          expect(wetScale).toBeGreaterThan(0)
          expect(wetScale).toBeLessThanOrEqual(1 + 1e-5)
          expect(strAttr.getX(i) * Math.min(wetScale, 1)).toBeLessThanOrEqual(0.125 * view.gain + 1e-4)
          if (Math.abs(z - -40) < 0.1) {
            farShoreWetCount++
            // 1-ring horizontal shoreline vertex (z = -40 is submerged at -1.5 m, directly touching
            // dry far-shore z < -40) keeps full boosted dry farRatio (>= 2x plain) so dry sand never dips.
            expect(strAttr.getX(i)).toBeGreaterThanOrEqual(0.125 * view.gain * 2.0)
          } else if (Math.abs(z - -28) < 0.1) {
            // Deep water vertex not touching dry land bakes directly to 1x plain strength (poolSlope.z = 1).
            expect(wetScale).toBeCloseTo(1, 5)
            expect(strAttr.getX(i)).toBeLessThanOrEqual(0.125 * view.gain + 1e-4)
          }
        } else {
          expect(beneath).toBe(0)
          expect(delta).toBeLessThan(0)
          if (Math.abs(z - -40) <= 4.1 || Math.abs(z - -12) <= 4.1) {
            // Dry vertex adjacent to a submerged vertex carries exact negative depth (-g), not -100,
            // so linear interpolation crosses 0 at the exact sub-pixel waterline.
            if (delta > -50) {
              shoreDryCount++
              expect(delta).toBeCloseTo(Math.min(-0.001, -g), 3)
            }
          }
        }
      }
      expect(wetCount).toBeGreaterThan(0)
      expect(farShoreWetCount).toBeGreaterThan(0)
      expect(shoreDryCount).toBeGreaterThan(0)

      // Pool material with per-fragment vWaterDelta compiles cleanly in WGSL and GLSL.
      for (const [Builder, lang] of [[T.WGSLNodeBuilder, 'wgsl'], [T.GLSLNodeBuilder, 'glsl']] as const) {
        const stages = buildStages(pools.mesh, Builder, [])
        expect(shaderScopeErrors(stages.vertex, stages.fragment, lang), `pools ${lang}`).toEqual([])
      }
    } finally {
      pools.dispose()
    }
  })

  it('keeps dry canyon rock vertices beside an elevated sloping river strictly dry (no -0.001 clamp or mid-rock light cut)', () => {
    const pose = LAMP_POSES.buggy
    const view = { ...rideLampView(true, undefined, 0) }
    const aimed = rideLampPose(pose, view)
    const pools = new GroundPools(2)
    try {
      // Steep rock wall on x <= 2 rising up to y = 195 m, beside an elevated sloping Alpine river
      // channel at x > 2 whose surface sits up to 5 m higher than adjacent dry rock vertices.
      const groundAt = (x: number, z: number) => 170 + Math.max(0, -(z + 10) * 0.9) + Math.max(0, 2 - x) * 1.2
      const waterTopAt = (x: number, z: number) => {
        const g = groundAt(x, z)
        // River channel occupies x in [4, 14] with a sloping elevated water surface above dry bank at x = 2.
        if (x >= 4 && x <= 14 && z <= -12 && z >= -44) return g + 5.0
        return g
      }
      const obj = new T.Object3D()
      obj.position.set(0, groundAt(0, 0) + pose.restHeight - pose.y, 0)
      obj.updateMatrixWorld(true)
      const src: PoolSource = {
        object: obj,
        pose: aimed,
        size: 1,
        strength: 0.125 * view.gain,
        near0: view.near0,
        near1: view.near1,
        farRatio: view.farRatio,
        graze: view.graze,
        local: true,
      }
      pools.update([src], new T.Vector3(0, groundAt(0, 0) + 2, 4), waterTopAt, (_x, _z, out) => { out.r = 0.2; out.g = 0.2; out.b = 0.2 }, 4, 0, groundAt)
      expect(pools.drawn).toBe(1)

      const posAttr = pools.mesh.geometry.getAttribute('position')
      const slopeAttr = pools.mesh.geometry.getAttribute('poolSlope')
      const strAttr = pools.mesh.geometry.getAttribute('poolStrength')
      const beneathAttr = pools.mesh.geometry.getAttribute('poolBeneath')
      const deltaAttr = pools.mesh.geometry.getAttribute('poolWaterDelta')
      const idxAttr = pools.mesh.geometry.getIndex()!
      const drawCount = pools.mesh.geometry.drawRange.count
      let adjacentDryRockCount = 0, elevatedRiverCount = 0
      const seen = new Set<number>()
      for (let k = 0; k < drawCount; k++) {
        const i = idxAttr.getX(k)
        if (seen.has(i)) continue
        seen.add(i)
        const x = posAttr.getX(i), z = posAttr.getZ(i)
        const beneath = beneathAttr.getX(i)
        const delta = deltaAttr.getX(i)
        if (beneath < 0.5 && x < 4 && x >= 0 && z <= -12 && z >= -44) {
          // Dry bank vertices touching the elevated river must stay strictly negative (<= -0.5),
          // never pinned to -0.001 where under/wetAtten would cut a straight line across the rock.
          if (delta > -50) {
            adjacentDryRockCount++
            expect(delta, `dry rock bank at (${x}, ${z})`).toBeLessThanOrEqual(-0.5)
          }
        } else if (beneath > 0.5 && x >= 4 && x <= 14 && z <= -12 && z >= -44) {
          // Elevated river vertices bordering lower dry rock bake directly to 1x plain strength
          // (poolSlope.z = 1) so no fragment-shader wetAtten cliff forms on the exposed rock wall.
          elevatedRiverCount++
          expect(slopeAttr.getZ(i), `elevated river wetAtten at (${x}, ${z})`).toBeCloseTo(1, 5)
          expect(strAttr.getX(i), `elevated river plain strength at (${x}, ${z})`).toBeLessThanOrEqual(0.125 * view.gain + 1e-4)
        }
      }
      expect(adjacentDryRockCount).toBeGreaterThan(0)
      expect(elevatedRiverCount).toBeGreaterThan(0)
    } finally {
      pools.dispose()
    }
  })

  it('tints rock and grass per vertex inside the cone so turning 2 deg off grass never dims or yellows a rock wall (#912)', () => {
    const pose = LAMP_POSES.buggy
    const view = { ...rideLampView(true, undefined, 0) }
    const aimed = rideLampPose(pose, view)
    const pools = new GroundPools(2)
    try {
      // Flat grass apron in front of the car (z > -14) meeting a rising rock wall at z <= -14.
      // A small narrow patch of dark grass sits right at the 8 m probe (x in [-1.2, 1.2], z in [-11, -5])
      // so turning yaw by 0.04 rad (~2.3 deg) moves the 8 m probe onto or off grass while the rock wall
      // ahead stays rock.
      const groundAt = (_x: number, z: number) => (z <= -14 ? (-14 - z) * 0.85 : 0)
      const rockColor = { r: 0.42, g: 0.42, b: 0.44 }
      const grassColor = { r: 0.09, g: 0.14, b: 0.05 }
      const tintAt = (x: number, z: number, out: { r: number; g: number; b: number }) => {
        const isRock = z <= -14 || (z > -14 && Math.abs(x) > 1.2)
        const c = isRock ? rockColor : grassColor
        out.r = c.r; out.g = c.g; out.b = c.b
      }
      const obj = new T.Object3D()
      const sampleRockAndGrass = (yaw: number) => {
        obj.position.set(0, pose.restHeight - pose.y, 0)
        obj.rotation.set(0, yaw, 0)
        obj.updateMatrixWorld(true)
        const src: PoolSource = {
          object: obj, pose: aimed, size: 1, strength: 0.125 * view.gain,
          near0: view.near0, near1: view.near1, farRatio: view.farRatio, graze: view.graze, local: true,
        }
        pools.update([src], new T.Vector3(0, 2, 4), groundAt, tintAt, 4, 0, groundAt)
        const posAttr = pools.mesh.geometry.getAttribute('position')
        const tintAttr = pools.mesh.geometry.getAttribute('poolTint')
        const idxAttr = pools.mesh.geometry.getIndex()!
        let rockVerts = 0, grassVerts = 0
        let minRockB = Infinity, maxRockR = 0, maxGrassB = 0
        const seen = new Set<number>()
        for (let k = 0; k < pools.mesh.geometry.drawRange.count; k++) {
          const i = idxAttr.getX(k)
          if (seen.has(i)) continue
          seen.add(i)
          const x = posAttr.getX(i), z = posAttr.getZ(i)
          if (Math.abs(x) <= 6 && z <= -16 && z >= -28) {
            rockVerts++
            minRockB = Math.min(minRockB, tintAttr.getZ(i))
            maxRockR = Math.max(maxRockR, tintAttr.getX(i))
          } else if (Math.abs(x) <= 1.0 && z <= -6 && z >= -10) {
            grassVerts++
            maxGrassB = Math.max(maxGrassB, tintAttr.getZ(i))
          }
        }
        return { rockVerts, grassVerts, minRockB, maxRockR, maxGrassB }
      }

      // yaw = 0 puts the 8 m probe squarely on dark grass; yaw = 0.25 puts it on rock.
      const onGrassProbe = sampleRockAndGrass(0)
      const onRockProbe = sampleRockAndGrass(0.25)
      expect(onGrassProbe.rockVerts).toBeGreaterThan(0)
      expect(onGrassProbe.grassVerts).toBeGreaterThan(0)
      // Rock wall stays neutral bright rock (blue ~0.44) even when the 8 m probe lands on dark grass!
      expect(onGrassProbe.minRockB).toBeGreaterThan(0.35)
      expect(onGrassProbe.minRockB).toBeCloseTo(onRockProbe.minRockB, 3)
      // Foreground grass vertex simultaneously keeps its dark grass tint (low blue channel).
      expect(onGrassProbe.maxGrassB).toBeLessThan(0.2)
    } finally {
      pools.dispose()
    }
  })
})
