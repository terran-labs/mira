import { Fn, If, color, float, max, mix, smoothstep, vec2, vec3, vec4 } from 'three/tsl'
import { GLACIAL_FIELD } from './glacialFields'
import { GLACIAL_GROUND } from './glacialGround'
import type { GroundNode } from './material'

const footprint = (value: GroundNode) => value.dFdx().abs().add(value.dFdy().abs())

// Stable in tile space. Wrap the cell before hashing but take derivatives on the unwrapped coordinates.
const cellNoise = (cell: GroundNode, count: number, seed: GroundNode) =>
  cell.div(count).fract().mul(count).round().dot(vec2(127.1, 311.7)).add(seed).sin().mul(4093.73).fract()

const impact = Fn(([uv, width, count, seed]: [GroundNode, GroundNode, GroundNode, GroundNode]) => {
  const grid = uv.mul(count).toVar()
  const cell = grid.floor().toVar()
  const id = cellNoise(cell, count, seed).toVar()
  const center = vec2(id.mul(7.7).fract(), id.mul(13.9).fract()).mul(0.32).add(0.34)
  const radius = id.mul(19.4).fract().mul(0.08).add(0.11).toVar()
  const offset = grid.fract().sub(center).toVar()
  const cut = float(offset.dot(vec2(2.6, -2.1)).div(radius).add(id.mul(5))).toVar()
  const erosion = cut.sin().mul(0.28).add(cut.mul(2.7).sin().mul(0.16)).add(0.52).toVar()
  const skew = id.mul(29.2).fract().sub(0.5).mul(0.25)
  const stretched = vec2(offset.x.add(offset.y.mul(skew)), offset.y.mul(id.mul(13.8).fract().mul(0.23).add(1)))
  const r = float(stretched.length().div(radius.mul(erosion.mul(0.13).add(0.91)))).toVar()
  const visible = smoothstep(0.15, 0.37, id).mul(float(1).sub(smoothstep(0.03, 0.13, width.mul(count))))
  // Erosion changes the lip width and leaves discontinuous low ejecta around the shallow bowl.
  const floor = float(1).sub(r.mul(r)).max(0).toVar()
  const bowl = floor.mul(floor)
  const rim = smoothstep(0.66, 0.94, r).mul(float(1).sub(smoothstep(1.02, 1.34, r)))
  const ejecta = smoothstep(0.95, 1.16, r).mul(float(1).sub(smoothstep(1.19, 1.50, r)))
  const wear = smoothstep(0.24, 0.71, erosion).toVar()
  return vec2(rim.mul(wear).mul(0.31).sub(bowl.mul(0.68)),
    rim.mul(wear).mul(0.088).add(ejecta.mul(erosion).mul(0.051)).sub(bowl.mul(0.115))).mul(visible)
})

/** A facet's lean from its cell id (a hash, no noise). */
const facetTilt = (id: GroundNode) => vec3(id.mul(31.2).fract().sub(0.5), 0, id.mul(17.9).fract().sub(0.5)).mul(0.94)

// The four functions below are the ground's broad colour, at any place and in either shader stage. The
// terrain paints itself with them and a plant's foot asks them for the ground it stands in (#1067), so
// a change to the ground moves the feet with it.

/** Where the glacier lies: x its share of the ground, y the bare share, z and w the phases of its flow. */
export const glacialSignals = (uv: GroundNode, phases: GroundNode, land: GroundNode): GroundNode => Fn(() => {
  const field = GLACIAL_FIELD
  const { x: u, y: v } = uv
  const diagonal = u.add(v).mul(field.tau).add(phases.x).toVar()
  const across = u.sub(v).mul(field.tau).add(phases.y).toVar()
  const flow = diagonal.sin().toVar()
  const basin = across.add(flow.mul(field.flowBend)).cos().toVar()
  const tongue = u.mul(2).add(v).mul(field.tau).add(phases.z).add(basin.mul(field.tongueBend)).sin().toVar()
  const occupation = smoothstep(field.edgeStart, field.edgeEnd,
    float(basin.add(tongue.mul(field.tongueWeight)).add(flow.mul(field.flowWeight)))).toVar()
  const ice = occupation.mul(float(land)).toVar()
  return vec4(ice, land.sub(ice), across.add(flow.mul(field.flowBend)), diagonal)
})()

/** The slow swing between deeper and paler ice, -1 to 1, along the glacier's flow. */
export const glacialInhomogeneity = (signals: GroundNode): GroundNode => signals.z.mul(4).add(signals.w.mul(3)).cos()

/** The ice before its glints, facets and cracks: its depth colour milked with pearl. */
export const glacialMilkyIce = (inhomogeneity: GroundNode): GroundNode =>
  mix(color(GLACIAL_GROUND.depth), color(GLACIAL_GROUND.pearl), inhomogeneity.mul(0.24).add(GLACIAL_GROUND.milk))

/** The ice's roughness where nothing has cracked it. */
export const GLACIAL_ICE_ROUGHNESS = 0.46

/** What bare ground makes of the palette under it: `tint` its darkening, `balance` its warmth, and its roughness. */
export function glacialBareGround(bare: GroundNode, regolith: GroundNode, distance: GroundNode) {
  const ash = smoothstep(-0.54, 0.53, regolith.x.mul(0.85).add(regolith.y.mul(0.85))).toVar()
  // About the former mean tone (ash near 0.5, fine noise near 0), with a quarter of its broad blotches
  // and a quarter of its grain relief: the Moon palette's own variation and the craters carry the rest.
  const dryTone = ash.sub(0.5).mul(0.30).add(regolith.y.mul(0.12)).mul(0.25).add(GLACIAL_GROUND.dryTone)
  const near = float(1).sub(smoothstep(20, 100, distance))
  const mineralBalance = mix(vec3(...GLACIAL_GROUND.balanceFar), vec3(...GLACIAL_GROUND.balanceNear), near)
  return {
    tint: float(1).add(bare.mul(dryTone.sub(1))),
    balance: mix(vec3(1), mineralBalance, bare),
    roughness: float(0.84).add(ash.mul(0.11)),
  }
}

/** Glacial's terrain-only finish. The mask follows the CPU atlas sampler, including across wraps. */
export function glacialSurface(
  uv: GroundNode, phases: GroundNode, normal: GroundNode, toEye: GroundNode,
  sun: GroundNode, land: GroundNode, regolith: GroundNode, distance: GroundNode, lean: boolean,
) {
  const field = GLACIAL_FIELD
  const signals = glacialSignals(uv, phases, land).toVar()

  const layers = Fn(() => {
    const flow = signals.w.mul(7).add(signals.z.mul(5)).toVar()
    const shear = signals.w.mul(16).sub(signals.z.mul(8)).toVar()
    const phase = signals.z.mul(19).add(flow.sin().mul(2.9)).add(shear.cos().mul(0.77)).div(field.tau).toVar()
    const span = footprint(phase).toVar()
    const resolved = float(1).sub(smoothstep(0.007, 0.047, span)).toVar()
    // Taper a continuous fault along the flow. The side crack leaves the main fault from the
    // same phase and fades out as it forks, so its ends never form isolated rectangular stamps.
    const along = flow.mul(2).add(shear.sin()).toVar()
    const run = smoothstep(-0.60, 0.48, along.sin().add(shear.mul(3).cos().mul(0.37))).toVar()
    const width = run.mul(0.014).toVar()
    const offset = phase.add(0.5).fract().sub(0.5).abs()
    const primary = float(1).sub(smoothstep(width.mul(0.44), width.add(span.mul(0.50)).add(0.001), offset)).mul(run)
    const fork = smoothstep(0.11, 0.93, shear.add(along.mul(3)).cos()).toVar()
    const forkOffset = fork.mul(fork).mul(0.090)
    const forkWidth = width.mul(float(1).sub(fork)).mul(0.66).toVar()
    const forkDistance = phase.sub(forkOffset).add(0.5).fract().sub(0.5).abs()
    const secondary = float(1).sub(smoothstep(forkWidth.mul(0.40), forkWidth.add(span.mul(0.42)).add(0.001), forkDistance))
      .mul(run).mul(float(1).sub(fork))
    const opening = max(primary, secondary).toVar()
    const walls = opening.mul(resolved).toVar()
    const throat = smoothstep(0.56, 0.96, opening).mul(resolved).toVar()
    return vec3(walls, throat, walls.mul(-0.075).sub(throat.mul(0.095)))
  })().toVar()

  const rock = Fn(() => {
    const width = max(footprint(uv.x), footprint(uv.y)).toVar()
    const bare = signals.y.mul(smoothstep(0.53, 0.94, normal.y)).toVar()
    const response = vec2(0).toVar()
    If(bare.greaterThan(0.001).and(width.lessThan(0.13 / 7)), () => {
      response.assign(impact(uv, width, float(7), phases.x.mul(4)).mul(vec2(1.6, 1)))
      // Small impact scars survive at wheel height. Cull them once their rims cannot resolve.
      const smallScale = lean ? 43 : 57
      If(width.lessThan(0.13 / smallScale), () => {
        response.addAssign(impact(uv, width, float(smallScale), phases.z.mul(7).add(9)).mul(vec2(0.29, 0.78)))
      })
    })
    return response.mul(bare)
  })().toVar()

  const pearl = color(GLACIAL_GROUND.pearl)
  const inhomogeneity = glacialInhomogeneity(signals).toVar()
  const view = toEye.normalize().toVar()
  const n = normal.normalize().toVar()
  const cosView = n.dot(view).clamp(0, 1).toVar()
  const lit = smoothstep(-0.04, 0.32, n.dot(sun)).toVar()
  // The sunlit facets, once: x their colour weight (lit, facing the sun's half vector), y the lit shard
  // itself (its roughness follows it, so the sun's highlight sharpens on it as the view turns), z its cell id.
  // Within the existing resolution falloff, on ice only, and nothing but hashes of the cell.
  const facets = Fn(() => {
    const out = vec4(0).toVar()
    const cellCount = 448
    const grid = uv.mul(cellCount).toVar()
    const fieldWidth = max(footprint(grid.x), footprint(grid.y)).toVar()
    // Screen-space filtering is evaluated outside the branch, using continuous tile coordinates.
    const resolution = float(1).sub(smoothstep(0.15, 0.49, fieldWidth)).toVar()
    If(signals.x.greaterThan(0).and(fieldWidth.lessThan(0.49)), () => {
      const id = cellNoise(grid.floor(), cellCount, phases.y.mul(7)).toVar()
      const center = vec2(id.mul(29.3).fract(), id.mul(61.1).fract()).mul(0.34).add(0.33)
      const local = grid.fract().sub(center).toVar()
      const skew = id.mul(7.7).fract().sub(0.5).mul(1.45)
      const facet = vec2(local.x.add(local.y.mul(skew)), local.y.mul(1.65).sub(local.x.mul(0.30)))
      const shard = float(1).sub(smoothstep(0.005, 0.038, facet.dot(facet))).toVar()
      const tilt = facetTilt(id)
      const halfway = sun.add(view).toVar()
      const facing = n.add(tilt).normalize().dot(halfway.div(halfway.length().max(1e-4))).toVar()
      // Lit once, in the shard both weights share. The colour weight adds only the facing: the ice
      // coverage is applied by the ice blend in material.ts. The gloss weight adds the coverage.
      const lightShard = smoothstep(0.70, 0.92, id).mul(shard).mul(lit).mul(resolution).toVar()
      const facingSun = smoothstep(0.45, 0.91, facing)
      out.assign(vec4(lightShard.mul(facingSun), lightShard.mul(signals.x), id, 0))
    })
    return out
  })().toVar()

  const iceColour = Fn(() => {
    const out = vec3(glacialMilkyIce(inhomogeneity)).toVar()
    If(signals.x.greaterThan(0), () => {
      const cool = color(0x72e5cd), violet = color(0xbc99fb)
      const grazing = float(1).sub(smoothstep(0.04, 0.78, cosView))
      const interference = cosView.mul(4.8).add(inhomogeneity.mul(1.3)).cos()
      const pearlTint = mix(color(0x98e1d4), color(0xd3baf4), smoothstep(-0.52, 0.64, interference))
      out.assign(mix(out, pearlTint, grazing.mul(lit).mul(0.38)))

      If(facets.x.greaterThan(0), () => {
        // The facet's own hue from its cell, as before; the facing for its rim from the same tilt.
        const id = facets.z
        const halfway = sun.add(view).toVar()
        const facing = n.add(facetTilt(id)).normalize().dot(halfway.div(halfway.length().max(1e-4)))
        const shift = cosView.mul(0.87).add(id.mul(23.3).fract().mul(0.35))
        const spectral = mix(cool, violet, smoothstep(0.18, 0.78, shift))
        const hue = mix(spectral, color(0xffc494), smoothstep(0.964, 0.994, id).mul(0.9))
        const rimLight = mix(hue, pearl, smoothstep(0.90, 1.0, facing).mul(0.28))
        // Full strength in the flashed core (the clamp at 1.2 left them faint against pale ice).
        out.assign(mix(out, rimLight.mul(1.20).min(vec3(1)), facets.x.mul(1.6).min(1)))
      })
    })
    const cleaved = mix(out, color(0x31959e), layers.x.mul(0.66))
    return mix(cleaved, color(0x1e5870), layers.y.mul(0.80))
  })()

  // The Moon palette still supplies the rock's base. Powder and darker exposed material vary
  // through the shared terrain noise, with a restrained warm albedo bias under the cold sky.
  const bare = signals.y
  const tone = glacialBareGround(bare, regolith, distance)
  const grainHeight = regolith.x.mul(0.18).add(regolith.y.mul(0.13)).mul(bare).mul(0.25)
  return {
    ice: signals.x,
    iceColour,
    relief: rock.x.add(grainHeight).add(layers.z.mul(signals.x)),
    rockTint: tone.tint.add(rock.y),
    rockBalance: tone.balance,
    rockCoverage: bare,
    rockRoughness: tone.roughness,
    iceRoughness: float(GLACIAL_ICE_ROUGHNESS).add(layers.x.mul(0.11)),
    /** The lit shard, 0 to 1: its roughness follows it (material.ts). */
    facet: facets.y,
  }
}
