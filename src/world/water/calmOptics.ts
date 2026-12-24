import { Fn, If, color, dot, float, fract, mix, sin, smoothstep, vec2, vec3, vec4 } from 'three/tsl'
import type { Node, NodeBuilder } from 'three/webgpu'
import { curveInverseRadius } from '../curve'
import { fogLayersOf } from '../weather/fog'
import { airFogOf } from './underwater'
import { liquidDaylightNode } from './daylight'
import { gustBandsAtWind, seaWindDir } from './seaDetail'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any // TSL nodes

/** Weight and tone of one stone, with compact support so both go to zero at its edge. */
const glacialStone = Fn(([cell, point, stoneScale]: [Node<'vec2'>, Node<'vec2'>, Node<'float'>]) => {
  const hash = fract(vec3(cell.x, cell.y, cell.x).mul(vec3(0.1031, 0.1030, 0.0973))).toVar()
  hash.addAssign(dot(hash, hash.yxz.add(33.33)))
  const random = fract(hash.xxy.add(hash.yzz).mul(hash.zyx)).toVar()
  const offset = random.xy.sub(0.5).mul(0.8)
  const delta = point.sub(cell.add(0.5).add(offset)).toVar()
  const longAxis = dot(delta, offset.yx.mul(vec2(-1, 1)).mul(2.4)).toVar()
  const size = mix(float(0.20), float(0.56), random.z.mul(random.z).mul(stoneScale).add(random.z.mul(0.34))).toVar()
  const radius2 = dot(delta, delta).add(longAxis.mul(longAxis)).div(size.mul(size)).toVar()
  const weight = float(1).sub(smoothstep(0.65, 1, radius2)).toVar()
  // The dark seat and gently rounded crown keep the scatter in the bed's palette.
  const crown = float(1).sub(smoothstep(0.06, 0.85, radius2))
  const tone = random.z.mul(0.34).add(crown.mul(0.42)).add(0.12)
  return vec2(weight, tone.mul(weight))
}, { cell: 'vec2', point: 'vec2', stoneScale: 'float', return: 'vec2' })

function glacialGravel(bed: Node<'vec2'>, distance: Node<'float'>, viewHeight: Node<'float'>): Node<'vec3'> {
  // Shift and bend the lattice in world space. Its finer grit fades before it can shimmer.
  const bend = vec2(sin(bed.y.mul(2.8).add(bed.x.mul(0.58))), sin(bed.x.mul(2.1).sub(bed.y.mul(0.72)))).toVar()
  const warped = bed.add(bend.mul(0.16)).toVar()
  const point = vec2(warped.x.mul(0.88).sub(warped.y.mul(0.47)), warped.x.mul(0.47).add(warped.y.mul(0.88))).mul(9.4).toVar()
  const base = point.sub(0.5).floor().toVar()
  const patch = bend.x.mul(bend.y).mul(0.22).add(0.40).toVar()
  // Candidate changes happen at half-cell lines. With 0.4 jitter and 0.56 maximum radius,
  // an omitted centre is at least 0.6 cells away and contributes zero on either side.
  const stones = glacialStone(base, point, patch)
    .add(glacialStone(base.add(vec2(1, 0)), point, patch))
    .add(glacialStone(base.add(vec2(0, 1)), point, patch))
    .add(glacialStone(base.add(vec2(1, 1)), point, patch)).toVar()
  const matrix = mix(color(0x343a33), color(0x4a463a), patch)
  const slate = color(0x3e413b)
  // #762: wet granite, near the bed's own cobbles. The dry 0x777062 read as pale dots under clear water.
  const granite = color(0x4d4a41)
  const cover = stones.x.min(1).toVar()
  const mineral = mix(matrix, slate, cover).add(granite.rgb.sub(slate.rgb).mul(stones.y.div(stones.x.max(1))))
  const grit = sin(dot(warped, vec2(97, 61))).mul(sin(dot(warped, vec2(-72, 113)).add(bend.x.mul(3))))
  const gritShare = float(1).sub(smoothstep(2.5, 8, distance)).mul(0.10)
  const detail = float(1).sub(smoothstep(5, 15, distance))
    .mul(mix(float(0.35), float(1), smoothstep(0.08, 0.28, viewHeight)))
  return mix(matrix, mineral.mul(grit.mul(gritShare).add(1)), detail)
}

/**
 * Calm-water optics (#762): what a sheltered lake, cove or lagoon does that the open sea's swell
 * hides. Gust bands that bend instead of ruling the glitter, a roughness ceiling bounded by the
 * ripples it actually has, sharper reflection slopes, the shore landscape traced in reflection
 * from the bed and canopy height map (canopyBed.ts), a near-dielectric Fresnel, a slight green
 * lift in the body and the bed's gravel through clear shallows. Core water: any surface built as a
 * calm lake uses it (surface.ts, mobileSea.ts); `glacial` picks the basin's granite gravel.
 */
export const calmLakeOptics = {
  // #762: 0.49 left the submerged shelves so clear that the terrain's 4 m planes read through
  // the water; absorption now takes over a little sooner while the margin stays clear.
  extinction: 0.6,
  /**
   * A calm lake is drawn as a 'sea' surface, so it inherits the ocean's spill foam, roll lines
   * and wind caps. A calm mountain lake has none of those (#762, the owner's reference): keep only
   * a faint trace, enough for a lap at a sandy edge, and none of the pale curves and blotches.
   */
  foamKeep: 0.12,
  /**
   * Highest specular roughness on the lake, by the wind's gust bands (0 calm, 1 ruffled). Ripples
   * too fine to resolve add slope variance with distance, but never more than the ripples have:
   * a lake under a light breeze has a slope spread of about 0.1 to 0.2 (Cox and Munk), not the
   * far sea's. Unbounded, the whole basin seen from above became one white sheet; a single low
   * cap made it one blown disc (#762). Bounded by the gusts, calm slicks mirror the sun small and
   * sharp while ruffled bands spread it into a broad, dimmer glitter, so it breaks into patches.
   * At 0.24 a ruffled band under the sun still read as a white sheet from above; 0.16 keeps it glitter.
   */
  /**
   * The sea's gust bands, curved and broken for the lake (#762). The sea's two straight sine bands
   * drew a ruled edge across the sun's glitter on a lake 200 m across. Here their coordinates are
   * warped by slow crossing sines (about 40 m of bend over 120 to 230 m), and a third slow field
   * fades them in and out along their length. Sines, not noise: a few ALU on phones. The sea keeps
   * gustBandsAt unchanged; only calm lake surfaces use this.
   */
  gustAt(xz: N): N {
    const along = xz.x.mul(seaWindDir.x).add(xz.y.mul(seaWindDir.y)).toVar()
    const across = xz.y.mul(seaWindDir.x).sub(xz.x.mul(seaWindDir.y)).toVar()
    const bendAlong = sin(across.mul(0.027).add(1.3)).mul(26).add(sin(along.mul(0.019).sub(across.mul(0.011)).add(4.1)).mul(17))
    const bendAcross = sin(along.mul(0.031).add(across.mul(0.008)).add(2.2)).mul(22)
    const bands = gustBandsAtWind(along.add(bendAlong), across.add(bendAcross))
    const fade = sin(along.mul(0.016).add(across.mul(0.023)).add(0.7)).mul(0.5).add(0.5)
    return bands.mul(mix(float(0.45), float(1), fade))
  },
  roughnessCeiling(gust: N): N {
    return mix(float(0.07), float(0.16), smoothstep(0.15, 0.85, gust))
  },
  reflectionNormal(normal: N, depth: N, gust: N, ripples: N): N {
    // #762: the reference's reflections break into fine horizontal ripple streaks; at the
    // earlier 0.48 to 1.16 they read as soft, slow swells.
    const strength = mix(float(0.75), float(1.85), smoothstep(0.1, 2.1, depth))
      .mul(mix(float(0.74), float(1.24), gust))
    const slope = normal.xz.sub(ripples.mul(normal.y)).mul(strength).toVar()
    return vec3(slope.x, normal.y, slope.y).normalize().toVar()
  },
  rippleFootprint(wavelength: N, invFootprint: N): N {
    // Resolve the reflection slopes by pixel footprint only. An annular
    // distance threshold would move as a ring when the camera turns or rises.
    return smoothstep(3, 8, float(wavelength).mul(invFootprint))
  },
  glint(depth: N, gust: N): N {
    return mix(float(0.88), float(1.48), gust).mul(smoothstep(0.02, 0.38, depth))
  },
  fresnel(cosine: N, depth: N, grazingGain: N): N {
    const edge = smoothstep(0.025, 0.56, depth)
    return float(0.0204).add(float(1).sub(cosine.clamp(0, 1)).pow(4.4).mul(grazingGain.sub(0.0204)).mul(edge))
  },
  /**
   * Share of the sky's reflection a calm lake keeps (#762, pass 2). The capture is mirrored at
   * full strength (surface.ts), and in the reference the lake's open water reads as dark glass
   * with the bed through it, not a pale silver-blue veil: the banks' trees and hills hide much of
   * the sky a lake would see, which the traced shore only partly accounts for. Only the sky term
   * is scaled; the traced shore and the screen-space reflections keep their full weight.
   */
  skyGlare: 0.72,
  body(body: N, depth: N, foam: N): N {
    // The recipe's low body scatter keeps the bed clear. Lift green in the water that
    // does scatter, with a little less lift in the deeper basin and none on white foam.
    // #762: the reference lake is dark blue-green in depth and clear over the bed in the shallows;
    // the former 1.8 to 2.2 times green lift read as milky turquoise. Keep only a slight green.
    // Pass 2: the body itself darker and richer, deep forest green-teal over the shallows and
    // slate in open depth, never pale cyan (the reference, against the pass 1 frames).
    const shallows = smoothstep(0.04, 0.34, depth).mul(float(1).sub(smoothstep(1.4, 5, depth)))
    const gain = mix(vec3(1.0, 1.06, 1.02), vec3(1.0, 1.12, 1.04), shallows)
    const tint = mix(vec3(0.74, 0.8, 0.9), vec3(0.72, 0.9, 0.8), shallows)
    return vec3(body).mul(mix(gain.mul(tint), vec3(1), foam))
  },
  /**
   * R/G pairs are bed height and actual canopy height, so the trace still uses one tap per step.
   * `spread` is the half angle, in slope, that the surface scatters a ray by: running water sees a
   * soft cone of the bank, where one thin ray would flip each ripple whole between hill and sky.
   */
  landscape(p: N, ray: N, sample: (xz: N) => N, sun: N, light: N, mobile: boolean,
    glacial: Node<'float'>, grazingDelta: Node<'float'>, skyRayHeight: Node<'float'>, spread: Node<'float'>): N {
    return Fn((_: unknown[], builder: NodeBuilder) => {
      const depths = mobile ? [6, 24, 62, 136, 300, 760] : [4, 13, 30, 61, 104, 168, 258, 379, 550, 760]
      // Trade some mid-to-far reach for bank detail, keeping the far cliff tap.
      const shoreDepths = mobile ? [6, 27, 66, 110, 210, 760] : [4, 13, 30, 61, 100, 147, 214, 330, 510, 760]
      // Water's key direction may be the moon; its daylight uniform uses the actual sun.
      const shore = glacial.mul(smoothstep(0.3, 0.85, liquidDaylightNode)).toVar()
      // The cube keeps its horizon floor. The land trace uses the water's local
      // grazing angle, then accounts for the shore falling away from that tangent.
      const shoreTilt = float(ray.y).add(grazingDelta).max(0.005)
      const tilt = mix(skyRayHeight.max(0.005), shoreTilt, shore).toVar()
      const bend = dot(ray.xz, ray.xz).mul(curveInverseRadius).mul(shore.mul(0.5)).toVar()
      const refine = shore.mul(float(1).sub(smoothstep(0.045, 0.17, shoreTilt))).toVar()
      const refineStep = depths.length - 2
      const previous = vec2(0).toVar()
      const bankProbe = vec2(0).toVar()
      const through = float(1).toVar()
      const range = float(0).toVar()
      const woods = float(0).toVar()
      const bright = float(0).toVar()
      const height = float(0).toVar()
      for (const [i, legacyDepth] of depths.entries()) {
        const shift = shoreDepths[i] - legacyDepth
        const base = shift ? float(legacyDepth).add(shore.mul(shift)) : float(legacyDepth)
        // On phone, spread the two outer scouts before refining the bracket.
        const fixed = mobile && i === refineStep - 1 ? base.add(refine.mul(40)) : base
        // Reuse a middle-distance tap just inland of the first wet-to-dry bracket.
        // It fills remaining sky through `through`, leaving earlier resolved hits in place.
        const d = (i === refineStep ? mix(fixed, bankProbe.x, bankProbe.y.mul(refine)) : fixed).toVar()
        const point = p.xz.add(ray.xz.mul(d))
        const pair = vec2(sample(point)).toVar()
        // Crown height is the magnitude; a negative one is a riparian broadleaf (canopyBed.ts).
        const crownTop = pair.y.abs()
        const h = pair.x.sub(p.y).toVar()
        if (i < refineStep) If(refine.greaterThan(0), () => {
          if (i > 0) If(bankProbe.y.equal(0).and(previous.y.lessThan(0)).and(h.greaterThan(0)), () => {
            const run = d.sub(previous.x)
            const rise = h.sub(previous.y).max(0.1)
            const edge = previous.y.negate().div(rise)
            // Stay inside the bracket and away from the already sampled dry end.
            const dryRun = run.mul(edge.oneMinus()).toVar()
            const seat = previous.x.add(run.mul(edge)).add(dryRun.mul(0.5).min(6))
            const confidence = smoothstep(0, 0.7, previous.y.negate()).mul(smoothstep(0, 1.2, h))
              .mul(smoothstep(4, 12, dryRun))
            bankProbe.assign(vec2(seat, confidence))
          })
          previous.assign(vec2(d, h))
        })
        const dry = smoothstep(-0.38, 0.74, h)
        const clearance = h.sub(tilt.add(bend.mul(d)).mul(d)).toVar()
        const shoreFeather = 0.8 + shoreDepths[i] * 0.012 + Math.max(0, shoreDepths[i] - 200) * 0.024
        const bankFeather = i === refineStep ? mix(float(shoreFeather), d.mul(0.012).add(0.8), bankProbe.y.mul(refine)) : float(shoreFeather)
        const feather = mix(float(1.2 + legacyDepth * 0.022), bankFeather, shore).add(d.mul(spread)).toVar()
        const land = smoothstep(feather.negate(), feather, clearance).mul(dry).toVar()
        const crown = smoothstep(0.28, 3.3, crownTop)
          .mul(smoothstep(feather.negate(), feather, clearance.add(crownTop)))
          .mul(dry).mul(0.90).toVar()
        const hit = crown.add(land.mul(float(1).sub(crown))).toVar()
        const seen = through.mul(hit).toVar()
        woods.addAssign(through.mul(crown))
        bright.addAssign(through.mul(crown).mul(pair.y.lessThan(0).select(float(1), float(0))))
        range.addAssign(seen.mul(d))
        height.addAssign(seen.mul(h.max(0)))
        through.mulAssign(float(1).sub(hit))
      }
      const cover = float(1).sub(through).toVar()
      const invCover = float(1).div(cover.max(0.015)).toVar()
      const distance = range.mul(invCover).toVar()
      const altitude = height.mul(invCover).toVar()
      const bank = p.xz.add(ray.xz.mul(distance)).toVar()
      const mottle = sin(bank.x.mul(0.073).add(bank.y.mul(0.039)))
        .mul(sin(bank.y.mul(0.109).sub(bank.x.mul(0.021)))).mul(0.5).add(0.5).toVar()
      const bankTone = mix(color(0x596345), color(0x998a6a), mottle)
      const granite = mix(color(0x7a7b74), color(0xb8b4a8), mottle)
      const rock = smoothstep(6, 95, altitude).toVar()
      const stone = mix(bankTone, granite, rock)
      const darkFoliage = mix(color(0x3c5439), color(0x708058), mottle.mul(float(1).sub(shore.mul(0.25))))
      // Aspen, cottonwood and willow crowns on the bank reflect sunlit yellow-green.
      const foliage = mix(darkFoliage, mix(color(0x6d8e3a), color(0xa3bb5a), mottle), bright.div(woods.max(1e-3)).clamp(0, 1))
      const albedo = mix(stone, foliage, woods.mul(invCover).clamp(0, 1))
      const slopeNormal = vec3(ray.x.negate().mul(rock), mix(float(0.95), float(0.49), rock), ray.z.negate().mul(rock)).normalize()
      const direct = light.mul(slopeNormal.dot(sun).max(0).mul(1 / Math.PI))

      // Use the scene's live fog colour and density for the bank-to-water leg.
      // The common water fog still handles the water-to-camera leg after shading.
      const fog = fogLayersOf(airFogOf((builder as { fogNode?: unknown }).fogNode))?.fxFog
      const fill = vec3(0.56, 0.63, 0.65).mul(liquidDaylightNode)
      const bankLight = albedo.mul(direct.add(fill))
      const fogColor = fog?.tintedColor ?? vec3(0)
      const haze = fog
        ? float(1).sub(distance.mul(fog.uniformDensity.add(fog.density.div(altitude.mul(fog.invHeight).mul(0.55).add(1)))).negate().exp())
        : float(0)
      const radiance = mix(bankLight, fogColor, haze)
      // A finite set of height-field taps estimates the silhouette. Keep a little sky
      // through it to soften the transition at unresolved crowns and distant banks.
      const far = smoothstep(25, 420, distance)
      const legacyMask = mix(float(0.88), float(0.76), far)
      const shoreMask = mix(float(0.995), float(0.89), far)
      const mask = cover.mul(mix(legacyMask, shoreMask, shore)).toVar()
      return vec4(radiance.mul(mask), float(1).sub(mask))
    })().toVar()
  },
  gravel(
    body: Node<'vec3'>,
    xz: Node<'vec2'>,
    depth: Node<'float'>,
    path: Node<'float'>,
    toEye: Node<'vec3'>,
    distance: Node<'float'>,
    foam: Node<'float'>,
    glacial: Node<'float'>,
  ): Node<'vec3'> {
    return Fn(() => {
      const out = vec3(body).toVar()
      If(depth.greaterThan(0.035).and(depth.lessThan(2.8)).and(path.lessThan(5.5)).and(distance.lessThan(25)), () => {
        const eye = vec3(toEye)
        // A water/air IOR of 1.333 bends the bedwards ray even when the view grazes the surface.
        const slope = eye.xz.mul(0.75).div(eye.y.mul(eye.y).mul(0.5625).add(0.4375).sqrt())
        const bed: Node<'vec2'> = vec2(xz).sub(slope.mul(depth)).toVar()
        const share = smoothstep(0.035, 0.18, depth).mul(float(1).sub(smoothstep(1.0, 2.8, depth)))
          .mul(float(1).sub(smoothstep(1.7, 5.5, path))).mul(float(1).sub(smoothstep(8, 25, distance)))
          .mul(float(1).sub(foam))
        If(glacial.greaterThan(0.5), () => {
          const mineral = glacialGravel(bed, distance, eye.y)
          out.assign(mix(body, mineral, share.mul(0.24)))
        }).Else(() => {
          const warp = vec2(sin(bed.y.mul(1.9)), sin(bed.x.mul(1.47))).mul(0.18)
          const lattice = bed.add(warp).mul(vec2(4.3, 3.4)).toVar()
          const cell = lattice.floor().toVar()
          const hash = fract(cell.mul(vec2(0.1031, 0.11369))).toVar()
          const stone = fract(dot(hash, hash.yx.add(19.19)).mul(7.31)).toVar()
          const size = mix(float(0.22), float(0.64), fract(stone.mul(17.6))).toVar()
          const centre = vec2(stone, fract(stone.mul(23.1))).sub(0.5).mul(0.52)
          const delta = fract(lattice).sub(0.5).sub(centre).toVar()
          const shape = vec2(delta.x.add(delta.y.mul(stone.sub(0.5))), delta.y.mul(1.32)).div(size).toVar()
          const edge = float(1).sub(smoothstep(0.35, 0.91, dot(shape, shape)))
          const mineral = mix(color(0x3b4640), color(0xa49a79), stone.mul(stone)).mul(edge.mul(0.22).add(0.78))
          out.assign(mix(body, mineral, edge.mul(share).mul(0.44)))
        })
      })
      return out
    })()
  },
}

/** Optical terms of clear still water: a longer clear path, a brighter glint and the bed's gravel. */
export const clearLakeOptics = {
  // Clearer water retains more of the existing bed along the same optical path.
  extinction: 0.67,
  glint: 1.18,
  grazing(flatGrazing: N, normal: N, toEye: N): N {
    // Keep the planet curvature term and let wave facets modulate its grazing angle.
    return flatGrazing.add(normal.dot(toEye).sub(toEye.y)).clamp(-1, 1)
  },
  gravel(body: N, xz: N, depth: N, path: N, toEye: N, distance: N, foam: N): N {
    return Fn(() => {
      const out = vec3(body).toVar()
      If(depth.greaterThan(0.04).and(depth.lessThan(2.4))
        .and(path.lessThan(4)).and(distance.lessThan(14)), () => {
        // Project the pattern onto the real shallow bed along the viewing ray. Fade it
        // before the strokes become subpixel and leave the opaque terrain visible through it.
        const eye = vec3(toEye)
        const bed = vec2(xz).sub(eye.xz.mul(float(depth).div(eye.y.max(0.3)))).mul(3.3).toVar()
        const cell = bed.floor().toVar()
        const hash = fract(cell.mul(vec2(0.1031, 0.11369))).toVar()
        const stone = fract(dot(hash, hash.yx.add(19.19)).mul(7.31)).toVar()
        const offset = vec2(stone.sub(0.5), fract(stone.mul(7.31)).sub(0.5)).mul(0.36)
        const shape = fract(bed).sub(0.5).sub(offset).mul(vec2(1, 1.25)).toVar()
        const gravel = float(1).sub(smoothstep(0.065, 0.19, dot(shape, shape)))
        const mineral = mix(color(0x56564a), color(0xa69775), stone)
        const share = smoothstep(0.04, 0.22, depth)
          .mul(float(1).sub(smoothstep(0.8, 2.4, depth))).mul(float(1).sub(smoothstep(1.6, 4, path)))
          .mul(float(1).sub(smoothstep(5, 14, distance))).mul(float(1).sub(foam))
        out.assign(mix(body, mineral, gravel.mul(share).mul(0.34)))
      })
      return out
    })()
  },
}
