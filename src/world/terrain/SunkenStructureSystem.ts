/**
 * Draws the sunken structures on an ocean world's bed (`buildSunkenLayout`), their deep glow,
 * and keeps their Rapier colliders. Zero models or bitmaps: each wreck and its glow is built at
 * run time from its site's seed (sunkenStructures.ts). A glow has the shape of its host (#225,
 * docs/ART-STYLE.md section 7): the upright structures carry a column of light, and a ring gate
 * carries a soft light that plays inside its bore and nowhere else. All structures share one
 * solid material, one additive column material and one additive aura material, so shader work
 * compiles once at startup.
 */
import { softenParticle } from '../../fx/softDepth'
import * as THREE from 'three/webgpu'
import {
  Fn, If, attribute, cos, float, mix, positionGeometry, positionView, sin, uniform, uv, vec2, vec3,
} from 'three/tsl'
import { fastNoise3 } from '../../core/shaderF16'
import type { System } from '../../core/Game'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import { retire } from '../../core/retire'
import { applyCurve, horizonState, markStaticCurveTree } from '../curve'
import { seaLevel, seaSettled } from '../seaLevel'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { waterClarity } from '../water/params'
import { solidGeometry } from './BenthicReef'
import { sharedArchitecturalSolidMaterial, type ArchitecturalSolidState } from './MonumentSystem'
import { nightVisNode } from './bioGlow'
import { MONUMENT_ACCENT_HEX } from './monumentShapes'
import { type GroundTiles, sameValue } from './groundTiles'
import type { HeightSampler } from './sampler'
import { worldSeaKind } from './settings'
import {
  SUNKEN_KIND, SUNKEN_MARKER_COLOR, buildDistantStarship, buildSunkenLayout, buildSunkenShape, starshipRearTunnel, worldSunkenGlow,
  type SunkenSite,
} from './sunkenStructures'
import { freezeMatrix } from '../staticMatrix'

interface Placed {
  site: SunkenSite
  mesh: THREE.Mesh
  wreckLod: { near: THREE.BufferGeometry; far: THREE.BufferGeometry } | null
  beam: THREE.Mesh | null
  tunnel: { center: readonly [number, number, number]; along: readonly [number, number, number] } | null
  height: number
  colliders: { collider: RAPIER.Collider }[]
  /** Unscaled hull vertex arrays kept when streaming colliders on demand (empty in eager mode). */
  hulls: readonly Float32Array[]
  rotation: { x: number; y: number; z: number; w: number }
  tileX: number
  tileZ: number
  topAngle: number
  topAngleInvR: number
  horizBase: number
  deepMaxSq: number
  beamMaxSq: number
}

/** Distance radii (metres) for on-demand sunken wreck collider streaming (#151, #445). */
const STREAM_ACTIVATE_R = 240
const STREAM_PRUNE_R = 285
const STREAM_SYNC_STEP = 16

// Measure from the wreck's footprint and leave room for camera movement at the boundary.
const WRECK_DETAIL_ENTER = 62
const WRECK_DETAIL_EXIT = 80

function sunkenGeometry(shape: ReturnType<typeof buildSunkenShape>): THREE.BufferGeometry {
  const geometry = solidGeometry(shape)
  // The shared architectural material takes surf:vec3; seabed solids store glow and polish.
  const surf2 = geometry.getAttribute('surf')
  const surf3 = new Float32Array(surf2.count * 3)
  for (let i = 0; i < surf2.count; i++) {
    surf3[i * 3] = surf2.getX(i)
    surf3[i * 3 + 1] = surf2.getY(i)
  }
  geometry.setAttribute('surf', new THREE.BufferAttribute(surf3, 3))
  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()
  return geometry
}

/** A ring gate's centre above its site, metres before scale (`ringGate` in sunkenStructures.ts). */
const GATE_CENTRE_Y = 4.6
/**
 * How far out the aura reaches, metres before scale. The ring is 15 m in radius, its inner
 * face 12.8 m from the centre at its narrowest, and it tips up to 0.2 rad, so a light that has
 * gone out by here is inside the bore from every side.
 */
const GATE_AURA_RADIUS = 12.2
/** Sheets of aura, set this far apart along the bore so the light has depth from the side. */
const GATE_AURA_SHEETS = 2
const GATE_AURA_GAP = 1.5

const hermite = (x: THREE.Node<'float'>, lo: number | THREE.Node<'float'>, invSpan: number): THREE.Node<'float'> => {
  const shifted = lo === 0 ? x : x.sub(lo)
  const u = (invSpan === 1 ? shifted : shifted.mul(invSpan)).clamp(0, 1).toVar()
  return u.mul(u).mul(float(3).sub(u.mul(2)))
}
const invHermite = (x: THREE.Node<'float'>, lo: number | THREE.Node<'float'>, invSpan: number): THREE.Node<'float'> =>
  float(1).sub(hermite(x, lo, invSpan))

/**
 * The light inside a ring gate: sheets across the bore, each a disc of rings fine enough for
 * the fade at its rim. `uv` is the place on the disc, -1..1 with the rim at 1; `auraSheet`
 * tells the sheets apart so each drifts its own way. The lower third of the ring is under the
 * bed, and so is that part of each sheet: the shader fades it out above the ground.
 */
function gateAuraGeometry(site: SunkenSite): THREE.BufferGeometry {
  const s = site.scale, r = GATE_AURA_RADIUS * s, RINGS = 6, SEG = 40
  const vertsPerSheet = 1 + RINGS * SEG
  const totalVerts = GATE_AURA_SHEETS * vertsPerSheet
  const trisPerSheet = SEG + (RINGS - 1) * SEG * 2
  const pos = new Float32Array(totalVerts * 3)
  const uvs = new Float32Array(totalVerts * 2)
  const col = new Float32Array(totalVerts * 3)
  const sheet = new Float32Array(totalVerts)
  const index = new Uint16Array(GATE_AURA_SHEETS * trisPerSheet * 3)
  const color = new THREE.Color(MONUMENT_ACCENT_HEX[site.look] ?? 0x48e8d8)
  const cr = color.r, cg = color.g, cb = color.b
  const cosS = new Float64Array(SEG), sinS = new Float64Array(SEG)
  const stepA = (Math.PI * 2) / SEG
  for (let j = 0; j < SEG; j++) { const a = j * stepA; cosS[j] = Math.cos(a); sinS[j] = Math.sin(a) }
  const invRings = 1 / RINGS
  const cy = GATE_CENTRE_Y * s
  let vIdx = 0, iOff = 0
  for (let k = 0; k < GATE_AURA_SHEETS; k++) {
    const first = vIdx
    const z = (k - (GATE_AURA_SHEETS - 1) * 0.5) * GATE_AURA_GAP * s
    const put = (x: number, y: number): void => {
      const p3 = vIdx * 3, u2 = vIdx * 2
      pos[p3] = x * r; pos[p3 + 1] = cy + y * r; pos[p3 + 2] = z
      uvs[u2] = x; uvs[u2 + 1] = y
      col[p3] = cr; col[p3 + 1] = cg; col[p3 + 2] = cb
      sheet[vIdx] = k
      vIdx++
    }
    put(0, 0)
    for (let i = 1; i <= RINGS; i++) {
      const f = i * invRings
      for (let j = 0; j < SEG; j++) put(cosS[j] * f, sinS[j] * f)
    }
    for (let j = 0; j < SEG; j++) {
      const jn = j + 1 < SEG ? j + 1 : 0
      index[iOff++] = first; index[iOff++] = first + 1 + j; index[iOff++] = first + 1 + jn
      for (let i = 1; i < RINGS; i++) {
        const r0 = first + 1 + (i - 1) * SEG, r1 = r0 + SEG
        const a = r0 + j, b = r1 + j, c = r1 + jn, d = r0 + jn
        index[iOff++] = a; index[iOff++] = b; index[iOff++] = c
        index[iOff++] = a; index[iOff++] = c; index[iOff++] = d
      }
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  g.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
  g.setAttribute('color', new THREE.BufferAttribute(col, 3))
  g.setAttribute('auraSheet', new THREE.BufferAttribute(sheet, 1))
  g.setIndex(new THREE.BufferAttribute(index, 1))
  g.computeBoundingBox()
  g.computeBoundingSphere()
  return g
}

/** Water kept between the top of a column of light and the still surface, metres: no light stands in the air (#228). */
const COLUMN_SURFACE_CLEAR = 1.5
/** A column shorter than this is not drawn. */
const COLUMN_MIN = 3

/**
 * The column of light over an upright structure, ending under the surface however shallow the
 * site; null where there is no room for one. A ring gate has none: see `gateAuraGeometry`.
 */
function beamGeometry(site: SunkenSite, sea: number): THREE.BufferGeometry | null {
  const s = site.scale
  let color = new THREE.Color(0x4ef2ff)
  let baseStrength = 0.24
  let cx = 0, cz = 0, baseY = 6 * s, height = 24, w0 = 3.2 * s, w1 = 6.4 * s

  if (site.kind === SUNKEN_KIND.beacon) {
    color = new THREE.Color(0xffb84d)
    baseY = 15.6 * s
    cx = 0; cz = 0
    height = 46
    w0 = 2.6 * s
    w1 = 7.8 * s
    baseStrength = 0.42
  } else if (site.kind === SUNKEN_KIND.starship) {
    const t = starshipRearTunnel(site)
    cx = t.center[0] * s; baseY = (t.center[1] + 4.8) * s; cz = t.center[2] * s
    height = 26
    w0 = 3.0 * s; w1 = 5.6 * s
    baseStrength = 0.22
  } else if (site.kind === SUNKEN_KIND.sunkenTemple) {
    color = new THREE.Color(MONUMENT_ACCENT_HEX[site.look] ?? 0x48e8d8)
    cx = 0; baseY = 9.0 * s; cz = 0
    height = 30
    w0 = 3.0 * s; w1 = 6.6 * s
    baseStrength = 0.30
  } else if (site.kind === SUNKEN_KIND.hydroObservatory) {
    color = new THREE.Color(0x7ef7ff)
    cx = 0; baseY = 12.0 * s; cz = 0
    height = 34
    w0 = 3.2 * s; w1 = 7.4 * s
    baseStrength = 0.34
  } else if (site.kind === SUNKEN_KIND.sporeSpire) {
    color = new THREE.Color(MONUMENT_ACCENT_HEX[site.look] ?? 0x52ff9a)
    cx = 0; baseY = 10.0 * s; cz = 0
    height = 34
    w0 = 3.4 * s; w1 = 7.6 * s
    baseStrength = 0.36
  } else {
    cx = 0; baseY = 7.6 * s; cz = 0
    height = 26
    w0 = 3.4 * s; w1 = 6.2 * s
    baseStrength = 0.24
  }

  // As tall as the design asks, and never past the water over it.
  height = Math.min(height, sea - site.y - baseY - COLUMN_SURFACE_CLEAR)
  if (!(height >= COLUMN_MIN)) return null
  const pos = new Float32Array(24 * 3)
  const uvs = new Float32Array(24 * 2)
  const col = new Float32Array(24 * 3)
  const alpha = new Float32Array(24)
  const cr = color.r, cg = color.g, cb = color.b
  const y1 = baseY + height
  let pOff = 0, uOff = 0, cOff = 0, aOff = 0
  for (let i = 0; i < 4; i++) {
    const ang = (i * Math.PI) * 0.25
    const dx = Math.cos(ang), dz = Math.sin(ang)
    const x0a = cx - dx * w0, z0a = cz - dz * w0
    const x0b = cx + dx * w0, z0b = cz + dz * w0
    const x1a = cx - dx * w1, z1a = cz - dz * w1
    const x1b = cx + dx * w1, z1b = cz + dz * w1
    pos[pOff++] = x0a; pos[pOff++] = baseY; pos[pOff++] = z0a
    pos[pOff++] = x0b; pos[pOff++] = baseY; pos[pOff++] = z0b
    pos[pOff++] = x1b; pos[pOff++] = y1; pos[pOff++] = z1b
    pos[pOff++] = x0a; pos[pOff++] = baseY; pos[pOff++] = z0a
    pos[pOff++] = x1b; pos[pOff++] = y1; pos[pOff++] = z1b
    pos[pOff++] = x1a; pos[pOff++] = y1; pos[pOff++] = z1a
    uvs[uOff++] = 0; uvs[uOff++] = 0; uvs[uOff++] = 1; uvs[uOff++] = 0; uvs[uOff++] = 1; uvs[uOff++] = 1
    uvs[uOff++] = 0; uvs[uOff++] = 0; uvs[uOff++] = 1; uvs[uOff++] = 1; uvs[uOff++] = 0; uvs[uOff++] = 1
    for (let k = 0; k < 6; k++) { col[cOff++] = cr; col[cOff++] = cg; col[cOff++] = cb; alpha[aOff++] = baseStrength }
  }

  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  g.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
  g.setAttribute('color', new THREE.BufferAttribute(col, 3))
  g.setAttribute('beamAlpha', new THREE.BufferAttribute(alpha, 1))
  g.computeBoundingBox()
  g.computeBoundingSphere()
  return g
}

export class SunkenStructures implements System {
  private readonly group = new THREE.Group()
  private readonly material: THREE.MeshStandardNodeMaterial
  private readonly releaseMaterial: () => void
  private readonly archSolidState: ArchitecturalSolidState
  private readonly beamMaterial: THREE.MeshBasicNodeMaterial
  private readonly auraMaterial: THREE.MeshBasicNodeMaterial
  private readonly clock = uniform(0)
  private readonly auraBreath = uniform(0.86)
  private readonly glowScale = uniform(1)
  private readonly seaUniform = uniform(0)
  private readonly growthTintVec = new THREE.Vector3(0.27, 0.72, 0.60)
  private readonly growthTint = uniform(this.growthTintVec)
  private placed: Placed[] = []
  private colliders: { collider: RAPIER.Collider }[] = []
  private collidersDirty = false
  private scaledBuf = new Float32Array(0)
  private built = false
  private builtSea = NaN
  private builtSeaKind = -1
  private drawDistance = 900

  constructor(
    private readonly scene: THREE.Scene,
    private readonly world: RAPIER.World,
    private readonly sampler: HeightSampler,
    private readonly camera?: THREE.Camera,
    private readonly streamColliders = false,
  ) {
    this.group.name = 'sunken-structures'
    // Share MonumentSystem's single scene-wide architectural PBR material instance so Monument,
    // MaterializationPad, and SunkenStructures compile ONE ~90 KB GPURenderPipeline total.
    this.archSolidState = {
      mode: 2,
      seaUniform: this.seaUniform,
      growthTint: this.growthTint,
      glowScale: this.glowScale,
    }
    const sharedSolid = sharedArchitecturalSolidMaterial(this.scene)
    this.material = sharedSolid.material
    this.releaseMaterial = sharedSolid.release

    // One shared additive column material for the upright structures.
    const beamMat = new THREE.MeshBasicNodeMaterial({
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      forceSinglePass: true,
    })
    const vBeamScale = attribute('beamAlpha', 'float').mul(this.glowScale).mul(float(1).add(nightVisNode.mul(0.85))).toVarying('vBeamScale')
    beamMat.colorNode = attribute('color', 'vec3')
    // Guard pow(1.4) and pulse sin() behind non-zero beam scale and ribbon UV mask.
    beamMat.opacityNode = Fn(() => {
      const out = float(0).toVar()
      If(vBeamScale.greaterThan(0.001), () => {
        const p = uv().toVar()
        const dx = p.x.sub(0.5).abs().toVar()
        If(dx.lessThan(0.5).and(p.y.lessThan(1.0)), () => {
          const uEdge = invHermite(dx, 0, 2)
          const vTop = float(1).toVar()
          If(p.y.greaterThan(0.18), () => { vTop.assign(invHermite(p.y, 0.18, 1 / 0.82)) })
          const uvMask = uEdge.mul(vTop).toVar()
          If(uvMask.greaterThan(0.001), () => {
            const vBottom = float(1).toVar()
            If(p.y.lessThan(0.08), () => { vBottom.assign(hermite(p.y, 0, 12.5)) })
            const beamPulse = sin(this.clock.mul(1.25).sub(p.y.mul(2.4))).mul(0.16).add(0.84)
            out.assign(uvMask.pow(1.4).mul(vBottom).mul(beamPulse).mul(vBeamScale))
          })
        })
      })
      return out
    })()
    softenParticle(beamMat, .34)
    applyCurve(beamMat)
    this.beamMaterial = beamMat

    // The light inside a ring gate: soft wisps that wander and turn about the bore's centre,
    // thickest in the middle and gone before the ring. Two fields of noise, one broad and slow
    // that also bends the place the finer one is read at, so the wisps curl and never scroll.
    // Each sheet drifts its own way, and the whole breathes slowly. No edge anywhere: the rim
    // and the bed both fade out, and so does a sheet the camera is about to pass through.
    const auraMat = new THREE.MeshBasicNodeMaterial({
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      forceSinglePass: true,
    })
    const disc = uv(), sheetId = attribute('auraSheet', 'float')
    const vAuraFade = Fn(() => {
      const f = float(0).toVar()
      const vz = positionView.z.negate().toVar()
      If(positionGeometry.y.greaterThan(0.4).and(vz.greaterThan(2.5)), () => {
        const fy = float(1).toVar()
        If(positionGeometry.y.lessThan(3.2), () => { fy.assign(hermite(positionGeometry.y, 0.4, 1 / 2.8)) })
        const fz = float(1).toVar()
        If(vz.lessThan(10.0), () => { fz.assign(hermite(vz, 2.5, 1 / 7.5)) })
        f.assign(fy.mul(fz))
      })
      return f
    })().toVarying('vSunkenAuraFade')
    // auraGain is purely uniform per draw: evaluate directly instead of spending a varying slot.
    const auraGain = this.auraBreath.mul(0.26).mul(this.glowScale).mul(float(1).add(nightVisNode.mul(0.25)))
    const auraOut = Fn(() => {
      const res = vec2(0, 0).toVar()
      const r2 = disc.dot(disc).toVar()
      If(r2.lessThan(1.0).and(vAuraFade.greaterThan(0.001)).and(auraGain.greaterThan(0.001)), () => {
        const r = r2.sqrt().toVar()
        const within = float(1).toVar()
        If(r.greaterThan(0.35), () => { within.assign(invHermite(r, 0.35, 1 / 0.65)) })
        const m = within.mul(vAuraFade).toVar()
        If(m.greaterThan(0.001), () => {
          const spin = this.clock.mul(0.09).mul(sheetId.mul(2).sub(1)).add(r.mul(1.1)).toVar()
          const cs = cos(spin).toVar(), sn = sin(spin).toVar()
          const turnedX = disc.x.mul(cs).sub(disc.y.mul(sn)).toVar(), turnedY = disc.x.mul(sn).add(disc.y.mul(cs)).toVar()
          const broad = fastNoise3(vec3(turnedX.mul(1.7), turnedY.mul(1.7), this.clock.mul(0.13).add(sheetId.mul(7.3)))).toVar()
          const fine = fastNoise3(vec3(turnedX.mul(4.1).add(broad.mul(0.9)), turnedY.mul(4.1).sub(broad.mul(0.7)), this.clock.mul(0.27).add(sheetId.mul(3.1))))
          const wIn = broad.mul(0.65).add(fine.mul(0.5)).toVar()
          If(wIn.greaterThan(-0.25), () => {
            const w = float(1).toVar()
            If(wIn.lessThan(0.8), () => { w.assign(hermite(wIn, -0.25, 1 / 1.05)) })
            res.assign(vec2(w.mul(within).mul(0.3), w.mul(m).mul(within.mul(0.6).add(0.4))))
          })
        })
      })
      return res
    })().toVar()
    // Paler where the wisps are thickest.
    auraMat.colorNode = mix(attribute('color', 'vec3'), vec3(1, 1, 1), auraOut.x)
    auraMat.opacityNode = auraOut.y.mul(auraGain)
    softenParticle(auraMat, .42)
    applyCurve(auraMat)
    this.auraMaterial = auraMat

    // Placed once and re-seated across the seam in update(): kept out of the per-render matrix walk (staticMatrix.ts).
    freezeMatrix(this.group)
    scene.add(this.group)
    this.rebuild()
  }

  setDrawDistance(metres: number): void {
    this.drawDistance = Math.max(200, metres)
  }

  private cachedSites: readonly { x: number; z: number; color: string; kind: 'shipwreck' }[] = []

  /** Where the sunken wrecks are, for Tier 2 minimap exploration markers. Empty unless this world has a sea of water. */
  sites(): readonly { x: number; z: number; color: string; kind: 'shipwreck' }[] {
    return this.cachedSites
  }

  private clear(): void {
    for (const p of this.placed) {
      this.group.remove(p.mesh)
      if (p.wreckLod) {
        p.wreckLod.near.dispose()
        p.wreckLod.far.dispose()
      } else {
        p.mesh.geometry.dispose()
      }
      retire(p.mesh)
      if (p.beam) {
        unregisterAcrossWater(p.beam)
        this.group.remove(p.beam)
        p.beam.geometry.dispose()
        retire(p.beam)
      }
      for (const c of p.colliders) if (c.collider.isValid()) this.world.removeCollider(c.collider, true)
    }
    this.placed = []
    this.colliders = []
    this.collidersDirty = false
    this.cachedSites = []
  }

  private materializeColliders(
    hulls: readonly Float32Array[],
    scale: number,
    rotation: { x: number; y: number; z: number; w: number },
    wx: number,
    y: number,
    wz: number,
    out: Placed['colliders'],
  ): void {
    for (let hi = 0; hi < hulls.length; hi++) {
      const hull = hulls[hi]
      const len = hull.length
      if (this.scaledBuf.length < len) this.scaledBuf = new Float32Array(len)
      const buf = this.scaledBuf
      for (let k = 0; k < len; k++) buf[k] = hull[k] * scale
      const desc = RAPIER.ColliderDesc.convexHull(buf.subarray(0, len))
      if (!desc) continue
      desc.setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
        .setFriction(0.7)
        .setRotation(rotation)
        .setTranslation(wx, y, wz)
      out.push({ collider: this.world.createCollider(desc) })
    }
  }

  private flushCollidersList(): void {
    if (!this.collidersDirty) return
    this.collidersDirty = false
    const all: { collider: RAPIER.Collider }[] = []
    for (let i = 0; i < this.placed.length; i++) {
      const list = this.placed[i].colliders
      for (let j = 0; j < list.length; j++) all.push(list[j])
    }
    this.colliders = all
  }

  private syncX = NaN
  private syncZ = NaN

  private laidOut(sea: number, kind: number): readonly SunkenSite[] {
    const data = this.sampler.data
    return data.settings.dry > 0 || kind !== 1 ? [] : buildSunkenLayout(data, sea)
  }

  private stands(): boolean {
    const sea = seaLevel(), kind = worldSeaKind.value as number
    return this.built && Object.is(sea, this.builtSea) && kind === this.builtSeaKind && sameValue(this.placed.map(p => p.site), this.laidOut(sea, kind))
  }

  /** `changed`: see BenthicReef.rebuild. A wreck is shaped by its place alone, so the same places are the same wrecks. */
  rebuild(changed?: GroundTiles | null): void {
    if (changed && this.stands()) return
    this.clear()
    this.syncX = NaN
    this.syncZ = NaN
    this.lastPlaceX = NaN
    const data = this.sampler.data
    const sea = seaLevel()
    const kind = worldSeaKind.value as number
    this.built = true
    this.builtSea = sea
    this.builtSeaKind = kind
    this.seaUniform.value = Number.isFinite(sea) ? sea : 0
    const look = Math.max(0, Math.min(8, Math.round(data.settings.look)))
    const tintHex = look === 8 ? 0x72d85a : look === 2 || look === 4 ? 0x58c4d8 : look === 3 ? 0x42e096 : look === 6 || look === 1 ? 0xd48e48 : 0x46b89a
    const c = new THREE.Color(tintHex)
    this.growthTintVec.set(c.r, c.g, c.b)
    for (const site of this.laidOut(sea, kind)) {
      const shape = buildSunkenShape(site)
      const geometry = sunkenGeometry(shape)
      const wreckLod = site.kind === SUNKEN_KIND.starship
        ? { near: geometry, far: sunkenGeometry(buildDistantStarship(site.seed)) }
        : null
      const mesh = new THREE.Mesh(wreckLod?.far ?? geometry, this.material)
      mesh.userData.archSolid = this.archSolidState
      const yaw = Math.atan2(site.dirX, site.dirZ)
      mesh.rotation.y = yaw
      mesh.scale.setScalar(site.scale)
      mesh.castShadow = false
      mesh.receiveShadow = true
      mesh.name = 'sunken-structure'
      mesh.userData.rigidCurveRoot = true
      freezeMatrix(mesh)
      this.group.add(mesh)

      // The glow that fits the structure: an aura across a gate's bore, a column over the rest.
      const gate = site.kind === SUNKEN_KIND.ringGate
      const glowGeometry = gate ? gateAuraGeometry(site) : beamGeometry(site, sea)
      const beamMesh = glowGeometry ? new THREE.Mesh(glowGeometry, gate ? this.auraMaterial : this.beamMaterial) : null
      if (beamMesh) {
        beamMesh.rotation.y = yaw
        beamMesh.userData.rigidCurveRoot = true
        beamMesh.renderOrder = 2
        beamMesh.name = gate ? 'sunken-gate-aura' : 'sunken-beam'
        // Every glow here is under the sea, whole: it draws before the water's surface.
        registerAcrossWater(beamMesh, 'below')
        freezeMatrix(beamMesh)
        this.group.add(beamMesh)
      }

      const rotation = { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }
      const colliders: Placed['colliders'] = []
      if (!this.streamColliders) {
        this.materializeColliders(shape.hulls, site.scale, rotation, site.x, site.y, site.z, colliders)
        for (let ci = 0; ci < colliders.length; ci++) this.colliders.push(colliders[ci])
      }
      const tunnel = site.kind === SUNKEN_KIND.starship ? starshipRearTunnel(site) : null
      const deepMax = 320 + site.radius
      const beamMax = 520 + site.radius
      this.placed.push({
        site, mesh, wreckLod, beam: beamMesh, tunnel, height: shape.top * site.scale, colliders,
        hulls: this.streamColliders ? shape.hulls : [],
        rotation,
        tileX: site.x, tileZ: site.z, topAngle: 0, topAngleInvR: -1, horizBase: 0,
        deepMaxSq: deepMax * deepMax, beamMaxSq: beamMax * beamMax,
      })
    }
    this.cachedSites = this.placed.map(p => ({ x: p.site.x, z: p.site.z, color: SUNKEN_MARKER_COLOR, kind: 'shipwreck' as const }))
    markStaticCurveTree(this.group)
    this.place()
  }

  private readonly colPos = { x: 0, y: 0, z: 0 }

  /** Shift or stream each wreck's colliders around the player (`keepSeam()`). */
  syncColliders(px: number, pz: number): void {
    if (!this.placed.length || !Number.isFinite(px) || !Number.isFinite(pz)) return
    const step = this.streamColliders ? STREAM_SYNC_STEP : 6
    if (Math.abs(px - this.syncX) < step && Math.abs(pz - this.syncZ) < step) return
    this.syncX = px
    this.syncZ = pz
    const size = this.sampler.data.size
    const halfSize = size * 0.5
    const invSize = 1 / size
    const pos = this.colPos
    if (!this.streamColliders) {
      for (const p of this.placed) {
        const dpx = p.site.x - px, dpz = p.site.z - pz
        const wx = dpx > halfSize || dpx < -halfSize ? p.site.x - size * Math.round(dpx * invSize) : p.site.x
        const wz = dpz > halfSize || dpz < -halfSize ? p.site.z - size * Math.round(dpz * invSize) : p.site.z
        if (wx === p.tileX && wz === p.tileZ) continue
        p.tileX = wx
        p.tileZ = wz
        for (const c of p.colliders) if (c.collider.isValid()) { pos.x = wx; pos.y = p.site.y; pos.z = wz; c.collider.setTranslation(pos) }
      }
      return
    }
    const actSq = STREAM_ACTIVATE_R * STREAM_ACTIVATE_R
    const pruneSq = STREAM_PRUNE_R * STREAM_PRUNE_R
    for (let i = 0; i < this.placed.length; i++) {
      const p = this.placed[i]
      const dpx = p.site.x - px, dpz = p.site.z - pz
      const wx = dpx > halfSize || dpx < -halfSize ? p.site.x - size * Math.round(dpx * invSize) : p.site.x
      const wz = dpz > halfSize || dpz < -halfSize ? p.site.z - size * Math.round(dpz * invSize) : p.site.z
      const dx = wx - px, dz = wz - pz
      const d2 = dx * dx + dz * dz
      if (p.colliders.length > 0) {
        if (d2 > pruneSq) {
          for (let j = 0; j < p.colliders.length; j++) {
            const col = p.colliders[j].collider
            if (col.isValid()) this.world.removeCollider(col, true)
          }
          p.colliders.length = 0
          this.collidersDirty = true
        } else if (wx !== p.tileX || wz !== p.tileZ) {
          p.tileX = wx
          p.tileZ = wz
          for (let j = 0; j < p.colliders.length; j++) {
            const col = p.colliders[j].collider
            if (col.isValid()) { pos.x = wx; pos.y = p.site.y; pos.z = wz; col.setTranslation(pos) }
          }
        }
      } else if (d2 <= actSq) {
        p.tileX = wx
        p.tileZ = wz
        this.materializeColliders(p.hulls, p.site.scale, p.rotation, wx, p.site.y, wz, p.colliders)
        this.collidersDirty = true
      }
    }
    this.flushCollidersList()
  }

  private lastPlaceX = NaN
  private lastPlaceY = NaN
  private lastPlaceZ = NaN
  private lastPlaceDrawDist = NaN
  private lastPlaceSea = NaN
  private lastPlaceGlow = false
  private lastPlaceClarity = NaN
  private lastPlaceInvR = NaN
  private lastPlaceHsX = NaN
  private lastPlaceHsZ = NaN
  private lastPlaceEyeM = NaN
  private lastPlaceSeaA = NaN
  private readonly frustum = new THREE.Frustum()
  private readonly projScreen = new THREE.Matrix4()
  private readonly cullSphere = new THREE.Sphere()
  private readonly lastCamMat = new Float64Array(16)
  private lastProj0 = NaN
  private lastCamQx = NaN
  private lastCamQy = NaN
  private lastCamQz = NaN
  private lastCamQw = NaN

  private place(): void {
    if (!this.camera || !this.placed.length) return
    const cam = this.camera.position
    const q = this.camera.quaternion
    const glowActive = this.glowScale.value > 0.01
    const sea = this.seaUniform.value
    const clarity = waterClarity.value
    const hs = horizonState()
    const hsInvR = hs.invR
    const aboveSea = cam.y > sea + 1.5
    const proj0 = this.camera.projectionMatrix.elements[0]
    const hasFrustum = aboveSea && (this.camera as THREE.PerspectiveCamera).isPerspectiveCamera === true && Math.abs(proj0) > 1e-6
    const poseMoved = cam.x !== this.lastPlaceX || cam.y !== this.lastPlaceY || cam.z !== this.lastPlaceZ
      || q.x !== this.lastCamQx || q.y !== this.lastCamQy || q.z !== this.lastCamQz || q.w !== this.lastCamQw
    if (hasFrustum && poseMoved) {
      this.camera.updateMatrixWorld()
      this.lastCamQx = q.x; this.lastCamQy = q.y; this.lastCamQz = q.z; this.lastCamQw = q.w
    }
    const camInv = hasFrustum ? this.camera.matrixWorldInverse.elements : null
    let changed = poseMoved
      || proj0 !== this.lastProj0
      || this.drawDistance !== this.lastPlaceDrawDist
      || sea !== this.lastPlaceSea || glowActive !== this.lastPlaceGlow || clarity !== this.lastPlaceClarity
      || hsInvR !== this.lastPlaceInvR
      || (hsInvR > 0 && (hs.x !== this.lastPlaceHsX || hs.z !== this.lastPlaceHsZ || hs.eyeAngleMargin !== this.lastPlaceEyeM || hs.seaHorizonAngle !== this.lastPlaceSeaA))
    if (!changed && camInv) {
      for (let i = 0; i < 16; i++) {
        if (camInv[i] !== this.lastCamMat[i]) { changed = true; break }
      }
    }
    if (!changed) return
    this.lastProj0 = proj0
    this.lastPlaceX = cam.x; this.lastPlaceY = cam.y; this.lastPlaceZ = cam.z
    this.lastPlaceDrawDist = this.drawDistance; this.lastPlaceSea = sea
    this.lastPlaceGlow = glowActive; this.lastPlaceClarity = clarity
    this.lastPlaceInvR = hsInvR; this.lastPlaceHsX = hs.x; this.lastPlaceHsZ = hs.z
    this.lastPlaceEyeM = hs.eyeAngleMargin; this.lastPlaceSeaA = hs.seaHorizonAngle
    if (camInv) {
      for (let i = 0; i < 16; i++) this.lastCamMat[i] = camInv[i]
      this.projScreen.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse)
      this.frustum.setFromProjectionMatrix(this.projScreen)
    }
    const size = this.sampler.data.size
    const halfSize = size * 0.5
    const invSize = 1 / size
    const camX = cam.x, camZ = cam.z
    const hsR = hs.R
    const eyeDist = hsInvR > 0 ? hs.eyeAngleMargin * hsR : 0
    const seaDist = hsInvR > 0 ? hs.seaHorizonAngle * hsR : 0
    const hsX = hs.x, hsZ = hs.z
    const drawDist = this.drawDistance
    const deepCutoffY = sea - Math.max(16, clarity * 1.6)
    const inv2R = hsInvR > 0 ? 0.5 / hsR : 0
    const placed = this.placed
    for (let i = 0; i < placed.length; i++) {
      const p = placed[i]
      const site = p.site
      const dpx = site.x - camX, dpz = site.z - camZ
      const wx = dpx > halfSize || dpx < -halfSize ? site.x - size * Math.round(dpx * invSize) : site.x
      const wz = dpz > halfSize || dpz < -halfSize ? site.z - size * Math.round(dpz * invSize) : site.z
      if (p.mesh.position.x !== wx || p.mesh.position.z !== wz || p.mesh.position.y !== site.y) {
        p.mesh.position.set(wx, site.y, wz); p.mesh.updateMatrix()
        if (p.beam) { p.beam.position.set(wx, site.y, wz); p.beam.updateMatrix() }
      }
      const dx = wx - camX, dz = wz - camZ
      const distSq = dx * dx + dz * dz
      const maxD = drawDist + site.radius
      let inRange = distSq <= maxD * maxD
      if (inRange && hsInvR > 0) {
        const top = site.y + (p.height > 42 ? p.height : 42)
        let maxDist: number
        if (top > 0) {
          if (p.topAngleInvR !== hsInvR) {
            p.topAngleInvR = hsInvR
            p.topAngle = Math.acos(hsR / (hsR + top + 2))
            p.horizBase = p.topAngle * hsR + site.radius + 6
          }
          maxDist = eyeDist + p.horizBase
        } else {
          maxDist = seaDist + site.radius + 6
        }
        const hdx = wx - hsX, hdz = wz - hsZ
        if (hdx * hdx + hdz * hdz > maxDist * maxDist) inRange = false
      }
      if (inRange && hasFrustum) {
        const rad = Math.max(site.radius, p.height * 0.6)
        const drop = hsInvR > 0 ? Math.min(hsR, (Math.sqrt(distSq) + rad) * (Math.sqrt(distSq) + rad) * inv2R) : 0
        this.cullSphere.center.set(wx, site.y + p.height * 0.4 - drop * 0.5, wz)
        this.cullSphere.radius = rad + drop * 0.5 + 16
        if (!this.frustum.intersectsSphere(this.cullSphere)) inRange = false
      }
      const deepHidden = aboveSea && (site.y + p.height < deepCutoffY) && distSq > p.deepMaxSq
      p.mesh.visible = inRange && !deepHidden
      if (p.mesh.visible && p.wreckLod) {
        const lod = p.wreckLod
        const reach = site.radius + (p.mesh.geometry === lod.near ? WRECK_DETAIL_EXIT : WRECK_DETAIL_ENTER)
        const dy = site.y + p.height * 0.4 - cam.y
        const geometry = distSq + dy * dy <= reach * reach ? lod.near : lod.far
        if (p.mesh.geometry !== geometry) p.mesh.geometry = geometry
      }
      if (p.beam) {
        p.beam.visible = inRange && glowActive && (!aboveSea || distSq <= p.beamMaxSq)
      }
    }
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    // One material per kind: warm one structure, one column and one gate aura.
    let warmedPlain = false
    const warmedGlow = new Set<THREE.Material>()
    for (const p of this.placed) {
      if (!warmedPlain) { warmedPlain = true; yield p.mesh }
      if (p.beam && !warmedGlow.has(p.beam.material as THREE.Material)) { warmedGlow.add(p.beam.material as THREE.Material); yield p.beam }
    }
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  update(dt: number): void {
    const sea = seaLevel()
    const kind = worldSeaKind.value as number
    if (!this.built || kind !== this.builtSeaKind || (!Object.is(sea, this.builtSea) && seaSettled())) this.rebuild()
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0
    this.clock.value += safeDt
    const glow = Math.max(0, Math.min(2, worldSunkenGlow.value))
    this.glowScale.value = glow
    if (this.placed.length && glow > 0.001) this.auraBreath.value = Math.sin(this.clock.value * 0.37) * 0.14 + 0.86
    if (Number.isFinite(sea)) this.seaUniform.value = sea
    this.place()
  }

  dispose(): void {
    this.clear()
    this.releaseMaterial()
    this.beamMaterial.dispose()
    this.auraMaterial.dispose()
    this.scene.remove(this.group)
  }
}
