import { Fn, If, cameraPosition, dot, float, int, max, min, mix, select, sin, smoothstep, struct, vec2, vec3, vec4 } from 'three/tsl'
import type { GroundNode } from './material'
import { fireFlowRelief } from './fireGround'
import { fireShells, phoneFireShells } from './fireShell'
import {
  PACK_ROLE_COVER, PACK_ROLE_LOOSE, PACK_ROLE_SHORE, PACK_ROLE_WALL, packAlbedoLayer, packNormalLayer,
  TERRAIN_PBR_PACKS, type LayeredGroundLook, type TerrainPbrPackId,
} from './pbrTerrainPackRegistry'
import { luma, sampleAlbedoGrad, sampleNormRoughGrad, terrainPbrPackNode } from './pbrTerrainPacks'

/**
 * Layered ground shading for a biome ground pack (#926): the pack's four roles laid over the
 * generated ground by height over the water and by slope.
 *
 *   ground cover   everywhere above the shore (the base)
 *   shore or bed   from the sea bed up to the top of the beach
 *   loose rock     on the slopes under a wall, and cropping out of the shore round the waterline
 *   wall rock      on steep faces, projected from the sides so it never stretches; the generated
 *                  beds, ledges and joints stay the cliff, and the photograph is the detail in them
 *
 * A biome can place the first three itself (`zones`); wall rock always follows slope.
 *
 * Which surfaces those are, how large they tile and what colour they average to is the pack's
 * data (`LayeredGroundLook` in pbrTerrainPackRegistry.ts); nothing here names a biome.
 *
 * A photograph is read as contrast round its own average, so all its grain, chips and stains
 * survive, and the average it is given is ours: `share` of it is the layer's `colour`, the rest
 * the generated ground's own colour with its broad patches, wet shore and height tones. `hue` is
 * how much of the photograph's own change of hue is kept beside its light and dark. Only the
 * average is matched. The pack off, failed or still loading is exactly the generated ground.
 *
 * Every lookup uses the seam-shifted position (#784) and explicit gradients, so the taps are
 * legal inside the branches that skip a layer where it has no weight.
 *
 * Each read is written once for each thing that uses it, and one that would not show is skipped: a copy
 * with no part in the blend, a wall's side turned away, a role wholly under a later one.
 */
/** Where a biome that maps its own ground lays the three flat roles. */
export interface LayeredGroundZones {
  /**
   * (position, height over the water, slope, the `mid` field) to vec4(loose, shore, wet, cover).
   * Loose, shore and cover add up to 1; wet is how wet the ground is whatever lies there.
   */
  readonly at: (at: GroundNode, aboveWater: GroundNode, slope: GroundNode, mid: GroundNode) => GroundNode
  /** The photographs lose their grain and relief over this many metres under water. */
  readonly drowned: number
}

export interface LayeredGroundInputs {
  /** World position, and the same position shifted for the world seam (shadeAt). */
  p: GroundNode
  pN: GroundNode
  /** Screen derivatives of the world position. */
  dpx: GroundNode
  dpy: GroundNode
  /** World-space surface normal. */
  normal: GroundNode
  /** Height over the water in metres, negative on the bed. */
  aboveWater: GroundNode
  /** The ground's shared noise fields, about -1..1: 80 m, 11 m and 1.5 m across. */
  big: GroundNode
  mid: GroundNode
  fine: GroundNode
  /** Where this point lies in the generated cliff's rock beds, counted in beds: the whole part is the bed's number (cliffGeology.ts). */
  bed: GroundNode
  /** How far from a bed's edge the wall's photograph is whole again, in beds. */
  bedFade: GroundNode
  /** Whether the generated cliff draws its beds: known when the ground is built, or a test where a level can hide them in play. */
  bedsDrawn: boolean | GroundNode
  /** 1 where the pack may show, 0 on roads and pads and until the pack is resident. */
  natural: GroundNode
  /** Wet shore amount 0..1. */
  wet: GroundNode
  /** The generated ground colour this is laid over. */
  generated: GroundNode
  /** The generated ground's roughness. */
  generatedRoughness: GroundNode
  /** Broad and close taps together (tiers that can afford them); otherwise one scale at a time. */
  rich: boolean
  /** Left out, height and slope place the flat roles by the look's own bands. */
  zones?: LayeredGroundZones
  /** Authored flows carry roughness and relief together. The world decides where the rough surface breaks through. */
  flow?: { broken: GroundNode; coverDetail: GroundNode; fold: GroundNode; polish: number; grainRough: number; foot: GroundNode }
}

export interface LayeredGroundResult {
  /** The finished colour: the layers on natural ground, the generated colour on roads and pads. */
  colour: GroundNode
  /** World-space normal perturbation, to be projected onto the surface. */
  normalDelta: GroundNode
  /** The finished roughness, as the colour. */
  roughness: GroundNode
  /** How much of the normal to use over the generated ground's. */
  weight: GroundNode
  /** Direction across the sharpest exposed cut, scaled by its pixel coverage. */
  rim: GroundNode | null
}

/**
 * The roughest a photograph may leave ground that is smoother than this without it.
 *
 * Matt ground gives up its share of the sky's reflection between 0.45 and 0.72 (`matteDielectricSpecular`, #1322).
 * Broken rock laid matt over Fire's glass lost all of it and showed as a black stain with a torn edge on every hill.
 * At 0.4 it keeps the whole share. At 0.5 a glass slope still stood 22 percent too dark at dusk within 14 m, and
 * brighter gravel did not mend that; the noon glare on that slope is no larger at 0.4 than at 0.5. Ground that is
 * rougher by itself keeps its own.
 *
 * The price: gravel over glossy ground reads the sky's reflection again, as that ground does without photographs. The
 * 1 ms or so measured for the packs on a Pixel 11 Pro at Tropic's cliff was taken before this and is not all of it now.
 */
export const PHOTO_ROUGHEST = 0.4

/**
 * The roughness a photograph leaves: its own (`photo`), held to what the generated ground under it (`own`) allows.
 * The floor of 0.3 never lies above the ground's own: over polished glass it spread the sun's highlight across a wall.
 * Where the ground is `wet`, 0 to 1, water lies over the grain and the ground keeps its own sheen: a photograph's
 * roughness spread the low sun's narrow glint on wet sand until it was gone. Written once for the shader and for the test.
 */
export function photoRoughness<T>(photo: T, own: T, wet: T, min: (a: T, b: T | number) => T, max: (a: T, b: T | number) => T, mix: (a: T, b: T, t: T) => T): T {
  return mix(min(max(photo, min(own, 0.3)), max(own, PHOTO_ROUGHEST)), own, wet)
}

/** How much of a photograph's relief water takes away. With all of it left, a wet shore glittered in low sun. */
const WET_FLATTENS = 0.7

const LaidGround = struct({ colour: 'vec3', tilt: 'vec4', weight: 'float' }, 'LaidGround')
// Rim XY holds the near cut direction. Z carries the distant crown coverage.
const LaidGlass = struct({ colour: 'vec3', tilt: 'vec4', weight: 'float', rim: 'vec3' }, 'LaidGlass')

type Role = typeof PACK_ROLE_WALL | typeof PACK_ROLE_LOOSE | typeof PACK_ROLE_SHORE | typeof PACK_ROLE_COVER

/** A plane a photograph is read on: where a point or a gradient falls in it, where the read starts, and which way in the world an image's tilt (red along its columns, green up it) leans. */
interface Plane {
  readonly on: (v: GroundNode) => GroundNode
  readonly start: readonly [number, number]
  readonly lean: (tilt: GroundNode) => GroundNode
}
/**
 * The sides of a wall, seen along x, y and z. Images stand upright on it: their rows run down the wall. Each
 * side starts elsewhere in the tile: read from the same place, the two sides of a face between them are
 * mirror images of each other.
 */
const SIDES: readonly Plane[] = [
  { on: v => vec2(v.z, v.y.negate()), start: [0.37, 0.61], lean: t => vec3(0, t.y, t.x) },
  { on: v => vec2(v.x, v.z), start: [0.71, 0.13], lean: t => vec3(t.x, 0, t.y.negate()) },
  { on: v => vec2(v.x, v.y.negate()), start: [0, 0], lean: t => vec3(t.x, t.y, 0) },
]
const FLAT: Plane = { on: v => vec2(v.x, v.z), start: [0, 0], lean: t => vec3(t.x, 0, t.y.negate()) }
/** Flat ground turned 42 degrees, so a close tile's repeat never lines up with the broad one. */
const TURNED: Plane = {
  on: v => vec2(v.x.mul(0.74).sub(v.z.mul(0.67)), v.x.mul(0.67).add(v.z.mul(0.74))),
  start: [0, 0],
  lean: t => vec3(t.x.mul(0.74).sub(t.y.mul(0.67)), 0, t.x.mul(-0.67).sub(t.y.mul(0.74))),
}

/** A number of a look, or the same held in a uniform: a plant's foot is painted by one shader in every world (`footGround`). */
type Look = number | GroundNode
type Pair = readonly [Look, Look]
/** The part of a look that says where its flat roles lie. */
export interface FlatRoleBands {
  readonly shoreTop: Pair
  readonly looseSlope: Pair
  readonly looseStrength: Look
  readonly tideRock: Pair
  readonly tideRockStrength: Look
}
const plus = (v: Look, by: number): Look => (typeof v === 'number' ? v + by : v.add(by))

/** How much of the ground is wall rock. `fields` is the shared noise: broad, middle and fine. */
const wallShare = ([from, to]: Pair, slope: GroundNode, fields: GroundNode): GroundNode =>
  smoothstep(from, to, slope.add(fields.y.mul(0.03)).add(fields.z.mul(0.015)))

/** How much loose rock lies at a place, and how much shore under it. Ground cover has the rest. `zone` is the biome's own map, `broken` Fire's. */
function flatShares(look: FlatRoleBands, { h, slope, fields, wall, zone, broken }: {
  h: GroundNode; slope: GroundNode; fields: GroundNode; wall: GroundNode; zone?: GroundNode | null; broken?: GroundNode
}): { loose: GroundNode; shore: GroundNode } {
  const scree = smoothstep(look.looseSlope[0], look.looseSlope[1], slope.add(fields.z.mul(0.02))).mul(look.looseStrength)
  const tideBand = smoothstep(look.tideRock[0], plus(look.tideRock[0], 0.8), h).mul(float(1).sub(smoothstep(plus(look.tideRock[1], -0.6), look.tideRock[1], h)))
  const tidePatch = smoothstep(0.05, 0.5, fields.x.mul(0.6).add(fields.y.mul(0.5)))
  const loose = broken ? select(wall.lessThan(1), broken, float(0)).toVar()
    : (zone ? zone.x : max(scree, tideBand.mul(tidePatch).mul(look.tideRockStrength))).mul(float(1).sub(wall)).clamp(0, 1).toVar()
  // Loose rock is laid over the shore, so a mapped shore is its share of what the loose rock leaves.
  const shore = (zone
    ? zone.y.div(max(float(1).sub(zone.x), 1e-3)).clamp(0, 1)
    : float(1).sub(smoothstep(look.shoreTop[0], look.shoreTop[1], h.add(fields.y.mul(0.35)).add(fields.z.mul(0.12))))).toVar()
  return { loose, shore }
}

/**
 * What the layers average to at a place, for a plant's foot (#1067): the ground beside it takes a share of the loose
 * rock's and the shore's own colours, and a root that kept the generated colour stood on a pale beach in a dark ring.
 * Their grain is not in it, and ground cover and wall rock must keep the generated colour (a `share` of 0).
 * `shore` and `loose` are each layer's colour with its share.
 */
export function flatGroundColour(generated: GroundNode, look: FlatRoleBands & {
  readonly wallSlope: Pair; readonly wetDarken: GroundNode; readonly shore: GroundNode; readonly loose: GroundNode
}, { h, slope, fields, wet }: { h: GroundNode; slope: GroundNode; fields: GroundNode; wet: GroundNode }): GroundNode {
  const gen = vec3(generated).toVar()
  const wall = wallShare(look.wallSlope, slope, fields).toVar()
  const { loose, shore } = flatShares(look, { h, slope, fields, wall })
  const wetOwn = float(1).sub(wet.mul(look.wetDarken)).toVar()
  const lay = (under: GroundNode, own: GroundNode, mask: GroundNode): GroundNode =>
    mix(under, mix(gen, own.xyz.mul(wetOwn), own.w), smoothstep(0.2, 0.8, mask))
  return mix(lay(lay(gen, look.shore, shore), look.loose, loose), gen, smoothstep(0.2, 0.8, wall))
}

/**
 * One read of a flat role's close tile as contrast round its own average, for a plant's foot (#1067): the grain the ground
 * beside it shows within some 14 m, in the same place, at the same size and turned the same way. `at` is the
 * seam-shifted world position and `dx` and `dy` its screen derivatives. The ground also bends its rows by two noises,
 * 6 cm at most on the Mire; they are left out here.
 */
export function flatPhotograph(packId: TerrainPbrPackId, role: typeof PACK_ROLE_COVER | typeof PACK_ROLE_SHORE | typeof PACK_ROLE_LOOSE, at: GroundNode, dx: GroundNode, dy: GroundNode): GroundNode {
  const { ground } = TERRAIN_PBR_PACKS[packId]
  if (ground.kind !== 'layered') return vec3(1)
  const { look } = ground, scale = 1 / look.tile[role][1]
  const on = (v: GroundNode) => TURNED.on(v).mul(scale)
  const detail = sampleAlbedoGrad(terrainPbrPackNode(packId), on(at), on(dx), on(dy), int(packAlbedoLayer(role)))
    .mul(vec3(...look.mean[role].map(m => 1 / m) as [number, number, number])).toVar()
  return (look.hue[role] < 1 ? mix(vec3(luma(detail)), detail, look.hue[role]) : detail).clamp(0, 3.2)
}

export function pbrLayeredGroundSurface(packNode: GroundNode, look: LayeredGroundLook, input: LayeredGroundInputs): LayeredGroundResult {
  const { flow, p, pN, dpx, dpy, normal, aboveWater, big, mid, fine, bed, bedFade, bedsDrawn, natural, wet, generated, generatedRoughness, rich, zones } = input
  /** The roles in the order they are laid, each over the ones before it. */
  const roles: readonly Role[] = look.coverToWater ? [PACK_ROLE_COVER, PACK_ROLE_WALL] : [PACK_ROLE_COVER, PACK_ROLE_SHORE, PACK_ROLE_LOOSE, PACK_ROLE_WALL]

  const ground: GroundNode = Fn((): GroundNode => {
    // The generated colour and roughness are large graphs: evaluate each once, however many roles read it.
    const gen = vec3(generated).toVar()
    const genRough = float(generatedRoughness).toVar()
    const up = vec3(normal).normalize().toVar()
    const slope = float(1).sub(up.y).toVar()
    const h = float(aboveWater).toVar()
    const camD = cameraPosition.sub(p).length().toVar()
    // How much of the close tile shows, then of the relief of low ground, then of the relief of rock. A lean
    // tier swaps scales instead of adding them, so its close tile ends nearer.
    const fades = vec3(1).sub(smoothstep(vec3(rich ? 24 : 14, 120, 450), vec3(rich ? 80 : 40, 320, 1200), vec3(camD))).toVar()
    const near: GroundNode = fades.x
    const at = vec3(pN).toVar(), gx = vec3(dpx).toVar(), gy = vec3(dpy).toVar()
    const fields = vec3(big, mid, fine).toVar()

    // Where each role lies. Edges are broken by the shared fields, never straight contour lines.
    const wall = wallShare(look.wallSlope, slope, fields).toVar()
    const zone = zones && !look.coverToWater ? vec4(zones.at(at, h, slope, mid)).toVar() : null
    const wetK = (zone ? max(float(wet), zone.z) : float(wet)).clamp(0, 1).toVar()
    /** How much of the photographs shows: all of it, unless the biome's bed is drowned in silt. */
    const clear = zones ? smoothstep(-zones.drowned, 0, h).toVar() : null
    const weight = float(natural).clamp(0, 1).toVar()
    // A role wholly under a later one is not read: the ground cover first of all.
    const masks = new Map<Role, GroundNode>([[PACK_ROLE_WALL, wall]])
    if (look.coverToWater) masks.set(PACK_ROLE_COVER, select(wall.lessThan(1), 1, 0).toVar())
    else {
      const { loose, shore } = flatShares(look, { h, slope, fields, wall, zone, broken: flow?.broken })
      // A fully exposed flow needs no underlying cover or shore taps.
      const covered = flow ? max(wall, loose).toVar() : wall
      masks.set(PACK_ROLE_LOOSE, loose).set(PACK_ROLE_SHORE, select(covered.lessThan(1), shore, 0).toVar())
      masks.set(PACK_ROLE_COVER, select(max(shore, covered).lessThan(1), 1, 0).toVar())
    }

    // Read before any branch: other terms of the ground read the same beds outside this one.
    const drawn = typeof bedsDrawn === 'boolean' ? null : bedsDrawn, bedded = !!bedsDrawn
    const inBeds = bedded ? float(bed).toVar() : float(0), edgeOfBed = bedded ? float(bedFade).toVar() : float(1)

    const colour = vec3(gen).toVar()
    const rim = flow ? vec3(0).toVar() : null
    const tilt = vec4(0, 0, 0, genRough).toVar()
    If(weight.greaterThan(0.002), () => {
      // A slow warp from the shared fields bends the rows of a repeat.
      const warp = fields.x.mul(vec2(0.18, -0.08)).add(fields.y.mul(vec2(0.06, 0.14))).toVar()
      // No visible repeat: a broad tile is drawn from two shifted copies, and the pair in use changes
      // every few metres with the shared fields. Between changes one copy is read, not two.
      // A tall wall shows a small tile many times over, and those fields give it only two or three shifts, so
      // the copies line up into stripes. There every rock bed starts elsewhere, and the pair changes sooner
      // along it. The seam between two beds falls on the generated bed line. No tap is added.
      // Where the cliff draws no beds (a phone below High) such a seam would rule level lines of its own: there the
      // pair changes with the place on the wall instead, up it and along it, and one copy fades into the next.
      const turns = fields.x.mul(4).add(fields.y.mul(vec2(3, 9))).toVar()
      if (drawn || !bedded) {
        const climb = dot(at, vec3(0.55, 0.7, 0.35)).div(look.tile[0])
        turns.y.addAssign(drawn ? select(drawn, float(0), climb) : climb)
      }
      const copies = turns.floor().toVar()
      if (bedded) copies.y.addAssign(drawn ? select(drawn, inBeds.floor().mul(5), float(0)) : inBeds.floor().mul(5))
      const betweens = turns.fract().toVar()
      // A wall's two copies overlap over a third of the way, for every place where both show reads both.
      betweens.y.assign(betweens.y.sub(0.5).mul(3).add(0.5).clamp(0, 1))
      // Fire keeps the wall normal at distance and retires the colour
      // sample instead. A mean colour is safe where a mean gloss is not.
      const wallRelief = float(1).sub(smoothstep(50, 90, camD)).toVar()
      // A wall is read from the sides it faces. Two sides averaged wash each other out, so the blend is
      // narrow (the normal's eighth power, less a quarter of the whole), and a side left with no weight is not
      // read. The largest of three shares is a third at least, so one side always stays.
      const up2 = up.mul(up), up4 = up2.mul(up2), up8 = up4.mul(up4).toVar()
      const cut = max(up8.div(dot(up8, vec3(1))).sub(0.25), vec3(0)).toVar()
      const facing: GroundNode = cut.div(max(dot(cut, vec3(1)), 1e-4)).toVar()

      const wetOwn = look.wetDarken > 0 ? float(1).sub(wetK.mul(look.wetDarken)).toVar() : null
      const laid = vec3(0).toVar(), laidTilt = vec4(0).toVar()
      // The three low layers turn the same coordinates and gradients. Their scales
      // differ, but the rotation and the broad tile's shift are common to all three.
      const broadStart = () => warp.mul(0.3).add(sin(copies.x.mul(vec2(3, 7)).add(vec2(1, 2))).mul(0.5))
      const turned = !look.coverToWater ? [at, gx, gy].map(() => vec2(0).toVar()) : null
      const flatStart = turned && !rich && !flow ? vec2(0).toVar() : null
      if (turned) If(wall.lessThan(1), () => {
        turned[0].assign(TURNED.on(at))
        turned[1].assign(TURNED.on(gx))
        turned[2].assign(TURNED.on(gy))
        if (flatStart) If(near.lessThan(1), () => { flatStart.assign(broadStart()) })
      })

      /** One read of a role on a plane: its colour added to `colour` where `seen`, its tilt and roughness to `tilt` where `tilts`, each times `share`. */
      const read = (role: Role, plane: Plane, scale: number, start: GroundNode, to: { colour?: GroundNode; seen?: GroundNode; tilt?: GroundNode; share?: GroundNode; tilts?: GroundNode }) => {
        const part = (v: GroundNode): GroundNode => (to.share ? v.mul(to.share) : v)
        const [point, x, y] = plane === TURNED && turned ? turned : [plane.on(at), plane.on(gx), plane.on(gy)]
        const site = point.mul(scale)
        const uv = (plane.start[0] || plane.start[1] ? site.add(vec2(...plane.start)) : site).add(start).toConst()
        const dx = x.mul(scale).toConst(), dy = y.mul(scale).toConst()
        const colour = () => { to.colour.addAssign(part(sampleAlbedoGrad(packNode, uv, dx, dy, int(packAlbedoLayer(role))))) }
        if (to.colour) {
          if (to.seen) If(to.seen, colour)
          else colour()
        }
        if (!to.tilt) return
        const lean = () => {
          const nr: GroundNode = vec3(sampleNormRoughGrad(packNode, uv, dx, dy, int(packNormalLayer(role)))).toConst()
          // Its average lean comes off, so a photograph roughens a slope and never tips it.
          const [red, green] = look.lean[role]
          const xy = nr.xy.mul(2).sub(vec2(1 + red, 1 + green)).toConst()
          const tilt = plane.lean(xy)
          to.tilt.addAssign(part(vec4(tilt, nr.z)))
        }
        if (to.tilts) If(to.tilts, lean)
        else lean()
      }

      // The ridges reveal compression blocks at the tyre. Evaluate
      // each shell's slope once for all ground layers.
      // Steep cliffs keep the pack's three projections.
      const shell = flow ? vec4(0).toVar() : null
      const local = shell ? smoothstep(13, 18, camD).oneMinus().mul(wall.oneMinus()).toVar() : null
      if (shell && flow && local) If(local.greaterThan(0), () => {
        const slope = (rich ? fireShells : phoneFireShells)(at.xz, flow.foot, flow.fold).toVar()
        rim?.assign(vec3(slope.zw.mul(local).mul(weight).mul(smoothstep(.018, .055, flow.foot).oneMinus()), 0))
        // The cover and loose glass both have median roughness 0.29.
        shell.assign(vec4(slope.x, 0, slope.y, fields.z.mul(.067).add(.294)))
      })

      for (const role of roles) {
        const mask: GroundNode = masks.get(role)
        If(mask.greaterThan(0.002), () => {
          const even = vec3(...look.mean[role].map(m => 1 / m) as [number, number, number]), own = vec3(...look.colour[role])
          const first: GroundNode = vec3(0).toVar(), second: GroundNode = vec3(0).toVar()
          const secondTilt: GroundNode = vec4(0).toVar()
          let detail: GroundNode, tilted: GroundNode
          /** Both shifted copies of a tile as contrast round the layer's own average (1 where it equals it), each read only where it shows. */
          const copiesOf = (between: GroundNode, copy: GroundNode, one: (shift: GroundNode, second: boolean) => void): GroundNode => {
            const shiftOf = (i: GroundNode) => sin(i.mul(vec2(3, 7)).add(vec2(1, 2))).mul(0.5)
            If(between.lessThan(0.87), () => { one(shiftOf(copy), false) })
            If(between.greaterThan(0.13), () => { one(shiftOf(copy.add(1)), true) })
            // Where two copies meet, the stronger grain of the two crosses first, so the join follows the surface.
            const lead: GroundNode = luma(first.sub(second).mul(even)).mul(0.3).clamp(-0.12, 0.12)
            return mix(first, second, smoothstep(0.25, 0.75, between.sub(lead))).mul(even)
          }
          const strength = flow && role === PACK_ROLE_COVER ? flow.coverDetail : null
          if (role === PACK_ROLE_WALL) {
            // One tile of a few metres: anything broader is the generated cliff's to draw. Far off, the mips
            // bring it to its average and the generated cliff stands alone.
            const firstTilt: GroundNode = vec4(0).toVar()
            detail = copiesOf(betweens.y, copies.y, (shift, isSecond) => {
              const start = warp.mul(0.05).add(shift).toConst()
              ;([facing.x, facing.y, facing.z] as GroundNode[]).forEach((share, side) => {
                If(share.greaterThan(0), () => {
                  read(role, SIDES[side], 1 / look.tile[role], start, {
                    colour: isSecond ? second : first, tilt: isSecond ? secondTilt : firstTilt, share,
                    seen: flow ? wallRelief.greaterThan(0) : undefined,
                    tilts: flow ? undefined : wallRelief.greaterThan(0),
                  })
                })
              })
            }).toVar()
            // The grain drops to a third at a bed's edge, so the photograph of one bed never meets the next one's in
            // a hard line and the generated bed line stands clear. None at all showed close up on a phone as a
            // stripe of plain rock, wherever the cliff draws no line at that edge.
            // A cliff that draws no beds keeps all of it: the drop would be a level bar, dark in low sun.
            const through = inBeds.fract().toConst()
            const whole = smoothstep(0.2, 1, min(through, float(1).sub(through)).div(edgeOfBed)).mul(0.65).add(0.35)
            const inside = (!bedded ? float(1) : drawn ? select(drawn, whole, float(1)) : whole).toVar()
            detail.assign(mix(vec3(1), detail, flow ? inside.mul(wallRelief) : inside))
            const wallTilt: GroundNode = mix(firstTilt, secondTilt, smoothstep(0.25, 0.75, betweens.y)).toConst()
            // Rock keeps its generated roughness, as it keeps its colour: every bed has its own, and in low sun
            // that sheen is most of what tells one bed from the next. The photograph only breaks it up.
            tilted = flow ? vec4(wallTilt.xyz.mul(inside), wallTilt.w)
              : vec4(wallTilt.xyz.mul(inside), genRough.add(wallTilt.w.sub(look.wallRoughness).mul(inside).mul(wallRelief)))
          } else {
            const broad = 1 / look.tile[role][0], close = 1 / look.tile[role][1]
            // Low ground takes its relief from the close tile alone, where it is seen.
            if (flow) {
              // Trade one colour lookup for the common grain below. On the
              // phone the close tone comes from the skin's mapped roughness.
              // A broad sample replaces it as the small folds disappear.
              If(near.lessThan(1), () => {
                read(role, FLAT, broad, warp.mul(.44), { colour: first })
              })
              read(role, TURNED, close, warp.mul(.41), {
                colour: rich ? second : undefined, tilt: secondTilt,
                seen: local ? near.greaterThan(0).and(local.lessThan(1)) : near.greaterThan(0),
                tilts: local?.lessThan(1),
              })
              const skin = rich ? second.mul(even) : vec3(secondTilt.w.sub(flow.polish).mul(2.3).add(1).clamp(.46, 1.8))
              if (shell && local) secondTilt.assign(mix(secondTilt, shell, local))
              const face = shell && local ? mix(skin, vec3(fields.z.mul(.31).add(1)), local) : skin
              detail = mix(first.mul(even), face, near).toVar()
            } else if (rich) {
              detail = copiesOf(betweens.x, copies.x, (shift, isSecond) => {
                read(role, FLAT, broad, warp.mul(0.3).add(shift), { colour: isSecond ? second : first })
              }).toVar()
              const third: GroundNode = vec3(0).toVar(), shows = near.greaterThan(0.01)
              read(role, TURNED, close, warp.mul(.12), { colour: third, seen: shows, tilt: secondTilt })
              // The close tile is multiplied into the broad one, which is eased there so the pair is not harsher
              // than either photograph; averaging the two would wash both out.
              If(shows, () => {
                detail.assign(mix(vec3(1), detail, float(1).sub(near.mul(0.4))).mul(mix(vec3(1), third.mul(even), near.mul(0.85))))
              })
            } else {
              If(near.lessThan(1), () => {
                read(role, FLAT, broad, flatStart ?? broadStart(), { colour: first })
              })
              read(role, TURNED, close, warp.mul(.12), { colour: second, seen: near.greaterThan(0), tilt: secondTilt })
              detail = mix(first, second, near).mul(even).toVar()
            }
            tilted = secondTilt
          }
          if (strength) detail = mix(vec3(1), detail, strength.mul(.72).add(.28)).toVar()
          const grain: GroundNode = luma(detail).toConst()

          // The contrast over its average: a share of the layer's own colour, the rest the generated ground's.
          const seenHue: GroundNode = (look.hue[role] < 1 ? mix(vec3(grain), detail, look.hue[role]) : detail).clamp(0, 3.2)
          const under: GroundNode = look.share[role] > 0 ? mix(gen, wetOwn ? own.mul(wetOwn) : own, look.share[role]) : gen
          const dressed: GroundNode = min(under.mul(clear ? mix(vec3(1), seenHue, clear) : seenHue), vec3(0.92))
          const fade: GroundNode = role === PACK_ROLE_WALL ? (flow ? float(1) : wallRelief) : role === PACK_ROLE_LOOSE ? fades.z : fades.y
          const relief: GroundNode = vec4(tilted.xyz.mul((strength ? fade.mul(strength) : fade).mul(look.relief[role])), tilted.w)
          if (role === PACK_ROLE_COVER) {
            laid.assign(dressed)
            laidTilt.assign(relief)
            return
          }
          // A layer's edge follows its own surface: bright stones stand clear of the layer below and dark gaps fill first.
          const edge: GroundNode = smoothstep(0.2, 0.8, mask.add(grain.sub(1).clamp(-0.6, 0.6).mul(mask.mul(float(1).sub(mask))).mul(2.4)))
          laid.assign(mix(laid, dressed, edge))
          laidTilt.assign(mix(laidTilt, relief, smoothstep(0.2, 0.8, mask)))
        })
      }
      if (flow) {
        // The irregular beach fines break up the compression blocks at
        // wheel height. A single tap covers all flat layers, even a blend.
        const grainWeight = smoothstep(7, 14, camD).oneMinus().mul(wall.oneMinus())
        const close = (local ? grainWeight.mul(local.oneMinus()) : grainWeight).toVar()
        If(close.greaterThan(.001), () => {
          const grain = vec4(0).toVar()
          read(PACK_ROLE_SHORE, FLAT, 1 / 1.4, warp.mul(.18), { tilt: grain })
          laidTilt.addAssign(vec4(grain.xyz.mul(.38), grain.w.sub(flow.grainRough).mul(.32)).mul(close))
        })
      }
      // Roads and pads keep the generated colour and roughness. Mixed here so those large graphs are read once.
      colour.assign(mix(gen, laid, weight))
      const unflooded = float(1).sub(wetK.mul(WET_FLATTENS))
      const shape = flow ? fireFlowRelief(at, camD, fields, flow.foot, laidTilt.xyz, laidTilt.w) : null
      if (shape && rim) rim.z.assign(shape.flash.mul(weight))
      const rough = shape?.rough ?? photoRoughness<GroundNode>(laidTilt.w, genRough, wetK, min, max, mix)
      tilt.assign(vec4((shape?.tilted ?? laidTilt.xyz).mul(clear ? unflooded.mul(clear) : unflooded), mix(genRough, rough, weight)))
    })
    return rim ? LaidGlass(colour, tilt, weight, rim) : LaidGround(colour, tilt, weight)
  })().toVar()

  return {
    colour: ground.get('colour'),
    normalDelta: ground.get('tilt').xyz,
    roughness: ground.get('tilt').w,
    weight: ground.get('weight'),
    rim: flow ? ground.get('rim') : null,
  }
}
