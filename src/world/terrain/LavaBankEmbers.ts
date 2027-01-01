/**
 * Embers and fumes off a lava bank (issue 401, technique 6; docs/ART-STYLE.md section 7).
 *
 * Sparse and slow. An ember is a hot pinpoint: a small white-hot core in a halo that is gone
 * well before its quad's edge, rising a metre or two off the bank, drifting with the wind,
 * cooling from amber to ember red and going out. A fume is a faint low wisp of warm gas: soft
 * noise inside an envelope that falls to nothing on every side, lying along the bank and lifting
 * as it thins. Never a disc, a shape or a ribbon.
 *
 * They rise from places on the bank near the camera, chosen from the same lines the bank's
 * field is drawn from, and how many show is a number: the look's share times lava.bankEmbers,
 * which the quality levels lower (PRESET_TABLE). Two instanced draws, two materials built with
 * the world, no texture.
 */
import * as THREE from 'three/webgpu'
import { Fn, If, clamp, float, instanceIndex, select, uniform, uv, vec2, vec3 } from 'three/tsl'
import { fastNoise3 as mx_noise_float } from '../../core/shaderF16'
import { retire } from '../../core/retire'
import { createSoftDepthTexture, softParticleDepthFactor } from '../../fx/softDepth'
import { lavaBankEmbers } from '../../../shared/previewParams'
import { applyCurve } from '../curve'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { hash2 } from './noise'
import { BANK_LOOKS, type BankSources, bankStyleNow } from './lavaBanks'

type N = any // TSL node

/** The most embers and fumes drawn at once, and how far from the camera a place may be. */
export const EMBER_MAX = 72, FUME_MAX = 18
export const EMBER_REACH = 62
/** Metres the camera moves before the places are chosen again. */
const RESITE = 9
const RESITE_SQ = RESITE * RESITE
const INV_EMBER_RISE = 1 / 0.08
const INV_EMBER_FALL = 1 / 0.65
const INV_EMBER_CORE = 1 / 0.22
const INV_FUME_X = 1 / 0.85
const INV_FUME_Y = 1 / 0.9
const INV_FUME_N = 1 / 0.6

export interface EmberSite { x: number; y: number; z: number; seed: number; rank: number; impact?: boolean }

const unit = (h: number, shift: number) => ((h >>> shift) & 1023) / 1023

/**
 * Places on the banks within `reach` of (cameraX, cameraZ), each with a rank in 0..1 that does
 * not depend on the camera: the same place keeps its rank as the camera moves, so embers do not
 * jump when the list is rebuilt. Lowest ranks first, at most `most`.
 */
export function emberSites(sources: BankSources, cameraX: number, cameraZ: number, reach: number, most: number, out: EmberSite[] = []): EmberSite[] {
  out.length = 0
  if (
    !Number.isFinite(cameraX) || !Number.isFinite(cameraZ)
    || !Number.isFinite(reach) || !(reach > 0)
    || !Number.isFinite(most) || most <= 0
  ) return out
  const size = sources.worldSize, half = size * 0.5, invSize = size > 0 ? 1 / size : 0, reach2 = reach * reach
  const add = (x: number, y: number, z: number, key: number, lane: number, impact = false) => {
    let dx = x - cameraX, dz = z - cameraZ
    if (size > 0) {
      if (dx > half || dx < -half) dx -= size * Math.round(dx * invSize)
      if (dz > half || dz < -half) dz -= size * Math.round(dz * invSize)
    }
    if (dx * dx + dz * dz > reach2) return
    const h = hash2(key, lane, 401)
    const rank = unit(h, 10) * .999 + unit(h, 20) * .001
    out.push({ x: cameraX + dx, y, z: cameraZ + dz, seed: unit(h, 0), rank: impact ? rank * .18 : rank, impact })
  }
  let lane = 0
  for (const strip of sources.strips) {
    const pts = strip.points
    const off = strip.half * 0.82
    let key = 0
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i], c = pts[i + 1]
      const dx = c.x - a.x, dz = c.z - a.z, len = Math.sqrt(dx * dx + dz * dz)
      if (len < 1e-6) continue
      const steps = Math.max(1, Math.round(len / 2.5))
      let mdx = a.x + dx * 0.5 - cameraX, mdz = a.z + dz * 0.5 - cameraZ
      if (size > 0) {
        if (mdx > half || mdx < -half) mdx -= size * Math.round(mdx * invSize)
        if (mdz > half || mdz < -half) mdz -= size * Math.round(mdz * invSize)
      }
      const segLimit = reach + off + len * 0.5 + 1
      if (mdx * mdx + mdz * mdz > segLimit * segLimit) {
        key += steps * 2
        continue
      }
      const invLen = 1 / len
      const ux = dx * invLen, uz = dz * invLen
      const invSteps = 1 / steps
      for (let s = 0; s < steps; s++) {
        const t = (s + 0.5) * invSteps, x = a.x + dx * t, z = a.z + dz * t, y = a.y + (c.y - a.y) * t
        // Just inside each edge: off the crust, where gas and sparks come up.
        add(x - uz * off, y, z + ux * off, key++, lane)
        add(x + uz * off, y, z - ux * off, key++, lane + 1)
      }
    }
    // Spray from the hot foot competes for the very same instance slots
    // as bank sparks. Favour the impact when it is within sight.
    for (const p of strip.impacts ?? []) {
      for (let j = 0; j < 16; j++) {
        const h = hash2(key + j, lane, 873)
        const u = (unit(h, 0) - .5) * 1.51 * p.half, v = .28 + unit(h, 10) * 1.1
        add(p.x + v * p.dx - u * p.dz, p.y, p.z + v * p.dz + u * p.dx, key + j, lane, true)
      }
      key += 16
    }
    lane += 2
  }
  for (const disc of sources.discs) {
    const r = Math.max(0, disc.radius - 1.2)
    let wdx = disc.x - cameraX, wdz = disc.z - cameraZ
    if (size > 0) {
      if (wdx > half || wdx < -half) wdx -= size * Math.round(wdx * invSize)
      if (wdz > half || wdz < -half) wdz -= size * Math.round(wdz * invSize)
    }
    const lim = reach + r + 1
    if (wdx * wdx + wdz * wdz <= lim * lim) {
      const steps = Math.max(6, Math.round(disc.radius * 2 * Math.PI / 2.5))
      const stepA = (Math.PI * 2) / steps
      for (let i = 0; i < steps; i++) {
        const a = i * stepA
        add(disc.x + Math.cos(a) * r, disc.surface, disc.z + Math.sin(a) * r, i, lane)
      }
    }
    lane++
  }
  out.sort((p, q) => p.rank - q.rank)
  if (out.length > most) out.length = most
  return out
}

/** Shares of the embers and of the fumes that show, 0..1: the look's own times lava.bankEmbers. */
export function emberShareNow(): { embers: number; fumes: number } {
  const style = bankStyleNow()
  if (style === 0) return { embers: 0, fumes: 0 }
  const raw = Number(lavaBankEmbers.value), amount = Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : 1
  const look = BANK_LOOKS[style - 1]
  return { embers: Math.min(1, look.embers * amount), fumes: Math.min(1, look.fumes * amount) }
}

/**
 * Where an ember is `age` (0..1) through its life: metres from its place, and its light 0..1.
 * It rises fast and slows, sways a little, comes up to full light quickly and dies slowly.
 */
export function emberAt(age: number, seed: number, out: { x: number; y: number; z: number; light: number }): void {
  const a = !Number.isFinite(age) ? 0 : age < 0 ? 0 : age > 1 ? 1 : age
  const s = Number.isFinite(seed) ? seed : 0
  const a1 = 1 - a
  out.y = (0.25 + 2.3 * (0.5 + 0.5 * s)) * (1 - a1 * a1)
  out.x = Math.sin(a * 5.1 + s * 40) * 0.22 * a
  out.z = Math.cos(a * 4.3 + s * 23) * 0.22 * a
  const rise = a < 0.08 ? a * INV_EMBER_RISE : 1
  const fall = a > 0.35 ? 1 - (a - 0.35) * INV_EMBER_FALL : 1
  out.light = rise * fall * fall
}

export class LavaBankEmbers {
  private readonly material = new THREE.MeshBasicNodeMaterial({ color: 0xffffff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false })
  private readonly quad = new THREE.PlaneGeometry()
  readonly embers = new THREE.InstancedMesh(this.quad, this.material, EMBER_MAX)
  readonly fumes = new THREE.InstancedMesh(this.quad, this.material, FUME_MAX)
  private readonly fumeClock = uniform(0)
  private sites: EmberSite[] = []
  private sitedX = NaN
  private sitedZ = NaN
  private sitedFor: BankSources | null = null
  private time = 0
  private readonly colour = new THREE.Color()
  private readonly at = { x: 0, y: 0, z: 0, light: 0 }

  constructor(parent: THREE.Object3D) {
    this.material.name = 'Lava bank embers and fumes'
    const isFume = uniform(0).onObjectUpdate(({ object }) => (object?.userData.lavaFume ? 1 : 0))
    this.material.userData.lavaFumeUniform = isFume
    const vFumeSeed = float(instanceIndex).mul(7.31).toVarying('vFumeSeed')
    const bankDepthTex = createSoftDepthTexture()
    // Compute shape alpha (.x) and depth/near soft factor (.y) once; AdditiveBlending scales RGB
    // via colorNode directly so shoreline fumes never clip hard against clinker rocks or terrain (#684).
    const bankShaded = Fn(() => {
      const alpha = float(0).toVar()
      const soft = float(1).toVar()
      If(isFume.greaterThan(0.5), () => {
        const q = (uv() as N).sub(0.5).mul(2).toVar()
        // A wide low envelope, soft on every side, with drifting noise inside it: gas, not a disc.
        const ax = q.x.abs().toVar(), ay = q.y.abs().toVar()
        const envX = float(1).toVar()
        If(ax.greaterThan(0.15), () => {
          const tx = clamp(ax.sub(0.15).mul(INV_FUME_X), 0, 1).toVar()
          envX.assign(float(1).sub(tx.mul(tx).mul(float(3).sub(tx.mul(2)))))
        })
        If(envX.greaterThan(0.002), () => {
          const envY = float(1).toVar()
          If(ay.greaterThan(0.1), () => {
            const ty = clamp(ay.sub(0.1).mul(INV_FUME_Y), 0, 1).toVar()
            envY.assign(float(1).sub(ty.mul(ty).mul(float(3).sub(ty.mul(2)))))
          })
          const envelope = envX.mul(envY).toVar()
          If(envelope.greaterThan(0.002), () => {
            const n = mx_noise_float(vec3(q.x.mul(1.6).add(vFumeSeed), q.y.mul(2.4).sub(this.fumeClock.mul(0.35)), this.fumeClock.mul(0.12).add(vFumeSeed.mul(0.37)))).mul(0.5).add(0.5).toVar()
            If(n.greaterThan(0.25), () => {
              const nf = float(1).toVar()
              If(n.lessThan(0.85), () => {
                const tn = clamp(n.sub(0.25).mul(INV_FUME_N), 0, 1).toVar()
                nf.assign(tn.mul(tn).mul(float(3).sub(tn.mul(2))))
              })
              alpha.assign(envelope.mul(envelope).mul(nf))
            })
          })
        })
      }).Else(() => {
        const local = (uv() as N).sub(0.5).toVar()
        const d2 = local.dot(local).toVar()
        // Nothing outside the inscribed circle: the corners cost a compare.
        If(d2.lessThan(0.25), () => {
          const d = d2.sqrt().mul(2).toVar()
          const core = float(0).toVar()
          // Core vanishes past d = 0.22 (d2 = 0.0121): skip core Hermite on 95% of the ember halo.
          If(d2.lessThan(0.0121), () => {
            const tc = d.mul(INV_EMBER_CORE).toVar()
            core.assign(float(1).sub(tc.mul(tc).mul(float(3).sub(tc.mul(2)))))
          })
          const fade = float(1).sub(d).toVar()
          alpha.assign(core.add(fade.mul(fade).mul(fade).mul(0.22)))
        })
      })
      If(alpha.greaterThan(0.001), () => {
        soft.assign(softParticleDepthFactor(select(isFume.greaterThan(0.5), float(0.95), float(0.35)), {
          depthTex: bankDepthTex,
          nearFade: true,
          nearStart: 0.45,
          nearEnd: 1.6,
          minRange: 0.3,
          maxRange: 2.5,
          scaleByFlameSoftness: true,
        }))
      })
      return vec2(alpha, soft)
    })().toVar()
    // No instanceColor here: three 0.187's NodeMaterial.setupDiffuseColor already multiplies
    // colorNode by the InstancedMesh's instanceColor once (#728). Reading it here too squared
    // every ember and fume colour.
    this.material.colorNode = vec3(bankShaded.y)
    this.material.opacityNode = bankShaded.x
    applyCurve(this.material)
    this.embers.userData.lavaFume = false
    this.fumes.userData.lavaFume = true
    for (const mesh of [this.embers, this.fumes]) {
      mesh.instanceMatrix.setUsage(THREE.StreamDrawUsage)
      mesh.setColorAt(0, this.colour.setRGB(0, 0, 0))
      mesh.instanceColor?.setUsage(THREE.StreamDrawUsage)
      mesh.frustumCulled = false
      mesh.count = 0
      mesh.visible = false
      registerAcrossWater(mesh, 'above')
      parent.add(mesh)
    }
    this.embers.name = 'lava-bank-embers'
    this.fumes.name = 'lava-bank-fumes'
  }

  /** Both meshes, for the covered preparation. */
  *precompileMeshes(): Iterable<THREE.Mesh> { yield this.embers; yield this.fumes }

  /**
   * Move the embers and fumes. `dim` is the lava's own dimming as the exposure rises at night,
   * `light` the light on the bank now (lavaBanks.ts bankLightNow) for the fumes, and `wind` the
   * air's drift in metres a second.
   */
  update(dt: number, sources: BankSources, camera: THREE.Camera, dim: number, light: { x: number; y: number; z: number }, wind: { x: number; z: number }): void {
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0
    this.time += safeDt
    this.fumeClock.value = this.time
    const style = bankStyleNow()
    let shareEmbers = 0, shareFumes = 0
    if (style > 0) {
      const raw = Number(lavaBankEmbers.value), amount = Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : 1
      const look = BANK_LOOKS[style - 1]
      shareEmbers = Math.min(1, look.embers * amount)
      shareFumes = Math.min(1, look.fumes * amount)
    }
    if (shareEmbers <= 0 && shareFumes <= 0) {
      this.embers.count = 0
      this.embers.visible = false
      this.fumes.count = 0
      this.fumes.visible = false
      return
    }
    const cx = camera.position.x, cz = camera.position.z
    if (!Number.isFinite(cx) || !Number.isFinite(cz)) {
      this.embers.count = 0
      this.embers.visible = false
      this.fumes.count = 0
      this.fumes.visible = false
      return
    }
    const safeDim = Number.isFinite(dim) ? Math.max(0, dim) : 0
    const wx = Number.isFinite(wind.x) ? wind.x : 0
    const wz = Number.isFinite(wind.z) ? wind.z : 0
    const lx = Number.isFinite(light.x) ? light.x : 0
    const ly = Number.isFinite(light.y) ? light.y : 0
    const lz = Number.isFinite(light.z) ? light.z : 0
    const dcx = cx - this.sitedX, dcz = cz - this.sitedZ
    if (sources !== this.sitedFor || !(dcx * dcx + dcz * dcz < RESITE_SQ)) {
      emberSites(sources, cx, cz, EMBER_REACH, EMBER_MAX, this.sites)
      this.sitedFor = sources; this.sitedX = cx; this.sitedZ = cz
    }
    // The camera's right and up, for quads that face it.
    const e = camera.matrixWorld.elements
    const rx = e[0], ry = e[1], rz = e[2], ux = e[4], uy = e[5], uz = e[6], fx = e[8], fy = e[9], fz = e[10]
    const sites = this.sites, at = this.at
    const emberCount = Math.min(sites.length, Math.round(EMBER_MAX * shareEmbers))
    const em = this.embers.instanceMatrix.array as Float32Array
    const ec = this.embers.instanceColor?.array as Float32Array | undefined
    let n = 0
    for (let i = 0; i < emberCount; i++) {
      const s = sites[i]
      const period = s.impact ? .72 + 1.3 * s.seed : 3.2 + 4.2 * s.seed
      const age = (this.time / period + s.rank * 17.3) % 1
      emberAt(age, s.seed, at)
      if (at.light <= 0.01) continue
      const drift = age * period * 0.35
      const x = s.x + at.x + wx * drift, z = s.z + at.z + wz * drift
      const y = s.y + .1 + at.y * (s.impact ? 1.65 : 1)
      // A pinpoint: a few centimetres, a little larger while it is brightest.
      const size = (0.07 + 0.05 * at.light) * (s.impact ? 1.9 : 1)
      const o = n * 16
      em[o] = rx * size; em[o + 1] = ry * size; em[o + 2] = rz * size; em[o + 3] = 0
      em[o + 4] = ux * size; em[o + 5] = uy * size; em[o + 6] = uz * size; em[o + 7] = 0
      em[o + 8] = fx; em[o + 9] = fy; em[o + 10] = fz; em[o + 11] = 0
      em[o + 12] = x; em[o + 13] = y; em[o + 14] = z; em[o + 15] = 1
      // White-hot amber when young, ember red as it cools, with its own flicker.
      const flicker = 0.8 + 0.2 * Math.sin(this.time * (11 + 9 * s.seed) + s.rank * 50)
      const gain = at.light * flicker * safeDim * (s.impact ? 11 : 5.5), cool = age < 0.625 ? age * 1.6 : 1
      if (ec) {
        const c3 = n * 3
        ec[c3] = gain; ec[c3 + 1] = gain * (0.62 - 0.4 * cool); ec[c3 + 2] = gain * (0.2 - 0.17 * cool)
      }
      n++
    }
    this.embers.count = n
    this.embers.visible = n > 0
    if (n) {
      this.embers.instanceMatrix.clearUpdateRanges()
      this.embers.instanceMatrix.addUpdateRange(0, n * 16)
      this.embers.instanceMatrix.needsUpdate = true
      if (this.embers.instanceColor) {
        this.embers.instanceColor.clearUpdateRanges()
        this.embers.instanceColor.addUpdateRange(0, n * 3)
        this.embers.instanceColor.needsUpdate = true
      }
    }

    // Fumes rise from the lowest-ranked places only, a few at a time.
    const fumeCount = Math.min(sites.length, Math.round(FUME_MAX * shareFumes))
    const fm = this.fumes.instanceMatrix.array as Float32Array
    const fc = this.fumes.instanceColor?.array as Float32Array | undefined
    const lx5 = lx * 0.5, ly5 = ly * 0.5, lz5 = lz * 0.5
    let f = 0
    for (let i = 0; i < fumeCount; i++) {
      const s = sites[i]
      const period = 9 + 7 * s.seed
      const age = (this.time / period + s.seed * 5.7) % 1
      const a1 = 1 - age
      const fade = (age < 0.2 ? age * 5 : 1) * a1 * a1
      if (fade <= 0.01) continue
      const drift = age * period * 0.5
      const width = 1.6 + 2.2 * age + s.seed, height = 0.7 + 1.3 * age
      const x = s.x + wx * drift, y = s.y + 0.35 + 1.5 * age, z = s.z + wz * drift
      const o = f * 16
      fm[o] = rx * width; fm[o + 1] = ry * width; fm[o + 2] = rz * width; fm[o + 3] = 0
      fm[o + 4] = ux * height; fm[o + 5] = uy * height; fm[o + 6] = uz * height; fm[o + 7] = 0
      fm[o + 8] = fx; fm[o + 9] = fy; fm[o + 10] = fz; fm[o + 11] = 0
      fm[o + 12] = x; fm[o + 13] = y; fm[o + 14] = z; fm[o + 15] = 1
      // Warm grey gas in the bank's own light, with the lava's glow under it while it is low.
      const glow = a1 * 0.5 * safeDim, f5 = fade * 0.5
      if (fc) {
        const c3 = f * 3
        fc[c3] = (lx5 + glow) * f5; fc[c3 + 1] = (ly5 + glow * 0.3) * f5; fc[c3 + 2] = (lz5 + glow * 0.06) * f5
      }
      f++
    }
    this.fumes.count = f
    this.fumes.visible = f > 0
    if (f) {
      this.fumes.instanceMatrix.clearUpdateRanges()
      this.fumes.instanceMatrix.addUpdateRange(0, f * 16)
      this.fumes.instanceMatrix.needsUpdate = true
      if (this.fumes.instanceColor) {
        this.fumes.instanceColor.clearUpdateRanges()
        this.fumes.instanceColor.addUpdateRange(0, f * 3)
        this.fumes.instanceColor.needsUpdate = true
      }
    }
  }

  dispose(): void {
    for (const mesh of [this.embers, this.fumes]) {
      unregisterAcrossWater(mesh)
      mesh.parent?.remove(mesh)
      mesh.dispose()
      retire(mesh)
    }
    this.quad.dispose()
    this.material.dispose()
  }
}
