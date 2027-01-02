/**
 * Cooled lobes and clinker along a lava bank (issue 401, technique 4).
 *
 * A lava river builds its own banks: where the flow slops over and cools it leaves low rounded
 * toes of rock lying along the edge, a levee a few hand-widths to knee high, and loose clinker
 * beyond it. Fire uses fractured glass for these same instances. Other worlds keep rounded basalt.
 * They stand where the ground meets the lava's surface
 * (found from the heights, not from the river's planned width), sunk a little into the ground, in
 * uneven runs with gaps, and never on a road's ford. Their surface is the bank's own: the same
 * scorch, sintered contact, fissures and orange glow the ground beside them has (`bankGround`).
 *
 * A look only: no collider, and the ground under them is untouched.
 *
 * Every stone is planted once for a world; a brush stroke plants the banks it reached again. Each has a rank in 0..1 and draws while that is under
 * the look's share times lava.bankRocks, so the three looks and the quality levels differ by a
 * number and build nothing. A stone out of view, past its reach or over the share is not
 * submitted at all. Near and far stones are two shapes, chosen stone by stone for its own size on
 * screen and handed over through `src/world/lod/lodTransitions.ts` (issue 1015).
 */
import * as THREE from 'three/webgpu'
import { Fn, If, attribute, cameraPosition, clamp, float, mix, normalGeometry, normalWorld, positionWorld, smoothstep, time, uniform, vec3 } from 'three/tsl'
import { fastNoise3 } from '../../core/shaderF16'
import { skipInNormalsPrePass } from '../../core/prePassSkip'
import { qualityBudget, resolvedQualityProfile } from '../../core/quality'
import { retire } from '../../core/retire'
import { drain, type SliceStep } from '../../core/sliced'
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js'
import { lavaBankRocks } from '../../../shared/previewParams'
import { nearestImage } from '../../../shared/wrap'
import { applyCurve, markStaticCurveTree } from '../curve'
import { lodDitherKeep } from '../lod/lodFadeNode'
import { LodRing } from '../lod/lodRing'
import { lodLevelMesh, type LodLevelMesh, placeLod, uploadLod } from '../lod/lodInstances'
import { lodEdge, LodField, lodViewFactor, registerLodKind, solidMask } from '../lod/lodTransitions'
import type { TerrainData } from './generate'
import { builtOn, keepPlants } from './madeGround'
import { inLaunch } from './launchCorridor'
import { hash2 } from './noise'
import { type GroundTiles, sameValue } from './groundTiles'
import { BANK_LOOKS, type BankDisc, type BankSources, type BankStrip, bankGround, bankStyleNow } from './lavaBanks'
import { freezeMatrix } from '../staticMatrix'
import { useAdaptiveRoughEnvironment } from './vegBlend'

type N = any // TSL node

/** Metres of ground a block of stones covers: stones are found and left out a block at a time, never drawn by one. */
const ROCK_BLOCK = 48, INV_ROCK_BLOCK = 1 / ROCK_BLOCK
/** Metres the biggest stones reach, and metres of reach for each metre of a stone's radius: a pebble is a speck long before a lobe is. */
const ROCK_FAR = 230, ROCK_FAR_PER_RADIUS = 330
/** Everything a stone draws lies within this many of its radii of its origin (`bankStoneGeometry`). */
const ROCK_BOUND = 1.35
/**
 * The stones' two levels (issue 1015): each stone's own distance for its own radius, in metres for
 * a radius of one. Before, a 48 m block of them changed in one frame. The coarse shape's points
 * are every second point of the fine one, so nothing moves when they change.
 */
export const LAVA_STONE_LOD = registerLodKind({
  id: 'lava.bankStone', levels: ['fine', 'coarse'], transition: 'dither', shadow: 'none',
  reaches: () => [50 * qualityBudget(resolvedQualityProfile()).detail],
})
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
 * plants the same stones.
 *
 * A stone's numbers come from its own bank and its step along it, never from how many were laid before
 * it (#542): a hollow dug at one river must not turn over the stones of every other. A stone one of the
 * player's pieces stands on is left out.
 */
export function plantBankStones(sources: BankSources, ground: BankGround, seed: number): BankStone[] {
  const out: BankStone[] = []
  for (const bank of [...sources.strips, ...sources.discs]) drain(plantBank(bank, ground, seed, out))
  if (ground.world) keepPlants(ground.world, 'lava stones', out, lies)
  return out.filter(stone => !underPiece(ground.world, stone))
}

/** A river's banks or a pool's. */
type Bank = BankStrip | BankDisc

/** How far a bank's stones, and the ground that places them, reach past the edge of its lava, metres. */
const BANK_REACH = 8

/** True where the ground under this bank's stones may have moved. */
function bankMoved(bank: Bank, moved: GroundTiles): boolean {
  if ('radius' in bank) return moved.touches(bank.x, bank.z, bank.radius + BANK_REACH)
  const { points } = bank, reach = bank.half + BANK_REACH
  return points.some((a, i) => {
    const b = points[Math.min(i + 1, points.length - 1)]
    return moved.touchesBox(Math.min(a.x, b.x) - reach, Math.min(a.z, b.z) - reach, Math.max(a.x, b.x) + reach, Math.max(a.z, b.z) + reach)
  })
}

/** The stones of one river or pool, a few steps along it at a time. */
function* plantBank(bank: Bank, ground: BankGround, seed: number, out: BankStone[]): Generator<SliceStep, void> {
  const add = (stone: BankStone) => {
    if (!ground.world || !inLaunch(ground.world, stone.x, stone.z, lies(stone))) out.push(stone)
  }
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
      add({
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
      add({
        x: px, y: ground.heightAt(px, pz) - size * 0.3, z: pz,
        yaw: unit(g, 2) * Math.PI * 2, tilt: (unit(g, 12) - 0.5) * 0.7,
        sx: size * (0.8 + 0.5 * unit(g, 6)), sy: size * (0.55 + 0.35 * unit(g, 16)), sz: size * (0.8 + 0.6 * unit(g, 8)),
        rank: 0.12 + 0.88 * unit(g, 18),
      })
    }
  }
  if ('points' in bank) {
    const strip = bank, pts = strip.points
    if (!pts.length) return
    // Both banks, each its own lane of hashes so they do not mirror one another.
    const left = laneAt(pts[0].x, pts[0].z, 0), right = laneAt(pts[0].x, pts[0].z, 1)
    let along = 0, carry = 0, nth = 0
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i], c = pts[i + 1]
      const dx = c.x - a.x, dz = c.z - a.z, len = Math.sqrt(dx * dx + dz * dz)
      if (len < 1e-6) continue
      const invLen = 1 / len
      const ux = dx * invLen, uz = dz * invLen
      // Skip loose levee stones on steep lava falls where stones would perch inside the chute (#1319).
      if (Math.abs(c.y - a.y) * invLen > 0.55) {
        carry = (carry + Math.ceil((len - carry) / STEP) * STEP) - len
        along += len
        continue
      }
      for (let s = carry; s < len; s += STEP, nth++) {
        const t = s * invLen, x = a.x + dx * t, z = a.z + dz * t, y = a.y + (c.y - a.y) * t
        place(x, z, -uz, ux, y, 0, strip.half + 3.5, along + s, nth, left, strip.half)
        place(x, z, uz, -ux, y, 0, strip.half + 3.5, along + s, nth, right, strip.half)
        if (nth % 16 === 15) yield
      }
      carry = (carry + Math.ceil((len - carry) / STEP) * STEP) - len
      along += len
    }
  } else {
    const disc = bank
    const steps = Math.max(8, Math.floor(disc.radius * 2 * Math.PI / STEP))
    const stepA = (Math.PI * 2) / steps
    const fromD = Math.max(0, disc.radius - 4), reachD = disc.radius + 3.5, lane = laneAt(disc.x, disc.z, 2)
    for (let i = 0; i < steps; i++) {
      const a = i * stepA, nx = Math.cos(a), nz = Math.sin(a)
      place(disc.x, disc.z, nx, nz, disc.surface, fromD, reachD, i * STEP, i, lane, disc.radius)
      if (i % 32 === 31) yield
    }
  }
}

/** How far a stone reaches over the ground. */
const lies = (stone: BankStone): number => Math.max(stone.sx, stone.sz)

/** Whether one of the player's pieces stands where this stone would lie. */
const underPiece = (world: TerrainData | undefined, stone: BankStone): boolean => !!world?.built && builtOn(world, stone.x, stone.z, lies(stone))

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

/** Fire's bank stone. A long point, a thin broken edge and a scooped
 * fracture on top. Both levels have the same silhouette. Only the fine
 * stone has the narrow bevel between the cut sides and the smooth face. */
export function bankShardGeometry(bevel: boolean): THREE.BufferGeometry {
  const rim = [
    [-.46, -.80], [.11, -1.04], [.84, -.5], [.93, -.13],
    [.46, .72], [-.22, .99], [-.85, .35], [-.71, -.44],
  ]
  const positions: number[] = [], indices: number[] = []
  const point = (x: number, y: number, z: number) => {
    positions.push(x, y, z)
    return positions.length / 3 - 1
  }
  const bottom = point(0, -.43, 0), centre = point(.09, .67, -.06)
  const corners = rim.map(([x, z]) => {
    const top = .77 - .29 * x - .18 * z
    const foot = point(x * .83, -.4, z * .83)
    const edge = [x, top - .13, z] as const
    const lip = bevel ? point(x * .91, top, z * .91) : point(...edge)
    return { foot, edge, lip }
  })
  // Split only the broken sides. The normal over the large glass face
  // follows the hollow of the cut, continuous across the triangle fan.
  for (let i = 0; i < corners.length; i++) {
    const a = corners[i], b = corners[(i + 1) % corners.length]
    indices.push(bottom, a.foot, b.foot, centre, b.lip, a.lip)
    const l = point(...a.edge), r = point(...b.edge)
    indices.push(a.foot, l, b.foot, b.foot, l, r)
    if (bevel) indices.push(l, a.lip, r, r, a.lip, b.lip)
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  g.setIndex(indices)
  g.computeVertexNormals()
  g.computeBoundingSphere()
  return g
}

/** The distance everything about a stone's level is measured against: its widest half, in metres. */
const stoneRadius = (s: BankStone) => Math.max(s.sx, s.sy, s.sz)

/** Share of the stones that draw, 0..1: the look's own times lava.bankRocks (which a quality level may lower). */
export function rockShareNow(): number {
  const style = bankStyleNow()
  if (style === 0) return 0
  const amount = Number(lavaBankRocks.value)
  return Math.max(0, Math.min(1, BANK_LOOKS[style - 1].rocks * (Number.isFinite(amount) ? amount : 1)))
}

/** The stones standing on one 48 m square: `count` of them from `first`. */
interface Block { x: number; y: number; z: number; radius: number; first: number; count: number }

export class LavaBankRocks {
  readonly group = new THREE.Group()
  private readonly material: THREE.MeshStandardNodeMaterial
  /** The same surface behind a screen mask, for stones thinning out at the end of their reach. Kept through every rebuild (#1477). */
  private readonly edgeMaterial: THREE.MeshStandardNodeMaterial
  /** Whether stones hand over through a screen mask; the material is built once, so this is settled with it. */
  private readonly masked = solidMask(resolvedQualityProfile() === 'mobile')
  private levels: LodLevelMesh[] = []
  private field = new LodField(LAVA_STONE_LOD, 0)
  private blocks: Block[] = []
  /** Every bank with its own stones, so a brush stroke plants only the banks it reached again. */
  private banks: { bank: Bank; stones: BankStone[] }[] = []
  /** The two shapes of a stone, and how many stones their meshes hold. */
  private shapes?: THREE.BufferGeometry[]
  private readonly glass = uniform(0)
  private room = 0
  /** Every stone, block by block, and its pose in the world. */
  private stones: BankStone[] = []
  private poses = new Float32Array(0)
  private size = 0
  private elapsed = 0
  private lastDrawn = 0
  private lastShare = -1
  private lastReach = -1
  private readonly lastView = new THREE.Matrix4()
  private readonly view = new THREE.Matrix4()
  private readonly frustum = new THREE.Frustum()
  private readonly sphere = new THREE.Sphere()
  private readonly matrix = new THREE.Matrix4()
  private readonly ring = new LodRing()
  private edges: LodLevelMesh[] = []
  /** Stones planted for the world now drawn, whatever share of them shows. */
  planted = 0

  constructor(parent: THREE.Object3D) {
    this.group.name = 'lava-bank-rocks'
    // Every stone carries its own place, so nothing here moves: kept out of the per-render matrix walk (staticMatrix.ts).
    freezeMatrix(this.group)
    parent.add(this.group)
    this.material = this.stoneMaterial(false)
    this.edgeMaterial = this.stoneMaterial(true)
  }

  private stoneMaterial(masked: boolean) {
    const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.7, metalness: 0 })
    material.name = 'Lava bank stones'
    if (resolvedQualityProfile() === 'mobile') material.userData.leanFog = 'underwater'
    useAdaptiveRoughEnvironment(material, 0.84)
    if (masked) material.maskNode = lodDitherKeep(attribute<'float'>('lodFade', 'float'))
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
    // The bank shader and both draw levels are shared. Only the exposed
    // fracture polishes up. The broken sides collect the same ash as basalt.
    const polish = smoothstep(.76, .96, normalGeometry.y).mul(this.glass)
    // Fire's fractured banks meet the same dark, neutral rock as the
    // ground. Keep the basalt variation and the existing lava response.
    const core = basalt.mul(mix(vec3(1), vec3(.49, .62, .75), this.glass))
    const bank = bankGround(p, normalWorld, camDist, core, mix(rough, float(.23), polish), time)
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
    return material
  }

  /** Throw away the stones and plant them for a world. */
  rebuild(sources: BankSources, ground: BankGround, seed: number): void {
    this.clear()
    drain(this.rebuildSteps(sources, ground, seed, null))
  }

  /**
   * The same in the same world, a piece at a time while the old stones stand, for ground that moved only where `moved`
   * says. The banks elsewhere keep their stones. One stroke anywhere planted every bank in the world again, 0.6 s of
   * one frame on a phone (#542).
   */
  *rebuildSteps(sources: BankSources, ground: BankGround, seed: number, moved: GroundTiles | null): Generator<SliceStep, void> {
    const banks: typeof this.banks = []
    let planted: BankStone[] = []
    for (const bank of [...sources.strips, ...sources.discs]) {
      let now = moved && !bankMoved(bank, moved) ? this.banks.find(b => sameValue(b.bank, bank)) : undefined
      if (!now) yield* plantBank(bank, ground, seed, (now = { bank, stones: [] }).stones)
      banks.push(now)
      for (const stone of now.stones) planted.push(stone)
      yield
    }
    // The banks keep every stone, so one comes back when the piece over it is taken down.
    if (ground.world) keepPlants(ground.world, 'lava stones', planted, lies)
    if (ground.world?.built) planted = planted.filter(stone => !underPiece(ground.world, stone))
    const byBlock = new Map<number, { bx: number; bz: number; list: BankStone[] }>()
    for (const s of planted) {
      const bx = Math.floor(s.x * INV_ROCK_BLOCK), bz = Math.floor(s.z * INV_ROCK_BLOCK)
      const key = (bx + 32768) * 65536 + (bz + 32768)
      let bucket = byBlock.get(key)
      if (!bucket) { bucket = { bx, bz, list: [] }; byBlock.set(key, bucket) }
      bucket.list.push(s)
    }
    const m = this.matrix, q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3(), sc = new THREE.Vector3()
    const poses = new Float32Array(planted.length * 16), blocks: Block[] = [], stones: BankStone[] = []
    yield
    for (const { bx, bz, list } of byBlock.values()) {
      const first = stones.length
      let low = Infinity, high = -Infinity, widest = 0
      for (const s of list) {
        q.setFromEuler(e.set(s.tilt, s.yaw, s.tilt * 0.6, 'YXZ'))
        m.compose(v.set(s.x, s.y, s.z), q, sc.set(s.sx, s.sy, s.sz)).toArray(poses, stones.length * 16)
        stones.push(s)
        low = Math.min(low, s.y)
        high = Math.max(high, s.y)
        widest = Math.max(widest, stoneRadius(s))
      }
      blocks.push({
        x: (bx + 0.5) * ROCK_BLOCK, y: (low + high) / 2, z: (bz + 0.5) * ROCK_BLOCK, first, count: list.length,
        radius: Math.hypot(ROCK_BLOCK * Math.SQRT1_2, (high - low) / 2) + widest * ROCK_BOUND,
      })
      yield
    }
    const glass = !!ground.world?.fireRegions && ground.world.settings.look === 0
    const changing = glass !== (this.glass.value > 0)
    let shapes = changing ? undefined : this.shapes
    if (planted.length && !shapes) {
      shapes = glass ? [bankShardGeometry(true), bankShardGeometry(false)] : [3, 1].map(bankStoneGeometry)
    }
    yield
    // From here on in one piece: the stones drawn are all the old ones or all the new.
    if (changing || planted.length > this.room || (!planted.length && !moved)) this.clear()
    else if (!moved) this.ring.leave()
    if (changing) {
      for (const old of this.shapes ?? []) old.dispose()
      this.glass.value = glass ? 1 : 0
    }
    this.shapes = shapes
    this.size = ground.size
    this.banks = banks
    this.blocks = blocks
    this.stones = stones
    this.poses = poses
    this.planted = planted.length
    this.lastShare = -1
    if (!planted.length) {
      // A stroke can drain the last pool. Keep both levels for undo.
      for (const { mesh } of this.levels) { mesh.visible = false; mesh.count = 0 }
      this.ring.hide()
      this.lastDrawn = 0
      return
    }
    this.field = new LodField(LAVA_STONE_LOD, planted.length)
    if (this.levels.length) return
    // Some to spare, so a river somebody pours or a bank they shape does not make the meshes again.
    this.room = Math.ceil(planted.length * 1.1) + 64
    this.levels = this.shapes!.map((shape, k) =>
      lodLevelMesh(shape.clone(), this.material, this.room, `Lava bank stones ${LAVA_STONE_LOD.levels[k]}`, { tinted: false, masked: false }))
    for (const level of this.levels) {
      const { mesh } = level
      mesh.receiveShadow = resolvedQualityProfile() !== 'mobile'
      freezeMatrix(mesh)
      const edge = this.ring.add(level, this.edgeMaterial, this.masked) // Takes over the level's shadow flag.
      freezeMatrix(edge.mesh)
      this.edges.push(edge)
      this.group.add(mesh, edge.mesh)
    }
    markStaticCurveTree(this.group)
  }

  /**
   * Both levels and one masked edge, for the covered preparation: the first stones in sight can be thinning out
   * already. One with no stone in reach gets a stone to draw; the next update puts back what is really there.
   */
  *precompileMeshes(): Iterable<THREE.Mesh> {
    if (!this.planted) return
    for (const { mesh } of [...this.levels, ...this.edges.slice(0, 1)]) {
      if (!mesh.count) {
        mesh.setMatrixAt(0, this.matrix.fromArray(this.poses))
        mesh.count = 1
        mesh.instanceMatrix.clearUpdateRanges()
        mesh.instanceMatrix.needsUpdate = true
        this.lastShare = -1
      }
      yield mesh
    }
  }

  /** Choose each stone's level for the camera. Returns the stones drawn. */
  update(dt: number, camera: THREE.Camera): number {
    const { x, y, z } = camera.position
    if (!this.planted || !Number.isFinite(x + y + z)) return this.lastDrawn
    this.elapsed += Math.max(0, Math.min(0.1, dt))
    const { field, view, frustum, sphere, matrix, size } = this
    const share = rockShareNow(), reaches = LAVA_STONE_LOD.reaches()
    view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    // A hand-over runs on the clock, so it is drawn to its end with a still camera too.
    if (!this.ring.start(this.group) && !field.fading && share === this.lastShare && reaches[0] === this.lastReach && view.equals(this.lastView)) {
      this.elapsed = 0
      return this.lastDrawn
    }
    this.lastShare = share
    this.lastReach = reaches[0]
    this.lastView.copy(view)
    frustum.setFromProjectionMatrix(view, camera.coordinateSystem, camera.reversedDepth)
    const zoom = lodViewFactor((camera as THREE.PerspectiveCamera).fov)
    this.ring.reset()
    for (const { mesh } of this.levels) mesh.count = 0
    field.begin()
    let drawn = 0
    if (share > 0) for (const b of this.blocks) {
      const bx = nearestImage(b.x, x, size), bz = nearestImage(b.z, z, size)
      if (Math.hypot(bx - x, bz - z) > ROCK_FAR + b.radius) continue
      sphere.center.set(bx, b.y, bz)
      sphere.radius = b.radius
      if (!frustum.intersectsSphere(sphere)) continue
      for (let i = b.first; i < b.first + b.count; i++) {
        const s = this.stones[i]
        if (s.rank > share) continue
        const sx = s.x + bx - b.x, sz = s.z + bz - b.z, radius = stoneRadius(s)
        const distance = Math.hypot(sx - x, s.y - y, sz - z)
        const left = lodEdge(distance, Math.min(ROCK_FAR, radius * ROCK_FAR_PER_RADIUS), i)
        if (left <= 0) continue
        sphere.center.set(sx, s.y, sz)
        sphere.radius = radius * ROCK_BOUND
        if (!frustum.intersectsSphere(sphere)) continue
        field.step(i, distance * zoom / radius, this.elapsed, reaches)
        matrix.fromArray(this.poses, i * 16).setPosition(sx, s.y, sz)
        placeLod(this.levels, field, i, matrix, null, left)
        drawn++
      }
    }
    for (const level of this.levels) uploadLod(level)
    this.ring.upload()
    this.elapsed = 0
    this.lastDrawn = drawn
    return drawn
  }

  private clear(): void {
    this.ring.clear()
    for (const { mesh } of this.levels) {
      this.group.remove(mesh)
      mesh.geometry.dispose()
      // retire() disposes each mesh once another holds their shader. Disposed here, the stand-ins the
      // covered preparation plants took it with them, and the first real stones built it in play (#1058).
      retire(mesh)
    }
    this.levels = []
    this.edges = []
    this.room = 0
    this.banks = []
    this.blocks = []
    this.stones = []
    this.lastShare = -1
    this.lastDrawn = 0
    this.planted = 0
  }

  dispose(): void {
    this.clear()
    for (const shape of this.shapes ?? []) shape.dispose()
    this.material.dispose()
    this.edgeMaterial.dispose()
    this.group.parent?.remove(this.group)
  }
}
