/**
 * The surface of the Mire's bare shore (#919): what the mud is made of between the zones of
 * mireZones.ts. Generated per pixel, no texture read.
 *
 * From the water up the bank:
 *  - soft wet mud, pitted, rippled on its high spots, with a film of water lying in its hollows
 *    that catches the sky (never on a slope);
 *  - a drift line of dead reed stems left at high water, and stray stems above it;
 *  - dry crust, cracked into plates whose edges curl up: a net of wandering main cracks round
 *    groups of plates, hairlines and small cracks inside them, each dying away to a point.
 *
 * Two ranges. The film and the drift line's tone are broad and are drawn at any
 * distance. Plates, pits, ripples and single stems are drawn near the camera only, each faded out
 * before it is finer than a pixel, so nothing shimmers. Nothing here repeats: every pattern is
 * placed by noise the ground already has.
 *
 * Cost on the bare shore near the camera: one loop over nine cells for the plates and pits, one loop
 * of three turns for the stems (one hash a turn), and fourteen sines or cosines. Beyond
 * `MIRE_SURFACE.reach`, or where plates are finer than a pixel: neither loop. On every other world:
 * the caller's uniform test.
 *
 * No library noise is read here: the ground's shader is the last thing an entry waits for on a
 * phone, and a phone's driver writes a helper out again at every call. Each pattern is one short
 * search over a hash of a few operations, written as a loop or turn by turn (MIRE_SURFACE_BUILD).
 */
import { Fn, If, Loop, abs, array, cos, float, floor, fract, max, min, mix, renderGroup, select, sin, smoothstep, step, uniform, vec2, vec3, vec4 } from 'three/tsl'
import { MIRE_MUD_DROWNED } from './mireZones'

// TSL's own node types do not compose across calls.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type GroundNode = any

export const MIRE_SURFACE = {
  /** How far from the camera (m) plates, pits, ripples and stems are drawn at all. */
  reach: 34,
  /** Crust plates to the metre: a plate is about 23 cm across. */
  plates: 4.3,
  /** Heights over the water (m) of the drift line of stems, bottom and top. */
  drift: [0.78, 1.02],
  /** Stems: the cells to the metre of the first of the three grids they lie on (one stem to a cell, so 10 to 30 cm long), and the pixel footprints (m) between which single stems fade out. */
  stem: 2.2, stemFade: [0.004, 0.012],
  /**
   * Plates fall into groups of a few. The seams between groups are the main cracks, which so join
   * into a net; inside a group this share of the seams stay hairlines and the rest open a little.
   * `group` is a group's width in plates, `groupPush` how far a plate may be pushed into the next
   * group (so groups differ in size and shape), `crackWidth` the widest crack in plates.
   */
  group: 2.7, groupPush: 1.9, hairlines: 0.6, crackWidth: 0.12,
  /** How far from a corner where three plates meet (in plates) a crack has its whole width. */
  taper: 0.3,
  /** How far the place is bent before the plates are read, in plates, slowly and quickly: no seam runs straight. */
  wander: [0.11, 0.035],
  /** The share of the wet mud's sites that hold a pit. */
  pits: 0.22,
  /** Ripples to the metre on wet mud. */
  ripple: 9,
  /** Relief, in the ground's height units (material.ts multiplies by terrain.relief). */
  crackDepth: 0.085, curl: 0.034, pitDepth: 0.035, rippleHeight: 0.008,
  /** How much relief the mud's own lie has: the ground's 0.7 a metre noise carries a tenth of its value as height, and the lie half its value, so a fifth. A film of water lies at the same level. */
  lie: 0.2,
  /** How much of the lie comes from the ground's close relief: its true share. More gives a pool so many bays that a shore of them reads as a map. */
  closeLie: 5,
  /** How far the ground's close grain lightens and darkens the mud (material.ts lays it). */
  grain: 0.3,
  /** A water film's roughness: the sun lies in it as a narrow, bright path. Any smoother and the path is a dot. */
  filmRoughness: 0.16,
  /** The roughness of damp mud between the pools: satin. Smoother, it took the sun from the water. */
  dampRoughness: 0.5,
  /** How much darker the mud is under a film: soaked. */
  filmSoak: 0.3,
  /**
   * How much of the sky's horizon a film mirrors, as a share of what still water does at the same
   * angle. The ground's own reflection of the sky already gives light.skyReflection of it (0.15),
   * and the two together stay under 1: wet mud never outshines the water beside it.
   */
  filmSky: 0.8,
  /** The cosine of the angle from straight down at which a film shows all of that sky (80 degrees), and at which it shows none and the mud is seen through it (52 degrees). */
  filmSkyFrom: [0.17, 0.62],
} as const

/** Dead reed stems and leaf litter: low in colour, so they do not glow in a headlight. */
export const MIRE_LITTER = 0xaaa07c

/**
 * How the two searches below are written into the shader: as loops whose length is a uniform, or
 * written out turn by turn. Fewer written out operations did not make a phone compile #819's ground
 * any faster, so which of the two a phone compiles quicker is for the phone to say: build the ground
 * both ways and time them there. Read when the ground's material is built.
 */
export const MIRE_SURFACE_BUILD = { loops: true }

const turns = new Map<number, GroundNode>()
/** A loop's length as a uniform, so the loop stays a loop in the compiled shader. */
const turnsOf = (count: number): GroundNode => {
  let u = turns.get(count)
  if (!u) turns.set(count, u = uniform(count, 'int').setGroup(renderGroup))
  return u
}

/** Cells repeat after this many, so a hash never sees a number too large to keep its fraction. Far wider than anything here is drawn. */
const CELL_WRAP = 4096

/** Two numbers from 0 to 1 for a whole-numbered cell, with no sine and no table. */
const cellHash = (cell: GroundNode): GroundNode => {
  const whole: GroundNode = vec2(cell).toVar()
  const c: GroundNode = whole.sub(floor(whole.mul(1 / CELL_WRAP)).mul(CELL_WRAP)).toVar()
  const p: GroundNode = fract(vec3(c.x, c.y, c.x).mul(vec3(0.1031, 0.103, 0.0973))).toVar()
  p.addAssign(p.dot(p.yzx.add(33.33)))
  return fract(p.xx.add(p.yz).mul(p.zy))
}

/**
 * The three nearest of the points scattered one to a unit cell, and what lies between them. `near`
 * is the squared distance from `uv` to the nearest. `seam` and `seam3` are the distances (in cells)
 * to the lines halfway between the nearest point and the second and third: the nearer of the two is
 * the plate's edge. `corner` is the distance to the point where the three plates meet, and `sure`
 * how much farther the fourth point is than the third (in squared distance): near 0 the third is
 * about to change, and nothing may hang on which it is. `a`, `b` and `c` are the three points,
 * nearest first: each is vec4(the way to it, its own number 0 to 1, its group's number). One loop
 * over the nine cells round `uv`; call it once, inside a shader function.
 */
function nearestThree(uv: GroundNode): Record<'near' | 'seam' | 'seam3' | 'corner' | 'sure' | 'a' | 'b' | 'c', GroundNode> {
  const home: GroundNode = floor(uv).toVar(), within: GroundNode = uv.sub(home).toVar()
  const a: GroundNode = vec4(8, 8, 0, 0).toVar(), b: GroundNode = vec4(8, 8, 0, 0).toVar(), c: GroundNode = vec4(8, 8, 0, 0).toVar()
  const da: GroundNode = float(128).toVar(), db: GroundNode = float(128).toVar(), dc: GroundNode = float(128).toVar(), dd: GroundNode = float(128).toVar()
  const visit = (cell: GroundNode): void => {
    const own: GroundNode = cellHash(home.add(cell)).toVar()
    const to: GroundNode = cell.add(own).sub(within).toVar()
    const d: GroundNode = to.dot(to).toVar()
    // Its group: the coarser cell it lands in once pushed by its own number. Two groups next to
    // each other never share this number.
    const coarse: GroundNode = floor(home.add(cell).add(own.yx.mul(MIRE_SURFACE.groupPush)).mul(1 / MIRE_SURFACE.group))
    const site: GroundNode = vec4(to, own.x, coarse.dot(vec2(0.37, 0.61))).toVar()
    If(d.lessThan(da), () => {
      dd.assign(dc); c.assign(b); dc.assign(db); b.assign(a); db.assign(da); a.assign(site); da.assign(d)
    }).ElseIf(d.lessThan(db), () => {
      dd.assign(dc); c.assign(b); dc.assign(db); b.assign(site); db.assign(d)
    }).ElseIf(d.lessThan(dc), () => {
      dd.assign(dc); c.assign(site); dc.assign(d)
    }).ElseIf(d.lessThan(dd), () => {
      dd.assign(d)
    })
  }
  if (MIRE_SURFACE_BUILD.loops) {
    Loop({ start: 0, end: turnsOf(9), type: 'int', condition: '<', name: 'mireCell' } as never, ({ mireCell }: GroundNode) => {
      const k: GroundNode = float(mireCell).toVar()
      const row: GroundNode = floor(k.add(0.5).mul(1 / 3)).toVar()
      visit(vec2(k.sub(row.mul(3)).sub(1), row.sub(1)).toVar())
    })
  } else for (let row = -1; row <= 1; row++) for (let col = -1; col <= 1; col++) visit(vec2(col, row))
  // The distance to the line halfway between the nearest point and another.
  const halfway = (other: GroundNode): GroundNode => {
    const span: GroundNode = other.xy.sub(a.xy).toVar()
    return a.xy.add(other.xy).dot(span).div(max(span.length(), 1e-4).mul(2))
  }
  // The corner is as far from each of the three points as from the others.
  const turn: GroundNode = a.x.mul(b.y.sub(c.y)).add(b.x.mul(c.y.sub(a.y))).add(c.x.mul(a.y.sub(b.y))).mul(2).toVar()
  const corner = vec2(
    da.mul(b.y.sub(c.y)).add(db.mul(c.y.sub(a.y))).add(dc.mul(a.y.sub(b.y))),
    da.mul(c.x.sub(b.x)).add(db.mul(a.x.sub(c.x))).add(dc.mul(b.x.sub(a.x))),
  ).div(select(abs(turn).lessThan(1e-4), float(1e-4), turn)).length()
  return { near: da, seam: halfway(b), seam3: halfway(c), corner, sure: dd.sub(dc), a, b, c }
}

/** How far the seam between two of those points opens, 0 to 1: a main crack between two groups, a hairline or a small crack inside one. */
const seamOpens = (p: GroundNode, q: GroundNode): GroundNode => {
  const r: GroundNode = fract(p.z.add(q.z).mul(5.3)).toVar()
  return mix(smoothstep(MIRE_SURFACE.hairlines, 1, r).mul(0.55), r.mul(0.45).add(0.55), step(0.01, abs(p.w.sub(q.w))))
}

/** The three grids stems lie on: cosine and sine of each grid's turn, and where on it the pattern starts. */
const STEM_WAYS = [[0.914, 0.407, 3.7, 11.3], [-0.292, 0.956, 47.1, 5.9], [0.616, -0.788, 21.3, 33.7]] as const

/**
 * vec3(laid, round, kind): how much of a dead stem or leaf lies on this point, 0 to 1; its rounded
 * back, 0 at its edges to 1 along its middle; and its own number, 0 to 1. A stem is told by its colour
 * and has no relief: it is a pixel or two wide, and the slope of so narrow a thing, taken over blocks
 * of two pixels, came out as beads of black and white along it in a headlight. Each cell of three grids
 * holds at most one, lying its own way, bent, pointed at both ends; one in four is a broad leaf.
 * `share` of the cells are filled and `foot` is a pixel's footprint in metres. One loop of three
 * turns and one hash a turn; call it once, inside a shader function.
 */
function stemsLaid(at: GroundNode, share: GroundNode, foot: GroundNode): GroundNode {
  const out: GroundNode = vec3(0).toVar()
  // Each grid is a little finer than the last, so no two line up.
  const finer = 0.65
  const visit = (way: GroundNode, scale: GroundNode): void => {
    const st: GroundNode = vec2(at.x.mul(way.x).add(at.y.mul(way.y)), at.y.mul(way.x).sub(at.x.mul(way.y))).mul(scale).add(way.zw).toVar()
    const home: GroundNode = floor(st).toVar()
    const h: GroundNode = cellHash(home).toVar()
    const r: GroundNode = fract(vec2(h.x.mul(13.7).add(h.y.mul(7.3)), h.x.mul(5.1).add(h.y.mul(23.9)))).toVar()
    // From the stem's middle, which sits near its cell's middle so the whole stem stays in the cell.
    const c: GroundNode = st.sub(home).sub(0.5).sub(r.sub(0.5).mul(0.3)).toVar()
    const heading: GroundNode = h.x.mul(6.2832).toVar()
    const way2: GroundNode = vec2(cos(heading), sin(heading)).toVar()
    // From a scrap to a whole leaf: most are short.
    const half: GroundNode = h.y.mul(h.y).mul(0.26).add(0.07).toVar()
    const along: GroundNode = c.dot(way2).div(half).toVar()
    // Most lie nearly straight and a few are bowed.
    const bend = r.x.sub(0.5).mul(abs(r.x.sub(0.5))).mul(1.6).mul(along.mul(along).sub(1)).mul(half)
    const across: GroundNode = c.y.mul(way2.x).sub(c.x.mul(way2.y)).add(bend).toVar()
    const leafy: GroundNode = step(0.72, r.y).toVar()
    // Half its width in cells: about 8 mm of stem or 2 cm of leaf, each its own, narrowing to its ends.
    const wide: GroundNode = max(mix(0.0125, 0.03, leafy).mul(fract(r.x.mul(7.7)).mul(0.8).add(0.6)).mul(scale).mul(1 / 3).mul(float(1).sub(mix(0.35, 0.85, leafy).mul(along).mul(along))), 1e-5).toVar()
    const off: GroundNode = abs(across).div(wide).toVar()
    const filled = step(fract(r.x.mul(3.3).add(r.y)), share).mul(step(abs(along), 1))
    // Its edge is never sharper than a pixel.
    const body: GroundNode = float(1).sub(smoothstep(0.55, foot.mul(scale).div(wide).add(1), off)).mul(filled).toVar()
    const back: GroundNode = max(float(1).sub(off.mul(off)), 0)
    If(body.greaterThan(out.x), () => { out.assign(vec3(body, back.mul(body), r.y)) })
  }
  if (MIRE_SURFACE_BUILD.loops) {
    const ways: GroundNode = array(STEM_WAYS.map((w) => vec4(w[0], w[1], w[2], w[3]))).toConst()
    Loop({ start: 0, end: turnsOf(STEM_WAYS.length), type: 'int', condition: '<', name: 'mireStem' } as never, ({ mireStem }: GroundNode) => {
      visit(ways.element(mireStem).toConst(), float(mireStem).mul(finer).add(MIRE_SURFACE.stem).toVar())
    })
  } else STEM_WAYS.forEach((w, turn) => visit(vec4(w[0], w[1], w[2], w[3]), float(MIRE_SURFACE.stem + turn * finer)))
  return out
}

export type MireSurfaceInputs = {
  /** 1 on the Mire with the wetland look on. */
  on: GroundNode
  /** terrain.mireSurface, 0 to 1: how much of the near detail is drawn. */
  amount: GroundNode
  /** The seam-shifted world position the ground's patterns are read at. */
  at: GroundNode
  /** mireGroundZones at this pixel. */
  zones: GroundNode
  /** Metres over the nearest water. */
  above: GroundNode
  /** 1 - normal.y. */
  slope: GroundNode
  /** 0 on open ground to 1 on a cliff. */
  cliff: GroundNode
  /** The pixel's footprint on the ground (m) and its distance from the camera (m). */
  foot: GroundNode
  dist: GroundNode
  /** The ground's 0.7 a metre and 0.09 a metre noises at `at`. */
  fine: GroundNode
  mid: GroundNode
  /** The ground's close relief at this pixel, in its own height units (material.ts, the close grain: noise to 23 a metre the pixel has already). */
  close: GroundNode
  /** 1 while the sun is up, 0 once it has set. */
  day: GroundNode
  /** mireRelief at this pixel: how much of its small relief the mud has. */
  relief: GroundNode
}

/**
 * How much of the ground's small relief (its 0.7 a metre noise and its close grain) mud keeps: all of it
 * by day, `terrain.mireNightRelief` of it after dark. A headlight meets the ground at a few degrees, so
 * lumps a few millimetres high threw black shadows and the mud looked like crumpled cloth round smooth
 * pools. The same slant drew the rounding of a position 500 m from the world's middle, a thirtieth of a
 * millimetre, as a one pixel weave over every plate. The broad lumps of the land stay.
 */
export const mireRelief = (day: GroundNode, night: GroundNode): GroundNode => mix(night, float(1), day)

/**
 * vec4(height, tone, film, litter): relief to add to the ground's height before its normal is
 * taken; a share to lighten (+) or darken (-) the ground's colour by; how much of a water film
 * lies here, 0 to 1; and how much of the ground is covered by dead stems, 0 to 1.
 */
export function mireSurfaceNode(o: MireSurfaceInputs): GroundNode {
  const S = MIRE_SURFACE
  return Fn(() => {
    const out = vec4(0).toVar()
    If(float(o.on).greaterThan(0.5), () => {
      const z = vec4(o.zones).toVar()
      const h = float(o.above).toVar()
      const bare = z.x.add(z.y).mul(float(1).sub(o.cliff)).mul(smoothstep(-MIRE_MUD_DROWNED * 0.3, 0, h)).toVar()
      If(bare.greaterThan(0.01), () => {
        const fine = float(o.fine).toVar(), mid = float(o.mid).toVar()
        const foot = float(o.foot).toVar()
        const q = vec2(o.at.x, o.at.z).toVar()
        const flat = float(1).sub(smoothstep(0.02, 0.085, o.slope)).toVar()
        // 0 on wet mud to 1 on dry crust: the crust dries as it climbs.
        const dry = smoothstep(0.5, 1.3, h.add(fine.mul(0.2)).add(mid.mul(0.25))).mul(float(1).sub(z.y)).toVar()
        const soft = float(1).sub(dry).toVar()

        // The mud's own lie, too small for the ground's mesh: the ground's 0.7 a metre noise and its
        // close relief (noise to 23 a metre), both of which the pixel has already and both of which
        // are in the ground's normal. Water stands where this is low, so a pool has bays and spits
        // that follow the relief the eye can see, and nothing here is a pattern of its own.
        const lobes: GroundNode = float(o.close).mul(S.closeLie).toVar()
        const micro: GroundNode = fine.mul(0.5).add(lobes).toVar()

        // A film of water where the mud lies under the level the water stands at: over half of
        // it at the water's edge, a fifth 30 cm up, none a metre up, none on a slope. `depth` is
        // how far under that level this point lies. Past where a pool is a pixel wide it is the
        // same share of an even sheen.
        const level: GroundNode = mix(0.06, -0.46, smoothstep(0, 1.2, h).sqrt()).toVar()
        const depth: GroundNode = level.sub(micro).toVar()
        // It thins out to damp mud at its margin: an edge cut clean read as a shape
        // laid on the ground.
        const pool = smoothstep(-0.06, 0.16, depth)
        const even = smoothstep(-0.34, 0.34, level).mul(0.8)
        const pools = float(1).sub(smoothstep(0.3, 0.9, foot.mul(1.1)))
        const film = mix(even, pool, pools).mul(flat).mul(bare).toVar()

        // The drift line: stems lie thick in a band at high water and thin out above it.
        const hd = h.add(mid.mul(0.16)).add(fine.mul(0.05)).toVar()
        const driftBand = smoothstep(S.drift[0] - 0.09, S.drift[0], hd).mul(float(1).sub(smoothstep(S.drift[1], S.drift[1] + 0.16, hd))).toVar()
        const strewn = max(driftBand,smoothstep(S.drift[1], S.drift[1] + 0.5, hd).mul(0.22).mul(float(1).sub(smoothstep(2.2, 3.2, hd)))).toVar()

        // In headlights the light comes from behind the eye: a groove's near wall is black and its
        // far wall bright, which the eye takes for a cord lit from above. So after dark the cracks and
        // pits have no relief and are told by their darkness.
        const carved: GroundNode = float(o.day).toVar()
        const height = float(0).toVar()
        // Damp crust is darker than dry, and mud darkens slowly toward a pool: its edge is told by
        // what the water mirrors, not by an outline.
        const tone = dry.sub(0.55).mul(0.3).mul(z.x).sub(smoothstep(-0.32, 0.05, depth).mul(soft).mul(0.14)).toVar()
        // What the near detail adds to the tone: none of it shows through a film of water.
        const marks = float(0).toVar()
        // From far off the drift line is a pale, patchy band of chaff.
        const litter = strewn.mul(0.5).mul(smoothstep(-0.7, 0.5, fine.add(mid.mul(0.6)))).toVar()

        const near = float(1).sub(smoothstep(S.reach * 0.65, S.reach, o.dist)).mul(o.amount).toVar()
        const cellPixel = foot.mul(S.plates).toVar()
        const plates = float(1).sub(smoothstep(0.15, 0.4, cellPixel)).mul(near).toVar()
        If(plates.greaterThan(0.002), () => {
          // One read of the cells, at a place bent a little so that no seam runs straight. The line
          // halfway between the nearest two sites is the seam between two plates of the crust: a
          // crack. At a site in soft mud, a pit.
          const flat2 = q.mul(S.plates).add(vec2(fine, mid).mul(0.8)).toVar()
          const uv = flat2.add(vec2(
            sin(flat2.y.mul(2.9).add(fine.mul(4))).mul(S.wander[0]).add(sin(flat2.y.mul(9.7).add(flat2.x.mul(3.1))).mul(S.wander[1])),
            sin(flat2.x.mul(2.3).sub(mid.mul(7))).mul(S.wander[0]).add(sin(flat2.x.mul(8.3).sub(flat2.y.mul(4.3))).mul(S.wander[1])),
          )).toVar()
          const sites = nearestThree(uv)
          const nearest: GroundNode = sites.near.toVar()
          const cracked = smoothstep(0.1, 0.55, dry).toVar()
          const own = fract(sites.a.z.mul(9.7)).toVar()
          // The plate's edge is the nearer of its seams with the two nearest plates.
          const seam2: GroundNode = sites.seam.toVar(), seam3: GroundNode = sites.seam3.toVar()
          const seam: GroundNode = min(seam2, seam3).toVar()
          // Toward the corner where three plates meet, a seam narrows to the wider of the two seams
          // it meets there: a crack keeps its width only where another as wide carries on, and
          // otherwise dies away to a point. Where the third plate is about to change, no narrowing.
          const settled: GroundNode = smoothstep(0, 0.12, sites.sure).toVar()
          const clear: GroundNode = float(1).sub(float(1).sub(smoothstep(0, S.taper, sites.corner)).mul(settled)).toVar()
          const open2: GroundNode = seamOpens(sites.a, sites.b).toVar(), open3: GroundNode = seamOpens(sites.a, sites.c).toVar(), open23: GroundNode = seamOpens(sites.b, sites.c).toVar()
          // The width passes from one seam's to the other's over a few centimetres, so nothing
          // jumps where the second nearest plate changes.
          const open: GroundNode = mix(
            mix(min(open3, max(open2, open23)), open3, clear),
            mix(min(open2, max(open3, open23)), open2, clear),
            smoothstep(-0.06, 0.06, seam3.sub(seam2)),
          ).toVar()
          // Farther off the lips go first, then the small cracks, then the relief of the main
          // cracks, whose dark lines are left: far mud is smooth plates, not noise. A lip dies
          // before a corner, and most plates barely curl: the driest do.
          const lipSeen = float(1).sub(smoothstep(0.02, 0.07, cellPixel)).mul(mix(1, smoothstep(0.08, 0.3, sites.corner), settled))
          const curls: GroundNode = smoothstep(0.7, 1.15, dry.add(own.sub(0.5).mul(0.8))).mul(0.88).add(0.12).mul(lipSeen).toVar()
          const smallSeen = mix(float(1).sub(smoothstep(0.05, 0.13, cellPixel)), 1, smoothstep(0.5, 0.8, open))
          const reliefSeen = float(1).sub(smoothstep(0.06, 0.16, cellPixel))
          // A crack is not one width along its length: it swells and pinches with the mud's lie.
          const wide = open.mul(open).mul(S.crackWidth).add(0.008).mul(dry.mul(0.6).add(0.6)).mul(lobes.mul(8).add(1).clamp(0.4, 1.9)).toVar()
          // A crack finer than a pixel is drawn a pixel wide and that much fainter.
          // A groove carries relief only where it is a few pixels wide: a finer one is a dark line.
          const grooved = smoothstep(0.6, 2.2, wide.div(max(cellPixel, 1e-5))).toVar()
          const crack = float(1).sub(smoothstep(wide.mul(0.35), wide.add(cellPixel.mul(1.4)), seam))
            .mul(cracked).mul(smoothstep(0, 0.2, open).mul(0.55).add(0.45)).mul(wide.div(wide.add(cellPixel))).mul(smallSeen).toVar()
          // The bottom of a wide crack is in the dark.
          const core = float(1).sub(smoothstep(0, wide.mul(0.6), seam)).mul(open).mul(cracked).mul(grooved).toVar()
          // A plate dishes: it lifts from its middle to its edge at an open crack, with a low rim at the lip.
          const curl = float(1).sub(smoothstep(0.03, 0.42, seam)).mul(cracked).mul(float(1).sub(crack)).mul(open.mul(0.75).add(0.25)).mul(curls).toVar()
          const rim = smoothstep(wide, wide.add(0.025), seam).mul(float(1).sub(smoothstep(wide.add(0.025), wide.add(0.14), seam))).mul(open).mul(open).mul(cracked).mul(curls).toVar()
          // Each plate its own tone; each pit its own size, most of them small.
          const reach2 = own.mul(own).mul(own).mul(0.075).add(0.006).toVar()
          // A pit is gone before it is finer than a pixel.
          // One dry plate in sixteen has a pit too.
          const holed = step(1 - S.pits, sites.a.z).mul(mix(step(0.94, sites.a.z).mul(0.7), 1, soft)).mul(float(1).sub(smoothstep(0.4, 2.5, cellPixel.mul(cellPixel).div(reach2)))).toVar()
          // No pit is round: each is drawn out its own way.
          const drawn: GroundNode = sites.a.xy.dot(vec2(fract(own.mul(5.7)), fract(own.mul(3.1))).sub(0.5).mul(2.2)).toVar()
          const pitAt: GroundNode = nearest.add(drawn.mul(drawn)).toVar()
          const pit = float(1).sub(smoothstep(reach2.mul(0.45), reach2, pitAt)).mul(holed).toVar()
          const lip = smoothstep(reach2, reach2.mul(1.3), pitAt).mul(float(1).sub(smoothstep(reach2.mul(1.3), reach2.mul(2.6), pitAt))).mul(holed)
          height.addAssign(curl.mul(grooved.mul(0.6).add(0.4)).add(rim.mul(grooved).mul(0.3)).mul(S.curl).sub(crack.mul(open.mul(open).mul(1.3).add(0.3)).mul(reliefSeen).mul(grooved).mul(S.crackDepth)).sub(pit.mul(S.pitDepth)).add(lip.mul(S.pitDepth * 0.15)).mul(plates).mul(carved))
          marks.addAssign(curl.mul(0.2).add(rim.mul(0.1)).sub(crack.mul(float(0.86).sub(float(o.day).mul(0.24)))).sub(core.mul(0.3)).sub(pit.mul(0.3)).add(own.sub(0.5).mul(0.22).mul(cracked)).mul(plates))

          // Ripples on the high spots of the wet mud, clear of the pools: two trains of them a few
          // degrees apart, so they fork and die out, and both meander.
          const rippled = float(1).sub(smoothstep(0.25, 0.75, foot.mul(S.ripple * 1.6))).mul(near).mul(soft).mul(smoothstep(0.1, 0.5, fine)).mul(smoothstep(0.05, 0.2, depth.negate())).toVar()
          const wobble = nearest.mul(3).add(sin(flat2.y.mul(1.3).add(flat2.x.mul(0.7))).mul(2.2)).add(sin(flat2.x.mul(2.1).sub(flat2.y.mul(1.7))).mul(1.3)).toVar()
          const wave = sin(q.x.mul(S.ripple * 5.1).add(q.y.mul(S.ripple * 3.6)).add(fine.mul(6.5)).add(mid.mul(21)).add(wobble))
            .add(sin(q.x.mul(S.ripple * 6.6).add(q.y.mul(S.ripple * 2.3)).sub(fine.mul(4)).add(mid.mul(9)).sub(wobble.mul(0.6)))).mul(0.5).toVar()
          height.addAssign(wave.mul(S.rippleHeight).mul(rippled))
          marks.addAssign(wave.mul(0.03).mul(rippled))
        })

        // Single dead stems and leaves, where one is wider than a pixel.
        const stems: GroundNode = float(1).sub(smoothstep(S.stemFade[0], S.stemFade[1], foot)).mul(near).toVar()
        If(stems.greaterThan(0.002).and(strewn.greaterThan(0.004)), () => {
          const read: GroundNode = stemsLaid(q.add(vec2(fine, mid).mul(0.05)), mix(0.1, 0.95, strewn), foot).toVar()
          // Some are bleached and some are rotting; the chaff between them is thinner than it looked from far off.
          // A stem is a little darker toward its edges, which rounds it.
          litter.assign(mix(litter, max(read.x.mul(read.z.mul(0.45).add(0.55)).mul(read.y.mul(0.2).add(0.8)), litter.mul(0.6)), stems))
        })

        const lying = float(1).sub(film)
        // Under a film the surface is the water's: level with the pool's edge, whose lie flattens with the mud's.
        const raised: GroundNode = height.mul(lying).mul(bare).add(film.mul(level).mul(S.lie).mul(pools).mul(o.relief))
        out.assign(vec4(
          raised,
          tone.add(marks.mul(lying)).mul(bare),
          film,
          litter.mul(lying).mul(bare),
        ))
      })
    })
    return out
  })()
}
