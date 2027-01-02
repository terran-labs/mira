import { softenParticle } from '../../fx/softDepth'
import * as THREE from 'three/webgpu'
import { Fn, If, abs, attribute, dot, float, max, min, mix, normalView, positionGeometry, positionViewDirection, smoothstep, uniform, uv, vec3 } from 'three/tsl'
import { defineParam, localizedThermals, worldSeed } from '../../../shared/params'
import { nearestImage } from '../../../shared/wrap'
import type { Game, System } from '../../core/Game'
import { retire } from '../../core/retire'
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

/**
 * Where a mote stands round the axis, how high it starts and how fast it climbs are three separate
 * choices. Never step two of them by the golden ratio: its steps of 0.382 and 0.618 add up to one,
 * so height followed bearing and a column was drawn as one curved line of dots (#1449). The start
 * heights step by the plastic number, which stays even beside the golden angle; the pace is a hash.
 */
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
  const h0 = Math.sin(i * 12.9898 + 391.165) * 43758.5453
  SP_RATE[i] = 0.75 + 0.5 * (h0 - Math.floor(h0))
  SP_PHASE_OFF[i] = i * 0.7548776662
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
// Centre xyz, the planar basis (xx, xy, yy; yx is always -xy), and linear RGB.
const PLUME_STRIDE = 9
function plumeGeometry(records: THREE.InstancedInterleavedBuffer): THREE.InstancedBufferGeometry {
  const plane = new THREE.PlaneGeometry()
  const geometry = new THREE.InstancedBufferGeometry().copy(plane as unknown as THREE.InstancedBufferGeometry)
  plane.dispose()
  geometry.setAttribute('plumeCentre', new THREE.InterleavedBufferAttribute(records, 3, 0))
  geometry.setAttribute('plumeBasis', new THREE.InterleavedBufferAttribute(records, 3, 3))
  geometry.setAttribute('color', new THREE.InterleavedBufferAttribute(records, 3, 6))
  geometry.instanceCount = 0
  return geometry
}

export class ThermalPlumes implements System {
  private time = 0
  private readonly calibrated = uniform(0)
  private readonly plumeGain = uniform(0.23)
  private readonly material = new THREE.MeshBasicNodeMaterial({
    color: 0xffffff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
  })
  private readonly plumeData = new THREE.InstancedInterleavedBuffer(
    new Float32Array(12 * Math.max(flecks, SPARKLE.count) * PLUME_STRIDE), PLUME_STRIDE,
  ).setUsage(THREE.StreamDrawUsage)
  private readonly mesh = new THREE.Mesh(plumeGeometry(this.plumeData), this.material)
  private readonly cameraRight = uniform(new THREE.Vector3(1, 0, 0))
  private readonly cameraUp = uniform(new THREE.Vector3(0, 1, 0))
  private readonly tint = new THREE.Color()
  private readonly bubbles = new THREE.InstancedMesh(
    new THREE.SphereGeometry(1, 12, 8),
    (() => {
      const mat = new THREE.MeshBasicNodeMaterial({
        color: 0xb6d9d0, transparent: true, opacity: 0.32, depthWrite: false,
      })
      // Crisp glassy Fresnel rim + soft top sheen; routes through lightweight fxFog instead of full PBR/caustics/Mire.
      const ndv = abs(dot(normalView, positionViewDirection)).clamp(0, 1)
      const rim = float(1).sub(ndv)
      const fresnel = rim.mul(rim)
      mat.colorNode = mix(vec3(0.55, 0.78, 0.74), vec3(0.92, 0.99, 0.98), fresnel.mul(0.75).add(normalView.y.max(0).mul(0.25)))
      mat.opacityNode = float(0.16).add(fresnel.mul(0.38))
      softenParticle(mat, .07)
      return mat
    })(),
    12 * 8,
  )
  private readonly point = new THREE.Object3D()
  private disposed = false

  constructor(private readonly game: Game, private readonly terrain: Terrain, private readonly sunDirection: THREE.Vector3) {
    const centre = attribute('plumeCentre', 'vec3')
    const basis = attribute('plumeBasis', 'vec3')
    this.material.positionNode = Fn(() => {
      const dx = positionGeometry.x.mul(basis.x).sub(positionGeometry.y.mul(basis.y))
      const dy = positionGeometry.x.mul(basis.y).add(positionGeometry.y.mul(basis.z))
      return centre.add(this.cameraRight.mul(dx)).add(this.cameraUp.mul(dy))
    })()
    this.material.vertexColors = true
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
          const core = float(1).sub(smoothstep(0, 0.3, d))
          const fade = float(1).sub(d).toVar()
          const fade2 = fade.mul(fade).toVar()
          const halo = fade2.mul(fade).mul(0.07)
          const cross = min(abs(local.x), abs(local.y))
          const ray = float(1).sub(smoothstep(0, 0.045, cross)).mul(fade2).mul(0.45)
          out.assign(max(core, ray).add(halo).mul(this.plumeGain))
        }).Else(() => {
          out.assign(float(1).sub(smoothstep(0.02, 0.5, d2.sqrt())).mul(this.plumeGain))
        })
      })
      return out
    })()
    softenParticle(this.material, .12)
    this.mesh.name = 'thermal-plumes'
    applyCurve(this.material)
    this.mesh.frustumCulled = false
    registerAcrossWater(this.mesh, 'above')
    this.bubbles.name = 'thermal-bubbles'
    this.bubbles.instanceMatrix.setUsage(THREE.StreamDrawUsage)
    this.bubbles.frustumCulled = false
    applyCurve(this.bubbles.material)
    registerAcrossWater(this.bubbles, 'above')
    this.mesh.visible = false
    this.bubbles.visible = false
    game.scene.add(this.mesh, this.bubbles)
    this.update(0)
  }

  update(dt: number): void {
    if (this.disposed) return
    if (Number.isFinite(dt) && dt > 0) this.time += dt
    const columns = atmosphereValue() > 0.05 && thermals.value > 0 ? thermalColumns(this.terrain, worldSeed.value) : null
    if (!columns?.length && this.mesh.geometry.instanceCount === 0 && this.bubbles.count === 0) return
    const localized = localizedThermals.value > 0
    this.calibrated.value = localized ? 1 : 0
    this.plumeGain.value = localized ? 1 : 0.23
    const camera = this.game.camera
    let count = 0
    let bubbleCount = 0
    const maxPlumes = 12 * Math.max(flecks, SPARKLE.count)
    const maxBubbles = 12 * 8
    const camPos = camera.position
    if (columns?.length && Number.isFinite(camPos.x) && Number.isFinite(camPos.y) && Number.isFinite(camPos.z)) {
      const size = this.terrain.wrapSize
      const camX = camPos.x, camZ = camPos.z
      // All quads face the game camera, including when an auxiliary camera draws this scene.
      this.cameraRight.value.set(1, 0, 0).applyQuaternion(camera.quaternion)
      this.cameraUp.value.set(0, 1, 0).applyQuaternion(camera.quaternion)
      const records = this.plumeData.array
      const bubMat = this.bubbles.instanceMatrix.array as Float32Array
      const pPos = this.point.position
      const halfSize = size ? size * 0.5 : 0
      const thermGain = thermals.value
      const camY = camPos.y
      // The world's light: its biome's tint by day, a cooler and fainter glint at night.
      const sunY = Number.isFinite(this.sunDirection.y) ? this.sunDirection.y : 0
      const day = Math.min(1, Math.max(0, (sunY + 0.05) * 4))
      const look = SPARKLE_TINT[terrainLook.value] ?? SPARKLE_TINT[1]
      const sparkleGain = SPARKLE.gain * thermalSparkle.value * Math.min(1, thermals.value) * (0.35 + 0.65 * day)
      const sparkleScale = thermalSparkleSize.value
      const nightMix = (1 - day) * 0.6
      const regTint = this.tint.copy(look).lerp(SPARKLE_NIGHT, nightMix)
      const regTintR = regTint.r, regTintG = regTint.g, regTintB = regTint.b
      const steamTint = this.tint.copy(look).lerp(SPARKLE_STEAM, 0.4).lerp(SPARKLE_NIGHT, nightMix)
      const steamTintR = steamTint.r, steamTintG = steamTint.g, steamTintB = steamTint.b
      for (let ci = 0; ci < columns.length; ci++) {
        const c = columns[ci]
        let x = c.x, z = c.z
        if (size) {
          const rx = x - camX, rz = z - camZ
          if (rx < -halfSize || rx >= halfSize) x = nearestImage(x, camX, size)
          if (rz < -halfSize || rz >= halfSize) z = nearestImage(z, camZ, size)
        }
        const dx = x - camX, dz = z - camZ
        if (dx * dx + dz * dz > 78400) continue
        if (c.hotSpring && bubbleCount + 8 <= maxBubbles) {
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
          for (let i = 0; i < SP_COUNT && count < maxPlumes; i++) {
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
            const o = count * PLUME_STRIDE
            records[o] = px; records[o + 1] = py; records[o + 2] = pz
            records[o + 3] = cr; records[o + 4] = sr; records[o + 5] = cr
            records[o + 6] = tintR * light; records[o + 7] = tintG * light; records[o + 8] = tintB * light
            count++
          }
          continue
        }
        for (let i = 0; i < flecks && count < maxPlumes; i++) {
          const angle = i * 2.4 + c.x
          const phase = (this.time * (0.09 + (i % 3) * 0.02) + i * 0.618) % 1
          plumePosition(c, i, flecks, angle, phase, false, pPos)
          const width = Math.sin(Math.PI * phase) * thermGain
          const ember = i % 3 === 0
          const sx = width * (ember ? 0.17 : 0.7), sy = width * (ember ? 0.26 : 2.1)
          const o = count * PLUME_STRIDE
          records[o] = pPos.x + offX; records[o + 1] = pPos.y; records[o + 2] = pPos.z + offZ
          records[o + 3] = sx; records[o + 4] = 0; records[o + 5] = sy
          records[o + 6] = col.r; records[o + 7] = col.g; records[o + 8] = col.b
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
    this.mesh.geometry.instanceCount = count
    this.mesh.visible = count > 0
    if (count) {
      this.plumeData.clearUpdateRanges()
      this.plumeData.addUpdateRange(0, count * PLUME_STRIDE)
      this.plumeData.needsUpdate = true
    }
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    if (atmosphereValue() <= 0.05) return
    const cols = thermalColumns(this.terrain, worldSeed.value)
    if (cols.length > 0) yield this.mesh
    if (cols.some(c => c.hotSpring)) yield this.bubbles
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    unregisterAcrossWater(this.bubbles)
    this.bubbles.removeFromParent()
    this.bubbles.dispose()
    this.bubbles.geometry.dispose()
    this.bubbles.material.dispose()
    unregisterAcrossWater(this.mesh)
    this.mesh.removeFromParent()
    this.mesh.geometry.dispose()
    this.material.dispose()
    retire(this.mesh, this.bubbles)
  }
}
