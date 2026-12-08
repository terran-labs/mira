/**
 * Procedural visual pad marking each planet's designated materialization point (Pad 0,
 * at the foot of the volcano road). Zero external models or bitmaps: 1 beveled deck mesh
 * with procedural rings and direction chevron, plus 1 additive rising shimmer mote layer.
 * Built once and updated on terrain regeneration with zero shader recompilation.
 */
import * as THREE from 'three/webgpu'
import {
  Fn, If, abs, atan, attribute, float, fract, length, max, mix, mx_noise_float, positionLocal,
  positionView, uniform, uv, vec2, vec3,
} from 'three/tsl'
import { padMoteRadius, padMoteSpeed } from '../../vehicles/effects/materializeParams'
import type { System } from '../../core/Game'
import { applyCurve, horizonState, markStaticCurveTree } from '../curve'
import { seaLevel } from '../seaLevel'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import type { HeightSampler } from './sampler'
import { PAD_DECK_RADIUS } from './roadConstants'
import { materializationPointOf } from './spawn'
import { freezeMatrix } from '../staticMatrix'

const PAD_OUTER_RADIUS = PAD_DECK_RADIUS
const MOTE_COUNT = 18

function hash(i: number): number {
  let n = Math.imul(i + 1, 0x45d9f3b)
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b)
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296
}

/** Build the low-profile beveled disc geometry once in local XZ coordinates (-Z faces heading). */
function buildPadGeometry(): THREE.BufferGeometry {
  const segs = 48
  const rings: { r: number; y: number }[] = [
    { r: 0.0, y: 0.036 },
    { r: 1.5, y: 0.036 },
    { r: 2.1, y: 0.026 },
    { r: 4.5, y: 0.026 },
    { r: 5.15, y: 0.052 },
    { r: 5.65, y: 0.048 },
    { r: PAD_OUTER_RADIUS, y: -0.025 },
  ]
  const ringCount = rings.length
  const vertCount = 1 + (ringCount - 1) * segs
  const positions = new Float32Array(vertCount * 3)
  const indices = new Uint16Array(segs * 3 + (ringCount - 2) * segs * 6)
  // Precompute unit circle trig once across all concentric rings.
  const cosTable = new Float32Array(segs)
  const sinTable = new Float32Array(segs)
  const step = (Math.PI * 2) / segs
  for (let s = 0; s < segs; s++) {
    const a = s * step
    cosTable[s] = Math.cos(a)
    sinTable[s] = Math.sin(a)
  }
  // Center vertex
  positions[0] = 0; positions[1] = rings[0].y; positions[2] = 0
  let p = 3
  for (let ri = 1; ri < ringCount; ri++) {
    const { r, y } = rings[ri]
    for (let s = 0; s < segs; s++) {
      positions[p++] = cosTable[s] * r
      positions[p++] = y
      positions[p++] = sinTable[s] * r
    }
  }
  // Center fan (CCW looking from +Y -> normal +Y)
  let ii = 0
  for (let s = 0; s < segs; s++) {
    const a = 1 + s
    const b = 1 + (s + 1 === segs ? 0 : s + 1)
    indices[ii++] = 0; indices[ii++] = b; indices[ii++] = a
  }
  // Concentric quad bands
  for (let ri = 1; ri < ringCount - 1; ri++) {
    const row0 = 1 + (ri - 1) * segs
    const row1 = 1 + ri * segs
    for (let s = 0; s < segs; s++) {
      const n = s + 1 === segs ? 0 : s + 1
      const i00 = row0 + s, i01 = row0 + n
      const i10 = row1 + s, i11 = row1 + n
      indices[ii++] = i00; indices[ii++] = i01; indices[ii++] = i11
      indices[ii++] = i00; indices[ii++] = i11; indices[ii++] = i10
    }
  }
  const geom = new THREE.BufferGeometry()
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geom.setIndex(new THREE.BufferAttribute(indices, 1))
  geom.computeVertexNormals()
  return geom
}

export class MaterializationPad implements System {
  private readonly group = new THREE.Group()
  private readonly padMaterial: THREE.MeshStandardNodeMaterial
  private readonly fxMaterial: THREE.SpriteNodeMaterial
  private readonly padMesh: THREE.Mesh
  private readonly fxMesh: THREE.Mesh
  private clockSec = 0
  private readonly moteClock = uniform(0)
  private readonly moteRadius = uniform(padMoteRadius.value)
  private readonly fxActive = uniform(1)
  private readonly fxColor = uniform(new THREE.Color(0x5ae8ff))
  private readonly padEmit = uniform(new THREE.Color(0x5ae8ff).multiplyScalar(0.82 * 1.6))
  private pad = { x: 0, y: 14, z: 0, heading: 0 }
  private drawDistance = 1600

  constructor(
    private readonly scene: THREE.Scene,
    private readonly sampler: HeightSampler,
    private readonly camera?: THREE.Camera,
  ) {
    this.group.name = 'materialization-pad'
    this.group.userData.rigidCurveRoot = true

    const padGeom = buildPadGeometry()
    const mat = new THREE.MeshStandardNodeMaterial({
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    })
    const pos = positionLocal
    const hermite = (x: THREE.Node<'float'>, e0: number, invSpan: number): THREE.Node<'float'> => {
      const t = (e0 === 0 ? x.mul(invSpan) : x.sub(e0).mul(invSpan)).clamp(0, 1).toVar()
      return t.mul(t).mul(float(3).sub(t.mul(2)))
    }
    const invHermite = (x: THREE.Node<'float'>, e1: number, invSpan: number): THREE.Node<'float'> =>
      float(1).sub(hermite(x, e1, invSpan))
    const r = length(vec2(pos.x, pos.z)).toVar()
    // Distance-guard deck micro-grain past 40..80 m where it falls below a pixel; evaluate fade per vertex without sqrt outside band.
    const grainFade = Fn(() => {
      const vLen2 = positionView.dot(positionView).toVar()
      const f = float(0).toVar()
      If(vLen2.lessThan(6400), () => {
        If(vLen2.lessThanEqual(1600), () => { f.assign(1) })
          .Else(() => { f.assign(invHermite(vLen2.sqrt(), 40, 0.025)) })
      })
      return f
    })().toVarying('vPadGrainFade')
    const grain = Fn(() => {
      const out = float(0).toVar()
      const fade = grainFade.toVar()
      If(fade.greaterThan(0.001), () => {
        out.assign(mx_noise_float(pos.mul(1.8)).mul(0.08).mul(fade))
      })
      return out
    })().toVar()

    // Perimeter glowing ring at r = 5.15 m broken by 8 clean sector ticks (skip Hermites and atan outside ring band).
    const outerInlay = Fn(() => {
      const out = float(0).toVar()
      const dr = r.sub(5.15).abs().toVar()
      If(dr.lessThan(0.16), () => {
        const ringW = float(1).toVar()
        If(dr.greaterThan(0.06), () => { ringW.assign(invHermite(dr, 0.06, 10)) })
        const angle = atan(pos.x, pos.z)
        const sectorPhase = fract(angle.mul(4 / Math.PI).add(0.5)).sub(0.5).abs().toVar()
        If(sectorPhase.greaterThan(0.04), () => {
          If(sectorPhase.lessThan(0.08), () => { out.assign(ringW.mul(hermite(sectorPhase, 0.04, 25))) })
            .Else(() => { out.assign(ringW) })
        })
      })
      return out
    })()
    // Inner target ring at r = 1.85 m and forward exit chevron pointing toward -Z (volcano road).
    const innerRing = Fn(() => {
      const out = float(0).toVar()
      const dr = r.sub(1.85).abs().toVar()
      If(dr.lessThan(0.12), () => {
        If(dr.greaterThan(0.04), () => { out.assign(invHermite(dr, 0.04, 12.5)) })
          .Else(() => { out.assign(1) })
      })
      return out
    })()
    const chevron = Fn(() => {
      const out = float(0).toVar()
      const absPosX = abs(pos.x).toVar()
      If(pos.z.lessThanEqual(-2.6).and(absPosX.lessThanEqual(1.35)), () => {
        const fwdDist = abs(pos.z.add(4.2).sub(absPosX.mul(0.85))).toVar()
        If(fwdDist.lessThan(0.16), () => {
          If(fwdDist.greaterThan(0.06), () => { out.assign(invHermite(fwdDist, 0.06, 10)) })
            .Else(() => { out.assign(1) })
        })
      })
      return out
    })()

    const inlay = max(max(outerInlay, innerRing.mul(0.8)), chevron).toVar()
    // Rise [4.5, 5.65] and fall [5.65, PAD_OUTER_RADIUS] meet at 5.65 without overlapping; skip inside r <= 4.5.
    const trimMask = Fn(() => {
      const m = float(0).toVar()
      If(r.greaterThan(4.5).and(r.lessThan(PAD_OUTER_RADIUS)), () => {
        If(r.lessThan(5.65), () => { m.assign(hermite(r, 4.5, 1 / 1.15)) })
          .Else(() => { m.assign(invHermite(r, 5.65, 1 / (PAD_OUTER_RADIUS - 5.65))) })
      })
      return m
    })().toVar()
    const deckColor = mix(vec3(0.11, 0.13, 0.16), vec3(0.22, 0.25, 0.29), trimMask).mul(grain.add(1))
    mat.colorNode = mix(deckColor, this.fxColor, inlay.mul(0.45))
    mat.roughnessNode = mix(float(0.76), float(0.28), max(trimMask, inlay)).add(grain.mul(0.5))
    mat.metalnessNode = mix(float(0.12), float(0.55), trimMask)
    // Single CPU-scaled emissive uniform avoids a uniform-only vec3 varying across the pad mesh.
    mat.emissiveNode = this.padEmit.mul(inlay)
    applyCurve(mat)
    this.padMaterial = mat

    const padMesh = new THREE.Mesh(padGeom, mat)
    padMesh.name = 'materialization-pad-deck'
    padMesh.receiveShadow = true
    padMesh.castShadow = false
    freezeMatrix(padMesh)
    this.group.add(padMesh)
    this.padMesh = padMesh

    // Restrained vertical shimmer motes drifting upward along the pad perimeter ring.
    const seeds = new Float32Array(MOTE_COUNT * 3)
    for (let i = 0; i < MOTE_COUNT; i++) {
      seeds[i * 3] = hash(i * 3 + 17)
      seeds[i * 3 + 1] = hash(i * 3 + 18)
      seeds[i * 3 + 2] = hash(i * 3 + 19)
    }
    const plane = new THREE.PlaneGeometry(1, 1)
    const fxGeom = new THREE.InstancedBufferGeometry().copy(plane as unknown as THREE.InstancedBufferGeometry)
    plane.dispose()
    fxGeom.instanceCount = MOTE_COUNT
    fxGeom.setAttribute('moteSeed', new THREE.InstancedBufferAttribute(seeds, 3))

    const mSeed = attribute('moteSeed', 'vec3')
    const age = fract(this.moteClock.mul(1 / 4.2).add(mSeed.x)).toVar()
    const moteAngle = mSeed.y.mul(Math.PI * 2).add(age.mul(1.2)).toVar()
    const rad = this.moteRadius.add(mSeed.z.mul(0.55)).toVar()
    const rise = float(0.25).add(age.mul(5.2))
    const fxMat = new THREE.SpriteNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
    fxMat.positionNode = vec3(moteAngle.cos().mul(rad), rise, moteAngle.sin().mul(rad))
    // Only the per-mote age fade varies across instances; branch non-overlapping rise/fall Hermites
    // and collapse faded/inactive motes to zero-area quads at the vertex stage.
    const padMoteAlphaV = Fn(() => {
      const f = float(1).toVar()
      If(age.lessThan(0.18), () => { f.assign(hermite(age, 0, 1 / 0.18)) })
        .ElseIf(age.greaterThan(0.55), () => { f.assign(invHermite(age, 0.55, 1 / 0.45)) })
      return f.mul(0.42).mul(this.fxActive)
    })().toVar()
    const vPadMoteAlpha = padMoteAlphaV.toVarying('vPadMoteAlpha')
    const sz = padMoteAlphaV.greaterThan(0.001).select(float(0.32).add(mSeed.z.mul(0.28)), float(0)).toVar()
    fxMat.scaleNode = vec2(sz, sz)
    const moteUv = uv().sub(0.5)
    fxMat.opacityNode = Fn(() => {
      const out = float(0).toVar()
      If(vPadMoteAlpha.greaterThan(0.001), () => {
        const mu = moteUv.toVar()
        const r2 = mu.dot(mu).toVar()
        If(r2.lessThan(0.25), () => {
          If(r2.lessThanEqual(0.0025), () => { out.assign(vPadMoteAlpha) })
            .Else(() => {
              const d = invHermite(r2.sqrt(), 0.05, 1 / 0.45).toVar()
              out.assign(d.mul(d).mul(vPadMoteAlpha))
            })
        })
      })
      return out
    })()
    const moteColor = new THREE.Color(0x5ae8ff).lerp(new THREE.Color(1, 1, 1), 0.25)
    fxMat.colorNode = vec3(moteColor.r, moteColor.g, moteColor.b)
    applyCurve(fxMat)
    this.fxMaterial = fxMat

    const fxMesh = new THREE.Mesh(fxGeom, fxMat)
    fxMesh.frustumCulled = false
    fxMesh.renderOrder = 2
    fxMesh.name = 'materialization-pad-motes'
    registerAcrossWater(fxMesh, 'above')
    freezeMatrix(fxMesh)
    this.group.add(fxMesh)
    this.fxMesh = fxMesh
    fxMesh.visible = false

    // Turned and placed per world and re-seated across the seam in place(): each change calls
    // updateMatrix(), and otherwise it stays out of the per-render matrix walk (staticMatrix.ts).
    freezeMatrix(this.group)
    scene.add(this.group)
    markStaticCurveTree(this.group)
    this.rebuild()
  }

  rebuild(): void {
    const spot = materializationPointOf(this.sampler)
    const groundY = this.sampler.heightAt(spot.x, spot.z)
    this.pad = { x: spot.x, y: groundY, z: spot.z, heading: spot.heading }
    this.topAngleInvR = -1
    this.lastPlaceCamX = NaN
    this.group.rotation.y = spot.heading
    this.group.updateMatrix()
    this.place()
  }

  setArrivalGlow(strength: number): void {
    this.fxActive.value = strength > 0 && this.pad.y >= seaLevel() - 0.15 ? strength : 0
    this.fxMesh.visible = this.fxActive.value > 0
  }

  setDrawDistance(metres: number): void {
    this.drawDistance = metres
  }

  private horizBase = 0
  private topAngleInvR = -1
  private lastPlaceCamX = NaN
  private lastPlaceCamZ = NaN
  private lastPlaceHx = NaN
  private lastPlaceHz = NaN
  private lastPlaceInvR = NaN
  private lastPlaceEyeMargin = NaN
  private lastPlaceDraw = NaN

  private place(): void {
    if (!this.camera) {
      this.group.position.set(this.pad.x, this.pad.y, this.pad.z)
      this.group.updateMatrix()
      this.group.visible = true
      return
    }
    const cam = this.camera.position
    const hs = horizonState()
    if (
      cam.x === this.lastPlaceCamX && cam.z === this.lastPlaceCamZ
      && hs.x === this.lastPlaceHx && hs.z === this.lastPlaceHz
      && hs.invR === this.lastPlaceInvR && hs.eyeAngleMargin === this.lastPlaceEyeMargin
      && this.drawDistance === this.lastPlaceDraw
    ) return
    this.lastPlaceCamX = cam.x; this.lastPlaceCamZ = cam.z
    this.lastPlaceHx = hs.x; this.lastPlaceHz = hs.z
    this.lastPlaceInvR = hs.invR; this.lastPlaceEyeMargin = hs.eyeAngleMargin
    this.lastPlaceDraw = this.drawDistance
    const size = this.sampler.data.size, half = size * 0.5, invSize = 1 / size
    const relX = this.pad.x - cam.x, relZ = this.pad.z - cam.z
    const wx = relX > half || relX < -half ? this.pad.x - size * Math.round(relX * invSize) : this.pad.x
    const wz = relZ > half || relZ < -half ? this.pad.z - size * Math.round(relZ * invSize) : this.pad.z
    if (this.group.position.x !== wx || this.group.position.z !== wz || this.group.position.y !== this.pad.y) {
      this.group.position.set(wx, this.pad.y, wz)
      this.group.updateMatrix()
    }
    const dx = wx - cam.x, dz = wz - cam.z, distSq = dx * dx + dz * dz
    const maxD = this.drawDistance + PAD_OUTER_RADIUS
    let visible = distSq <= maxD * maxD
    if (visible && hs.invR > 0) {
      const top = this.pad.y + 6
      let maxDist: number
      if (top > 0) {
        if (this.topAngleInvR !== hs.invR) {
          this.topAngleInvR = hs.invR
          this.horizBase = Math.acos(hs.R / (hs.R + top + 2)) * hs.R + PAD_OUTER_RADIUS + 4
        }
        maxDist = hs.eyeAngleMargin * hs.R + this.horizBase
      } else {
        maxDist = hs.seaHorizonAngle * hs.R + PAD_OUTER_RADIUS + 4
      }
      const hdx = wx - hs.x, hdz = wz - hs.z
      if (hdx * hdx + hdz * hdz > maxDist * maxDist) visible = false
    }
    this.group.visible = visible
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    yield this.padMesh
    yield this.fxMesh
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  update(dt: number): void {
    this.clockSec += dt
    this.place()
    if (!this.group.visible) return
    const breathScale = (Math.sin(this.clockSec * 1.6) * 0.18 + 0.82) * 1.6
    const fc = this.fxColor.value
    this.padEmit.value.setRGB(fc.r * breathScale, fc.g * breathScale, fc.b * breathScale)
    if (this.fxMesh.visible) {
      this.moteClock.value += dt * padMoteSpeed.value
      this.moteRadius.value = padMoteRadius.value
    }
  }

  dispose(): void {
    unregisterAcrossWater(this.fxMesh)
    this.padMesh.geometry.dispose()
    this.fxMesh.geometry.dispose()
    this.padMaterial.dispose()
    this.fxMaterial.dispose()
    this.scene.remove(this.group)
  }
}
