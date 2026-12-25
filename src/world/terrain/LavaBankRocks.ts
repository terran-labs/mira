/**
 * Cooled lobes and clinker along a lava bank (issue 401, technique 4).
 *
 * A lava river builds its own banks: where the flow slops over and cools it leaves low rounded
 * toes of rock lying along the edge, a levee a few hand-widths to knee high, and loose clinker
 * beyond it. Here they are one smooth welded blob, instanced: long and flat along the bank for a
 * levee lobe, small and round for clinker. They stand where the ground meets the lava's surface
 * (found from the heights, not from the river's planned width), sunk a little into the ground, in
 * uneven runs with gaps, and never on a road's ford. Their surface is the bank's own: the same
 * scorch, sintered contact, fissures and orange glow the ground beside them has (`bankGround`).
 *
 * A look only: no collider, and the ground under them is untouched.
 *
 * Every stone is planted once for a world. Which of them draw is a uniform: each has a rank in
 * 0..1 and draws while that is under the look's share times lava.bankRocks, so the three looks
 * and the quality levels differ by a number and build nothing. Stones are grouped in blocks of
 * ground; a block draws its fine mesh near the camera, its coarse one further off and nothing
 * beyond (discrete levels of detail, docs/PERFORMANCE-STANDARDS.md).
 */
import * as THREE from 'three/webgpu'
import { Fn, If, attribute, cameraPosition, clamp, float, mix, normalWorld, positionLocal, positionWorld, renderGroup, step, time, uniform, vec3 } from 'three/tsl'
import { fastNoise3 } from '../../core/shaderF16'
import { skipInNormalsPrePass } from '../../core/prePassSkip'
import { resolvedQualityProfile } from '../../core/quality'
import { retire } from '../../core/retire'
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js'
import { lavaBankRocks } from '../../../shared/previewParams'
import { applyCurve, markStaticCurveTree } from '../curve'
import type { TerrainData } from './generate'
import { builtOn, keepPlants } from './madeGround'
import { hash2 } from './noise'
import { BANK_LOOKS, type BankSources, bankGround, bankStyleNow } from './lavaBanks'
import { freezeMatrix } from '../staticMatrix'
import { useAdaptiveRoughEnvironment } from './vegBlend'

type N = any // TSL node

/** Metres of ground a block of stones covers, and how far its fine and coarse meshes draw. */
export const ROCK_BLOCK = 48
export const ROCK_NEAR = 40, ROCK_FAR = 230
const ROCK_NEAR_SQ = ROCK_NEAR * ROCK_NEAR, ROCK_FAR_SQ = ROCK_FAR * ROCK_FAR
const INV_ROCK_BLOCK = 1 / ROCK_BLOCK
/** Metres between candidate places along a bank. */
const STEP = 1.5
/** Never on or beside a road: a ford stays clear. */
const ROAD_CLEAR = 9

export interface BankGround {
  size: number
  heightAt(x: number, z: number): number
  /** Metres to the nearest road at a place, large when none is near. */
  roadDistanceAt(x: number, z: number): number
  /** True where no stone may lie, such as in a cave's mouth or lane (#705). */
  blocked?(x: number, z: number): boolean
  /** The world the banks are in, where a player's pieces may stand on them. */
  world?: TerrainData
}

/** One stone: where it stands, how it is turned and sized, and its rank (it draws while rank < share). */
export interface BankStone { x: number; y: number; z: number; yaw: number; tilt: number; sx: number; sy: number; sz: number; rank: number }

const unit = (h: number, shift: number) => ((h >>> shift) & 1023) / 1023
/** Smooth noise along a bank, 0..1: where a levee runs and where it breaks. */
const run = (s: number, seed: number) => {
  const i = Math.floor(s), f = s - i, t = f * f * (3 - 2 * f)
  return unit(hash2(i, seed, 17), 3) * (1 - t) + unit(hash2(i + 1, seed, 17), 3) * t
}

/**
 * The place the ground rises through the lava's surface, walking from (x, z) along (nx, nz):
 * metres from the start, or -1 when it does not within `reach` (a bank missing, a fall).
 */
export function bankContact(ground: BankGround, x: number, z: number, nx: number, nz: number, surface: number, from: number, reach: number): number {
  let previous = ground.heightAt(x + nx * from, z + nz * from) - surface
  if (previous >= 0) return -1 // already dry at the start: the channel is narrower than its line here
  for (let d = from + 0.3; d <= reach; d += 0.3) {
    const h = ground.heightAt(x + nx * d, z + nz * d) - surface
    if (h >= 0) return d - 0.3 * (h / Math.max(1e-6, h - previous))
    previous = h
  }
  return -1
}

/** What a bank draws its numbers by: where its lava is, so another river or pool in the world shifts none of them. */
const laneAt = (x: number, z: number, side: number): number => hash2(Math.round(x * 4), Math.round(z * 4), 7331 + side) >>> 8

/**
 * Every stone of a world's banks. Deterministic in the sources and the seed: the same world
 * plants the same stones. `out` is appended to and returned.
 *
 * A stone's numbers come from its own bank and its step along it, never from how many were laid before
 * it (#542): a hollow dug at one river must not turn over the stones of every other. A stone one of the
 * player's pieces stands on is left out.
 */
export function plantBankStones(sources: BankSources, ground: BankGround, seed: number, out: BankStone[] = []): BankStone[] {
  const place = (x: number, z: number, nx: number, nz: number, surface: number, start: number, reach: number, along: number, nth: number, lane: number, edge: number) => {
    let contact = bankContact(ground, x, z, nx, nz, surface, start, reach)
    if (contact < 0) {
      // No channel here: the lava stands on the ground as a low slab, its edge draped down onto
      // it. The bank is then the foot of that edge, if the ground there is near the surface.
      const drop = surface - ground.heightAt(x + nx * edge, z + nz * edge)
      if (!(drop > -0.2 && drop < 2.6)) return
      contact = edge
    }
    const bx = x + nx * contact, bz = z + nz * contact
    if (ground.roadDistanceAt(bx, bz) < ROAD_CLEAR) return
    if (ground.blocked?.(bx, bz)) return
    // A bank steeper than a scree slope carries nothing: the lava runs against a wall there.
    const rise = ground.heightAt(bx + nx * 1.2, bz + nz * 1.2) - ground.heightAt(bx, bz)
    if (rise > 1.5) return
    const h = hash2(nth, lane, seed)
    const levee = run(along * 0.11, lane * 7 + seed)
    // A levee lobe: long along the bank, low, in runs that break (rank low where the run is strong).
    if (levee > 0.42) {
      const tangent = Math.atan2(-nx, nz)
      const strength = Math.min(1, (levee - 0.42) / 0.35)
      // Toes of very different sizes, some pushed out over the bank and some held back: a row
      // of equal stones reads as a kerb.
      const out0 = -0.25 + 0.95 * unit(h, 0) * unit(h, 15)
      const px = bx + nx * out0 - nz * (unit(h, 17) - 0.5) * 0.7, pz = bz + nz * out0 + nx * (unit(h, 17) - 0.5) * 0.7
      const big = unit(h, 2) * unit(h, 9)
      const height = 0.3 + 0.5 * strength * (0.35 + 0.65 * big)
      out.push({
        x: px, y: ground.heightAt(px, pz) - height * 0.42, z: pz,
        yaw: tangent + (unit(h, 20) - 0.5) * 0.9, tilt: (unit(h, 5) - 0.5) * 0.22,
        sx: 0.4 + 0.75 * big + 0.2 * unit(h, 12), sy: height, sz: 0.6 + 1.5 * big + 0.3 * unit(h, 6),
        rank: 0.02 + 0.98 * Math.min(1, (1 - strength) * (0.4 + 0.5 * unit(h, 14)) + 0.3 * unit(h, 22)),
      })
    }
    // Clinker: a few small stones scattered behind the contact, more where the levee is not.
    const count = 1 + Math.floor(unit(h, 7) * 3)
    for (let i = 0; i < count; i++) {
      const g = hash2(nth * 3 + i, lane + 31, seed)
      const back = 0.5 + 2.6 * unit(g, 0) * unit(g, 10), side = (unit(g, 20) - 0.5) * STEP * 1.6
      const px = bx + nx * back - nz * side, pz = bz + nz * back + nx * side
      if (ground.roadDistanceAt(px, pz) < ROAD_CLEAR) continue
      const size = 0.16 + 0.34 * unit(g, 4) * unit(g, 14)
      out.push({
        x: px, y: ground.heightAt(px, pz) - size * 0.3, z: pz,
        yaw: unit(g, 2) * Math.PI * 2, tilt: (unit(g, 12) - 0.5) * 0.7,
        sx: size * (0.8 + 0.5 * unit(g, 6)), sy: size * (0.55 + 0.35 * unit(g, 16)), sz: size * (0.8 + 0.6 * unit(g, 8)),
        rank: 0.12 + 0.88 * unit(g, 18),
      })
    }
  }
  for (const strip of sources.strips) {
    const pts = strip.points
    if (!pts.length) continue
    // Both banks, each its own lane of hashes so they do not mirror one another.
    const left = laneAt(pts[0].x, pts[0].z, 0), right = laneAt(pts[0].x, pts[0].z, 1)
    let along = 0, carry = 0, nth = 0
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i], c = pts[i + 1]
      const dx = c.x - a.x, dz = c.z - a.z, len = Math.sqrt(dx * dx + dz * dz)
      if (len < 1e-6) continue
      const invLen = 1 / len
      const ux = dx * invLen, uz = dz * invLen
      for (let s = carry; s < len; s += STEP, nth++) {
        const t = s * invLen, x = a.x + dx * t, z = a.z + dz * t, y = a.y + (c.y - a.y) * t
        place(x, z, -uz, ux, y, 0, strip.half + 3.5, along + s, nth, left, strip.half)
        place(x, z, uz, -ux, y, 0, strip.half + 3.5, along + s, nth, right, strip.half)
      }
      carry = (carry + Math.ceil((len - carry) / STEP) * STEP) - len
      along += len
    }
  }
  for (const disc of sources.discs) {
    const steps = Math.max(8, Math.floor(disc.radius * 2 * Math.PI / STEP))
    const stepA = (Math.PI * 2) / steps
    const fromD = Math.max(0, disc.radius - 4), reachD = disc.radius + 3.5, lane = laneAt(disc.x, disc.z, 2)
    for (let i = 0; i < steps; i++) {
      const a = i * stepA, nx = Math.cos(a), nz = Math.sin(a)
      place(disc.x, disc.z, nx, nz, disc.surface, fromD, reachD, i * STEP, i, lane, disc.radius)
    }
  }
  const { world } = ground
  if (!world) return out
  const reach = (stone: BankStone) => Math.max(stone.sx, stone.sz)
  keepPlants(world, 'lava stones', out, reach)
  return world.built ? out.filter(stone => !builtOn(world, stone.x, stone.z, reach(stone))) : out
}

/** A smooth welded blob: an icosphere pushed about by a few broad lumps, flat underneath. */
export function bankStoneGeometry(detail: number): THREE.BufferGeometry {
  const raw = new THREE.IcosahedronGeometry(1, detail)
  raw.deleteAttribute('uv')
  const g = mergeVertices(raw, 1e-4)
  raw.dispose()
  const p = g.getAttribute('position') as THREE.BufferAttribute
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i)
    // Broad lumps and a ropy ripple across the long axis: the folded skin of pahoehoe.
    const lump = 1 + 0.16 * Math.sin(x * 2.1 + 0.7) * Math.cos(z * 1.7 + y) + 0.1 * Math.sin(y * 3.1 + z * 2.3 + 1.9)
    const rope = 0.035 * Math.sin(z * 9 + Math.sin(x * 3) * 1.4) * Math.max(0, y + 0.2)
    const r = lump + rope
    // Flat and tucked in below the middle, so it sits in the ground and does not perch on it.
    p.setXYZ(i, x * r, (y < 0 ? y * 0.45 : y) * r, z * r)
  }
  g.computeVertexNormals()
  g.computeBoundingSphere()
  return g
}

/** Share of the stones that draw, 0..1: the look's own times lava.bankRocks (which a quality level may lower). */
export function rockShareNow(): number {
  const style = bankStyleNow()
  if (style === 0) return 0
  const amount = Number(lavaBankRocks.value)
  return Math.max(0, Math.min(1, BANK_LOOKS[style - 1].rocks * (Number.isFinite(amount) ? amount : 1)))
}

interface Block { group: THREE.Group; fine: THREE.InstancedMesh; coarse: THREE.InstancedMesh; x: number; z: number }

export class LavaBankRocks {
  readonly group = new THREE.Group()
  private readonly fineGeometry = bankStoneGeometry(3)
  private readonly coarseGeometry = bankStoneGeometry(1)
  private readonly material: THREE.MeshStandardNodeMaterial
  private blocks: Block[] = []
  private size = 0
  private anyVisible = false
  private lastCamX = NaN
  private lastCamZ = NaN
  private lastDrawn = 0
  /** Stones planted for the world now drawn, whatever share of them shows. */
  planted = 0

  constructor(parent: THREE.Object3D) {
    this.group.name = 'lava-bank-rocks'
    // Each bank block moves only to re-seat across the seam (update): kept out of the per-render matrix walk (staticMatrix.ts).
    freezeMatrix(this.group)
    parent.add(this.group)
    const share = (uniform(0) as N).setGroup(renderGroup).onRenderUpdate(() => rockShareNow())
    const rank = attribute('rank', 'float') as N
    const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.7, metalness: 0 })
    material.name = 'Lava bank stones'
    if (resolvedQualityProfile() === 'mobile') material.userData.leanFog = 'underwater'
    useAdaptiveRoughEnvironment(material, 0.84)
    // A stone below the share is not drawn: collapsed to a point, in the vertex stage.
    material.positionNode = (positionLocal as N).mul(step(rank, share))
    const p = positionWorld as N
    // Hoist per-stone camera distance to a vertex varying so bankGround, fine-noise fade, and rockFade
    // share one vertex sqrt() instead of a per-fragment length().
    const camDist = p.sub(cameraPosition).length().toVarying('vRockCamDist')
    // Cooled basalt: near black, a little iron brown and grey in broad patches, finer mottle on it.
    // Skip the fine 5.3/m 3D Perlin noise past 70 m (coarse LOD stones) where it falls below a pixel.
    const broad = (fastNoise3(p.mul(0.9)) as N).mul(0.5).add(0.5).toVar()
    const fine = Fn(() => {
      const f = float(0.5).toVar()
      If(camDist.lessThan(70), () => {
        const raw = (fastNoise3(p.mul(5.3).add(11.1)) as N).mul(0.5).add(0.5)
        If(camDist.greaterThan(35), () => {
          const ft = clamp(camDist.sub(35).mul(1 / 35), 0, 1).toVar()
          const fade = float(1).sub(ft.mul(ft).mul(float(3).sub(ft.mul(2))))
          f.assign(mix(float(0.5), raw, fade))
        }).Else(() => {
          f.assign(raw)
        })
      })
      return f
    })().toVar()
    const basalt = mix(vec3(0.014, 0.011, 0.01), vec3(0.075, 0.056, 0.046), broad.mul(broad).mul(0.75).add(fine.mul(0.25)))
    const rough = mix(float(0.42), float(0.88), fine.mul(0.6).add(broad.mul(0.4)))
    const bank = bankGround(p, normalWorld, camDist, basalt, rough, time)
    material.colorNode = skipInNormalsPrePass(bank.colour, vec3(0.5))
    material.roughnessNode = skipInNormalsPrePass(bank.roughness, float(1))
    // A stone takes a little more of the lava's glow than open ground: it stands up into it.
    // Skip rockFade Hermite on the nearest 80% of stone draw range (camDist <= ROCK_FAR * 0.8 -> rockFade == 1).
    material.emissiveNode = skipInNormalsPrePass(Fn(() => {
      const rockFade = float(1).toVar()
      If(camDist.greaterThan(ROCK_FAR * 0.8), () => {
        If(camDist.lessThan(ROCK_FAR), () => {
          const rockFadeT = clamp(camDist.sub(ROCK_FAR * 0.8).mul(1 / (ROCK_FAR * 0.2)), 0, 1).toVar()
          rockFade.assign(float(1).sub(rockFadeT.mul(rockFadeT).mul(float(3).sub(rockFadeT.mul(2)))))
        }).Else(() => {
          rockFade.assign(0)
        })
      })
      return bank.light.mul(1.15).mul(rockFade)
    })(), vec3(0))
    applyCurve(material)
    this.material = material
  }

  /** Throw away the stones and plant them for a world. */
  rebuild(sources: BankSources, ground: BankGround, seed: number): void {
    this.clear()
    this.size = ground.size
    this.lastCamX = NaN
    this.lastCamZ = NaN
    this.lastDrawn = 0
    const stones = plantBankStones(sources, ground, seed)
    this.planted = stones.length
    if (!stones.length) return
    const byBlock = new Map<number, { bx: number; bz: number; list: BankStone[] }>()
    for (let i = 0; i < stones.length; i++) {
      const s = stones[i]
      const bx = Math.floor(s.x * INV_ROCK_BLOCK), bz = Math.floor(s.z * INV_ROCK_BLOCK)
      const key = (bx + 32768) * 65536 + (bz + 32768)
      let bucket = byBlock.get(key)
      if (!bucket) { bucket = { bx, bz, list: [] }; byBlock.set(key, bucket) }
      bucket.list.push(s)
    }
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3(), sc = new THREE.Vector3()
    for (const { bx, bz, list } of byBlock.values()) {
      const cx = (bx + 0.5) * ROCK_BLOCK, cz = (bz + 0.5) * ROCK_BLOCK
      const ranks = new Float32Array(list.length)
      const fine = new THREE.InstancedMesh(this.fineGeometry.clone(), this.material, list.length)
      let low = Infinity, high = -Infinity
      for (let i = 0; i < list.length; i++) {
        const s = list[i]
        e.set(s.tilt, s.yaw, s.tilt * 0.6, 'YXZ')
        q.setFromEuler(e)
        m.compose(v.set(s.x - cx, s.y, s.z - cz), q, sc.set(s.sx, s.sy, s.sz))
        fine.setMatrixAt(i, m)
        ranks[i] = s.rank
        if (s.y < low) low = s.y
        if (s.y > high) high = s.y
      }
      // The rank rides with each instance; the coarse mesh shares the same matrices and ranks.
      const rankAttribute = new THREE.InstancedBufferAttribute(ranks, 1)
      fine.geometry.setAttribute('rank', rankAttribute)
      const coarse = new THREE.InstancedMesh(this.coarseGeometry.clone(), this.material, list.length)
      coarse.instanceMatrix = fine.instanceMatrix
      coarse.geometry.setAttribute('rank', rankAttribute)
      const halfR = ROCK_BLOCK * 0.75, halfH = (high - low) * 0.5 + 2
      const sphere = new THREE.Sphere(new THREE.Vector3(0, (low + high) * 0.5, 0), Math.sqrt(halfR * halfR + halfH * halfH))
      for (const mesh of [fine, coarse]) {
        mesh.boundingSphere = sphere
        mesh.castShadow = false
        mesh.receiveShadow = resolvedQualityProfile() !== 'mobile'
        mesh.visible = false
      }
      const group = new THREE.Group()
      group.position.set(cx, 0, cz)
      freezeMatrix(fine); freezeMatrix(coarse); freezeMatrix(group)
      group.add(fine, coarse)
      this.group.add(group)
      this.blocks.push({ group, fine, coarse, x: cx, z: cz })
    }
    markStaticCurveTree(this.group)
  }

  /** One mesh of each detail, for the covered preparation: every block shares their material. */
  *precompileMeshes(): Iterable<THREE.Mesh> {
    const first = this.blocks[0]
    if (first) { yield first.fine; yield first.coarse }
  }

  /** Choose each block's level of detail for the camera. Returns the blocks drawn. */
  update(cameraX: number, cameraZ: number): number {
    if (!Number.isFinite(cameraX) || !Number.isFinite(cameraZ)) return this.lastDrawn
    const on = rockShareNow() > 0
    if (!on) {
      if (!this.anyVisible) return 0
      for (let i = 0; i < this.blocks.length; i++) {
        const b = this.blocks[i]
        b.fine.visible = false
        b.coarse.visible = false
      }
      this.anyVisible = false
      this.lastCamX = NaN
      this.lastDrawn = 0
      return 0
    }
    if (cameraX === this.lastCamX && cameraZ === this.lastCamZ) return this.lastDrawn
    this.lastCamX = cameraX
    this.lastCamZ = cameraZ
    let drawn = 0
    const size = this.size
    const half = size * 0.5
    const invSize = size > 0 ? 1 / size : 0
    for (let i = 0; i < this.blocks.length; i++) {
      const b = this.blocks[i]
      let dx = b.x - cameraX
      let x = b.x
      if (size > 0 && (dx > half || dx < -half)) {
        dx -= Math.round(dx * invSize) * size
        x = cameraX + dx
      }
      let dz = b.z - cameraZ
      let z = b.z
      if (size > 0 && (dz > half || dz < -half)) {
        dz -= Math.round(dz * invSize) * size
        z = cameraZ + dz
      }
      const d2 = dx * dx + dz * dz
      const fine = d2 < ROCK_NEAR_SQ, coarse = !fine && d2 < ROCK_FAR_SQ
      if (b.fine.visible !== fine) b.fine.visible = fine
      if (b.coarse.visible !== coarse) b.coarse.visible = coarse
      if (fine || coarse) {
        if (b.group.position.x !== x || b.group.position.z !== z) { b.group.position.set(x, 0, z); b.group.updateMatrix(); b.group.updateMatrixWorld() }
        drawn++
      }
    }
    this.anyVisible = drawn > 0
    this.lastDrawn = drawn
    return drawn
  }

  private clear(): void {
    for (const b of this.blocks) {
      this.group.remove(b.group)
      b.fine.geometry.dispose(); b.coarse.geometry.dispose()
      // retire() disposes each mesh once another holds their shader. Disposed here, the stand-ins the
      // covered preparation plants took it with them, and the first real stones built it in play (#1058).
      retire(b.fine, b.coarse)
    }
    this.blocks = []
    this.anyVisible = false
    this.planted = 0
  }

  dispose(): void {
    this.clear()
    this.fineGeometry.dispose(); this.coarseGeometry.dispose()
    this.material.dispose()
    this.group.parent?.remove(this.group)
  }
}
