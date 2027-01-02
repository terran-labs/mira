import { If, atan, cameraViewMatrix, dot, float, floor, fract, max, mix, positionView, renderGroup, sin, smoothstep, uniform, vec2, vec3, vec4 } from 'three/tsl'
import type { Node } from 'three/webgpu'
import { midPassCopyNode } from '../../core/midPassCopy'
import { softParticlesActiveNode, type ParticleLightingNodes } from '../../fx/softDepth'
import { snowWakeDensity } from '../../../shared/params'
import { fireNoise } from './sprites'

// TSL graph nodes, as in sprites.ts.
type N = any // eslint-disable-line @typescript-eslint/no-explicit-any
export const SNOW_GRAVITY = 9.81
const density = uniform(1).setGroup(renderGroup).onRenderUpdate(() => snowWakeDensity.value)

/** Width, height and orientation in view space. Sheets run along the projected
 * track and stretch across a longer stride on cheaper presets. Fine crystals
 * follow the tangent of the falling arc, including its turn over the crest. */
export function snowShape(v: N, slowed: N, t: N, seed: N, spray: N): N {
  const result = vec3(1, 1, 0).toVar()
  If(spray, () => {
    const tangent = v.mul(slowed).sub(vec3(0, t.mul(SNOW_GRAVITY), 0))
    const flight = cameraViewMatrix.mul(vec4(tangent, 0)).xy.toVar()
    result.y.assign(flight.length().mul(seed.y.mul(.21).add(.26)).add(1))
    result.z.assign(atan(flight.y, flight.x.add(.0001)).sub(Math.PI / 2))
  }).Else(() => {
    const back = cameraViewMatrix.mul(vec4(v.x, 0, v.z, 0)).xy.toVar()
    result.x.assign(seed.x.mul(.56).add(1.58).div(density.max(.25).sqrt()))
    result.y.assign(seed.y.mul(.29).add(.67))
    result.z.assign(atan(back.y, back.x.add(.0001)).add(seed.y.sub(.5).mul(.42)).add(t.mul(seed.x.sub(.5))))
  })
  return result
}

// A scalar noise potential and its analytic 2D curl. The four corner hashes
// serve both the large eddies and their perpendicular flow, without extra taps.
function eddy(q: Node<'vec2'>): Node<'vec3'> {
  const i = floor(q).toVar(), f = fract(q).toVar()
  const u = f.mul(f).mul(float(3).sub(f.mul(2))).toVar()
  const du = f.mul(f.oneMinus()).mul(6).toVar()
  const x = i.xxxx.add(vec4(0, 1, 0, 1)), y = i.yyyy.add(vec4(0, 0, 1, 1))
  const h = fract(sin(x.mul(127.1).add(y.mul(311.7))).mul(43758.5453)).toVar()
  const a = mix(h.x, h.y, u.x).toVar(), b = mix(h.z, h.w, u.x).toVar()
  return vec3(b.sub(a).mul(du.y), mix(h.x.sub(h.y), h.z.sub(h.w), u.y).mul(du.x), mix(a, b, u.y))
}

/** Normal alpha coverage and linear scattering colour for a swept snow sheet
 * or a fan of crystals. The depth fade and scene air are applied by the batch. */
export function snowPowder(p: N, meta: N, octaves: number, light: ParticleLightingNodes, fill: N): N {
  const age = meta.z, life = meta.w.abs().toVar()
  const seed = meta.xy, spray = meta.w.lessThan(0)
  const result = vec4(0).toVar()
  const edge: N = max(p.x.abs(), p.y.abs()).toVar()
  If(edge.lessThan(.99), () => {
    const cover = float(0).toVar(), glint = float(0).toVar(), relief = float(0).toVar()
    If(spray, () => {
      // Scatter short crystal trails inside the moving fan. Random offsets in
      // both axes break up the comb that evenly spaced filaments make in profile.
      const grid = vec2(p.x.mul(float(3.2).sub(p.y.mul(.64))), p.y.mul(2.7)).add(seed.mul(51)).toVar()
      const cell = floor(grid).toVar()
      const hash = sin(cell.x.mul(41.37).add(cell.y.mul(73.91)))
      const rnd = fract(vec4(43758.55, 2371.43, 13591.17, 9147.79).mul(hash)).toVar()
      const d = fract(grid).sub(.5).sub(rnd.xy.sub(.5).mul(vec2(.55, .36))).toVar()
      const strand = smoothstep(.025, .225, d.x.add(d.y.mul(rnd.w.sub(.5).mul(.45))).abs()).oneMinus()
      const length = smoothstep(.035, rnd.z.mul(.23).add(.11), d.y.abs()).oneMinus()
      cover.assign(strand.mul(length).mul(smoothstep(.15, .56, rnd.w)))
      glint.assign(smoothstep(.72, .98, rnd.w).mul(smoothstep(.63, 1, sin(age.mul(47).add(rnd.z.mul(31))))).mul(2).add(.3))
      relief.assign(.82)
    }).Else(() => {
      const q = p.mul(vec2(2.5, 1.5)).add(seed.mul(35)).add(vec2(age.mul(.5), age.negate())).toVar()
      const flow = eddy(q).toVar()
      const warped = q.add(flow.xy.mul(life.mul(.42).add(.29))).toVar()
      const mid = fireNoise(warped.mul(2.18).add(vec2(0, age.mul(1.2)))).toVar()
      const fbm = flow.z.mul(.57).add(mid.mul(.43)).toVar()
      if (octaves > 1) If(density.greaterThan(.5).and(positionView.z.greaterThan(-45)), () => {
        const fine = fireNoise(warped.mul(5.36).sub(age.mul(1.6)))
        fbm.addAssign(fine.sub(.5).mul(.29).mul(smoothstep(-45, -15, positionView.z)))
      })
      // The field shears the crest and tears holes in the sheet as it thins.
      // Only the outer guard knows the bounds of the billboard.
      const across = p.y.add(flow.x.mul(.18)).add(mid.sub(.5).mul(.38)).abs()
      const depth = fbm.mul(.85).add(.22).sub(across.mul(.65)).sub(p.x.mul(p.x).mul(.37)).sub(life.mul(.25)).toVar()
      cover.assign(smoothstep(.01, life.mul(.32).add(.49), depth).mul(fbm.mul(.64).add(.29)))
      relief.assign(fbm)
    })
    const feather = smoothstep(.63, .99, edge).oneMinus()
    cover.mulAssign(feather)
    If(midPassCopyNode.lessThan(.5).or(softParticlesActiveNode().lessThan(.5)), () => {
      cover.mulAssign(smoothstep(-.94, -.12, p.y))
    })
    // The active directional key follows the sun and moon. Forward scattering
    // is strongest through a thin edge. Low, dense snow keeps blue sky bounce.
    const forward = dot(positionView.xyz.normalize(), light.sunViewDir).max(0).toVar()
    const rim = forward.mul(forward).mul(forward).mul(cover.oneMinus()).toVar()
    // Vary the sunlit fraction across each eddy. Fresh pockets near the
    // tread are shaded by the surrounding cloud, especially against bright snow.
    const crest = smoothstep(.39, .86, relief).mul(.7).add(life.mul(.35)).toVar()
    const ambient = mix(light.groundRad.mul(vec3(.36, .52, .76)), light.skyRad, crest)
    const key = light.sunRad.mul(crest.mul(.91).add(.035).add(rim.mul(.94)))
    const silver = vec3(.76, .88, 1.08).mul(fill.x).mul(crest.add(.34).add(rim.mul(.55)))
    const warm = vec3(1.4, .81, .45).mul(fill.y).mul(smoothstep(0, .18, age).oneMinus())
    const rgb = ambient.add(key).add(silver).add(warm).mul(glint.add(1))
    result.assign(vec4(rgb, cover))
  })
  return result
}
