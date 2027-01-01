/** Volcanic skies share the dome's view ray, exposure, extinction and horizon veil.
 * Only the chosen branch is assembled. Distances in the plume are in units of 400 m.
 *
 * Light (#1373, second pass). Cloud, ash and plume have an albedo and take the lights the land takes:
 * the key (the sun, or the night's moon or starlight), the sky's fill from above and the ground's bounce
 * from below, all from uniforms (volcanicLight in ../weather/volcanicSky.ts). What the vent, the embers
 * and a stroke give is their own light, scaled by the glow. So a sky is white and grey at noon, copper
 * at dusk and a dim shape over its own fire at night, with no colour fixed for one hour.
 *
 * Detail. `storm.z` is the level's sky.volcanicSteps: 0 draws each sky flat (no 3D noise, no forks, no
 * fine lanes, curls or shafts), above 6 each adds its finest octave. It is a uniform, like every
 * setting here: a level or a slider builds nothing. */
import { Break, Fn, If, Loop, abs, dot, exp, float, length, max, min, mix, sin, smoothstep, time, vec2, vec3 } from 'three/tsl'
import { fastNoise3 } from '../../core/shaderF16'
import { FIRE_COSMIC_VAULT, type VolcanicSky } from '../weather/volcanicSky'

// TSL arithmetic over scalar and vector nodes.
type N = any
type Noise = (p: N) => N
/** The sky mesh's uniforms (AlienSkyMesh.volcanicKey and its neighbours). */
export interface VolcanicLights { key: N, keyDir: N, fill: N, bounce: N, ring: N, look: N, cosmic?: N }
/** The frame's lights in the deck's exposed units, and the settings that ride with them. */
interface Light { key: N, fill: N, bounce: N, dir: N, glow: N, grey: N, density: N, behind: N }
const fade = (lo: number, hi: number, x: N): N => float(1).sub(smoothstep(lo, hi, x))
const bell = (x: N): N => exp(x.mul(x).negate())

/** Cloud or ash under the frame's lights. `facing` is the share of the key that reaches it;
 * `under` runs from 0 for a top open to the sky to 1 for a base that sees only the ground. */
const lit = (L: Light, albedo: N, facing: N, under: N): N =>
  mix(albedo, vec3(0.5), L.grey).mul(L.key.mul(facing).add(mix(L.fill, L.bounce, under)))
/** Light thrown forward through a thin edge: strongest where the eye looks toward the key. */
const lining = (L: Light, d: N): N => { const f = max(dot(d, L.dir), 0).toVar(); return f.mul(f).mul(f) }

/** A thin inclined plane, split by gaps in particle density. The planet shades
 * the anti-solar side. Keep the finest lanes below one cycle per two pixels. */
function ring(rgb: N, d: N, sun: N, storm: N, noise: Noise, lights: VolcanicLights) {
  const axis = lights.ring
  const u = dot(d, axis.xyz).add(d.y.mul(d.y).mul(0.32)).add(0.018).toVar() as N
  const r = abs(u).toVar() as N
  If(r.lessThan(0.12).and(lights.look.x.greaterThan(0)), () => {
    const dust = float(0).toVar() as N
    If(storm.z.greaterThanEqual(1), () => { dust.assign(noise(vec2(d.x.mul(4).add(d.z.mul(6)).add(axis.w), u.mul(105)))) })
    const lanes = sin(u.mul(360).add(axis.w)).mul(0.19).add(sin(u.mul(665)).mul(0.11)).add(0.7).toVar()
    If(storm.z.greaterThan(6), () => { lanes.addAssign(sin(u.mul(1120)).mul(0.1)) })
    const gap = smoothstep(0.0015, 0.004, abs(u.sub(0.019)))
    const core = bell(u.mul(33)).mul(gap).mul(lanes.add(dust.mul(0.17)))
    const outside = bell(u.add(0.044).mul(220)).add(bell(u.sub(0.039).mul(340)))
    const light = core.add(outside.mul(0.42)).add(bell(u.mul(17)).mul(0.14)).mul(fade(0.075, 0.12, r))
    const toward = dot(d, sun).toVar()
    const shadow = smoothstep(-0.94, -0.77, toward)
    // Ring dust throws sunlight forward: the arc brightens where the eye looks along it toward the sun.
    const ahead = max(toward, 0).toVar()
    const phase = ahead.mul(ahead).mul(ahead).mul(0.9).add(1)
    const tint = mix(vec3(0.085, 0.12, 0.21), vec3(0.18, 0.115, 0.108), bell(u.sub(0.008).mul(122)))
    rgb.addAssign(tint.mul(light).mul(shadow).mul(phase).mul(lights.look.x).mul(smoothstep(-0.035, 0.21, d.y)))
  })
}

/** Coordinates relative to the vent, projected onto the vertical plane through it.
 * The crosswind axis turns with the sight line. Using the vent's depth keeps the
 * waves over the same summit as the observer crosses the wrapping seam. */
function section(d: N, vent: N, farReach: N = float(0)) {
  const dist = max(1, length(vent.xz)).toVar() as N
  const axis = vent.xz.div(dist).toVar()
  const facing = dot(axis, d.xz).toVar() as N
  const along = dist.div(max(0.08, facing)).toVar()
  const p = vec2(d.x.mul(axis.y).sub(d.z.mul(axis.x)).mul(along), d.y.mul(along).sub(vent.y)).mul(0.0025).toVar() as N
  const farFade = mix(fade(1000, 1600, dist), fade(2200, 3400, dist), farReach)
  const weight = smoothstep(0.08, 0.28, facing).mul(smoothstep(40, 180, dist)).mul(farFade).toVar() as N
  return { p, weight, dist, axis }
}

function halos(rgb: N, d: N, vent: N, storm: N, noise: Noise, L: Light, lights: VolcanicLights, secondary: boolean) {
  const { p, weight } = section(d, vent)
  If(weight.greaterThan(0.001), () => {
    const wind = time.mul(0.022).add(lights.look.w)
    const eddy = noise(p.mul(vec2(4, 15)).add(vec2(wind, 0))).toVar()
    const x = p.x.add(eddy.mul(0.009)).toVar()
    const cover = min(1, L.density).toVar() as N
    const through = lining(L, d).toVar() as N
    // How high the key stands: a cap's top takes it, its base does not.
    const high = smoothstep(-0.08, 0.34, L.dir.y).toVar() as N
    if (!secondary) {
      // A spreading inversion caps the column, with a dark upper lip and hot centre.
      const warp = noise(p.mul(4)).mul(0.095).add(noise(p.mul(12)).mul(0.036))
      const level = p.y.add(eddy.mul(0.045)).add(warp).toVar()
      // Diffuse vent light spreads and falls off as it rises between the caps.
      const spread = p.y.clamp(0, 1).mul(0.52).add(0.19)
      const ember = bell(x.add(warp.mul(0.42)).div(spread)).mul(bell(p.y.mul(2.9))).mul(smoothstep(-0.28, 0.09, p.y))
      rgb.addAssign(vec3(0.6, 0.129, 0.028).mul(ember.mul(weight).mul(L.glow)))
      const shelf = smoothstep(0.81, 1.02, level).mul(fade(1.41, 1.49, level)).mul(fade(1.1, 2.75, abs(x)))
      const hot = bell(x.mul(1.42)).mul(fade(0.85, 1.39, level))
      // The shelf is seen from below: mostly the ground's bounce and the sky round its edge, and the
      // key only where it rakes in low or shines through the thin lip.
      const lip = smoothstep(1.18, 1.46, level)
      const slate = lit(L, vec3(0.4, 0.42, 0.48), float(1).sub(high).mul(0.3).add(through.mul(lip).mul(0.9)).add(0.06), fade(1.0, 1.4, level).mul(0.75))
        .mul(eddy.mul(0.35).add(1))
      const curls = eddy.mul(0.7).add(0.83).toVar() as N
      If(storm.z.greaterThanEqual(1), () => { curls.addAssign(noise(vec2(x.mul(11), level.mul(19))).mul(0.55)) })
      rgb.assign(mix(rgb, slate.add(vec3(0.55, 0.12, 0.035).mul(hot.mul(curls.max(0)).mul(L.glow))), shelf.mul(weight).mul(cover)))
    }
    // Two parabolic surfaces meet at the wingtips. Only the outer silhouette
    // feathers out. Shade the full column from the cold crown to the hot base.
    const caps = secondary ? [[0.057, 0.31, 0.037]] : [[0.68, 1.29, 0.149], [0.38, 0.85, 0.102], [0.18, 0.51, 0.068]]
    caps.forEach(([height, radius, depth], index) => {
      const u = x.div(radius).toVar()
      const span = u.mul(u).toVar()
      const v = p.y.sub(height).div(depth).add(span.mul(0.23)).add(eddy.mul(0.073)).toVar()
      // The stack's setting takes caps away from the bottom; the spire's own cap always stands.
      const shown = secondary ? float(1) : smoothstep(index - 0.5, index + 0.5, lights.look.y)
      const wave = fade(0.83, 1.075, span.add(abs(v))).mul(weight).mul(cover).mul(shown)
      const layer = v.div(max(0.18, float(1).sub(span))).clamp(-1, 1).toVar()
      const rim = bell(layer.sub(0.68).mul(4.3)).mul(fade(-0.85, 0.97, u))
      // Smooth water cloud: bright where the key reaches its crown, sky-lit along the upper rim, and
      // lit from under by the ground and the vent.
      const crown = smoothstep(-0.25, 0.6, layer).mul(high).add(through.mul(0.5))
      const base = fade(-0.9, 0.26, layer).toVar()
      const body = lit(L, vec3(0.8, 0.82, 0.88), crown, base.mul(0.85))
      const edge = L.fill.mul(1.6).add(L.key.mul(through.mul(1.8).add(0.25))).mul(rim).mul(0.9)
      const bounce = base.mul(bell(u.mul(1.55))).mul(secondary ? 0.36 : 1 - height * 0.64)
      const silk = sin(layer.mul(13).add(eddy.mul(2))).mul(0.065).add(eddy.mul(0.23)).add(1)
      rgb.assign(mix(rgb, body.add(edge).add(vec3(1.01, 0.207, 0.047).mul(bounce.mul(L.glow))).mul(silk), wave))
    })
  })
}

/** Return strokes follow the same branching leader. Only a small patch of
 * cloud around the channel receives the short-lived lavender sheet light. */
function lightning(rgb: N, p: N, storm: N, weight: N, noise: Noise, L: Light) {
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
    // The flat sky keeps the one channel.
    If(storm.z.greaterThanEqual(1), () => {
      for (const [fork, slope] of [[0.93, 0.68], [0.68, -0.62], [0.51, 0.52]]) {
        bolt.addAssign(branch(h, x, seed, float(fork), float(slope)))
      }
    })
    rgb.addAssign(vec3(1.7, 1.36, 2).mul(bolt.mul(storm.x).mul(weight).mul(L.glow)))
  })
}

/** Project broken gaps in volcanic ash along the sunlight for dramatic crepuscular sunbeams (#1373, #1695). */
function crepuscularRays(rgb: N, d: N, storm: N, noise: Noise, L: Light, lights: VolcanicLights) {
  If(storm.z.greaterThanEqual(1).and(lights.look.z.greaterThan(0)), () => {
    const near = lining(L, d).toVar() as N
    const delta = d.sub(L.dir).toVar()
    const spread = length(delta).toVar()
    const fan = delta.div(max(0.035, spread)).toVar()
    const gap = noise(fan.xz.mul(4)).add(noise(fan.zy.mul(14)).mul(0.22))
    const rays = smoothstep(-0.1, 0.81, gap).mul(near).mul(near).mul(smoothstep(0.035, 0.18, spread)).mul(smoothstep(-0.1, 0.05, L.dir.y))
      .mul(fade(0.28, 0.94, d.y)).mul(smoothstep(-0.2, 0.03, d.y))
    const rayTint = lights.cosmic
      // Thin clear air carries hardly a ray at midday; dusk and storms keep their ember beams (#1813).
      ? mix(vec3(0.45, 0.39, 0.33), mix(vec3(...FIRE_COSMIC_VAULT.rayClear), vec3(0.96, 0.54, 0.26),
        max(lights.cosmic.y, smoothstep(0.35, 0.85, lights.cosmic.z))), lights.cosmic.x)
      : vec3(0.45, 0.39, 0.33)
    rgb.addAssign(L.key.mul(rayTint).mul(rays).mul(lights.look.z))
  })
}

function plume(rgb: N, d: N, vent: N, storm: N, noise: Noise, L: Light, lights: VolcanicLights) {
  const cosmicX = lights.cosmic ? lights.cosmic.x : float(0)
  const { p, weight, axis } = section(d, vent, cosmicX)
  If(weight.greaterThan(0.001).and(abs(p.x).lessThan(2.3)).and(p.y.greaterThan(-0.25)).and(p.y.lessThan(2.4)), () => {
    const h = p.y.toVar()
    const drift = time.mul(0.045)
    const centre = h.mul(h).mul(0.12).add(sin(h.mul(5).sub(drift)).mul(0.062))
    const radius = smoothstep(-0.12, 1.25, h).mul(0.78).add(0.195).toVar()
    const light = vec3(0).toVar() as N, trans = float(1).toVar() as N
    const ripple = noise(p.mul(12).sub(vec2(0, drift))).mul(0.09).add(noise(p.mul(31)).mul(0.037)).toVar()
    const wind = vec3(p.x.sub(centre), h.sub(drift.mul(0.65)), storm.w).toVar() as N
    const sheet = bell(p.x.sub(h.mul(storm.y.sub(0.5))).mul(2.6)).mul(bell(h.sub(0.9).mul(2))).mul(storm.x).mul(L.glow).toVar()
    const hot = bell(h.mul(2.1)).mul(bell(p.x.mul(4))).toVar()
    const shape = (lift: N): N => smoothstep(-0.19, 0.12, h).mul(fade(1.52, 2.16, h.add(lift)))
    // Where the key stands round the column: to one side of the sight line, and before or beyond it.
    const side = L.dir.x.mul(axis.y).sub(L.dir.z.mul(axis.x)).toVar() as N
    const beyond = dot(L.dir.xz, axis).toVar() as N
    const through = lining(L, d).toVar() as N
    const under = fade(0.1, 1.1, h).mul(0.7).toVar() as N
    /** One sample of the column at depth `z` along the sight line: soot inside, ash on the shell, lit
     * on the side that faces the key, with the key showing through the thin edge when it stands beyond. */
    const uplight = bell(h.mul(0.95)).mul(bell(p.x.mul(1.7))).toVar()
    const shade = (depth: N, z: N, billow: N, soft: N): N => {
      const edge = float(1).sub(smoothstep(float(-0.12), soft.add(0.34), depth)).toVar()
      const turned = side.mul(wind.x).add(beyond.mul(z)).div(radius).mul(0.5).add(0.5).add(L.dir.y.mul(0.3)).clamp(0, 1)
      // A soft, thick shell shows more pale ash than a thin one, so it is darkened to stay ash and not water cloud.
      const darkCore = lights.cosmic
        ? mix(vec3(0.09, 0.085, 0.095), vec3(0.075, 0.062, 0.13), lights.cosmic.x)
        : vec3(0.09, 0.085, 0.095)
      const paleAsh = lights.cosmic
        ? mix(vec3(0.42, 0.41, 0.43), vec3(0.32, 0.26, 0.38), lights.cosmic.x)
        : vec3(0.42, 0.41, 0.43)
      const albedo = mix(darkCore, paleAsh.mul(float(1).sub(soft.mul(0.7))), edge)
      return lit(L, albedo, turned.mul(edge).add(through.mul(edge).mul(edge).mul(0.7)), under)
        .add(L.behind.mul(edge.mul(0.22).add(0.08)))
        .add(vec3(1.82, 0.32, 0.052).mul(hot.mul(billow.add(0.8)).add(uplight.mul(edge).mul(0.14)).mul(L.glow)))
        .add(vec3(0.68, 0.38, 0.94).mul(sheet.mul(edge.add(0.28))))
    }
    If(storm.z.lessThan(1), () => {
      // The flat sky: one layer through the column's middle, shaped by the two ripples above.
      // One layer cannot show a core, so it is shaded as the near face of a round column: the crown
      // rounds off toward the sides, and the ripples stand in for billows on the face.
      const across = wind.x.div(radius).toVar()
      const round = max(float(1).sub(across.mul(across)), 0).toVar()
      const depth = radius.sub(abs(wind.x)).add(ripple).add(hot.mul(0.13)).toVar()
      const face = depth.mul(ripple.mul(3).add(0.45).clamp(0.1, 1))
      const alpha = smoothstep(-0.08, 0.47, depth).mul(shape(across.mul(across).mul(0.42).add(ripple.mul(2.2))))
        .mul(min(1, L.density.mul(0.94))).toVar()
      light.assign(shade(face, radius.mul(round).negate(), ripple.mul(2), float(0.25)).mul(alpha))
      trans.assign(float(1).sub(alpha))
    }).Else(() => {
      const step = float(2).div(storm.z).toVar() as N
      // Few slices cut the column into cutouts with pale outlines. Below eight steps the shell
      // thickens and the edge softens with the step, so four slices still read as one body.
      const soft = max(step.sub(0.25), 0).toVar() as N
      Loop(12, ({ i }: N) => {
        If(float(i).greaterThanEqual(storm.z).or(trans.lessThan(0.025)), () => { Break() })
        const z = float(i).add(0.5).mul(step).sub(1).toVar() as N
        const q = wind.add(vec3(0, 0, z)).mul(4.35).toVar()
        const billow = fastNoise3(q).mul(0.37).add(fastNoise3(q.mul(2.37)).mul(0.17)).toVar() as N
        If(storm.z.greaterThan(6), () => { billow.addAssign(fastNoise3(q.mul(5.8)).mul(0.09)) })
        const depth = radius.sub(length(vec2(wind.x, z))).add(billow).add(ripple).add(hot.mul(0.13)).toVar()
        const extinction = smoothstep(float(-0.08), soft.add(0.22), depth).mul(shape(billow)).mul(step).mul(6).mul(L.density)
        const alpha = float(1).sub(exp(extinction.negate())).toVar()
        light.addAssign(shade(depth, z, billow, soft).mul(alpha.mul(trans)))
        trans.mulAssign(float(1).sub(alpha))
      })
    })
    rgb.assign(mix(rgb, rgb.mul(trans).add(light), weight))
    lightning(rgb, p, storm, weight, noise, L)
  })
  // Guard regime 3 crepuscular rays strictly to Fire so Obsidian stays bit-identical (#1695).
  If(cosmicX.greaterThan(0.001), () => {
    crepuscularRays(rgb, d, storm, noise, L, lights)
  })
}

function strata(rgb: N, d: N, vent: N, storm: N, noise: Noise, L: Light, lights: VolcanicLights) {
  const layer = d.y.add(d.z.mul(0.064)).add(d.x.mul(0.021)).toVar()
  const curl = noise(d.xz.mul(3).add(time.mul(0.006))).mul(0.008)
  const q = vec2(d.z.sub(d.x).mul(1.8).add(time.mul(0.013)).add(lights.look.w), layer.add(curl).mul(21)).toVar() as N
  const grain = noise(q).toVar() as N
  // The flat sky keeps the broad bands and makes up the missing octave's share.
  If(storm.z.greaterThanEqual(1), () => { grain.addAssign(noise(q.mul(vec2(1.4, 3.4))).mul(0.49)) }).Else(() => { grain.mulAssign(1.4) })
  If(storm.z.greaterThan(6), () => { grain.addAssign(noise(q.mul(7)).mul(0.25)) })
  const near = lining(L, d).toVar() as N
  const cosmicX = lights.cosmic ? lights.cosmic.x : float(0)
  const stormAmt = lights.cosmic ? lights.cosmic.y : float(0)
  const duskAmt = lights.cosmic ? lights.cosmic.z : float(0)
  const topReach = mix(float(0.64), float(0.42), cosmicX.mul(float(1).sub(stormAmt)))
  const sheet = smoothstep(0.15, 0.95, grain).mul(float(1).sub(smoothstep(float(0.04), topReach, layer))).mul(smoothstep(-0.2, 0.05, layer))
  // Thin ash seen from below: on Fire, subtle cool plum wisps in clear midday (no horizontal red band)
  // shifting to warm ember rim backlighting at dusk and during active volcanic storms (#1695).
  const raking = fade(0.1, 0.5, L.dir.y).mul(smoothstep(-0.12, 0.02, L.dir.y)).mul(max(dot(d, L.dir), 0).mul(0.6).add(0.4))
  const ashAlbedo = mix(vec3(0.36, 0.31, 0.3), mix(vec3(0.18, 0.13, 0.25), vec3(0.08, 0.075, 0.13), stormAmt), cosmicX)
  const duskOnly = smoothstep(0.35, 0.85, duskAmt)
  const fireRim = mix(vec3(0.34, 0.20, 0.42), vec3(0.95, 0.42, 0.22), max(duskOnly, stormAmt))
  const rimTint = mix(vec3(0.62, 0.52, 0.44), fireRim, cosmicX)
  const dayMask = smoothstep(-0.28, 0.08, L.dir.y).mul(0.8).add(0.2)
  const underbelly = fade(-0.02, 0.11, layer).mul(smoothstep(-0.10, 0.02, layer)).mul(cosmicX).mul(dayMask)
    .mul(duskOnly.mul(0.38).add(stormAmt.mul(0.55)))
  const magmaGlow = vec3(0.82, 0.20, 0.05).mul(underbelly).mul(L.glow)
  const ash = lit(L, ashAlbedo, float(0.22), float(0.45))
    .add(L.key.mul(rimTint).mul(near.mul(1.5).add(raking.mul(1.25)))
      .mul(mix(float(1), mix(float(FIRE_COSMIC_VAULT.ashSun), float(1), max(duskOnly, stormAmt)), cosmicX)))
    .add(magmaGlow)
  // In clear midday on Fire keep ash wisps subtle (no horizontal band); thicken storm ash ceiling to hide stars.
  const stormCeiling = smoothstep(0.08, 0.42, d.y).mul(stormAmt).mul(cosmicX).mul(0.72)
  const sheetBaseAlpha = mix(float(0.42), mix(float(0.12), float(0.88), stormAmt), cosmicX)
  const sheetAlpha = max(sheet.mul(sheetBaseAlpha).mul(L.density), stormCeiling).min(0.95)
  rgb.assign(mix(rgb, ash, sheetAlpha))
  // During active volcanic storms on Fire, raise a towering billowing anvil plume and dry lightning over the vent (#1695).
  If(storm.x.greaterThan(0.001).or(stormAmt.greaterThan(0.22)), () => {
    const { p, weight } = section(d, vent, cosmicX)
    If(weight.greaterThan(0.001).and(abs(p.x).lessThan(2.6)).and(p.y.greaterThan(-0.25)).and(p.y.lessThan(2.35)), () => {
      const drift = time.mul(0.032)
      const qAnvil = vec2(p.x.mul(2.2).add(lights.look.w), p.y.mul(3.1).sub(drift)).toVar()
      const billow = noise(qAnvil).mul(0.55).add(noise(qAnvil.mul(2.7)).mul(0.30)).toVar() as N
      If(storm.z.greaterThan(6), () => { billow.addAssign(noise(qAnvil.mul(6.2)).mul(0.15)) })
      // fastNoise2 returns [-1, 1]; remap to [0, 1] so the anvil centers cleanly over the caldera.
      const b01 = billow.mul(0.5).add(0.5).clamp(0, 1).toVar()
      const pxWarp = p.x.add(b01.sub(0.5).mul(0.36)).toVar()
      const pyWarp = p.y.add(b01.sub(0.5).mul(0.24)).toVar()
      const stem = bell(pxWarp.mul(1.35)).mul(smoothstep(-0.18, 0.12, pyWarp)).mul(fade(0.65, 1.35, pyWarp))
      const cap = bell(pxWarp.mul(0.48)).mul(smoothstep(0.36, 0.82, pyWarp)).mul(fade(1.30, 1.95, pyWarp))
      const cloudShape = max(stem, cap).mul(smoothstep(0.18, 0.62, b01)).toVar()
      const anvil = cloudShape.mul(stormAmt).mul(weight).toVar()
      // Broad low magma underglow strictly anchored inside the shadowed throat base (zero floating dot).
      const magmaVeins = cloudShape.mul(smoothstep(0.32, 0.78, b01)).mul(bell(pxWarp.mul(1.15)))
        .mul(smoothstep(-0.12, 0.04, pyWarp)).mul(fade(0.14, 0.42, pyWarp))
      const sheetFlash = cloudShape.mul(bell(pxWarp.sub(pyWarp.mul(storm.y.sub(0.5))).mul(2.0))).mul(bell(pyWarp.sub(0.84).mul(1.8))).mul(storm.x).mul(L.glow)
      const anvilBase = lit(L, mix(vec3(0.045, 0.040, 0.072), vec3(0.22, 0.16, 0.28), smoothstep(0.30, 0.85, b01)), float(0.18), float(0.85))
      const anvilCol = anvilBase
        .add(vec3(0.75, 0.18, 0.045).mul(magmaVeins).mul(L.glow))
        .add(vec3(0.95, 0.58, 1.22).mul(sheetFlash))
      rgb.assign(mix(rgb, anvilCol, anvil.mul(0.96).min(0.96)))
      lightning(rgb, p, storm, weight, noise, L)
    })
  })
  crepuscularRays(rgb, d, storm, noise, L, lights)
}

export function volcanicDeck(mode: VolcanicSky, sky: N, d: N, sun: N, vent: N, spire: N, storm: N, exposure: N, noise: Noise, lights: VolcanicLights) {
  const scale = max(0.25, exposure).toVar() as N
  const rgb = sky.mul(scale).toVar('volcanicRadiance')
  // The lights arrive as radiance. The deck is composed in exposed units, as the eye will see it.
  const L: Light = {
    key: lights.key.xyz.mul(scale).toVar(), fill: lights.fill.xyz.mul(scale).toVar(), bounce: lights.bounce.xyz.mul(scale).toVar(),
    dir: lights.keyDir, glow: lights.key.w, grey: lights.bounce.w, density: lights.fill.w,
    // The sky's own light on this sight line, before the deck: what the air round a cloud throws on it.
    behind: rgb.toVar(),
  }
  if (mode === 1) ring(rgb, d, sun, storm, noise, lights)
  if (mode === 2) {
    // The flat sky leaves the far spire's own small cap out.
    If(storm.z.greaterThanEqual(1), () => { halos(rgb, d, spire, storm, noise, L, lights, true) })
    halos(rgb, d, vent, storm, noise, L, lights, false)
  }
  if (mode === 3) plume(rgb, d, vent, storm, noise, L, lights)
  if (mode === 4) strata(rgb, d, vent, storm, noise, L, lights)
  sky.assign(mix(sky, rgb.div(scale), vent.w))
}
