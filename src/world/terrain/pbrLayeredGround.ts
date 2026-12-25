import { Fn, If, Loop, array, cameraPosition, dot, float, int, max, min, mix, renderGroup, select, sin, smoothstep, struct, uniform, vec2, vec3, vec4 } from 'three/tsl'
import type { GroundNode } from './material'
import {
  PACK_ROLE_COVER, PACK_ROLE_LOOSE, PACK_ROLE_SHORE, PACK_ROLE_WALL, packAlbedoLayer, packNormalLayer,
  type LayeredGroundLook,
} from './pbrTerrainPackRegistry'
import { luma, sampleAlbedoGrad, sampleNormRoughGrad } from './pbrTerrainPacks'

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
 * The read, the blend and the edge are each written once and looped over the roles, their two
 * reads and the sides of a wall. A phone's driver writes a shader out in full before it compiles
 * it, helpers and constant loops alike, and that wait is the last thing before a player can
 * drive. So the loops end at uniforms, whose values no compiler can know (`loopEnd`).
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
  /** Number of the rock bed here, a whole number that changes at the generated cliff's bed lines (cliffGeology.ts). */
  bed?: GroundNode
  /** 1 where the pack may show, 0 on roads and pads and until the pack is resident. */
  natural: GroundNode
  /** Wet shore amount 0..1. */
  wet: GroundNode
  /** The generated ground colour this is laid over. */
  generated: GroundNode
  /** Broad and close taps together (tiers that can afford them); otherwise one scale at a time. */
  rich: boolean
  /** Left out, height and slope place the flat roles by the look's own bands. */
  zones?: LayeredGroundZones
}

export interface LayeredGroundResult {
  /** The finished colour: the layers on natural ground, the generated colour on roads and pads. */
  colour: GroundNode
  /** World-space normal perturbation, to be projected onto the surface. */
  normalDelta: GroundNode
  roughness: GroundNode
  /** How much of the normal and roughness to use over the generated ground's. */
  weight: GroundNode
}

const ends = new Map<number, GroundNode>()
/** `count` as a loop's end that no compiler can see through, so the body is compiled once. */
const loopEnd = (count: number): GroundNode => {
  let end = ends.get(count)
  if (!end) ends.set(count, end = uniform(count, 'int').setGroup(renderGroup))
  return end
}

const LaidGround = struct({ colour: 'vec3', tilt: 'vec4', weight: 'float' }, 'LaidGround')

/**
 * The planes a photograph is read on: the direction its columns run and the one its rows run, each with
 * where the read starts. A tilt read from it points back along the same two. The sides of a wall come
 * first (seen along x, y and z), then flat ground, then flat ground turned 42 degrees, so that a close
 * tile's repeat never lines up with the broad one's.
 *
 * Images stand upright on a wall. Each side starts elsewhere in the tile: read from the same place, the
 * two sides of a face between them are mirror images of each other.
 */
const PLANES: readonly (readonly [columns: readonly [number, number, number, number], rows: readonly [number, number, number, number]])[] = [
  [[0, 0, 1, 0.37], [0, -1, 0, 0.61]],
  [[1, 0, 0, 0.71], [0, 0, 1, 0.13]],
  [[1, 0, 0, 0], [0, -1, 0, 0]],
  [[1, 0, 0, 0], [0, 0, 1, 0]],
  [[0.74, 0, -0.67, 0], [0.67, 0, 0.74, 0]],
]
const FLAT = 3, FLAT_TURNED = 4

export function pbrLayeredGroundSurface(packNode: GroundNode, look: LayeredGroundLook, input: LayeredGroundInputs): LayeredGroundResult {
  const { p, pN, dpx, dpy, normal, aboveWater, big, mid, fine, bed, natural, wet, generated, rich, zones } = input
  /** A mapped shore left to the generated ground: photographs lie on ground cover and wall rock only. */
  const ownShore = !!(zones && look.generatedShore)
  /** The roles in the order they are laid, each over the ones before it. */
  const roles = ownShore ? [PACK_ROLE_COVER, PACK_ROLE_WALL] : [PACK_ROLE_COVER, PACK_ROLE_SHORE, PACK_ROLE_LOOSE, PACK_ROLE_WALL]
  const perRole = (row: (role: number) => readonly [number, number, number, number]): GroundNode => array(roles.map(role => vec4(...row(role))))

  const ground: GroundNode = Fn((): GroundNode => {
    // The generated colour is a large graph: evaluate it once, however many roles read it.
    const gen = vec3(generated).toVar()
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
    const wall = smoothstep(look.wallSlope[0], look.wallSlope[1], slope.add(fields.y.mul(0.03)).add(fields.z.mul(0.015))).toVar()
    const zone = zones ? vec4(zones.at(at, h, slope, mid)).toVar() : null
    const wetK = (zone ? max(float(wet), zone.z) : float(wet)).clamp(0, 1).toVar()
    /** How much of the photographs shows: all of it, unless the biome's bed is drowned in silt. */
    const clear = zones ? smoothstep(-zones.drowned, 0, h).toVar() : null
    const weight = float(ownShore && zone ? float(natural).mul(max(wall, zone.w)) : natural).clamp(0, 1).toVar()
    // A role wholly under a later one is not read: the ground cover first of all.
    let masks: GroundNode
    if (ownShore) masks = vec2(select(wall.lessThan(1), 1, 0), wall).toVar()
    else {
      const scree = smoothstep(look.looseSlope[0], look.looseSlope[1], slope.add(fields.z.mul(0.02))).mul(look.looseStrength)
      const tideBand = smoothstep(look.tideRock[0], look.tideRock[0] + 0.8, h).mul(float(1).sub(smoothstep(look.tideRock[1] - 0.6, look.tideRock[1], h)))
      const tidePatch = smoothstep(0.05, 0.5, fields.x.mul(0.6).add(fields.y.mul(0.5)))
      const loose = (zone ? zone.x : max(scree, tideBand.mul(tidePatch).mul(look.tideRockStrength))).mul(float(1).sub(wall)).clamp(0, 1).toVar()
      // Loose rock is laid over the shore, so a mapped shore is its share of what the loose rock leaves.
      const shore = (zone
        ? zone.y.div(max(float(1).sub(zone.x), 1e-3)).clamp(0, 1)
        : float(1).sub(smoothstep(look.shoreTop[0], look.shoreTop[1], h.add(fields.y.mul(0.35)).add(fields.z.mul(0.12))))).toVar()
      masks = vec4(select(max(shore, wall).lessThan(1), 1, 0), select(wall.lessThan(1), shore, 0), loose, wall).toVar()
    }

    const colour = vec3(gen).toVar()
    const tilt = vec4(0, 0, 0, 0.9).toVar()
    If(weight.greaterThan(0.002), () => {
      // A slow warp from the shared fields bends the rows of a repeat.
      const warp = fields.x.mul(vec2(0.18, -0.08)).add(fields.y.mul(vec2(0.06, 0.14))).toVar()
      // No visible repeat: a broad tile is drawn from two shifted copies, and the pair in use changes
      // every few metres with the shared fields. Between changes one copy is read, not two.
      // A tall wall shows a small tile many times over, and those fields give it only two or three shifts, so
      // the copies line up into stripes. There every rock bed starts elsewhere, and the pair changes sooner
      // along it. The seam between two beds falls on the generated bed line. No tap is added.
      const bedShift = !!(look.bedShift && bed)
      const turns = fields.x.mul(4).add(fields.y.mul(vec2(3, bedShift ? 9 : 3))).toVar()
      const copies = (bedShift ? turns.floor().add(vec2(0, float(bed).mul(5))) : turns.floor()).toVar()
      const betweens = turns.fract().toVar()
      // A wall is read from the sides it faces. Two sides averaged wash each other out, so the blend is
      // narrow (the normal's eighth power, less a twentieth), and a side with almost no weight is not read.
      const up2 = up.mul(up), up4 = up2.mul(up2), up8 = up4.mul(up4).toVar()
      const cut = max(up8.div(dot(up8, vec3(1))).sub(0.05), vec3(0)).toVar()
      const facing: GroundNode = cut.div(max(dot(cut, vec3(1)), 1e-4)).toVar()

      // One over the layer's average, and how much of the colour below is its own.
      const evens = perRole(r => [1 / look.mean[r][0], 1 / look.mean[r][1], 1 / look.mean[r][2], look.share[r]]).toConst()
      // The colour it averages to, and how much of the photograph's hue is kept.
      const owns = perRole(r => [...look.colour[r], look.hue[r]]).toConst()
      // Its albedo layer, the scale of its first and its last read, and the strength of its relief. A wall has one tile
      // of a few metres: anything broader is the generated cliff's to draw. Far off, the mips bring it to its
      // average and the generated cliff stands alone.
      const reads = perRole(r => {
        const [broad, close] = r === PACK_ROLE_WALL ? [look.tile[PACK_ROLE_WALL], look.tile[PACK_ROLE_WALL]] : look.tile[r as typeof PACK_ROLE_COVER]
        return [packAlbedoLayer(r), 1 / broad, 1 / close, look.relief[r]]
      }).toConst()
      const columns: GroundNode = array(PLANES.map(([c]) => vec4(...c))).toConst(), rows: GroundNode = array(PLANES.map(([, r]) => vec4(...r))).toConst()
      const wetOwn = look.wetDarken > 0 ? float(1).sub(wetK.mul(look.wetDarken)).toVar() : null
      const laid = vec3(0).toVar(), laidTilt = vec4(0).toVar()

      Loop({ start: 0, end: loopEnd(roles.length), type: 'int', condition: '<', name: 'laying' } as never, ({ laying }: GroundNode) => {
        const mask: GroundNode = masks.element(laying).toConst()
        If(mask.greaterThan(0.002), () => {
          const read: GroundNode = reads.element(laying).toConst(), even: GroundNode = evens.element(laying).toConst(), own: GroundNode = owns.element(laying).toConst()
          const layer: GroundNode = int(read.x).toConst()
          const isWall: GroundNode = layer.equal(PACK_ROLE_WALL).toConst()
          const between: GroundNode = select(isWall, betweens.y, betweens.x).toConst()
          const copy: GroundNode = select(isWall, copies.y, copies.x).toConst()

          // A role is read as a pair. For a wall that is its two shifted copies. Low ground on a lean tier has its
          // broad tile and its close one; a rich tier reads the broad tile's two copies, and the close tile third.
          const first = vec3(0).toVar(), second = vec3(0).toVar(), third = rich ? vec3(0).toVar() : null
          const firstTilt = vec4(0).toVar(), secondTilt = vec4(0).toVar()
          // Along the pair: at 0 only the first is read, at 1 only the second.
          const along: GroundNode = (rich ? between.sub(0.13).div(0.74) : select(isWall, between.sub(0.13).div(0.74), near)).toConst()
          Loop({ start: 0, end: rich ? select(isWall, loopEnd(2), loopEnd(3)) : loopEnd(2), type: 'int', condition: '<', name: 'taking' } as never, ({ taking }: GroundNode) => {
            const isClose: GroundNode = isWall.not().and(taking.equal(rich ? 2 : 1)).toConst()
            const inPair: GroundNode = select(taking.equal(0), along.lessThan(1), along.greaterThan(0))
            const seen: GroundNode = (rich ? select(isClose, near.greaterThan(0.01), inPair) : inPair).toConst()
            // Low ground takes its relief from the close tile alone, where it is seen.
            const bent: GroundNode = select(isWall, seen, isClose).toConst()
            const scale: GroundNode = select(isClose, read.z, read.y).toConst()
            const shift = sin(copy.add(float(taking)).mul(vec2(3, 7)).add(vec2(1, 2))).mul(0.5)
            const start: GroundNode = select(isClose, warp.mul(0.12), warp.mul(select(isWall, 0.05, 0.3)).add(shift)).toConst()
            const sum = vec3(0).toVar(), sumTilt = vec4(0).toVar()
            Loop({ start: 0, end: select(isWall, loopEnd(3), 1), type: 'int', condition: '<', name: 'side' } as never, ({ side }: GroundNode) => {
              const share: GroundNode = select(isWall, facing.element(side), 1).toConst()
              If(share.greaterThan(0), () => {
                const plane: GroundNode = select(isWall, side, select(isClose, int(FLAT_TURNED), int(FLAT))).toConst()
                const column: GroundNode = columns.element(plane).toConst(), row: GroundNode = rows.element(plane).toConst()
                const on = (v: GroundNode): GroundNode => vec2(dot(v, column.xyz), dot(v, row.xyz)).mul(scale)
                const uv = on(at).add(vec2(column.w, row.w)).add(start).toConst()
                const dx = on(gx).toConst(), dy = on(gy).toConst()
                If(seen, () => { sum.addAssign(sampleAlbedoGrad(packNode, uv, dx, dy, layer).mul(share)) })
                If(bent, () => {
                  // Red leans along the image's columns; green points up it, against the way its rows run.
                  const nr: GroundNode = vec3(sampleNormRoughGrad(packNode, uv, dx, dy, layer.add(packNormalLayer(0)))).toConst()
                  const lean: GroundNode = nr.xy.mul(2).sub(1).toConst()
                  sumTilt.addAssign(vec4(column.xyz.mul(lean.x).sub(row.xyz.mul(lean.y)), nr.z).mul(share))
                })
              })
            })
            If(taking.equal(0), () => { first.assign(sum); firstTilt.assign(sumTilt) })
              .Else(() => {
                secondTilt.assign(sumTilt)
                if (third) If(isClose, () => { third.assign(sum) }).Else(() => { second.assign(sum) })
                else second.assign(sum)
              })
          })

          // Where two copies meet, the stronger grain of the two crosses first, so the join follows the surface.
          const lead: GroundNode = luma(first.sub(second).mul(even.xyz)).mul(0.3).clamp(-0.12, 0.12)
          const crossed: GroundNode = smoothstep(0.25, 0.75, between.sub(lead))
          // The layer as contrast round its own average: 1 where it equals it.
          const detail: GroundNode = mix(first, second, rich ? crossed : select(isWall, crossed, near)).mul(even.xyz).toVar()
          if (third) {
            // The close tile is multiplied into the broad one, which is eased there so the pair is not harsher
            // than either photograph; averaging the two would wash both out.
            If(isWall.not().and(near.greaterThan(0.01)), () => {
              detail.assign(mix(vec3(1), detail, float(1).sub(near.mul(0.4))).mul(mix(vec3(1), third.mul(even.xyz), near.mul(0.85))))
            })
          }
          const grain: GroundNode = luma(detail).toConst()

          // The contrast over its average: a share of the layer's own colour, the rest the generated ground's.
          const seenHue: GroundNode = mix(vec3(grain), detail, own.w).clamp(0, 3.2)
          const dressed: GroundNode = min(
            mix(gen, wetOwn ? own.xyz.mul(wetOwn) : own.xyz, even.w).mul(clear ? mix(vec3(1), seenHue, clear) : seenHue), vec3(0.92))
          // A layer's edge follows its own surface: bright stones stand clear of the layer below and dark gaps fill first.
          const edge: GroundNode = smoothstep(0.2, 0.8, mask.add(grain.sub(1).clamp(-0.6, 0.6).mul(mask.mul(float(1).sub(mask))).mul(2.4)))
          laid.assign(mix(laid, dressed, edge))

          const tilted: GroundNode = mix(firstTilt, secondTilt, select(isWall, smoothstep(0.25, 0.75, between), 1)).toConst()
          const relief = read.w.mul(select(layer.lessThan(PACK_ROLE_SHORE), fades.z, fades.y))
          laidTilt.assign(mix(laidTilt, vec4(tilted.xyz.mul(relief), tilted.w), smoothstep(0.2, 0.8, mask)))
        })
      })
      // Roads and pads keep the generated colour. Mixed here so that large graph is read once.
      colour.assign(mix(gen, laid, weight))
      // A wet shore is smoother, but never glassy: the material's own wet sheen still applies on top.
      tilt.assign(vec4(clear ? laidTilt.xyz.mul(clear) : laidTilt.xyz, laidTilt.w.mul(float(1).sub(wetK.mul(0.28))).clamp(0.3, 0.98)))
    })
    return LaidGround(colour, tilt, weight)
  })().toVar()

  return {
    colour: ground.get('colour'),
    normalDelta: ground.get('tilt').xyz,
    roughness: ground.get('tilt').w,
    weight: ground.get('weight'),
  }
}
