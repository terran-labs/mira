/**
 * Live festive Glacial Yeti village props & Easter eggs (#1264).
 *
 * Activated automatically whenever the Keystone species global holiday celebration cycle
 * is active (zero props, zero draw calls, and zero cost when off or on quiet calendar days).
 *
 * Includes:
 *   - Compact packed present shelter/hut seated firmly on terrain (`ground(x, z)`), sized cozy
 *     so 15 colorful procedural wrapped presents, gift sacks & ribboned rolls pack most of it
 *     with warm baked interior emissive glow (zero dynamic lights!).
 *   - Two cozy glowing round wool-tuft hearth tents with snow caps, cultural knit bands, and
 *     chunky crown tufts tucked cleanly along the camp perimeter.
 *   - Main shelter festive arch trim + corner gift bundles + sled delivery gift stack.
 *   - High cultural garlands & bunting pennants strung along the shelter, windbreak & sign.
 *   - Silhouette-adapting glowing cultural lamps (ice lanterns / ribbed festival lanterns /
 *     terracotta diyas / star fanous) flanking the camp entrance & structures.
 *   - Delightful Easter eggs: a carved smiling Snow-Yeti friend in matching holiday cap & scarf,
 *     plus a miniature snow-dusted celebration star-tree / shrine beside the hearth.
 *
 * Strict Pixel 11 Pro 60 fps budget:
 *   - 3 merged draw calls total (1 knit, 1 structure/trim, 1 emissive glow)
 *   - 0 extra textures / 0 extra fragment samplers
 *   - 0 extra dynamic or shadow-casting lights
 *   - Keeps the player arrival lane (`z > 0, |x| < 4`), campfire ring (`r < 5`), and Yeti
 *     seating/walking paths completely clear.
 */
import * as THREE from 'three/webgpu'
import { attribute, uniform } from 'three/tsl'
import { drain, type SliceStep } from '../../core/sliced'
import type { CelebrationCycle } from '../creatures/celebrations'
import { createFestiveKnitMaterial } from '../creatures/festiveKnit'
import { keepsake } from '../creatures/keepsakes'
import { useAnimalLight } from '../creatures/worldFauna/coatLight'
import { randomStream, scenery, type Ground } from '../creatures/worldFauna/sculpt'
import { railX, railZ, shelterFront, signHeight, sleds, stakes, stoneX, stoneZ } from './layout'
import { ash, bark, cord, cos, PI, sin, V } from './objects/surface'

/** Single source of truth shared by festive visuals (`celebration.ts`) and solid colliders (`solids.ts`). */
export const FESTIVE_CAMP_LAYOUT = {
  presentHut: { x: 7.12, z: 1.75, angle: -1.35, halfW: 1.15, halfD: .88, height: 1.72 },
  leftTent: { x: -4.85, z: -7.25, doorYaw: .62, radius: 1.30, height: 2.35 },
  rightTent: { x: 6.95, z: -5.25, doorYaw: -.95, radius: 1.30, height: 2.35 },
  starTree: { x: 7.05, z: 4.65, radius: .52, height: 1.66 },
  snowYeti: { x: 8.92, z: -4.24, facing: -2.15, radius: .42, height: 1.50 },
} as const

export type FestiveSolidKind = keyof typeof FESTIVE_CAMP_LAYOUT

/**
 * Exact set of solid festive camp structures present during `cycle`.
 * Shared 1-to-1 by `createCampCelebration` (all 3 LODs) and `campSolids`
 * (Rapier colliders + bot obstacles), so no holiday ever spawns an invisible collider.
 */
export function activeFestiveStructures(cycle: CelebrationCycle | null): readonly FestiveSolidKind[] {
  if (!cycle) return []
  return cycle.campProps.presents
    ? ['presentHut', 'leftTent', 'rightTent', 'starTree', 'snowYeti']
    : ['leftTent', 'rightTent', 'starTree', 'snowYeti']
}

export interface CampCelebrationOptions {
  seed: number
  mobile: boolean
  ground: Ground
  initialCycle: CelebrationCycle | null
  /** What it draws on that first holiday, when that was made beforehand (`campCelebrationSteps`). */
  shapes?: readonly FestiveShape[]
  onRebuild?: (root: THREE.Group) => void
}

export interface CampCelebrationStats {
  readonly drawCalls: number
  readonly triangles: number
  readonly lights: 0
  readonly samplers: 0
  readonly activeId: string | null
}

export interface CampCelebrationHandle {
  readonly root: THREE.Group
  readonly contactGeometry: readonly THREE.BufferGeometry[]
  readonly stats: CampCelebrationStats
  update(seconds: number, night: number, detail: 0 | 1 | 2, cycle: CelebrationCycle | null): void
  dispose(): void
}

/** Lightweight merged geometry accumulator with `position`, `uv`, `color`, `lit`, and `index`. */
class MergedBucket {
  readonly positions: number[] = []
  readonly uvs: number[] = []
  readonly colors: number[] = []
  readonly lits: number[] = []
  readonly indices: number[] = []

  panel(
    cols: number,
    rows: number,
    shape: (u: number, v: number) => THREE.Vector3,
    colorAt: (u: number, v: number) => THREE.Color,
    uvAt: (u: number, v: number) => [number, number] = (u, v) => [u, v],
    litAt: (u: number, v: number) => number = () => 0,
    closedU = false,
  ): void {
    const start = this.positions.length / 3
    const stride = closedU ? cols : cols + 1
    for (let r = 0; r <= rows; r++) {
      const v = r / rows
      for (let c = 0; c < stride; c++) {
        const u = c / cols
        const p = shape(u, v)
        this.positions.push(p.x, p.y, p.z)
        const [su, sv] = uvAt(u, v)
        this.uvs.push(su, sv)
        const col = colorAt(u, v)
        this.colors.push(col.r, col.g, col.b)
        this.lits.push(litAt(u, v))
        if (r > 0 && c < cols) {
          const row = start + (r - 1) * stride
          const a = row + c
          const b = row + (c + 1) % stride
          this.indices.push(a, b, a + stride, b, b + stride, a + stride)
        }
      }
    }
  }

  rod(points: readonly THREE.Vector3[], radius: number, color: THREE.Color, sides = 5, lit = 0): void {
    if (points.length < 2) return
    const tangent = new V(), across = new V(), up = new V()
    const last = points.length - 1
    this.panel(sides, last, (u, v) => {
      const i = Math.round(v * last)
      if (u === 0) {
        tangent.subVectors(points[Math.min(last, i + 1)], points[Math.max(0, i - 1)]).normalize()
        if (!i) across.set(0, 1, 0)
        if (Math.abs(across.dot(tangent)) > .98) across.set(Math.abs(tangent.x) < .8 ? 1 : 0, 0, Math.abs(tangent.x) < .8 ? 0 : 1)
        up.crossVectors(tangent, across).normalize()
        across.crossVectors(up, tangent)
      }
      const a = u * 2 * PI
      return points[i].clone().addScaledVector(across, cos(a) * radius).addScaledVector(up, sin(a) * radius)
    }, () => color, (u, v) => [u, v], () => lit, true)
  }

  sphere(center: THREE.Vector3, rx: number, ry: number, rz: number, color: THREE.Color, cols = 8, rows = 6, lit = 0, lump = 0, phase = 0): void {
    this.panel(cols, rows, (u, v) => {
      const a = u * 2 * PI, phi = (v - .5) * PI, cp = cos(phi)
      const d = lump ? 1 + lump * sin(5 * a + 3 * phi + phase) * cos(4 * phi) : 1
      return new V(center.x + rx * d * cp * cos(a), center.y + ry * d * sin(phi), center.z + rz * d * cp * sin(a))
    }, () => color, (u, v) => [u * 2, v], () => lit, true)
  }

  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2))
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3))
    g.setAttribute('lit', new THREE.Float32BufferAttribute(this.lits, 1))
    g.setIndex(this.indices)
    g.computeVertexNormals()
    return g
  }
}

function samplePath(steps: number, at: (t: number) => THREE.Vector3): THREE.Vector3[] {
  return Array.from({ length: steps + 1 }, (_, i) => at(i / steps))
}

/** Add a rounded wrapped present box (knit wrap + crossed ribbon + bow) grounded cleanly at (x, baseY, z). */
function addParcel(
  knit: MergedBucket,
  frame: MergedBucket,
  x: number,
  baseY: number,
  z: number,
  w: number,
  h: number,
  d: number,
  turn: number,
  wrapCol: THREE.Color,
  ribbonCol: THREE.Color,
  lit: number,
  fine: boolean,
): void {
  const ct = cos(turn), sn = sin(turn)
  const to = (lx: number, ly: number, lz: number) => new V(x + lx * ct + lz * sn, baseY + ly, z - lx * sn + lz * ct)
  const E = .30
  const sp = (n: number) => Math.sign(n) * Math.abs(n) ** E
  const cols = fine ? 14 : 10, rows = fine ? 8 : 6
  knit.panel(cols, rows, (u, v) => {
    const a = u * 2 * PI, b = (v - .5) * PI, cb = sp(cos(b))
    return to((w / 2) * sp(cos(a)) * cb, h / 2 + (h / 2) * sp(sin(b)), (d / 2) * sp(sin(a)) * cb)
  }, () => wrapCol, (u, v) => [u * 2, v], () => lit, true)

  // Crossed ribbons around both axes + cheerful top bow loops.
  const ribW = .024 + .012 * Math.min(w, d)
  const ribSteps = fine ? 14 : 10
  frame.rod(samplePath(ribSteps, t => {
    const q = t * 2 * PI
    return to((w / 2 + .012) * sp(cos(q)), h / 2 + (h / 2 + .012) * sp(sin(q)), 0)
  }), ribW, ribbonCol, 4, lit * .5)
  frame.rod(samplePath(ribSteps, t => {
    const q = t * 2 * PI
    return to(0, h / 2 + (h / 2 + .012) * sp(sin(q)), (d / 2 + .012) * sp(cos(q)))
  }), ribW, ribbonCol, 4, lit * .5)

  const bowSize = .14 + .16 * Math.min(w, d)
  for (const s of [-1, 1]) {
    frame.rod(samplePath(7, t => {
      const q = t * PI
      return to(s * bowSize * sin(q) * .85, h + .02 + bowSize * .68 * sin(q) * (1 - .3 * t), s * bowSize * .28 * cos(q))
    }), ribW * .95, ribbonCol, 4, lit * .5)
  }
}

/** A hand-held version of the hut's parcel. Keep the ribbon and bow in the same draw. */
export function solsticeParcel() {
  const box = new MergedBucket()
  addParcel(box, box, 0, 0, 0, .78, .56, .58, 0, new THREE.Color(0xb92336), new THREE.Color(0xffce52), 0, true)
  const geometry = box.geometry()
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .84, side: THREE.DoubleSide })
  const mesh = new THREE.Mesh(geometry, material)
  mesh.name = 'Solstice gift'
  mesh.castShadow = mesh.receiveShadow = true
  return { mesh, dispose() { geometry.dispose(); material.dispose() } }
}

/** Add a tied fabric gift sack (bulbous body, cinched neck, flared collar, ribbon tie). */
function addGiftSack(
  knit: MergedBucket,
  frame: MergedBucket,
  x: number,
  baseY: number,
  z: number,
  w: number,
  h: number,
  wrapCol: THREE.Color,
  ribbonCol: THREE.Color,
  lit: number,
  phase: number,
  fine: boolean,
): void {
  const cols = fine ? 14 : 10, rows = fine ? 9 : 6
  knit.panel(cols, rows, (u, v) => {
    const a = u * 2 * PI
    const belly = (w / 2) * (.68 + .32 * sin(PI * Math.min(1, v / .72)) ** .75)
    const neck = w * .15
    const pinch = THREE.MathUtils.smoothstep(v, .54, .78)
    const flare = v > .78 ? neck + w * .22 * ((v - .78) / .22) : neck
    const r = (v < .78 ? THREE.MathUtils.lerp(belly, neck, pinch) : flare) * (1 + .08 * sin(7 * a + phase))
    return new V(x + r * cos(a), baseY + v * h, z + r * sin(a))
  }, () => wrapCol, (u, v) => [u * 2, v], () => lit, true)
  frame.rod(samplePath(10, t => {
    const a = t * 2 * PI
    return new V(x + w * .17 * cos(a), baseY + h * .77, z + w * .17 * sin(a))
  }), .024, ribbonCol, 4, lit * .5)
}

/** Add a tied blanket/gift roll lying horizontally. */
function addGiftRoll(
  knit: MergedBucket,
  frame: MergedBucket,
  x: number,
  baseY: number,
  z: number,
  r: number,
  len: number,
  turn: number,
  wrapCol: THREE.Color,
  ribbonCol: THREE.Color,
  lit: number,
): void {
  const ct = cos(turn), sn = sin(turn)
  const to = (l: number, a: number, rr: number) => new V(x + l * ct + rr * cos(a) * sn, baseY + r + rr * sin(a), z - l * sn + rr * cos(a) * ct)
  knit.panel(10, 6, (u, v) => {
    const e = Math.abs(v - .5) * 2
    const rr = r * (e > .85 ? Math.sqrt(Math.max(0, 1 - ((e - .85) / .15) ** 2)) : 1)
    return to((v - .5) * len, u * 2 * PI, rr)
  }, () => wrapCol, (u, v) => [v * 2, u], () => lit, true)
  for (const s of [-.26, .26]) {
    frame.rod(samplePath(10, t => to(s * len, t * 2 * PI, r + .012)), .02, ribbonCol, 4, lit * .5)
  }
}

/**
 * Compact packed present shelter/hut: sized small & cozy (2.3m wide x 1.48m deep x 1.72m tall)
 * so colorful wrapped presents, sacks, and ribboned rolls pack most of its glowing interior!
 */
function addCompactPresentHut(
  knit: MergedBucket,
  frame: MergedBucket,
  glow: MergedBucket,
  ground: Ground,
  cx: number,
  cz: number,
  facingAngle: number,
  cycle: CelebrationCycle,
  phase: number,
  detail: 0 | 1 | 2,
  mobile: boolean,
): void {
  const fine = detail === 2 && !mobile
  const ct = cos(facingAngle), sn = sin(facingAngle)
  const worldAt = (lx: number, lz: number): [number, number] => [cx + lx * ct + lz * sn, cz - lx * sn + lz * ct]
  const localGround = (lx: number, lz: number) => {
    const [wx, wz] = worldAt(lx, lz)
    return ground(wx, wz)
  }
  const toWorld = (lx: number, ly: number, lz: number) => {
    const [wx, wz] = worldAt(lx, lz)
    return new V(wx, ly, wz)
  }

  const halfW = 1.15, depth = 1.48, archH = 1.72
  const snowCol = new THREE.Color(0xeaf2fa)
  const creamWool = new THREE.Color(0xe4d2b3)
  const skirtCol = ash.clone().multiplyScalar(.72)
  const primaryCol = new THREE.Color(cycle.palette.primary)
  const secondaryCol = new THREE.Color(cycle.palette.secondary)
  const accentCol = new THREE.Color(cycle.palette.accent)
  const ribbonCol = new THREE.Color(cycle.palette.ribbon)
  const trimCol = new THREE.Color(cycle.palette.trim)
  const glowCol = new THREE.Color(cycle.palette.glow)
  const wraps = [primaryCol, secondaryCol, accentCol, trimCol]
  const ribbons = [ribbonCol, accentCol, primaryCol, secondaryCol]

  // Arch surface in hut-local space (mouth faces +lz, closed cozy back at lz = -depth/2).
  const arch = (u: number, v: number, out = 0) => {
    const a = PI * u
    const w = halfW * (1 - .14 * v)
    const lz = depth * (.5 - v)
    const leftY = localGround(-w, lz) - .07
    const rightY = localGround(w, lz) - .07
    const base = THREE.MathUtils.lerp(leftY, rightY, .5 - .5 * cos(a))
    const lift = archH * (1 - .18 * v) * sin(a)
    return toWorld(-w * cos(a) * (1 + out / Math.max(.2, w)), base + lift + out * sin(a), lz)
  }

  // Vaulted cozy wool shell with warm baked interior glow!
  const cols = detail === 0 ? 7 : fine ? 14 : 10, rows = detail === 0 ? 2 : fine ? 6 : 4
  frame.panel(cols, rows, (u, v) => arch(u, v), (u, v) => {
    const skirt = u < .18 || u > .82 ? .65 : 1
    return creamWool.clone().lerp(skirtCol, (1 - skirt) * .7).multiplyScalar(.88 + .12 * sin(PI * u) - .08 * v)
  }, (u, v) => [u, v], (u, v) => .55 * sin(PI * u) * (.45 + .55 * (1 - v)))

  // Closed curved back wall with warm glow bounce.
  frame.panel(cols, detail === 0 ? 2 : 4, (u, v) => {
    const top = arch(u, 1)
    const lx = -halfW * .86 * cos(PI * u), lz = -depth * .5
    const botY = localGround(lx, lz) - .08
    return new V(top.x, THREE.MathUtils.lerp(botY, top.y, v), top.z)
  }, (_u, v) => creamWool.clone().multiplyScalar(.72 + .22 * v), (u, v) => [u, v], (u, v) => .72 * sin(PI * u) * (.4 + .6 * v))

  // Snow blanket resting softly on the hut crown.
  frame.panel(cols, detail === 0 ? 2 : 4, (u, v) => {
    const su = .24 + .52 * u
    const edge = Math.sin(PI * u) * Math.sin(PI * v)
    return arch(su, v, .03 + .09 * edge)
  }, () => snowCol, (u, v) => [u, v], () => 0)

  // Bent timber arch ribs + front festive knit valance band.
  for (const v of detail === 0 ? [0, 1] : [0, .5, 1]) {
    frame.rod(samplePath(cols, u => arch(u, v, .015)), v === 0 ? .058 : .04, bark, detail === 0 ? 4 : 5)
  }
  knit.panel(cols, detail === 0 ? 1 : 2, (u, v) => arch(.1 + .8 * u, v * .18, .025), () => primaryCol, (u, v) => [u * 4, v], () => .35)

  // Warm glowing hanging lantern nestled just under the front arch apex!
  const apex = arch(.5, .14, -.22)
  glow.sphere(apex, .11, .14, .11, glowCol, detail === 0 ? 6 : 8, detail === 0 ? 4 : 6, 1)
  if (detail > 0) frame.rod([arch(.5, .14, 0), apex.clone().add(new V(0, .1, 0))], .016, cord, 4)

  // Pack the compact hut FULL of wrapped presents, gift sacks & ribboned rolls!
  const placeParcel = (lx: number, lz: number, lift: number, w: number, h: number, d: number, turn: number, k: number) => {
    const [wx, wz] = worldAt(lx, lz)
    const y = ground(wx, wz) - .02 + lift
    addParcel(knit, frame, wx, y, wz, w, h, d, facingAngle + turn, wraps[k % wraps.length], ribbons[k % ribbons.length], .55, fine)
  }
  const placeSack = (lx: number, lz: number, lift: number, w: number, h: number, k: number) => {
    const [wx, wz] = worldAt(lx, lz)
    const y = ground(wx, wz) - .02 + lift
    addGiftSack(knit, frame, wx, y, wz, w, h, wraps[k % wraps.length], ribbons[k % ribbons.length], .55, phase + k * 1.3, fine)
  }
  const placeRoll = (lx: number, lz: number, lift: number, r: number, len: number, turn: number, k: number) => {
    const [wx, wz] = worldAt(lx, lz)
    const y = ground(wx, wz) - .02 + lift
    addGiftRoll(knit, frame, wx, y, wz, r, len, facingAngle + turn, wraps[k % wraps.length], ribbons[k % ribbons.length], .55)
  }

  // At LOD 0 (distant/low), render 4 chunky colourful gift blocks filling the arch cleanly.
  if (detail === 0) {
    placeParcel(-.56, .08, 0, .68, .72, .62, .06, 0)
    placeParcel(.04, -.04, 0, .64, .98, .62, -.04, 1)
    placeParcel(.60, .08, 0, .62, .70, .58, -.08, 2)
    placeParcel(-.18, .58, 0, .58, .44, .46, .16, 3)
    return
  }

  let k = 0
  // Row 1 (back wall, packed tight):
  placeParcel(-.62, -.24, 0, .62, .56, .52, .08, k++)
  placeSack(.02, -.28, 0, .58, .88, k++)
  placeParcel(.64, -.22, 0, .58, .62, .50, -.07, k++)
  // Row 2 (stacked on top of back row, filling the vaulted arch):
  placeParcel(-.56, -.24, .56, .48, .44, .44, -.12, k++)
  placeParcel(.56, -.22, .62, .48, .42, .42, .14, k++)
  placeRoll(.00, -.26, .88, .17, .86, .06, k++)
  placeParcel(.04, -.24, 1.18, .40, .30, .34, .18, k++)
  // Row 3 (front interior row, staggered lower so back stacks shine through):
  placeSack(-.74, .32, 0, .46, .66, k++)
  placeParcel(-.24, .36, 0, .52, .42, .46, .12, k++)
  placeRoll(.34, .36, 0, .16, .68, -.08, k++)
  placeParcel(.76, .28, 0, .46, .48, .44, -.15, k++)
  placeParcel(-.20, .34, .42, .38, .32, .36, -.16, k++)
  placeParcel(.70, .26, .48, .34, .28, .32, .20, k++)
  // Spillover presents nestled right on the snow at the open mouth!
  placeParcel(-.58, .92, 0, .44, .34, .38, .32, k++)
  placeParcel(.38, .98, 0, .38, .30, .34, -.28, k++)
  placeSack(-.08, 1.02, 0, .34, .46, k++)
}

/** Round glowing wool-tuft hearth tent (inspired by Round 3 V4 village tents, ultra-lean). */
function addHearthTent(
  knit: MergedBucket,
  frame: MergedBucket,
  ground: Ground,
  cx: number,
  cz: number,
  doorYaw: number,
  radius: number,
  height: number,
  cycle: CelebrationCycle,
  phase: number,
  fine: boolean,
): void {
  const N = 8
  const doorHalf = .40
  const woolCol = new THREE.Color(0xe6d4b5)
  const skirtCol = ash.clone().multiplyScalar(.70)
  const snowCol = new THREE.Color(0xeaf2fa)
  const bandCol = new THREE.Color(cycle.palette.primary)
  const tuftCol = new THREE.Color(cycle.palette.accent)
  const rootTuftCol = new THREE.Color(cycle.palette.primary)

  const rAt = (v: number) => radius * Math.max(0, 1 - v ** 1.75) ** .72 * (1 + .05 * sin(PI * Math.min(1, v * 1.5))) + .06
  const gapAt = (v: number) => v < .48 ? doorHalf * Math.sqrt(Math.max(0, 1 - (v / .48) ** 2.4)) : 0
  const skin = (a: number, v: number, out = 0) => {
    const r = rAt(v) * (1 - .045 * sin(N * a / 2) ** 2 * sin(PI * v)) + out
    const wx = cx + r * sin(a + doorYaw), wz = cz + r * cos(a + doorYaw)
    const foot = ground(wx, wz) - .07
    return new V(wx, foot * (1 - v) + (ground(cx, cz) + height) * v, wz)
  }
  const roundA = (u: number, v: number) => {
    const g = gapAt(v)
    return g + (2 * PI - 2 * g) * u
  }

  const cols = fine ? 20 : 14, rows = fine ? 8 : 5
  // Cream wool dome + grey skirt with warm interior glow pouring from the doorway!
  frame.panel(cols, rows, (u, v) => skin(roundA(u, v), v), (_u, v) => {
    const t = THREE.MathUtils.smoothstep(v, .12, .22)
    return skirtCol.clone().lerp(woolCol, t).multiplyScalar(.88 + .12 * v)
  }, (u, v) => [u * 4, v], (_u, v) => .52 * (1 - v * .55))

  // Bent wooden ribs arching up to the crown.
  for (let i = 0; i < N; i++) {
    const a = (i + .5) * 2 * PI / N
    frame.rod(samplePath(fine ? 8 : 5, t => skin(a, t, .025)), .034, bark, 4)
  }

  // Patterned cultural knit belly band wrapping the tent!
  knit.panel(cols, 2, (u, v) => {
    const yv = .50 + .15 * v
    return skin(u * 2 * PI, yv, .035)
  }, () => bandCol, (u, v) => [u * 6, v], () => .32, true)

  // Soft snow cap around the upper shoulder.
  frame.panel(cols, 3, (u, v) => {
    const yv = .72 + .24 * v
    const thick = .08 * sin(PI * v) * (1 + .15 * sin(5 * u * 2 * PI + phase))
    return skin(u * 2 * PI, yv, thick)
  }, () => snowCol, (u, v) => [u, v], () => 0, true)

  // Chunky wool-tuft pom-pom crown (echoing the Yetis' ear-flap cap tufts!).
  const apex = skin(0, 1).add(new V(0, .13, 0))
  frame.sphere(apex, .22, .19, .22, rootTuftCol.clone().lerp(tuftCol, .55), 8, 5, .1, .16, phase)
}

/** Add a cultural glowing lamp whose silhouette adapts to the active holiday. */
function addCulturalLamp(
  frame: MergedBucket,
  glow: MergedBucket,
  ground: Ground,
  x: number,
  z: number,
  cycle: CelebrationCycle,
  phase: number,
): void {
  const y0 = ground(x, z)
  const glowCol = new THREE.Color(cycle.palette.glow)
  const primaryCol = new THREE.Color(cycle.palette.primary)
  const accentCol = new THREE.Color(cycle.palette.accent)
  const iceCol = new THREE.Color(0xb8d8f0).lerp(glowCol, .48)
  const clayCol = new THREE.Color(0x9e4b2e)

  if (cycle.campProps.diyas) {
    // Glowing terracotta diya oil lamp on a festive marigold base ring!
    frame.panel(10, 4, (u, v) => {
      const a = u * 2 * PI
      const spout = .07 * Math.max(0, cos(a)) ** 3 * v
      const r = (.10 + .11 * v + spout) * (v < .15 ? .7 : 1)
      return new V(x + r * cos(a), y0 - .02 + .14 * v, z + r * sin(a))
    }, () => clayCol, (u, v) => [u, v], () => .2, true)
    // Bright teardrop flame!
    glow.panel(8, 5, (u, v) => {
      const a = u * 2 * PI
      const r = .065 * sin(PI * v) * (1 - .45 * v)
      return new V(x + .03 + r * cos(a), y0 + .12 + .24 * v, z + r * sin(a))
    }, () => glowCol, (u, v) => [u, v], () => 1, true)
  } else if (cycle.motif === 'lantern') {
    // Curved wooden shepherd crook holding a glowing ribbed festival lantern!
    const top = new V(x, y0 + 1.12, z)
    frame.rod(samplePath(7, t => {
      const bend = t > .72 ? (t - .72) / .28 : 0
      return new V(x - .18 * (1 - cos(bend * PI * .8)), y0 - .05 + 1.15 * Math.min(1, t / .82) + .12 * sin(bend * PI), z)
    }), .024, bark, 4)
    const lc = new V(top.x - .22, y0 + .82, z)
    glow.panel(10, 6, (u, v) => {
      const a = u * 2 * PI, phi = (v - .5) * PI
      const rib = 1 + .07 * Math.abs(sin(5 * a))
      return new V(lc.x + .16 * rib * cos(phi) * cos(a), lc.y + .21 * sin(phi), lc.z + .16 * rib * cos(phi) * sin(a))
    }, () => primaryCol.clone().lerp(glowCol, .62), (u, v) => [u, v], () => 1, true)
    // Gold top & bottom caps + tassel.
    frame.sphere(lc.clone().add(new V(0, .21, 0)), .07, .035, .07, accentCol, 6, 3, .2)
    frame.sphere(lc.clone().add(new V(0, -.22, 0)), .06, .035, .06, accentCol, 6, 3, .2)
    frame.rod([lc.clone().add(new V(0, -.23, 0)), lc.clone().add(new V(0, -.40, 0))], .016, accentCol, 4, .3)
  } else if (cycle.motif === 'crescent') {
    // Pierced hexagonal fanous star-lantern on a low stand.
    frame.panel(6, 5, (u, v) => {
      const a = u * 2 * PI
      const r = v < .2 ? .14 : v < .75 ? .11 + .04 * (v - .2) : .15 * (1 - (v - .75) / .25)
      return new V(x + r * cos(a), y0 - .03 + .58 * v, z + r * sin(a))
    }, () => accentCol.clone().multiplyScalar(.75), (u, v) => [u, v], () => .35, true)
    glow.sphere(new V(x, y0 + .28, z), .10, .14, .10, glowCol, 6, 4, 1)
  } else {
    // Glowing sculpted Glacial ice-lantern vessel with a warm inner flame core!
    glow.panel(10, 6, (u, v) => {
      const a = u * 2 * PI
      const r = (.16 + .025 * sin(PI * v) + .012 * sin(5 * a + phase)) * (v > .88 ? .7 : 1)
      return new V(x + r * cos(a), y0 - .04 + .42 * v, z + r * sin(a))
    }, (_u, v) => {
      const core = Math.exp(-(((v - .42) / .32) ** 2))
      return iceCol.clone().lerp(glowCol, .35 + .65 * core)
    }, (u, v) => [u, v], (_u, v) => .55 + .45 * Math.exp(-(((v - .42) / .32) ** 2)), true)
  }
}

/** String a high decorative garland with cultural pennants and hanging star-charms between two 3D points. */
function addGarlandSpan(
  knit: MergedBucket,
  frame: MergedBucket,
  glow: MergedBucket,
  a: THREE.Vector3,
  b: THREE.Vector3,
  sag: number,
  count: number,
  cycle: CelebrationCycle,
  phase: number,
): void {
  const at = (t: number) => a.clone().lerp(b, t).add(new V(0, -sag * 4 * t * (1 - t), 0))
  frame.rod(samplePath(12, at), .015, cord, 4)
  const along = b.clone().sub(a).setY(0).normalize()
  const side = new V(along.z, 0, -along.x)
  const cols = [
    new THREE.Color(cycle.palette.primary),
    new THREE.Color(cycle.palette.secondary),
    new THREE.Color(cycle.palette.accent),
    new THREE.Color(cycle.palette.trim),
  ]
  const glowCol = new THREE.Color(cycle.palette.glow)
  for (let i = 0; i < count; i++) {
    const t = (i + .5) / count
    const mid = at(t)
    const w = .14, h = .28, sway = .05 * sin(i * 2.1 + phase)
    const flagCol = cols[i % cols.length]
    knit.panel(2, 2, (u, v) => {
      const taper = 1 - .86 * v
      return mid.clone()
        .addScaledVector(along, (u - .5) * 2 * w * taper)
        .add(new V(0, -h * v, 0))
        .addScaledVector(side, sway * v * v)
    }, () => flagCol, (u, v) => [u, 1 - v], () => .25)

    // Alternate little glowing star-charms / mini baubles along the garland!
    if (i % 2 === 0) {
      glow.sphere(mid.clone().add(new V(0, -.06, 0)), .042, .052, .042, glowCol, 6, 4, 1)
    }
  }
}

/** Easter Egg 1: Carved smiling Snow-Yeti friend wearing a matching holiday scarf & ear-flap cap! */
function addSnowYetiEasterEgg(
  knit: MergedBucket,
  frame: MergedBucket,
  ground: Ground,
  x: number,
  z: number,
  facingAngle: number,
  cycle: CelebrationCycle,
  phase: number,
  detail: 0 | 1 | 2,
): void {
  const y0 = ground(x, z) - .04
  const ct = cos(facingAngle), sn = sin(facingAngle)
  const to = (lx: number, ly: number, lz: number) => new V(x + lx * ct + lz * sn, y0 + ly, z - lx * sn + lz * ct)
  const snowCol = new THREE.Color(0xe6f0f8)
  const packedCol = new THREE.Color(0xc2d4e2)
  const stoneCol = new THREE.Color(0x363d48)
  const primaryCol = new THREE.Color(cycle.palette.primary)
  const accentCol = new THREE.Color(cycle.palette.accent)
  const segs = detail === 0 ? 6 : 10, rows = detail === 0 ? 4 : 6

  // Chubby snow base, chest, and big friendly Yeti head.
  frame.sphere(to(0, .34, 0), .40, .36, .42, snowCol, segs, rows, 0, .06, phase)
  frame.sphere(to(0, .78, 0), .31, .28, .33, snowCol, segs, rows, 0, .06, phase + 1)
  frame.sphere(to(.02, 1.14, 0), .24, .22, .25, packedCol.clone().lerp(snowCol, .65), segs, rows, 0, .05, phase + 2)

  if (detail > 0) {
    // Pebble eyes & wide cheerful pebble smile facing +lx!
    for (const s of [-1, 1]) {
      frame.sphere(to(.22, 1.18, s * .085), .03, .03, .03, stoneCol, 5, 4)
    }
    for (let i = -2; i <= 2; i++) {
      frame.sphere(to(.235 - .008 * i * i, 1.07 + .009 * i * i, i * .038), .018, .018, .018, stoneCol, 4, 3)
    }
    // Waving forked birch-twig arms!
    for (const s of [-1, 1]) {
      const lift = s > 0 ? 1.18 : .96
      frame.rod([to(0, .82, s * .28), to(.04, lift, s * .62)], .022, bark, 4)
      frame.rod([to(.03, (lift + .82) * .5 + .08, s * .50), to(.05, lift + .14, s * .54)], .014, bark, 4)
    }
  }

  // Tiny matching festive scarf + hanging tail!
  knit.panel(detail === 0 ? 6 : 12, detail === 0 ? 2 : 3, (u, v) => {
    const a = u * 2 * PI
    const r = .255 + .018 * sin(PI * v)
    return to(r * cos(a), .93 + .11 * v, r * sin(a))
  }, () => accentCol, (u, v) => [u * 3, v], () => .15, true)
  if (detail > 0) {
    knit.panel(3, 4, (u, v) => to(.26 + .05 * (1 - v), .60 + .34 * v, .09 + (u - .5) * .11), () => accentCol, (u, v) => [u, v], () => .15)
  }

  // Tiny matching holiday cap + pom-pom!
  knit.panel(detail === 0 ? 6 : 12, detail === 0 ? 3 : 5, (u, v) => {
    const a = u * 2 * PI
    const arch = Math.sqrt(Math.max(0, 1 - v * v * .92))
    const r = .255 * arch + .01
    return to(.01 + r * cos(a), 1.24 + .22 * v, r * sin(a))
  }, () => primaryCol, (u, v) => [u * 3, v], () => .15, true)
  frame.sphere(to(.01, 1.49, 0), .065, .065, .065, accentCol, detail === 0 ? 5 : 6, detail === 0 ? 3 : 4, .1, .15, phase)
}

/** Easter Egg 2: Miniature snow-dusted celebration star-tree / shrine decked with glowing ornaments! */
function addCelebrationTreeEasterEgg(
  knit: MergedBucket,
  frame: MergedBucket,
  glow: MergedBucket,
  ground: Ground,
  x: number,
  z: number,
  cycle: CelebrationCycle,
  phase: number,
  detail: 0 | 1 | 2,
): void {
  const y0 = ground(x, z) - .04
  const pineCol = new THREE.Color(0x285648)
  const frostCol = new THREE.Color(0xddebf6)
  const primaryCol = new THREE.Color(cycle.palette.primary)
  const secondaryCol = new THREE.Color(cycle.palette.secondary)
  const accentCol = new THREE.Color(cycle.palette.accent)
  const ribbonCol = new THREE.Color(cycle.palette.ribbon)
  const glowCol = new THREE.Color(cycle.palette.glow)

  // Sturdy little wooden trunk.
  frame.rod([new V(x, y0, z), new V(x, y0 + 1.48, z)], .065, bark, detail === 0 ? 4 : 5)

  // Layered snow-frosted evergreen bough tiers (single lean cone at LOD 0 so solid collider is always visible!).
  const tiers: readonly [yBot: number, yTop: number, rBot: number, rTop: number][] = detail === 0
    ? [[.24, 1.58, .62, .04]]
    : [
      [.24, .74, .64, .18],
      [.58, 1.06, .52, .14],
      [.90, 1.34, .38, .10],
      [1.20, 1.58, .24, .02],
    ]
  for (let t = 0; t < tiers.length; t++) {
    const [yb, yt, rb, rt] = tiers[t]
    frame.panel(detail === 0 ? 6 : 10, detail === 0 ? 2 : 3, (u, v) => {
      const a = u * 2 * PI
      const scallop = detail === 0 ? 1 : 1 + .14 * sin(5 * a + t * 1.1 + phase) * (1 - v)
      const r = THREE.MathUtils.lerp(rb, rt, v) * scallop
      return new V(x + r * cos(a), y0 + THREE.MathUtils.lerp(yb, yt, v), z + r * sin(a))
    }, (_u, v) => pineCol.clone().lerp(frostCol, v > .65 ? .45 : .12), (u, v) => [u, v], () => .12, true)

    if (detail > 0) {
      // Glowing cultural ornaments / baubles hanging around each tier!
      const count = 5 - t
      for (let j = 0; j < count; j++) {
        const a = (j / count) * 2 * PI + t * .7 + phase
        const r = rb * .92
        const orbCol = j % 2 === 0 ? glowCol : (t % 2 === 0 ? primaryCol : accentCol).clone().lerp(glowCol, .55)
        glow.sphere(new V(x + r * cos(a), y0 + yb + .05, z + r * sin(a)), .052, .052, .052, orbCol, 6, 4, 1)
      }
    }
  }

  // Radiant cultural finial crowning the top (8-point star / lantern / sunburst)!
  const top = new V(x, y0 + 1.66, z)
  glow.sphere(top, .10, .14, .10, accentCol.clone().lerp(glowCol, .65), detail === 0 ? 5 : 6, detail === 0 ? 3 : 4, 1)
  if (detail > 0) {
    glow.sphere(top, .15, .05, .05, glowCol, 6, 3, 1)
    glow.sphere(top, .05, .05, .15, glowCol, 6, 3, 1)
    // Two cute tiny presents nestled at the tree's snowy base!
    addParcel(knit, frame, x + .46, ground(x + .46, z + .24) - .02, z + .24, .32, .26, .28, .4, primaryCol, ribbonCol, .3, false)
    addParcel(knit, frame, x - .42, ground(x - .42, z + .30) - .02, z + .30, .28, .22, .26, -.35, secondaryCol, accentCol, .3, false)
  }
}

/** The knit, the timber and the lamps of the festive camp. They outlive a brush stroke (keepsakes.ts), so a new holiday or a new camp only sets their colours. */
function campPaint(mobile: boolean, cycle: CelebrationCycle) {
  const night = uniform(.75), tint = uniform(new THREE.Color(0xffb85c))
  const knit = createFestiveKnitMaterial(mobile, cycle, { bakedGlow: true })
  const structure = scenery(new THREE.MeshStandardNodeMaterial({
    name: 'Festive camp structure',
    side: THREE.DoubleSide,
    vertexColors: true,
    roughness: .92,
  }), mobile)
  useAnimalLight(structure)
  structure.emissiveNode = attribute('color', 'vec3').mul(tint).mul(attribute('lit', 'float')).mul(night).mul(2.1)
  const lamps = scenery(new THREE.MeshStandardNodeMaterial({
    name: 'Festive camp glow',
    side: THREE.DoubleSide,
    vertexColors: true,
    roughness: .35,
  }), mobile)
  lamps.emissiveNode = attribute('color', 'vec3').mul(night.mul(1.35).add(.65))
  return { night, tint, knit, structure, lamps, dispose() { knit.dispose(); structure.dispose(); lamps.dispose() } }
}

/** The festive camp's knit, timber and lamps at one distance, for one holiday. One it has none of is left out. */
export interface FestiveShape { knit?: THREE.BufferGeometry; frame?: THREE.BufferGeometry; glow?: THREE.BufferGeometry; triangles: number }

const festivePhase = (seed: number) => 2 * PI * randomStream(seed ^ 0x1264)()

/** What `createCampCelebration` draws at each distance, a few things at a time. */
export function* campCelebrationSteps(options: Pick<CampCelebrationOptions, 'seed' | 'mobile' | 'ground'>, cycle: CelebrationCycle | null): Generator<SliceStep, FestiveShape[]> {
  const made: FestiveShape[] = []
  if (cycle) for (const detail of [0, 1, 2] as const) made.push(yield* festiveShapeSteps(options, detail, cycle))
  return made
}

function* festiveShapeSteps({ seed, mobile, ground }: Pick<CampCelebrationOptions, 'seed' | 'mobile' | 'ground'>, detail: 0 | 1 | 2, cycle: CelebrationCycle): Generator<SliceStep, FestiveShape> {
  const phase = festivePhase(seed)
  const knit = new MergedBucket()
  const frame = new MergedBucket()
  const glow = new MergedBucket()
  const fine = detail === 2 && !mobile

  // 1. Draw every active solid structure from `activeFestiveStructures(cycle)` at ALL 3 details (0, 1, 2)
  // so visuals and Rapier colliders match 1-to-1 on every holiday and every quality preset.
  const { presentHut, leftTent, rightTent, starTree, snowYeti } = FESTIVE_CAMP_LAYOUT
  const activeSet = new Set(activeFestiveStructures(cycle))
  if (activeSet.has('presentHut')) {
    addCompactPresentHut(knit, frame, glow, ground, presentHut.x, presentHut.z, presentHut.angle, cycle, phase, detail, mobile)
  }

  yield

  // 2. Two cozy glowing Round Wool-Tuft Hearth Tents in the background semicircle.
  if (activeSet.has('leftTent')) {
    addHearthTent(knit, frame, ground, leftTent.x, leftTent.z, leftTent.doorYaw, leftTent.radius, leftTent.height, cycle, phase + .7, fine)
  }
  if (activeSet.has('rightTent')) {
    addHearthTent(knit, frame, ground, rightTent.x, rightTent.z, rightTent.doorYaw, rightTent.radius, rightTent.height, cycle, phase + 1.9, fine)
  }

  yield

  // 3. Easter Egg 1 & 2 (drawn at all 3 details in lean LOD0 form so their solid colliders always match visuals).
  if (activeSet.has('snowYeti')) {
    addSnowYetiEasterEgg(knit, frame, ground, snowYeti.x, snowYeti.z, snowYeti.facing, cycle, phase, detail)
  }
  if (activeSet.has('starTree')) {
    addCelebrationTreeEasterEgg(knit, frame, glow, ground, starTree.x, starTree.z, cycle, phase, detail)
  }

  yield

  // 4. Main bow shelter festive arch banner + cozy interior corner present stacks (detail > 0).
  if (detail > 0) {
    const primary = new THREE.Color(cycle.palette.primary)
    const secondary = new THREE.Color(cycle.palette.secondary)
    const accent = new THREE.Color(cycle.palette.accent)
    const ribbon = new THREE.Color(cycle.palette.ribbon)
    const trim = new THREE.Color(cycle.palette.trim)

    // Festive garland across main shelter front arch!
    const sLeft = new V(-2.72, ground(-2.72, shelterFront) + 2.02, shelterFront + .05)
    const sTop = new V(0, ground(0, shelterFront) + 3.36, shelterFront + .05)
    const sRight = new V(2.72, ground(2.72, shelterFront) + 2.02, shelterFront + .05)
    addGarlandSpan(knit, frame, glow, sLeft, sTop, .16, 5, cycle, phase)
    addGarlandSpan(knit, frame, glow, sTop, sRight, .16, 5, cycle, phase + 1.4)

    // Corner gift bundles inside main bow shelter (leaves middle path open).
    if (cycle.campProps.presents) {
      addParcel(knit, frame, -1.68, ground(-1.68, -7.70) - .02, -7.70, .58, .48, .50, .18, primary, ribbon, .35, fine)
      addParcel(knit, frame, -1.16, ground(-1.16, -7.95) - .02, -7.95, .44, .38, .40, -.22, secondary, accent, .35, fine)
      addParcel(knit, frame, 1.66, ground(1.66, -7.72) - .02, -7.72, .56, .46, .48, -.16, accent, primary, .35, fine)
      addGiftSack(knit, frame, 1.18, ground(1.18, -7.94) - .02, -7.94, .44, .68, trim, ribbon, .35, phase + 3, fine)

      // Festive sled delivery gifts resting on the big wooden sled!
      const bigSled = sleds[0]
      const sx = bigSled.across, sz = bigSled.along, sy = ground(sx, sz) + .46
      addParcel(knit, frame, sx - .04, sy, sz - .26, .62, .46, .56, bigSled.angle + .08, primary, ribbon, .15, fine)
      addParcel(knit, frame, sx + .04, sy, sz + .34, .54, .40, .50, bigSled.angle - .10, secondary, accent, .15, fine)
      addParcel(knit, frame, sx, sy + .45, sz + .02, .42, .32, .40, bigSled.angle + .22, trim, primary, .15, fine)
    }

    yield

    // 4. High cultural garlands along windbreak stakes, right flank, and visitor sign!
    if (cycle.campProps.garlands) {
      const stakeTops = stakes.map(([x, z, h]) => new V(x, ground(x, z) + h, z))
      for (let i = 1; i < stakeTops.length; i++) {
        addGarlandSpan(knit, frame, glow, stakeTops[i - 1], stakeTops[i], .24, 4, cycle, phase + i * 1.1)
      }
      // Right flank garland: shelter right corner -> right sight stone -> right hearth tent!
      const rStone = new V(stoneX(1), ground(stoneX(1), stoneZ(1)) + 1.25, stoneZ(1))
      const rTent = new V(6.95, ground(6.95, -5.25) + 1.85, -5.25)
      addGarlandSpan(knit, frame, glow, sRight, rStone, .28, 4, cycle, phase + 3.2)
      addGarlandSpan(knit, frame, glow, rStone, rTent, .26, 4, cycle, phase + 4.3)
      // Visitor sign welcome bunting!
      const signL = new V(railX(-.84), ground(railX(-.84), railZ(-.84)) + signHeight - .02, railZ(-.84))
      const signR = new V(railX(.84), ground(railX(.84), railZ(.84)) + signHeight - .02, railZ(.84))
      addGarlandSpan(knit, frame, glow, signL, signR, .18, 5, cycle, phase + 5.1)
    }
  }

  yield

  // 7. Silhouette-adapting glowing cultural lamps flanking the entrance, hut, and shelter!
  if (cycle.campProps.lanterns || cycle.campProps.diyas) {
    const lampSpots: readonly [number, number][] = detail === 0
      ? [[-4.98, 5.94], [4.98, 5.94], [-3.15, -5.92], [3.15, -5.92]]
      : [
        [-4.98, 5.94], [4.98, 5.94],
        ...(activeSet.has('presentHut') ? [[6.25, .45], [6.50, 3.05]] as [number, number][] : []),
        [-3.15, -5.92], [3.15, -5.92],
        [5.45, -1.85], [-5.95, 2.85],
      ]
    for (let i = 0; i < lampSpots.length; i++) {
      addCulturalLamp(frame, glow, ground, lampSpots[i][0], lampSpots[i][1], cycle, phase + i * 1.7)
    }
  }
  yield

  const made: FestiveShape = { triangles: 0 }
  for (const [name, bucket] of [['knit', knit], ['frame', frame], ['glow', glow]] as const) {
    if (!bucket.indices.length) continue
    made[name] = bucket.geometry()
    made.triangles += bucket.indices.length / 3
  }
  yield
  return made
}

export function createCampCelebration({ seed, mobile, ground, initialCycle, shapes, onRebuild }: CampCelebrationOptions): CampCelebrationHandle {
  const root = new THREE.Group()
  root.name = 'Yeti camp celebration'

  const phase = festivePhase(seed)
  let paint: ReturnType<typeof campPaint> | null = null

  let levelMeshes: (THREE.Mesh[] | undefined)[] = [undefined, undefined, undefined]
  let activeCycle: CelebrationCycle | null = null
  let shownDetail: 0 | 1 | 2 = 2
  let triangleCounts = [0, 0, 0]

  function ensureMaterials(cycle: CelebrationCycle): void {
    paint ??= keepsake('festive camp', () => campPaint(mobile, cycle))
    paint.tint.value.setHex(cycle.palette.glow)
    paint.knit.applyCelebration(cycle)
  }

  function clearGeometry(): void {
    for (const meshes of levelMeshes) {
      if (!meshes) continue
      for (const m of meshes) {
        m.removeFromParent()
        m.geometry.dispose()
      }
    }
    levelMeshes = [undefined, undefined, undefined]
    triangleCounts = [0, 0, 0]
  }

  function buildDetail(detail: 0 | 1 | 2, shape: FestiveShape): THREE.Mesh[] {
    const meshes: THREE.Mesh[] = []
    const { knit: wool, structure, lamps } = paint!
    const pairs: readonly [string, THREE.BufferGeometry | undefined, THREE.Material][] = [
      [`Yeti camp festive knit ${detail}`, shape.knit, wool.material],
      [`Yeti camp festive structure ${detail}`, shape.frame, structure],
      [`Yeti camp festive glow ${detail}`, shape.glow, lamps],
    ]
    for (const [name, g, mat] of pairs) {
      if (!g) continue
      const mesh = new THREE.Mesh(g, mat)
      mesh.name = name
      mesh.visible = false
      mesh.castShadow = !mobile && detail > 0 && mat !== lamps
      mesh.receiveShadow = !mobile && mat !== lamps
      root.add(mesh)
      meshes.push(mesh)
    }
    triangleCounts[detail] = shape.triangles
    return meshes
  }

  function rebuild(cycle: CelebrationCycle | null, notify = false, ready?: readonly FestiveShape[]): void {
    activeCycle = cycle
    clearGeometry()
    if (!cycle) return
    ensureMaterials(cycle)
    const made = ready ?? drain(campCelebrationSteps({ seed, mobile, ground }, cycle))
    for (const detail of [0, 1, 2] as const) levelMeshes[detail] = buildDetail(detail, made[detail])
    applyDetail(shownDetail)
    if (notify) onRebuild?.(root)
  }

  function applyDetail(detail: 0 | 1 | 2): void {
    shownDetail = detail
    for (let i = 0; i < 3; i++) {
      const list = levelMeshes[i]
      if (!list) continue
      const show = i === detail
      for (const m of list) m.visible = show
    }
  }

  rebuild(initialCycle, false, shapes)

  return {
    root,
    get contactGeometry() { return levelMeshes[2]?.map(m => m.geometry) ?? [] },
    get stats(): CampCelebrationStats {
      const activeList = levelMeshes[shownDetail]
      return {
        drawCalls: activeCycle && activeList ? activeList.length : 0,
        triangles: activeCycle ? triangleCounts[shownDetail] : 0,
        lights: 0,
        samplers: 0,
        activeId: activeCycle?.id ?? null,
      }
    },
    update(seconds: number, night: number, detail: 0 | 1 | 2, cycle: CelebrationCycle | null) {
      if ((cycle?.id ?? null) !== (activeCycle?.id ?? null)) {
        rebuild(cycle, true)
      }
      if (!activeCycle || !paint) return
      // Gentle warm breathing on the lanterns & interior hut glow (stronger at dusk/night, still cozy by day).
      const pulse = 1 + .055 * sin(seconds * 2.6 + phase)
      paint.night.value = (.38 + .82 * night) * pulse
      if (shownDetail !== detail) applyDetail(detail)
    },
    dispose() {
      clearGeometry()
      root.removeFromParent()
      root.clear()
      paint?.dispose()
      paint = null
      activeCycle = null
    },
  }
}
