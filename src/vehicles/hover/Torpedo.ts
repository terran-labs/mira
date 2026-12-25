import * as THREE from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { bodyRings, loft, surfRings } from '../jetgen/shapes'
import { markSharedGeometry } from '../skins/mergeStatic'

const V = THREE.Vector3

/** The lift pads finish retracting just as the water jet housings start to slide out. */
export const WATER_JET_START = .35

const clamp01 = (v: number) => Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0
const lerp = (a: number, b: number, t: number) => a + (b - a) * t
/** How far through one stage a morph is: 0 before `a`, 1 after `b`, eased at both ends like a driven mechanism. */
export const stage = (f: number, a: number, b: number) => {
  if (!Number.isFinite(f) || b <= a) return 0
  const t = clamp01((f - a) / (b - a))
  return t * t * t * (t * (t * 6 - 15) + 10)
}

const TWO_PI = Math.PI * 2
/** One superellipse section in the plane of constant z: half sizes `w` and `h` about (x, y). */
function ovalRing(z: number, w: number, h: number, e: number, around: number, x = 0, y = 0): THREE.Vector3[] {
  const p = 2 / Math.max(e, 1.2)
  const rw = Math.max(w, .002), rh = Math.max(h, .002)
  const step = TWO_PI / around
  const out = new Array<THREE.Vector3>(around)
  for (let i = 0; i < around; i++) {
    const a = i * step, c = Math.cos(a), s = Math.sin(a)
    out[i] = new V(x + rw * Math.sign(c) * Math.abs(c) ** p, y + rh * Math.sign(s) * Math.abs(s) ** p, z)
  }
  return out
}
/** A smooth closed body: rows of [z, halfWidth, top, bottom, centreY, exponent]. */
const pod = (rows: number[][], seg = 8, around = 24) => loft(bodyRings(rows, 0, seg, around))

/** A fin or plane: rows of [x, y, zLeadingEdge, chord, thickness] from root to tip. */
const foil = (rows: number[][], n = 18, around = 18) => loft(surfRings(rows, n, around).rings)

/**
 * A hollow duct along z, from 0 to `length`: one closed skin with an aerofoil wall, rounded at
 * the lip and fine at the exit. `hw` and `hh` are the outer half sizes and `e` the section's
 * squareness (2 is round).
 */
function duct(hw: number, hh: number, length: number, wall: number, e = 2, around = 32, steps = 16): THREE.BufferGeometry {
  const rings: THREE.Vector3[][] = []
  // Start and end amidships on the outer skin, where the seam in the normals cannot show.
  for (let k = 0; k <= steps; k++) {
    const a = (Math.PI / 2 + k / steps * Math.PI * 2) % (Math.PI * 2), u = (1 - Math.cos(a)) / 2
    const inset = a <= Math.PI ? -wall * .3 * Math.sin(a) : wall * Math.sin(a - Math.PI) ** .7
    rings.push(ovalRing(length * u, hw - inset, hh - inset, e, around))
  }
  return loft(rings, false, false)
}

/** A rotor about the z axis: a hub and pitched blades, as one piece. */
function rotor(radius: number, hub: number, blades: number, pitch: number): THREE.BufferGeometry {
  const chord = radius * .5
  const parts = [pod([[-hub * 2.4, .004, .004, .004, 0, 2], [-hub * .9, hub, hub, hub, 0, 2], [hub * .9, hub, hub, hub, 0, 2], [hub * 2.6, .004, .004, .004, 0, 2]], 1, 8)]
  for (let i = 0; i < blades; i++) {
    const blade = foil([[0, hub * .6, -chord / 2, chord, .18], [0, (hub + radius) / 2, -chord * .46, chord * .92, .15], [0, radius, -chord * .3, chord * .6, .12]], 2, 6)
    blade.rotateY(pitch).rotateZ(i * Math.PI * 2 / blades)
    parts.push(blade)
  }
  const merged = mergeGeometries(parts)
  for (const g of parts) g.dispose()
  return merged
}

export const TORPEDO_AQUA = 0x35dcff
const TORPEDO_COLOR = new THREE.Color(TORPEDO_AQUA)
const TORPEDO_R = TORPEDO_COLOR.r, TORPEDO_G = TORPEDO_COLOR.g, TORPEDO_B = TORPEDO_COLOR.b
const RAD = Math.PI / 180
type Surface = 'paint' | 'edge' | 'drive' | 'chrome'
type Piece = [THREE.BufferGeometry, Surface]
type Pivot = [number, number, number]

function combine(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const geometry = mergeGeometries(parts)
  for (const part of parts) part.dispose()
  return geometry
}

/**
 * The same shape mirrored across x = 0, as a mesh of its own: positions and normals negated in x
 * and every triangle's winding reversed, so its faces still face out. Drawn through a mirrored
 * transform instead, a part has a negative determinant and three builds it a second render
 * pipeline (clockwise front faces) for every pass it is drawn in.
 */
function mirrorX(source: THREE.BufferGeometry): THREE.BufferGeometry {
  const geometry = source.clone()
  for (const name of ['position', 'normal', 'tangent']) {
    const a = geometry.getAttribute(name) as THREE.BufferAttribute | undefined
    if (a) for (let i = 0; i < a.count; i++) a.setX(i, -a.getX(i))
  }
  // Reverse each triangle (swap its second and third corners): in the index, or in every attribute.
  const swaps = geometry.index ? [geometry.index] : Object.values(geometry.attributes) as THREE.BufferAttribute[]
  for (const a of swaps) {
    const n = a.itemSize, v = a.array
    for (let t = 0; t + 2 < a.count; t += 3) for (let k = 0; k < n; k++) {
      const b = (t + 1) * n + k, c = (t + 2) * n + k, keep = v[b]; v[b] = v[c]; v[c] = keep
    }
  }
  geometry.boundingBox = geometry.boundingSphere = null
  geometry.computeBoundingSphere()
  return geometry
}

/** A side's pieces, the left as built and the right mirrored (see mirrorX). */
function mirrorPieces(pieces: Piece[]): Piece[] {
  return pieces.map(([shape, surface]) => [mirrorX(shape), surface])
}

function buildSides(reduced: boolean) {
  const left = buildFittings(reduced)
  const right = { rings: mirrorPieces(left.rings), planes: mirrorPieces(left.planes),
    fore: left.fore && mirrorX(left.fore), aft: left.aft && mirrorX(left.aft) }
  for (const pieces of [left.lower, left.upper, left.rings, left.planes, right.rings, right.planes]) {
    for (const [shape] of pieces) markSharedGeometry(shape)
  }
  for (const g of [left.fore, left.aft, right.fore, right.aft]) if (g) markSharedGeometry(g)
  return { ...left, right }
}

// Option 3 from the hover sub study. Both sides and every craft reuse these procedural meshes.
const geometryCache = new Map<boolean, ReturnType<typeof buildSides>>()

/** Count the same cached parts the model will draw before choosing the hull. */
export function fittingTriangles(reduced: boolean): number {
  const g = fittings(reduced)
  let total = 0
  const count = (part: THREE.BufferGeometry) => (part.index?.count ?? part.attributes.position.count) / 3
  for (const [part] of [...g.lower, ...g.upper, ...g.rings, ...g.planes, ...g.right.rings, ...g.right.planes]) total += count(part)
  for (const rotor of [g.fore, g.aft, g.right.fore, g.right.aft]) if (rotor) total += count(rotor)
  return total
}

function fittings(reduced: boolean) {
  let geometry = geometryCache.get(reduced)
  if (!geometry) {
    geometry = buildSides(reduced)
    geometryCache.set(reduced, geometry)
  }
  return geometry
}

function buildFittings(reduced: boolean) {
  // At middle distance the open duct and its illuminated bore survive.
  // The counter-rotating blades and fixed stator are close fittings only.
  const fin = (rows: number[][], sections = 18) => foil(rows, reduced ? rows.length - 1 : sections === 18 ? 5 : 2, reduced ? 4 : 8)
  const ring = (radius: number, length: number, wall: number, z: number) =>
    duct(radius, radius, length, wall, 2, reduced ? 8 : 18, reduced ? 4 : 8).translate(0, 0, z)
  const stator = reduced ? [] : [0, 1, 2].map(i => foil([[0, .04, -.07, .13, .12], [0, .168, -.06, .11, .12]], 1, 4)
    .rotateZ(i * Math.PI * 2 / 3 + .5))
  const lower: Piece[] = [
    [fin([[0, 0, 0, 1, .075], [0, .2, .14, .86, .075], [0, .37, .27, .72, .08]]), 'paint'],
  ]
  const upper: Piece[] = [
    [fin([[0, 0, .27, .7, .06], [0, .2, .44, .48, .06], [0, .36, .62, .24, .06]]), 'paint'],
    [fin([[0, .25, .49, .42, .075], [0, .365, .625, .235, .075]], 8), 'edge'],
  ]
  const rings: Piece[] = [
    [combine([
      ring(.19, .32, .035, -.16),
      pod([[-.8, .03, .03, .03, 0, 2], [-.5, .055, .055, .055, 0, 2], [.04, .055, .055, .055, 0, 2], [.2, .01, .01, .01, 0, 2]], reduced ? 1 : 2, reduced ? 6 : 8),
      ...stator,
    ]), 'paint'],
    [ring(.158, .08, .012, -.04), 'drive'],
  ]
  const planes: Piece[] = [
    [fin([[0, 0, 0, .42, .08], [.34, 0, .05, .34, .08], [.7, -.02, .14, .19, .08]]), 'paint'],
    [fin([[.4, -.003, .062, .32, .095], [.705, -.02, .143, .185, .095]], 8), 'edge'],
  ]
  return { lower, upper, rings, planes, fore: reduced ? undefined : rotor(.15, .058, 5, .62), aft: reduced ? undefined : rotor(.15, .058, 5, -.62) }
}

export class Torpedo {
  private readonly lower: THREE.Group
  private readonly upper: THREE.Group
  private readonly rings: THREE.Group[]
  private readonly planes: THREE.Group[]
  private readonly spinners: { mesh: THREE.Mesh; rate: number }[] = []
  private wet = 0
  private lastFold = NaN
  private lastTrim = NaN

  readonly fittings: THREE.Mesh[] = []

  constructor(root: THREE.Group, private readonly materials: Record<Surface, THREE.MeshStandardMaterial>, reduced: boolean) {
    const geometry = fittings(reduced)
    const add = (name: string, pieces: Piece[], at: Pivot) => {
      const group = new THREE.Group()
      group.name = name
      group.position.set(...at)
      group.visible = false
      for (const [shape, surface] of pieces) {
        const mesh = new THREE.Mesh(shape, materials[surface])
        mesh.castShadow = mesh.receiveShadow = true
        group.add(mesh)
        this.fittings.push(mesh)
      }
      root.add(group)
      return group
    }
    // The right side mirrors the left: mirrored geometry at -x (mirrorX), no mirrored transform.
    const right = geometry.right
    this.lower = add('torpedo-fin-lower', geometry.lower, [0, .5, .5])
    this.upper = add('torpedo-fin-upper', geometry.upper, [0, .86, .5])
    this.rings = [add('torpedo-thruster', geometry.rings, [.84, .29, 2]), add('torpedo-thruster', right.rings, [-.84, .29, 2])]
    this.planes = [add('torpedo-bowplane', geometry.planes, [.74, .215, -1.72]), add('torpedo-bowplane', right.planes, [-.74, .215, -1.72])]
    for (let side = 0; side < 2; side++) {
      const group = this.rings[side], shapes = side ? right : geometry
      // Mirrored, a turn about z runs the other way: the right rotors spin at the opposite rate.
      const turn = side ? -1 : 1
      if (!shapes.fore || !shapes.aft) continue
      const fore = new THREE.Mesh(shapes.fore, materials.chrome)
      const aft = new THREE.Mesh(shapes.aft, materials.chrome)
      fore.userData.torpedoRotor = 'fore'
      aft.userData.torpedoRotor = 'aft'
      fore.position.z = -.1
      aft.position.z = .08
      fore.castShadow = fore.receiveShadow = aft.castShadow = aft.receiveShadow = true
      group.add(fore, aft)
      this.spinners.push({ mesh: fore, rate: 3.4 * turn }, { mesh: aft, rate: -3.4 * turn })
    }
  }

  pose(fold: number, trim: number): void {
    if (fold === this.lastFold && trim === this.lastTrim) return
    this.lastFold = fold; this.lastTrim = trim
    const first = stage(fold, .15, .5), second = stage(fold, .45, .8)
    this.lower.visible = this.upper.visible = first > 0
    this.lower.position.y = .5 - .38 * (1 - first)
    this.upper.position.y = .86 - .38 * (1 - first) - .355 * (1 - second)

    const slide = stage(fold, WATER_JET_START, .8)
    this.wet = stage(fold, .72, 1)
    for (let i = 0; i < this.rings.length; i++) {
      const ring = this.rings[i]
      ring.visible = slide > 0
      ring.position.z = 2 - 1.05 * (1 - slide)
    }
    const unfold = stage(fold, .4, .8)
    const planeY = lerp(-90, -10, unfold) * RAD
    // Bow planes turn against the stern planes (`trim`, radians, #716): both pitch the nose the same way.
    const planeX = -trim * this.wet
    for (let i = 0; i < this.planes.length; i++) {
      const plane = this.planes[i]
      plane.visible = unfold > 0
      // Mirrored in x, a yaw turns the other way and a pitch the same (Rx(a) Ry(b) to Rx(a) Ry(-b)).
      plane.rotation.y = i ? -planeY : planeY
      plane.rotation.x = planeX
    }
    const edgeGain = 1.6 * stage(fold, .75, 1)
    const driveGain = 1.7 * this.wet
    this.materials.edge.emissive.setRGB(TORPEDO_R * edgeGain, TORPEDO_G * edgeGain, TORPEDO_B * edgeGain)
    this.materials.drive.emissive.setRGB(TORPEDO_R * driveGain, TORPEDO_G * driveGain, TORPEDO_B * driveGain)
  }

  spin(dt: number, throttle: number): void {
    if (this.wet <= 0 || !(dt > 0 && Number.isFinite(dt))) return
    const step = dt * TWO_PI * (.25 + .75 * clamp01(throttle)) * this.wet
    const spinners = this.spinners
    for (let i = 0; i < spinners.length; i++) {
      const sp = spinners[i]
      sp.mesh.rotation.z = (sp.mesh.rotation.z + step * sp.rate) % TWO_PI
    }
  }
}
