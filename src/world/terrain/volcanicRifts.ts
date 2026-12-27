/** Exterior volcanic glass. Built only for Fire and old Obsidian saves. */
import { Fn, If, cameraPosition, color, float, max, min, mix, sin, smoothstep, time, vec3, vec4 } from 'three/tsl'
import { RIFT, soilClassifier } from './regionalGeology'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Signal = any

const soil = soilClassifier<Signal>((a, b, x) => smoothstep(a, b, x), (a, b) => a.mul(b), a => float(1).sub(a))

export function exposedGlass(height: Signal, up: Signal, rock: Signal, flow: Signal): Signal {
  return float(1).sub(soil(height, up, rock, flow)).toVar()
}

/** Distance in metres to two joint families. Fractures change direction at
 * brittle corners, then branch into thinner transverse joints. The folding
 * works in 3D so a cut continues up a cliff instead of smearing vertically. */
const joint = Fn(([at, warp]: [Signal, Signal]) => {
  const u = at.dot(vec3(0.82, 0.41, 0.57)).add(warp).toVar()
  const v = at.dot(vec3(-0.57, 0.73, 0.82)).sub(warp.mul(0.56)).toVar()
  const fold = (x: Signal) => x.fract().sub(0.5).abs()
  const across = u.add(fold(v.mul(0.16)).mul(2.8)).add(fold(v.mul(0.53)).mul(0.71)).toVar()
  const branch = v.add(fold(u.mul(0.23)).mul(1.85))
  return min(fold(across.mul(1 / 13)).mul(13), fold(branch.mul(1 / 19)).mul(34)).toVar()
}, { at: 'vec3', warp: 'float', return: 'float' }) as (at: Signal, warp: Signal) => Signal

/** RGB is emitted light, W the reflectance of the striated crust and its chipped lip. */
export function volcanicRifts(
  p: Signal, at: Signal, normal: Signal, glass: Signal, natural: Signal,
  big: Signal, mid: Signal, grit: Signal, footprint: Signal,
): Signal {
  return Fn(() => {
    const out = vec4(0, 0, 0, 1).toVar()
    const rock = smoothstep(0.48, 0.93, float(glass)).mul(float(natural)).toVar()
    const pixel = float(footprint).toVar()
    If(rock.greaterThan(0.001).and(pixel.lessThan(0.85)), () => {
      const warp = mid.mul(2.7).add(big.mul(4)).add(grit.mul(0.27)).toVar()
      // Flow banding: the glass folded over itself while it still ran. The run leans, and the ground's own noise turns
      // it as fast as the lean carries it, so no band keeps to a level or beside its neighbour for long. They come unevenly
      // spaced and thick, in patches between plain glass, and leave before a band is finer than a few pixels.
      const run = at.dot(vec3(3.8, 4.2, -3.1)).add(big.mul(50)).add(mid.mul(44)).add(grit.mul(4.4)).toVar()
      const ribbon = sin(run.add(sin(run.mul(0.43).add(mid.mul(6))).mul(1.7))).mul(0.5).add(0.5)
      const edges = float(0.8).sub(grit.mul(0.55)).clamp(0.6, 0.94)
      const patch = smoothstep(-0.12, 0.3, sin(at.dot(vec3(0.23, 0.17, -0.29)).add(mid.mul(5))).mul(0.3).add(grit.mul(0.7)))
      const stria = smoothstep(edges, 1, ribbon).mul(0.46).sub(0.09).mul(patch)
      out.w.addAssign(stria.mul(rock).mul(float(1).sub(smoothstep(0.03, 0.12, pixel))))

      const heat = smoothstep(-0.15, 0.42, mid.add(big.mul(0.58)).add(grit.mul(0.19))).toVar()
      const width = heat.mul(0.16).add(0.035).toVar()
      const edge = joint(at, warp)
      const aa = pixel.mul(0.42).clamp(0.012, 0.36).toVar()
      const gap = edge.sub(width).toVar()
      If(gap.lessThan(aa.add(0.14)).and(heat.greaterThan(0.01)), () => {
        // Follow the viewing ray down to a second plane 9 cm below the surface.
        // Only the part seen THROUGH the unshifted aperture can shine. At a
        // grazing angle the nearer wall hides the pool and catches its glow.
        const view = cameraPosition.sub(p).normalize().toVar()
        const facing = view.dot(normal).toVar()
        const tangent = view.sub(normal.mul(facing))
        const below = at.sub(tangent.mul(float(0.09).div(max(0.15, facing)))).toVar()
        const floor = joint(below, warp)
        const open = float(1).sub(smoothstep(aa.negate(), aa, gap)).toVar()
        const depth = float(1).sub(smoothstep(0, width.add(aa), floor)).toVar()
        const bevel = float(1).sub(smoothstep(0, aa.add(0.13), gap)).toVar()
        const lip = bevel.sub(open).max(0)
        const fade = rock.mul(heat).mul(float(1).sub(smoothstep(0.28, 0.85, pixel))).toVar()
        out.w.mulAssign(float(1).sub(bevel.mul(fade).mul(0.93)))
        const pool = mix(color(RIFT.molten), color(RIFT.core), smoothstep(0.58, 0.94, depth))
        const light = mix(color(RIFT.ember).mul(0.43), pool.mul(1.45), smoothstep(0.02, 0.74, depth))
        const pulse = sin(time.mul(0.74).add(big.mul(6)).add(mid)).mul(0.09).add(0.94)
        const rim = color(RIFT.molten).mul(lip.mul(0.052))
        out.xyz.assign(light.mul(open).add(rim).mul(fade).mul(pulse).mul(width.div(max(width, aa))))
      })
    })
    return out
  })().toVar()
}
