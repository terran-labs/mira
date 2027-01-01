/**
 * Bone-skinned procedural cultural clothing for the entire Glacial Yeti village (#1264).
 *
 * Every Yeti in the family (elders, adults, adolescents, children, and the baby rider)
 * wears a deterministic, individually varied outfit driven by the active CelebrationCycle:
 *   - Cozy patterned knit sweaters / tunics (bending naturally across spine & sleeves)
 *   - Woven diagonal sashes & festive waist belts
 *   - Draped neck scarves with hanging tasseled ends
 *   - Cozy ear-flap caps / beanies with knitted bands and chunky wool pom-poms
 *
 * Performance & GPU budget:
 *   - 0 textures / 0 fragment samplers (shares 1 procedural TSL FestiveKnitMaterial)
 *   - 0 extra lights
 *   - 1 SkinnedMesh per Yeti with a unified 13-bone skeleton layout (1 WebGPU pipeline!)
 *   - Hidden beyond YETI_OUTFIT_RANGE and completely omitted (0 meshes, 0 draws)
 *     when no celebration is active (`off` or quiet non-holiday calendar days).
 */
import * as THREE from 'three/webgpu'
import { retire } from '../../../core/retire'
import { LateJob, type SliceStep } from '../../../core/sliced'
import { markStaticCurveTree } from '../../curve'
import { placeOf } from '../chain'
import { grip, restOf, strand, type Hold, type Shares } from '../worldFauna/skin'
import { skinSpeck } from '../worldFauna/batch'
import { smooth } from '../worldFauna/sculpt'
import type { CelebrationCycle } from '../celebrations'
import { createFestiveKnitMaterial, type FestiveKnitMaterialHandle } from '../festiveKnit'
import { keepsake, keepsakeSteps } from '../keepsakes'
import type { YetiSkeleton } from './yetiSkeleton'
import type { YetiAge } from './yetiSpecies'

const V = THREE.Vector3
const IDENTITY = new THREE.Matrix4()
const { sin, cos, PI } = Math

/**
 * Festive outfit visibility range (metres), decoupled from `residentMid` so visitors
 * arriving on `#1275`/`#1274`'s 44 to 52 m approach arc (+9 m camera = ~53 to 61 m
 * from hearth) immediately see the family dressed across every mobile and desktop preset.
 */
export const YETI_OUTFIT_RANGE = 70
const YETI_OUTFIT_RANGE_SQ = YETI_OUTFIT_RANGE * YETI_OUTFIT_RANGE

interface AgeProfile {
  tall: number
  girth: number
  head: number
  arm: number
  shag: number
}

// Mirrors `BUILDS` in `yeti.ts` so every garment clears the real lofted body & fur cleanly.
const AGE_PROFILES: Readonly<Record<YetiAge | 'baby', AgeProfile>> = {
  elder: { tall: .96, girth: 1.04, head: .98, arm: 1, shag: .073 },
  adult: { tall: 1, girth: 1, head: 1, arm: 1, shag: .057 },
  adolescent: { tall: .95, girth: .86, head: 1.14, arm: .95, shag: .052 },
  young: { tall: .76, girth: 1.06, head: 1.5, arm: .795, shag: .061 },
  baby: { tall: .72, girth: 1.1, head: 1.62, arm: .735, shag: .063 },
}

export interface YetiWardrobeTarget {
  readonly index: number
  readonly name: string
  readonly root: THREE.Group
  readonly bones: YetiSkeleton
  readonly age: YetiAge | 'baby'
  readonly carries: boolean
  readonly look?: { readonly sit: number; readonly wave?: number }
  readonly seed: number
}

type OutfitPiece = 'sweater' | 'short-sweater' | 'sash' | 'belt' | 'scarf' | 'hat'

interface OutfitPlan {
  readonly pieces: readonly OutfitPiece[]
  readonly bodySlot: 'primary' | 'secondary' | 'accent' | 'trim'
  readonly accentSlot: 'primary' | 'secondary' | 'accent' | 'trim'
  readonly hatSlot: 'primary' | 'secondary' | 'accent' | 'trim'
  readonly scarfSide: 1 | -1
}

// Curated village outfits across the 10 walkers + 1 baby rider so every family member reads
// distinctly at the hearth (never cloned) and the carrier's woven back sling stays 100% clear.
const VILLAGE_OUTFITS: readonly OutfitPlan[] = [
  // 0: Elder (teacher) — signature full patterned sweater + ear-flap cap with pom-pom
  { pieces: ['sweater', 'hat'], bodySlot: 'primary', accentSlot: 'accent', hatSlot: 'primary', scarfSide: 1 },
  // 1: Adult — contrasting secondary sweater + draped tasseled scarf
  { pieces: ['sweater', 'scarf'], bodySlot: 'secondary', accentSlot: 'primary', hatSlot: 'secondary', scarfSide: -1 },
  // 2: Adolescent — woven diagonal sash + ear-flap cap
  { pieces: ['sash', 'hat'], bodySlot: 'accent', accentSlot: 'primary', hatSlot: 'secondary', scarfSide: 1 },
  // 3: Curious child — short-sleeve patterned sweater + chunky pom-pom cap
  { pieces: ['short-sweater', 'hat'], bodySlot: 'trim', accentSlot: 'primary', hatSlot: 'primary', scarfSide: 1 },
  // 4: Adult carrying baby — ear-flap cap + front-draped scarf (leaves back baby pack 100% clear!)
  { pieces: ['scarf', 'hat'], bodySlot: 'secondary', accentSlot: 'accent', hatSlot: 'primary', scarfSide: 1 },
  // 5: Small child — cozy full sweater + ear-flap cap
  { pieces: ['short-sweater', 'hat'], bodySlot: 'primary', accentSlot: 'accent', hatSlot: 'secondary', scarfSide: -1 },
  // 6: Adolescent — full patterned sweater + draped scarf
  { pieces: ['sweater', 'scarf'], bodySlot: 'trim', accentSlot: 'secondary', hatSlot: 'primary', scarfSide: 1 },
  // 7: Adult — woven diagonal sash + waist belt + ear-flap cap
  { pieces: ['sash', 'belt', 'hat'], bodySlot: 'primary', accentSlot: 'secondary', hatSlot: 'accent', scarfSide: -1 },
  // 8: Adult — full patterned sweater + ear-flap cap
  { pieces: ['sweater', 'hat'], bodySlot: 'secondary', accentSlot: 'accent', hatSlot: 'primary', scarfSide: 1 },
  // 9: Old elder — draped scarf + festive waist belt + ear-flap cap
  { pieces: ['scarf', 'belt', 'hat'], bodySlot: 'accent', accentSlot: 'primary', hatSlot: 'secondary', scarfSide: -1 },
  // 10: Baby rider — adorable ear-flap beanie with oversized pom-pom + tiny scarf
  { pieces: ['scarf', 'hat'], bodySlot: 'primary', accentSlot: 'accent', hatSlot: 'primary', scarfSide: 1 },
]

const outfitOf = (target: YetiWardrobeTarget) => VILLAGE_OUTFITS[target.index % VILLAGE_OUTFITS.length]

interface MeshBuilder {
  readonly positions: number[]
  readonly normals: number[]
  readonly uvs: number[]
  readonly colors: number[]
  readonly skinIndices: number[]
  readonly skinWeights: number[]
  readonly indices: number[]
  readonly joins: number[][]
  readonly bones: readonly THREE.Object3D[]
  readonly shares: Shares
}

function makeHold(
  target: YetiWardrobeTarget,
  profile: AgeProfile,
  g: number,
  restPos: ReadonlyMap<THREE.Object3D, THREE.Vector3>,
): { bones: THREE.Object3D[]; torso: Hold; armHolds: [Hold, Hold]; skullBone: THREE.Object3D } {
  const b = target.bones
  const { root, height: y } = b
  const at = (bone: THREE.Object3D) => restPos.get(bone)!.clone()
  const up = new V(0, 1, 0), down = new V(0, -1, 0)
  const link = (bone: THREE.Object3D, p: THREE.Vector3, way: THREE.Vector3, soft: number) => ({ bone, at: p, way, soft })
  const back = strand(root, b.pelvis, [
    link(b.lumbar, at(b.lumbar), up, .24),
    link(b.ribs, at(b.ribs), up, .24),
    link(b.chest, at(b.chest), up, .24),
    link(b.neck, at(b.neck).add(new V(.13, .035, 0)), new V(.45, 1, 0), .15),
    link(b.nape, at(b.nape), new V(.58, 1, 0), .135),
    link(b.skull, at(b.skull).add(new V(-.07, -.08, 0)), new V(.62, 1, 0), .13),
  ])
  const torso: Hold = {
    root,
    bones: [...back.bones, b.arms[0].clavicle, b.arms[0].upper, b.arms[1].clavicle, b.arms[1].upper],
    weigh(p, amount, shares) {
      const outer = Math.abs(p.z) / g
      const arm = b.arms[p.z > 0 ? 1 : 0]
      const shoulder = smooth(outer, .30, .58) * smooth(p.y, y(1.62), y(1.98)) * (1 - smooth(p.y, y(2.14), y(2.38)))
      const sleeve = .42 * smooth(outer, .40, .62) * (1 - smooth(p.y, y(1.96), y(2.22)))
      if (shoulder) {
        shares.set(arm.clavicle, (shares.get(arm.clavicle) ?? 0) + amount * shoulder * (1 - sleeve))
        shares.set(arm.upper, (shares.get(arm.upper) ?? 0) + amount * shoulder * sleeve)
      }
      const trunk = amount * (1 - shoulder)
      const belly = smooth(p.x / g, -.01, .205) * (1 - smooth(p.y, y(1.73), y(2)))
      back.weigh(p, trunk * (1 - belly), shares)
      const upper = smooth(p.y, y(1.22), y(1.92))
      shares.set(b.pelvis, (shares.get(b.pelvis) ?? 0) + (shares.get(b.lumbar) ?? 0))
      shares.set(b.lumbar, trunk * belly * (1 - upper))
      if (belly) shares.set(b.chest, (shares.get(b.chest) ?? 0) + trunk * belly * upper)
    },
  }
  const short = outfitOf(target).pieces.includes('short-sweater')
  const armHolds = b.arms.map(arm => {
    const sh = at(arm.upper), el = at(arm.lower)
    // The short cuff sits on the upper arm. Keep its original hold so the
    // forearm cannot pull the hem across the skin when the child waves.
    const drop = short ? .085 : .25
    return strand(root, torso, [
      // Carry the chest's white band on the same shoulder weights. Hand the
      // sleeve to the upper arm below the band, before the elbow bends.
      link(arm.upper, sh.clone().add(new V(0, -drop * profile.arm, 0)), down, (short ? .185 : .20) * profile.arm),
      link(arm.lower, el, down, (short ? .205 : .25) * profile.arm),
    ])
  }) as [Hold, Hold]
  // Unified 13-bone skeleton order across every Yeti so WebGPU compiles ONE single pipeline.
  const bones: THREE.Object3D[] = [
    b.pelvis, b.lumbar, b.ribs, b.chest, b.neck, b.nape, b.skull,
    b.arms[0].clavicle, b.arms[0].upper, b.arms[0].lower,
    b.arms[1].clavicle, b.arms[1].upper, b.arms[1].lower,
  ]
  return { bones, torso, armHolds, skullBone: b.skull }
}

function captureRestPositions(b: YetiSkeleton): Map<THREE.Object3D, THREE.Vector3> {
  const tracked: THREE.Object3D[] = [
    b.pelvis, b.lumbar, b.ribs, b.chest, b.neck, b.nape, b.skull,
    b.arms[0].clavicle, b.arms[0].upper, b.arms[0].lower, b.arms[0].foot,
    b.arms[1].clavicle, b.arms[1].upper, b.arms[1].lower, b.arms[1].foot,
  ]
  const map = new Map<THREE.Object3D, THREE.Vector3>()
  for (const bone of tracked) {
    const p = new V()
    placeOf(bone, b.root, p)
    map.set(bone, p)
  }
  return map
}

/** Sample the Yeti's parametric torso ring (matches `yeti.ts` trunk loft + fur clearance). */
function trunkSample(b: YetiSkeleton, profile: AgeProfile, g: number, h: number, angle: number, ease: number): THREE.Vector3 {
  const belly = .50 + .08 * (profile.head - 1)
  const rings: readonly [number, number, number, number][] = [
    [0, 1.084, .402, .475],
    [.078, 1.308, belly, .491],
    [.066, 1.47, belly * .978, .476],
    [.025, 1.677, .464, .544],
    [.018, 1.84, .489, .604],
    [0, 1.98, .495, .638],
    [0, 2.09, .479, .603],
    [.021, 2.16, .469, .534],
    [.038, 2.206, .456, .483],
  ]
  let i = 0
  while (i < rings.length - 2 && h > rings[i + 1][1]) i++
  const r0 = rings[i], r1 = rings[i + 1]
  const t = THREE.MathUtils.clamp((h - r0[1]) / Math.max(1e-4, r1[1] - r0[1]), 0, 1)
  const cx = THREE.MathUtils.lerp(r0[0], r1[0], t)
  const rx = THREE.MathUtils.lerp(r0[2], r1[2], t) * g + ease
  const rz = THREE.MathUtils.lerp(r0[3], r1[3], t) * g + ease
  const x = cx + cos(angle) * rx
  const z = sin(angle) * rz
  // Mirror the rear shoulder/haunch shaping from `yeti.ts` so knitwear wraps evenly over the back.
  const y = b.height(h)
  const rear = smooth(-x / g, .01, .35)
  const sh = smooth(y, b.height(1.70), b.height(2.29)) * (1 - smooth(y, b.height(2.21), b.height(2.48)))
  return new V(x + g * rear * .14 * sh, y, z)
}

function addPatch(
  mb: MeshBuilder,
  cols: number,
  rows: number,
  point: (u: number, v: number) => THREE.Vector3,
  uvAt: (u: number, v: number) => [number, number],
  color: THREE.Color,
  weighAt: (p: THREE.Vector3, shares: Shares) => void,
  closedU = false,
  shoulder?: { centre: THREE.Vector3; start: number; project(p: THREE.Vector3): [number, number] },
): void {
  const stride = cols + 1
  function vertex(p: THREE.Vector3, [s, t]: [number, number]) {
    mb.positions.push(p.x, p.y, p.z)
    mb.normals.push(0, 1, 0)
    mb.uvs.push(s, t)
    mb.colors.push(color.r, color.g, color.b)
    mb.shares.clear()
    weighAt(p, mb.shares)
    grip(mb.shares, mb.bones, mb.skinIndices, mb.skinWeights)
  }
  // Cut a closed tube down the back. Both ends sample the identical point
  // and bone weights, but the last stitch reaches the full repeat count.
  for (let r = 0; r <= rows; r++) {
    const v = r / rows
    const first = mb.positions.length / 3
    for (let c = 0; c <= cols; c++) {
      const turn = closedU ? (c + cols / 2) % cols : c
      const p = point(turn / cols, v)
      vertex(p, shoulder && r > shoulder.start ? shoulder.project(p) : uvAt(c / cols, v))
      if (r && c) {
        const d = first + c - 1, a = d - stride
        mb.indices.push(a, a + 1, d, a + 1, d + 1, d)
      }
    }
    if (shoulder && r === shoulder.start) {
      // Cut the UV seam at the plain course below the collar. Both panels
      // share the same positions, weights and lighting along the seam.
      const rim = first + stride
      for (let c = 0; c <= cols; c++) {
        const p = new V().fromArray(mb.positions, (first + c) * 3)
        vertex(p, shoulder.project(p))
        if (c < cols) mb.joins.push(c ? [first + c, rim + c] : [first, first + cols, rim, rim + cols])
      }
    } else if (closedU) mb.joins.push([first, first + cols])
  }
  if (shoulder) {
    const centre = mb.positions.length / 3, rim = centre - stride
    vertex(shoulder.centre, shoulder.project(shoulder.centre))
    for (let c = 0; c < cols; c++) mb.indices.push(rim + c, rim + c + 1, centre)
  }
}

// Sample a single plain stitch of the same yarn for loose wool and lining.
const plainWool = (): [number, number] => [.75 / 16, .28 / 22]

function pomPom(mb: MeshBuilder, centre: THREE.Vector3, radius: number, color: THREE.Color, skull: THREE.Object3D) {
  const bone = mb.bones.indexOf(skull)
  const [u, v] = plainWool()
  function vertex(p: THREE.Vector3, light: number) {
    const i = mb.positions.length / 3
    mb.positions.push(centre.x + p.x * radius, centre.y + p.y * radius, centre.z + p.z * radius)
    mb.normals.push(0, 1, 0)
    mb.uvs.push(u, v)
    mb.colors.push(color.r * light, color.g * light, color.b * light)
    mb.skinIndices.push(bone, 0, 0, 0)
    mb.skinWeights.push(1, 0, 0, 0)
    return i
  }

  // Four rings and two poles give a round core in the old 80 triangles.
  const p = new V()
  const south = vertex(p.set(0, -1, 0), .73)
  const cols = 10
  for (let r = 1; r <= 4; r++) {
    const latitude = PI * (r / 5 - .5)
    for (let c = 0; c < cols; c++) {
      const a = 2 * PI * c / cols
      const i = vertex(p.set(cos(a) * cos(latitude), sin(latitude), sin(a) * cos(latitude)), .84 + .06 * sin(7 * c + 4 * r))
      const j = c === cols - 1 ? i + 1 - cols : i + 1
      if (r === 1) mb.indices.push(south, i, j)
      else mb.indices.push(i - cols, i, j - cols, j - cols, i, j)
    }
  }
  const north = vertex(p.set(0, 1, 0), .91)
  for (let c = 0; c < cols; c++) mb.indices.push(north - cols + c, north, north - cols + (c + 1) % cols)

  // Short folded ends curl over the exposed wool. Interleave the two
  // halves from bottom to top so the middle draw can stop halfway.
  const woolEnd = mb.indices.length
  const across = new V(), along = new V(), q = new V()
  for (let i = 0; i < 60; i++) {
    const y = -.45 + 1.45 * ((i % 30) + (i < 30 ? .25 : .75)) / 30
    const a = i * PI * (3 - Math.sqrt(5)), width = Math.sqrt(1 - y * y)
    p.set(cos(a) * width, y, sin(a) * width)
    across.set(-sin(a), 0, cos(a)).applyAxisAngle(p, 1.7 * i)
    along.crossVectors(p, across)
    const left = vertex(q.copy(p).multiplyScalar(.9).addScaledVector(across, -.17), .78)
    const fold = vertex(q.copy(p).multiplyScalar(1.015), .97)
    const right = vertex(q.copy(p).multiplyScalar(.9).addScaledVector(across, .17), .81)
    const tip = vertex(q.copy(p).multiplyScalar(1.085 + .035 * sin(i * 7)).addScaledVector(along, .19), 1)
    mb.indices.push(left, fold, tip, fold, right, tip)
  }
  return woolEnd
}

// Only positions and the list of visible triangles can change with the
// outfit. Share the colour, UVs, normals and bone weights with the bare coat.
function coatLayer(bare: THREE.BufferGeometry, points: THREE.BufferGeometry['attributes'][string],
  faces = bare.index!, count = faces.count) {
  const geometry = new THREE.BufferGeometry()
  for (const [key, attr] of Object.entries(bare.attributes)) geometry.setAttribute(key, attr)
  geometry.setAttribute('position', points)
  geometry.setIndex(faces)
  geometry.setDrawRange(0, count)
  return geometry
}

/** The seated pelvis tips back against the snow. Comb the ends towards the
 * skin as they approach that plane. A lock is triangular, so its half width
 * at the root is its full width halfway down. Fade finer points into the
 * undercoat at the close phone framing (about seven metres per 900 pixels).
 * Build once per mould, without a transparent pass or per-frame uploads. */
function* seatedCoat(bare: THREE.BufferGeometry, seat: number, mobile: boolean) {
  const { start, end } = bare.userData.bodyLocks
  const index = bare.index!.array
  const points = bare.attributes.position.clone()
  const root = new V(), edge = new V(), tip = new V()
  const clearance = (p: THREE.Vector3) => p.y - seat + .14 * p.x
  for (let i = start; i < end; i += 3) {
    if ((i - start) % (3 * 512) === 0) yield
    const a = index[i], b = index[i + 1], c = index[i + 2]
    root.fromBufferAttribute(points, a).lerp(edge.fromBufferAttribute(points, b), .5)
    if (root.x >= .04 || root.y < seat - .09 || Math.abs(root.z) > .64) continue
    tip.fromBufferAttribute(points, c)
    const room = clearance(root), gap = Math.min(room, clearance(tip))
    if (gap >= .19) continue
    const width = smooth(root.distanceTo(edge), 0, mobile ? .008 : .004)
    const fold = 1 - smooth(gap, .035, .19)
    // Outermost locks turn along the haunch, losing the last of their
    // projection right where the skin takes the weight.
    const reach = smooth(room, .01, .16) * width
    const limit = Math.min(1, (.012 + .32 * Math.max(0, room)) / Math.max(.001, tip.distanceTo(root)))
    tip.lerp(root, fold * (1 - reach * limit))
    points.setXYZ(c, tip.x, tip.y, tip.z)
  }
  return coatLayer(bare, points)
}

interface SweaterCut {
  short: boolean
  elder: boolean
  hem: number
  collar: number
  dip: number
  cuff: number
  shoulder: number
  sleeveX: number
  sleeveZ: number
}

/** Tailor one copy per mould and sleeve length. The garment keeps its original
 * outline. Skin at a seam turns inside the rim, with one row of overlap so
 * bending the spine or an elbow never opens a view into the body. */
function* underSweater(mesh: THREE.SkinnedMesh, rig: YetiSkeleton, cut: SweaterCut,
  bare: THREE.BufferGeometry, resting: THREE.BufferGeometry) {
  const { start, end } = bare.userData.bodyLocks
  const index = bare.index!.array
  const { position, skinIndex } = bare.attributes
  const sleeve = mesh.skeleton.bones.map((bone: THREE.Object3D) => rig.arms.some(a =>
    bone === a.upper || bone === a.lower || bone === a.foot))
  const leg = mesh.skeleton.bones.map((bone: THREE.Object3D) => rig.limbs.some(l =>
    bone === l.upper || bone === l.lower))
  const shape = position.clone()
  const kept = index.slice()
  const p = new V(), tip = new V(), other = new V()
  const collar = (point: THREE.Vector3) => cut.collar - cut.dip * Math.max(0, point.x) / Math.max(.001, Math.hypot(point.x, point.z))
  const inset = (point: THREE.Vector3, arm: boolean, amount: number) => {
    point.x += ((arm ? cut.sleeveX : 0) - point.x) * amount
    point.z += ((arm ? Math.sign(point.z) * cut.sleeveZ : 0) - point.z) * amount
  }
  // The body is built first. The first strand begins after its last skin vertex.
  const covered = new Uint8Array(index[start])
  for (let i = 0; i < covered.length; i++) {
    if (i % 512 === 0) yield
    p.fromBufferAttribute(position, i)
    const arm = sleeve[skinIndex.getX(i)]
    const top = arm ? cut.shoulder : collar(p)
    const edge = Math.min(p.y - (arm ? cut.cuff : cut.hem), top - p.y)
    // The raised sleeve can turn all the way back onto the shoulder.
    // End the arm inside the cuff, before the upper arm doubles back.
    if (arm && p.y > cut.cuff + .1) covered[i] = 2
    else if (edge >= 0) covered[i] = 1
    inset(p, arm, .31 * smooth(edge, -.09, 0))
    // The collar rolls inward. When a shoulder rises or the chin tucks,
    // moving the seam toward the spine pushes it through that fold.
    // Turn only the covered end of the chest down beneath the ribbing.
    if (!arm && edge >= 0) p.y -= .18 * smooth(p.y, top - .34, top - .035)
    shape.setXYZ(i, p.x, p.y, p.z)
  }
  let count = 0
  for (let i = 0; i < start; i += 3) {
    if (i % (3 * 1024) === 0) yield
    const a = index[i], b = index[i + 1], c = index[i + 2]
    if (covered[a] === 2 || covered[b] === 2 || covered[c] === 2) continue
    if (covered[a] && covered[b] && covered[c]) continue
    kept[count++] = a
    kept[count++] = b
    kept[count++] = c
  }
  const folded = resting.attributes.position.clone()
  folded.array.set(shape.array.subarray(0, covered.length * 3))
  let tail = index.length
  // Only the root decides whether a lock is covered. A lock just outside
  // the edge lies down against the skin instead of disappearing entirely.
  for (let i = start; i < end; i += 3) {
    if ((i - start) % (3 * 512) === 0) yield
    const a = index[i], b = index[i + 1], c = index[i + 2]
    const arm = sleeve[skinIndex.getX(a)]
    p.fromBufferAttribute(position, a).lerp(other.fromBufferAttribute(position, b), .5)
    const low = arm ? cut.cuff : cut.hem, high = arm ? cut.shoulder : collar(p)
    const gap = Math.max(low - p.y, p.y - high)
    if (gap <= 0) continue
    tip.fromBufferAttribute(position, c).sub(p)
    // Fold the down under the jaw and against a raised knee or elbow.
    // Keep the mane down the back of the head.
    const neck = smooth(p.y, cut.shoulder - .28, cut.shoulder - .12)
    const overSleeve = smooth(Math.abs(p.z), .26, .33) * (1 - smooth(p.y, cut.collar + .105, cut.collar + .165))
    const cheek = smooth(p.x, -.025, .055) * (1 - smooth(p.y, cut.collar + .1, cut.collar + .24))
    const shoulder = neck * Math.max(overSleeve, cheek)
    // The elder's longer ruff can sweep over the turned-in ribbing even
    // when the point clears the outer edge. Tuck the entire root under
    // that fold, easing back into the mane above it.
    const ruff = cut.elder && !arm && p.y > high
      ? 1 - smooth(gap, .105, .205) : 0
    const scale = Math.min(1, gap / (Math.abs(tip.y) + .025)) * (1 - Math.max(shoulder, ruff))
    if (neck && p.y > high) {
      // Brush the ends back along the collar where a hanging point
      // would be caught as the head turns.
      const turn = smooth(-tip.y, gap * .35, gap)
      // At the nape the hair already falls backwards. A long point here
      // would fan out across the ribbing like a spoke.
      const back = smooth(-p.x, 0, .14)
      tip.x -= .5 * turn * tip.length() * (1 - back)
      tip.y *= 1 - .72 * turn
      tip.multiplyScalar(1 - back * .85 * (1 - smooth(gap, .09, .29)))
    }
    const knee = leg[skinIndex.getX(a)] ? smooth(p.x, .015, .075) * smooth(p.y, .24, .32) : 0
    const elbow = arm ? smooth(p.x, -.10, -.035) * (1 - smooth(p.y, cut.cuff, cut.cuff + .1)) : 0
    const chin = neck * smooth(p.x, -.05, .035) * (1 - smooth(p.y, cut.collar + .42, cut.collar + .47))
    const fold = Math.max(knee, elbow, chin)
    const press = .31 * Math.max(smooth(-gap, -.09, 0), ruff)
    tip.multiplyScalar(scale).add(p)
    inset(tip, arm, press)
    shape.setXYZ(c, tip.x, tip.y, tip.z)
    if (fold || scale < 1 || press || neck) {
      inset(p, arm, press)
      other.fromBufferAttribute(folded, c)
      if (!neck && other.distanceToSquared(p) < tip.distanceToSquared(p)) tip.copy(other)
      tip.lerp(p, fold)
      folded.setXYZ(c, tip.x, tip.y, tip.z)
    }
    if (press) for (const j of [a, b]) {
      other.fromBufferAttribute(position, j)
      inset(other, arm, press)
      shape.setXYZ(j, other.x, other.y, other.z)
      folded.setXYZ(j, other.x, other.y, other.z)
    }
    // A wave pins the right side of the ruff beneath the raised shoulder.
    // Put those locks last so the same buffers also serve the resting pose.
    if (p.z > .14 && p.y > cut.shoulder - .2 && p.y < cut.collar + .46) {
      kept[--tail] = c
      kept[--tail] = b
      kept[--tail] = a
      continue
    }
    kept[count++] = a
    kept[count++] = b
    kept[count++] = c
  }
  kept.set(index.subarray(end), count)
  count += index.length - end
  kept.copyWithin(count, tail)
  const faces = new THREE.BufferAttribute(kept.subarray(0, count + index.length - tail), 1)
  const layers = {
    standing: coatLayer(bare, shape, faces), seated: coatLayer(bare, folded, faces),
    wave: coatLayer(bare, shape, faces, count), seatedWave: coatLayer(bare, folded, faces, count),
  }
  return { ...layers, dispose() { for (const layer of Object.values(layers)) layer.dispose() } }
}

function* buildYetiOutfitGeometry(
  target: YetiWardrobeTarget,
  restPos: ReadonlyMap<THREE.Object3D, THREE.Vector3>,
  hold: ReturnType<typeof makeHold>,
  cycle: CelebrationCycle,
  mobile: boolean,
): Generator<SliceStep, THREE.BufferGeometry> {
  let sweater: SweaterCut | undefined
  let woolEnd: number | undefined
  const profile = AGE_PROFILES[target.age]
  const g = profile.girth * 1.03
  const b = target.bones
  const { bones, torso, armHolds, skullBone } = hold
  const outfit = outfitOf(target)
  const pick = (slot: OutfitPlan['bodySlot']) => new THREE.Color(cycle.palette[slot])
  const bodyColor = pick(outfit.bodySlot)
  const accentColor = pick(outfit.accentSlot)
  const hatColor = pick(outfit.hatSlot)
  const trimColor = new THREE.Color(cycle.palette.trim)
  const pomColor = new THREE.Color(cycle.palette.accent)

  const mb: MeshBuilder = {
    positions: [], normals: [], uvs: [], colors: [],
    skinIndices: [], skinWeights: [], indices: [], joins: [],
    bones, shares: new Map(),
  }

  const at = (bone: THREE.Object3D) => restPos.get(bone)!.clone()
  const skull = at(b.skull)
  const furEase = profile.shag * 1.15 + .022
  const segs = mobile ? 14 : 20

  const weighTorso = (p: THREE.Vector3, shares: Shares) => torso.weigh(p, 1, shares)
  const weighSkull = (_p: THREE.Vector3, shares: Shares) => { shares.set(skullBone, 1) }

  for (const piece of outfit.pieces) {
    yield
    if (piece === 'sweater' || piece === 'short-sweater') {
      // Put the extra courses along the two turned edges. Sample the same
      // four repeats by height so the diamonds keep their original size.
      const courses = mobile ? [0, .035, .18, .34, .53, .71, .86, .967, 1]
        : [0, .015, .044, .15, .28, .4, .53, .65, .77, .87, .94, .982, 1]
      const height = (row: number) => courses[Math.round(row * courses.length)] ?? 1
      const hLow = 1.16, hHigh = 2.13
      // Turn the ribbing inward over the opening. From above we see this
      // row of stitches instead of looking into the hollow of the tunic.
      addPatch(mb, mobile ? 16 : 28, courses.length, (u, row) => {
        const v = height(row)
        const a = u * 2 * PI
        const collarDip = v > .8 ? (v - .8) * 5 * .07 * Math.max(0, cos(a)) : 0
        const h = THREE.MathUtils.lerp(hLow, hHigh, v) - collarDip
        const edge = Math.min(v, 1 - v)
        const hemFluff = .004 + .013 * (1 - smooth(edge, .035, .105)) - .029 * (1 - smooth(edge, 0, .035))
        const p = trunkSample(b, profile, g, h, a, furEase + hemFluff)
        if (row === 1) p.set(p.x * .52 + .055, p.y - .075, p.z * .52)
        return p
      }, (u, row) => [u * 4, row === 1 ? .93 : height(row)], bodyColor, weighTorso, true)

      // Matching sleeves following each arm bone cleanly down to elbow or mid-forearm.
      const sleeveCols = mobile ? 14 : 22
      const short = piece === 'short-sweater'
      const seamY = b.height(THREE.MathUtils.lerp(hLow, hHigh, .8))
      for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
        yield
        const arm = b.arms[sideIdx], armHold = armHolds[sideIdx]
        const sh = at(arm.upper), el = at(arm.lower), wr = at(arm.foot)
        const cuffY = short ? THREE.MathUtils.lerp(sh.y, el.y, .72) : THREE.MathUtils.lerp(el.y, wr.y, .58)
        const topY = sh.y + .06 * profile.arm
        sweater = { short, elder: target.age === 'elder', hem: b.height(hLow), collar: b.height(hHigh), dip: .07 * profile.tall,
          cuff: cuffY, shoulder: topY, sleeveX: sh.x, sleeveZ: Math.abs(sh.z) }
        // Roll the cuff and finish the shoulder with a shallow dome. Use
        // physical offsets so the short sleeve has the same ribbing.
        const span = (topY - cuffY) / profile.arm
        const seam = (seamY - cuffY) / profile.arm
        // The short sleeve stops above the joint. On the long one, centre a
        // course on the hinge and spend the straight upper arm's rows here.
        const bend = (el.y - cuffY) / profile.arm
        const sleeve = short
          ? mobile ? [0, .026, .16 * span, .4 * span, .8 * seam]
            : [0, .011, .03, .075, .24 * span, .55 * seam, .7 * seam, .87 * seam]
          : mobile ? [0, .028, bend - .148, bend, bend + .164]
            : [0, .009, .032, bend - .212, bend - .105, bend, bend + .105, bend + .212]
        const bands = mobile ? [...sleeve, seam, span - .084, span - .016]
          : [...sleeve, seam, span - .125, span - .055, span - .01]
        const rise = (row: number) => bands[Math.round(row * (bands.length - 1))]
        addPatch(mb, sleeveCols, bands.length - 1, (u, row) => {
          const a = u * 2 * PI
          const h = rise(row)
          const y = cuffY + h * profile.arm
          const tArm = THREE.MathUtils.clamp((sh.y - y) / Math.max(.1, sh.y - wr.y), 0, 1)
          const zCenter = sh.z * (1 + .08 * sin(PI * tArm))
          const rx = THREE.MathUtils.lerp(.26, .20, tArm) * g + furEase * .92
          const rz = THREE.MathUtils.lerp(.22, .18, tArm) * g + furEase * .92
          const cuffFlare = short
            ? .016 * (1 - smooth(h, .03, .085)) - .034 * (1 - smooth(h, 0, .026))
            : .01 * (1 - smooth(h, .028, .15)) - .041 * Math.max(0, 1 - h / .032) ** 3
          // The forearm folds toward +X. Give the opposite side enough
          // ease to keep a round bow as the two bone weights cross.
          const elbow = short ? 0 : .064 * profile.arm * (1 - smooth(Math.abs(h - bend), 0, .28))
          const ease = cuffFlare + elbow * ((1 - cos(a)) / 2) ** 2
          const crown = Math.max(0, 1 - (span - h) / .125)
          const radius = Math.sqrt(1 - crown * crown)
          return new V(sh.x + cos(a) * (rx + ease) * radius, y, zCenter + sin(a) * (rz + ease) * radius)
        }, (u, row) => [u * 2, .8 * rise(row) / seam], bodyColor, (p, shares) => armHold.weigh(p, 1, shares),
        true, {
          centre: new V(sh.x, topY, sh.z), start: sleeve.length,
          project(p) {
            // Run parallel ribs over the entire dome. Match the height of the
            // torso courses including the shallow dip under the chin.
            const dip = .07 * profile.tall * Math.max(0, p.x) / Math.hypot(p.x, p.z)
            const v = .8 + .2 * (p.y - seamY) / (b.height(hHigh) - dip - seamY)
            return [1 - arm.s * 1.12 * p.x / g, v]
          },
        })
      }
    } else if (piece === 'sash') {
      // Diagonal ceremonial woven sash crossing chest & back over one shoulder.
      const s = outfit.scarfSide
      const sashCols = segs
      const sashRows = 4
      addPatch(mb, sashCols, sashRows, (u, v) => {
        const a = u * 2 * PI
        const bandOffset = (v - .5) * .24
        const h = THREE.MathUtils.clamp(1.66 + .38 * sin(a * s + .4) + bandOffset, 1.12, 2.18)
        return trunkSample(b, profile, g, h, a, furEase + .026 + .008 * sin(PI * v))
      }, (u, v) => [u * 5, v], bodyColor, weighTorso, true)
    } else if (piece === 'belt') {
      // Festive patterned waist belt resting over hips/lumbar.
      addPatch(mb, segs, 3, (u, v) => {
        const a = u * 2 * PI
        const h = THREE.MathUtils.lerp(1.22, 1.43, v)
        return trunkSample(b, profile, g, h, a, furEase + .03 + .008 * sin(PI * v))
      }, (u, v) => [u * 4, v], accentColor, weighTorso, true)
    } else if (piece === 'scarf') {
      // Cozy neck loop wrapping the collar + hanging front tasseled scarf tail!
      const s = outfit.scarfSide
      // Turn the edges into the pullover. Leave room between the two
      // surfaces even halfway along a chord at the front of the throat.
      const scarfRows = mobile ? 6 : 8
      const fold = (row: number) => .5 - .5 * cos(PI * row)
      addPatch(mb, mobile ? 20 : 32, scarfRows, (u, row) => {
        const a = u * 2 * PI
        const tilt = -.10 * cos(a)
        const h = THREE.MathUtils.lerp(1.98, 2.19, fold(row)) + tilt
        const puff = -.006 + .063 * sin(PI * row)
        return trunkSample(b, profile, g, h, a, furEase + puff)
      }, (u, row) => [u * 4, fold(row)], accentColor, weighTorso, true)

      // Draped front tail hanging cleanly over the chest on one side (never interferes with back baby pack).
      const tailW = .15 * g
      addPatch(mb, 5, 6, (u, v) => {
        const h = THREE.MathUtils.lerp(1.42, 2.04, v)
        const base = trunkSample(b, profile, g, h, s * .30, furEase + .042 + .018 * (1 - v))
        const spread = (u - .5) * tailW * (1 + .18 * (1 - v))
        return new V(base.x + .02 * (1 - v), base.y, base.z + spread)
      }, (u, v) => [u * 1.1, v], accentColor, weighTorso, false)

      // Three chunky little tassels along the bottom edge of the scarf tail.
      for (const tu of [-.35, 0, .35]) {
        const top = trunkSample(b, profile, g, 1.43, s * .30, furEase + .055)
        top.z += tu * tailW
        const len = .10 * profile.tall
        addPatch(mb, 4, 2, (u, v) => {
          const a = u * 2 * PI
          const r = .018 * (1.2 - .4 * v)
          return new V(top.x + cos(a) * r, top.y - (1 - v) * len, top.z + sin(a) * r)
        }, (u, v) => [u, v], trimColor, weighTorso, true)
      }
    } else if (piece === 'hat') {
      // Cozy ear-flap knit cap / beanie seated snugly on the skull, open over the brow/face,
      // with a patterned knit band and a chunky wool pom-pom crown!
      const sz = profile.head
      const hatCols = mobile ? 14 : 20
      const hatRows = mobile ? 6 : 8
      const apexY = skull.y + sz * .50
      const pomR = sz * .135
      const pomCenter = new V(skull.x - sz * .03, apexY + pomR * .5, 0)
      if (sweater?.elder) {
        // The elder stoops far enough to see through the back of the arm
        // opening. Turn the soft lining up inside the hood across the nape.
        addPatch(mb, 8, 1, (u, v) => {
          const a = PI * (.30 + 1.4 * u)
          return new V(.13 * v + .28 * cos(a), v ? skull.y + .07 : b.height(2.04), .26 * sin(a))
        }, plainWool, new THREE.Color(0xc4ccd1), weighTorso)
      }
      // Crown dome + ear flaps dipping down over left & right cheeks (a = ±PI/2), raised at brow (a = 0).
      addPatch(mb, hatCols, hatRows, (u, v) => {
        const a = u * 2 * PI
        const ca = cos(a), sa = sin(a)
        const earFlap = Math.exp(-(((Math.abs(sa) - .88) / .30) ** 2)) * (1 - smooth(ca, .18, .55))
        const brimOffset = sz * (.09 + .18 * Math.max(0, ca) - .06 * Math.max(0, -ca) - .17 * earFlap)
        // Gather the last stitches inside the wool. Both pieces move with the skull.
        if (v === 1) return new V(pomCenter.x + ca * pomR * .52, apexY, sa * pomR * .52)
        const baseY = skull.y + brimOffset
        const y = THREE.MathUtils.lerp(baseY, apexY, v ** .85)
        // Crown contour follows the Yeti skull dome plus fur thickness so zero hair pokes through.
        const arch = Math.sqrt(Math.max(0, 1 - v * v * .94))
        const rx = sz * (.485 * arch + .02 * (1 - v)) + .04
        const rz = sz * (.495 * arch + .02 * (1 - v)) + .04
        const cx = skull.x - sz * (.095 * (1 - v) + .02)
        return new V(cx + ca * rx, y, sa * rz)
      }, (u, v) => [u * 4, v], hatColor, weighSkull, true)

      yield
      woolEnd = pomPom(mb, pomCenter, pomR, pomColor, skullBone)
    }
  }

  yield
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(mb.positions, 3))
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(mb.normals, 3))
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(mb.colors, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(mb.uvs, 2))
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(mb.skinIndices, 4))
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(mb.skinWeights, 4))
  geometry.setIndex(mb.indices)
  geometry.userData.woolEnd = woolEnd
  geometry.userData.sweater = sweater
  geometry.computeVertexNormals()
  const { normal } = geometry.attributes
  const sum = new V(), n = new V()
  for (const join of mb.joins) {
    sum.setScalar(0)
    for (const i of join) sum.add(n.fromBufferAttribute(normal, i))
    sum.normalize()
    for (const i of join) normal.setXYZ(i, sum.x, sum.y, sum.z)
  }
  return geometry
}

type TuckedCoat = Record<'standing' | 'seated' | 'wave' | 'seatedWave', THREE.BufferGeometry> & { dispose(): void }

export interface YetiCelebrationHandle {
  /** Entry shares this job with the terrain builder. Later changes use the frame budget. */
  readonly preparation: LateJob
  readonly activeCycle: CelebrationCycle | null
  readonly meshes: readonly THREE.SkinnedMesh[]
  readonly triangles: number
  warmMesh(): THREE.SkinnedMesh | undefined
  sync(nextCycle: CelebrationCycle | null): void
  dispose(): void
}

/** Capture the rig at rest, before the first pose. The game takes the initial
 * steps under cover so the camp can light and warm the finished knit. A
 * caller without a frame loop can still take the whole wardrobe at once. */
export function createYetiCelebrationWardrobe(
  group: THREE.Group,
  targets: readonly YetiWardrobeTarget[],
  initialCycle: CelebrationCycle | null,
  mobile: boolean,
  sliced = false,
): YetiCelebrationHandle {
  const seats = new Map<THREE.BufferGeometry, THREE.BufferGeometry>()
  const longSleeves = new Map<THREE.BufferGeometry, TuckedCoat>()
  const shortSleeves = new Map<THREE.BufferGeometry, TuckedCoat>()
  const coats = group.children.filter((m): m is THREE.SkinnedMesh =>
    m instanceof THREE.SkinnedMesh && m.geometry.userData.bodyLocks !== undefined)
  function atRest(target: YetiWardrobeTarget) {
    const profile = AGE_PROFILES[target.age]
    const restPos = captureRestPositions(target.bones)
    const hold = makeHold(target, profile, profile.girth * 1.03, restPos)
    const inverses = hold.bones.map(bone => restOf(bone, target.root).invert())
    const layers = coats.filter(m => m.skeleton.bones.some((bone: THREE.Object3D) => bone === target.bones.pelvis))
      .map(mesh => ({ mesh, bare: mesh.geometry, resting: mesh.geometry, tucked: undefined as TuckedCoat | undefined }))
    return { target, restPos, hold, inverses, layers }
  }
  const restRig: ReturnType<typeof atRest>[] = []

  let activeCycle: CelebrationCycle | null = null
  let requested = initialCycle
  let knit: FestiveKnitMaterialHandle | null = null
  // The knit, the outfits and the coats under them fit the family wherever it lives, so one made again after a brush stroke
  // wears them again (keepsakes.ts). Kept by place in the line, not by name: three grown Yetis are all called Yeti.
  const kept = initialCycle && keepsake('festive knit', () => createFestiveKnitMaterial(mobile, initialCycle))
  let meshes: THREE.SkinnedMesh[] = []
  let warm: THREE.SkinnedMesh | undefined
  let triangles = 0

  function clear(items: THREE.SkinnedMesh[]) {
    if (items === meshes && warm) {
      warm.removeFromParent()
      retire(warm)
      warm.geometry.dispose()
      warm = undefined
    }
    for (const m of items) {
      m.removeFromParent()
      m.geometry.dispose()
      m.skeleton.dispose()
    }
    retire(...items)
    items.length = 0
  }

  function show() {
    for (let i = 0; i < restRig.length; i++) {
      const mesh = meshes[i]
      const { layers, target } = restRig[i]
      const root = target.root
      // The approach to the hearth is further away than residentMid on phones.
      const dist2 = root.userData.dist2 as number | undefined
      const inRange = dist2 !== undefined ? dist2 <= YETI_OUTFIT_RANGE_SQ : (root.userData.level ?? 0) < 2
      const visible = !!mesh && root.visible && inRange
      if (mesh) {
        mesh.visible = visible
        const { geometry } = mesh
        const end = geometry.userData.woolEnd as number | undefined
        if (end !== undefined) {
          const extra = geometry.index!.count - end
          const level = root.userData.level ?? 0
          geometry.setDrawRange(0, end + (level === 2 ? 0 : level === 1 ? extra / 2 : extra))
        }
      }
      const seated = (target.look?.sit ?? 0) > .2
      const waving = (target.look?.wave ?? 0) > .2
      for (const { mesh: body, bare, resting, tucked } of layers) {
        if (!tucked || !visible) body.geometry = seated ? resting : bare
        else if (waving) body.geometry = seated ? tucked.seatedWave : tucked.wave
        else body.geometry = seated ? tucked.seated : tucked.standing
      }
    }
  }

  function* prepare(): Generator<SliceStep, void> {
    for (const target of targets) {
      const rig = atRest(target)
      restRig.push(rig)
      yield
      for (const layer of rig.layers) {
        const { bare } = layer
        layer.resting = seats.get(bare) ??
          (yield* keepsakeSteps(`seated coat ${seats.size}`, () => seatedCoat(bare, target.bones.height(.825), mobile), bare))
        seats.set(bare, layer.resting)
      }
    }
    if (initialCycle) yield* sew(initialCycle, false)
  }

  function* sew(cycle: CelebrationCycle, inPlay: boolean): Generator<SliceStep, void> {
    // Keep the previous outfits until every new one has its matching coat.
    // A second calendar change can cancel this batch between any two stitches.
    const next: THREE.SkinnedMesh[] = []
    const material = knit ?? kept ?? createFestiveKnitMaterial(mobile, cycle)
    let total = 0
    try {
      yield
      for (const [n, { target, restPos, hold, inverses, layers }] of restRig.entries()) {
        const geometry = yield* keepsakeSteps(`outfit ${n}: ${target.index}, ${target.age}`, () => buildYetiOutfitGeometry(target, restPos, hold, cycle, mobile), cycle.id)
        const sweater = geometry.userData.sweater as SweaterCut | undefined
        const skeleton = new THREE.Skeleton(hold.bones as THREE.Bone[], inverses.map(m => m.clone()))
        const mesh = new THREE.SkinnedMesh(geometry, material.material)
        next.push(mesh)
        mesh.name = `${target.name}, festive outfit`
        mesh.bindMode = THREE.DetachedBindMode
        mesh.bind(skeleton, IDENTITY)
        mesh.castShadow = mesh.receiveShadow = !mobile
        mesh.frustumCulled = false
        mesh.matrixAutoUpdate = false
        mesh.matrixWorldAutoUpdate = false
        mesh.userData.yetiRoot = target.root
        mesh.visible = false
        total += geometry.index!.count / 3
        yield
        if (!sweater) continue
        const cache = sweater.short ? shortSleeves : longSleeves
        for (const layer of layers) {
          // A seated or waving model can already be wearing a shortened
          // coat. Always fit from the original, unposed surface.
          layer.tucked = cache.get(layer.bare) ??
            (yield* keepsakeSteps(`${sweater.short ? 'short' : 'long'} tucked coat ${cache.size}`, () => underSweater(layer.mesh, target.bones, sweater, layer.bare, layer.resting), geometry))
          cache.set(layer.bare, layer.tucked)
        }
      }
      clear(meshes)
      material.applyCelebration(cycle)
      knit = material
      meshes = next
      for (const mesh of meshes) group.add(mesh)
      triangles = total
      activeCycle = cycle
      if (inPlay) {
        // A newly enabled celebration can introduce the first knit material
        // after the curved world's initial material walk.
        if (group.userData.staticCurveTree) markStaticCurveTree(group)
        show()
      }
    } finally {
      if (next !== meshes) clear(next)
      if (material !== knit) material.dispose()
    }
  }

  let job = new LateJob(prepare())
  if (!sliced) job.now()
  return {
    get preparation() { return job },
    get activeCycle() { return activeCycle },
    get meshes() { return meshes },
    get triangles() { return triangles },
    warmMesh() {
      // Every outfit uses the same 13 bones. Share the first skeleton and its
      // lit material, but submit only a triangle even for a full winter knit.
      const first = meshes[0]
      if (first && !warm) {
        warm = new THREE.SkinnedMesh(skinSpeck(), first.material)
        warm.name = 'Wildlife warm-up'
        warm.bindMode = first.bindMode
        warm.bind(first.skeleton, IDENTITY)
        warm.castShadow = warm.receiveShadow = !mobile
        warm.visible = warm.frustumCulled = false
        group.add(warm)
      }
      return warm
    },
    sync(nextCycle: CelebrationCycle | null) {
      if (nextCycle?.id !== requested?.id) {
        job.drop()
        requested = nextCycle
        if (!nextCycle) {
          clear(meshes)
          knit?.dispose()
          knit = activeCycle = null
          triangles = 0
        } else if (nextCycle.id !== activeCycle?.id) {
          job = new LateJob(sew(nextCycle, true))
          if (sliced) void job.sliced()
          else job.now()
        }
      }
      show()
    },
    dispose() {
      job.drop()
      clear(meshes)
      for (const { layers } of restRig) for (const layer of layers) layer.mesh.geometry = layer.bare
      knit?.dispose()
      kept?.dispose()
      knit = activeCycle = requested = null
      triangles = 0
      for (const seat of seats.values()) seat.dispose()
      seats.clear()
      for (const cache of [longSleeves, shortSleeves]) {
        for (const coat of cache.values()) coat.dispose()
        cache.clear()
      }
    },
  }
}
