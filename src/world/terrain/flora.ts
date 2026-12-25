/**
 * What grows on each kind of world: the plants' shapes and the rules for where they grow.
 * The machinery that draws them round the camera is in `groundcover.ts`.
 *
 *  - alpine:   clumped meadow grass, seed-head grasses, daisies, low cushion flowers,
 *              lupins and half-buried stones, in whites, butter yellows, violets and blues.
 *              With terrain.wildflowers (issue 313): daisy tufts, buttercups, nodding
 *              bellflowers, umbels and speedwell spires, gathered into pockets and bouquets
 *  - desert:   clumps of dry golden grass, foxtail seed heads, dusty succulent rosettes,
 *              a few sunset-coloured blooms and pebbles
 *  - volcanic: dark blades with ember tips, alien anemones and tube clumps in one ember,
 *              red and magenta family with a rare cold cyan, thickest near the lava
 *  - obsidian: the volcanic plants in magenta, violet and ember red on black glass
 *  - badlands: the desert's plants on red clay
 *  - archipelago: short lush turf, sea oats along the shore, tropical blooms in drifts
 *              (with terrain.wildflowers: frangipani, hibiscus, ixora and shore bells)
 *  - swamp:    olive sedge, reed beds along the water, glowcaps lit from beneath
 *  - ice and moon: bare
 *
 * Every plant fades from the ground's own colour at its root to its own colour at the tip,
 * so it grows out of the ground instead of sitting on it. Nothing here is large: no trees,
 * bushes or cacti.
 *
 * To add a planet, add a `Flora` to FLORA under its look (terrain.look). Layers are plain
 * data: a shape, a grid and a `grow` rule that reads the ground at a cell.
 */
import { fireflyGlades, mireReedHeight, mireWetland, wildflowers } from '../../../shared/previewParams'
import * as THREE from 'three/webgpu'
import { packTrackFoot } from './swish'
import { sierraCushion, sierraFern, sierraHeathMat, sierraLitter, sierraMeadowClump, sierraRush, sierraShrub, sierraSward } from './elevationUndergrowth'
import { seaLevel } from '../seaLevel'

// ---------------------------------------------------------------------------------------
// The ground at a cell, and what grows there
// ---------------------------------------------------------------------------------------

/** The ground at one cell, gathered once and handed to `grow`. */
export interface Ground {
  x: number
  z: number
  y: number
  /** 0..1 patch noise, for drifts. */
  patch: number
  /** 0..1 broader noise, for regions: tall or short grass, lush or dry. */
  region: number
  /** 0..1 how volcanic (rocky) the ground is. */
  rock: number
  /** 0..1 how close the nearest river, pool or shore is: 1 at its edge, 0 beyond ~35 m. */
  flow: number
  /** Distance to the centre of the nearest grass clump, metres. */
  clumpD: number
  /** 0..1 hash shared by every blade in the clump. */
  clump: number
  /** Unit direction from the clump's centre to this cell. */
  outX: number
  outZ: number
  /** Height of the tree line on this world: alpine meadows thin out toward it. */
  treeLine: number
  /**
   * 0..1 noise some eighteen metres across, for pockets of flowers with open grass between them.
   * Worked out only for layers that ask for it (LayerSpec.pockets); 0 for the rest.
   */
  pocket: number
}

export interface Plant {
  /** Height multiplier; 0 means nothing grows in this cell. */
  scale: number
  r: number
  g: number
  b: number
  /** Lean of the whole plant, metres sideways per metre up. */
  lx: number
  lz: number
  /** Which of the layer's shapes grows here (LayerSpec.shapes). 0 where the layer has one. */
  shape: number
}

/** One plant shape, with the cheaper one drawn in its place in the distance where it has one. */
export interface PlantShape {
  geometry: THREE.BufferGeometry
  far?: THREE.BufferGeometry
}

export interface LayerSpec {
  /** Slots per side. */
  n: number
  /** Metres between cells. Must divide every tile size. */
  spacing: number
  geometry: THREE.BufferGeometry
  /**
   * A cheaper shape of the same plant, drawn in place of `geometry` beyond about 24 m
   * (LOD_NEAR in groundcover.ts). Worth giving only to layers with thousands of plants.
   */
  far?: THREE.BufferGeometry
  /**
   * Night life: drifting points of light (spores, fireflies) that come out after dark and
   * are not drawn by day. Their shape comes from `motes()`.
   */
  motes?: boolean
  /** What grows in a cell, given the ground there and a hash of the cell. */
  grow(c: Ground, h: number, out: Plant): void
  /** This layer's plants darken the ground beneath them (see SHADE_N in groundcover.ts). */
  shade?: boolean
  /** Lies on rock as well as soil (loose stones, fallen litter). Every other layer keeps to drawn soil and turf (rockCover.ts, #1035). */
  growsOnRock?: boolean
  /**
   * Places itself by the dark rock round lava and on the massifs (Ground.rock), so that rock never keeps it
   * off and only a drawn cliff does (#1035). The plants lava feeds stand thickest on it, and Desert's
   * rosettes shelter at its margin.
   */
  ownRockRule?: boolean
  /** Alpine floor forms with their own placement under a canopy or along a bank. */
  forestFloor?: 'low' | 'stone' | 'sprig' | 'under' | 'litter' | 'sward' | 'bankSward' | 'edge'
  /**
   * Undergrowth (ferns, low shrubs, forest litter): planted in proportion to the graphics
   * level's `cover.undergrowth` row as well as its flowers row.
   */
  undergrowth?: boolean
  /**
   * Several kinds of plant on one grid: `grow` picks one per cell by setting `Plant.shape`.
   * One pass over the ground plants them all, where a layer each would walk it once per kind.
   * `geometry` and `far` are the first of them.
   */
  shapes?: PlantShape[]
  /** With `shapes`: the most of the layer's cells any one shape may fill, 0..1. Sizes its instance buffers. */
  share?: number
  /** `grow` reads `Ground.pocket`. */
  pockets?: boolean
  /** `grow` reads `Ground.clumpD` / `clump` / `outX` / `outZ`. Defaults to `!motes`. */
  clumps?: boolean
  /** `grow` reads `Ground.patch`. Defaults to `true`. */
  patch?: boolean
  /** `grow` reads `Ground.region`. Defaults to `true`. */
  region?: boolean
  /** `grow` reads `Ground.flow`. Defaults to `true`. */
  flow?: boolean
  /** Early-reject threshold on `unit(h, 22)`: cells above this never grow. */
  maxRoll22?: number
  /** Early-reject elevation ceiling: cells above this never grow. */
  maxHeight?: number
  /**
   * The lowest ground this layer grows on, in metres over the water (below it when negative):
   * a marsh's reeds stand at the waterline and in its shallows (#919). Without it nothing
   * grows within the ground cover's own shore margin of the sea.
   */
  shoreMargin?: number
  /**
   * The tallest this layer's plants may stand, in metres, in place of the ground cover's cap
   * (MAX_PLANT_HEIGHT in groundcover.ts). Never above the tallest plant a vehicle may pass
   * through with nothing to meet it, 1 m.
   */
  heightCap?: number
}

export interface Flora {
  layers(treeLine: number, sierraShore?: boolean): LayerSpec[]
  /** The ground under dense growth is multiplied by this colour. */
  shade: number
}

// ---------------------------------------------------------------------------------------
// Geometry: small procedural meshes. Per vertex: colour, and in `aShape`: sway (0 at the root, 1 at the
// tip), tint (how much of the plant's own colour the vertex takes), glow, and `own`: how
// much of the vertex shows the plant at all, against the ground's colour at its foot.
// ---------------------------------------------------------------------------------------

const ZERO_GLOW = [0, 0, 0] as const

export class Builder {
  pos: number[] = []
  col: number[] = []
  shape: number[] = []
  /** Per vertex, where its blade reads the wheel tracks (packTrackFoot): 0 is the plant's middle. */
  private feet: number[] = []
  private foot = 0
  private readonly invRoot: number
  /**
   * `root` is the height in metres over which a plant fades in from the ground's colour. 0: it never
   * does, however deep its foot is buried, but for what `earth` gives back.
   * `earth` on a vertex keeps that much of the ground's colour above the root too, for
   * stalks that should look like they are made of the soil.
   */
  constructor(private readonly root = 0.18) {
    this.invRoot = root > 0 ? 1 / root : 0
  }
  /**
   * What follows is one blade or frond of a plant wider than a cell of the track map (swish.ts): it
   * reads the map at (x, z), its root or a frond's middle, so the blades a wheel passes over lie down
   * and their neighbours stand. Read only at the plant's middle, blades right under a tyre stayed up
   * when their plant was centred outside its track (issue 822).
   */
  blade(x: number, z: number): void { this.foot = packTrackFoot(x, z) }
  v(x: number, y: number, z: number, c: THREE.Color, sway: number, tint = 0, glow = 0, earth = 0): void {
    this.pos.push(x, y, z)
    this.col.push(c.r, c.g, c.b)
    const tRaw = this.invRoot > 0 ? y * this.invRoot : 1
    const t = tRaw <= 0 ? 0 : tRaw >= 1 ? 1 : tRaw
    this.shape.push(sway, tint, glow, t * t * (3 - 2 * t) * (1 - earth))
    this.feet.push(this.foot)
  }
  /** One triangle. */
  tri(a: number[], b: number[], c: number[], col: THREE.Color[], sway: number[], tint = 0, glow: readonly number[] = ZERO_GLOW, earth = 0): void {
    this.v(a[0], a[1], a[2], col[0], sway[0], tint, glow[0], earth)
    this.v(b[0], b[1], b[2], col[1], sway[1], tint, glow[1], earth)
    this.v(c[0], c[1], c[2], col[2], sway[2], tint, glow[2], earth)
  }
  build(): THREE.BufferGeometry {
    const g = new THREE.InstancedBufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3))
    // The reading place rides in the colour's fourth number, so it costs no vertex buffer.
    const wide = this.feet.some((f) => f !== 0)
    g.setAttribute('color', wide
      ? new THREE.Float32BufferAttribute(this.feet.flatMap((f, i) => [this.col[i * 3], this.col[i * 3 + 1], this.col[i * 3 + 2], f]), 4)
      : new THREE.Float32BufferAttribute(this.col, 3))
    // Packed into one vec4 (sway, tint, glow, own): WebGPU allows only eight vertex buffers
    // and the instances take four.
    g.setAttribute('aShape', new THREE.Float32BufferAttribute(this.shape, 4))
    return g
  }
}

const C = (hex: number) => new THREE.Color(hex)

/** Area times how much of its own colour a shape shows (aShape.w), and that colour's mean. */
export function shapeMass(g: THREE.BufferGeometry): { mass: number; r: number; g: number; b: number } {
  const pos = g.getAttribute('position'), col = g.getAttribute('color'), shape = g.getAttribute('aShape')
  let mass = 0, r = 0, gr = 0, b = 0
  for (let i = 0; i + 2 < pos.count; i += 3) {
    const ux = pos.getX(i + 1) - pos.getX(i), uy = pos.getY(i + 1) - pos.getY(i), uz = pos.getZ(i + 1) - pos.getZ(i)
    const vx = pos.getX(i + 2) - pos.getX(i), vy = pos.getY(i + 2) - pos.getY(i), vz = pos.getZ(i + 2) - pos.getZ(i)
    const area = 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)
    for (let k = 0; k < 3; k++) {
      const w = area * shape.getW(i + k) * (1 / 3)
      mass += w; r += w * col.getX(i + k); gr += w * col.getY(i + k); b += w * col.getZ(i + k)
    }
  }
  const inv = mass > 0 ? 1 / mass : 0
  return { mass, r: r * inv, g: gr * inv, b: b * inv }
}

const matchedFar = new WeakSet<THREE.BufferGeometry>()
/**
 * Make a far shape read as its full shape does from a distance (#1035). A far frond is one solid
 * leaf where the full one is many leaflets with ground showing between them, so unmatched it covers
 * more ground with a darker colour, and a plant darkens and gains mass at the distance it changes
 * shape: the owner's "darker grass popping in and out" (24 December 2026). The far shape is given
 * the full shape's mean colour, and where it covers more it lets that much more ground colour through.
 *
 * Shapes whose far form is the first blades of the full one are left alone: their extra blades
 * shrink away before the change, so the two are already the same picture there.
 */
export function matchFarShape(near: THREE.BufferGeometry, far: THREE.BufferGeometry): void {
  if (far === near || matchedFar.has(far)) return
  matchedFar.add(far)
  const np = near.getAttribute('position'), fp = far.getAttribute('position')
  if (fp.count <= np.count) {
    let prefix = true
    for (let i = 0; i < fp.count && prefix; i++) {
      prefix = Math.abs(fp.getX(i) - np.getX(i)) + Math.abs(fp.getY(i) - np.getY(i)) + Math.abs(fp.getZ(i) - np.getZ(i)) < 1e-6
    }
    if (prefix) return
  }
  const a = shapeMass(near), b = shapeMass(far)
  if (!(a.mass > 0) || !(b.mass > 0)) return
  const cover = Math.min(1, a.mass / b.mass)
  const gain = (to: number, from: number) => (from > 1e-4 ? Math.min(3, Math.max(1 / 3, to / from)) : 1)
  const gr = gain(a.r, b.r), gg = gain(a.g, b.g), gb = gain(a.b, b.b)
  const col = far.getAttribute('color') as THREE.BufferAttribute, shape = far.getAttribute('aShape') as THREE.BufferAttribute
  for (let i = 0; i < col.count; i++) {
    col.setXYZ(i, col.getX(i) * gr, col.getY(i) * gg, col.getZ(i) * gb)
    shape.setW(i, shape.getW(i) * cover)
  }
  col.needsUpdate = true; shape.needsUpdate = true
}
/** A repeatable 0..1 sequence for shaping, so geometry is the same on every client. */
const r01 = (i: number, k: number) => (((i * k) % 97) / 97)

/**
 * A tuft of tapered blades leaning outward, each bent once partway up so it arcs instead
 * of standing as a flat spike. Three triangles per blade. The tuft takes the plant's tint.
 */
export function tuft(blades: number, height: number, root: number, tip: number, opts: { glow?: number; curl?: number; width?: number } = {}): THREE.BufferGeometry {
  const { glow = 0, curl = 0, width = 0.028 } = opts
  const b = new Builder(height * 0.45)
  const cr = C(root), ct = C(tip), cm = cr.clone().lerp(ct, 0.55)
  for (let i = 0; i < blades; i++) {
    const a = (i / blades) * Math.PI * 2 + i * 0.7
    const out = 0.04 + 0.14 * r01(i, 37)
    const h = height * (0.6 + 0.4 * r01(i, 53))
    const ox = Math.cos(a), oz = Math.sin(a)
    const cx = ox * out, cz = oz * out
    // Blade faces sideways to its lean, so the tuft has volume from every direction.
    const wx = -oz * width, wz = ox * width
    const lean = 0.18 + curl + 0.12 * r01(i, 71)
    // The bend: the upper part leans out further than the lower.
    const mh = h * 0.55, mo = h * lean * 0.35
    const m = [cx + ox * mo, mh, cz + oz * mo]
    const t = [cx + ox * h * lean * 1.4, h, cz + oz * h * lean * 1.4]
    const w1 = 0.62
    const a0 = [cx - wx, 0, cz - wz], a1 = [cx + wx, 0, cz + wz]
    const m0 = [m[0] - wx * w1, m[1], m[2] - wz * w1], m1 = [m[0] + wx * w1, m[1], m[2] + wz * w1]
    b.tri(a0, a1, m1, [cr, cr, cm], [0, 0, 0.45], 1)
    b.tri(a0, m1, m0, [cr, cm, cm], [0, 0.45, 0.45], 1)
    b.tri(m0, m1, t, [cm, cm, ct], [0.45, 0.45, 1], 1, [0, 0, glow])
  }
  return b.build()
}

/**
 * The same tuft for the distance: about half the blades, one triangle each and about twice
 * as wide, so a far meadow keeps its height, colour and cover at a seventh of the
 * triangles. At 24 m a blade is a few pixels wide and its bend cannot be seen.
 */
export function farTuft(blades: number, height: number, root: number, tip: number, opts: { glow?: number; curl?: number; width?: number } = {}): THREE.BufferGeometry {
  const { glow = 0, curl = 0, width = 0.028 } = opts
  const b = new Builder(height * 0.45)
  const cr = C(root), ct = C(tip)
  const n = Math.max(3, Math.round(blades / 2))
  const w = width * 0.9 * blades / n
  // As tall as the full tuft, whose tallest blade may be one this shape leaves out.
  const tallest = (count: number) => {
    let m = -Infinity
    for (let i = 0; i < count; i++) {
      const v = 0.6 + 0.4 * r01(i, 53)
      if (v > m) m = v
    }
    return m
  }
  const stretch = tallest(blades) / tallest(n)
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + i * 0.7
    const out = 0.04 + 0.14 * r01(i, 37)
    const h = height * (0.6 + 0.4 * r01(i, 53)) * stretch
    const ox = Math.cos(a), oz = Math.sin(a)
    const cx = ox * out, cz = oz * out
    const wx = -oz * w, wz = ox * w
    const lean = 0.18 + curl + 0.12 * r01(i, 71)
    const t = [cx + ox * h * lean * 1.4, h, cz + oz * h * lean * 1.4]
    b.tri([cx - wx, 0, cz - wz], [cx + wx, 0, cz + wz], t, [cr, cr, ct], [0, 0, 1], 1, [0, 0, glow])
  }
  return b.build()
}

/** A daisy and its cheaper shape for the distance. */
function daisies(height: number, petals: number, radius: number, stemCol: number, centre: number) {
  return { geometry: daisy(height, petals, radius, stemCol, centre), far: daisy(height, petals, radius, stemCol, centre, true) }
}

/** A seed-head grass and its cheaper shape for the distance. */
function seedGrasses(stalks: number, height: number, stalkCol: number, plumeCol: number, plumeLen = 0.16) {
  return { geometry: seedGrass(stalks, height, stalkCol, plumeCol, plumeLen), far: seedGrass(stalks, height, stalkCol, plumeCol, plumeLen, true) }
}

/**
 * Night life: one point of light. The shape is only a unit quad for the firefly material
 * (fireflies.ts) to turn to the camera and size; where it flies, how it blinks and its soft
 * round edge are all the material's. It takes the plant's tint as its colour.
 */
export function motes(): THREE.BufferGeometry {
  const plane = new THREE.PlaneGeometry(1, 1)
  const quad = new THREE.InstancedBufferGeometry().copy(plane as unknown as THREE.InstancedBufferGeometry)
  plane.dispose()
  // An unlit point needs no normal: one vertex buffer fewer.
  quad.deleteAttribute('normal')
  return quad
}

/**
 * How tall the column of flies over a glade is, in units of `fireflies.height`: over a swarm's
 * thin edge, over its heart, and for the one fly in sixteen that strays high anywhere.
 */
export const GLADE_COLUMN = { edge: 6.5, heart: 15, stray: 16.5 } as const

/**
 * How thick a firefly swarm is at a cell, 0 in the dark between swarms to 1 in a heart
 * (issue 369; the owner, 6 December 2026: even within a clump, only its most intense regions
 * should be anywhere near dense). Three scales laid over one another, all of them the ground's
 * own noise, so every player sees the same swarm:
 *
 *  - the halo: the swarm's whole footprint, some hundred metres across, holding a few scouts;
 *  - wisps: the eighteen-metre pocket noise gathers the halo's inside into drifts and gaps;
 *  - hearts: where a crest of the pocket noise falls deep inside the swarm, a core a few
 *    metres across as thick as the whole swarm once was.
 *
 * `floor` is the least it falls to anywhere: 0 leaves the meadows dark between swarms (the
 * owner, 5 December 2026); the Mire keeps a thin scatter over all its wet ground.
 */
const INV_HALO_SPAN = 1 / (0.74 - 0.46)
const INV_WISP_SPAN = 1 / (0.72 - 0.32)
const INV_HEART_SWARM_SPAN = 1 / (0.66 - 0.54)
const INV_HEART_POCKET_SPAN = 1 / (0.72 - 0.54)
function smoothInv(a: number, invSpan: number, x: number): number {
  const t = (x - a) * invSpan
  if (t <= 0) return 0
  if (t >= 1) return 1
  return t * t * (3 - 2 * t)
}

export function gladeIntensity(c: Ground, floor = 0): number {
  const swarm = c.region * 0.4 + c.patch * 0.6
  const halo = smoothInv(0.46, INV_HALO_SPAN, swarm)
  if (halo <= 0) return floor
  const wisp = smoothInv(0.32, INV_WISP_SPAN, c.pocket)
  const heartS = smoothInv(0.54, INV_HEART_SWARM_SPAN, swarm)
  const heart = heartS > 0 ? heartS * smoothInv(0.54, INV_HEART_POCKET_SPAN, c.pocket) : 0
  const heartTerm = heart > 0 ? heart * Math.sqrt(heart) : 0
  return Math.min(1, floor + (1 - floor) * (0.06 * halo + 0.18 * halo * halo * wisp + heartTerm))
}

/**
 * A layer of night life. `chance(c)` is how likely a cell holds a mote, given its ground;
 * `colours` are picked per mote, the last one rare. `ember` makes them sparks off hot ground,
 * not fireflies: they rise and cool instead of wandering and blinking (fireflies.ts reads
 * the mark from the plant's lean, which a point of light has no other use for). `glades`
 * gathers them into swarms while `terrain.fireflyGlades` is on (gladeIntensity above).
 */
const PETAL_DEEP = C(0xb8b8b8)
const PETAL_PALE = C(0xffffff)

function nightLife(
  chance: (c: Ground) => number,
  colours: number[],
  ember = false,
  glades?: { floor: number },
  needs?: { patch?: boolean; region?: boolean; maxHeight?: number },
): LayerSpec {
  const floor = glades?.floor ?? 0
  const commonCount = colours.length - 1
  const rareColour = colours[commonCount]
  const clusteredOn = !!glades && fireflyGlades.value > 0
  return {
    // The pocket noise is asked for only while the swarms are on: as shipped the layer reads none.
    // The ground cover builds its layers again when the setting changes (GroundCover.update).
    n: 80, spacing: 1.6, motes: true, geometry: motes(), pockets: clusteredOn,
    clumps: false,
    patch: clusteredOn ? true : (needs?.patch ?? true),
    region: clusteredOn ? true : (needs?.region ?? true),
    maxHeight: needs?.maxHeight,
    grow(c, h, out) {
      const roll = unit(h, 22)
      const clustered = glades && fireflyGlades.value > 0
      if (clustered && roll >= 0.8) return
      const density = chance(c)
      if (!(density > 0)) return
      if (clustered) {
        const maxProb = Math.min(0.8, density * 2.6)
        if (roll >= maxProb) return
        const swarm = gladeIntensity(c, floor)
        if (roll >= maxProb * swarm) return
        // How high it flies, in units of `fireflies.height` (fireflies.ts). Most keep to the
        // grass; the air over a heart fills to its tallest column, and now and then one
        // strays high over thin ground, so a swarm has depth against the hills and the sky.
        const lift = unit(h, 11)
        // Its own turn of the hash: `lift` already reads the bits a plain shift would give it.
        const stray = (Math.imul(h, 0x9e3779b1) >>> 28) === 0
        const column = stray ? GLADE_COLUMN.stray : GLADE_COLUMN.edge + (GLADE_COLUMN.heart - GLADE_COLUMN.edge) * smoothInv(0.08, 1 / 0.52, swarm)
        out.lz = 0.7 + column * (stray ? 0.35 + 0.65 * lift : lift * lift * (0.35 + 0.65 * lift)) + 0.6 * unit(h, 13)
      } else if (roll > density) return
      out.scale = 0.6 + 1.1 * unit(h, 2)
      out.lx = ember ? 1 : 0
      const rare = unit(h, 4) < 0.06
      setTint(out, rare ? rareColour : colours[(h >>> 14) % commonCount], 0.2, h)
    },
  }
}

/** The main grass of a world: the full tuft, and its cheaper shape for the distance. */
function grass(blades: number, height: number, root: number, tip: number, opts: { glow?: number; curl?: number; width?: number } = {}) {
  return { geometry: tuft(blades, height, root, tip, opts), far: farTuft(blades, height, root, tip, opts) }
}

/** A thin ribbon from p0 to p1, two triangles, its width across its own lean. */
function ribbon(b: Builder, p0: number[], p1: number[], w0: number, w1: number, c0: THREE.Color, c1: THREE.Color, s0: number, s1: number,
  o: { tint?: number; g0?: number; g1?: number; earth?: number } = {}): void {
  const { tint = 0, g0 = 0, g1 = 0, earth = 0 } = o
  const dx = p1[0] - p0[0], dz = p1[2] - p0[2]
  const l = Math.sqrt(dx * dx + dz * dz)
  const wx = l > 1e-4 ? -dz / l : 1, wz = l > 1e-4 ? dx / l : 0
  const a = [p0[0] - wx * w0, p0[1], p0[2] - wz * w0], c = [p0[0] + wx * w0, p0[1], p0[2] + wz * w0]
  const d = [p1[0] - wx * w1, p1[1], p1[2] - wz * w1], e = [p1[0] + wx * w1, p1[1], p1[2] + wz * w1]
  b.tri(a, c, d, [c0, c0, c1], [s0, s0, s1], tint, [g0, g0, g1], earth)
  b.tri(c, e, d, [c0, c1, c1], [s0, s1, s1], tint, [g0, g1, g1], earth)
}

/** Two ribbons crossed at right angles along a path: a stem with volume from every side. */
function stem(b: Builder, pts: number[][], w0: number, w1: number, c0: THREE.Color, c1: THREE.Color,
  o: { tint?: number; g0?: number; g1?: number; earth?: number; s0?: number; s1?: number } = {}): void {
  const { tint = 0, g0 = 0, g1 = 0, earth = 0, s0 = 0, s1 = 1 } = o
  const n = pts.length - 1
  for (let i = 0; i < n; i++) {
    const t0 = i / n, t1 = (i + 1) / n
    const wa = w0 + (w1 - w0) * t0, wb = w0 + (w1 - w0) * t1
    const ca = c0.clone().lerp(c1, t0), cb = c0.clone().lerp(c1, t1)
    const ga = g0 + (g1 - g0) * t0, gb = g0 + (g1 - g0) * t1
    const sa = s0 + (s1 - s0) * t0, sb = s0 + (s1 - s0) * t1
    const p = pts[i], q = pts[i + 1]
    for (const [wx, wz] of [[1, 0], [0, 1]]) {
      const a = [p[0] - wx * wa, p[1], p[2] - wz * wa], c = [p[0] + wx * wa, p[1], p[2] + wz * wa]
      const d = [q[0] - wx * wb, q[1], q[2] - wz * wb], e = [q[0] + wx * wb, q[1], q[2] + wz * wb]
      b.tri(a, c, d, [ca, ca, cb], [sa, sa, sb], tint, [ga, ga, gb], earth)
      b.tri(c, e, d, [ca, cb, cb], [sa, sb, sb], tint, [ga, gb, gb], earth)
    }
  }
}

/**
 * A flower head: a ring of petals cupped upward around a centre. Petals take the plant's
 * colour, paler at the tips; the centre keeps its own.
 */
function flowerHead(b: Builder, hx: number, hy: number, hz: number, petals: number, radius: number, centre: THREE.Color, sway = 1, o: HeadShape = {}): void {
  const { cup = 1, fill = 0.78, broad = 0.45, tx = 0, tz = 0 } = o
  const deep = PETAL_DEEP, pale = PETAL_PALE
  // A point of the head, `dy` above its middle; the whole head tips by (tx, tz) per metre out.
  const at = (dx: number, dy: number, dz: number) => [hx + dx, hy + dy + dx * tx + dz * tz, hz + dz]
  for (let i = 0; i < petals; i++) {
    const a0 = (i / petals) * Math.PI * 2, a1 = ((i + fill) / petals) * Math.PI * 2, am = (a0 + a1) / 2
    const r = radius * (0.85 + 0.3 * r01(i, 41))
    const lift = (0.04 + 0.03 * r01(i, 59)) * cup
    const p0 = at(0, 0, 0)
    const p1 = at(Math.cos(a0) * r * broad, lift * 0.4, Math.sin(a0) * r * broad)
    const pm = at(Math.cos(am) * r, lift, Math.sin(am) * r)
    const p2 = at(Math.cos(a1) * r * broad, lift * 0.4, Math.sin(a1) * r * broad)
    b.tri(p0, p1, pm, [deep, pale, pale], [sway, sway, sway], 1)
    b.tri(p0, pm, p2, [deep, pale, pale], [sway, sway, sway], 1)
  }
  for (let i = 0; i < 5; i++) {
    const a0 = (i / 5) * Math.PI * 2, a1 = ((i + 1) / 5) * Math.PI * 2, rr = radius * 0.28
    b.tri(at(0, 0.03, 0), at(Math.cos(a0) * rr, 0.018, Math.sin(a0) * rr), at(Math.cos(a1) * rr, 0.018, Math.sin(a1) * rr),
      [centre, centre, centre], [sway, sway, sway])
  }
}

/** How a flower head is shaped: `cup` raises the petals, `fill` and `broad` widen them, (tx, tz) tips the head. */
interface HeadShape { cup?: number; fill?: number; broad?: number; tx?: number; tz?: number }

/**
 * One bloom of a many-flowered plant for the distance: three broad raised petals and a dot of
 * its centre, four triangles. Raised, so it keeps some height seen from low across a meadow.
 */
function farBloom(b: Builder, hx: number, hy: number, hz: number, radius: number, lift: number, centre: THREE.Color, sway: number): void {
  const deep = PETAL_DEEP, pale = PETAL_PALE
  for (let i = 0; i < 3; i++) {
    const a0 = (i / 3) * Math.PI * 2 + 0.4, a1 = a0 + 1.9
    b.tri([hx, hy, hz], [hx + Math.cos(a0) * radius, hy + lift, hz + Math.sin(a0) * radius], [hx + Math.cos(a1) * radius, hy + lift, hz + Math.sin(a1) * radius],
      [deep, pale, pale], [sway, sway, sway], 1)
  }
  const rr = radius * 0.34
  b.tri([hx - rr, hy + 0.03, hz - rr * 0.6], [hx + rr, hy + 0.03, hz - rr * 0.6], [hx, hy + 0.03, hz + rr], [centre, centre, centre], [sway, sway, sway])
}

/** Where each bloom of a tuft stands: its bearing, how far it reaches out and how tall it is (shares of the plant's height), and its head's size. */
const TUFT = [[0.3, 0.34, 1, 1], [2.2, 0.52, 0.74, 0.86], [3.7, 0.2, 0.89, 0.93], [5.1, 0.5, 0.56, 0.78], [1.2, 0.62, 0.45, 0.7]]

/**
 * A tuft of flowers from one root: up to five blooms of different heights on stems that bow
 * outward unevenly, each head tipped a little away from the middle, with a closed bud and a few
 * leaves at the foot. With flat narrow petals it is a clump of daisies; cupped and broad
 * (`head`), buttercups, frangipani or hibiscus. `turn` swings the whole arrangement, so two
 * kinds built from this do not share a silhouette.
 */
export function flowerTuft(height: number, blooms: number, petals: number, radius: number, stemCol: number, centre: number, far = false,
  o: { head?: HeadShape; turn?: number } = {}): THREE.BufferGeometry {
  const b = new Builder(0.12)
  const cs = C(stemCol), cc = C(centre)
  const { head = {}, turn = 0 } = o
  const cup = head.cup ?? 1
  for (let i = 0; i < Math.min(blooms, TUFT.length); i++) {
    const [bearing, reach, tall, size] = TUFT[i]
    const a = bearing + turn
    const ox = Math.cos(a), oz = Math.sin(a)
    // The tallest bloom reaches the plant's height whatever the cup of its petals.
    const h = height * tall
    const top = [ox * reach * height, h, oz * reach * height]
    const foot = [ox * 0.015, 0, oz * 0.015]
    if (far) {
      ribbon(b, foot, top, 0.012, 0.008, cs, cs, 0, tall)
      farBloom(b, top[0], top[1], top[2], radius * size, 0.066 * cup, cc, tall)
      continue
    }
    // Upright from the root, bowing out toward the head.
    stem(b, [foot, [ox * reach * height * 0.3, h * 0.55, oz * reach * height * 0.3], top], 0.009, 0.006, cs, cs, { s1: tall })
    flowerHead(b, top[0], top[1], top[2], petals, radius * size, cc, tall, { ...head, tx: -ox * 0.35, tz: -oz * 0.35 })
  }
  if (far) return b.build()
  // A bud still closed, low on its own short stem.
  const ba = 4.4 + turn, bh = height * 0.5
  const bud = [Math.cos(ba) * height * 0.3, bh, Math.sin(ba) * height * 0.3]
  stem(b, [[0, 0, 0], bud], 0.007, 0.005, cs, cs, { s1: 0.5 })
  const pale = C(0xe0e0e0)
  for (const [wx, wz] of [[1, 0], [0, 1]]) {
    const w = radius * 0.24
    b.tri([bud[0] - wx * w, bud[1], bud[2] - wz * w], [bud[0] + wx * w, bud[1], bud[2] + wz * w], [bud[0], bud[1] + radius * 0.75, bud[2]], [cs, cs, pale], [0.5, 0.5, 0.55], 0.7)
  }
  for (let k = 0; k < 3; k++) {
    const la = k * 2.2 + 0.9 + turn
    ribbon(b, [0, 0, 0], [Math.cos(la) * 0.1, 0.06 + 0.02 * k, Math.sin(la) * 0.1], 0.022, 0.004, cs, cs, 0, 0.3)
  }
  return b.build()
}

/**
 * A bellflower: two slender stems that arch over and nod at the tip, hung with bells that
 * open downward, the largest lowest. The bells take the plant's colour, deepest at the crown
 * and palest at the flared lip.
 */
export function bellflower(height: number, stemCol: number, far = false): THREE.BufferGeometry {
  const b = new Builder(0.12)
  const cs = C(stemCol), deep = C(0xa8a8a8), pale = C(0xffffff)
  // Bearing, share of the plant's height, and how many bells it carries.
  for (const [a, tall, bells] of [[0.4, 1, 3], [3.1, 0.76, 2]]) {
    const ox = Math.cos(a), oz = Math.sin(a), h = height * tall
    const p0 = [ox * 0.01, 0, oz * 0.01]
    const p1 = [ox * h * 0.1, h * 0.6, oz * h * 0.1]
    const p2 = [ox * h * 0.3, h, oz * h * 0.3]
    const p3 = [ox * h * 0.5, h * 0.92, oz * h * 0.5]
    if (far) ribbon(b, p0, p2, 0.012, 0.007, cs, cs, 0, tall)
    else {
      stem(b, [p0, p1, p2], 0.009, 0.005, cs, cs, { s1: tall })
      ribbon(b, p2, p3, 0.005, 0.003, cs, cs, tall, tall)
    }
    for (let k = 0; k < bells; k++) {
      // From the nodding tip back down the arch, alternating sides.
      const from = k === 0 ? p3 : k === 1 ? p2 : [p1[0] + (p2[0] - p1[0]) * 0.6, p1[1] + (p2[1] - p1[1]) * 0.6, p1[2] + (p2[2] - p1[2]) * 0.6]
      const side = k % 2 ? 1 : -1, sx = -oz * side, sz = ox * side
      const crown = [from[0] + sx * 0.018, from[1] - 0.008, from[2] + sz * 0.018]
      const size = 0.072 * (1 + 0.14 * k) * (height / 0.36)
      const len = size * 1.25, R = size * 0.56
      const sw = tall * (from[1] / h)
      // The mouth hangs below the crown, swung a little out from the stem.
      const m = [crown[0] + (ox * 0.3 + sx * 0.5) * len * 0.45, crown[1] - len, crown[2] + (oz * 0.3 + sz * 0.5) * len * 0.45]
      if (far) {
        // Two triangles crossed: a hanging wedge of colour from any side.
        b.tri(crown, [m[0] - ox * R * 1.3, m[1], m[2] - oz * R * 1.3], [m[0] + ox * R * 1.3, m[1], m[2] + oz * R * 1.3], [deep, pale, pale], [sw, sw, sw], 1)
        b.tri(crown, [m[0] - sx * R * 1.3, m[1], m[2] - sz * R * 1.3], [m[0] + sx * R * 1.3, m[1], m[2] + sz * R * 1.3], [deep, pale, pale], [sw, sw, sw], 1)
        continue
      }
      const N = 5
      for (let i = 0; i < N; i++) {
        const a0 = (i / N) * Math.PI * 2, a1 = ((i + 1) / N) * Math.PI * 2, am = (a0 + a1) / 2
        const q0 = [m[0] + Math.cos(a0) * R, m[1], m[2] + Math.sin(a0) * R], q1 = [m[0] + Math.cos(a1) * R, m[1], m[2] + Math.sin(a1) * R]
        // The bell's wall, then a lobe of the lip flaring out and up from it.
        b.tri(crown, q0, q1, [deep, pale, pale], [sw, sw, sw], 1)
        b.tri(q0, [m[0] + Math.cos(am) * R * 1.6, m[1] + R * 0.35, m[2] + Math.sin(am) * R * 1.6], q1, [pale, pale, pale], [sw, sw, sw], 1)
      }
    }
  }
  if (far) return b.build()
  // Narrow leaves at the foot.
  for (let k = 0; k < 3; k++) {
    const la = k * 2.1 + 1.6
    ribbon(b, [0, 0, 0], [Math.cos(la) * 0.09, 0.09 + 0.02 * k, Math.sin(la) * 0.09], 0.012, 0.003, cs, cs, 0, 0.3)
  }
  return b.build()
}

/**
 * An umbel: one stem that divides into a fan of fine rays, each ending in a pair of tiny
 * star florets, the whole head a shallow dome, like yarrow or cow parsley. Airy: the rays
 * show between the florets. The florets take the plant's colour.
 */
export function umbel(height: number, rays: number, stemCol: number, far = false, spread = 0.3): THREE.BufferGeometry {
  const b = new Builder(0.12)
  const cs = C(stemCol), pale = C(0xffffff), deep = C(0xc4c4c4)
  // Where the rays part from the stem.
  const fork = [0.03, height * 0.66, 0.015]
  const R = spread * height
  if (far) {
    ribbon(b, [0, 0, 0], fork, 0.012, 0.008, cs, cs, 0, 0.66)
    // The fan of rays as two crossed wedges, green, widening to the head.
    for (const [wx, wz] of [[1, 0], [0, 1]]) {
      b.tri(fork, [fork[0] - wx * R * 0.8, height * 0.95, fork[2] - wz * R * 0.8], [fork[0] + wx * R * 0.8, height * 0.95, fork[2] + wz * R * 0.8], [cs, cs, cs], [0.66, 1, 1])
    }
  } else {
    stem(b, [[0, 0, 0], [0.015, height * 0.38, 0.01], fork], 0.01, 0.006, cs, cs, { s1: 0.66 })
    // Two feathered leaves low on the stem.
    for (let k = 0; k < 2; k++) {
      const la = k * 2.6 + 0.7
      ribbon(b, [0.008, height * 0.14, 0.005], [Math.cos(la) * 0.13, height * 0.3, Math.sin(la) * 0.13], 0.026, 0.005, cs, cs, 0.1, 0.3)
    }
  }
  for (let i = 0; i < rays; i++) {
    // Spread evenly over the dome, the first ray at its crown.
    const a = i * 2.4 + 0.5, t = Math.sqrt((i + 0.35) / rays)
    const x = fork[0] + Math.cos(a) * R * t, z = fork[2] + Math.sin(a) * R * t
    const y = height * (1 - 0.14 * t * t) - 0.006 * r01(i, 31)
    if (far) {
      const s = 0.07 * (height / 0.42)
      b.tri([x - s, y - 0.012, z - s * 0.5], [x + s, y - 0.012, z - s * 0.5], [x, y, z + s], [pale, pale, deep], [1, 1, 1], 1)
      continue
    }
    ribbon(b, fork, [x, y - 0.012, z], 0.004, 0.003, cs, cs, 0.66, 1)
    // Two florets to a ray, each two petals crossed into a small star.
    for (let f = 0; f < 2; f++) {
      const fx = x + (f ? Math.cos(a + 1.3) * 0.032 : 0), fz = z + (f ? Math.sin(a + 1.3) * 0.032 : 0)
      const fy = y - (f ? 0.008 : 0.006)
      const s = (f ? 0.036 : 0.048) * (height / 0.42)
      for (let q = 0; q < 2; q++) {
        const w = q * Math.PI / 2 + i
        const ux = Math.cos(w) * s, uz = Math.sin(w) * s, vx = -uz * 0.4, vz = ux * 0.4
        b.tri([fx - ux, fy, fz - uz], [fx + vx, fy + 0.006, fz + vz], [fx + ux, fy, fz + uz], [pale, deep, pale], [1, 1, 1], 1)
        b.tri([fx - ux, fy, fz - uz], [fx + ux, fy, fz + uz], [fx - vx, fy + 0.006, fz - vz], [pale, pale, deep], [1, 1, 1], 1)
      }
    }
  }
  return b.build()
}

/**
 * A slender flowering spire, like speedwell: a wand that leans and nods at its tip, set with
 * small blossoms spiralling up it, over a few lance leaves. Half the height of a lupin and a
 * quarter of its weight. The blossoms take the plant's colour, palest at the tip.
 */
export function spire(height: number, blossoms: number, stemCol: number, far = false): THREE.BufferGeometry {
  const b = new Builder(0.1)
  const green = C(stemCol), white = C(0xffffff), mid = C(0xc0c0c0)
  const H = height
  const bend = [0.035, H * 0.55, 0.01], tip = [0.11, H, 0.03]
  // The wand's middle at height y.
  const along = (y: number) => {
    const t = y < bend[1] ? y / bend[1] : 1 + (y - bend[1]) / (H - bend[1])
    return t < 1 ? [bend[0] * t, bend[2] * t] : [bend[0] + (tip[0] - bend[0]) * (t - 1), bend[2] + (tip[2] - bend[2]) * (t - 1)]
  }
  if (far) {
    ribbon(b, [0, 0, 0], bend, 0.012, 0.008, green, green, 0, 0.55)
    // The flowering length as two crossed tapering blades of colour.
    const y0 = H * 0.42, [x0, z0] = along(y0), w = 0.046 * (H / 0.5)
    b.tri([x0 - w, y0, z0], [x0 + w, y0, z0], tip, [mid, mid, white], [0.5, 0.5, 1], 1)
    b.tri([x0, y0, z0 - w], [x0, y0, z0 + w], tip, [mid, mid, white], [0.5, 0.5, 1], 1)
    return b.build()
  }
  stem(b, [[0, 0, 0], bend, tip], 0.01, 0.004, green, green)
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * Math.PI * 2 + 0.6
    ribbon(b, [0, 0.03, 0], [Math.cos(a) * 0.12, 0.1 + 0.02 * (k % 2), Math.sin(a) * 0.12], 0.014, 0.003, green, green, 0, 0.25)
  }
  for (let k = 0; k < blossoms; k++) {
    const t = k / (blossoms - 1)
    const y = H * (0.4 + 0.58 * t)
    const a = k * 2.4
    const size = 0.075 * (H / 0.5) * (1 - 0.55 * t)
    const [cx, cz] = along(y)
    const ox = Math.cos(a), oz = Math.sin(a)
    const col = t > 0.7 ? white : mid
    const sw = 0.45 + 0.55 * t
    b.tri([cx, y + size * 0.55, cz], [cx + ox * size - oz * size * 0.55, y - size * 0.15, cz + oz * size + ox * size * 0.55],
      [cx + ox * size + oz * size * 0.55, y - size * 0.15, cz + oz * size - ox * size * 0.55], [mid, col, col], [sw, sw, sw], 1)
  }
  return b.build()
}

/** A shape with its cheaper one for the distance, from a builder that makes either. */
function withFar(make: (far: boolean) => THREE.BufferGeometry): PlantShape {
  return { geometry: make(false), far: make(true) }
}

/** The flower head for the distance: four broad petals and a centre, six triangles for the full head's 23 or so. */
function farHead(b: Builder, hx: number, hy: number, hz: number, radius: number, centre: THREE.Color): void {
  const deep = PETAL_DEEP, pale = PETAL_PALE
  for (let i = 0; i < 4; i++) {
    const a0 = (i / 4) * Math.PI * 2, a1 = ((i + 0.9) / 4) * Math.PI * 2
    b.tri([hx, hy, hz], [hx + Math.cos(a0) * radius, hy + 0.05, hz + Math.sin(a0) * radius], [hx + Math.cos(a1) * radius, hy + 0.05, hz + Math.sin(a1) * radius],
      [deep, pale, pale], [1, 1, 1], 1)
  }
  const rr = radius * 0.3
  b.tri([hx - rr, hy + 0.03, hz - rr * 0.6], [hx + rr, hy + 0.03, hz - rr * 0.6], [hx, hy + 0.03, hz + rr], [centre, centre, centre], [1, 1, 1])
  b.tri([hx - rr, hy + 0.03, hz + rr * 0.6], [hx, hy + 0.03, hz - rr], [hx + rr, hy + 0.03, hz + rr * 0.6], [centre, centre, centre], [1, 1, 1])
}

/** A daisy: a thin stem with two leaves at its foot and a cupped flower head. */
export function daisy(height: number, petals: number, radius: number, stemCol: number, centre: number, far = false): THREE.BufferGeometry {
  const b = new Builder(0.12)
  const cs = C(stemCol)
  if (far) {
    // For the distance: one flat stem, no leaves, and a head of a few wide petals.
    ribbon(b, [0, 0, 0], [0.03, height, 0.02], 0.014, 0.009, cs, cs, 0, 1)
    farHead(b, 0.03, height, 0.02, radius, C(centre))
    return b.build()
  }
  stem(b, [[0, 0, 0], [0.025, height * 0.55, 0.012], [0.03, height, 0.02]], 0.011, 0.007, cs, cs)
  ribbon(b, [0, 0, 0], [0.11, 0.07, 0.03], 0.022, 0.004, cs, cs, 0, 0.3)
  ribbon(b, [0, 0, 0], [-0.08, 0.06, -0.07], 0.02, 0.004, cs, cs, 0, 0.3)
  flowerHead(b, 0.03, height, 0.02, petals, radius, C(centre))
  return b.build()
}

/**
 * A cushion plant: a low dome of tiny blossoms packed together, like moss campion on a
 * mountain. The blossoms take the plant's colour; green shows between them.
 */
export function cushion(): THREE.BufferGeometry {
  const b = new Builder(0.05)
  const leaf = C(0x2e4c1e), leafTop = C(0x4a6e2c)
  const pale = C(0xffffff), deep = C(0xc0c0c0)
  // The dome's green body: a low fan, lighter on top.
  const R = 0.24, H = 0.11
  for (let k = 0; k < 7; k++) {
    const a0 = (k / 7) * Math.PI * 2, a1 = ((k + 1) / 7) * Math.PI * 2
    b.tri([0, H, 0], [Math.cos(a0) * R, 0.0, Math.sin(a0) * R], [Math.cos(a1) * R, 0.0, Math.sin(a1) * R], [leafTop, leaf, leaf], [0.2, 0, 0])
  }
  // Blossoms packed over the dome, each two petals crossed into a small four-pointed star
  // facing up and out. Together they cover most of the green.
  for (let i = 0; i < 11; i++) {
    const a = i * 2.4, rr = R * 0.9 * Math.sqrt((i + 0.5) / 11)
    const x = Math.cos(a) * rr, z = Math.sin(a) * rr
    const y = H * (1 - (rr / R) ** 2) + 0.015
    const s = 0.05
    for (let p = 0; p < 2; p++) {
      const q = p * Math.PI / 2 + i
      const ux = Math.cos(q) * s, uz = Math.sin(q) * s, vx = -uz * 0.35, vz = ux * 0.35
      b.tri([x - ux, y, z - uz], [x + vx, y + 0.006, z + vz], [x + ux, y, z + uz], [pale, deep, pale], [0.3, 0.3, 0.3], 1)
      b.tri([x - ux, y, z - uz], [x + ux, y, z + uz], [x - vx, y + 0.006, z - vz], [pale, pale, deep], [0.3, 0.3, 0.3], 1)
    }
  }
  return b.build()
}

/**
 * A seed-head grass: a few slender stalks, each carrying a narrow plume of seeds that
 * bows in the wind. The plume takes the plant's colour.
 */
export function seedGrass(stalks: number, height: number, stalkCol: number, plumeCol: number, plumeLen = 0.16, far = false): THREE.BufferGeometry {
  const b = new Builder(0.12)
  const cs = C(stalkCol), cp = C(plumeCol)
  for (let i = 0; i < stalks; i++) {
    const a = i * 2.3 + 0.4
    const h = height * (0.75 + 0.25 * r01(i, 31))
    const ox = Math.cos(a), oz = Math.sin(a)
    const lean = 0.12 + 0.1 * r01(i, 13)
    const top = [ox * (0.04 + h * lean), h, oz * (0.04 + h * lean)]
    if (far) {
      // For the distance: a flat stalk and the head as one tapering ribbon, four
      // triangles for the full stalk's fifteen.
      const flen = plumeLen * (0.8 + 0.4 * r01(i, 7))
      ribbon(b, [ox * 0.03, 0, oz * 0.03], top, 0.012, 0.008, cs, cs, 0, 0.9)
      ribbon(b, top, [top[0] + ox * 0.35 * flen, h + flen, top[2] + oz * 0.35 * flen], 0.022, 0.006, cp, cp, 0.9, 1.05, { tint: 1 })
      continue
    }
    stem(b, [[ox * 0.03, 0, oz * 0.03], top], 0.009, 0.006, cs, cs, { s1: 0.9 })
    // The head: the stalk runs on through it, set with small spikelets in two
    // alternating rows that angle up and out, like an ear of wild grain. No closed outline,
    // so it never reads as a diamond.
    const len = plumeLen * (0.8 + 0.4 * r01(i, 7))
    const dir = [ox * 0.35, 1, oz * 0.35]
    const end = [top[0] + dir[0] * len, h + len, top[2] + dir[2] * len]
    stem(b, [top, end], 0.006, 0.003, cs, cp, { s0: 0.9, s1: 1.05 })
    const K = 7
    for (let k = 0; k < K; k++) {
      const t = (k + 0.5) / K
      const side = k % 2 ? 1 : -1
      const q = [top[0] + dir[0] * len * t, h + len * t, top[2] + dir[2] * len * t]
      // Spikelets alternate across the head, crossing the stalk's lean.
      const sx = -oz * side, sz = ox * side
      const sl = 0.045 * (1 - 0.45 * t)
      const tip = [q[0] + sx * sl * 0.55, q[1] + sl, q[2] + sz * sl * 0.55]
      const w = 0.012 * (1 - 0.4 * t)
      b.tri([q[0] - dir[0] * 0.01, q[1] - 0.01, q[2] - dir[2] * 0.01], [q[0] + sx * w, q[1] + w * 0.5, q[2] + sz * w], tip,
        [cp, cp, cp], [0.9 + 0.15 * t, 0.9 + 0.15 * t, 1.05], 1)
    }
  }
  return b.build()
}

/**
 * A lupin: a tall spike with blossoms spiralling up it, largest at the bottom, palest at
 * the top, above a few fingered leaves. The blossoms take the plant's colour.
 */
export function lupin(): THREE.BufferGeometry {
  const b = new Builder(0.1)
  const green = C(0x35662a)
  const white = C(0xffffff), mid = C(0xc8c8c8)
  const H = 0.8
  stem(b, [[0, 0, 0], [0.02, H * 0.5, 0.01], [0.03, H, 0.02]], 0.012, 0.005, green, green)
  // Fingered leaves at the foot.
  for (let k = 0; k < 5; k++) {
    const a = (k / 5) * Math.PI * 2 + 0.3
    ribbon(b, [0, 0.05, 0], [Math.cos(a) * 0.17, 0.11, Math.sin(a) * 0.17], 0.016, 0.004, green, green, 0, 0.25)
  }
  for (let k = 0; k < 14; k++) {
    const t = k / 13
    const y = H * (0.38 + 0.6 * t)
    const a = k * 2.4
    const size = 0.07 * (1 - 0.55 * t)
    const cx = 0.03 * (y / H), cz = 0.02 * (y / H)
    const ox = Math.cos(a), oz = Math.sin(a)
    const col = t > 0.75 ? white : mid
    // A small hooded blossom standing out from the spike and tipping down.
    b.tri([cx, y + size * 0.55, cz], [cx + ox * size - oz * size * 0.55, y - size * 0.15, cz + oz * size + ox * size * 0.55],
      [cx + ox * size + oz * size * 0.55, y - size * 0.15, cz + oz * size - ox * size * 0.55], [mid, col, col], [0.5 + 0.5 * t, 0.5 + 0.5 * t, 0.5 + 0.5 * t], 1)
  }
  return b.build()
}

/** How much of its layer's colour a stone takes: warm sandstone on the desert worlds, cool grey on Alpine. */
const STONE_TINT = 0.6

/**
 * A stone half sunk in the ground: an uneven lump whose lower half takes the ground's
 * colour, so it reads as bedded in the soil rather than set down on it.
 */
export function stone(): THREE.BufferGeometry {
  const b = new Builder(0.14)
  // Ground cover has no normals of its own: it is lit with the ground's. A stone's roundness
  // is therefore its outline and the shade painted on it, so both must turn gently. A dome
  // of fourteen sides: a buried skirt, two rings up a quarter circle, and a crown. The sides
  // are spent on the outline, which is what shows from a driver's height. No face turns more
  // than 45 degrees from its neighbour (tests/world/stone-shape.test.ts).
  const N = 14, R = 0.3, H = 0.22, SKIRT = -0.06
  /** How far up the dome each ring sits, in degrees from the ground to the crown. */
  const RISE = [30, 64]
  // Paler toward the sky, darker toward the soil: the shade a rounded stone has under an open sky.
  const shades = [C(0x46443f), C(0x716f69), C(0x8c8a84)], crownCol = C(0x97958e)
  // The crown sits off centre and the top tilts, so the lump is not a turned shape.
  const crown = [0.03, H * 1.02, -0.02]
  /** The outline seen from above: a few slow swells, never a corner. */
  const swell = (a: number) => 0.11 * Math.cos(a + 0.6) + 0.05 * Math.cos(2 * a + 1.9) + 0.02 * Math.cos(3 * a + 4.1)
  const ring = (t: number, r: number, y: number): number[][] => {
    const pts: number[][] = []
    for (let k = 0; k < N; k++) {
      const a = (k / N) * Math.PI * 2
      const out = R * r * (1 + swell(a) * (1 - 0.5 * t))
      const tilt = y > 0 ? 1 + 0.14 * t * Math.cos(a + 2.3) : 1
      pts.push([Math.cos(a) * out + crown[0] * t, y * tilt, Math.sin(a) * out * 0.86 + crown[2] * t])
    }
    return pts
  }
  // The skirt flares a little, so the stone meets the soil at a slope and not a wall.
  const rings = [ring(0, 1.08, SKIRT), ...RISE.map((deg) => {
    const p = deg * Math.PI / 180
    return ring(Math.sin(p), Math.cos(p), H * Math.sin(p))
  })]
  const still = [0, 0, 0]
  for (let i = 0; i + 1 < rings.length; i++) {
    const lo = shades[i], hi = shades[i + 1]
    for (let k = 0; k < N; k++) {
      const p = rings[i][k], q = rings[i][(k + 1) % N], P = rings[i + 1][k], Q = rings[i + 1][(k + 1) % N]
      b.tri(p, q, Q, [lo, lo, hi], still, STONE_TINT)
      b.tri(p, Q, P, [lo, hi, hi], still, STONE_TINT)
    }
  }
  const last = rings[rings.length - 1], lastCol = shades[shades.length - 1]
  for (let k = 0; k < N; k++) b.tri(crown, last[k], last[(k + 1) % N], [crownCol, lastCol, lastCol], still, STONE_TINT)
  return b.build()
}

/** A weathered cobble and washed chips, drawn in the existing stone slot. */
export function sierraShingle(far = false): THREE.BufferGeometry {
  const b = new Builder(0.09)
  const base = C(0x37382d), side = C(0x746d5c), top = C(0xb7af9b), chip = C(0xaebaad)
  const still = [0, 0, 0]
  const add = (n: number, ox: number, oz: number, rx: number, rz: number, height: number, phase: number, full: boolean) => {
    const ring = (scale: number, y: number, shift: number) => Array.from({ length: n }, (_, i) => {
      const a = i * Math.PI * 2 / n
      const irregular = 1 + 0.12 * Math.cos(3 * a + phase) + 0.08 * Math.sin(2 * a - phase)
      return [ox + rx * scale * irregular * Math.cos(a) + shift, y + shift * Math.sin(a + phase),
        oz + rz * scale * irregular * Math.sin(a)]
    })
    const rings = [ring(1, -.16, 0), ring(.97, height * .28, 0)]
    if (full) rings.push(ring(.65, height * .83, rx * .12))
    const crownCol = full || height > 0.2 ? top : chip
    const shades = [base, side, crownCol]
    for (let i = 0; i < rings.length - 1; i++) {
      for (let k = 0; k < n; k++) {
        const j = (k + 1) % n
        const [p, q, upper, next] = [rings[i][k], rings[i][j], rings[i + 1][k], rings[i + 1][j]]
        b.tri(p, next, q, [shades[i], shades[i + 1], shades[i]], still, STONE_TINT)
        b.tri(p, upper, next, [shades[i], shades[i + 1], shades[i + 1]], still, STONE_TINT)
      }
    }
    const last = rings[rings.length - 1]
    const crown = [ox + rx * .19, height, oz - rz * .13]
    for (let k = 0; k < n; k++) {
      const shoulder = full ? crownCol : side
      b.tri(crown, last[(k + 1) % n], last[k], [crownCol, shoulder, shoulder], still, STONE_TINT)
    }
  }
  add(far ? 8 : 7, -.08, .02, .29, .21, .26, .8, !far)
  if (!far) {
    add(4, .28, -.19, .137, .094, .125, 1.9, false)
    add(4, .17, .28, .11, .081, .102, 3, false)
    add(3, -.29, -.25, .098, .069, .079, 4.4, false)
  }
  return b.build()
}

/**
 * A desert succulent: a low rosette of thick pointed leaves in two rings, each leaf folded
 * along its keel so it has a lit face and a shaded face. Dusty sage, flushing toward the
 * plant's colour at the tips.
 */
export function rosette(): THREE.BufferGeometry {
  const b = new Builder(0.04)
  const base = C(0x5e6a32), keel = C(0x8a9450), tip = C(0xffffff)
  const rings = [{ n: 8, len: 0.26, rise: 0.17, w: 0.065, a0: 0 }, { n: 6, len: 0.18, rise: 0.26, w: 0.055, a0: 0.4 }, { n: 4, len: 0.09, rise: 0.3, w: 0.04, a0: 0.9 }]
  for (const r of rings) {
    for (let k = 0; k < r.n; k++) {
      const a = r.a0 + (k / r.n) * Math.PI * 2
      const ox = Math.cos(a), oz = Math.sin(a), sx = -oz, sz = ox
      const len = r.len * (0.85 + 0.3 * r01(k, 11))
      const p = [ox * len, r.rise + 0.02, oz * len]
      const mid = [ox * len * 0.45, r.rise * 0.8, oz * len * 0.45]
      const ridge = [mid[0], mid[1] + 0.03, mid[2]]
      const l = [mid[0] + sx * r.w, mid[1], mid[2] + sz * r.w], rr = [mid[0] - sx * r.w, mid[1], mid[2] - sz * r.w]
      // Tint only toward the tip: green leaves with red-flushed points.
      b.v(0, 0.02, 0, base, 0); b.v(l[0], l[1], l[2], base, 0.1); b.v(ridge[0], ridge[1], ridge[2], keel, 0.1)
      b.v(0, 0.02, 0, base, 0); b.v(ridge[0], ridge[1], ridge[2], keel, 0.1); b.v(rr[0], rr[1], rr[2], base, 0.1)
      b.v(l[0], l[1], l[2], base, 0.1); b.v(p[0], p[1], p[2], tip, 0.2, 0.8); b.v(ridge[0], ridge[1], ridge[2], keel, 0.1)
      b.v(ridge[0], ridge[1], ridge[2], keel, 0.1); b.v(p[0], p[1], p[2], tip, 0.2, 0.8); b.v(rr[0], rr[1], rr[2], base, 0.1)
    }
  }
  return b.build()
}

/**
 * The alien bloom of the volcanic worlds: a dark stalk the colour of the soil, a small
 * glowing heart, and a crown of long arms that arch out and droop like a sea anemone's.
 * Each arm is folded along its spine so it has a lit and a shaded side, deep at the base,
 * the plant's colour along its length and lit from within only at the tip.
 */
export function anemone(): THREE.BufferGeometry {
  const b = new Builder(0.2)
  const soil = C(0x2a1a18)
  const deep = C(0x303030), body = C(0x8a8a8a), tip = C(0xe0e0e0)
  // A short, thick stalk: the crown sits low, so the plant reads as a bloom on the ground,
  // never as a little palm.
  const H = 0.22
  stem(b, [[0, 0, 0], [0.03, H * 0.5, 0.01], [-0.02, H, 0.03]], 0.055, 0.04, soil, soil, { earth: 0.75, s1: 0.6 })
  const hx = -0.02, hz = 0.03
  // The heart: a small glowing bud where the arms meet.
  for (const [wx, wz] of [[1, 0], [0, 1]]) {
    const w = 0.05
    b.tri([hx - wx * w, H - 0.02, hz - wz * w], [hx + wx * w, H - 0.02, hz + wz * w], [hx, H + 0.09, hz], [body, body, tip], [0.6, 0.6, 0.6], 1, [0.6, 0.6, 1])
  }
  const ARMS = 8
  const SEG = 4
  for (let k = 0; k < ARMS; k++) {
    const a = (k / ARMS) * Math.PI * 2 + 0.3 + 0.25 * r01(k, 17)
    const ox = Math.cos(a), oz = Math.sin(a), sx = -oz, sz = ox
    const len = 0.42 + 0.14 * r01(k, 23)
    const pts: number[][] = []
    for (let i = 0; i <= SEG; i++) {
      const t = i / SEG
      const r = len * (t * 0.9 + 0.1 * t * t)
      // Up a little, then curling down to rest near the ground.
      const y = Math.max(0.03, H + 0.14 * Math.sin(t * 2.6) - 0.3 * t * t)
      pts.push([hx + ox * r, y, hz + oz * r])
    }
    for (let i = 0; i < SEG; i++) {
      const t0 = i / SEG, t1 = (i + 1) / SEG
      const w0 = 0.09 * (1 - t0 * 0.8), w1 = 0.09 * (1 - t1 * 0.8)
      const p = pts[i], q = pts[i + 1]
      const c0 = t0 < 0.3 ? deep : body, c1 = t1 > 0.9 ? tip : body
      // Glow only in the last stretch of the arm.
      const g0 = t0 > 0.6 ? 0.6 : 0, g1 = t1 > 0.6 ? 1 : 0
      const s0 = 0.6 + 0.4 * t0, s1 = 0.6 + 0.4 * t1
      // Folded along the spine: the spine is raised, the edges hang below it.
      const k0 = 0.022 * (1 - t0), k1 = 0.022 * (1 - t1)
      const pl = [p[0] - sx * w0, p[1] - k0, p[2] - sz * w0], pr = [p[0] + sx * w0, p[1] - k0, p[2] + sz * w0]
      const ql = [q[0] - sx * w1, q[1] - k1, q[2] - sz * w1], qr = [q[0] + sx * w1, q[1] - k1, q[2] + sz * w1]
      b.tri(pl, p, ql, [c0, c0, c1], [s0, s0, s1], 1, [g0, g0, g1])
      b.tri(p, q, ql, [c0, c1, c1], [s0, s1, s1], 1, [g0, g1, g1])
      b.tri(p, pr, q, [c0, c0, c1], [s0, s0, s1], 1, [g0, g0, g1])
      b.tri(pr, qr, q, [c0, c1, c1], [s0, s1, s1], 1, [g0, g1, g1])
    }
  }
  return b.build()
}

/**
 * A clump of tapering tubes of different heights, like tube worms on a sea vent: soil
 * coloured along their length, the plant's colour toward the top, and a glowing rim.
 */
export function tubes(): THREE.BufferGeometry {
  const b = new Builder(0.25)
  const soil = C(0x2a1a18), lip = C(0xffffff)
  for (let k = 0; k < 6; k++) {
    const a = k * 2.4 + 0.5
    const r = 0.05 + 0.12 * r01(k, 29)
    const h = 0.26 + 0.6 * r01(k, 43)
    const x = Math.cos(a) * r, z = Math.sin(a) * r
    const lean = 0.2
    const tip = [x + Math.cos(a) * h * lean, h, z + Math.sin(a) * h * lean]
    const mid = [x + Math.cos(a) * h * lean * 0.45, h * 0.6, z + Math.sin(a) * h * lean * 0.45]
    stem(b, [[x, 0, z], mid, tip], 0.045, 0.03, soil, C(0x8a8a8a), { tint: 1, earth: 0.5 })
    // The mouth: a flared rim, lit from inside.
    const R = 0.05
    for (let i = 0; i < 4; i++) {
      const a0 = (i / 4) * Math.PI * 2 + 0.4, a1 = ((i + 1) / 4) * Math.PI * 2 + 0.4
      b.tri([tip[0], tip[1] - 0.02, tip[2]], [tip[0] + Math.cos(a0) * R, tip[1] + 0.02, tip[2] + Math.sin(a0) * R],
        [tip[0] + Math.cos(a1) * R, tip[1] + 0.02, tip[2] + Math.sin(a1) * R], [lip, lip, lip], [1, 1, 1], 1, [1, 0.8, 0.8])
    }
  }
  return b.build()
}

/**
 * Reeds: a stand of tall, narrow, bending leaves with a few seed spikes among them, like
 * bulrushes at the edge of a marsh. Leaves take the plant's tint.
 */
export function reeds(): THREE.BufferGeometry {
  const b = new Builder(0.25)
  const root = C(0x2a3014), tip = C(0x8a9a4a), spike = C(0x4a2e18)
  for (let i = 0; i < 7; i++) {
    const a = i * 2.4 + 0.2
    const ox = Math.cos(a), oz = Math.sin(a)
    const h = 0.9 + 0.5 * r01(i, 37)
    const out = 0.03 + 0.08 * r01(i, 13)
    const lean = 0.1 + 0.18 * r01(i, 59)
    const p0 = [ox * out, 0, oz * out]
    const p1 = [ox * (out + h * lean * 0.3), h * 0.55, oz * (out + h * lean * 0.3)]
    const p2 = [ox * (out + h * lean), h, oz * (out + h * lean)]
    ribbon(b, p0, p1, 0.022, 0.016, root, root.clone().lerp(tip, 0.6), 0, 0.5, { tint: 1 })
    ribbon(b, p1, p2, 0.016, 0.002, root.clone().lerp(tip, 0.6), tip, 0.5, 1, { tint: 1 })
  }
  // Three seed spikes standing straight among the leaves.
  for (let i = 0; i < 3; i++) {
    const a = i * 2.1 + 1
    const x = Math.cos(a) * 0.06, z = Math.sin(a) * 0.06
    const h = 1.1 + 0.25 * r01(i, 17)
    stem(b, [[x, 0, z], [x + 0.02, h - 0.2, z]], 0.006, 0.005, root, root, { s1: 0.8 })
    stem(b, [[x + 0.02, h - 0.2, z], [x + 0.025, h, z]], 0.022, 0.018, spike, spike, { s0: 0.8, s1: 0.9 })
  }
  return b.build()
}

/** Where a reed's own colour starts (m): at its foot. Plants are sunk 2 cm (terrain.vegSeat), so nothing hovers. */
const REED_FOOT = 0.004

/**
 * A reed bed's tussock (#919): three loose tufts that run into one another, each leaf from its own
 * place in the mud and leaning outward, of every height from under half to full, with a seed head
 * standing in each. (Sprung from one point, seven leaves read as a single vase of blades.)
 * About one leaf in four is last year's, pale straw, and half of those are bent over. `far` is the
 * cheaper shape for the distance: fewer, wider leaves. Leaves take the plant's tint.
 *
 * Other plants fade from the ground's colour at the root. A reed stands in wet mud, and the colour
 * the cover reads for the ground there is the mud's before it is wetted (material.ts, `shoreWet`),
 * so a faded root came out paler than the mud round it. A reed is its own dark colour to the foot.
 */
export function reedBed(far = false): THREE.BufferGeometry {
  const b = new Builder(REED_FOOT)
  // The foot is muddy, not black: a rough surface still gives back a little white of a headlight at a
  // grazing angle, and on a black foot that white was all there was to see.
  const foot = C(0x4a4028), mid = C(0x3e4a1c), tip = C(0x857f42), head = C(0x33261a)
  // Last year's leaves keep their own colour whatever the plant's tint.
  const dead = C(0x7d6c48), deadTip = C(0xab9a70)
  const leaves = far ? 3 : 7, w = far ? 0.031 : 0.0165
  for (let t = 0; t < 3; t++) {
    const at = t * 2.1 + 0.4, out = 0.13 + 0.14 * r01(t + 1, 41)
    const tx = Math.cos(at) * out, tz = Math.sin(at) * out
    b.blade(tx, tz)
    for (let i = 0; i < leaves; i++) {
      const k = t * 7 + i, a = k * 2.4 + 0.3
      const ox = Math.cos(a), oz = Math.sin(a)
      // The first leaf stands full height, so both shapes are as tall as the plant is planted.
      const h = k === 0 ? 1 : 0.42 + 0.55 * r01(k, 37)
      const straw = k % 4 === 3, bent = straw && k % 8 === 3
      const lean = k === 0 ? 0.06 : 0.1 + 0.3 * r01(k, 59)
      const knee = bent ? 0.6 : 0.4
      const from = 0.03 + 0.12 * r01(k + 1, 73)
      const p0 = [tx + ox * from, REED_FOOT, tz + oz * from]
      const p1 = [p0[0] + ox * h * lean * knee * 0.6, h * knee, p0[2] + oz * h * lean * knee * 0.6]
      const p2 = bent ? [p1[0] + ox * h * 0.3, h * 0.42, p1[2] + oz * h * 0.3] : [p0[0] + ox * h * lean, h, p0[2] + oz * h * lean]
      const c1 = straw ? dead : mid, c2 = straw ? deadTip : tip, tint = straw ? 0 : 1
      ribbon(b, p0, p1, w * 0.6, w, foot, c1, 0, 0.45, { tint })
      const wx = -oz * w, wz = ox * w
      b.tri([p1[0] - wx, p1[1], p1[2] - wz], [p1[0] + wx, p1[1], p1[2] + wz], p2, [c1, c1, c2], [0.45, 0.45, 1], tint)
    }
    if (far && t === 2) continue
    // A stalk seen flat, with a seed head that has volume from every side.
    const h = 0.8 + 0.17 * r01(t + 1, 31), sway = h - 0.16
    ribbon(b, [tx, REED_FOOT, tz], [tx + 0.02, sway, tz], w * 0.5, w * 0.45, foot, mid, 0, 0.8)
    if (far) ribbon(b, [tx + 0.02, sway, tz], [tx + 0.024, h, tz], w * 0.55, w * 0.4, head, head, 0.8, 0.95)
    else stem(b, [[tx + 0.02, sway, tz], [tx + 0.024, h, tz]], w * 0.95, w * 0.6, head, head, { s0: 0.8, s1: 0.95 })
  }
  return b.build()
}

/** A point `out` metres from a plant's middle along the unit direction (ox, oz), `side` metres across it, at height `y`. */
const along = (ox: number, oz: number, out: number, y: number, side = 0): number[] => [ox * out - oz * side, y, oz * out + ox * side]

/**
 * A leaf that starts at a point, is widest partway along and ends at a point, bent at every
 * place in `spine` (each [metres out, height, half width]): two triangles for the first bend
 * and two more for each one after. `c` and `s` give the colour and sway at the foot, at each
 * bend and at the tip.
 */
function archedLeaf(b: Builder, ox: number, oz: number, foot: number[], spine: number[][], tip: number[],
  c: THREE.Color[], s: number[], tint: number, glow: readonly number[] = ZERO_GLOW): void {
  let l = along(ox, oz, spine[0][0], spine[0][1], -spine[0][2]), r = along(ox, oz, spine[0][0], spine[0][1], spine[0][2])
  b.tri(foot, l, r, [c[0], c[1], c[1]], [s[0], s[1], s[1]], tint, glow)
  for (let i = 1; i < spine.length; i++) {
    const nl = along(ox, oz, spine[i][0], spine[i][1], -spine[i][2]), nr = along(ox, oz, spine[i][0], spine[i][1], spine[i][2])
    b.tri(l, r, nr, [c[i], c[i], c[i + 1]], [s[i], s[i], s[i + 1]], tint, glow)
    b.tri(l, nr, nl, [c[i], c[i + 1], c[i + 1]], [s[i], s[i + 1], s[i + 1]], tint, glow)
    l = nl; r = nr
  }
  const n = spine.length
  b.tri(l, r, tip, [c[n], c[n], c[n + 1]], [s[n], s[n], s[n + 1]], tint, glow)
}

/** Leaves of a near plant that are drawn only close up: they shrink away before the far shape takes over (groundcover.ts, `detailEnd`). */
const CLOSE_LEAF = [-1, -1, -1] as const

/** How many leaves a tussock has close up, and at a distance. */
export const TUSSOCK = { leaves: 24, long: 7, skirt: 6, farLeaves: 6 } as const
/** How tall a tussock's tallest leaf stands before its plant is scaled (m): the same in both shapes. */
const TUSSOCK_TOP = 0.46

/**
 * A sedge tussock (#919): what sedge is on open mud. A low mound of old roots; a skirt of
 * last year's leaves, straw coloured, lying out from it over the mud; and from its crown a fountain
 * of narrow leaves that rise and arch over, the inner ones tall and nearly upright, the outer ones
 * swept out and drooping. Leaves run from dark olive at the crown to olive and to straw at the tip;
 * about one in six is dead, straw its whole length.
 *
 * Every leaf keeps its own colour to its foot (see `reedBed`), and the mound's rim is under the
 * ground, so nothing stands on air: the leaves end in the mound and the mound in the mud. A leaf starts
 * at a point, and a point is less than a pixel wide on a phone a few metres off, where whole tufts
 * hung over their mounds: so the point is buried, and a leaf leaves the mound half as wide as it gets. The mound
 * is the ground's own colour at its rim and darkens softly to its crown under the leaves: dark all
 * over, it read as a hole in the crust. The far shape keeps the mound, the height and the spread in
 * a tenth of the triangles.
 */
export function mireTussock(far = false): THREE.BufferGeometry {
  const b = new Builder(0)
  /** The buried point of a leaf that leaves the mound `out` from its middle at height `y` and bends first at `to`. */
  const buried = (ox: number, oz: number, out: number, y: number, to: number[]) => along(ox, oz, out * 2 - to[0], Math.min(0.03, y * 2 - to[1]))
  const thatch = C(0x3a2f1e), crown = C(0x262410)
  const olive = C(0x47501f), sage = C(0x66662f), straw = C(0x8c8050)
  const dead = C(0x77684a), deadTip = C(0xa3936a), lain = C(0x554a33), lainTip = C(0x857755)
  // The mound: sunk rim, shoulder, crown. It takes no tint. The last number of each `b.v` is the share of the ground's colour it keeps.
  const R = 0.15, shoulder = 0.08, top = 0.08, sides = 5
  const rim = (i: number) => { const a = i / sides * Math.PI * 2 + 0.3; return along(Math.cos(a), Math.sin(a), R * (0.9 + 0.2 * r01(i % sides + 1, 43)), -0.035) }
  const mid = (i: number) => { const a = (i + 0.5) / sides * Math.PI * 2 + 0.3; return along(Math.cos(a), Math.sin(a), shoulder * (0.85 + 0.3 * r01(i % sides + 1, 61)), 0.05) }
  b.blade(0, 0)
  const seat = (q: number[], c: THREE.Color, ground: number) => b.v(q[0], q[1], q[2], c, 0, 0, 0, ground)
  const peak = [0, top, 0]
  for (let i = 0; i < sides; i++) {
    if (far) { seat(rim(i), thatch, 1); seat(rim(i + 1), thatch, 1); seat(peak, thatch, 0.35); continue }
    seat(rim(i), thatch, 1); seat(rim(i + 1), thatch, 1); seat(mid(i), thatch, 0.5)
    seat(mid(i), thatch, 0.5); seat(rim(i + 1), thatch, 1); seat(mid(i + 1), thatch, 0.5)
    seat(mid(i), thatch, 0.5); seat(mid(i + 1), thatch, 0.5); seat(peak, crown, 0.15)
  }
  if (far) {
    // Six broad leaves: four green ones that keep the full shape's height and spread, two of straw low at the sides.
    for (let i = 0; i < TUSSOCK.farLeaves; i++) {
      const a = i * 2.39996 + 0.5, ox = Math.cos(a), oz = Math.sin(a), old = i >= 4
      const h = old ? 0.13 : i === 0 ? TUSSOCK_TOP : 0.3 + 0.12 * r01(i + 1, 37), reach = old ? 0.3 : 0.1 + 0.2 * r01(i + 2, 53)
      b.blade(ox * reach * 0.5, oz * reach * 0.5)
      const w = old ? 0.034 : 0.034
      b.tri(along(ox, oz, 0.03, 0.06, -w), along(ox, oz, 0.03, 0.06, w), along(ox, oz, reach, old ? 0.02 : h),
        old ? [thatch, thatch, deadTip] : [crown, crown, i % 2 ? straw : sage], [0, 0, old ? 0.15 : 1], old ? 0 : 1)
    }
    return b.build()
  }
  // Last year's leaves: out from under the crown, over the shoulder and down onto the mud.
  for (let i = 0; i < TUSSOCK.skirt; i++) {
    const a = i / TUSSOCK.skirt * Math.PI * 2 + 0.9 + 0.5 * r01(i + 1, 47), ox = Math.cos(a), oz = Math.sin(a)
    const reach = 0.2 + 0.13 * r01(i + 2, 31), w = 0.011 + 0.005 * r01(i + 3, 59)
    b.blade(ox * reach * 0.6, oz * reach * 0.6)
    const over = [reach * 0.5, 0.07 + 0.03 * r01(i + 4, 71), w]
    archedLeaf(b, ox, oz, buried(ox, oz, 0.04, 0.074, over), [over], along(ox, oz, reach, 0.004),
      [thatch, lain, lainTip], [0, 0.1, 0.12], 0, i % 2 ? CLOSE_LEAF : ZERO_GLOW)
  }
  // This year's: a spiral, so no two leave the crown the same way.
  for (let i = 0; i < TUSSOCK.leaves; i++) {
    const a = i * 2.39996 + 0.4 * r01(i + 1, 37), ox = Math.cos(a), oz = Math.sin(a)
    // 1 at the heart of the tussock, 0 at its edge.
    const inner = i === 0 ? 1 : r01(i + 2, 53)
    const h = i === 0 ? TUSSOCK_TOP : 0.2 + 0.2 * inner + 0.04 * r01(i + 3, 29)
    const reach = 0.1 + 0.26 * (1 - inner) + 0.05 * r01(i + 4, 71)
    const droop = h * (0.9 - 0.5 * (1 - inner) - 0.12 * r01(i + 5, 43))
    const w = 0.0118 + 0.0045 * r01(i + 6, 61)
    const old = i % 6 === 5
    const body = old ? dead : olive, end = old ? deadTip : i % 3 === 1 ? straw : sage, low = old ? thatch : crown
    const rise = i < TUSSOCK.long ? [reach * 0.24, 0.07 + (h - 0.07) * 0.66, w] : [reach * 0.45, h, w]
    const foot = buried(ox, oz, 0.025 + 0.03 * (1 - inner), 0.07, rise)
    b.blade(ox * reach * 0.5, oz * reach * 0.5)
    if (i < TUSSOCK.long) {
      // Up, over the top of its arch, and down.
      archedLeaf(b, ox, oz, foot, [rise, [reach * 0.6, h, w * 0.8]], along(ox, oz, reach, droop),
        [low, body, body.clone().lerp(end, 0.45), end], [0, 0.35, 0.75, 1], old ? 0 : 1)
    } else {
      archedLeaf(b, ox, oz, foot, [rise], along(ox, oz, reach, droop),
        [low, body, end], [0, 0.55, 1], old ? 0 : 1, CLOSE_LEAF)
    }
  }
  return b.build()
}
/**
 * The Mire's small sedge (#919): nine narrow leaves from one dark foot, olive to straw, in place of
 * the shipped tuft's six broad ones while the wetland look is on. The same height and the same
 * triangles as that tuft, near and far. It fades from the ground's colour over its first three
 * centimetres only, so on bare ground it has a foot and does not read as loose chips.
 */
export function mireSedge(far = false): THREE.BufferGeometry {
  const b = new Builder(0.03)
  const foot = C(0x1f1c0e), olive = C(0x47501f), sage = C(0x69682f), straw = C(0x8c8050), dead = C(0x7a6b4b)
  const leaves = far ? 3 : 9, H = 0.36
  for (let i = 0; i < leaves; i++) {
    const k = far ? i * 3 : i
    const a = k * 2.39996 + 0.3, ox = Math.cos(a), oz = Math.sin(a)
    const inner = k === 0 ? 1 : r01(k + 1, 53)
    const h = H * (k === 0 ? 1 : 0.5 + 0.45 * inner), reach = 0.05 + 0.15 * (1 - inner) + 0.04 * r01(k + 2, 37)
    const old = k % 5 === 4, end = old ? dead : k % 2 ? straw : sage, body = old ? dead : olive
    const seat = 0.012 + 0.03 * r01(k + 3, 71)
    b.blade(ox * reach * 0.5, oz * reach * 0.5)
    if (far) {
      b.tri(along(ox, oz, seat, -0.02, -0.03), along(ox, oz, seat, -0.02, 0.03), along(ox, oz, seat + reach, h), [foot, foot, end], [0, 0, 1], old ? 0 : 1)
      continue
    }
    archedLeaf(b, ox, oz, along(ox, oz, seat, -0.02), [[seat + reach * 0.42, h * 0.62, 0.0105]], along(ox, oz, seat + reach, h),
      [foot, body, end], [0, 0.5, 1], old ? 0 : 1)
  }
  return b.build()
}

/**
 * Glowcaps: a cluster of short soil-coloured stalks, each topped with a flat cap that is lit
 * from beneath in the plant's colour. Faint by day, the swamp's lanterns at night.
 */
export function glowcaps(): THREE.BufferGeometry {
  const b = new Builder(0.06)
  const soil = C(0x2a2418), cap = C(0xffffff), rim = C(0xb0b0b0)
  for (let i = 0; i < 6; i++) {
    const a = i * 2.4 + 0.3, r = 0.04 + 0.12 * r01(i, 29)
    const x = Math.cos(a) * r, z = Math.sin(a) * r
    const h = 0.07 + 0.16 * r01(i, 41)
    stem(b, [[x, 0, z], [x + 0.01, h, z]], 0.008, 0.006, soil, soil, { earth: 0.6, s1: 0.3 })
    const R = 0.03 + 0.03 * r01(i, 7)
    for (let k = 0; k < 5; k++) {
      const a0 = (k / 5) * Math.PI * 2, a1 = ((k + 1) / 5) * Math.PI * 2
      b.tri([x + 0.01, h + 0.012, z], [x + 0.01 + Math.cos(a0) * R, h - 0.006, z + Math.sin(a0) * R],
        [x + 0.01 + Math.cos(a1) * R, h - 0.006, z + Math.sin(a1) * R], [cap, rim, rim], [0.3, 0.3, 0.3], 1, [1, 0.7, 0.7])
    }
  }
  return b.build()
}

// ---------------------------------------------------------------------------------------
// What grows where
// ---------------------------------------------------------------------------------------

export const unit = (h: number, shift: number) => ((h >>> shift) & 1023) / 1023

export function smooth(a: number, b: number, x: number): number {
  const t = (x - a) / (b - a)
  if (t <= 0) return 0
  if (t >= 1) return 1
  return t * t * (3 - 2 * t)
}

const tintColour = new THREE.Color()
const tintCache = new Map<number, readonly [number, number, number]>()
let wildflowerWeights = new Float64Array(16)

/**
 * Sets the plant's tint to `hex`, its brightness varied by up to `vary` either way. The
 * tint is converted to linear light like every other colour the renderer sees: raw sRGB
 * numbers here would come out bleached, oranges as peach and violets as lilac.
 */
export function setTint(out: Plant, hex: number, vary: number, h: number): void {
  let rgb = tintCache.get(hex)
  if (!rgb) {
    tintColour.setHex(hex)
    rgb = [tintColour.r, tintColour.g, tintColour.b]
    tintCache.set(hex, rgb)
  }
  const k = 1 - vary / 2 + vary * unit(h, 12)
  out.r = rgb[0] * k
  out.g = rgb[1] * k
  out.b = rgb[2] * k
}

/**
 * Grass grows in clumps: dense at a clump's centre, thinning to bare gaps between clumps.
 * Blades in a clump share a height and a shade and lean out from its centre. Returns the
 * clump's height factor, or 0 where this cell falls in a gap.
 */
function clumped(c: Ground, h: number, out: Plant, gap: number): number {
  const d = c.clumpD
  const roll = unit(h, 22)
  if (d >= gap) {
    if (roll > 0) return 0
  } else if (d > gap * 0.35 && roll > smooth(gap, gap * 0.35, d)) {
    return 0
  }
  const lean = 0.22 * smooth(0.1, gap * 0.8, d)
  out.lx = c.outX * lean
  out.lz = c.outZ * lean
  // Taller at the clump's heart, shorter at its rim.
  return (0.7 + 0.6 * c.clump) * (1 - 0.35 * smooth(0, gap, d))
}

/** One kind of wildflower in a meadow: its shape, the colours it comes in, and how well it likes a spot. */
export interface FlowerKind {
  name: string
  shape: PlantShape
  palette: number[]
  /** How strongly this kind competes for a cell, given the ground there. */
  weight(c: Ground): number
}

/**
 * Wildflowers, several kinds on one grid (issue 313). The owner on 5 December 2026: "the
 * flowers are much too regular. If you are going to have flowers, you should have multiple
 * varieties of flowers and vary them more."
 *
 * Where they grow is three scales of gathering multiplied together, so nothing is evenly
 * peppered:
 *  - meadows: some stretches of a world are flowery and some are nearly plain grass (`patch`);
 *  - pockets: within a flowery stretch, flowers stand in pockets several metres across with
 *    open grass between them (`pocket`);
 *  - bouquets: within a pocket they gather round about seven grass clumps in ten, thickest at the
 *    clump's heart, a few metres across (`clumpD`).
 * A rare stray stands alone in the open grass.
 *
 * Which kind grows: every kind competes by its `weight` for the ground, and one kind leads
 * each contour band of the patch noise, so neighbouring drifts are led by different flowers.
 * A bouquet is one kind and close to one colour; about one plant in six is a stray of any
 * kind and colour. Each plant has its own height, lean and brightness.
 *
 * `thin` scales the whole layer at this cell, 0..1 (the tree line, the salt shore).
 */
export function growWildflowers(c: Ground, h: number, out: Plant, kinds: readonly FlowerKind[], thin: number): void {
  if (!(thin > 0)) return
  const roll = unit(h, 22)
  if (roll > thin * 0.956) return
  const pocket = c.pocket <= 0.49 ? 0 : smooth(0.49, 0.57, c.pocket)
  if (pocket <= 0) {
    if (roll > thin * 0.006) return
  } else {
    if (roll > thin * (0.006 + 0.95 * pocket)) return
    const meadow = 0.45 + 0.55 * smooth(0.3, 0.55, c.patch)
    // A second hash of the clump, apart from the one the grass takes its height from.
    const k2 = (c.clump * 13.37) % 1
    const bouquet = k2 < 0.7 ? smooth(2.6, 0.6, c.clumpD) : 0.2
    if (roll > thin * (0.006 + 0.95 * meadow * pocket * bouquet)) return
  }
  const len = kinds.length
  const band = Math.floor(c.patch * 14)
  const lead = (band * 7 + 3) % len
  const weights = len <= wildflowerWeights.length ? wildflowerWeights : (wildflowerWeights = new Float64Array(len))
  let total = 0
  for (let i = 0; i < len; i++) {
    const w = kinds[i].weight(c) * (i === lead ? 3.5 : 1)
    weights[i] = w
    total += w
  }
  const stray = unit(h, 4) < 0.17
  let u = (stray ? unit(h, 14) : (c.clump * 5.71 + 0.31) % 1) * total
  let pick = len - 1
  for (let i = 0; i < len; i++) {
    u -= weights[i]
    if (u <= 0) { pick = i; break }
  }
  out.shape = pick
  // Height: each plant its own, taller in the bouquets of tall clumps.
  out.scale = (0.7 + 0.85 * unit(h, 2)) * (0.85 + 0.3 * c.clump)
  // Lean: every plant its own way, and outward from the clump it grows round, toward the light.
  const a = unit(h, 8) * Math.PI * 2, m = 0.04 + 0.2 * unit(h, 17)
  const outward = 0.14 * smooth(0.3, 1.6, c.clumpD)
  out.lx = Math.cos(a) * m + c.outX * outward
  out.lz = Math.sin(a) * m + c.outZ * outward
  const palette = kinds[pick].palette
  const shade = stray ? (h >>> 6) % palette.length : (band * 3 + Math.floor(((c.clump * 29.3) % 1) * 2.2)) % palette.length
  setTint(out, palette[shade], 0.22, h)
}

/** A layer of wildflowers on the flowers' grid. `thin` is the layer's share at a cell, 0..1. */
function wildflowerLayer(kinds: FlowerKind[], thin: (c: Ground) => number, maxHeight?: number): LayerSpec {
  const shapes = kinds.map((k) => k.shape)
  return {
    // No kind fills more than three cells in ten of the grid: a pocket is a share of the
    // ground and every kind a share of the pocket (tests/world/wildflowers.test.ts).
    n: 80, spacing: 1.6, geometry: shapes[0].geometry, far: shapes[0].far, shapes, share: 0.3, pockets: true,
    maxRoll22: 0.956, maxHeight,
    grow(c, h, out) { growWildflowers(c, h, out, kinds, thin(c)) },
  }
}

/** The wildflowers of a world by its look, for tests and reports; none where the look has no meadow. */
export function wildflowerKinds(look: number, treeLine = 100): FlowerKind[] {
  return look === 2 ? alpineWildflowers(treeLine) : look === 3 ? isleWildflowers() : []
}

/** Alpine meadow flowers: whites and butter yellows, violets, blues and a little pink. */
function alpineWildflowers(treeLine: number): FlowerKind[] {
  const stemCol = 0x3a6a26
  return [
    {
      // Daisies, commonest on the short dry turf.
      name: 'daisy tuft', shape: withFar((far) => flowerTuft(0.46, 4, 9, 0.13, stemCol, 0xf0b828, far)),
      palette: [0xffffff, 0xfff4dc, 0xffffff, 0xf2a6c8, 0xc9a2e8],
      weight: (c) => 0.9 + 0.6 * (1 - c.region),
    },
    {
      // Buttercups: small glossy cups, where the grass is lush and by the water.
      name: 'buttercup', shape: withFar((far) => flowerTuft(0.36, 3, 5, 0.09, stemCol, 0xe89a10, far, { head: { cup: 2.1, fill: 1.04, broad: 0.62 }, turn: 1.7 })),
      palette: [0xffd21e, 0xffb81e, 0xfff06a, 0xff8a3a],
      weight: (c) => 0.35 + 1.4 * Math.max(c.flow, smooth(0.5, 0.75, c.region)),
    },
    {
      // Bellflowers, more of them toward the heights.
      name: 'bellflower', shape: withFar((far) => bellflower(0.44, 0x35662a, far)),
      palette: [0x5a6cf0, 0x7a52e0, 0x9a8cf8, 0x3a8ae0, 0xe8e4ff],
      weight: (c) => 0.3 + 1.6 * smooth(treeLine * 0.3, treeLine * 0.8, c.y) + 0.5 * smooth(0.55, 0.3, c.patch),
    },
    {
      // Umbels standing in the taller grass.
      name: 'umbel', shape: withFar((far) => umbel(0.5, 7, 0x4a7430, far)),
      palette: [0xffffff, 0xfff4dc, 0xf6c6dc, 0xf4e27a],
      weight: (c) => 0.4 + 1.2 * smooth(0.4, 0.7, c.region) * smooth(0.35, 0.6, c.patch),
    },
    {
      // Speedwell spires in the richest patches.
      name: 'speedwell', shape: withFar((far) => spire(0.54, 12, 0x35662a, far)),
      palette: [0x4a5cf0, 0x9a3ad0, 0xd8409a, 0x3a9ae8, 0xf06a9a],
      weight: (c) => 0.3 + 1.3 * smooth(0.55, 0.8, c.patch),
    },
  ]
}

/** Island flowers: frangipani, hibiscus, ixora and shore bells, in coral, white, gold and pink. */
function isleWildflowers(): FlowerKind[] {
  const stemCol = 0x2e6a1c
  return [
    {
      name: 'frangipani', shape: withFar((far) => flowerTuft(0.36, 3, 5, 0.12, stemCol, 0xffd23a, far, { head: { cup: 1.3, fill: 1, broad: 0.62 }, turn: 1.1 })),
      palette: [0xffffff, 0xfff0a0, 0xffffff, 0xff9ab0],
      weight: () => 1,
    },
    {
      // Hibiscus: two big deep cups, inland where the turf is lush.
      name: 'hibiscus', shape: withFar((far) => flowerTuft(0.4, 2, 5, 0.15, stemCol, 0xffe27a, far, { head: { cup: 2.3, fill: 1.08, broad: 0.7 }, turn: 2.6 })),
      palette: [0xff5a4a, 0xff3a7a, 0xffb02a, 0xff7a5a],
      weight: (c) => 0.5 + 1.2 * smooth(0.4, 0.7, c.region),
    },
    {
      // Ixora: tight domes of small stars.
      name: 'ixora', shape: withFar((far) => umbel(0.38, 7, stemCol, far, 0.34)),
      palette: [0xff4a3a, 0xffd23a, 0xffffff, 0xff7a2a],
      weight: (c) => 0.5 + smooth(0.5, 0.75, c.patch),
    },
    {
      // Shore bells, toward the sea.
      name: 'shore bell', shape: withFar((far) => bellflower(0.36, stemCol, far)),
      palette: [0xb060e0, 0xff8ad0, 0xffffff, 0x8a7af0],
      weight: (c) => 0.4 + 1.2 * c.flow,
    },
  ]
}

// One hue family per world, drawn from its ground.
// Alpine: whites, butter yellow and violet from the meadow's own painted drifts, and blue.
const ALPINE_DAISIES = [0xffffff, 0xfff4dc, 0xffd23a, 0xb06ad0, 0xffffff]
const ALPINE_CUSHIONS = [0xd86ab8, 0xb06ad0, 0xffffff, 0xe890c8]
const LUPINS = [0x4a5cf0, 0x7a52e0, 0x5a7cf8, 0x9a5ae0]
// Desert: sunset colours from the sand and sandstone.
const DESERT_BLOOMS = [0xff8a2a, 0xff5a4a, 0xffd04a, 0xf06a8a]
// Volcanic: ember orange, deep red and magenta. CYAN is the one cold accent, about one
// plant in twenty.
const EMBERS = [0xf05a14, 0xc41c12, 0xb8185c, 0xe03a16, 0x9c1048]
const CYAN = 0x26e8ff

/** Uneven arching blades emerge from the same bunch, with older blades in the skirt. */
export function sierraTurf(far = false): THREE.BufferGeometry {
  const b = new Builder(0.065)
  const root = C(0x344330), blade = C(0x637655), tipGreen = C(0x86946c), straw = C(0xa69a73)
  // Two dominant arches, their shorter offsets, and a pair of spent blades.
  const blades = [
    [-0.042, 0.014, -1.18, 0.31, 0.30, 0.039], [0.071, -0.026, 0.89, 0.27, 0.27, 0.043],
    [-0.027, -0.008, -0.39, 0.24, 0.29, 0.034], [0.047, -0.051, 1.84, 0.19, 0.24, 0.028],
    [-0.051, -0.015, 2.67, 0.15, 0.27, 0.023], [0.019, 0.047, -2.02, 0.11, 0.31, 0.021],
  ] as const
  for (let i = 0; i < (far ? 2 : blades.length); i++) {
    const [cx, cz, angle, height, reach, width] = blades[i]
    const x = Math.cos(angle), z = Math.sin(angle)
    const point = (d: number, y: number, side: number) => [cx + x * d - z * side, y, cz + z * d + x * side]
    const l0 = point(0, -0.043, -width * 0.37), r0 = point(0, -0.043, width * 0.43)
    const curl = i % 2 ? -0.029 : 0.038
    const tip = point(reach, height * (i < 2 ? 0.71 : 0.61), curl)
    const fresh = blade.clone().lerp(tipGreen, 0.43 + 0.42 * r01(i + 1, 37))
    const top = fresh.lerp(straw, i >= 4 ? 0.84 : i === 1 ? 0.39 : 0.10)
    if (far) {
      const shoulder = point(reach * 0.49, height, width * 1.15 + curl * 0.4)
      b.tri(l0, r0, shoulder, [root, root, blade], [0, 0, 0.58], 1)
      b.tri(l0, shoulder, tip, [root, blade, top], [0, 0.58, 1], 1)
    } else if (i >= 4) {
      b.tri(l0, r0, tip, [root, root, top], [0, 0, 0.74], 1)
    } else {
      const left = point(reach * 0.29, height * 0.79, -width)
      const right = point(reach * 0.35, height * 0.81, width * 0.87)
      b.tri(l0, r0, right, [root, root, blade], [0, 0, 0.39], 1)
      b.tri(l0, right, left, [root, blade, blade], [0, 0.39, 0.39], 1)
      if (i < 2) {
        const shoulderL = point(reach * 0.64, height, curl * 0.53 - width * 0.52)
        const shoulderR = point(reach * 0.68, height * 0.94, curl * 0.62 + width * 0.40)
        b.tri(left, right, shoulderR, [blade, blade, top], [0.39, 0.39, 0.76], 1)
        b.tri(left, shoulderR, shoulderL, [blade, top, blade], [0.39, 0.76, 0.76], 1)
        b.tri(shoulderL, shoulderR, tip, [blade, top, top], [0.76, 0.76, 1], 1)
      } else b.tri(left, right, tip, [blade, blade, top], [0.39, 0.39, 1], 1)
    }
  }
  return b.build()
}

/** Rounded lower leaves and smaller rising shoots share a dark, woody seat. */
export function sierraBankScrub(far = false): THREE.BufferGeometry {
  const b = new Builder(0.065)
  const base = C(0x374733), leaf = C(0x63775a), sun = C(0x8e9b75)
  const bark = C(0x605642), litter = C(0x827356)
  for (let shoot = 0; shoot < 3; shoot++) {
    const heading = [0.26, 1.84, 4.24][shoot]
    const ox = Math.cos(heading), oz = Math.sin(heading)
    const h = [0.37, 0.28, 0.32][shoot], spread = [0.16, 0.23, 0.20][shoot]
    const onStem = (t: number) => [ox * (0.026 + spread * t), -0.052 + (h + 0.052) * t, oz * (0.026 + spread * t)]
    const seat = onStem(0), crown = onStem(1)
    if (far) {
      b.tri([seat[0] - oz * 0.012, seat[1], seat[2] + ox * 0.012], [seat[0] + oz * 0.012, seat[1], seat[2] - ox * 0.012],
        crown, [bark, bark, base], [0, 0, 0.34])
    } else ribbon(b, seat, crown, 0.016, 0.004, bark, base, 0, 0.34)
    for (let i = 0; i < 2; i++) {
      const a = heading + (i === 0 ? -1.12 : 0.74) + (r01(shoot * 3 + i, 43) - 0.5) * 0.52
      const x = Math.cos(a), z = Math.sin(a)
      const from = onStem(i === 0 ? 0.45 + 0.07 * shoot : 0.80 - 0.04 * shoot)
      const length = 0.23 + 0.10 * r01(shoot * 2 + i + 1, 31)
      const span = (shoot === 0 ? 0.064 : 0.101) * (i === 0 ? 1 : 0.78)
      const p = (d: number, up: number, side: number) => [from[0] + x * d - z * side, from[1] + up, from[2] + z * d + x * side]
      const tip = p(length, i === 0 ? -0.038 : 0.051, 0.017 * (shoot - 1))
      const left = p(length * 0.51, 0.026, -span), right = p(length * 0.67, 0.018, span * 0.90)
      const tint = leaf.clone().lerp(sun, 0.16 + 0.25 * i + 0.31 * r01(shoot + 1, 39))
      if (far) {
        b.tri(from, i === 0 ? left : right, tip, [base, leaf, tint], [0.15, 0.26, 0.43], 1)
      } else {
        const fold = p(length * 0.30, 0.052, span * 0.59)
        b.tri(from, left, fold, [base, leaf, tint], [0.15, 0.26, 0.22], 1)
        b.tri(left, tip, fold, [leaf, tint, tint], [0.26, 0.43, 0.22], 1)
        b.tri(fold, tip, right, [tint, tint, leaf], [0.22, 0.43, 0.33], 1)
      }
    }
    for (let i = 0; i < (far ? 1 : 2); i++) {
      const a = heading + (i ? 0.99 : -0.42), x = Math.cos(a), z = Math.sin(a)
      const from = onStem(0.19 + 0.10 * i), d = 0.20 + 0.037 * shoot
      b.tri(from, [from[0] + x * d * 0.61 - z * 0.043, from[1] + 0.013, from[2] + z * d * 0.61 + x * 0.043],
        [from[0] + x * d, from[1] + 0.038, from[2] + z * d], [bark, litter, i ? leaf : litter], [0, 0.10, 0.14], 1)
    }
  }
  return b.build()
}

/** Low sedge seed heads with staggered spikelets and a few broad basal leaves. */
export function sierraBankSeedHeads(far = false): THREE.BufferGeometry {
  const b = new Builder(0.065)
  const root = C(0x444838), green = C(0x6f7c58), seed = C(0x9c875c), pale = C(0xb8ab7e)
  for (let i = 0; i < 3; i++) {
    const a = [0.41, 1.46, 4.15][i], x = Math.cos(a), z = Math.sin(a)
    const h = [0.43, 0.31, 0.37][i]
    const seat = [x * 0.021, -0.04, z * 0.021], head = [x * (0.091 + 0.018 * i), h, z * (0.091 + 0.018 * i)]
    const end = [head[0] + x * 0.043, h + 0.095, head[2] + z * 0.043]
    if (far) ribbon(b, seat, head, 0.013, 0.006, root, green, 0, 0.71)
    else {
      stem(b, [seat, head], 0.012, 0.004, root, green, { s1: 0.71 })
      ribbon(b, head, end, 0.009, 0.003, seed, pale, 0.71, 1, { tint: 1 })
      // Two thin basal blades in place of one broad leaf (#762: no large flat polygons up close).
      for (const side of [-1, 1]) {
        const bx = x * 0.16 - z * 0.05 * side, bz = z * 0.16 + x * 0.05 * side
        b.tri([seat[0] - z * 0.006, seat[1], seat[2] + x * 0.006], [seat[0] + z * 0.006, seat[1], seat[2] - x * 0.006],
          [bx, h * (0.42 + 0.06 * side), bz], [root, root, green], [0, 0, 0.3], 1)
      }
    }
    const count = far ? 2 : 5
    for (let j = 0; j < count; j++) {
      const t = (j + 0.4) / count, side = j % 2 ? -1 : 1
      const px = head[0] + (end[0] - head[0]) * t, pz = head[2] + (end[2] - head[2]) * t, y = h + 0.095 * t
      const w = (far ? 0.036 : 0.021 + 0.009 * r01(i * 5 + j, 39)) * (1 - 0.43 * t)
      b.tri([px, y - 0.017, pz], [px - z * w * side, y + w * 0.32, pz + x * w * side],
        [px - z * w * side * 0.55 + x * 0.014, y + w * 1.45, pz + x * w * side * 0.55 + z * 0.014],
        [seed, pale, pale], [0.71 + 0.26 * t, 0.80 + 0.18 * t, 0.87 + 0.13 * t], 1)
    }
  }
  return b.build()
}

function alpineLayers(treeLine: number, shore = false): LayerSpec[] {
  // The wildflower preview (issue 313): several kinds in pockets in place of the one daisy.
  const wild = wildflowers.value > 0
  const treeLine60 = treeLine * 0.6
  const treeLine70 = treeLine * 0.7
  const treeLine80 = treeLine * 0.8
  const treeLine85 = treeLine * 0.85
  const treeLine45 = treeLine * 0.45
  const treeLine95 = treeLine * 0.95
  const treeLine115 = treeLine * 1.15
  const treeLine40 = treeLine * 0.4
  const treeLine130 = treeLine * 1.3
  const cushionMaxRoll = wild ? 0.68 : 0.38
  const fern = shore ? { geometry: sierraFern(), far: sierraFern(true) } : null
  return [
    {
      // Meadow grass in clumps: tall and lush in some regions, short turf in others, with
      // sun-dried gold patches and bare earth showing between clumps.
      n: 176, spacing: 0.8, shade: true, maxHeight: treeLine,
      ...(shore ? { geometry: sierraMeadowClump(), far: sierraMeadowClump(true), clumps: false, patch: false, region: false }
        : grass(7, 0.42, 0x2a5418, 0xa6d060, { width: 0.03 })),
      grow(c, h, out) {
        if (c.y > treeLine) return
        const thin = c.y > treeLine60 ? 0.5 * smooth(treeLine60, treeLine, c.y) : 0
        if (thin > 0 && unit(h, 2) < thin) return
        const k = clumped(c, h, out, 2.1 - 0.5 * thin)
        if (!k) return
        const tall = Math.max(smooth(0.35, 0.7, c.region), 0.7 * c.flow)
        out.scale = (0.5 + 1.3 * tall) * k
        const dry = smooth(0.62, 0.85, c.patch) * (1 - tall * 0.5) * (1 - c.flow)
        const deep = smooth(0.45, 0.2, c.patch) + 0.4 * c.flow
        const v = 0.85 + 0.3 * c.clump
        out.r = (1 + 0.6 * dry - 0.25 * deep) * v
        out.g = (1 + 0.1 * dry - 0.1 * deep) * v
        out.b = (1 - 0.4 * dry + 0.1 * deep) * v
      },
    },
    {
      // Seed-head grasses standing above the turf where the grass is tall.
      n: 80, spacing: 1.6, clumps: false, flow: false, maxRoll22: 0.55, maxHeight: treeLine85,
      ...(shore ? {
        geometry: sierraBankSeedHeads(), far: sierraBankSeedHeads(true), forestFloor: 'sprig' as const,
        patch: false, region: false, maxRoll22: 0.30,
      } : seedGrasses(4, 0.62, 0x8a8a4a, 0xd8d0a0)),
      grow(c, h, out) {
        if (c.y > treeLine85) return
        const roll = unit(h, 22)
        if (roll > 0.55) return
        const reg = smooth(0.45, 0.7, c.region)
        if (roll > 0.55 * reg) return
        if (roll > 0.55 * reg * smooth(0.3, 0.6, c.patch)) return
        out.scale = 0.8 + 0.5 * unit(h, 2)
        setTint(out, unit(h, 4) < 0.5 ? 0xe8dcb0 : 0xc8a078, 0.15, h)
      },
    },
    wild ? wildflowerLayer(alpineWildflowers(treeLine), (c) => (c.y > treeLine ? 0 : c.y <= treeLine70 ? 1 : 1 - 0.8 * smooth(treeLine70, treeLine, c.y)), treeLine) : {
      // Daisies in drifts, each drift mostly one colour.
      n: 80, spacing: 1.6, clumps: false, region: false, flow: false, maxHeight: treeLine, ...daisies(0.42, 9, 0.11, 0x3a6a26, 0xf0b828),
      grow(c, h, out) {
        if (c.y > treeLine) return
        const band = Math.floor(c.patch * 9)
        const drift = band % 2 === 1 ? 0.85 : 0.08
        if (unit(h, 22) > drift) return
        out.scale = 0.75 + 0.7 * unit(h, 2)
        const pick = unit(h, 4) < 0.12 ? (h >>> 6) % ALPINE_DAISIES.length : band % ALPINE_DAISIES.length
        setTint(out, ALPINE_DAISIES[pick], 0.08, h)
      },
    },
    // The lake world's shrubs and cushions grow in its undergrowth layer instead (#762).
    ...((shore ? [] : [
    {
      // Cushion flowers, low and tight, where the grass thins: up toward the tree line.
      n: 56, spacing: 1.6, forestFloor: 'low' as const, pockets: wild, clumps: false, flow: false, maxRoll22: cushionMaxRoll, maxHeight: treeLine115,
      geometry: cushion(),
      grow(c, h, out) {
        if (c.y > treeLine115) return
        const roll = unit(h, 22)
        if (roll > cushionMaxRoll) return
        const high = c.y > treeLine45 ? smooth(treeLine45, treeLine95, c.y) : 0
        // With the wildflowers, low mounds also ring the meadow's flower pockets, at their rims.
        const rim = wild && c.pocket > 0.44 && c.pocket < 0.6 ? 0.3 * smooth(0.44, 0.5, c.pocket) * smooth(0.6, 0.52, c.pocket) * smooth(0.3, 0.55, c.patch) : 0
        const highTerm = high > 0 ? 0.35 * high * smooth(0.35, 0.6, c.patch) : 0
        if (roll > 0.03 + highTerm + rim) return
        out.scale = 0.8 + 0.9 * unit(h, 2)
        setTint(out, ALPINE_CUSHIONS[Math.floor(c.region * 7 + unit(h, 6) * 1.5) % ALPINE_CUSHIONS.length], wild ? 0.2 : 0.1, h)
      },
    },
    ]) as LayerSpec[]),
    {
      // Lupins: tall spikes in stands where the grass is tall, thickest by the water.
      n: 64, spacing: 3.2, geometry: lupin(), clumps: wild, maxRoll22: wild ? 0.95 : 0.8, maxHeight: treeLine80,
      grow(c, h, out) {
        if (c.y > treeLine80) return
        const roll = unit(h, 22)
        if (!wild) {
          if (roll > 0.8) return
          const stand = Math.max(smooth(0.5, 0.75, c.region) * smooth(0.25, 0.5, c.patch), 0.8 * c.flow)
          if (roll > 0.8 * stand) return
          out.scale = 0.9 + 0.8 * unit(h, 2)
          setTint(out, LUPINS[(Math.floor(c.region * 11) + ((h >>> 6) % 2)) % LUPINS.length], 0.12, h)
          return
        }
        // With the wildflowers: stands gather round some grass clumps and leave others bare,
        // every spike leans its own way, and a stand shares a colour with the odd stranger.
        const gathered = (c.clump * 7.77) % 1 < 0.6 ? 1 : 0.12
        const maxRoll = 0.95 * gathered
        if (roll > maxRoll) return
        const flowTerm = 0.8 * c.flow
        const stand = roll <= maxRoll * flowTerm ? flowTerm : Math.max(smooth(0.5, 0.75, c.region) * smooth(0.25, 0.5, c.patch), flowTerm)
        if (roll > maxRoll * stand) return
        out.scale = 0.7 + 1.1 * unit(h, 2)
        const a = unit(h, 8) * Math.PI * 2, m = 0.03 + 0.14 * unit(h, 17)
        out.lx = Math.cos(a) * m
        out.lz = Math.sin(a) * m
        const own = unit(h, 4) < 0.15 ? (h >>> 6) % LUPINS.length : (Math.floor(c.region * 11) + Math.floor(c.clump * 2.5)) % LUPINS.length
        setTint(out, LUPINS[own], 0.2, h)
      },
    },
    // The glacial lake's undergrowth (#762): ferns and low shrubs along grove edges and banks,
    // litter under the firs. Placement is the glacial cover's own (groundcover.ts); `grow` here
    // is never called for them.
    ...(shore ? [{
      geometry: fern!.geometry, far: fern!.far, forestFloor: 'under' as const, undergrowth: true,
      // 96 x 1.6 m: out to about 77 m at full reach, so the banks seen across a cove carry their drifts.
      // Shapes: fern, low shrub (also the dwarf willow, by tint and scale) and cushion. Rushes grow in
      // the waterline layer. Every shape of a world counts against the merged draw (MAX_COVER_ROWS).
      n: 96, spacing: 1.6, share: 0.6, shapes: [fern!, { geometry: sierraShrub(), far: sierraShrub(true) }, { geometry: sierraCushion(), far: sierraCushion(true) }],
      clumps: false, patch: false, region: false, flow: false, maxRoll22: 0.85,
      grow() {},
    }, {
      // Short sward under and between the clumps, out through mid range (128 x 0.4 m: about 26 m at
      // full reach, scaled by the level's cover.reach).
      // Shapes: the meadow sward, and near the camera the subalpine heath and sedge turf.
      n: 128, spacing: 0.4, geometry: sierraSward(), far: sierraSward(true), forestFloor: 'sward' as const, undergrowth: true,
      shapes: [{ geometry: sierraSward(), far: sierraSward(true) }, { geometry: sierraHeathMat() }], share: 0.95,
      clumps: false, patch: false, region: false, flow: false, maxRoll22: 0.95,
      grow() {},
    }, {
      // Waterline drifts: dense fern and sedge masses from the water's edge to about 4 m inland,
      // on a 0.8 m grid that reaches about 45 m, so a bank seen across the water carries them.
      // 150 x 0.6 m: about 45 m. Below High the drifts are thinned to the old 0.8 m density (groundcover.ts).
      n: 150, spacing: 0.6, geometry: fern!.geometry, far: fern!.far, forestFloor: 'edge' as const, undergrowth: true,
      shapes: [fern!, { geometry: sierraRush(), far: sierraRush(true) }], share: 0.7,
      clumps: false, patch: false, region: false, flow: false, maxRoll22: 0.95,
      grow() {},
    }, {
      // Bank sward: the far sward mat on a coarser grid that reaches the banks seen across a cove
      // (96 x 0.8 m: about 38 m at full reach). Banks only.
      // Shapes: the bank sward mat, and the heath and sedge turf of the subalpine and tree-limit bands.
      n: 96, spacing: 0.8, geometry: sierraSward(true), forestFloor: 'bankSward' as const, undergrowth: true,
      shapes: [{ geometry: sierraSward(true) }, { geometry: sierraHeathMat() }], share: 0.8,
      clumps: false, patch: false, region: false, flow: false, maxRoll22: 0.8,
      grow() {},
    }, {
      n: 64, spacing: 1.6, geometry: sierraLitter(), forestFloor: 'litter' as const, growsOnRock: true, undergrowth: true,
      clumps: false, patch: false, region: false, flow: false, maxRoll22: 0.8,
      grow() {},
    }] : []),
    {
      // Stones, scattered and in small fields, more of them toward the heights.
      n: 48, spacing: 3.2, geometry: shore ? sierraShingle() : stone(),
      forestFloor: 'stone', growsOnRock: true, clumps: false, region: false, flow: false, maxRoll22: 0.64,
      grow(c, h, out) {
        const roll = unit(h, 22)
        if (roll > 0.64) return
        const high = c.y > treeLine40 ? smooth(treeLine40, treeLine130, c.y) : 0
        if (roll > 0.04 + 0.3 * high + 0.3) return
        if (roll > 0.04 + 0.3 * smooth(0.7, 0.9, c.patch) + 0.3 * high) return
        out.scale = 0.5 + 2.2 * unit(h, 2) * unit(h, 12)
        setTint(out, 0xe0e0dc, 0.3, h)
      },
    },
    // Fireflies along the rivers and pools, below the tree line.
    // Across the open meadow, thicker toward water. Only a share is lit at any moment.
    nightLife((c) => (c.y > treeLine ? 0 : 0.15 + (c.flow > 0.3 ? 0.2 * smooth(0.3, 1, c.flow) : 0)), [0xffe08a, 0xfff0b0, 0xc8ff8a], false, { floor: 0 }, { patch: false, region: false, maxHeight: treeLine }),
  ]
}

/**
 * `sparseOpen`: Desert's own (#763, the owner 17 December 2026: "far too many succulents in the large
 * open desert sections"): succulents keep to stony shelter and runoff, and the open sand between is
 * left genuinely bare. Badlands shares these layers as they were.
 */
function desertLayers(sparseOpen = false): LayerSpec[] {
  return [
    {
      // Dry grass in clumps with bare sand between, greener by the water.
      n: 176, spacing: 0.8, shade: true, region: false, ...grass(7, 0.5, 0x8a6a2a, 0xf0dc9a),
      grow(c, h, out) {
        if (c.rock > 0.5) return
        const roll = unit(h, 2)
        if (roll > 0.25 + 0.75 * c.flow && roll > 0.25 + 0.75 * smooth(0.5, 0.72, c.patch)) return
        const k = clumped(c, h, out, 1.7)
        if (!k) return
        out.scale = (0.6 + 0.6 * unit(h, 12)) * k * (1 + 0.4 * c.flow)
        const v = 0.85 + 0.3 * c.clump
        out.r = v * (1 - 0.35 * c.flow); out.g = v; out.b = v * (1 - 0.2 * c.flow)
      },
    },
    {
      // Foxtail seed heads standing out of the bigger clumps.
      n: 80, spacing: 1.6, clumps: false, region: false, flow: false, maxRoll22: 0.4, ...seedGrasses(5, 0.55, 0xa08048, 0xf4e6b8, 0.2),
      grow(c, h, out) {
        if (c.rock > 0.5) return
        const roll = unit(h, 22)
        if (roll > 0.4 || roll > 0.4 * smooth(0.58, 0.78, c.patch)) return
        out.scale = 0.75 + 0.6 * unit(h, 2)
        setTint(out, unit(h, 4) < 0.6 ? 0xf8ecc8 : 0xe0b890, 0.15, h)
      },
    },
    sparseOpen ? {
      // Succulent rosettes where a succulent finds shelter: in little colonies on stony ground and along
      // the runoff by water, and only a rare one out on the open sand (#763).
      n: 80, spacing: 1.6, geometry: rosette(), ownRockRule: true, clumps: false, flow: true,
      grow(c, h, out) {
        const roll = unit(h, 22)
        // Shelter where stone meets sand: the rock mask's margin, not its uniform core, since on Desert
        // the mask is the massif's whole influence and stays near 1 across its broad slopes.
        const edge = smooth(0.15, 0.4, c.rock) * (1 - 0.75 * smooth(0.6, 0.9, c.rock))
        // Runoff by rivers and pools only: near the sea, flow is the low coastal ground itself
        // (groundcover.ts flowAt), which is open sand, not runoff.
        const runoff = smooth(0.25, 0.8, c.flow) * smooth(15.8, 17, c.y - seaLevel())
        const habitat = Math.max(edge, runoff)
        const base = 0.003 + 0.12 * habitat
        if (roll > base + 0.22 * habitat) return
        if (roll > base && roll > base + 0.22 * habitat * smooth(0.3, 0.55, c.region) * smooth(0.45, 0.25, c.patch)) return
        out.scale = 0.7 + 1.0 * unit(h, 2)
        setTint(out, unit(h, 4) < 0.5 ? 0xd85a3a : 0xc8a050, 0.15, h)
      },
    } : {
      // Succulent rosettes, alone or in little colonies on firmer, rockier ground.
      n: 80, spacing: 1.6, geometry: rosette(), ownRockRule: true, clumps: false, flow: false,
      grow(c, h, out) {
        const roll = unit(h, 22)
        const base = 0.03 + 0.15 * c.rock
        if (roll > base + 0.25) return
        if (roll > base && roll > base + 0.25 * smooth(0.3, 0.55, c.region) * smooth(0.45, 0.25, c.patch)) return
        out.scale = 0.7 + 1.0 * unit(h, 2)
        setTint(out, unit(h, 4) < 0.5 ? 0xd85a3a : 0xc8a050, 0.15, h)
      },
    },
    {
      n: 80, spacing: 1.6, clumps: false, maxRoll22: 0.22, ...daisies(0.3, 7, 0.1, 0x7a7a3a, 0x5a2a10),
      grow(c, h, out) {
        if (c.rock > 0.5) return
        const roll = unit(h, 22)
        if (roll > 0.22) return
        if (roll > 0.22 * c.flow && roll > 0.22 * smooth(0.6, 0.8, c.patch)) return
        out.scale = 0.75 + 0.6 * unit(h, 2)
        setTint(out, DESERT_BLOOMS[Math.floor(c.region * 9 + unit(h, 4)) % DESERT_BLOOMS.length], 0.1, h)
      },
    },
    {
      // Pebbles on the stony ground.
      n: 48, spacing: 3.2, geometry: stone(), growsOnRock: true, clumps: false, region: false, flow: false,
      grow(c, h, out) {
        const roll = unit(h, 22)
        const base = 0.03 + 0.4 * c.rock
        if (roll > base + 0.15) return
        if (roll > base && roll > base + 0.15 * smooth(0.75, 0.9, c.patch)) return
        out.scale = 0.4 + 1.4 * unit(h, 2) * unit(h, 12)
        setTint(out, 0xffd8a8, 0.25, h)
      },
    },
  ]
}

// Obsidian: black glass with magenta seams, so its plants lean magenta and violet with
// ember red, and the same rare cold accent.
const SEAMS = [0xd8206e, 0x9c1048, 0xb030c0, 0xc41c12, 0x7a18a8]

/** One of the palette's colours for the plant, or one time in twenty the cold accent. */
function ember(c: Ground, h: number, out: Plant, vary: number, palette: number[]): void {
  if (unit(h, 4) < 0.05) { setTint(out, CYAN, vary, h); return }
  setTint(out, palette[(Math.floor(c.region * 13) + ((h >>> 6) % 2)) % palette.length], vary, h)
}

function volcanicLayers(palette: number[]): LayerSpec[] {
  return [
    {
      // Dark blades with ember tips, in clumps, curling over. Thickest near the lava.
      n: 176, spacing: 0.8, shade: true, ownRockRule: true, region: false, ...grass(6, 0.5, 0x1a0e10, 0xd0402a, { glow: 0.45, curl: 0.25, width: 0.036 }),
      grow(c, h, out) {
        if (c.rock > 0.85 && c.flow < 0.3) return
        const roll = unit(h, 2)
        const maxFed = c.flow > 0.7 ? c.flow : 0.7
        if (roll > 0.15 + 0.85 * maxFed) return
        const fed = Math.max(smooth(0.5, 0.75, c.patch) * 0.7, c.flow)
        if (roll > 0.15 + 0.85 * fed) return
        const k = clumped(c, h, out, 1.9)
        if (!k) return
        out.scale = (0.55 + 0.7 * fed) * k
        const v = 0.8 + 0.4 * c.clump
        out.r = v; out.g = v * (0.85 + 0.3 * unit(h, 12)); out.b = v
      },
    },
    {
      // Anemones, in groves that share a colour, densest along the lava.
      n: 48, spacing: 3.2, geometry: anemone(), ownRockRule: true, clumps: false,
      grow(c, h, out) {
        // Bare rock grows nothing, unless lava runs close by and feeds it.
        if (c.rock > 0.9 && c.flow < 0.3) return
        const roll = unit(h, 22)
        const base = 0.03 + 0.6 * c.flow
        if (roll > base + 0.4) return
        if (roll > base && roll > base + 0.4 * smooth(0.62, 0.8, c.patch)) return
        out.scale = (0.55 + 0.6 * unit(h, 2)) * (1 + 0.35 * c.flow)
        ember(c, h, out, 0.12, palette)
      },
    },
    {
      // Tube clumps, where the anemones are not, and in rings round the pools.
      n: 64, spacing: 3.2, geometry: tubes(), ownRockRule: true, clumps: false,
      grow(c, h, out) {
        // Bare rock grows nothing, unless lava runs close by and feeds it.
        if (c.rock > 0.9 && c.flow < 0.3) return
        const roll = unit(h, 22)
        const base = 0.025 + 0.4 * c.flow
        if (roll > base + 0.35) return
        if (roll > base && roll > base + 0.35 * smooth(0.42, 0.22, c.patch)) return
        out.scale = (0.7 + 1.0 * unit(h, 2)) * (1 + 0.3 * c.flow)
        ember(c, h, out, 0.12, palette)
      },
    },
    // Spores rising off the growth, thickest along the lava, in the plants' own colours.
    // Embers off the hot ground, not fireflies: half as many as the spores they replace.
    nightLife((c) => (c.rock > 0.9 && c.flow < 0.3 ? 0 : 0.5 * (0.03 + 0.35 * c.flow + 0.1 * smooth(0.6, 0.8, c.patch))), [...palette, CYAN], true, undefined, { region: false }),
  ]
}

// Archipelago: coral, white and sunny yellow blooms on bright green.
const ISLE_BLOOMS = [0xffffff, 0xff7a5a, 0xffd23a, 0xff5a8a, 0xffffff]

function archipelagoLayers(): LayerSpec[] {
  return [
    {
      // Short lush turf in clumps, greenest inland, sparse and salt-bleached at the shore.
      n: 176, spacing: 0.8, shade: true, patch: false, ...grass(7, 0.4, 0x2e6a1c, 0xb8e070, { width: 0.034 }),
      grow(c, h, out) {
        const k = clumped(c, h, out, 2.4)
        if (!k) return
        const salt = c.flow > 0.6 ? smooth(0.6, 1, c.flow) * smooth(0.6, 0.3, c.region) : 0
        out.scale = (0.9 + 0.7 * smooth(0.3, 0.7, c.region)) * k * (1 - 0.3 * salt)
        const v = 0.85 + 0.3 * c.clump
        out.r = v * (1 + 0.5 * salt); out.g = v; out.b = v * (1 - 0.3 * salt)
      },
    },
    {
      // Sea oats: pale seed heads leaning in the wind, in a band along the shore.
      n: 80, spacing: 1.6, clumps: false, patch: false, region: false, maxRoll22: 0.63, ...seedGrasses(5, 0.7, 0x9a9a5a, 0xf0e2b0, 0.2),
      grow(c, h, out) {
        const roll = unit(h, 22)
        if (roll > 0.63) return
        if (roll > 0.03 && roll > 0.03 + 0.6 * smooth(0.5, 0.9, c.flow)) return
        out.scale = 0.8 + 0.5 * unit(h, 2)
        setTint(out, 0xf4e8c0, 0.15, h)
      },
    },
    wildflowers.value > 0 ? wildflowerLayer(isleWildflowers(), (c) => (c.flow <= 0.6 ? 1 : 1 - 0.75 * smooth(0.6, 1, c.flow))) : {
      // Tropical blooms in drifts.
      n: 80, spacing: 1.6, clumps: false, region: false, flow: false, ...daisies(0.32, 6, 0.12, 0x2e6a1c, 0xffd23a),
      grow(c, h, out) {
        const band = Math.floor(c.patch * 9)
        if (unit(h, 22) > (band % 2 === 1 ? 0.6 : 0.05)) return
        out.scale = 0.8 + 0.6 * unit(h, 2)
        setTint(out, ISLE_BLOOMS[(band + (unit(h, 4) < 0.15 ? 1 : 0)) % ISLE_BLOOMS.length], 0.08, h)
      },
    },
    // A few fireflies inland, away from the salt.
    // Sea-green, with a rare gold one: the Alpine meadows keep gold for themselves.
    nightLife((c) => (0.03 + 0.14 * smooth(0.45, 0.75, c.region)) * (1 - c.flow), [0x8affd8, 0xb0fff0, 0xffe08a], false, { floor: 0 }, { patch: false }),
  ]
}

function swampLayers(): LayerSpec[] {
  // The wetland look (#919, terrain.mireWetland): 0 leaves every layer as shipped.
  const wetland = mireWetland.value > 0
  return [
    {
      // Low olive sedge in clumps over the mud.
      n: 176, spacing: 0.8, shade: true, region: false, shoreMargin: wetland ? MIRE_SEDGE_FROM : undefined,
      ...(wetland ? { geometry: mireSedge(), far: mireSedge(true) } : grass(6, 0.36, 0x262a10, 0x8a9440, { width: 0.026, curl: 0.1 })),
      grow(c, h, out) {
        const roll = unit(h, 2)
        // Wetland: the low ground by the water is bare mud with tussocks on it (mireTussocks). The
        // small sedge starts above it, at an edge that wanders up and down the bank by a couple of
        // metres and is ragged plant by plant, short at first.
        let low = 0
        if (wetland && c.flow > 0.3) {
          const rise = c.y - seaLevel(), edge = MIRE_SEDGE_EDGE.from + MIRE_SEDGE_EDGE.wander * c.patch
          low = smooth(0.3, 0.6, c.flow) * (1 - smooth(edge, edge + MIRE_SEDGE_EDGE.band, rise))
          if (unit(h, 14) < low * 1.05) return
        }
        if (roll > 0.6 + 0.4 * c.flow && roll > 0.6 + 0.4 * smooth(0.4, 0.7, c.patch)) return
        const k = clumped(c, h, out, 2.2)
        if (!k) return
        out.scale = (0.9 + 0.6 * c.flow) * k * (1 - 0.45 * low)
        const v = 0.8 + 0.4 * c.clump
        if (wetland) { out.r = v; out.g = v * 0.94; out.b = v * 0.8 } else { out.r = v; out.g = v; out.b = v * 0.9 }
      },
    },
    {
      // Reed beds, thickest along the water.
      n: 80, spacing: 1.6, geometry: reeds(), clumps: false, region: false,
      grow(c, h, out) {
        const roll = unit(h, 22)
        const base = 0.06 + (c.flow > 0.2 ? 0.85 * smooth(0.2, 0.8, c.flow) : 0)
        if (roll > base + 0.35) return
        if (roll > base && roll > base + 0.35 * smooth(0.55, 0.8, c.patch)) return
        out.scale = 0.75 + 0.6 * unit(h, 2)
        setTint(out, unit(h, 4) < 0.3 ? 0xc8b060 : 0xffffff, 0.2, h)
      },
    },
    {
      // Glowcaps in the damp hollows: teal, now and then a sickly green.
      n: 80, spacing: 1.6, geometry: glowcaps(), clumps: false, region: false,
      grow(c, h, out) {
        const roll = unit(h, 22)
        const damp = 0.5 * (0.5 + 0.5 * c.flow)
        if (roll > 0.05 + damp) return
        if (roll > 0.05 && roll > 0.05 + smooth(0.5, 0.25, c.patch) * damp) return
        out.scale = 1.5 + 1.2 * unit(h, 2)
        setTint(out, unit(h, 4) < 0.2 ? 0x9aff4a : 0x2ae8c8, 0.15, h)
      },
    },
    // Fireflies over the wet ground: sickly green, now and then teal like the glowcaps.
    nightLife((c) => 0.05 + 0.3 * c.flow + 0.12 * smooth(0.5, 0.25, c.patch), [0xb8ff4a, 0x9aff4a, 0xd8ff7a, 0x2ae8c8], false, { floor: 0.12 }, { region: false }),
    ...(wetland ? [mireReedBeds(), mireTussocks()] : []),
  ]
}

/** Where the Mire's small sedge begins above the mud with the wetland look on: metres over the water at the lowest, how far its edge wanders, and the band it thickens over. */
const MIRE_SEDGE_EDGE = { from: 1.5, wander: 1.9, band: 1.2 } as const

/** Where tussocks stand: from the first sedge above the water, thinning out between these heights over it (m). */
export const MIRE_TUSSOCK_BAND = { thin: 3.2, top: 5 } as const

/**
 * The Mire's tussocks (#919): sedge on the open mud and crust between the reeds and the small
 * sedge. Stands some nine metres across (the pocket noise) with bare mud between them, small by
 * the water and larger up the bank. Inside a stand under half the cells hold a tussock, so a few
 * touch and most have mud round them, and now and then one stands alone outside any stand.
 */
export const MIRE_TUSSOCK_SLOTS = 96
function mireTussocks(): LayerSpec {
  return {
    n: MIRE_TUSSOCK_SLOTS, spacing: 1, geometry: mireTussock(), far: mireTussock(true),
    clumps: false, region: false, patch: false, flow: false, pockets: true,
    shoreMargin: MIRE_SEDGE_FROM, maxHeight: seaLevel() + MIRE_TUSSOCK_BAND.top, maxRoll22: 0.63,
    grow(c, h, out) {
      const rise = c.y - seaLevel()
      const up = smooth(0.4, 2.2, rise), from = 0.5 - 0.1 * up
      const stand = smooth(from, from + 0.07, c.pocket) * smooth(MIRE_SEDGE_FROM, 0.7, rise)
      const fill = Math.max(0.04 * smooth(0.5, 1.2, rise), stand * (0.42 + 0.2 * up))
      if (unit(h, 22) > fill) return
      if (unit(h, 14) >= 1 - smooth(MIRE_TUSSOCK_BAND.thin, MIRE_TUSSOCK_BAND.top, rise)) return
      // Larger at a stand's heart.
      const heart = smooth(from + 0.05, from + 0.2, c.pocket)
      out.scale = 0.8 + 0.5 * unit(h, 2) + 0.4 * heart
      out.lx = 0.1 * (unit(h, 7) - 0.5); out.lz = 0.1 * (unit(h, 9) - 0.5)
      setTint(out, unit(h, 4) < 0.3 ? 0xf0dcb0 : 0xe0e0c0, 0.25, h)
    },
  }
}

/** How far above the water the first tufts of sedge stand on the Mire's mud with the wetland look on (m). */
const MIRE_SEDGE_FROM = 0.3

/** How far below the water a Mire reed bed roots, and how far up the bank it thins out and ends (m). */
export const MIRE_REED_BAND = { wade: 0.3, full: 0.35, top: 0.9 } as const

/**
 * The Mire's reed beds (#919): stands several metres across in which the tussocks overlap, with
 * open water and mud between stands. Densest in the first shallows, ending within a few metres
 * of the waterline on land. Few tussocks, each of many leaves, so a stand is closed and the ground
 * between stands is bare; most stand low, with a few tall ones in a stand's heart. Cells 80 cm
 * across, so a stand closes up; at most MIRE_REED_SLOTS squared cells round the camera hold one.
 */
export const MIRE_REED_SLOTS = 112
function mireReedBeds(): LayerSpec {
  const cap = Math.min(1, Math.max(0.3, mireReedHeight.value))
  return {
    n: MIRE_REED_SLOTS, spacing: 0.8, geometry: reedBed(), far: reedBed(true),
    clumps: false, region: false, patch: false, flow: false, pockets: true,
    shoreMargin: -MIRE_REED_BAND.wade, maxHeight: seaLevel() + MIRE_REED_BAND.top,
    heightCap: cap,
    grow(c, h, out) {
      const rise = c.y - seaLevel()
      if (rise > MIRE_REED_BAND.top) return
      // The pocket noise (some eighteen metres across) gathers the reeds into stands.
      const stand = smooth(0.52, 0.57, c.pocket)
      if (!(stand > 0)) return
      const band = rise < MIRE_REED_BAND.full ? 1 : smooth(MIRE_REED_BAND.top, MIRE_REED_BAND.full, rise)
      // A ragged rim: at a stand's edge only some cells hold a tussock.
      if (unit(h, 22) > 0.97 * band * (0.25 + 0.75 * stand)) return
      // Heights are shares of the reed height. Most of a stand is well under it; in its heart one
      // tussock in six stands nearly at it, and all are shorter up the bank.
      const core = smooth(0.54, 0.68, c.pocket)
      const tall = core > 0.25 && unit(h, 19) < 0.17
      const share = (tall ? 0.97 : 0.48 + 0.26 * unit(h, 2) + 0.1 * core) * (0.7 + 0.3 * band)
      // The cover presses every plant under its cap along a tanh curve, so ask for the inverse.
      out.scale = cap * Math.atanh(share)
      out.lx = 0.12 * (unit(h, 7) - 0.5); out.lz = 0.12 * (unit(h, 9) - 0.5)
      setTint(out, unit(h, 4) < 0.25 ? 0xb8a870 : 0xa8b088, 0.2, h)
    },
  }
}

/** Nothing grows: ice and the moon. */
const BARE: Flora = { layers: () => [], shade: 0xffffff }

/**
 * What grows on each planet, by its look (terrain.look: see the list in settings.ts). A
 * look missing here grows nothing.
 */
export const FLORA: Record<number, Flora> = {
  0: { layers: () => volcanicLayers(EMBERS), shade: 0x4a2a2a },
  1: { layers: () => desertLayers(true), shade: 0xa08a68 },
  2: { layers: alpineLayers, shade: 0x7a9060 },
  3: { layers: () => archipelagoLayers(), shade: 0x6a9058 },
  4: BARE,
  5: { layers: () => volcanicLayers(SEAMS), shade: 0x605a70 },
  6: { layers: () => desertLayers(), shade: 0x8a6050 },
  7: BARE,
  8: { layers: () => swampLayers(), shade: 0x6a6a48 },
  9: BARE,
}
