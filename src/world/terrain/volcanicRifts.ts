/** Exterior volcanic glass. Built only for Fire and old Obsidian saves. */
import { Fn, If, cameraPosition, color, float, max, min, mix, sin, smoothstep, time, vec3, vec4 } from 'three/tsl'
import * as THREE from 'three/webgpu'
import { GLASS_FLASH, GLASS_OPEN, RIFT, soilClassifier } from './regionalGeology'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Signal = any

const soil = soilClassifier<Signal>((a, b, x) => smoothstep(a, b, x), (a, b) => a.mul(b), a => float(1).sub(a))

export function exposedGlass(height: Signal, up: Signal, rock: Signal, flow: Signal): Signal {
  return float(1).sub(soil(height, up, rock, flow)).toVar()
}

/** How open to the sky glass lies that stands `up` (its normal's height): 0 on a sheared face, 1 on an open slope. */
const openGlass = (up: Signal): Signal => smoothstep(GLASS_OPEN[0], GLASS_OPEN[1], up)

/** Holds down the sun's own highlight on glass, and nothing else: the sky, the lamps and the daylight stay as they are. */
class OpenGlassLighting extends THREE.PhysicalLightingModel {
  constructor(private readonly kept: Signal) { super() }

  override direct(input: Signal, builder: THREE.NodeBuilder): void {
    if (!input.lightNode?.light?.isDirectionalLight) { super.direct(input, builder); return }
    const flash = vec3(0).toVar()
    super.direct({ ...input, reflectedLight: { ...input.reflectedLight, directSpecular: flash } }, builder)
    input.reflectedLight.directSpecular.addAssign(flash.mul(this.kept))
  }
}

/** The lighting of ground that carries `glass`; a road is swept, and `paved` keeps its shine. */
export const openGlassLighting = (up: Signal, glass: Signal, paved: Signal): (() => THREE.PhysicalLightingModel) => Object.assign(
  () => new OpenGlassLighting(float(1).sub(mix(1 - GLASS_FLASH.sheared, 1 - GLASS_FLASH.open, openGlass(up)).mul(glass).mul(float(1).sub(paved)))),
  // Lets the sun's node skip ground turned away from it, as it does for the standard material (terminatorNodes.ts).
  { frontFacesOnly: true },
)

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
      // Flow banding: glass that folded over itself while it still ran. The run leans, and the ground's own noise turns
      // it as fast as the lean carries it, so nothing keeps to a level. `slow` gathers thin layers into a family round one
      // fold and spaces them unevenly; `turn` pushes neighbours apart by different amounts, or a broad crag would show ten
      // stripes of one width side by side, and gives each family a brighter one. They swell and pinch along their length,
      // and lie in patches with soft ends. A layer leaves before it is finer than a few pixels, and its patch keeps a sheen.
      const run = at.dot(vec3(3.8, 4.2, -3.1)).add(big.mul(50)).add(mid.mul(44)).add(grit.mul(4.4)).toVar()
      const slow = sin(run.mul(0.43).add(mid.mul(6))).toVar(), turn = sin(run.mul(1.7)).toVar()
      const layer = sin(run.mul(6).add(slow.mul(4)).add(turn.mul(2.4)).add(grit.mul(1.5))).mul(0.5).add(0.5)
      const from = float(0.45).sub(grit.mul(0.9)).sub(turn.mul(0.25)).clamp(0.1, 0.85)
      const single = smoothstep(from, 1, layer).mul(smoothstep(0, 1, turn).mul(0.4).add(0.34))
      const patch = smoothstep(-0.3, 0.25, slow.mul(0.5).add(grit.mul(0.6)).add(mid.mul(1.5)))
      const near = float(1).sub(smoothstep(0.012, 0.045, pixel))
      const stria = single.sub(0.08).mul(near).add(0.1).mul(patch)
      // An open slope has none: under a low sun they drew it as a contour map (#898).
      out.w.addAssign(stria.mul(float(1).sub(openGlass(normal.y))).mul(rock).mul(float(1).sub(smoothstep(0.12, 0.3, pixel))))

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
