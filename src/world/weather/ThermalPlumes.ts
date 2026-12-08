import * as THREE from 'three/webgpu'
import { Fn, If, abs, clamp, float, max, min, uniform, uv } from 'three/tsl'
import { defineParam, localizedThermals, worldSeed } from '../../../shared/params'
import { nearestImage } from '../../../shared/wrap'
import type { Game, System } from '../../core/Game'
import type { Terrain } from '../Terrain'
import { applyCurve } from '../curve'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { atmosphereValue, thermals } from './params'
import { terrainLook } from '../terrain/settings'
import { SPARKLE, plumePosition, thermalColumns } from './thermals'

/**
 * What marks a thermal in the air.
 *
 * With localized thermals (`weather.localizedThermals`, the beta's look) it is sparkles: small
 * motes that rise inside the column a vehicle can catch lift in, turning slowly round its axis,
 * each glinting briefly as a speck of dust or ice does in sunlight (issue 376; the owner,
 * 6 December 2026: "subtle, elegant, perhaps just like sparkles or shimmers, not like giant blobs
 * in the sky"). Their colour is the world's own light: warm on the hot and dry worlds, silver on
 * the cold ones, cooler and dimmer at night. Without localized thermals it is the shipped wisps.
 *
 * Either way it is one instanced draw of one material built with the world, and no texture.
 */
const flecks = 16
const warmAir = new THREE.Color(0xff9868)
const steam = new THREE.Color(0xbbdada)

const P = { group: 'Weather', scope: 'client' } as const
export const thermalSparkle = defineParam({ ...P, id: 'weather.thermalSparkle', label: 'Thermal sparkles: brightness', default: 1, min: 0, max: 3, step: 0.05 })
export const thermalSparkleSize = defineParam({ ...P, id: 'weather.thermalSparkleSize', label: 'Thermal sparkles: size', default: 1, min: 0.3, max: 3, step: 0.05 })

/** A sparkle's colour by biome (terrain.look): sunlit dust on the hot and dry worlds, ice on the cold ones. */
const SPARKLE_TINT = [0xffc890, 0xffe2b0, 0xe6f1ff, 0xfff3dc, 0xd4e8ff, 0xffc4b8, 0xffd9a2, 0xe8eef8, 0xe8f6cf, 0xffcfa0].map(hex => new THREE.Color(hex))
/** Over a hot spring the motes lean toward its steam. */
const SPARKLE_STEAM = new THREE.Color(0xdff6f4)
/** What every sparkle leans toward at night: a cool, faint glint. */
const SPARKLE_NIGHT = new THREE.Color(0xa9c6ff)

const SP_COUNT = SPARKLE.count
const SP_ANGLE = new Float32Array(SP_COUNT)
const SP_COS_A = new Float32Array(SP_COUNT)
const SP_SIN_A = new Float32Array(SP_COUNT)
const SP_RATE = new Float32Array(SP_COUNT)
const SP_PHASE_OFF = new Float32Array(SP_COUNT)
const SP_RADIAL = new Float32Array(SP_COUNT)
const SP_BASE_W = new Float32Array(SP_COUNT)
const SP_TURN_RATE = new Float32Array(SP_COUNT)
const SP_TURN_OFF = new Float32Array(SP_COUNT)
for (let i = 0; i < SP_COUNT; i++) {
  const a = i * 2.39996
  SP_ANGLE[i] = a
  SP_COS_A[i] = Math.cos(a)
  SP_SIN_A[i] = Math.sin(a)
  SP_RATE[i] = 0.75 + 0.5 * ((i * 0.381966) % 1)
  SP_PHASE_OFF[i] = i * 0.618
  SP_RADIAL[i] = Math.sqrt((i + 0.5) / SP_COUNT)
  const h1 = Math.sin(i * 12.9898 + 78.233) * 43758.5453
  SP_BASE_W[i] = SPARKLE.size + SPARKLE.vary * (h1 - Math.floor(h1))
  const h2 = Math.sin(i * 12.9898 + 156.466) * 43758.5453
  SP_TURN_RATE[i] = 1.9 + 1.8 * (h2 - Math.floor(h2))
  SP_TURN_OFF[i] = i * 1.3
}
const SP_REST = SPARKLE.rest
const SP_GLINT_SPAN = 1 - SPARKLE.rest
const SP_PIXEL = SPARKLE.pixel
const SP_NEAR = SPARKLE.near
const BUB_RATE = new Float32Array(8)
const BUB_OFF = new Float32Array(8)
const BUB_ANG = new Float32Array(8)
const BUB_RADIUS = new Float32Array(8)
const BUB_WSCALE = new Float32Array(8)
for (let i = 0; i < 8; i++) {
  BUB_RATE[i] = 0.6 + i * 0.035
  BUB_OFF[i] = i * 0.618
  BUB_ANG[i] = i * 2.4
  BUB_RADIUS[i] = (1 + (i % 4)) * 0.75
  BUB_WSCALE[i] = 0.12 + (i % 3) * 0.09
}
const INV_CORE_R = 1 / 0.3
const INV_RAY_W = 1 / 0.045
const INV_WISP_SPAN = 1 / 0.48
export class ThermalPlumes implements System {
  private time = 0
  private readonly calibrated = uniform(0)
  private readonly plumeGain = uniform(0.23)
  private readonly material = new THREE.MeshBasicNodeMaterial({
    color: 0xffffff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
  })
  private readonly mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(), this.material, 12 * Math.max(flecks, SPARKLE.count))
  private readonly tint = new THREE.Color()
  private readonly bubbles = new THREE.InstancedMesh(
    new THREE.SphereGeometry(1, 12, 8),
    new THREE.MeshStandardNodeMaterial({ color: 0xb6d9d0, metalness: 0.05, roughness: 0.16,
      transparent: true, opacity: 0.32, depthWrite: false }),
    12 * 8,
  )
  private readonly point = new THREE.Object3D()

  constructor(private readonly game: Game, private readonly terrain: Terrain, private readonly sunDirection: THREE.Vector3) {
    this.material.opacityNode = Fn(() => {
      const out = float(0).toVar()
      const local = uv().sub(0.5).toVar()
      const d2 = local.x.mul(local.x).add(local.y.mul(local.y)).toVar()
      // Skip sqrt() + smoothstep on the ~21.5% transparent corners outside radius 0.5.
      If(d2.lessThan(0.25), () => {
        If(this.calibrated.greaterThan(0.5), () => {
          // A sparkle: a crisp core, a soft halo that is gone before the quad's edge, and four
          // fine rays, as a point of light has through an eye or a lens.
          const d = d2.sqrt().mul(2).toVar()
          const core = float(0).toVar()
          // Core covers only d < 0.3 (~9% of disc area): skip core Hermite across the outer 91%.
          If(d.lessThan(0.3), () => {
            const tc = d.mul(INV_CORE_R).toVar()
            core.assign(float(1).sub(tc.mul(tc).mul(float(3).sub(tc.mul(2)))))
          })
          const fade = float(1).sub(d).toVar()
          const fade2 = fade.mul(fade).toVar()
          const halo = fade2.mul(fade).mul(0.07)
          const cross = min(abs(local.x), abs(local.y)).toVar()
          const ray = float(0).toVar()
          // Cross arms cover min(|x|, |y|) < 0.045 (~18% of disc): skip ray Hermite elsewhere.
          If(cross.lessThan(0.045), () => {
            const tr = cross.mul(INV_RAY_W).toVar()
            ray.assign(float(1).sub(tr.mul(tr).mul(float(3).sub(tr.mul(2)))).mul(fade2).mul(0.45))
          })
          out.assign(max(core, ray).add(halo).mul(this.plumeGain))
        }).Else(() => {
          If(d2.lessThanEqual(0.0004), () => {
            out.assign(this.plumeGain)
          }).Else(() => {
            const tw = clamp(d2.sqrt().sub(0.02).mul(INV_WISP_SPAN), 0, 1).toVar()
            out.assign(float(1).sub(tw.mul(tw).mul(float(3).sub(tw.mul(2)))).mul(this.plumeGain))
          })
        })
      })
      return out
    })()
    this.mesh.name = 'thermal-plumes'
    this.mesh.setColorAt(0, steam)
    this.mesh.instanceMatrix.setUsage(THREE.StreamDrawUsage)
    this.mesh.instanceColor?.setUsage(THREE.StreamDrawUsage)
    applyCurve(this.material)
    this.mesh.frustumCulled = false
    registerAcrossWater(this.mesh, 'above')
    this.bubbles.name = 'thermal-bubbles'
    this.bubbles.instanceMatrix.setUsage(THREE.StreamDrawUsage)
    this.bubbles.frustumCulled = false
    applyCurve(this.bubbles.material)
    registerAcrossWater(this.bubbles, 'above')
    game.scene.add(this.mesh, this.bubbles)
    this.update(0)
  }

  update(dt: number): void {
    this.time += dt
    const active = atmosphereValue() > 0.05 && thermals.value > 0
    if (!active && this.mesh.count === 0 && this.bubbles.count === 0) return
    const localized = localizedThermals.value > 0
    this.calibrated.value = localized ? 1 : 0
    this.plumeGain.value = localized ? 1 : 0.23
    const camera = this.game.camera
    let count = 0
    let bubbleCount = 0
    if (active) {
      const size = this.terrain.wrapSize
      const camX = camera.position.x, camZ = camera.position.z
      // Precompute camera billboard orthonormal basis once per frame instead of 192x Object3D.updateMatrix().
      const cq = camera.quaternion
      const x2 = cq.x + cq.x, y2 = cq.y + cq.y, z2 = cq.z + cq.z
      const xx = cq.x * x2, xy = cq.x * y2, xz = cq.x * z2
      const yy = cq.y * y2, yz = cq.y * z2, zz = cq.z * z2
      const wx = cq.w * x2, wy = cq.w * y2, wz = cq.w * z2
      const bx0 = 1 - (yy + zz), bx1 = xy + wz, bx2 = xz - wy
      const by0 = xy - wz, by1 = 1 - (xx + zz), by2 = yz + wx
      const bz0 = xz + wy, bz1 = yz - wx, bz2 = 1 - (xx + yy)
      const meshMat = this.mesh.instanceMatrix.array as Float32Array
      const meshCol = this.mesh.instanceColor?.array as Float32Array | undefined
      const bubMat = this.bubbles.instanceMatrix.array as Float32Array
      const pPos = this.point.position
      const halfSize = size ? size * 0.5 : 0
      const thermGain = thermals.value
      const camY = camera.position.y
      // The world's light: its biome's tint by day, a cooler and fainter glint at night.
      const day = Math.min(1, Math.max(0, (this.sunDirection.y + 0.05) * 4))
      const look = SPARKLE_TINT[terrainLook.value] ?? SPARKLE_TINT[1]
      const sparkleGain = SPARKLE.gain * thermalSparkle.value * Math.min(1, thermals.value) * (0.35 + 0.65 * day)
      const sparkleScale = thermalSparkleSize.value
      const nightMix = (1 - day) * 0.6
      const regTint = this.tint.copy(look).lerp(SPARKLE_NIGHT, nightMix)
      const regTintR = regTint.r, regTintG = regTint.g, regTintB = regTint.b
      const steamTint = this.tint.copy(look).lerp(SPARKLE_STEAM, 0.4).lerp(SPARKLE_NIGHT, nightMix)
      const steamTintR = steamTint.r, steamTintG = steamTint.g, steamTintB = steamTint.b
      const cols = thermalColumns(this.terrain, worldSeed.value)
      for (let ci = 0; ci < cols.length; ci++) {
        const c = cols[ci]
        let x = c.x, z = c.z
        if (size) {
          const rx = x - camX, rz = z - camZ
          if (rx < -halfSize || rx >= halfSize) x = nearestImage(x, camX, size)
          if (rz < -halfSize || rz >= halfSize) z = nearestImage(z, camZ, size)
        }
        const dx = x - camX, dz = z - camZ
        if (dx * dx + dz * dz > 78400) continue
        if (c.hotSpring) {
          for (let i = 0; i < 8; i++) {
            const cycle = this.time * BUB_RATE[i] + BUB_OFF[i]
            const floorCycle = Math.floor(cycle)
            const phase = cycle - floorCycle
            const angle = c.x + BUB_ANG[i] + floorCycle * 1.73
            const radius = BUB_RADIUS[i]
            const width = Math.sin(Math.PI * phase) * BUB_WSCALE[i]
            const o = bubbleCount++ * 16
            bubMat[o] = width; bubMat[o + 1] = 0; bubMat[o + 2] = 0; bubMat[o + 3] = 0
            bubMat[o + 4] = 0; bubMat[o + 5] = width * 0.45; bubMat[o + 6] = 0; bubMat[o + 7] = 0
            bubMat[o + 8] = 0; bubMat[o + 9] = 0; bubMat[o + 10] = width; bubMat[o + 11] = 0
            bubMat[o + 12] = x + radius * Math.cos(angle); bubMat[o + 13] = c.y + width * 0.46; bubMat[o + 14] = z + radius * Math.sin(angle); bubMat[o + 15] = 1
          }
        }
        // A sparkle climbs at about the pace the lift would carry a vehicle.
        const locRate = 4 / c.height
        const col = c.hotSpring ? steam : warmAir
        const offX = x - c.x, offZ = z - c.z
        if (localized) {
          if (sparkleGain <= 0) continue
          const tintR = c.hotSpring ? steamTintR : regTintR
          const tintG = c.hotSpring ? steamTintG : regTintG
          const tintB = c.hotSpring ? steamTintB : regTintB
          const tNow = this.time
          const tLocRate = tNow * locRate
          const cRot = c.x + tNow * 0.25
          const cCos = Math.cos(cRot), cSin = Math.sin(cRot)
          const nearCap = Math.max(SP_NEAR * sparkleScale, SP_PIXEL)
          const colRadius = c.radius, colHeight = c.height, colY = c.y
          for (let i = 0; i < SP_COUNT; i++) {
            const angle = SP_ANGLE[i] + c.x
            const phase = (tLocRate * SP_RATE[i] + SP_PHASE_OFF[i]) % 1
            const radius = colRadius * SP_RADIAL[i]
            const drift = Math.sin(angle + phase * 5) * phase
            const heading = angle + phase * 2.1 + drift * 0.15
            const px = x + Math.cos(heading) * radius
            const py = colY + phase * colHeight
            const pz = z + Math.sin(heading) * radius
            const ex = px - camX, ey = py - camY, ez = pz - camZ
            const distSq = ex * ex + ey * ey + ez * ez
            if (distSq >= 78400) continue
            const distance = Math.sqrt(distSq)
            const baseW = SP_BASE_W[i] * sparkleScale
            const minSize = distance * SP_PIXEL
            const maxSize = distance * nearCap
            const size = baseW < minSize ? minSize : baseW > maxSize ? maxSize : baseW
            // Drawn wider than it is, it is dimmed by as much, and it fades out toward the edge of reach.
            const spread = baseW < size ? baseW / size : 1
            const far = distance <= 200 ? 1 : 1 - (distance - 200) * (1 / 80)
            const clampedPhase = phase < 0 ? 0 : phase > 1 ? 1 : phase
            const env = Math.sin(Math.PI * clampedPhase)
            const turn = Math.sin(tNow * SP_TURN_RATE[i] + SP_TURN_OFF[i])
            let glint = 0
            if (turn > 0) {
              const t2 = turn * turn
              glint = t2 * t2
            }
            const light = env * (SP_REST + SP_GLINT_SPAN * glint) * sparkleGain * far * (spread > 0.35 ? spread : 0.35)
            // Each turns slowly, so the rays of a hundred motes never line up.
            const cosA = SP_COS_A[i], sinA = SP_SIN_A[i]
            const cr = (cCos * cosA - cSin * sinA) * size
            const sr = (cSin * cosA + cCos * sinA) * size
            const o = count * 16
            meshMat[o] = bx0 * cr + by0 * sr; meshMat[o + 1] = bx1 * cr + by1 * sr; meshMat[o + 2] = bx2 * cr + by2 * sr; meshMat[o + 3] = 0
            meshMat[o + 4] = -bx0 * sr + by0 * cr; meshMat[o + 5] = -bx1 * sr + by1 * cr; meshMat[o + 6] = -bx2 * sr + by2 * cr; meshMat[o + 7] = 0
            meshMat[o + 8] = bz0; meshMat[o + 9] = bz1; meshMat[o + 10] = bz2; meshMat[o + 11] = 0
            meshMat[o + 12] = px; meshMat[o + 13] = py; meshMat[o + 14] = pz; meshMat[o + 15] = 1
            if (meshCol) {
              const c3 = count * 3
              meshCol[c3] = tintR * light; meshCol[c3 + 1] = tintG * light; meshCol[c3 + 2] = tintB * light
            }
            count++
          }
          continue
        }
        for (let i = 0; i < flecks; i++) {
          const angle = i * 2.4 + c.x
          const phase = (this.time * (0.09 + (i % 3) * 0.02) + i * 0.618) % 1
          plumePosition(c, i, flecks, angle, phase, false, pPos)
          const width = Math.sin(Math.PI * phase) * thermGain
          const ember = i % 3 === 0
          const sx = width * (ember ? 0.17 : 0.7), sy = width * (ember ? 0.26 : 2.1)
          const o = count * 16
          meshMat[o] = bx0 * sx; meshMat[o + 1] = bx1 * sx; meshMat[o + 2] = bx2 * sx; meshMat[o + 3] = 0
          meshMat[o + 4] = by0 * sy; meshMat[o + 5] = by1 * sy; meshMat[o + 6] = by2 * sy; meshMat[o + 7] = 0
          meshMat[o + 8] = bz0; meshMat[o + 9] = bz1; meshMat[o + 10] = bz2; meshMat[o + 11] = 0
          meshMat[o + 12] = pPos.x + offX; meshMat[o + 13] = pPos.y; meshMat[o + 14] = pPos.z + offZ; meshMat[o + 15] = 1
          if (meshCol) {
            const c3 = count * 3
            meshCol[c3] = col.r; meshCol[c3 + 1] = col.g; meshCol[c3 + 2] = col.b
          }
          count++
        }
      }
    }
    this.bubbles.count = bubbleCount
    this.bubbles.visible = bubbleCount > 0
    if (bubbleCount) {
      this.bubbles.instanceMatrix.clearUpdateRanges()
      this.bubbles.instanceMatrix.addUpdateRange(0, bubbleCount * 16)
      this.bubbles.instanceMatrix.needsUpdate = true
    }
    this.mesh.count = count
    this.mesh.visible = count > 0
    if (count) {
      this.mesh.instanceMatrix.clearUpdateRanges()
      this.mesh.instanceMatrix.addUpdateRange(0, count * 16)
      this.mesh.instanceMatrix.needsUpdate = true
      if (this.mesh.instanceColor) {
        this.mesh.instanceColor.clearUpdateRanges()
        this.mesh.instanceColor.addUpdateRange(0, count * 3)
        this.mesh.instanceColor.needsUpdate = true
      }
    }
  }

  precompileMeshes(): Iterable<THREE.Mesh> { return [this.mesh, this.bubbles] }

  dispose(): void {
    unregisterAcrossWater(this.bubbles)
    this.bubbles.removeFromParent()
    this.bubbles.dispose()
    this.bubbles.geometry.dispose()
    this.bubbles.material.dispose()
    unregisterAcrossWater(this.mesh)
    this.mesh.removeFromParent()
    this.mesh.dispose()
    this.mesh.geometry.dispose()
    this.material.dispose()
  }
}
