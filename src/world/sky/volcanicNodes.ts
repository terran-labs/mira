/** Volcanic skies share the dome's view ray, exposure, extinction and horizon veil.
 * Only the chosen branch is assembled. Distances in the plume are in units of 400 m. */
import { Break, Fn, If, Loop, abs, dot, exp, float, length, max, mix, sin, smoothstep, time, vec2, vec3 } from 'three/tsl'
import { fastNoise3 } from '../../core/shaderF16'
import type { VolcanicSky } from '../weather/volcanicSky'

// TSL arithmetic over scalar and vector nodes.
type N = any
type Noise = (p: N) => N
const fade = (lo: number, hi: number, x: N): N => float(1).sub(smoothstep(lo, hi, x))
const bell = (x: N): N => exp(x.mul(x).negate())

/** A thin inclined plane, split by gaps in particle density. The planet shades
 * the anti-solar side. Keep the finest lanes below one cycle per two pixels. */
function ring(rgb: N, d: N, sun: N, storm: N, noise: Noise) {
  const u = dot(d, vec3(0.25, 0.84, 0.51)).add(d.y.mul(d.y).mul(0.32)).add(0.018).toVar() as N
  const r = abs(u).toVar() as N
  If(r.lessThan(0.12), () => {
    const longitude = d.x.mul(4).add(d.z.mul(6)).toVar()
    const dust = noise(vec2(longitude, u.mul(105))).toVar()
    const lanes = sin(u.mul(360)).mul(0.19).add(sin(u.mul(665)).mul(0.11)).add(0.7).toVar()
    If(storm.z.greaterThan(6), () => { lanes.addAssign(sin(u.mul(1120)).mul(0.1)) })
    const gap = smoothstep(0.0015, 0.004, abs(u.sub(0.019)))
    const core = bell(u.mul(33)).mul(gap).mul(lanes.add(dust.mul(0.17)))
    const outside = bell(u.add(0.044).mul(220)).add(bell(u.sub(0.039).mul(340)))
    const light = core.add(outside.mul(0.42)).add(bell(u.mul(17)).mul(0.14)).mul(fade(0.075, 0.12, r))
    const shadow = smoothstep(-0.94, -0.77, dot(d, sun))
    const tint = mix(vec3(0.085, 0.12, 0.21), vec3(0.18, 0.115, 0.108), bell(u.sub(0.008).mul(122)))
    rgb.addAssign(tint.mul(light).mul(shadow).mul(smoothstep(-0.035, 0.21, d.y)))
  })
}

/** Coordinates relative to the vent, projected onto the vertical plane through it.
 * The crosswind axis turns with the sight line. Using the vent's depth keeps the
 * waves over the same summit as the observer crosses the wrapping seam. */
function section(d: N, vent: N) {
  const dist = max(1, length(vent.xz)).toVar() as N
  const axis = vent.xz.div(dist).toVar()
  const facing = dot(axis, d.xz).toVar() as N
  const along = dist.div(max(0.08, facing)).toVar()
  const p = vec2(d.x.mul(axis.y).sub(d.z.mul(axis.x)).mul(along), d.y.mul(along).sub(vent.y)).mul(0.0025).toVar() as N
  const weight = smoothstep(0.08, 0.28, facing).mul(smoothstep(40, 180, dist)).mul(fade(1000, 1600, dist)).toVar() as N
  return { p, weight, dist }
}

function halos(rgb: N, d: N, vent: N, noise: Noise, secondary: boolean) {
  const { p, weight } = section(d, vent)
  If(weight.greaterThan(0.001), () => {
    const wind = time.mul(0.022)
    const eddy = noise(p.mul(vec2(4, 15)).add(vec2(wind, 0))).toVar()
    const x = p.x.add(eddy.mul(0.009)).toVar()
    if (!secondary) {
      // A spreading inversion caps the column, with a dark upper lip and hot centre.
      const warp = noise(p.mul(4)).mul(0.095).add(noise(p.mul(12)).mul(0.036))
      const level = p.y.add(eddy.mul(0.045)).add(warp).toVar()
      // Diffuse vent light spreads and falls off as it rises between the caps.
      const spread = p.y.clamp(0, 1).mul(0.52).add(0.19)
      const ember = bell(x.add(warp.mul(0.42)).div(spread)).mul(bell(p.y.mul(2.9))).mul(smoothstep(-0.28, 0.09, p.y))
      rgb.addAssign(vec3(0.6, 0.129, 0.028).mul(ember.mul(weight)))
      const shelf = smoothstep(0.81, 1.02, level).mul(fade(1.41, 1.49, level)).mul(fade(1.1, 2.75, abs(x)))
      const hot = bell(x.mul(1.42)).mul(fade(0.85, 1.39, level))
      const slate = vec3(0.03, 0.043, 0.084).mul(eddy.mul(0.35).add(1))
      const curls = noise(vec2(x.mul(11), level.mul(19))).mul(0.55).add(eddy.mul(0.7)).add(0.83)
      rgb.assign(mix(rgb, slate.add(vec3(0.55, 0.12, 0.035).mul(hot.mul(curls.max(0)))), shelf.mul(weight)))
    }
    // Two parabolic surfaces meet at the wingtips. Only the outer silhouette
    // feathers out. Shade the full column from the cold crown to the hot base.
    const caps = secondary ? [[0.057, 0.31, 0.037]] : [[0.68, 1.29, 0.149], [0.38, 0.85, 0.102], [0.18, 0.51, 0.068]]
    for (const [height, radius, depth] of caps) {
      const u = x.div(radius).toVar()
      const span = u.mul(u).toVar()
      const v = p.y.sub(height).div(depth).add(span.mul(0.23)).add(eddy.mul(0.073)).toVar()
      const wave = fade(0.83, 1.075, span.add(abs(v))).mul(weight)
      const layer = v.div(max(0.18, float(1).sub(span))).clamp(-1, 1).toVar()
      const rim = bell(layer.sub(0.68).mul(4.3)).mul(fade(-0.85, 0.97, u))
      const top = vec3(0.025, 0.037, 0.079).add(vec3(0.15, 0.22, 0.33).mul(rim))
      const bounce = fade(-0.9, 0.26, layer).mul(bell(u.mul(1.55))).mul(secondary ? 0.36 : 1 - height * 0.64)
      const silk = sin(layer.mul(13).add(eddy.mul(2))).mul(0.065).add(eddy.mul(0.23)).add(1)
      rgb.assign(mix(rgb, top.add(vec3(1.01, 0.207, 0.047).mul(bounce)).mul(silk), wave))
    }
  })
}

/** Return strokes follow the same branching leader. Only a small patch of
 * cloud around the channel receives the short-lived lavender sheet light. */
function lightning(rgb: N, p: N, storm: N, weight: N, noise: Noise) {
  If(storm.x.greaterThan(0.001), () => {
    const h = p.y.toVar(), seed = storm.y.mul(53)
    const bend = (y: N): N => noise(vec2(y.mul(6), seed)).mul(0.13)
      .add(noise(vec2(y.mul(25), seed)).mul(0.044)).add(noise(vec2(y.mul(95), seed)).mul(0.014))
    const x = p.x.sub(h.mul(storm.y.sub(0.5).mul(0.94))).sub(bend(h)).toVar()
    const line = (dx: N): N => bell(dx.mul(237)).mul(2.7).add(bell(dx.mul(50)).mul(0.48))
    const bolt = line(x).mul(smoothstep(0, 0.21, h)).mul(fade(1.05, 1.3, h)).toVar()
    // Give the three forks a single function with a stable name across beauty passes.
    const branch = Fn(([h, x, seed, fork, slope]: [N, N, N, N, N]) => {
      const t = h.sub(fork).toVar()
      const off = t.mul(slope).add(sin(t.mul(45)).mul(0.018))
        .add(noise(vec2(t.mul(21), seed.add(fork))).mul(smoothstep(0, 0.12, abs(t))).mul(0.079))
      return line(x.add(off)).mul(smoothstep(-0.37, -0.14, t)).mul(fade(-0.02, 0, t)).mul(0.58)
    }).setLayout({
      name: 'lightningFork',
      type: 'float',
      inputs: ['h', 'x', 'seed', 'fork', 'slope'].map(name => ({ name, type: 'float' })),
    }) as (h: N, x: N, seed: N, fork: N, slope: N) => N
    for (const [fork, slope] of [[0.93, 0.68], [0.68, -0.62], [0.51, 0.52]]) {
      bolt.addAssign(branch(h, x, seed, float(fork), float(slope)))
    }
    rgb.addAssign(vec3(1.7, 1.36, 2).mul(bolt.mul(storm.x).mul(weight)))
  })
}

function plume(rgb: N, d: N, vent: N, storm: N, noise: Noise) {
  const { p, weight } = section(d, vent)
  If(weight.greaterThan(0.001).and(abs(p.x).lessThan(2.3)).and(p.y.greaterThan(-0.25)).and(p.y.lessThan(2.4)), () => {
    const h = p.y.toVar()
    const drift = time.mul(0.045)
    const centre = h.mul(h).mul(0.12).add(sin(h.mul(5).sub(drift)).mul(0.062))
    const radius = smoothstep(-0.12, 1.25, h).mul(0.78).add(0.195).toVar()
    const step = float(2).div(storm.z).toVar() as N
    const light = vec3(0).toVar() as N, trans = float(1).toVar() as N
    const ripple = noise(p.mul(12).sub(vec2(0, drift))).mul(0.09).add(noise(p.mul(31)).mul(0.037))
    const wind = vec3(p.x.sub(centre), h.sub(drift.mul(0.65)), storm.w).toVar() as N
    const sheet = bell(p.x.sub(h.mul(storm.y.sub(0.5))).mul(2.6)).mul(bell(h.sub(0.9).mul(2))).mul(storm.x).toVar()
    const hot = bell(h.mul(2.1)).mul(bell(p.x.mul(4))).toVar()
    Loop(12, ({ i }: N) => {
      If(float(i).greaterThanEqual(storm.z).or(trans.lessThan(0.025)), () => { Break() })
      const z = float(i).add(0.5).mul(step).sub(1).toVar() as N
      const q = wind.add(vec3(0, 0, z)).mul(4.35).toVar()
      const billow = fastNoise3(q).mul(0.37).add(fastNoise3(q.mul(2.37)).mul(0.17)).toVar() as N
      If(storm.z.greaterThan(6), () => { billow.addAssign(fastNoise3(q.mul(5.8)).mul(0.09)) })
      const depth = radius.sub(length(vec2(wind.x, z))).add(billow).add(ripple).add(hot.mul(0.13)).toVar()
      const shape = smoothstep(-0.19, 0.12, h).mul(fade(1.52, 2.16, h.add(billow)))
      const extinction = smoothstep(-0.08, 0.22, depth).mul(shape).mul(step).mul(6)
      const alpha = float(1).sub(exp(extinction.negate())).toVar()
      const edge = fade(-0.12, 0.34, depth).toVar()
      const colour = vec3(0.023, 0.019, 0.039).add(vec3(0.19, 0.2, 0.31).mul(edge.mul(edge)))
        .add(vec3(1.7, 0.28, 0.047).mul(hot.mul(billow.add(0.8))))
        .add(vec3(0.64, 0.36, 0.89).mul(sheet.mul(edge.add(0.28))))
      light.addAssign(colour.mul(alpha.mul(trans)))
      trans.mulAssign(float(1).sub(alpha))
    })
    rgb.assign(mix(rgb, rgb.mul(trans).add(light), weight))
    lightning(rgb, p, storm, weight, noise)
  })
}

function strata(rgb: N, d: N, sun: N, storm: N, noise: Noise) {
  const layer = d.y.add(d.z.mul(0.064)).add(d.x.mul(0.021)).toVar()
  const curl = noise(d.xz.mul(3).add(time.mul(0.006))).mul(0.008)
  const q = vec2(d.z.sub(d.x).mul(1.8).add(time.mul(0.013)), layer.add(curl).mul(21)).toVar() as N
  const grain = noise(q).add(noise(q.mul(vec2(1.4, 3.4))).mul(0.49)).toVar()
  If(storm.z.greaterThan(6), () => { grain.addAssign(noise(q.mul(7)).mul(0.25)) })
  const forward = max(dot(d, sun), 0).toVar() as N
  const near = forward.mul(forward).mul(forward).toVar()
  const sheet = smoothstep(0.15, 0.95, grain).mul(fade(0.16, 0.64, layer)).mul(smoothstep(-0.2, 0.05, layer))
  rgb.assign(mix(rgb, vec3(0.19, 0.105, 0.13).add(vec3(1.2, 0.59, 0.23).mul(near)), sheet.mul(0.38)))
  // Project broken gaps in the ash along the light. The existing terrain-shadow
  // march carries the same sun through the ridges in front of this distant layer.
  const delta = d.sub(sun).toVar()
  const fan = delta.div(max(0.035, length(delta))).toVar()
  const gap = noise(fan.xz.mul(4)).add(noise(fan.zy.mul(14)).mul(0.22))
  const rays = smoothstep(-0.1, 0.81, gap).mul(near).mul(near).mul(smoothstep(0.035, 0.18, length(delta))).mul(smoothstep(-0.1, 0.05, sun.y))
    .mul(fade(0.28, 0.94, d.y)).mul(smoothstep(-0.2, 0.03, d.y))
  rgb.addAssign(vec3(0.18, 0.091, 0.045).mul(rays))
}

export function volcanicDeck(mode: VolcanicSky, sky: N, d: N, sun: N, vent: N, spire: N, storm: N, exposure: N, noise: Noise) {
  const scale = max(0.25, exposure).toVar() as N
  const rgb = sky.mul(scale).toVar('volcanicRadiance')
  if (mode === 1) ring(rgb, d, sun, storm, noise)
  if (mode === 2) {
    halos(rgb, d, spire, noise, true)
    halos(rgb, d, vent, noise, false)
  }
  if (mode === 3) plume(rgb, d, vent, storm, noise)
  if (mode === 4) strata(rgb, d, sun, storm, noise)
  sky.assign(mix(sky, rgb.div(scale), vent.w))
}
