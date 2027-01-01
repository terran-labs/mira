/**
 * Procedural stone and glacier-ice drive-through arches (`data.arches`) with terrain-matched
 * slope-settled snow/rock shading and primitive Rapier colliders leaving the portal wide open (#21).
 *
 * Each arch is one welded skin with smooth normals, eroded by several sizes of relief; its
 * bedding, grain and crevices are drawn by the reef's stone (`stoneLook`). No facets.
 *
 * One persistent MeshStandardNodeMaterial (curved via `applyCurve`), zero textures, zero terrain
 * modifications. Colliders wrap cleanly across the torus seam in `syncColliders(px, pz)`.
 */
import * as THREE from 'three/webgpu'
import { Fn, If, attribute, float, mix, normalGeometry, positionWorld, uniform, vec3, vec4 } from 'three/tsl'
import type { System } from '../../core/Game'
import { drain } from '../../core/sliced'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import { retire } from '../../core/retire'
import { resolvedQualityProfile } from '../../core/quality'
import { applyCurve, horizonState, markStaticCurveTree } from '../curve'
import { stoneLook } from './BenthicReef'
import { createCaveRock } from './caves/rockMaterial'
import { type TerrainMaterial } from './material'
import { caveReliefNoise } from './springCaveLayout'
import type { HeightSampler } from './sampler'
import { worldArches, type ArchPlacement } from './archLayout'
import { freezeMatrix } from '../staticMatrix'

interface PlacedCollider {
  collider: RAPIER.Collider
  ox: number
  oy: number
  oz: number
}

interface ArchEntry {
  placement: ArchPlacement
  mesh: THREE.Mesh
  colliders: PlacedCollider[]
  colTileX: number
  colTileZ: number
  topAngle: number
  topAngleInvR: number
  span: number
  horizBase: number
  shDSq: number
}

const ARCH_SEG_U = 56
const ARCH_SIDES = 22
const ARCH_RING_COS = Array.from({ length: ARCH_SIDES }, (_, it) => Math.cos((it / ARCH_SIDES) * Math.PI * 2 + 0.35))
const ARCH_RING_SIN = Array.from({ length: ARCH_SIDES }, (_, it) => Math.sin((it / ARCH_SIDES) * Math.PI * 2 + 0.35))

function buildArchGeometry(a: ArchPlacement, sampler: HeightSampler): THREE.BufferGeometry {
  // Fine enough that the silhouette is a curve: 56 spans along the arch, 22 round it.
  const SEG_U = ARCH_SEG_U
  const SIDES = ARCH_SIDES
  const leftOffY = a.footLeftY - a.y - 6.5
  const rightOffY = a.footRightY - a.y - 6.5
  const pierCenter = a.halfSpan + a.pierRadius * 1.15
  const kneeY = a.archHeight * 0.45
  const crownY = a.archHeight + a.crownThick * 0.55
  const cosY = Math.cos(a.yaw)
  const sinY = Math.sin(a.yaw)
  const data = sampler.data
  const volcanicGrid = data.volcanic
  const res = data.resolution
  const maxIdx = res - 1
  const halfSize = data.size * 0.5
  const invCell = 1 / data.cell
  const centerSample = volcanicGrid[
    Math.min(maxIdx, Math.max(0, Math.round((a.z + halfSize) * invCell))) * res +
    Math.min(maxIdx, Math.max(0, Math.round((a.x + halfSize) * invCell)))
  ] ?? 0

  const centerAt = (u: number): THREE.Vector3 => {
    let cx = 0, cy = 0
    if (u < 0.26) {
      const k = 1 - u / 0.26 // 1 at base -> 0 at knee
      cx = -pierCenter * (1 + 0.1 * k)
      cy = kneeY + (leftOffY - kneeY) * k
    } else if (u > 0.74) {
      const k = (u - 0.74) / 0.26 // 0 at knee -> 1 at base
      cx = pierCenter * (1 + 0.1 * k)
      cy = kneeY + (rightOffY - kneeY) * k
    } else {
      const phi = ((u - 0.26) / 0.48) * Math.PI // 0..PI over vault
      cx = -Math.cos(phi) * pierCenter
      cy = kneeY + Math.sin(phi) * (crownY - kneeY)
    }
    const crownWeight = Math.sin(Math.PI * u)
    const wobbleZ = caveReliefNoise(cx * 0.08, cy * 0.08, u * 4, a.seed) * 0.85 * crownWeight
    return new THREE.Vector3(cx, cy, wobbleZ)
  }

  const centers: THREE.Vector3[] = new Array(SEG_U + 1)
  const invSegU = 1 / SEG_U
  for (let i = 0; i <= SEG_U; i++) centers[i] = centerAt(i * invSegU)

  const vertCount = (SEG_U + 1) * SIDES
  const pos = new Float32Array(vertCount * 3)
  // Pack (iceLook, ao, 0, volcanic) into `cavernData` vec4 to match cave-rock's vertex layout.
  const cavernData = new Float32Array(vertCount * 4)
  const indices = new Uint16Array(SEG_U * SIDES * 6)
  const tangent = new THREE.Vector3()
  const sideB = new THREE.Vector3(0, 0, 1)
  const radA = new THREE.Vector3()
  const invHalfArchH = 1 / (a.archHeight * 0.5)
  const iceVal = a.ice ? 1 : 0
  const archH88 = a.archHeight * 0.88
  const halfSegU = SEG_U * 0.5
  let pOff = 0

  for (let iu = 0; iu <= SEG_U; iu++) {
    const prev = centers[iu > 0 ? iu - 1 : 0]
    const next = centers[iu < SEG_U ? iu + 1 : SEG_U]
    tangent.copy(next).sub(prev).normalize()
    radA.crossVectors(tangent, sideB).normalize()
    const c = centers[iu]
    const u = iu * invSegU
    const crownMix = Math.sin(u * Math.PI) // 0 at feet -> 1 at crown
    const footMix = Math.pow(1 - crownMix, 1.8)
    const legRx = a.pierRadius * (0.98 + 0.44 * footMix)
    const crownRx = Math.max(1.6, a.crownThick * 0.82)
    const rxBase = legRx * (1 - crownMix * 0.4) + crownRx * (crownMix * 0.4)
    const rzBase = a.pierRadius * (1.02 + 0.45 * footMix + 0.12 * crownMix)
    const radX = radA.x * rxBase, radY = radA.y * rxBase, radZ = radA.z * rxBase
    // Ledge noise depends only on ring centre (c.x, c.y, u), not ring angle `it` (22x fewer calls).
    const ledge = caveReliefNoise(c.x * 0.15, c.y * 0.45, u * 5, a.seed + 41) * 0.12
    const innerSign = iu <= halfSegU ? 1 : -1
    const checkInner = c.y < archH88

    // One vertex for each place round the ring: the skin is welded where the ring closes, so
    // its smooth normals have no seam.
    for (let it = 0; it < SIDES; it++) {
      const cs = ARCH_RING_COS[it], sn = ARCH_RING_SIN[it]
      const ox = radX * cs
      const oy = radY * cs
      const oz = radZ * cs + sn * rzBase
      const px = c.x + ox, py = c.y + oy, pz = c.z + oz
      const crag = caveReliefNoise(px * 0.24 + 11, py * 0.28, pz * 0.24 - 7, a.seed + 17)
      // Erosion at three sizes: broad crags, beds that run flatter than they stand tall, and
      // hand-sized pitting. Their sum stays within what the old single crag reached.
      const beds = caveReliefNoise(px * 0.2 - 5, py * 1.15, pz * 0.2 + 3, a.seed + 59)
      const pits = caveReliefNoise(px * 0.75 + 23, py * 0.7, pz * 0.75 - 13, a.seed + 83)
      const disp = 1 + crag * 0.24 + beds * 0.07 + pits * 0.05 + ledge
      // Keep inner portal clearance intact so bold rock ridges only jut outward/upward.
      const safeDisp = checkInner && cs * innerSign > 0.25 ? (disp > 1.06 ? 1.06 : disp) : disp
      const vx = c.x + ox * safeDisp
      const vy = c.y + oy * safeDisp
      const vz = c.z + oz * safeDisp

      const wx = a.x + vx * cosY + vz * sinY
      const wz = a.z - vx * sinY + vz * cosY
      const aoT = (vy + 1) * invHalfArchH
      const ao = 0.7 + 0.3 * (aoT <= 0 ? 0 : aoT >= 1 ? 1 : aoT)
      const gz = Math.round((wz + halfSize) * invCell)
      const gx = Math.round((wx + halfSize) * invCell)
      const localVol = volcanicGrid[
        (gz < 0 ? 0 : gz > maxIdx ? maxIdx : gz) * res +
        (gx < 0 ? 0 : gx > maxIdx ? maxIdx : gx)
      ] ?? centerSample

      pos[pOff] = vx; pos[pOff + 1] = vy; pos[pOff + 2] = vz
      const cOff = (pOff / 3) * 4
      cavernData[cOff] = iceVal; cavernData[cOff + 1] = ao; cavernData[cOff + 2] = Math.min(12, Math.max(-4, a.y + vy - sampler.heightAt(wx, wz))); cavernData[cOff + 3] = localVol
      pOff += 3
    }
  }

  let idxOff = 0
  for (let iu = 0; iu < SEG_U; iu++) {
    const row0 = iu * SIDES, row1 = row0 + SIDES
    for (let it = 0; it < SIDES; it++) {
      const next = it + 1 < SIDES ? it + 1 : 0
      const aIdx = row0 + it
      const bIdx = row1 + it
      const cIdx = row0 + next
      const dIdx = row1 + next
      indices[idxOff++] = aIdx; indices[idxOff++] = bIdx; indices[idxOff++] = cIdx
      indices[idxOff++] = cIdx; indices[idxOff++] = bIdx; indices[idxOff++] = dIdx
    }
  }

  // Indexed, so every vertex takes the mean of the faces round it: a smooth eroded skin.
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  g.setAttribute('cavernData', new THREE.BufferAttribute(cavernData, 4))
  g.setIndex(new THREE.BufferAttribute(indices, 1))
  g.name = 'natural-arch-mesh'
  g.computeVertexNormals()
  g.computeBoundingBox()
  g.computeBoundingSphere()
  return g
}

export class NaturalArches implements System {
  private readonly group = new THREE.Group()
  private readonly material: THREE.MeshStandardNodeMaterial
  private readonly entries: ArchEntry[] = []
  private readonly sunLightTint = uniform(0.85)
  private drawDistance = 1600
  private enabled: boolean = Boolean(worldArches.value)
  private lastPlaceCamX = NaN
  private lastPlaceCamZ = NaN
  private lastPlaceHx = NaN
  private lastPlaceHz = NaN
  private lastPlaceInvR = NaN
  private lastPlaceEyeMargin = NaN
  private lastPlaceDraw = NaN
  private lastPlaceEnabled = false

  constructor(
    private readonly scene: THREE.Scene,
    private readonly world: RAPIER.World,
    private readonly sampler: HeightSampler,
    private readonly camera?: THREE.Camera,
    private readonly look?: TerrainMaterial,
    deferBuild = false,
  ) {
    this.group.name = 'natural-arches'
    this.group.visible = this.enabled

    if (look) {
      // Share cave-rock's GPURenderPipeline across caves and natural arches (~105 KB saved on land worlds).
      this.material = createCaveRock(look, { isArch: true }).material
    } else {
      const p = positionWorld
      const stone = stoneLook(p, { scale: 0.6, relief: 1.3, silt: 0.35 })
      const cavernData = attribute('cavernData', 'vec4')
      const iceLook = cavernData.x
      const ao = cavernData.y
      const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.88, metalness: 0.02 })
      if (resolvedQualityProfile() === 'mobile') mat.userData.leanFog = 'underwater'
      const rocky = float(1).sub(iceLook.mul(0.67)).toVar()
      const baseCol = vec3(0.55, 0.56, 0.58)
      const sGain = stone.gain.toVar()
      const sRough = stone.roughness.toVar()
      const archSurf = Fn(() => {
        const base = vec3(baseCol).toVar()
        const outRgb = base.mul(sGain).toVar()
        const outRough = float(sRough).toVar()
        If(iceLook.greaterThan(0.001), () => {
          const tinted = vec3(base).toVar()
          const iceW = iceLook.mul(this.sunLightTint).toVar()
          If(iceW.greaterThan(0.001), () => {
            const iceTint = mix(vec3(0.54, 0.78, 0.94), base, float(0.35).add(normalGeometry.y.max(0).mul(0.65)))
            tinted.assign(mix(base, iceTint, iceW))
          })
          outRgb.assign(tinted.mul(mix(vec3(1), sGain, rocky)))
          outRough.assign(mix(float(0.42), sRough, rocky))
        })
        return vec4(outRgb.mul(ao), outRough)
      })().toVar()
      mat.colorNode = archSurf.xyz
      mat.roughnessNode = archSurf.w
      mat.normalNode = stone.normal(rocky)
      applyCurve(mat)
      this.material = mat
    }

    // Placed once and re-seated across the seam in update(): kept out of the per-render matrix walk (staticMatrix.ts).
    freezeMatrix(this.group)
    scene.add(this.group)
    if (!deferBuild) this.rebuild()
  }

  setDrawDistance(metres: number): void {
    this.drawDistance = metres
  }

  private clear(): void {
    for (const entry of this.entries) {
      this.group.remove(entry.mesh)
      entry.mesh.geometry.dispose()
      retire(entry.mesh)
      for (const c of entry.colliders) {
        if (c.collider.isValid()) this.world.removeCollider(c.collider, true)
      }
    }
    this.entries.length = 0
  }

  rebuild(): void {
    drain(this.rebuildSteps())
  }

  *rebuildSteps(): Generator<void, void> {
    this.clear()
    const arches = this.sampler.data.arches ?? []
    if (!arches.length) {
      this.group.visible = false
      return
    }

    this.enabled = Boolean(worldArches.value)
    this.group.visible = this.enabled

    const qYaw = new THREE.Quaternion()
    const qRoll = new THREE.Quaternion()
    const qFinal = new THREE.Quaternion()
    const zAxis = new THREE.Vector3(0, 0, 1)
    const yAxis = new THREE.Vector3(0, 1, 0)

    for (const a of arches) {
      const geometry = buildArchGeometry(a, this.sampler)
      const mesh = new THREE.Mesh(geometry, this.material)
      mesh.castShadow = true
      mesh.receiveShadow = resolvedQualityProfile() !== 'mobile'
      mesh.name = 'natural-arch'
      mesh.userData.rigidCurveRoot = true
      mesh.rotation.y = a.yaw
      mesh.position.set(a.x, a.y, a.z)
      freezeMatrix(mesh)
      this.group.add(mesh)

      const cosY = Math.cos(a.yaw)
      const sinY = Math.sin(a.yaw)
      qYaw.setFromAxisAngle(yAxis, a.yaw)

      const bottomY = Math.min(a.footLeftY, a.footRightY) - a.y - 6.0
      const pierTopY = a.archHeight * 0.62
      const pierHy = Math.max(1.5, (pierTopY - bottomY) * 0.5)
      const pierLy = (pierTopY + bottomY) * 0.5
      const pierLx = a.halfSpan + a.pierRadius * 1.1
      const pierHx = a.pierRadius * 0.9
      const pierHz = a.pierRadius * 0.95

      const keystoneLy = a.archHeight + a.crownThick * 0.35
      const keystoneHx = a.halfSpan * 0.55
      const keystoneHy = a.crownThick * 0.52

      // Angled shoulder haunches connect pier tops to keystone ends while leaving center clearance untouched.
      const haunchStartX = pierLx - a.pierRadius * 0.15
      const haunchEndX = keystoneHx * 0.85
      const haunchDy = keystoneLy - pierTopY
      const haunchDx = haunchStartX - haunchEndX
      const haunchLen = Math.sqrt(haunchDx * haunchDx + haunchDy * haunchDy)
      const haunchTilt = Math.atan2(haunchDy, Math.max(0.5, haunchDx))
      const haunchMx = (haunchStartX + haunchEndX) * 0.5
      const haunchMy = (pierTopY + keystoneLy) * 0.5

      const specs: { lx: number; ly: number; lz: number; hx: number; hy: number; hz: number; roll: number }[] = [
        { lx: -pierLx, ly: pierLy, lz: 0, hx: pierHx, hy: pierHy, hz: pierHz, roll: 0 },
        { lx: pierLx, ly: pierLy, lz: 0, hx: pierHx, hy: pierHy, hz: pierHz, roll: 0 },
        { lx: -haunchMx, ly: haunchMy, lz: 0, hx: haunchLen * 0.5, hy: a.crownThick * 0.44, hz: pierHz * 0.92, roll: haunchTilt },
        { lx: haunchMx, ly: haunchMy, lz: 0, hx: haunchLen * 0.5, hy: a.crownThick * 0.44, hz: pierHz * 0.92, roll: -haunchTilt },
        { lx: 0, ly: keystoneLy, lz: 0, hx: keystoneHx, hy: keystoneHy, hz: pierHz * 0.95, roll: 0 },
      ]

      const colliders: PlacedCollider[] = []
      for (const spec of specs) {
        const ox = spec.lx * cosY + spec.lz * sinY
        const oz = -spec.lx * sinY + spec.lz * cosY
        qRoll.setFromAxisAngle(zAxis, spec.roll)
        qFinal.copy(qYaw).multiply(qRoll)
        const desc = RAPIER.ColliderDesc.cuboid(spec.hx, spec.hy, spec.hz)
          .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
          .setFriction(0.8)
          .setRotation({ x: qFinal.x, y: qFinal.y, z: qFinal.z, w: qFinal.w })
          .setTranslation(a.x + ox, a.y + spec.ly, a.z + oz)
        const collider = this.world.createCollider(desc)
        collider.setEnabled(this.enabled)
        colliders.push({ collider, ox, oy: spec.ly, oz })
      }

      const span = a.halfSpan + a.pierRadius * 2 + 4
      const shD = 1040 + span
      this.entries.push({
        placement: a,
        mesh,
        colliders,
        colTileX: a.x,
        colTileZ: a.z,
        topAngle: 0,
        topAngleInvR: -1,
        span,
        horizBase: 0,
        shDSq: shD * shD,
      })
      yield
    }
    markStaticCurveTree(this.group)
    this.syncX = this.syncZ = Infinity
    this.lastPlaceCamX = NaN
    this.place()
  }

  private syncEnabled(): boolean {
    const enabled = Boolean(worldArches.value)
    if (enabled === this.enabled) return enabled
    this.enabled = enabled
    this.group.visible = enabled
    for (const entry of this.entries) {
      for (const c of entry.colliders) {
        if (c.collider.isValid()) c.collider.setEnabled(enabled)
      }
    }
    return enabled
  }

  private syncX = Infinity
  private syncZ = Infinity
  private readonly colPos = { x: 0, y: 0, z: 0 }

  /** Shift Rapier colliders to the tile image nearest the player (`keepSeam()`). */
  syncColliders(px: number, pz: number): void {
    this.syncEnabled()
    if (!this.entries.length || !Number.isFinite(px + pz)) return
    if (Math.abs(px - this.syncX) < 6 && Math.abs(pz - this.syncZ) < 6) return
    this.syncX = px
    this.syncZ = pz
    const size = this.sampler.data.size
    const halfSize = size * 0.5
    const invSize = 1 / size
    const pos = this.colPos
    for (const entry of this.entries) {
      const m = entry.placement
      const dmx = m.x - px, dmz = m.z - pz
      const wx = dmx > halfSize || dmx < -halfSize ? m.x - size * Math.round(dmx * invSize) : m.x
      const wz = dmz > halfSize || dmz < -halfSize ? m.z - size * Math.round(dmz * invSize) : m.z
      if (wx === entry.colTileX && wz === entry.colTileZ) continue
      entry.colTileX = wx
      entry.colTileZ = wz
      for (const c of entry.colliders) {
        if (c.collider.isValid()) { pos.x = wx + c.ox; pos.y = m.y + c.oy; pos.z = wz + c.oz; c.collider.setTranslation(pos) }
      }
    }
  }

  private place(): void {
    if (!this.entries.length || !this.camera) return
    const cam = this.camera.position
    const hs = horizonState()
    const hsInvR = hs.invR
    if (
      cam.x === this.lastPlaceCamX && cam.z === this.lastPlaceCamZ
      && hs.x === this.lastPlaceHx && hs.z === this.lastPlaceHz
      && hsInvR === this.lastPlaceInvR && hs.eyeAngleMargin === this.lastPlaceEyeMargin
      && this.drawDistance === this.lastPlaceDraw && this.enabled === this.lastPlaceEnabled
    ) return
    this.lastPlaceCamX = cam.x; this.lastPlaceCamZ = cam.z
    this.lastPlaceHx = hs.x; this.lastPlaceHz = hs.z
    this.lastPlaceInvR = hsInvR; this.lastPlaceEyeMargin = hs.eyeAngleMargin
    this.lastPlaceDraw = this.drawDistance; this.lastPlaceEnabled = this.enabled
    const size = this.sampler.data.size
    const halfSize = size * 0.5
    const invSize = 1 / size
    const camX = cam.x, camZ = cam.z
    const hsR = hs.R
    const eyeDist = hsInvR > 0 ? hs.eyeAngleMargin * hsR : 0
    const seaDist = hsInvR > 0 ? hs.seaHorizonAngle * hsR : 0
    const hsX = hs.x, hsZ = hs.z
    const drawDist = this.drawDistance
    const enabled = this.enabled
    const entries = this.entries
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]
      const a = entry.placement
      const dax = a.x - camX, daz = a.z - camZ
      const wx = dax > halfSize || dax < -halfSize ? a.x - size * Math.round(dax * invSize) : a.x
      const wz = daz > halfSize || daz < -halfSize ? a.z - size * Math.round(daz * invSize) : a.z
      if (entry.mesh.position.x !== wx || entry.mesh.position.z !== wz || entry.mesh.position.y !== a.y) {
        entry.mesh.position.set(wx, a.y, wz)
        entry.mesh.updateMatrix()
      }
      const span = entry.span
      const dx = wx - camX, dz = wz - camZ, distSq = dx * dx + dz * dz
      const maxD = drawDist + span
      let visible = enabled && distSq <= maxD * maxD
      if (visible && hsInvR > 0) {
        const top = a.y + a.archHeight + a.crownThick + 12
        let maxDist: number
        if (top > 0) {
          if (entry.topAngleInvR !== hsInvR) {
            entry.topAngleInvR = hsInvR
            entry.topAngle = Math.acos(hsR / (hsR + top + 2))
            entry.horizBase = entry.topAngle * hsR + span + 6
          }
          maxDist = eyeDist + entry.horizBase
        } else {
          maxDist = seaDist + span + 6
        }
        const hdx = wx - hsX, hdz = wz - hsZ
        if (hdx * hdx + hdz * hdz > maxDist * maxDist) visible = false
      }
      entry.mesh.visible = visible
      entry.mesh.castShadow = distSq <= entry.shDSq
    }
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    for (const entry of this.entries) yield entry.mesh
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  update(): void {
    if (!this.entries.length) return
    this.syncEnabled()
    this.place()
  }

  dispose(): void {
    this.clear()
    this.material.dispose()
    this.scene.remove(this.group)
  }
}
