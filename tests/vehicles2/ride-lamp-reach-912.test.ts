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
})
