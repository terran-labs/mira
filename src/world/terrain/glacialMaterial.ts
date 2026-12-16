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
  const dust = float(offset.dot(vec2(2.3, -1.8)).div(radius).add(id.mul(4)).sin().mul(0.31).add(0.69))
  return vec2(rim.mul(0.56).sub(bowl), rim.mul(0.085).add(apron.mul(dust).mul(0.063)).sub(bowl.mul(0.08))).mul(visible)
})

/** Glacial's terrain-only finish. The mask follows the CPU atlas sampler, including across wraps. */
export function glacialSurface(
  uv: GroundNode, phases: GroundNode, normal: GroundNode, toEye: GroundNode,
  sun: GroundNode, land: GroundNode, lean: boolean,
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
    const split = smoothstep(0.81, 0.995, fracture.cos())
      .mul(smoothstep(0.63, 0.96, cross.mul(3).add(sweep.mul(4).sin()).cos()))
      .mul(resolved(fracture)).toVar()
    return vec3(ridge, split, ridge.mul(0.12).sub(split.mul(0.09)))
  })().toVar()

  const rock = Fn(() => {
    const width = max(footprint(uv.x), footprint(uv.y)).toVar()
    const bare = signals.y.mul(smoothstep(0.67, 0.97, normal.y)).toVar()
    const response = vec2(0).toVar()
    If(bare.greaterThan(0.001).and(width.lessThan(0.13 / 7)), () => {
      response.assign(impact(uv, width, float(7), phases.x.mul(4)).mul(vec2(1.5, 1)))
      if (!lean) {
        If(width.lessThan(0.13 / 19), () => {
          response.addAssign(impact(uv, width, float(19), phases.z.mul(7).add(9)).mul(vec2(0.52, 0.72)))
        })
      }
    })
    return response.mul(bare)
  })().toVar()

  const iceColour = Fn(() => {
    const depth = color(0x8aafc4)
    const pearl = color(0xe3e6e0)
    const inhomogeneity = signals.z.mul(4).add(signals.w.mul(3)).cos().toVar()
    const milky = mix(depth, pearl, inhomogeneity.mul(0.19).add(0.73).add(layers.x.mul(0.13)).clamp(0, 1))
    const out = mix(milky, color(0x678da9), layers.y.mul(0.29)).toVar()
    const cellCount = 256
    const grid = uv.mul(cellCount).toVar()
    const fieldWidth = max(footprint(grid.x), footprint(grid.y)).toVar()
    // Screen-space filtering is evaluated outside the branch, using continuous tile coordinates.
    const resolution = float(1).sub(smoothstep(0.15, 0.49, fieldWidth)).toVar()
    If(signals.x.greaterThan(0), () => {
      const view = toEye.normalize().toVar()
      const n = normal.normalize().toVar()
      const cosView = n.dot(view).clamp(0, 1).toVar()
      const lit = smoothstep(-0.04, 0.32, n.dot(sun)).toVar()
      const cool = color(0x91c7c3), violet = color(0xb2a9cf)
      const pearlescence = mix(cool, violet, inhomogeneity.mul(0.5).add(0.5))
      const grazing = float(1).sub(smoothstep(0.06, 0.72, cosView))
      out.assign(mix(out, pearlescence, grazing.mul(lit).mul(0.19)))

      If(fieldWidth.lessThan(0.49), () => {
        const id = cellNoise(grid.floor(), cellCount, phases.y.mul(7)).toVar()
        const local = grid.fract().sub(0.5).toVar()
        const skew = id.mul(7.7).fract().sub(0.5).mul(1.25)
        const edge = max(local.x.add(local.y.mul(skew)).abs(), local.y.mul(1.35).sub(local.x.mul(0.31)).abs())
        const shard = float(1).sub(smoothstep(0.10, 0.30, edge))
        const tilt = vec3(id.mul(31.2).fract().sub(0.5), 0, id.mul(17.9).fract().sub(0.5)).mul(0.75)
        const halfway = sun.add(view).toVar()
        const facing = n.add(tilt).normalize().dot(halfway.div(halfway.length().max(1e-4))).toVar()
        const flashed = smoothstep(0.64, 0.95, facing).mul(lit)
        const shift = cosView.mul(0.78).add(id.mul(23.3).fract().mul(0.32))
        const spectral = mix(cool, violet, smoothstep(0.25, 0.78, shift))
        const glint = mix(spectral, pearl, smoothstep(0.86, 1.0, facing).mul(0.63))
        const hue = mix(glint, color(0xe0b59b), smoothstep(0.969, 0.995, id).mul(0.82))
        const amount = smoothstep(0.77, 0.95, id).mul(shard).mul(flashed).mul(resolution)
        out.assign(mix(out, hue, amount))
      })
    })
    return out
  })()

  return {
    ice: signals.x,
    iceColour,
    relief: rock.x.add(layers.z.mul(signals.x)),
    rockTint: rock.y.add(1),
    iceRoughness: float(0.32).add(layers.y.mul(0.17)).add(layers.x.mul(0.06)),
  }
}
