import { Fn, If, cameraPosition, float, int, max, min, mix, sin, smoothstep, vec2, vec3, vec4 } from 'three/tsl'
import type { GroundNode } from './material'
import {
  PACK_ROLE_COVER, PACK_ROLE_LOOSE, PACK_ROLE_SHORE, PACK_ROLE_WALL, packAlbedoLayer, packNormalLayer,
  type LayeredGroundLook,
} from './pbrTerrainPackRegistry'
import { luma, sampleAlbedoGrad, sampleNormRoughGrad, triWeights } from './pbrTerrainPacks'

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

type PlanarRole = typeof PACK_ROLE_LOOSE | typeof PACK_ROLE_SHORE | typeof PACK_ROLE_COVER
type Role = typeof PACK_ROLE_WALL | PlanarRole
const FACES = ['x', 'y', 'z'] as const
type Face = typeof FACES[number]

export function pbrLayeredGroundSurface(packNode: GroundNode, look: LayeredGroundLook, input: LayeredGroundInputs): LayeredGroundResult {
  const { p, pN, dpx, dpy, normal, aboveWater, big, mid, fine, bed, natural, wet, generated, rich, zones } = input
  const up = vec3(normal).normalize().toVar()
  const slope = float(1).sub(up.y).toVar()
  const h = float(aboveWater).toVar()
  const camD = cameraPosition.sub(p).length().toVar()
  // Where the close tile is drawn. A lean tier swaps scales instead of adding them, so its band is nearer.
  const closeFade = (rich ? float(1).sub(smoothstep(24, 80, camD)) : float(1).sub(smoothstep(14, 40, camD))).toVar()
  const detailFade = float(1).sub(smoothstep(120, 320, camD)).toVar()
  const normalFade = float(1).sub(smoothstep(450, 1200, camD)).toVar()
  const gx = vec3(dpx).toVar()
  const gy = vec3(dpy).toVar()
  const at = vec3(pN).toVar()
  const dX = vec2(gx.x, gx.z).toVar()
  const dY = vec2(gy.x, gy.z).toVar()
  const xz = vec2(at.x, at.z).toVar()
  // A slow warp from the shared fields bends the rows of a repeat.
  const warp = vec2(float(big).mul(0.18).add(float(mid).mul(0.06)), float(mid).mul(0.14).sub(float(big).mul(0.08))).toVar()

  // No visible repeat: a broad tile is drawn from two shifted copies, and the pair in use changes
  // every few metres with the shared fields. Between changes one copy is read, not two.
  const shiftOf = (i: GroundNode) => vec2(sin(i.mul(3).add(1)), sin(i.mul(7).add(2))).mul(0.5)
  const shiftsBy = (field: GroundNode, group?: GroundNode) => {
    const vary = field.toVar()
    const cell = (group ? vary.floor().add(group) : vary.floor()).toVar()
    return { between: vary.fract().toVar(), shiftA: shiftOf(cell).toVar(), shiftB: shiftOf(cell.add(1)).toVar() }
  }
  const shifts = shiftsBy(float(big).mul(4).add(float(mid).mul(3)))
  // A tall wall shows a small tile many times over, and those fields give it only two or three shifts, so
  // the copies line up into stripes. There every rock bed starts elsewhere, and the pair changes sooner
  // along it. The seam between two beds falls on the generated bed line. No tap is added.
  const wallShifts = look.bedShift && bed ? shiftsBy(float(big).mul(4).add(float(mid).mul(9)), float(bed).mul(5)) : shifts
  /** `read` at one or both shifts. `lead` lets the stronger grain of the two cross first, so the join follows the surface. */
  const varied = (read: (shift: GroundNode) => GroundNode, lead: (a: GroundNode, b: GroundNode) => GroundNode, { between, shiftA, shiftB } = shifts) => {
    const out = vec4(0).toVar()
    If(between.lessThan(0.13), () => {
      out.assign(read(shiftA))
    }).ElseIf(between.greaterThan(0.87), () => {
      out.assign(read(shiftB))
    }).Else(() => {
      const a = vec4(read(shiftA)).toVar(), b = vec4(read(shiftB)).toVar()
      out.assign(mix(a, b, smoothstep(0.25, 0.75, between.sub(float(lead(a, b)).clamp(-0.12, 0.12)))))
    })
    return out
  }
  const brighterFirst = (a: GroundNode, b: GroundNode) => luma(a.xyz).sub(luma(b.xyz)).mul(0.3)
  const evenly = () => float(0)

  // Where each role lies. Edges are broken by the shared fields, never straight contour lines.
  const wall = smoothstep(look.wallSlope[0], look.wallSlope[1], slope.add(float(mid).mul(0.03)).add(float(fine).mul(0.015))).toVar()
  const offWall = float(1).sub(wall)
  const scree = smoothstep(look.looseSlope[0], look.looseSlope[1], slope.add(float(fine).mul(0.02))).mul(look.looseStrength)
  const tideBand = smoothstep(look.tideRock[0], look.tideRock[0] + 0.8, h).mul(float(1).sub(smoothstep(look.tideRock[1] - 0.6, look.tideRock[1], h)))
  const tidePatch = smoothstep(0.05, 0.5, float(big).mul(0.6).add(float(mid).mul(0.5)))
  const zone = zones ? vec4(zones.at(at, h, slope, mid)).toVar() : null
  const loose = (zone ? zone.x : max(scree, tideBand.mul(tidePatch).mul(look.tideRockStrength))).mul(offWall).clamp(0, 1).toVar()
  // Loose rock is laid over the shore, so a mapped shore is its share of what the loose rock leaves.
  const shore = (zone
    ? zone.y.div(max(float(1).sub(zone.x), 1e-3)).clamp(0, 1)
    : float(1).sub(smoothstep(look.shoreTop[0], look.shoreTop[1], h.add(float(mid).mul(0.35)).add(float(fine).mul(0.12))))).toVar()
  const wetK = (zone ? max(float(wet), zone.z) : float(wet)).clamp(0, 1).toVar()
  /** How much of the photographs shows: all of it, unless the biome's bed is drowned in silt. */
  const clear = zones ? smoothstep(-zones.drowned, 0, h).toVar() : null
  /** A mapped shore left to the generated ground: photographs lie on ground cover and wall rock only. */
  const ownShore = zone && look.generatedShore ? max(wall, zone.w) : null
  const weight = float(ownShore ? float(natural).mul(ownShore) : natural).clamp(0, 1).toVar()
  // The generated colour is a large graph: evaluate it once, however many roles read it.
  const gen = vec3(generated).toVar()

  const scale = (role: PlanarRole, which: 0 | 1) => 1 / look.tile[role][which]
  // The close tap of a planar role is turned 42 degrees so its repeat never lines up with the broad one.
  const turned = (v: GroundNode, s: number) => vec2(v.x.mul(0.74).sub(v.y.mul(0.67)), v.x.mul(0.67).add(v.y.mul(0.74))).mul(s)
  /** A layer's texel as contrast round its own average: 1 where it equals it. */
  const contrast = (role: Role, uv: GroundNode, dx: GroundNode, dy: GroundNode) => {
    const [r, g, b] = look.mean[role]
    return vec4(vec3(sampleAlbedoGrad(packNode, uv, dx, dy, int(packAlbedoLayer(role)))).mul(vec3(1 / r, 1 / g, 1 / b)), 1)
  }
  /** The broad and the close tile of one layer as a single surface, `near` 0..1 of the close one. */
  const together = (broad: GroundNode, close: GroundNode, near: GroundNode) =>
    mix(vec3(1), broad, float(1).sub(near.mul(0.4))).mul(mix(vec3(1), close, near.mul(0.85)))
  const reliefAt = (role: Role, uv: GroundNode, dx: GroundNode, dy: GroundNode) =>
    vec3(sampleNormRoughGrad(packNode, uv, dx, dy, int(packNormalLayer(role))))

  /**
   * Contrast of a flat-lying role. Rich tiers multiply the close tile into the broad one, which is
   * eased there so the pair is not harsher than either photograph; averaging the two would wash both
   * out. Lean tiers draw one tile, and both only in the band where they change over.
   */
  const planar = (role: PlanarRole) => {
    const sA = scale(role, 0), sB = scale(role, 1)
    const broad = (shift: GroundNode) => contrast(role, xz.mul(sA).add(warp.mul(0.3)).add(shift), dX.mul(sA), dY.mul(sA))
    const close = () => contrast(role, turned(xz, sB).add(warp.mul(0.12)), turned(dX, sB), turned(dY, sB)).xyz
    const out = vec3(1).toVar()
    if (rich) {
      out.assign(varied(broad, brighterFirst).xyz)
      If(closeFade.greaterThan(0.01), () => { out.assign(together(out, close(), closeFade)) })
    } else {
      If(closeFade.lessThan(0.99), () => { out.assign(broad(shifts.shiftA).xyz) })
      If(closeFade.greaterThan(0.01), () => { out.assign(mix(out, close(), closeFade)) })
    }
    return out
  }

  /** Tilt (world xyz) and roughness of a flat-lying role, at its close tile where the relief is seen. */
  const planarRelief = (role: PlanarRole) => {
    const sB = scale(role, 1)
    const nr = reliefAt(role, turned(xz, sB).add(warp.mul(0.12)), turned(dX, sB), turned(dY, sB)).toVar()
    // An image's rows run down its second axis and its green points up, so the tilt along that axis is minus green.
    const tx = nr.x.mul(2).sub(1), ty = float(1).sub(nr.y.mul(2))
    // Undo the tap's turn so the tilt points the way the pattern does.
    return vec4(vec3(tx.mul(0.74).add(ty.mul(0.67)), 0, ty.mul(0.74).sub(tx.mul(0.67))).mul(look.relief[role]), nr.z)
  }

  // A wall is read from the sides it faces. Two sides averaged wash each other out, so the blend is
  // narrow, and a side with almost no weight is not read at all. Images stand upright on it: their
  // rows run down the wall. Each side starts elsewhere in the tile: read from the same place, the
  // two sides of a face between them are mirror images of each other.
  const facing = (() => {
    const w = vec3(triWeights(up)), sharp = w.mul(w).toVar()
    const cut = max(sharp.div(max(sharp.x.add(sharp.y).add(sharp.z), 1e-6)).sub(0.05), vec3(0)).toVar()
    return cut.div(max(cut.x.add(cut.y).add(cut.z), 1e-4)).toVar()
  })()
  const startOf: Record<Face, GroundNode> = { x: vec2(0.37, 0.61), y: vec2(0.71, 0.13), z: vec2(0, 0) }
  const onFace: Record<Face, (v: GroundNode) => GroundNode> = {
    x: v => vec2(v.z, v.y.negate()), y: v => vec2(v.x, v.z), z: v => vec2(v.x, v.y.negate()),
  }
  const onFaces = (s: number, shift: GroundNode, read: (uv: GroundNode, dx: GroundNode, dy: GroundNode, face: Face) => GroundNode) => {
    const out = vec4(0).toVar()
    for (const face of FACES) {
      const w = facing[face]
      If(w.greaterThan(0), () => {
        out.addAssign(vec4(read(onFace[face](at).mul(s).add(startOf[face]).add(shift), onFace[face](gx).mul(s), onFace[face](gy).mul(s), face)).mul(w))
      })
    }
    return out
  }
  // One tile of a few metres: anything broader is the generated cliff's to draw. Far off, the mips
  // bring it to its average and the generated cliff stands alone.
  const wallScale = 1 / look.tile[PACK_ROLE_WALL]
  const wallShift = vec2(warp.x, warp.y).mul(0.05)
  const onWall = (read: (uv: GroundNode, dx: GroundNode, dy: GroundNode, face: Face) => GroundNode) =>
    (shift: GroundNode) => onFaces(wallScale, wallShift.add(shift), read)
  const wallContrast = () => varied(onWall((uv, dx, dy) => contrast(PACK_ROLE_WALL, uv, dx, dy)), brighterFirst, wallShifts).xyz
  const wallRelief = () => {
    const out = varied(onWall((uv, dx, dy, face) => {
      const nr = reliefAt(PACK_ROLE_WALL, uv, dx, dy).toVar()
      // Along the image's columns the tilt is red; up the wall it is green.
      const tx = nr.x.mul(2).sub(1), ty = nr.y.mul(2).sub(1)
      const tilt = face === 'x' ? vec3(0, ty, tx) : face === 'z' ? vec3(tx, ty, 0) : vec3(tx, 0, ty.negate())
      return vec4(tilt, nr.z)
    }), evenly, wallShifts)
    return vec4(out.xyz.mul(look.relief[PACK_ROLE_WALL]), out.w)
  }

  /** The contrast over its average: `share` of the layer's own colour, the rest the generated ground's. */
  const dress = (role: Role, detail: GroundNode) => {
    const [r, g, b] = look.colour[role]
    const own = vec3(r, g, b).mul(float(1).sub(wetK.mul(look.wetDarken)))
    const seen = (look.hue[role] < 1 ? mix(vec3(luma(detail)), vec3(detail), look.hue[role]) : vec3(detail)).clamp(0, 3.2)
    return min(mix(gen, own, look.share[role]).mul(clear ? mix(vec3(1), seen, clear) : seen), vec3(0.92))
  }
  /** A layer's edge follows its own surface: bright stones stand clear of the layer below and dark gaps fill first. */
  const edge = (mask: GroundNode, detail: GroundNode) =>
    smoothstep(0.2, 0.8, mask.add(luma(detail).sub(1).clamp(-0.6, 0.6).mul(mask.mul(float(1).sub(mask))).mul(2.4)))

  const colour = Fn(() => {
    const out = vec3(gen).toVar()
    If(weight.greaterThan(0.002), () => {
      const laid = dress(PACK_ROLE_COVER, planar(PACK_ROLE_COVER)).toVar()
      if (!ownShore) If(shore.greaterThan(0.002), () => {
        const detail = planar(PACK_ROLE_SHORE)
        laid.assign(mix(laid, dress(PACK_ROLE_SHORE, detail), edge(shore, detail)))
      })
      if (!ownShore) If(loose.greaterThan(0.002), () => {
        const detail = planar(PACK_ROLE_LOOSE)
        laid.assign(mix(laid, dress(PACK_ROLE_LOOSE, detail), edge(loose, detail)))
      })
      If(wall.greaterThan(0.002), () => {
        const detail = wallContrast()
        laid.assign(mix(laid, dress(PACK_ROLE_WALL, detail), edge(wall, detail)))
      })
      // Roads and pads keep the generated colour. Mixed here so that large graph is read once.
      out.assign(mix(gen, laid, weight))
    })
    return out
  })().toVar()

  const relief = Fn(() => {
    const out = vec4(0, 0, 0, 0.9).toVar()
    If(weight.greaterThan(0.002), () => {
      const laid = planarRelief(PACK_ROLE_COVER).toVar()
      laid.assign(vec4(laid.xyz.mul(detailFade), laid.w))
      const over = (next: GroundNode, fade: GroundNode, mask: GroundNode) => {
        const n = vec4(next).toVar()
        laid.assign(mix(laid, vec4(n.xyz.mul(fade), n.w), smoothstep(0.2, 0.8, mask)))
      }
      if (!ownShore) If(shore.greaterThan(0.002), () => { over(planarRelief(PACK_ROLE_SHORE), detailFade, shore) })
      if (!ownShore) If(loose.greaterThan(0.002), () => { over(planarRelief(PACK_ROLE_LOOSE), normalFade, loose) })
      If(wall.greaterThan(0.002), () => { over(wallRelief(), normalFade, wall) })
      // A wet shore is smoother, but never glassy: the material's own wet sheen still applies on top.
      out.assign(vec4(clear ? laid.xyz.mul(clear) : laid.xyz, mix(laid.w, laid.w.mul(0.72), wetK).clamp(0.3, 0.98)))
    })
    return out
  })().toVar()

  return {
    colour,
    normalDelta: relief.xyz,
    roughness: relief.w,
    weight,
  }
}
