/**
 * Bufferless `@builtin(instance_index)` / TSL wind-transport sand gusts for Desert and Mars (#1430).
 *
 * Complements Glacial/Alpine `Spindrift.ts` (never duplicates snow streams) and Mars `DustDevils.ts`:
 *  - Zero CPU per-particle updates and zero per-frame JS vertex-buffer uploads.
 *  - One static 4-vertex / 6-index unit quad geometry (`StaticDrawUsage`, 1 vertex buffer slot)
 *    instanced via `instanceCount` (`0` off, `480` light, `1280` full); every particle's position,
 *    wind-aligned saltation hop, gust front surge, and grain/veil shape is reconstructed purely on
 *    the GPU from `instanceIndex`.
 *  - Zero fragment textures and zero fragment samplers; vertex-stage terrain hugging reads a
 *    lazily baked `256x256` `R32F` world heightfield (`textureLoad`, zero samplers) allocated ONLY
 *    when Desert or Mars is active with `weather.sandGusts > 0` (`0 B` VRAM on all other biomes
 *    and on Mobile Minimal..Medium).
 *  - Integrated with Mira's live wind (`prevailingWindHeading` / `prevailingWindStrength`), shared
 *    atmosphere fog (`material.fog = true`), round-planet curvature (`applyCurve`), and water
 *    transparency draw order (`registerAcrossWater(mesh, 'above')`, `#736`).
 */
import * as T from 'three/webgpu'
import {
  Fn, cameraPosition, cameraWorldMatrix, clamp, float, floor, fract, instanceIndex, int, ivec2,
  max, mix, positionGeometry, pow, renderGroup, select, sin, smoothstep, texture, uniform,
  uv, varying, vec3, vec4,
} from 'three/tsl'
import { sandGusts } from '../../../shared/params'
import { flashSwitches } from '../../core/flashSwitches'
import type { Game, System } from '../../core/Game'
import { retire } from '../../core/retire'
import { deferTextureDispose, stampSwappableTexture } from '../../core/textureLifecycle'
import type { Environment } from '../Environment'
import type { Terrain } from '../Terrain'
import { applyCurve } from '../curve'
import { seaLevel } from '../seaLevel'
import { LOOK_DESERT_SAND } from '../terrain/aeolianSand'
import { LOOK_MARS } from '../terrain/marsRegolith'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { atmosphereValue } from './params'
import { prevailingWindHeading, prevailingWindStrength } from './wind'

type N = any // TSL node

/** Heightfield side length (texels) baked lazily once per Desert/Mars world (`256 KiB` R32F). */
export const SAND_HEIGHT_RES = 256
/** Instance counts by `weather.sandGusts` tier (`0` off, `1` light, `2` full). */
export const SAND_GUST_COUNTS = { off: 0, light: 480, full: 1280 } as const
/** Horizontal radius (m) of the toroidal follow volume around the camera. */
export const SAND_GUST_BOX_SPAN = 56
export const SAND_GUST_HALF_SPAN = SAND_GUST_BOX_SPAN * 0.5
/** Fraction of instances rendered as fine saltation grains vs low wind-streaked sand veils. */
export const SAND_GRAIN_SHARE = 0.72

/** True only on Desert (`look === 1`) and Mars (`look === 9`); never duplicates Glacial/Alpine Spindrift. */
export function sandGustBiome(look: number | undefined): 'desert' | 'mars' | null {
  if (look === undefined || !Number.isFinite(look)) return null
  const r = Math.round(look)
  if (r === LOOK_DESERT_SAND) return 'desert'
  if (r === LOOK_MARS) return 'mars'
  return null
}

/** Instance count for the current `weather.sandGusts` tier and `?sandCraft=0` diagnostic switch. */
export function sandGustInstanceCount(tier = sandGusts.value, craftOff = flashSwitches.sandCraft0): number {
  if (craftOff || !(tier > 0)) return SAND_GUST_COUNTS.off
  return tier >= 2 ? SAND_GUST_COUNTS.full : SAND_GUST_COUNTS.light
}

/** Desert and Mars linear sand albedo tints (warm dune gold vs iron-oxide butterscotch). */
export const SAND_GUST_TINTS = {
  desert: [0.88, 0.69, 0.40] as readonly [number, number, number],
  mars: [0.78, 0.44, 0.25] as readonly [number, number, number],
} as const

type GustGround = Pick<Terrain, 'size' | 'heightAt' | 'liquidHeightAt' | 'lookIndex' | 'onRegenerate' | 'regeneratedByReshape'>
type GustSky = Pick<Environment, 'sunColor' | 'lightDirection' | 'horizonColor'>

function makePlaceholderHeight(): T.DataTexture {
  const tex = new T.DataTexture(new Float32Array([0]), 1, 1, T.RedFormat, T.FloatType)
  tex.name = 'sand-gust-height-empty'
  tex.minFilter = tex.magFilter = T.NearestFilter
  tex.wrapS = tex.wrapT = T.RepeatWrapping
  tex.generateMipmaps = false
  stampSwappableTexture(tex)
  tex.needsUpdate = true
  return tex
}

export class SandGusts implements System {
  readonly mesh: T.Mesh<T.InstancedBufferGeometry, T.MeshBasicNodeMaterial>
  private readonly geometry: T.InstancedBufferGeometry
  private readonly material: T.MeshBasicNodeMaterial
  private heightTex: T.DataTexture
  private readonly heightTexNode: N
  private heightAllocated = false
  private bakedWorldSize = 0
  private bakedLook: number | null = null
  private dirtyHeight = true
  private disposed = false
  private readonly unlisten?: () => void

  // Uniforms updated once per frame (zero JS vertex buffer uploads).
  private readonly uClock = uniform(0).setGroup(renderGroup)
  private readonly uWind = uniform(new T.Vector4(0.82, 0.57, 0.4, 0)).setGroup(renderGroup) // dx, dz, strength, driftDist
  private readonly uWorld = uniform(new T.Vector4(2048, 1 / 2048, -1e4, 1)).setGroup(renderGroup) // worldSize, invSize, seaFloor, texRes
  private readonly uTint = uniform(new T.Vector3(...SAND_GUST_TINTS.desert)).setGroup(renderGroup)
  private readonly uSunCol = uniform(new T.Vector3(1, 0.96, 0.88)).setGroup(renderGroup)
  private readonly uSunDir = uniform(new T.Vector3(0.4, 0.8, 0.4)).setGroup(renderGroup)
  private readonly uSkyCol = uniform(new T.Vector3(0.42, 0.44, 0.48)).setGroup(renderGroup)
  private readonly uOpacity = uniform(0).setGroup(renderGroup)
  private readonly uCount = uniform(SAND_GUST_COUNTS.full).setGroup(renderGroup)

  private clockSec = 0
  private driftDist = 0
  private fade = 0

  constructor(
    private readonly game: Pick<Game, 'scene' | 'camera'>,
    private readonly ground: GustGround,
    private readonly sky: GustSky,
  ) {
    this.heightTex = makePlaceholderHeight()
    this.heightTexNode = texture(this.heightTex)

    // Purely static 4-vertex / 6-index quad: ZERO per-instance buffers, ZERO dynamic uploads.
    const quad = new T.PlaneGeometry(2, 2)
    this.geometry = new T.InstancedBufferGeometry()
    this.geometry.setIndex(quad.index)
    this.geometry.setAttribute('position', quad.attributes.position)
    this.geometry.setAttribute('uv', quad.attributes.uv)
    this.geometry.instanceCount = 0

    this.material = new T.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      side: T.DoubleSide,
      fog: true,
    })
    this.buildMaterial()
    applyCurve(this.material)

    this.mesh = new T.Mesh(this.geometry, this.material)
    this.mesh.name = 'sand-gusts'
    this.mesh.visible = false
    this.mesh.frustumCulled = false
    this.mesh.castShadow = false
    this.mesh.receiveShadow = false
    // Transparent world effect: registered above water and unregistered on dispose (#736).
    registerAcrossWater(this.mesh, 'above')
    game.scene.add(this.mesh)

    this.unlisten = ground.onRegenerate?.(() => {
      if (!ground.regeneratedByReshape?.()) {
        this.dirtyHeight = true
      }
    })
  }

  /** Number of GPU bytes currently held by the lazily allocated world heightfield (`0` when inactive). */
  get heightBytes(): number {
    return this.heightAllocated ? SAND_HEIGHT_RES * SAND_HEIGHT_RES * 4 : 0
  }

  private buildMaterial(): void {
    // 4-tap toroidal bilinear heightfield lookup using `load` (0 samplers in vertex AND fragment).
    const sampleGroundY = (wx: N, wz: N): N => Fn(() => {
      const res = this.uWorld.w
      const u = wx.mul(this.uWorld.y).add(0.5).mul(res).sub(0.5)
      const v = wz.mul(this.uWorld.y).add(0.5).mul(res).sub(0.5)
      const ix0 = floor(u).toVar()
      const iz0 = floor(v).toVar()
      const fx = u.sub(ix0)
      const fz = v.sub(iz0)
      const wx0 = ix0.sub(floor(ix0.div(res)).mul(res))
      const wz0 = iz0.sub(floor(iz0.div(res)).mul(res))
      const resI = int(res)
      const x0 = int(wx0)
      const z0 = int(wz0)
      const x1 = x0.add(int(1)).mod(resI)
      const z1 = z0.add(int(1)).mod(resI)
      const h00 = this.heightTexNode.load(ivec2(x0, z0)).r
      const h10 = this.heightTexNode.load(ivec2(x1, z0)).r
      const h01 = this.heightTexNode.load(ivec2(x0, z1)).r
      const h11 = this.heightTexNode.load(ivec2(x1, z1)).r
      return mix(mix(h00, h10, fx), mix(h01, h11, fx), fz)
    })()

    // Deterministic Hoskins-style hash from `@builtin(instance_index)`: zero per-instance buffers.
    const idx = float(instanceIndex)
    const h0 = fract(idx.mul(0.1031).add(0.713)).toVar()
    const h1 = fract(idx.mul(0.11369).add(h0.mul(19.37))).toVar()
    const h2 = fract(idx.mul(0.13787).add(h1.mul(31.19))).toVar()
    const h3 = fract(h0.mul(43.73).add(h2.mul(17.21))).toVar()

    // Two populations in one bufferless draw: fine wind-streaked saltation grains (< 0.72) and low drifting veils (>= 0.72).
    const slotFrac = idx.div(max(this.uCount, 1))
    const isVeil = smoothstep(SAND_GRAIN_SHARE - 0.001, SAND_GRAIN_SHARE + 0.001, slotFrac)

    const windDx = this.uWind.x
    const windDz = this.uWind.y
    const windStr = this.uWind.z
    const drift = this.uWind.w
    const crossDx = windDz.negate()
    const crossDz = windDx

    // Individual speed multiplier + travelling gust surge along the wind axis.
    const speedScale = mix(float(0.85).add(h3.mul(0.95)), float(0.55).add(h3.mul(0.45)), isVeil)
    const alongOffset = h0.mul(SAND_GUST_BOX_SPAN).add(drift.mul(speedScale))
    const acrossOffset = h1.mul(SAND_GUST_BOX_SPAN).add(sin(this.uClock.mul(0.65).add(h2.mul(6.28318))).mul(1.2))

    // Toroidal wrap around the camera in wind-aligned coordinates so particles stream smoothly across the frame.
    const camAlong = cameraPosition.x.mul(windDx).add(cameraPosition.z.mul(windDz))
    const camAcross = cameraPosition.x.mul(crossDx).add(cameraPosition.z.mul(crossDz))
    const relAlong = fract(alongOffset.sub(camAlong).div(SAND_GUST_BOX_SPAN).add(0.5)).sub(0.5).mul(SAND_GUST_BOX_SPAN)
    const relAcross = fract(acrossOffset.sub(camAcross).div(SAND_GUST_BOX_SPAN).add(0.5)).sub(0.5).mul(SAND_GUST_BOX_SPAN)

    const wx = cameraPosition.x.add(windDx.mul(relAlong)).add(crossDx.mul(relAcross)).toVar()
    const wz = cameraPosition.z.add(windDz.mul(relAlong)).add(crossDz.mul(relAcross)).toVar()
    const groundY = sampleGroundY(wx, wz).toVar()

    // Travelling gust wave envelope so sand pulses in natural wind gusts instead of uniform static snow.
    const gustPhase = wx.mul(windDx).add(wz.mul(windDz)).mul(0.055)
      .sub(this.uClock.mul(float(1.15).add(windStr.mul(1.4))))
      .add(sin(wx.mul(crossDx).add(wz.mul(crossDz)).mul(0.08)).mul(1.3))
    const gustWave = sin(gustPhase).mul(0.5).add(0.5).toVar()
    const gustEnvelope = float(0.28).add(gustWave.mul(gustWave).mul(0.72)).toVar()

    // Saltation arc height for grains vs low terrain-hugging lift for drifting sand veils.
    const hopPhase = this.uClock.mul(float(2.4).add(h2.mul(2.8)).add(windStr.mul(2.0))).add(h3.mul(18.7))
    const hop = sin(hopPhase).abs()
    const grainLift = float(0.06).add(hop.mul(float(0.22).add(h2.mul(0.78))).mul(float(0.45).add(windStr.mul(0.75))))
    const veilLift = float(0.22).add(h2.mul(0.55)).add(sin(hopPhase.mul(0.35)).mul(0.14))
    const wy = groundY.add(mix(grainLift, veilLift, isVeil)).toVar()

    // Suppress particles over water/sea basins and fade smoothly near camera and at box perimeter.
    const dryLand = smoothstep(this.uWorld.z.add(0.2), this.uWorld.z.add(0.95), groundY)
    const center = vec3(wx, wy, wz)
    const toCenter = center.sub(cameraPosition)
    const dist = toCenter.length().toVar()
    const nearFade = smoothstep(2.2, 5.2, dist)
    const farFade = float(1).sub(smoothstep(SAND_GUST_HALF_SPAN * 0.62, SAND_GUST_HALF_SPAN * 0.96, max(relAlong.abs(), relAcross.abs())))
    const active = dryLand.mul(nearFade).mul(farFade).mul(gustEnvelope).toVar()

    // Elongated wind-aligned streak for saltation grains; soft low terrain-hugging puff/veil for gusts.
    const quadXY = positionGeometry.xy
    const grainLen = float(0.14).add(h3.mul(0.20)).mul(float(0.65).add(windStr.mul(0.70)))
    const grainThick = float(0.015).add(h2.mul(0.016)).add(dist.mul(0.0007))
    const veilLen = float(1.15).add(h3.mul(1.55))
    const veilThick = float(0.32).add(h2.mul(0.46))

    const streakLen = mix(grainLen, veilLen, isVeil).mul(select(active.greaterThan(0.005), float(1), float(0)))
    const streakThick = mix(grainThick, veilThick, isVeil).mul(select(active.greaterThan(0.005), float(1), float(0)))

    // Align quad X along wind direction in world space and quad Y upward/camera-facing so streaks stay readable from every angle.
    const windAxis = vec3(windDx, float(0.08).mul(windStr), windDz).normalize()
    const camUp = cameraWorldMatrix.mul(vec4(0, 1, 0, 0)).xyz.normalize()
    const worldPos = center.add(windAxis.mul(quadXY.x.mul(streakLen))).add(camUp.mul(quadXY.y.mul(streakThick)))
    this.material.positionNode = worldPos

    // Lighting with Mie-like forward scatter toward low sun; cleanly darkens at twilight/night.
    const viewRay = toCenter.div(max(dist, 0.001))
    const forward = clamp(viewRay.dot(this.uSunDir), 0, 1)
    const forwardGlow = pow(forward, float(3.0)).mul(0.55).add(0.26)
    const lit = this.uTint.mul(this.uSkyCol.mul(0.68).add(this.uSunCol.mul(forwardGlow)))
    const vColor = varying(lit, 'vSandGustCol')
    const vMeta = varying(vec4(active, isVeil, h3, gustWave), 'vSandGustParam')

    this.material.colorNode = vColor

    // Fragment shader: ZERO textures, ZERO samplers. Pure analytical soft organic wind-streaked plume.
    this.material.opacityNode = Fn(() => {
      const q = uv().sub(0.5).mul(2.0)
      // Gentle S-curve wave bends the veil axis organically so wind wisps never look like straight brush strokes.
      const bend = sin(q.x.mul(3.4).add(vMeta.z.mul(17.0)).sub(this.uClock.mul(2.6))).mul(0.24).mul(vMeta.y)
      const qy = q.y.add(bend)
      const r2 = q.x.mul(q.x).add(qy.mul(qy))
      const core = float(1).sub(r2).clamp(0, 1)
      const grainSoft = core.mul(core)
      const veilSoft = core.mul(core).mul(core)
      // Multi-harmonic wispy dust breakup inside drifting sand veils, fading cleanly to 0 at every tip.
      const wispA = sin(qy.mul(5.2).add(q.x.mul(2.3)).add(vMeta.z.mul(19.0))).mul(0.5).add(0.5)
      const wispB = sin(q.x.mul(6.8).sub(qy.mul(3.1)).add(vMeta.w.mul(9.0))).mul(0.5).add(0.5)
      const wisp = float(0.55).add(wispA.mul(wispB).mul(0.45))
      const baseAlpha = mix(float(0.40), float(0.09), vMeta.y)
      const shape = mix(grainSoft, veilSoft.mul(wisp), vMeta.y)
      return shape.mul(baseAlpha).mul(vMeta.x).mul(this.uOpacity).clamp(0, 0.55)
    })()
  }

  private releaseHeightfield(): void {
    if (!this.heightAllocated) return
    const prev = this.heightTex
    this.heightTex = makePlaceholderHeight()
    this.heightTexNode.value = this.heightTex
    this.heightAllocated = false
    this.bakedLook = null
    this.bakedWorldSize = 0
    this.dirtyHeight = true
    this.uWorld.value.w = 1
    deferTextureDispose(prev)
  }

  private ensureHeightfield(): void {
    const size = Math.max(64, this.ground.size)
    const look = this.ground.lookIndex?.() ?? -1
    if (this.heightAllocated && !this.dirtyHeight && this.bakedWorldSize === size && this.bakedLook === look) return

    const n = SAND_HEIGHT_RES
    const data = this.heightAllocated && this.heightTex.image?.data instanceof Float32Array && this.heightTex.image.data.length === n * n
      ? this.heightTex.image.data
      : new Float32Array(n * n)
    const half = size * 0.5
    const step = size / n
    for (let iz = 0; iz < n; iz++) {
      const wz = -half + (iz + 0.5) * step
      const row = iz * n
      for (let ix = 0; ix < n; ix++) {
        const wx = -half + (ix + 0.5) * step
        const h = this.ground.heightAt(wx, wz)
        data[row + ix] = Number.isFinite(h) ? h : 0
      }
    }

    if (!this.heightAllocated) {
      const prev = this.heightTex
      const tex = new T.DataTexture(data, n, n, T.RedFormat, T.FloatType)
      tex.name = 'sand-gust-height'
      tex.minFilter = tex.magFilter = T.NearestFilter
      tex.wrapS = tex.wrapT = T.RepeatWrapping
      tex.generateMipmaps = false
      stampSwappableTexture(tex)
      tex.needsUpdate = true
      this.heightTex = tex
      this.heightTexNode.value = tex
      this.heightAllocated = true
      deferTextureDispose(prev)
    } else {
      this.heightTex.needsUpdate = true
    }

    this.bakedWorldSize = size
    this.bakedLook = look
    this.dirtyHeight = false
    this.uWorld.value.set(size, 1 / size, seaLevel(), n)
  }

  private eligible(): boolean {
    if (this.disposed) return false
    if (sandGustInstanceCount() <= 0) return false
    if (!(atmosphereValue() > 0.02)) return false
    return sandGustBiome(this.ground.lookIndex?.()) !== null
  }

  update(dt: number): void {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.25) : 0
    const biome = sandGustBiome(this.ground.lookIndex?.())
    const count = sandGustInstanceCount()
    const air = atmosphereValue()
    const active = !this.disposed && biome !== null && count > 0 && air > 0.02

    if (!active) {
      this.fade = 0
      this.mesh.visible = false
      this.geometry.instanceCount = 0
      this.uOpacity.value = 0
      // Release heightfield VRAM when leaving Desert/Mars or turning gusts off.
      if (this.heightAllocated) this.releaseHeightfield()
      return
    }

    const eye = this.game.camera.position
    if (!Number.isFinite(eye.x + eye.y + eye.z)) {
      this.mesh.visible = false
      return
    }

    const groundH = this.ground.heightAt(eye.x, eye.z)
    const liquidH = this.ground.liquidHeightAt?.(eye.x, eye.z) ?? -Infinity
    const aboveGround = eye.y - groundH
    const inAirBand = aboveGround > -2 && aboveGround < 55 && eye.y > liquidH

    this.fade = inAirBand
      ? Math.min(1, safeDt > 0 ? this.fade + safeDt * 1.8 : 1)
      : Math.max(0, safeDt > 0 ? this.fade - safeDt * 2.5 : 0)

    if (!(this.fade > 0.002)) {
      this.mesh.visible = false
      this.uOpacity.value = 0
      return
    }

    this.ensureHeightfield()

    const heading = prevailingWindHeading()
    const windStr = Math.min(1, Math.max(0.18, prevailingWindStrength() * 1.35))
    const dx = Math.cos(heading)
    const dz = Math.sin(heading)
    this.clockSec += safeDt
    this.driftDist = (this.driftDist + safeDt * (3.8 + windStr * 11.5)) % (SAND_GUST_BOX_SPAN * 64)

    this.uClock.value = this.clockSec
    this.uWind.value.set(dx, dz, windStr, this.driftDist)
    this.uWorld.value.set(this.bakedWorldSize, 1 / Math.max(1, this.bakedWorldSize), seaLevel(), SAND_HEIGHT_RES)
    const tint = SAND_GUST_TINTS[biome]
    this.uTint.value.set(tint[0], tint[1], tint[2])
    this.uSunCol.value.setFromColor(this.sky.sunColor)
    this.uSunDir.value.copy(this.sky.lightDirection).normalize()
    this.uSkyCol.value.setFromColor(this.sky.horizonColor).multiplyScalar(0.55).addScalar(0.01)

    // Mars has a thin, dusty air stream; Desert carries crisp golden saltation streamers.
    const biomeStrength = biome === 'mars' ? 0.92 : 1.0
    this.uOpacity.value = this.fade * biomeStrength * Math.min(1, 0.35 + windStr * 0.78) * Math.min(1, air * 1.6)
    this.uCount.value = count
    this.geometry.instanceCount = count
    this.mesh.visible = this.uOpacity.value > 0.005
  }

  prepareWorldCapture(): void {
    this.update(0)
  }

  *precompileMeshes(): Generator<T.Mesh> {
    if (this.eligible()) {
      this.ensureHeightfield()
      this.geometry.instanceCount = Math.max(1, sandGustInstanceCount())
      yield this.mesh
    }
  }

  precompileQualityMeshes(): Generator<T.Mesh> {
    return this.precompileMeshes()
  }

  dispose(): void {
    this.disposed = true
    this.unlisten?.()
    unregisterAcrossWater(this.mesh)
    this.mesh.removeFromParent()
    this.geometry.dispose()
    this.material.dispose()
    const tex = this.heightTex
    this.heightAllocated = false
    deferTextureDispose(tex)
    retire(this.mesh)
  }
}
