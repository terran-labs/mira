/**
 * The surface of the wind-cut Mars rocks (#830): matte, warm-dark basalt with rust dust lying where
 * the wind leaves it, and a foot that belongs to the ground it stands on.
 *
 * Every rock carries its ground as a tilt and a bend fitted under its own rim, and how much ice covers
 * that ground, from the same rule the ground is drawn by (`snowCover.ts`). From those two:
 *  - stone darkens where it meets the ground, so a rock reads as standing there even with the sun
 *    high behind the camera, when no cast shadow falls toward the player;
 *  - sand drifts up the lee side only, and the windward foot stays scoured;
 *  - on ice, rime takes the place of most dust: in the lee, along the foot and on level tops.
 * Lee and windward follow `MARS_WIND`, the wind that shaped the ripples round the rocks.
 *
 * Cost over the first look's surface: one more noise sample within 14 m of the camera and a second
 * within 6 m, less the reflection sample matte stone does without. No texture.
 */
import type * as THREE from 'three/webgpu'
import {
  Fn, If, attribute, cameraPosition, color, exp, float, max, mix, modelWorldMatrix, normalView, normalWorld, positionView,
  positionWorld, smoothstep, vec2, vec3, vec4,
} from 'three/tsl'
import { fastNoise3 } from '../../core/shaderF16'
import { skipInNormalsPrePass } from '../../core/prePassSkip'
import { terrainSnowHeight } from './alpineIce'
import type { TerrainData } from './generate'
import { MARS_COLORS, MARS_CROSS, MARS_DUST_ROUGHNESS, MARS_WIND } from './marsRegolith'
import { drawPickedForm, pickedWear } from './marsRockForms'
import type { MarsRock } from './marsRockLayout'
import type { HeightSampler } from './sampler'
import { type TerrainSnowQuery, evalTerrainSnowCover } from './snowCover'
import { cachedCavity, sampleCavity } from './cavity'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Metres from the camera within which 4 cm grain, and then 1.5 cm pitting, are worked out. */
const GRAIN_REACH = 14, PIT_REACH = 6
const RIM = 12
const RIM_COS = Float64Array.from({ length: RIM }, (_, i) => Math.cos(i / RIM * Math.PI * 2))
const RIM_SIN = Float64Array.from({ length: RIM }, (_, i) => Math.sin(i / RIM * Math.PI * 2))

export interface MarsRockGround {
  /** Mean ground height round the rock's rim, metres. */
  y: number
  /** Rise of the ground per metre along x and z. */
  gx: number
  gz: number
  /** How the ground bends, for gullies and crests: the shares of x² - z² and of 2xz, per metre. */
  bx: number
  bz: number
  /** Ice cover of the ground there, 0 to 1. */
  ice: number
}

/** Reads the ground each rock stands on: the tilt and bend that best fit its rim, and the ice over it. */
export function marsRockGround(data: TerrainData, sampler: HeightSampler, blendWidth: number, useF16: boolean): (r: MarsRock) => MarsRockGround {
  const normal = { x: 0, y: 1, z: 0 }
  const q: TerrainSnowQuery = {
    x: 0, y: 0, z: 0, seamShiftX: 0, seamShiftZ: 0, nx: 0, ny: 1, nz: 0,
    look: data.settings.look, snowHeight: terrainSnowHeight(data), summit: data.layout.summitHeight, zoneTop: 0,
    alpineAscent: false, alpineRelief: 0, alpineRev: 0, blendWidth, cavity: 0, roadDist: 1e6, useF16,
    zoneSnowOn: 0, zoneSnowLine: 0, zoneSnowSoftness: 0, zoneSnowAspect: 0, zoneSnowHold: 0, zoneWindScour: 0,
  }
  const rim = new Float64Array(RIM)
  const field = cachedCavity(data)
  // On a piecewise-linear terrain grid, a small stone (such as Rift's road-cut talus fragments)
  // can straddle a single triangle edge. Fitting quadratic curvature on that sub-cell rim divides
  // the edge kink by reach², producing O(1 / reach) bend overshoot (#2183). Keep height and tilt
  // on the stone's own rim, and measure curvature at grid scale.
  const minBendReach = (data.cell > 0 ? data.cell : 4) * 0.375
  return r => {
    // Evenly spaced rim points and equal weights: the least squares fit needs no matrix.
    let y = 0, gx = 0, gz = 0, bx = 0, bz = 0, ice = 0
    const reach = Math.max(r.radius * 0.9, 0.05)
    const bendReach = Math.max(reach, minBendReach)
    const sameRing = bendReach === reach
    for (let i = 0; i < RIM; i++) {
      const c = RIM_COS[i], s = RIM_SIN[i]
      const x = r.x + c * reach, z = r.z + s * reach, h = sampler.heightAndNormalAt(x, z, normal)
      rim[i] = h
      y += h / RIM
      gx += h * c * 2 / (RIM * reach)
      gz += h * s * 2 / (RIM * reach)
      if (sameRing) {
        bx += h * (c * c - s * s) * 2 / (RIM * reach * reach)
        bz += h * 2 * c * s * 2 / (RIM * reach * reach)
      }
      if (i % 3) continue
      q.x = x; q.y = h; q.z = z
      q.nx = normal.x; q.ny = normal.y; q.nz = normal.z
      q.cavity = sampleCavity(field, data.size, data.cell, x, z)
      ice += evalTerrainSnowCover(q) / (RIM / 3)
    }
    if (!sameRing) {
      const inv = 2 / (RIM * bendReach * bendReach)
      for (let i = 0; i < RIM; i++) {
        const c = RIM_COS[i], s = RIM_SIN[i]
        const h = sampler.heightAt(r.x + c * bendReach, r.z + s * bendReach)
        bx += h * (c * c - s * s) * inv
        bz += h * 2 * c * s * inv
      }
    }
    // A few rocks stand on cliff folds that no such shape fits. Their ground goes down until it clears
    // the real one, so the foot's shading may be missing there but never climbs the stone.
    let over = 0
    for (let i = 0; i < RIM; i++) {
      const x = RIM_COS[i] * reach, z = RIM_SIN[i] * reach
      over = Math.max(over, y + gx * x + gz * z + bx * (x * x - z * z) + bz * 2 * x * z - rim[i])
    }
    return { y: y - Math.max(over - 0.2, 0), gx, gz, bx, bz, ice }
  }
}

// The ice fraction is nonnegative. Reserve its sign for dry fragments
// from a cut wall and strip the tag before dust, rime or drift reads it.
export function packRockIce(ice: number, fallen: boolean): number {
  return fallen ? -1 : ice
}

function unpackRockIce(packed: N) {
  return { ice: packed.max(0), fallen: packed.lessThan(0).toFloat() }
}

/** Gives `mat` the wind-cut surface. Its meshes come from `pairForms`, with the instanced `marsGround` and `marsBend`. */
export function dressWindRock(mat: THREE.MeshStandardNodeMaterial): void {
  mat.metalness = 0
  const p = positionWorld as N, up = (normalWorld as N).y
  const dist = p.sub(cameraPosition).length().toVarying('vMarsRockDist')
  const wear = pickedWear(), ground = attribute('marsGround', 'vec4') as N, bend = attribute('marsBend', 'vec3') as N

  const share = (n: N) => n.mul(0.5).add(0.5)
  const broad = share(fastNoise3(p.mul(0.85))).toVar()
  const along = p.x.mul(MARS_WIND[0]).add(p.z.mul(MARS_WIND[1])), across = p.x.mul(MARS_CROSS[0]).add(p.z.mul(MARS_CROSS[1]))
  // Grooves the wind cuts: a hand wide, half a metre long, running with the wind.
  const flute = Fn(() => {
    const out = float(0.5).toVar()
    If(dist.lessThan(75), () => {
      const n = share(fastNoise3(vec3(along.mul(1.7), p.y.mul(6.8), across.mul(6.8)).add(7.3)))
      out.assign(mix(n, float(0.5), smoothstep(35, 75, dist)))
    })
    return out
  })().toVar()
  const strata = share(fastNoise3(vec3(p.x.mul(0.55), p.y.mul(2.8), p.z.mul(0.55)).add(13.7))).toVar()
  const grain = Fn(() => {
    const out = float(0.5).toVar()
    If(dist.lessThan(GRAIN_REACH), () => {
      out.assign(mix(share(fastNoise3(p.mul(24).add(3.1))), float(0.5), smoothstep(GRAIN_REACH * 0.5, GRAIN_REACH, dist)))
    })
    return out
  })().toVar()
  const pit = Fn(() => {
    const out = float(0).toVar()
    If(dist.lessThan(PIT_REACH), () => {
      out.assign(smoothstep(0.18, 0.5, fastNoise3(p.mul(62).add(broad.mul(5)))).mul(float(1).sub(smoothstep(PIT_REACH * 0.5, PIT_REACH, dist))))
    })
    return out
  })().toVar()

  // Height above the ground, and how far the face turns out of the wind (1 full lee, -1 full windward).
  const local = p.sub((modelWorldMatrix as N).mul(vec4(0, 0, 0, 1)).xyz)
  const under = ground.x.add(ground.y.mul(local.x)).add(ground.z.mul(local.z))
    .add(bend.x.mul(local.x.mul(local.x).sub(local.z.mul(local.z)))).add(bend.y.mul(local.x).mul(local.z).mul(2))
  const clear = max(local.y.sub(under).toVarying('vMarsRockClear'), 0).toVar()
  const { ice, fallen } = unpackRockIce(ground.w)
  const lee = (normalWorld as N).x.mul(MARS_WIND[0]).add((normalWorld as N).z.mul(MARS_WIND[1])).toVar()
  const ragged = flute.sub(0.5).mul(0.5).add(broad.sub(0.5).mul(0.5)).add(grain.sub(0.5).mul(0.22)).toVar()

  const basalt = mix(color(0x40291d), color(0x715040), broad.mul(0.42).add(flute.mul(0.26)).add(grain.mul(0.32)))
  const band = smoothstep(0.52, 0.88, strata)
  const iron = color(MARS_COLORS.hematiteBed)
  const sandstone = mix(iron, color(MARS_COLORS.dustMantle), broad.mul(0.31).add(0.23))
  const banded = mix(mix(basalt, iron, band.mul(0.3)), mix(sandstone, iron, band.mul(0.54)), fallen)
  // Pits and the troughs of the flutes see less sky.
  const stone = banded.mul(float(1).sub(pit.mul(0.45))).mul(smoothstep(0.1, 0.62, flute).mul(0.3).add(0.7))

  // Dust lies on anything level enough to hold it and stops short where the wind cuts.
  const settle = up.sub(wear.mul(0.62)).add(lee.mul(0.14)).add(ragged.mul(0.55)).toVar()
  const dust = smoothstep(0.28, 0.57, settle).mul(ice.mul(-0.84).add(1)).toVar()
  const rust = mix(color(0x8a4526), color(MARS_COLORS.dustMantle), broad.mul(0.5).add(grain.mul(0.3)))
  const drift = float(1).sub(smoothstep(0, 0.07, clear.sub(max(lee.add(0.15), 0).mul(0.34)).sub(ragged.mul(0.2)).add(0.05)))
    .mul(smoothstep(-0.1, 0.3, lee)).toVar()

  const top = smoothstep(0.62, 0.8, settle.add(broad.sub(0.5).mul(0.4))).mul(0.85)
  // Rime banks against the foot in the lee, and only on faces it can lie on: steep stone stays bare.
  const foot = float(1).sub(smoothstep(0, 0.09, clear.sub(max(lee, 0).mul(0.17)).sub(ragged.mul(0.24)).sub(0.02)))
    .mul(smoothstep(0.38, 0.66, up.add(ragged.mul(0.3))))
  const rime = max(top, foot).mul(smoothstep(0.25, 0.6, ice)).toVar()

  // Dark where stone meets ground, least where a drift fills the corner.
  const contact = exp(clear.mul(-5.5)).mul(0.62).mul(float(1).sub(smoothstep(-0.1, 0.6, lee).mul(0.45)))
  const bare = mix(stone, rust, dust.mul(0.9)).mul(float(1).sub(contact))
  const sanded = mix(bare, color(0x8a431d), drift.mul(float(1).sub(ice)))
  const col = mix(sanded, mix(color(0xb9aeb0), color(0xe2dad6), broad.mul(0.5).add(grain.mul(0.5))), rime)

  // Scoured crests take a little polish; nothing here is wet.
  const matte = mix(float(0.88).sub(wear.mul(0.05)), float(MARS_DUST_ROUGHNESS), max(max(dust, drift), rime))

  const height = Fn(() => {
    const h = float(0).toVar()
    If(dist.lessThan(60), () => {
      const cover = float(1).sub(max(dust, rime).mul(0.65))
      h.assign(flute.sub(0.5).mul(0.085).add(strata.sub(0.5).mul(0.05)).add(grain.sub(0.5).mul(0.016)).sub(pit.mul(0.006)).mul(cover)
        .add(broad.sub(0.5).mul(0.04)).add(dust.mul(0.006)).mul(float(1).sub(smoothstep(20, 60, dist))))
    })
    return h
  })().toVar()
  const slope = vec2(height.dFdx(), height.dFdy()).toVar()
  const sx = (positionView as N).dFdx().toVar(), sy = (positionView as N).dFdy().toVar(), view = (normalView as N).toVar()
  const bumped = Fn(() => {
    const out = vec3(view).toVar()
    If(slope.x.abs().add(slope.y.abs()).greaterThan(1e-6), () => {
      const r1 = sy.cross(view).toVar(), r2 = view.cross(sx), det = sx.dot(r1).toVar()
      out.assign(det.abs().mul(view).sub(det.sign().mul(r1.mul(slope.x).add(r2.mul(slope.y)))).normalize())
    })
    return out
  })()

  mat.colorNode = skipInNormalsPrePass(col, vec3(0.5))
  // Low and undercut faces look at the ground, not the sky. Without this the blue sky light swamps
  // stone this dark.
  const open = smoothstep(-0.25, 0.6, up).mul(0.6).add(0.4).mul(float(1).sub(contact.mul(0.5)))
  mat.aoNode = skipInNormalsPrePass(open, float(1))
  mat.roughnessNode = skipInNormalsPrePass(matte.clamp(0.5, 0.96), float(1))
  mat.normalNode = bumped as N
  drawPickedForm(mat)
}
