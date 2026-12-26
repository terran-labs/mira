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
 *   - Hidden beyond `residentMid` (level === 2) and completely omitted (0 meshes, 0 draws)
 *     when no celebration is active (`off` or quiet non-holiday calendar days).
 */
import * as THREE from 'three/webgpu'
import { placeOf } from '../chain'
import { grip, restOf, strand, type Hold, type Shares } from '../worldFauna/skin'
import { smooth } from '../worldFauna/sculpt'
import type { CelebrationCycle } from '../celebrations'
import { createFestiveKnitMaterial, type FestiveKnitMaterialHandle } from '../festiveKnit'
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
  readonly look?: { readonly sit: number }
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

interface MeshBuilder {
  readonly positions: number[]
  readonly normals: number[]
  readonly uvs: number[]
  readonly colors: number[]
  readonly skinIndices: number[]
  readonly skinWeights: number[]
  readonly indices: number[]
  readonly bones: readonly THREE.Object3D[]
  readonly shares: Shares
}

function makeHold(
  b: YetiSkeleton,
  profile: AgeProfile,
  g: number,
  restPos: ReadonlyMap<THREE.Object3D, THREE.Vector3>,
): { bones: THREE.Object3D[]; torso: Hold; armHolds: [Hold, Hold]; skullBone: THREE.Object3D } {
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
  const armHolds = b.arms.map(arm => {
    const sh = at(arm.upper), el = at(arm.lower)
    return strand(root, torso, [
      link(arm.upper, sh.clone().add(new V(0, -.085 * profile.arm, 0)), down, .185 * profile.arm),
      link(arm.lower, el, down, .205 * profile.arm),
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
): void {
  const start = mb.positions.length / 3
  const uCount = closedU ? cols : cols + 1
  const pts: THREE.Vector3[] = []
  for (let r = 0; r <= rows; r++) {
    const v = r / rows
    for (let c = 0; c < uCount; c++) {
      const u = c / cols
      const p = point(u, v)
      pts.push(p)
      mb.positions.push(p.x, p.y, p.z)
      mb.normals.push(0, 1, 0)
      const [su, sv] = uvAt(u, v)
      mb.uvs.push(su, sv)
      mb.colors.push(color.r, color.g, color.b)
      mb.shares.clear()
      weighAt(p, mb.shares)
      grip(mb.shares, mb.bones, mb.skinIndices, mb.skinWeights)
    }
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const cNext = closedU ? (c + 1) % cols : c + 1
      const a = start + r * uCount + c
      const b = start + r * uCount + cNext
      const d = start + (r + 1) * uCount + c
      const e = start + (r + 1) * uCount + cNext
      mb.indices.push(a, b, d, b, e, d)
    }
  }
  void pts
}

interface SweaterCut {
  short: boolean
  hem: number
  collar: number
  cuff: number
  fold: number
  shoulder: number
}

/** Keep the undercoat. Omit a whole lock if any of it reaches the covered
 * stretch of its limb in the bind pose. Its roots then stay hidden as the
 * joints turn, even when a hanging tip has a different weight from its root.
 * Only the index changes. A bare sibling still wears the original geometry. */
function underSweater(mesh: THREE.SkinnedMesh, rig: YetiSkeleton, cut: SweaterCut) {
  const bare = mesh.geometry
  const { start, end } = bare.userData.bodyLocks
  const index = bare.index!.array
  const { position, skinIndex } = bare.attributes
  const sleeve = mesh.skeleton.bones.map((bone: THREE.Object3D) => rig.arms.some(a =>
    bone === a.upper || bone === a.lower || bone === a.foot))
  const leg = mesh.skeleton.bones.map((bone: THREE.Object3D) => rig.limbs.some(l =>
    bone === l.upper || bone === l.lower))
  const kept = index.slice()
  let count = start, tail = index.length
  for (let i = start; i < end; i += 3) {
    const a = index[i], b = index[i + 1], tip = index[i + 2]
    const arm = sleeve[skinIndex.getX(a)]
    const low = arm ? cut.cuff : cut.hem, high = arm ? cut.shoulder : cut.collar
    const u = position.getY(a), v = position.getY(b), w = position.getY(tip)
    // Leave a little room for the ribbing to fold at a bent elbow or waist.
    if (Math.max(u, v, w) >= low - .035 && Math.min(u, v, w) <= high + .035) continue
    // Knees fold under the hem and the inside of a forearm meets the
    // cuff. Put these locks last so they stay on the walker.
    const front = Math.max(position.getX(a), position.getX(b))
    const knee = leg[skinIndex.getX(a)] && front > 0 && Math.max(u, v) > .3
    const elbow = arm && (front > -.04 || Math.max(u, v) > cut.fold)
    if (knee || elbow) {
      kept[--tail] = tip
      kept[--tail] = b
      kept[--tail] = a
      continue
    }
    kept[count++] = a
    kept[count++] = b
    kept[count++] = tip
  }
  kept.set(index.subarray(end), count)
  count += index.length - end
  kept.copyWithin(count, tail)
  const faces = new THREE.BufferAttribute(kept.subarray(0, count + index.length - tail), 1)
  const layer = (n: number) => {
    const geometry = new THREE.BufferGeometry()
    for (const [key, attr] of Object.entries(bare.attributes)) geometry.setAttribute(key, attr)
    geometry.setIndex(faces)
    geometry.setDrawRange(0, n)
    return geometry
  }
  return { standing: layer(faces.count), seated: layer(count) }
}

function buildYetiOutfitGeometry(
  target: YetiWardrobeTarget,
  restPos: ReadonlyMap<THREE.Object3D, THREE.Vector3>,
  cycle: CelebrationCycle,
  mobile: boolean,
): { geometry: THREE.BufferGeometry; bones: THREE.Object3D[]; sweater?: SweaterCut } {
  let sweater: SweaterCut | undefined
  const profile = AGE_PROFILES[target.age]
  const g = profile.girth * 1.03
  const b = target.bones
  const { bones, torso, armHolds, skullBone } = makeHold(b, profile, g, restPos)
  const outfit = VILLAGE_OUTFITS[target.index % VILLAGE_OUTFITS.length]
  const pick = (slot: OutfitPlan['bodySlot']) => new THREE.Color(cycle.palette[slot])
  const bodyColor = pick(outfit.bodySlot)
  const accentColor = pick(outfit.accentSlot)
  const hatColor = pick(outfit.hatSlot)
  const trimColor = new THREE.Color(cycle.palette.trim)
  const pomColor = new THREE.Color(cycle.palette.accent)

  const mb: MeshBuilder = {
    positions: [], normals: [], uvs: [], colors: [],
    skinIndices: [], skinWeights: [], indices: [],
    bones, shares: new Map(),
  }

  const at = (bone: THREE.Object3D) => restPos.get(bone)!.clone()
  const skull = at(b.skull)
  const furEase = profile.shag * 1.15 + .022
  const segs = mobile ? 14 : 20

  const weighTorso = (p: THREE.Vector3, shares: Shares) => torso.weigh(p, 1, shares)
  const weighSkull = (_p: THREE.Vector3, shares: Shares) => { shares.set(skullBone, 1) }

  for (const piece of outfit.pieces) {
    if (piece === 'sweater' || piece === 'short-sweater') {
      // Cozy knit torso tunic from hips to collar, dipping gently at the front throat.
      const rows = mobile ? 7 : 10
      const hLow = 1.16, hHigh = 2.13
      addPatch(mb, segs, rows, (u, v) => {
        const a = u * 2 * PI
        const collarDip = v > .8 ? (v - .8) * 5 * .07 * Math.max(0, cos(a)) : 0
        const h = THREE.MathUtils.lerp(hLow, hHigh, v) - collarDip
        const hemFluff = (v < .12 || v > .88) ? .012 : .004
        return trunkSample(b, profile, g, h, a, furEase + hemFluff)
      }, (u, v) => [u * 4, v], bodyColor, weighTorso, true)

      // Matching sleeves following each arm bone cleanly down to elbow or mid-forearm.
      const sleeveRows = mobile ? 5 : 7
      const sleeveCols = mobile ? 10 : 14
      const short = piece === 'short-sweater'
      for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
        const arm = b.arms[sideIdx], armHold = armHolds[sideIdx]
        const sh = at(arm.upper), el = at(arm.lower), wr = at(arm.foot)
        const cuffY = short ? THREE.MathUtils.lerp(sh.y, el.y, .72) : THREE.MathUtils.lerp(el.y, wr.y, .58)
        const topY = sh.y + .06 * profile.arm
        // The nape folds onto the collar in a wave. A child's forearm
        // doubles back under the short sleeve when sitting at the fire.
        const fold = THREE.MathUtils.lerp(el.y, wr.y, .62)
        sweater = { short, hem: b.height(hLow), collar: b.height(hHigh) + .28 * profile.head,
          cuff: cuffY, fold: fold - .035, shoulder: topY }
        addPatch(mb, sleeveCols, sleeveRows, (u, v) => {
          const a = u * 2 * PI
          const y = THREE.MathUtils.lerp(cuffY, topY, v)
          const tArm = THREE.MathUtils.clamp((sh.y - y) / Math.max(.1, sh.y - wr.y), 0, 1)
          const zCenter = sh.z * (1 + .08 * sin(PI * tArm))
          const rx = THREE.MathUtils.lerp(.26, .20, tArm) * g + furEase * .92
          const rz = THREE.MathUtils.lerp(.22, .18, tArm) * g + furEase * .92
          const cuffFlare = v < .15 ? .012 : 0
          return new V(sh.x + cos(a) * (rx + cuffFlare), y, zCenter + sin(a) * (rz + cuffFlare))
        }, (u, v) => [u * 2, v], bodyColor, (p, shares) => armHold.weigh(p, 1, shares), true)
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
      const scarfCols = segs
      addPatch(mb, scarfCols, 4, (u, v) => {
        const a = u * 2 * PI
        const tilt = -.10 * cos(a)
        const h = THREE.MathUtils.lerp(1.98, 2.19, v) + tilt
        const puff = .028 + .022 * sin(PI * v)
        return trunkSample(b, profile, g, h, a, furEase + puff)
      }, (u, v) => [u * 4, v], accentColor, weighTorso, true)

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
      // Crown dome + ear flaps dipping down over left & right cheeks (a = ±PI/2), raised at brow (a = 0).
      addPatch(mb, hatCols, hatRows, (u, v) => {
        const a = u * 2 * PI
        const ca = cos(a), sa = sin(a)
        const earFlap = Math.exp(-(((Math.abs(sa) - .88) / .30) ** 2)) * (1 - smooth(ca, .18, .55))
        const brimOffset = sz * (.09 + .18 * Math.max(0, ca) - .06 * Math.max(0, -ca) - .17 * earFlap)
        const apexY = skull.y + sz * .50
        const baseY = skull.y + brimOffset
        const y = THREE.MathUtils.lerp(baseY, apexY, v ** .85)
        // Crown contour follows the Yeti skull dome plus fur thickness so zero hair pokes through.
        const arch = Math.sqrt(Math.max(0, 1 - v * v * .94))
        const rx = sz * (.485 * arch + .02 * (1 - v)) + .04
        const rz = sz * (.495 * arch + .02 * (1 - v)) + .04
        const cx = skull.x - sz * (.095 * (1 - v) + .02)
        return new V(cx + ca * rx, y, sa * rz)
      }, (u, v) => [u * 4, v], hatColor, weighSkull, true)

      // Chunky contrasting pom-pom tuft sitting merrily on the crown apex!
      const pomCenter = new V(skull.x - sz * .03, skull.y + sz * .55, 0)
      const pomR = sz * .135
      addPatch(mb, 8, 5, (u, v) => {
        const a = u * 2 * PI
        const phi = (v - .5) * PI
        const cr = cos(phi)
        // Slight organic wool lumpiness so the pom-pom reads fluffy, never sterile sphere.
        const fluff = 1 + .14 * sin(5 * a + 3 * phi) * cos(4 * phi)
        return new V(
          pomCenter.x + pomR * fluff * cr * cos(a),
          pomCenter.y + pomR * fluff * sin(phi),
          pomCenter.z + pomR * fluff * cr * sin(a),
        )
      }, (u, v) => [u * 2, v], pomColor, weighSkull, true)
    }
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(mb.positions, 3))
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(mb.normals, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(mb.uvs, 2))
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(mb.colors, 3))
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(mb.skinIndices, 4))
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(mb.skinWeights, 4))
  geometry.setIndex(mb.indices)
  geometry.computeVertexNormals()
  return { geometry, bones, sweater }
}

export interface YetiCelebrationHandle {
  readonly activeCycle: CelebrationCycle | null
  readonly meshes: readonly THREE.SkinnedMesh[]
  readonly triangles: number
  /** Warm-up mesh (1 representative SkinnedMesh sharing the unified 13-bone layout & knit material). */
  warmMesh(): THREE.SkinnedMesh | undefined
  /** Keep garment visibility synced with each Yeti's root visibility and LOD level (< 2). */
  sync(nextCycle: CelebrationCycle | null): void
  dispose(): void
}

/**
 * Dress every Yeti in the Glacial family for the active global celebration cycle.
 * Must be called while every Yeti skeleton stands in its rest pose (right after `batch.build`).
 * When `initialCycle` is null (`off` or quiet calendar day), creates zero meshes and zero materials.
 */
export function createYetiCelebrationWardrobe(
  group: THREE.Group,
  targets: readonly YetiWardrobeTarget[],
  initialCycle: CelebrationCycle | null,
  mobile: boolean,
): YetiCelebrationHandle {
  // Capture rest-pose bone positions and inverse bind matrices once before animation poses the skeletons,
  // so toggling celebrations live at runtime still skins cleanly with zero distortion!
  // The family and the hall share a mould per age. Reuse its index for each
  // sleeve length, including across live changes to the holiday calendar.
  const longSleeves = new Map<THREE.BufferGeometry, ReturnType<typeof underSweater>>()
  const shortSleeves = new Map<THREE.BufferGeometry, ReturnType<typeof underSweater>>()
  const coats = group.children.filter((m): m is THREE.SkinnedMesh =>
    m instanceof THREE.SkinnedMesh && m.geometry.userData.bodyLocks !== undefined)
  const restRig = targets.map(t => {
    const profile = AGE_PROFILES[t.age]
    const g = profile.girth * 1.03
    const restPos = captureRestPositions(t.bones)
    const { bones } = makeHold(t.bones, profile, g, restPos)
    const inverses = bones.map(bone => restOf(bone, t.root).invert())
    const layers = coats.filter(m => m.skeleton.bones.some((bone: THREE.Object3D) => bone === t.bones.pelvis))
      .map(mesh => ({ mesh, bare: mesh.geometry, tucked: undefined as ReturnType<typeof underSweater> | undefined }))
    return { target: t, restPos, bones, inverses, layers }
  })

  let activeCycle: CelebrationCycle | null = null
  let knit: FestiveKnitMaterialHandle | null = null
  let meshes: THREE.SkinnedMesh[] = []
  let skeletons: THREE.Skeleton[] = []
  let triangles = 0

  function clearMeshes(): void {
    for (const { layers } of restRig) for (const layer of layers) layer.mesh.geometry = layer.bare
    for (const m of meshes) {
      m.removeFromParent()
      m.geometry.dispose()
    }
    for (const s of skeletons) s.dispose()
    meshes = []
    skeletons = []
    triangles = 0
  }

  function rebuild(cycle: CelebrationCycle | null): void {
    activeCycle = cycle
    clearMeshes()
    if (!cycle) {
      knit?.dispose()
      knit = null
      return
    }
    if (!knit) knit = createFestiveKnitMaterial(mobile, cycle)
    else knit.applyCelebration(cycle)

    for (const { target, restPos, bones, inverses, layers } of restRig) {
      const { geometry, sweater } = buildYetiOutfitGeometry(target, restPos, cycle, mobile)
      if (sweater) {
        const cache = sweater.short ? shortSleeves : longSleeves
        for (const layer of layers) {
          layer.tucked = cache.get(layer.bare) ?? underSweater(layer.mesh, target.bones, sweater)
          cache.set(layer.bare, layer.tucked)
        }
      }
      const skeleton = new THREE.Skeleton(
        bones as unknown as THREE.Bone[],
        inverses.map(m => m.clone()),
      )
      const mesh = new THREE.SkinnedMesh(geometry, knit.material)
      mesh.name = `${target.name}, festive outfit`
      mesh.bindMode = THREE.DetachedBindMode
      mesh.bind(skeleton, IDENTITY)
      mesh.castShadow = mesh.receiveShadow = !mobile
      mesh.frustumCulled = false
      mesh.matrixAutoUpdate = false
      mesh.matrixWorldAutoUpdate = false
      mesh.userData.yetiRoot = target.root
      mesh.visible = false
      group.add(mesh)
      meshes.push(mesh)
      skeletons.push(skeleton)
      triangles += geometry.index ? geometry.index.count / 3 : 0
    }
  }

  rebuild(initialCycle)

  return {
    get activeCycle() { return activeCycle },
    get meshes() { return meshes },
    get triangles() { return triangles },
    warmMesh() { return meshes[0] },
    sync(nextCycle: CelebrationCycle | null) {
      if ((nextCycle?.id ?? null) !== (activeCycle?.id ?? null)) {
        rebuild(nextCycle)
      }
      if (!meshes.length) return
      for (let i = 0; i < meshes.length; i++) {
        const mesh = meshes[i]
        const root = mesh.userData.yetiRoot as THREE.Group
        // Keep festive clothing visible out to YETI_OUTFIT_RANGE (75 m) independent of residentMid
        // so visitors arriving ~53 m away see the family dressed on Minimal/Low/Medium presets too.
        const dist2 = root.userData.dist2 as number | undefined
        const inRange = dist2 !== undefined ? dist2 <= YETI_OUTFIT_RANGE_SQ : (root.userData.level ?? 0) < 2
        const visible = root.visible && inRange
        mesh.visible = visible
        const { layers, target } = restRig[i]
        const seated = (target.look?.sit ?? 0) > .2
        for (const { mesh: body, bare, tucked } of layers) {
          if (tucked) body.geometry = !visible ? bare : seated ? tucked.seated : tucked.standing
        }
      }
    },
    dispose() {
      clearMeshes()
      knit?.dispose()
      knit = null
      activeCycle = null
      for (const cache of [longSleeves, shortSleeves]) {
        for (const pair of cache.values()) {
          pair.seated.dispose()
          pair.standing.dispose()
        }
        cache.clear()
      }
    },
  }
}
