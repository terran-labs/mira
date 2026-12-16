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
    const phase = signals.z.mul(73).add(signals.w.mul(3).sin().mul(2.8)).toVar()
    const grain = phase.mul(4).add(signals.w.mul(11).sin()).toVar()
    const band = phase.sin().mul(0.5).add(0.5).toVar()
    const sheen = resolved(phase).toVar()
    const compression = smoothstep(0.52, 0.98, band).mul(sheen)
    const split = smoothstep(0.83, 0.99, grain.sin())
      .mul(smoothstep(0.32, 0.68, signals.w.mul(17).add(signals.z.mul(6)).cos().mul(0.5).add(0.5)))
      .mul(resolved(grain)).toVar()
    return vec3(compression, split, phase.sin().mul(sheen).mul(0.14).sub(split.mul(0.13)))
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
    const deep = color(0x78aebf)
    const surface = color(0xb8d3d7)
    const strata = signals.z.mul(5).add(signals.w.mul(3)).cos().mul(0.29).add(0.53)
    const milky = mix(deep, surface, strata.add(layers.x.mul(0.24)).clamp(0, 1))
    const out = mix(milky, color(0x426b88), layers.y.mul(0.57)).toVar()
    const grid = uv.mul(384).toVar()
    const fieldWidth = max(footprint(grid.x), footprint(grid.y)).toVar()
    // Filter the entire facet before the projected cell edge can resolve to a single pixel.
    const resolution = float(1).sub(smoothstep(0.15, 0.46, fieldWidth))
    If(signals.x.greaterThan(0.001).and(fieldWidth.lessThan(0.46)), () => {
      const id = cellNoise(grid.floor(), 384, phases.y.mul(7)).toVar()
      const facet = grid.fract().sub(0.5).toVar()
      const edge = max(facet.x.add(facet.y.mul(0.45)).abs(), facet.y.abs().mul(1.35))
      const shard = float(1).sub(smoothstep(0.14, 0.32, edge))
      const view = toEye.normalize().toVar()
      const cosView = normal.dot(view).clamp(0, 1).toVar()
      const tilt = vec3(id.mul(31.2).fract().sub(0.5), 0, id.mul(17.9).fract().sub(0.5)).mul(0.45)
      const halfway = sun.add(view).toVar()
      const facing = normal.add(tilt).normalize().dot(halfway.div(halfway.length().max(1e-4))).toVar()
      const flashed = smoothstep(0.87, 0.985, facing).mul(smoothstep(0.0, 0.28, normal.dot(sun)))
      const spectral = mix(color(0x91c7c3), color(0xb2a9cf), smoothstep(0.18, 0.68, cosView))
      const pearl = mix(spectral, color(0xe6e2e7), smoothstep(0.92, 1.0, facing))
      const hue = mix(pearl, color(0xd5b69f), smoothstep(0.976, 0.999, id).mul(0.52))
      const amount = smoothstep(0.87, 0.96, id).mul(shard).mul(flashed).mul(resolution).mul(0.77)
      out.assign(mix(out, hue, amount))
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
