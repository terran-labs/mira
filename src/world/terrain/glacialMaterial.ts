import { Fn, If, color, float, max, min, mix, smoothstep, vec2, vec3, vec4 } from 'three/tsl'
import { GLACIAL_FIELD } from './glacialFields'
import type { GroundNode } from './material'

const footprint = (value: GroundNode) => value.dFdx().abs().add(value.dFdy().abs())
const resolved = (phase: GroundNode) => float(1).sub(smoothstep(0.45, 1.4, footprint(phase)))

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
  const r = float(offset.length().div(radius)).toVar()
  const visible = smoothstep(0.12, 0.32, id).mul(float(1).sub(smoothstep(0.03, 0.13, width.mul(count))))
  // Shallow bowl, raised lip and a broken apron. Each has compact support inside its cell.
  const floor = float(1).sub(r.mul(r)).max(0).toVar()
  const bowl = floor.mul(floor)
  const rim = smoothstep(0.73, 0.94, r).mul(float(1).sub(smoothstep(1.01, 1.25, r)))
  const apron = smoothstep(0.95, 1.11, r).mul(float(1).sub(smoothstep(1.13, 1.55, r)))
  const direction = offset.dot(vec2(2.3, -1.8)).div(radius).add(id.mul(4))
  const dust = float(direction.sin().mul(0.28).add(direction.mul(2.4).sin().mul(0.14)).add(0.58))
  const wornRim = rim.mul(dust.mul(0.66).add(0.34))
  return vec2(wornRim.mul(0.60).sub(bowl), wornRim.mul(0.18).add(apron.mul(dust).mul(0.105)).sub(bowl.mul(0.13))).mul(visible)
})

/** Glacial's terrain-only finish. The mask follows the CPU atlas sampler, including across wraps. */
export function glacialSurface(
  uv: GroundNode, phases: GroundNode, normal: GroundNode, toEye: GroundNode,
  sun: GroundNode, land: GroundNode, regolith: GroundNode, lean: boolean,
) {
  const field = GLACIAL_FIELD
  const signals = Fn(() => {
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
  })().toVar()

  const layers = Fn(() => {
    // Flow folds bend and break into short shear marks where two oblique bands intersect.
    // Integer harmonics of the shared axes retain periodicity without laying lines over the whole glacier.
    const sweep = signals.w.mul(7).add(signals.z.mul(5)).toVar()
    const cross = signals.w.mul(17).sub(signals.z.mul(7)).toVar()
    const fold = signals.z.mul(22).add(sweep.sin().mul(2.7)).add(cross.sin().mul(0.7)).toVar()
    const segment = smoothstep(0.36, 0.81, sweep.mul(2).sin())
      .mul(smoothstep(0.09, 0.73, cross.mul(2).add(sweep.sin()).cos()))
    const ridge = smoothstep(0.18, 0.92, fold.cos()).mul(segment).mul(resolved(fold)).toVar()
    const fracture = fold.mul(2).add(sweep.mul(3).sin()).toVar()
    const opening = fracture.cos().toVar()
    const reach = smoothstep(0.44, 0.88, cross.mul(3).add(sweep.mul(4).sin()).cos())
      .mul(resolved(fracture)).toVar()
    const walls = smoothstep(0.76, 0.98, opening).mul(reach).toVar()
    const throat = smoothstep(0.91, 0.999, opening).mul(reach).toVar()
    return vec4(ridge, walls, throat, ridge.mul(0.16).sub(walls.mul(0.16)).sub(throat.mul(0.14)))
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

  const iceColour = Fn(() => {
    const depth = color(0x63a6ae)
    const pearl = color(0xeae8de)
    const inhomogeneity = signals.z.mul(4).add(signals.w.mul(3)).cos().toVar()
    const milky = mix(depth, pearl, inhomogeneity.mul(0.23).add(0.64).add(layers.x.mul(0.24)).clamp(0, 1))
    const cleaved = mix(milky, color(0x278c98), layers.y.mul(0.83))
    const out = mix(cleaved, color(0x164b63), layers.z.mul(0.85)).toVar()
    const cellCount = 448
    const grid = uv.mul(cellCount).toVar()
    const fieldWidth = max(footprint(grid.x), footprint(grid.y)).toVar()
    // Screen-space filtering is evaluated outside the branch, using continuous tile coordinates.
    const resolution = float(1).sub(smoothstep(0.15, 0.49, fieldWidth)).toVar()
    If(signals.x.greaterThan(0), () => {
      const view = toEye.normalize().toVar()
      const n = normal.normalize().toVar()
      const cosView = n.dot(view).clamp(0, 1).toVar()
      const lit = smoothstep(-0.04, 0.32, n.dot(sun)).toVar()
      const cool = color(0x72e5cd), violet = color(0xbc99fb)
      const pearlescence = mix(cool, violet, inhomogeneity.mul(0.5).add(0.5))
      const grazing = float(1).sub(smoothstep(0.06, 0.72, cosView))
      out.assign(mix(out, pearlescence, grazing.mul(lit).mul(0.23)))

      If(fieldWidth.lessThan(0.49), () => {
        const id = cellNoise(grid.floor(), cellCount, phases.y.mul(7)).toVar()
        const center = vec2(id.mul(29.3).fract(), id.mul(61.1).fract()).mul(0.34).add(0.33)
        const local = grid.fract().sub(center).toVar()
        const skew = id.mul(7.7).fract().sub(0.5).mul(1.45)
        const edge = max(local.x.add(local.y.mul(skew)).abs(), local.y.mul(1.55).sub(local.x.mul(0.35)).abs())
        const shard = float(1).sub(smoothstep(0.06, 0.22, edge)).toVar()
        const tilt = vec3(id.mul(31.2).fract().sub(0.5), 0, id.mul(17.9).fract().sub(0.5)).mul(0.94)
        const halfway = sun.add(view).toVar()
        const facing = n.add(tilt).normalize().dot(halfway.div(halfway.length().max(1e-4))).toVar()
        const flashed = smoothstep(0.45, 0.91, facing).mul(lit).toVar()
        const shift = cosView.mul(0.87).add(id.mul(23.3).fract().mul(0.35))
        const spectral = mix(cool, violet, smoothstep(0.18, 0.78, shift))
        const hue = mix(spectral, color(0xffc494), smoothstep(0.964, 0.994, id).mul(0.9))
        const rimLight = mix(hue, pearl, smoothstep(0.90, 1.0, facing).mul(0.28))
        const amount = smoothstep(0.70, 0.92, id).mul(shard).mul(flashed).mul(resolution)
        out.assign(mix(out, rimLight.mul(1.20).min(vec3(1)), amount))
      })
    })
    return out
  })()

  // The Moon palette still supplies the rock's base. Powder and darker exposed material vary
  // through the shared terrain noise, with a restrained warm albedo bias under the cold sky.
  const bare = signals.y
  const ash = smoothstep(-0.60, 0.59, regolith.x.add(regolith.y.mul(0.57))).toVar()
  const dryTone = ash.mul(0.32).add(0.43).add(regolith.y.mul(0.09))
  const grainHeight = regolith.x.mul(0.27).add(regolith.y.mul(0.14)).mul(bare)
  return {
    ice: signals.x,
    iceColour,
    relief: rock.x.add(grainHeight).add(layers.w.mul(signals.x)),
    rockTint: float(1).add(bare.mul(dryTone.sub(1))).add(rock.y),
    rockBalance: mix(vec3(1), vec3(1.04, 0.96, 0.80), bare),
    rockCoverage: bare,
    rockRoughness: float(0.84).add(ash.mul(0.11)),
    iceRoughness: float(0.46).add(layers.y.mul(0.13)).sub(layers.x.mul(0.08)),
  }
}
