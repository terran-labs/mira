/**
 * Draws the world's seed-driven procedural monument (`data.monument`) and maintains its
 * primitive Rapier colliders. Zero external models or bitmaps: 1 solid opaque mesh plus
 * 1 restrained additive mote/shimmer layer, zero PointLights.
 */
import * as THREE from 'three/webgpu'
import { attribute, float, fract, mix, smoothstep, uniform, uv, vec2, vec3 } from 'three/tsl'
import type { System } from '../../core/Game'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import { retire } from '../../core/retire'
import { nearestImage } from '../../../shared/wrap'
import { applyCurve, overHorizon } from '../curve'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { paletteFor } from './palettes'
import type { HeightSampler } from './sampler'
import { monumentReliefNoise, worldMonumentEffect, type MonumentPlacement } from './monumentLayout'

interface ColliderSpec {
  lx: number
  ly: number
  lz: number
  hx: number
  hy: number
  hz: number
  kind: 'box' | 'cyl'
}

interface PlacedCollider {
  collider: RAPIER.Collider
  ox: number
  oy: number
  oz: number
}

const ACCENT_HEX: readonly number[] = [
  0xff5a22, // 0 Volcanic ember
  0xf7c552, // 1 Desert gold
  0x9ad4f5, // 2 Alpine sky frost
  0x48e8d8, // 3 Archipelago aqua
  0x7ef2ff, // 4 Ice cyan
  0xff36aa, // 5 Obsidian magenta
  0xff8844, // 6 Badlands ochre glow
  0xd0e2ff, // 7 Moon silver blue
  0x66f09e, // 8 Mire bioluminescent moss
]

function hash(i: number): number {
  let n = Math.imul(i + 1, 0x45d9f3b)
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b)
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296
}

class PolyBuilder {
  readonly pos: number[] = []
  readonly nor: number[] = []
  readonly col: number[] = []

  constructor(private readonly seed: number, private readonly jitterScale: number) {}

  private pushTri(ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number, c: THREE.Color): void {
    const ux = bx - ax, uy = by - ay, uz = bz - az
    const vx = cx - ax, vy = cy - ay, vz = cz - az
    let nx = uy * vz - uz * vy
    let ny = uz * vx - ux * vz
    let nz = ux * vy - uy * vx
    const nl = Math.hypot(nx, ny, nz) || 1
    nx /= nl; ny /= nl; nz /= nl
    this.pos.push(ax, ay, az, bx, by, bz, cx, cy, cz)
    this.nor.push(nx, ny, nz, nx, ny, nz, nx, ny, nz)
    this.col.push(c.r, c.g, c.b, c.r, c.g, c.b, c.r, c.g, c.b)
  }

  private warp(x: number, y: number, z: number): [number, number, number] {
    if (this.jitterScale <= 0) return [x, y, z]
    const n = monumentReliefNoise(x * 0.19 + z * 0.13, y * 0.21, this.seed) * this.jitterScale
    return [x + n * 0.6, y + n * 0.25, z - n * 0.6]
  }

  /** Tapered 4-sided pillar/block between base centre (bx,by,bz) and top centre (tx,ty,tz). */
  frustumBox(bx: number, by: number, bz: number, bw: number, bd: number, tx: number, ty: number, tz: number, tw: number, td: number, cBase: THREE.Color, cTop: THREE.Color = cBase): this {
    const b: [number, number, number][] = [
      this.warp(bx - bw, by, bz - bd),
      this.warp(bx + bw, by, bz - bd),
      this.warp(bx + bw, by, bz + bd),
      this.warp(bx - bw, by, bz + bd),
    ]
    const t: [number, number, number][] = [
      this.warp(tx - tw, ty, tz - td),
      this.warp(tx + tw, ty, tz - td),
      this.warp(tx + tw, ty, tz + td),
      this.warp(tx - tw, ty, tz + td),
    ]
    const quad = (p0: [number, number, number], p1: [number, number, number], p2: [number, number, number], p3: [number, number, number], c: THREE.Color) => {
      this.pushTri(...p0, ...p1, ...p2, c)
      this.pushTri(...p0, ...p2, ...p3, c)
    }
    const cMid = cBase.clone().lerp(cTop, 0.5)
    for (let i = 0; i < 4; i++) {
      const ni = (i + 1) & 3
      quad(b[i], b[ni], t[ni], t[i], cMid)
    }
    quad(t[0], t[1], t[2], t[3], cTop)
    quad(b[3], b[2], b[1], b[0], cBase)
    return this
  }

  /** Polygonal prism/spire from bottom radius r0 to top radius r1 (`r1 = 0` forms a pyramid peak). */
  prism(x: number, y0: number, y1: number, z: number, r0: number, r1: number, seg: number, c0: THREE.Color, c1: THREE.Color = c0, tiltX = 0, tiltZ = 0): this {
    const base: [number, number, number][] = []
    const top: [number, number, number][] = []
    for (let i = 0; i < seg; i++) {
      const a = (i / seg) * Math.PI * 2
      const ca = Math.cos(a), sa = Math.sin(a)
      base.push(this.warp(x + ca * r0, y0, z + sa * r0))
      top.push(this.warp(x + tiltX + ca * r1, y1, z + tiltZ + sa * r1))
    }
    const cMid = c0.clone().lerp(c1, 0.5)
    for (let i = 0; i < seg; i++) {
      const ni = (i + 1) % seg
      if (r1 <= 1e-4) {
        this.pushTri(...base[i], ...base[ni], ...top[0], cMid)
      } else {
        this.pushTri(...base[i], ...base[ni], ...top[ni], cMid)
        this.pushTri(...base[i], ...top[ni], ...top[i], cMid)
      }
    }
    if (r1 > 1e-4) {
      const ctr = this.warp(x + tiltX, y1, z + tiltZ)
      for (let i = 0; i < seg; i++) this.pushTri(...top[i], ...top[(i + 1) % seg], ...ctr, c1)
    }
    return this
  }

  /** Angled ring arc spanning `segments` pieces around (cx, cy, cz). */
  ring(cx: number, cy: number, cz: number, majorR: number, thick: number, segments: number, startRad: number, endRad: number, plane: 'xy' | 'xz', tiltZ: number, cDark: THREE.Color, cLit: THREE.Color): this {
    const cosT = Math.cos(tiltZ), sinT = Math.sin(tiltZ)
    for (let i = 0; i < segments; i++) {
      const a0 = startRad + ((endRad - startRad) * i) / segments
      const a1 = startRad + ((endRad - startRad) * (i + 1)) / segments
      const pt = (a: number, rOff: number, depthOff: number): [number, number, number] => {
        const rr = majorR + rOff
        let px = Math.cos(a) * rr
        let py = plane === 'xy' ? Math.sin(a) * rr : depthOff
        const pz = plane === 'xy' ? depthOff : Math.sin(a) * rr
        if (tiltZ !== 0) {
          const rx = px * cosT - py * sinT
          const ry = px * sinT + py * cosT
          px = rx; py = ry
        }
        return [cx + px, cy + py, cz + pz]
      }
      const col = i % 2 === 0 ? cDark : cLit
      const i0 = pt(a0, -thick, -thick), o0 = pt(a0, thick, -thick)
      const i1 = pt(a1, -thick, -thick), o1 = pt(a1, thick, -thick)
      const i0b = pt(a0, -thick, thick), o0b = pt(a0, thick, thick)
      const i1b = pt(a1, -thick, thick), o1b = pt(a1, thick, thick)
      const q = (p0: [number, number, number], p1: [number, number, number], p2: [number, number, number], p3: [number, number, number]) => {
        this.pushTri(...p0, ...p1, ...p2, col)
        this.pushTri(...p0, ...p2, ...p3, col)
      }
      q(i0, o0, o1, i1)
      q(o0b, i0b, i1b, o1b)
      q(o0, o0b, o1b, o1)
      q(i0b, i0, i1, i1b)
    }
    return this
  }

  build(scale: number): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry()
    const pos = new Float32Array(this.pos.length)
    for (let i = 0; i < this.pos.length; i++) pos[i] = this.pos[i] * scale
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3))
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3))
    g.computeBoundingBox()
    g.computeBoundingSphere()
    return g
  }
}

function buildMonumentArchetype(m: MonumentPlacement): { geometry: THREE.BufferGeometry; colliders: ColliderSpec[] } {
  const pal = paletteFor(m.kind)
  const dark = new THREE.Color(pal.darkRockA)
  const mid = new THREE.Color(pal.rockDark).lerp(new THREE.Color(pal.darkRockB), 0.5)
  const lit = new THREE.Color(pal.rockLight)
  const accent = new THREE.Color(ACCENT_HEX[m.kind] ?? 0x48e8d8)
  const metallic = new THREE.Color(0xc8c0b0)
  const s = m.scale
  const jitter = m.kind === 5 || m.kind === 7 ? 0 : m.kind === 4 ? 0.08 : 0.35
  const b = new PolyBuilder(m.seed, jitter)
  const colliders: ColliderSpec[] = []

  switch (m.kind) {
    case 0: { // Volcanic: Basalt Caldera Arch Gate (drive-through 12 m opening)
      b.frustumBox(-6.6, -3.5, 0, 2.2, 2.6, -5.2, 10.5, 0, 1.3, 1.8, dark, mid)
      b.frustumBox(6.6, -3.5, 0, 2.2, 2.6, 5.2, 10.5, 0, 1.3, 1.8, dark, mid)
      b.frustumBox(0, 10.0, 0, 6.8, 1.9, 0, 12.8, 0, 4.6, 1.5, mid, lit)
      b.frustumBox(-4.9, 1.0, 0, 0.25, 0.4, -4.4, 9.2, 0, 0.2, 0.3, accent, accent)
      b.frustumBox(4.9, 1.0, 0, 0.25, 0.4, 4.4, 9.2, 0, 0.2, 0.3, accent, accent)
      colliders.push(
        { lx: -6.0 * s, ly: 3.5 * s, lz: 0, hx: 1.8 * s, hy: 7 * s, hz: 2.2 * s, kind: 'box' },
        { lx: 6.0 * s, ly: 3.5 * s, lz: 0, hx: 1.8 * s, hy: 7 * s, hz: 2.2 * s, kind: 'box' },
      )
      break
    }
    case 1: { // Desert: Sandstone Solar Obelisk + Tilted Sundial Ring
      b.frustumBox(0, -3.5, 0, 4.4, 4.4, 0, 0.5, 0, 3.6, 3.6, mid, lit)
      b.prism(0, 0.3, 14.5, 0, 1.95, 0.7, 4, mid, lit)
      b.prism(0, 14.5, 17.8, 0, 0.72, 0, 4, accent, accent)
      b.ring(0, 4.8, 0, 6.4, 0.5, 14, -0.35, Math.PI + 0.35, 'xy', 0.28, lit, accent)
      colliders.push({ lx: 0, ly: 5 * s, lz: 0, hx: 2.2 * s, hy: 9 * s, hz: 2.2 * s, kind: 'box' })
      break
    }
    case 2: { // Alpine: Stonehenge Megalithic Circle
      const ringR = 11.2
      const pairs = 6
      for (let i = 0; i < pairs; i++) {
        const a = (i / pairs) * Math.PI * 2 + (m.seed & 15) * 0.04
        const x = Math.cos(a) * ringR
        const z = Math.sin(a) * ringR
        b.frustumBox(x, -3.5, z, 1.25, 1.05, x * 0.96, 6.2, z * 0.96, 1.0, 0.85, dark, lit)
        if (i % 2 === 0) {
          const na = ((i + 0.5) / pairs) * Math.PI * 2 + (m.seed & 15) * 0.04
          const nx = Math.cos((i + 1) / pairs * Math.PI * 2 + (m.seed & 15) * 0.04) * ringR
          const nz = Math.sin((i + 1) / pairs * Math.PI * 2 + (m.seed & 15) * 0.04) * ringR
          const mx = (x + nx) * 0.5, mz = (z + nz) * 0.5
          b.frustumBox(mx, 6.0, mz, 3.6, 1.2, Math.cos(na) * ringR, 7.6, Math.sin(na) * ringR, 3.4, 1.05, mid, lit)
        }
        colliders.push({ lx: x * s, ly: 1.8 * s, lz: z * s, hx: 1.2 * s, hy: 4.5 * s, hz: 1.2 * s, kind: 'cyl' })
      }
      break
    }
    case 3: { // Archipelago: Twin Coral-Stone Sea Gate
      b.frustumBox(-6.0, -3.5, 0, 2.0, 2.0, -4.6, 8.8, 0, 1.2, 1.4, mid, lit)
      b.frustumBox(6.0, -3.5, 0, 2.0, 2.0, 4.6, 8.8, 0, 1.2, 1.4, mid, lit)
      b.ring(0, 5.2, 0, 6.0, 0.9, 10, 0.25, Math.PI - 0.25, 'xy', 0, lit, accent)
      b.prism(-8.4, -3.5, 3.4, 2.2, 1.3, 0.4, 5, mid, lit)
      b.prism(8.4, -3.5, 3.4, -2.2, 1.3, 0.4, 5, mid, lit)
      colliders.push(
        { lx: -5.6 * s, ly: 3.0 * s, lz: 0, hx: 1.6 * s, hy: 6 * s, hz: 1.8 * s, kind: 'box' },
        { lx: 5.6 * s, ly: 3.0 * s, lz: 0, hx: 1.6 * s, hy: 6 * s, hz: 1.8 * s, kind: 'box' },
      )
      break
    }
    case 4: { // Ice moon: Crystalline Prism Obelisk + Elevated Halo
      b.prism(0, -3.5, 13.5, 0, 2.1, 0.9, 6, mid, lit)
      b.prism(0, 13.5, 17.5, 0, 0.9, 0, 6, lit, accent)
      b.prism(-4.8, -3.5, 7.2, 1.4, 1.2, 0.15, 5, mid, accent, -0.8, 0.4)
      b.prism(4.6, -3.5, 6.4, -1.6, 1.1, 0.1, 5, mid, accent, 0.9, -0.3)
      b.ring(0, 11.8, 0, 5.2, 0.42, 14, 0, Math.PI * 2, 'xz', 0.22, accent, lit)
      colliders.push(
        { lx: 0, ly: 5 * s, lz: 0, hx: 1.9 * s, hy: 8.5 * s, hz: 1.9 * s, kind: 'cyl' },
        { lx: -4.8 * s, ly: 2 * s, lz: 1.4 * s, hx: 1.1 * s, hy: 4.5 * s, hz: 1.1 * s, kind: 'cyl' },
        { lx: 4.6 * s, ly: 2 * s, lz: -1.6 * s, hx: 1.0 * s, hy: 4 * s, hz: 1.0 * s, kind: 'cyl' },
      )
      break
    }
    case 5: { // Obsidian: Alien Stargate Chevron Ring Portal (drive-through center)
      b.frustumBox(0, -3.5, 0, 9.0, 2.6, 0, 0.2, 0, 8.2, 2.1, dark, mid)
      b.ring(0, 6.5, 0, 7.4, 0.95, 16, -0.55, Math.PI + 0.55, 'xy', 0, dark, mid)
      for (let i = 0; i < 7; i++) {
        const a = -0.3 + (i / 6) * (Math.PI + 0.6)
        const cx = Math.cos(a) * 7.5
        const cy = 6.5 + Math.sin(a) * 7.5
        b.frustumBox(cx, cy - 0.5, 0, 0.65, 1.25, cx * 1.08, cy + 0.6, 0, 0.45, 1.0, accent, accent)
      }
      colliders.push(
        { lx: -7.2 * s, ly: 3.5 * s, lz: 0, hx: 1.4 * s, hy: 4.5 * s, hz: 1.4 * s, kind: 'box' },
        { lx: 7.2 * s, ly: 3.5 * s, lz: 0, hx: 1.4 * s, hy: 4.5 * s, hz: 1.4 * s, kind: 'box' },
      )
      break
    }
    case 6: { // Badlands: Red-Rock Canyon Keystone Arch
      b.frustumBox(-6.4, -3.5, 0, 2.5, 2.8, -5.0, 8.8, 0, 1.5, 1.8, dark, mid)
      b.frustumBox(6.4, -3.5, 0, 2.5, 2.8, 5.0, 8.8, 0, 1.5, 1.8, dark, mid)
      b.frustumBox(0, 8.2, 0, 6.6, 2.0, 0, 12.2, 0, 4.8, 1.5, mid, lit)
      b.frustumBox(0, 10.6, 0, 2.2, 2.2, 0, 13.4, 0, 1.6, 1.7, lit, accent)
      colliders.push(
        { lx: -5.9 * s, ly: 3.2 * s, lz: 0, hx: 2.0 * s, hy: 6.5 * s, hz: 2.2 * s, kind: 'box' },
        { lx: 5.9 * s, ly: 3.2 * s, lz: 0, hx: 2.0 * s, hy: 6.5 * s, hz: 2.2 * s, kind: 'box' },
      )
      break
    }
    case 7: { // Moon: Dual Metallic Monoliths + Astrolabe Rings
      b.frustumBox(-4.6, -3.5, 0, 1.35, 2.4, -4.6, 12.0, 0, 1.15, 2.0, dark, metallic)
      b.frustumBox(4.6, -3.5, 0, 1.35, 2.4, 4.6, 12.0, 0, 1.15, 2.0, dark, metallic)
      b.ring(0, 8.5, 0, 7.0, 0.35, 16, 0, Math.PI * 2, 'xy', 0.38, metallic, accent)
      b.ring(0, 8.5, 0, 5.4, 0.28, 16, 0, Math.PI * 2, 'xz', -0.45, metallic, accent)
      colliders.push(
        { lx: -4.6 * s, ly: 4 * s, lz: 0, hx: 1.3 * s, hy: 8 * s, hz: 2.2 * s, kind: 'box' },
        { lx: 4.6 * s, ly: 4 * s, lz: 0, hx: 1.3 * s, hy: 8 * s, hz: 2.2 * s, kind: 'box' },
      )
      break
    }
    default: { // 8 Mire: Sunken Bioluminescent Dolmen & Standing Stones
      const r = 8.8
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2 + 0.4
        const x = Math.cos(a) * r, z = Math.sin(a) * r
        b.frustumBox(x, -3.5, z, 1.7, 1.4, x * 0.85, 6.0, z * 0.85, 1.2, 1.0, dark, mid)
        colliders.push({ lx: x * s, ly: 1.8 * s, lz: z * s, hx: 1.4 * s, hy: 4.5 * s, hz: 1.4 * s, kind: 'cyl' })
      }
      b.frustumBox(0, 5.6, 0, 7.6, 5.4, 0, 7.6, 0, 6.2, 4.2, mid, lit)
      b.prism(0, 5.2, 6.1, 0, 3.6, 2.6, 6, accent, accent)
      break
    }
  }
  return { geometry: b.build(m.scale), colliders }
}

export class Monument implements System {
  private readonly group = new THREE.Group()
  private readonly solidMaterial = new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.76, metalness: 0.14 })
  private readonly clock = uniform(0)
  private readonly effect = uniform(1)
  private readonly fxColor = uniform(new THREE.Color(0x48e8d8))
  private readonly fxMaterial: THREE.SpriteNodeMaterial
  private solidMesh: THREE.Mesh | null = null
  private fxMesh: THREE.Mesh | null = null
  private placement: MonumentPlacement | null = null
  private colliders: PlacedCollider[] = []
  private colTileX = NaN
  private colTileZ = NaN
  private drawDistance = 1600

  constructor(
    private readonly scene: THREE.Scene,
    private readonly world: RAPIER.World,
    private readonly sampler: HeightSampler,
    private readonly camera?: THREE.Camera,
  ) {
    this.group.name = 'monument'
    applyCurve(this.solidMaterial)

    const mSeed = attribute('moteSeed', 'vec3')
    const radiusAttr = attribute('moteRadius', 'float')
    const age = fract(this.clock.div(5.5).add(mSeed.x))
    const angle = mSeed.y.mul(Math.PI * 2).add(age.mul(2.1))
    const rad = radiusAttr.mul(mSeed.z.mul(0.55).add(0.15))
    const rise = float(0.8).add(age.mul(14.5))
    const fxMat = new THREE.SpriteNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
    fxMat.positionNode = vec3(angle.cos().mul(rad), rise, angle.sin().mul(rad))
    const sz = float(0.55).add(mSeed.z.mul(0.65))
    fxMat.scaleNode = vec2(sz, sz)
    const disc = float(1).sub(smoothstep(0.05, 0.5, uv().sub(0.5).length()))
    const fade = smoothstep(0, 0.18, age).mul(float(1).sub(smoothstep(0.55, 1, age)))
    fxMat.opacityNode = disc.mul(disc).mul(fade).mul(0.42).mul(this.effect)
    fxMat.colorNode = mix(this.fxColor, vec3(1, 1, 1), float(0.25))
    applyCurve(fxMat)
    this.fxMaterial = fxMat

    scene.add(this.group)
    this.rebuild()
  }

  setDrawDistance(metres: number): void {
    this.drawDistance = metres
  }

  private clear(): void {
    if (this.solidMesh) {
      this.group.remove(this.solidMesh)
      this.solidMesh.geometry.dispose()
      retire(this.solidMesh)
      this.solidMesh = null
    }
    if (this.fxMesh) {
      unregisterAcrossWater(this.fxMesh)
      this.group.remove(this.fxMesh)
      this.fxMesh.geometry.dispose()
      retire(this.fxMesh)
      this.fxMesh = null
    }
    for (const c of this.colliders) {
      if (c.collider.isValid()) this.world.removeCollider(c.collider, true)
    }
    this.colliders = []
    this.colTileX = NaN
    this.colTileZ = NaN
    this.placement = null
  }

  rebuild(): void {
    this.clear()
    const m = this.sampler.data.monument ?? null
    this.placement = m
    if (!m) {
      this.group.visible = false
      return
    }
    this.group.visible = true
    const { geometry, colliders } = buildMonumentArchetype(m)
    const mesh = new THREE.Mesh(geometry, this.solidMaterial)
    mesh.castShadow = true
    mesh.receiveShadow = true
    mesh.name = 'monument-structure'
    const yaw = Math.atan2(m.dirX, m.dirZ)
    mesh.rotation.y = yaw
    this.group.add(mesh)
    this.solidMesh = mesh

    // Subtle resonance motes floating through the portal/courtyard (28 sprites, 1 draw).
    const count = 28
    const seeds = new Float32Array(count * 3)
    const radii = new Float32Array(count)
    for (let i = 0; i < count; i++) {
      seeds[i * 3] = hash(m.seed + i * 3)
      seeds[i * 3 + 1] = hash(m.seed + i * 3 + 1)
      seeds[i * 3 + 2] = hash(m.seed + i * 3 + 2)
      radii[i] = Math.max(2.5, m.radius * 0.58)
    }
    const plane = new THREE.PlaneGeometry(1, 1)
    const fxGeom = new THREE.InstancedBufferGeometry().copy(plane as unknown as THREE.InstancedBufferGeometry)
    plane.dispose()
    fxGeom.instanceCount = count
    fxGeom.setAttribute('moteSeed', new THREE.InstancedBufferAttribute(seeds, 3))
    fxGeom.setAttribute('moteRadius', new THREE.InstancedBufferAttribute(radii, 1))
    this.fxColor.value.setHex(ACCENT_HEX[m.kind] ?? 0x48e8d8)
    const fxMesh = new THREE.Mesh(fxGeom, this.fxMaterial)
    fxMesh.frustumCulled = false
    fxMesh.renderOrder = 2
    fxMesh.name = 'monument-resonance'
    registerAcrossWater(fxMesh, 'above')
    this.group.add(fxMesh)
    this.fxMesh = fxMesh

    // Static Rapier primitive colliders with yaw aligned to `mesh.rotation.y` (rot Y by atan2(dirX, dirZ)).
    const sinY = Math.sin(yaw)
    const cosY = Math.cos(yaw)
    const qHalf = Math.sin(yaw * 0.5)
    const qW = Math.cos(yaw * 0.5)
    for (const spec of colliders) {
      const desc = (spec.kind === 'cyl'
        ? RAPIER.ColliderDesc.cylinder(spec.hy, spec.hx)
        : RAPIER.ColliderDesc.cuboid(spec.hx, spec.hy, spec.hz)
      )
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
        .setFriction(0.8)
        .setRotation({ x: 0, y: qHalf, z: 0, w: qW })
      const ox = spec.lx * cosY + spec.lz * sinY
      const oz = -spec.lx * sinY + spec.lz * cosY
      desc.setTranslation(m.x + ox, m.y + spec.ly, m.z + oz)
      this.colliders.push({
        collider: this.world.createCollider(desc),
        ox,
        oy: spec.ly,
        oz,
      })
    }
    this.colTileX = m.x
    this.colTileZ = m.z
    this.place()
  }

  /** Shift Rapier colliders to the tile image nearest the player (`keepSeam()`). */
  syncColliders(px: number, pz: number): void {
    const m = this.placement
    if (!m || !this.colliders.length) return
    const size = this.sampler.data.size
    const wx = nearestImage(m.x, px, size)
    const wz = nearestImage(m.z, pz, size)
    if (wx === this.colTileX && wz === this.colTileZ) return
    this.colTileX = wx
    this.colTileZ = wz
    for (const c of this.colliders) {
      if (c.collider.isValid()) c.collider.setTranslation({ x: wx + c.ox, y: m.y + c.oy, z: wz + c.oz })
    }
  }

  private place(): void {
    const m = this.placement
    if (!m || !this.camera) return
    const cam = this.camera.position
    const size = this.sampler.data.size
    const wx = nearestImage(m.x, cam.x, size)
    const wz = nearestImage(m.z, cam.z, size)
    this.group.position.set(wx, m.y, wz)
    const dist = Math.hypot(wx - cam.x, wz - cam.z)
    this.group.visible = dist <= this.drawDistance + m.radius && !overHorizon(wx, wz, m.radius + 6, m.y + 24)
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    if (this.solidMesh) yield this.solidMesh
    if (this.fxMesh) yield this.fxMesh
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  update(dt: number): void {
    this.clock.value += dt
    const eff = Math.max(0, Math.min(2, worldMonumentEffect.value))
    this.effect.value = eff
    if (this.fxMesh) this.fxMesh.visible = eff > 0.01
    this.place()
  }

  dispose(): void {
    this.clear()
    this.solidMaterial.dispose()
    this.fxMaterial.dispose()
    this.scene.remove(this.group)
  }
}
