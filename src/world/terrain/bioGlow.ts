/**
 * The light of the seabed at night, one language per kind of thing (issue #182). Before this,
 * every species shared one function that scrolled the same sine bands along it, so a mushroom, a
 * rock crystal and a wreck all wore the same moving stripes.
 *
 *   fungalGlow    mushrooms: thin gills under the cap, a soft rim, a slow breath. Nothing under
 *                 water wears it now (#186); it is kept for the land grottos (#37)
 *   polypGlow     corals and anemones: polyps that open and close, ripples that run a colony
 *   mineralGlow   crystals and chimneys: light held inside, seen through fractures and cracks
 *   crystalGlow   translucent crystals (#314): the mineral light, drifting slowly inside the stone
 *   veinGlow      kelp, seaweed and plumes: a fine vein with nodes, and droplets that glint
 *   shoalGlow     fish: a row of photophores that blink when it is that fish's turn
 *   conduitGlow   sunken structures: segmented inlays that step, never fade
 *
 * All of it is arithmetic on what the geometry already carries: no textures. Nothing here calls
 * pow() or takes a screen derivative, and every helper builds on both WebGPU and WebGL 2.
 *
 * The living ones play as a chorus, not in step (#188). Each organism rests dim and swells to
 * its full light only now and then, on two slow periods that are its own (`bioSwell`), and the
 * swell reaches its parts in turn: root before tip, one limb after another. At the peak the
 * light warms and pales a little (`swellTint`).
 *
 * The wake (`stirBioWake`, `wakeFlare`, `wakeStir`) is shared: a vehicle in the water stirs the
 * life near it into light, gently while it sits still and fully as it moves, and the light
 * lingers along the path it drove. Stirred light runs through an organism as a quick ripple
 * (`stirred`) and spreads from the hull in rings; it does not switch the whole thing on.
 */
import { Vector4 } from 'three/webgpu'
import {
  Fn, If, abs, atan, cos, dot, float, floor, fract, length, max, min, mix, refract, renderGroup, sin, smoothstep, time, uniform, vec3, wgslFn,
} from 'three/tsl'
import { enableF16, fastNoise3 as mx_noise_float, useShaderF16 } from '../../core/shaderF16'
import { crystalClarity, crystalDrift, crystalLight } from '../../../shared/previewParams'
import { liquidDaylight } from '../water/daylight'
import { waterBioPulse, waterBioWake, waterNightGlow } from '../water/params'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

const TAU = Math.PI * 2

/** How much the light moves (`water.bioPulse`): 0 holds every glow steady, 1 is the default. */
export const bioPulseNode = uniform(1).setGroup(renderGroup).onRenderUpdate(() => Math.max(0, Math.min(2, waterBioPulse.value)))

/** Nighttime bioluminescent bloom multiplier (`water.nightGlow`). */
export const nightGlowNode = uniform(1.25).setGroup(renderGroup).onRenderUpdate(() => Math.max(0, Math.min(2.5, waterNightGlow.value)))

const INV_NIGHT_VIS_SPAN = 1 / (0.65 - 0.08)
const computeNightVis = () => {
  const t = Math.max(0, Math.min(1, (0.65 - liquidDaylight.value) * INV_NIGHT_VIS_SPAN))
  return t * t * (3 - 2 * t)
}

/** Smooth 0 (bright daylight) -> 1 (dusk/night) underwater darkness visibility factor. */
export const nightVisNode = uniform(0).setGroup(renderGroup).onRenderUpdate(computeNightVis)

/** Every glow is this much brighter after dark. */
export const nightBloomNode = uniform(1).setGroup(renderGroup).onRenderUpdate(() => 1 + computeNightVis() * Math.max(0, Math.min(2.5, waterNightGlow.value)))

// ---------------------------------------------------------------------------------------
// Small parts
// ---------------------------------------------------------------------------------------

const unit = (s: N): N => s.mul(0.5).add(0.5)
const hermite = (x: N, lo: number | N, invSpan: number): N => {
  if (typeof lo === 'number' && invSpan > 0) return smoothstep(lo, lo + 1 / invSpan, x)
  const shifted = lo === 0 ? x : x.sub(lo)
  return smoothstep(0, 1, invSpan === 1 ? shifted : shifted.mul(invSpan))
}
const invHermite = (x: N, lo: number | N, invSpan: number): N => float(1).sub(hermite(x, lo, invSpan))
/** 1 below `lo`, 0 above `hi`. */
const fall = (lo: number, hi: number, x: N): N => invHermite(x, lo, 1 / (hi - lo))
const hash1 = (x: N): N => fract(sin(x.mul(91.3458)).mul(47453.5453))
const hash3 = (p: N): N => fract(sin(dot(p, vec3(127.1, 311.7, 74.7))).mul(43758.5453))
/** The moving value at the default, the resting one with `water.bioPulse` at 0. */
const still = (moving: N, rest: number): N => mix(float(rest), moving, min(bioPulseNode, float(1.5)))
/** A slow swell 0..1 that rises a little faster than it falls. */
const breathe = (phase: N): N => {
  const p = phase.toVar()
  return unit(sin(p.add(sin(p).mul(0.55))))
}
/** A front at `s` moving up `x`: brightest at the front, with a tail fading behind it. */
const front = (x: N, s: N, tail: number): N => Fn(() => {
  const out = float(0).toVar()
  const d = s.sub(x).toVar()
  // Leading edge (-0.05 < d < 0) and trailing tail (0 <= d < tail) are disjoint; ~80% of pixels lie outside both.
  If(d.greaterThan(-0.05).and(d.lessThan(tail)), () => {
    If(d.lessThan(0), () => {
      out.assign(hermite(d, -0.05, 20))
    }).Else(() => {
      const fade = invHermite(d, 0, 1 / tail).toVar()
      out.assign(fade.mul(fade))
    })
  })
  return out
})()
/** Stirred light is bluer and paler than the organism's own. */
const stirredColor = (color: N): N => mix(color, vec3(0.42, 0.86, 1.0), 0.55)

/** Share of its full light an organism keeps at rest, between swells. */
const REST = 0.3

/**
 * 0..1: an organism's own slow swell. Mostly 0, rising to 1 for a few seconds a few times a
 * minute. Two sines whose periods (35 to 70 s and 80 to 160 s) and phases come from `seed`,
 * which must be the same over the whole organism: neighbours never keep step, and no two
 * swells of one organism are alike. `lag` (seconds) is how late this part of it hears the
 * swell, so light arrives at the root first and the tips after.
 */
export function bioSwell(seed: N, lag: N | number = 0): N {
  return Fn(() => {
    const out = float(0.35).toVar()
    // When water.bioPulse == 0, still(..., 0.35) returns 0.35: skip both hash1 and swell sin() calls.
    If(bioPulseNode.greaterThan(0.001), () => {
      const a = hash1(seed).toVar(), b = hash1(seed.add(0.371)).toVar()
      const t = time.sub(lag).toVar()
      const fast = sin(t.mul(a.mul(0.09).add(0.09)).add(a.mul(TAU * 7)))
      const slow = sin(t.mul(b.mul(0.04).add(0.04)).add(b.mul(TAU * 11)))
      const sw = fast.mul(0.6).add(slow.mul(0.4)).toVar()
      const swH = float(0).toVar()
      If(sw.greaterThan(0.2), () => {
        If(sw.lessThan(0.92), () => { swH.assign(hermite(sw, 0.2, 1 / 0.72)) })
          .Else(() => { swH.assign(1) })
      })
      out.assign(still(swH, 0.35))
    })
    return out
  })()
}
/** Brightness for a swell: `REST` between swells, 1 at the peak. */
const swellLevel = (swell: N): N => swell.mul(1 - REST).add(REST)
/** Cool and deep at rest, warmer and paler at the peak of a swell. */
export function swellTint(color: N, swell: N): N {
  return mix(color.mul(vec3(0.88, 0.97, 1.08)), color.mul(vec3(1.14, 1.0, 0.84)).add(vec3(0.05, 0.04, 0.02)), swell.mul(0.7))
}
/**
 * Stirred light inside one organism: a quick ripple running the way `along` (0..1) runs, each
 * organism (`seed`, 0..1) on its own beat, in place of one flat brightening.
 */
const stirred = (flare: N, along: N, seed: N): N =>
  flare.mul(still(unit(sin(along.mul(TAU * 1.4).sub(time.mul(4.6)).add(seed.mul(TAU * 3)))), 0.6).mul(0.6).add(0.4))

// ---------------------------------------------------------------------------------------
// The wake
// ---------------------------------------------------------------------------------------

/** The vehicle now, and the last places it stirred. */
const WAKE_POINTS = 4
/** Below this speed (m/s) only the vehicle's presence stirs the water; at the upper one it is stirred fully. */
const WAKE_MIN_SPEED = 0.8
const WAKE_FULL_SPEED = 9
/** Share of a full wake a vehicle stirs by being there, parked or creeping (#188). */
const WAKE_PRESENCE = 0.24
/** Seconds for stirred light to fade to about a third. */
const WAKE_LINGER = 1.1
const INV_WAKE_LINGER = 1 / WAKE_LINGER
const INV_WAKE_SPAN = 1 / (WAKE_FULL_SPEED - WAKE_MIN_SPEED)
const INV_WAKE_DECAY = 1 / 0.6
const INV_CONDUIT_SEGMENT = 1 / 2.3
const INV_CONDUIT_LAP = 1 / 48
const wakeVecs = Array.from({ length: WAKE_POINTS }, () => new Vector4(0, -1e5, 0, 0))
const wakeNodes = wakeVecs.map(v => uniform(v).setGroup(renderGroup).onRenderUpdate(() => v))
const WAKE_DROP_CAP = WAKE_POINTS - 1
const wakeDrops = Array.from({ length: WAKE_DROP_CAP }, () => ({ x: 0, y: -1e5, z: 0, born: 0, strength: 0 }))
let wakeDropCount = 0
let wakeHead = 0
let wakeTime = NaN
let wakeWorld = 2048
const worldSizeNode = uniform(2048).setGroup(renderGroup).onRenderUpdate(() => wakeWorld)
const invWorldSizeNode = uniform(1 / 2048).setGroup(renderGroup).onRenderUpdate(() => 1 / wakeWorld)

function pushWakeDrop(x: number, y: number, z: number, born: number, strength: number): void {
  const n = Math.min(wakeDropCount, WAKE_DROP_CAP - 1)
  for (let i = n; i > 0; i--) {
    const src = wakeDrops[i - 1], dst = wakeDrops[i]
    dst.x = src.x; dst.y = src.y; dst.z = src.z; dst.born = src.born; dst.strength = src.strength
  }
  const head = wakeDrops[0]
  head.x = x; head.y = y; head.z = z; head.born = born; head.strength = strength
  if (wakeDropCount < WAKE_DROP_CAP) wakeDropCount++
}

/**
 * Tell the seabed where the player's vehicle is (canonical tile coordinates) and how fast it
 * moves. Call once a frame. A parked vehicle wakes what is within reach of it, faintly; a
 * moving one lights what it passes and leaves that light fading behind it.
 */
export function stirBioWake(x: number, y: number, z: number, speed: number, worldSize: number, now = performance.now() / 1000): void {
  // A broken pose must not reach the shaders: one non-finite uniform blackens every glow that reads it.
  if (!Number.isFinite(x + y + z + worldSize) || !(worldSize > 0)) return
  const dt = Number.isFinite(wakeTime) ? Math.max(0, Math.min(0.25, now - wakeTime)) : 0
  wakeTime = now
  wakeWorld = worldSize
  const k = Math.max(0, Math.min(1, (speed - WAKE_MIN_SPEED) * INV_WAKE_SPAN))
  const want = Math.max(0, Math.min(2, waterBioWake.value)) * Math.max(WAKE_PRESENCE, k * k * (3 - 2 * k))
  wakeHead = Math.max(want, wakeHead * Math.exp(-dt * INV_WAKE_DECAY))
  if (!Number.isFinite(wakeHead)) wakeHead = 0
  wakeVecs[0].set(x, y, z, wakeHead)
  let movedSq = Infinity
  if (wakeDropCount > 0) {
    const last = wakeDrops[0]
    const invWorld = 1 / worldSize
    const rawDx = x - last.x
    const rawDz = z - last.z
    const dx = rawDx - worldSize * Math.round(rawDx * invWorld)
    const dy = y - last.y
    const dz = rawDz - worldSize * Math.round(rawDz * invWorld)
    movedSq = dx * dx + dy * dy + dz * dz
  }
  const minMove = Math.max(4, speed * 0.7)
  if (wakeHead > 0.05 && movedSq > minMove * minMove) {
    pushWakeDrop(x, y, z, now, wakeHead)
  }
  for (let i = 1; i < WAKE_POINTS; i++) {
    if (i - 1 < wakeDropCount) {
      const d = wakeDrops[i - 1]
      const decayArg = (now - d.born) * INV_WAKE_LINGER
      // exp(-8) < 0.00034 (well below shader u.w > 0.001 cutoff): skip Math.exp and redundant writes on expired drops.
      if (decayArg > 8) {
        if (wakeVecs[i].w !== 0) wakeVecs[i].set(d.x, d.y, d.z, 0)
      } else {
        wakeVecs[i].set(d.x, d.y, d.z, d.strength * Math.exp(-decayArg))
      }
    } else if (wakeVecs[i].w !== 0) {
      wakeVecs[i].set(0, -1e5, 0, 0)
    }
  }
}

/**
 * A flash of stirred light at a point (canonical tile coordinates): a hull striking the reef, a
 * laser or a plasma bolt landing in the water. `strength` 0..1. It takes one of the wake's own
 * fading points, so it costs no uniform and builds no shader, and `stirBioWake` fades it with
 * the rest on the next frame.
 */
export function exciteBioGlow(x: number, y: number, z: number, strength = 1, now = performance.now() / 1000): void {
  if (!Number.isFinite(x + y + z + strength) || !(strength > 0.02)) return
  pushWakeDrop(x, y, z, now, Math.min(1.25, strength * Math.max(0, Math.min(2, waterBioWake.value))))
}

/**
 * 0..1.25: how stirred the water at `pos` (world) is, within `reach` metres of the wake.
 * Cheap enough for a vertex; wrap it in a varying.
 */
export function wakeFlare(pos: N, reach = 7): N {
  return wakeSum(pos, reach, false)
}

/**
 * `wakeFlare` for living things: the same reach and strength, spreading from each stirred
 * point in rings 4.5 m apart that travel outward, so the light near a hull ripples and a
 * parked vehicle sits in slow rings of it. A vertex's worth of work, like `wakeFlare`.
 */
export function wakeStir(pos: N, reach = 7): N {
  return wakeSum(pos, reach, true)
}

/**
 * One wake point's share at `p`, as a shader function of its own: each of the WAKE_POINTS points
 * calls it, where the same dozen lines used to be written out once per point in every shader
 * that reads the wake (the ground cover's, the seabed flora's and fish's, the reef's). One per
 * reach and kind, so the reach's constants stay the literals they were. A point out of reach
 * gives 0, so the sum adds what it added before, in the same order.
 */
const wakeTerms = new Map<string, N>()
function wakeTerm(reach: number, rings: boolean): N {
  const name = `wakeTerm${rings ? 'Ring' : 'Flat'}${String(reach).replace(/\W/g, '_')}`
  let fn = wakeTerms.get(name)
  if (fn) return fn
  const r2 = reach * reach
  // The uniforms are handed in, not read inside: a shader function's code is written once and
  // shared, and a uniform's name differs from shader to shader.
  fn = Fn(([p, u, size, invSize, t, pulse]: [N, N, N, N, N, N]) => {
    const out = float(0).toVar()
    If(u.w.greaterThan(0.001), () => {
      const dy = p.y.sub(u.y).mul(0.7).toVar()
      const dy2 = dy.mul(dy).toVar()
      // Reject vertically out-of-reach wake points before the vectorized vec2 torus-wrap floor().
      If(dy2.lessThan(r2), () => {
        const rxz = p.xz.sub(u.xz).toVar()
        const dxz = rxz.sub(floor(rxz.mul(invSize).add(0.5)).mul(size)).toVar()
        const d2 = dxz.dot(dxz).add(dy2).toVar()
        If(d2.lessThan(r2), () => {
          const near = u.w.mul(fall(r2 * 0.05, r2, d2))
          // still(), with the pulse handed in.
          const stirred = mix(float(0.7), unit(sin(d2.add(0.01).sqrt().mul(1.4).sub(t.mul(3.4)))), min(pulse, float(1.5)))
          out.assign(rings ? near.mul(stirred.mul(0.5).add(0.5)) : near)
        })
      })
    })
    return out
  }).setLayout({ name, type: 'float', inputs: [
    { name: 'p', type: 'vec3' }, { name: 'u', type: 'vec4' }, { name: 'size', type: 'float' },
    { name: 'invSize', type: 'float' }, { name: 't', type: 'float' }, { name: 'pulse', type: 'float' },
  ] })
  wakeTerms.set(name, fn)
  return fn
}

function wakeSum(pos: N, reach: number, rings: boolean): N {
  const term = wakeTerm(reach, rings)
  return Fn(() => {
    const at = vec3(pos).toVar()
    const sum = float(0).toVar()
    for (const u of wakeNodes) sum.addAssign(term(at, u, worldSizeNode, invWorldSizeNode, time, bioPulseNode))
    return min(sum, float(1.25))
  })()
}

// ---------------------------------------------------------------------------------------
// Sea mushrooms
// ---------------------------------------------------------------------------------------

export interface FungalInputs {
  color: N
  /**
   * Where on the mushroom: 0 the foot of the stem, 1 the gills at the stem, 2 the gills at the
   * cap's edge, 3 the rim, 4 the shoulder of the cap, 5 its crown.
   */
  zone: N
  /**
   * The point's place in the cap's own plane, any unit, the stem at the origin. The angle round
   * the cap is taken from it a pixel at a time: an angle carried by the vertices bends at every
   * triangle and the gills come out as zigzags.
   */
  capX: N
  capZ: N
  /** Radians: this cap's place in its breath. */
  phase: N
  /** 0..1 freckles on top of the cap. */
  spots: N
  /** 0..1 facing down. Leave out where the zone alone says so. */
  under?: N
  /** Gills round the cap. A whole number, so the seam closes. */
  lamellae?: number
  flare?: N
}

/**
 * A mushroom breathes: on the in-breath light seeps out along the gills from the stem to the
 * cap's edge, the rim follows a moment later, and the freckles on top show as the gills dim.
 */
export function fungalGlow(o: FungalInputs): N {
  const z = o.zone
  const lamellae = o.lamellae ?? 30
  const gill = hermite(z, 0.7, 1 / 0.3).mul(fall(2.0, 2.5, z)).mul(o.under ?? 1).toVar()
  const rim = hermite(z, 2.55, 1 / 0.45).mul(fall(3.0, 3.3, z)).toVar()
  const top = hermite(z, 3.3, 1 / 0.7).toVar()
  const stem = fall(0.9, 1.0, z).mul(z).mul(z)
  const radial = z.sub(1).clamp(0, 1).toVar()
  // Guard all 4 breathe sin() calls behind bioPulseNode > 0.001 (rest value is 0.6 when pulse is 0).
  const breathPair = Fn(() => {
    const out = vec3(0.6, 0.6, 0).toVar()
    If(bioPulseNode.greaterThan(0.001), () => {
      const clock = time.mul(0.52).add(o.phase).toVar()
      out.x.assign(still(breathe(clock), 0.6))
      out.y.assign(still(breathe(clock.sub(0.9)), 0.6))
    })
    return out
  })().toVar()
  const breath = breathPair.x
  const after = breathPair.y
  // Guard gill atan()+sin() behind gill+top > 0.001 so stalks skip trig completely.
  const lamella = Fn(() => {
    const out = float(0.3).toVar()
    If(gill.add(top).greaterThan(0.001), () => {
      const around = atan(o.capZ, o.capX.add(1e-5))
      // 1 on a gill's edge, 0 in the dark between two gills.
      const ridge = float(1).sub(abs(sin(around.mul(lamellae * 0.5))))
      // Where the gills crowd together at the stem they merge into an even glow.
      out.assign(mix(float(0.3), hermite(ridge, 0.62, 1 / 0.35), hermite(radial, 0.04, 1 / 0.26)))
    })
    return out
  })().toVar()
  const seep = fall(-0.25, 0.15, radial.sub(breath.mul(1.2)))
  const gillLight = gill.mul(lamella.mul(0.94).add(0.06)).mul(seep.mul(0.82).add(0.18)).mul(float(1).sub(radial.mul(0.3)))
  const rimLight = rim.mul(after.mul(0.4).add(0.14))
  // From above the gills are hidden, but the cap is thin: their light shows through it, faint,
  // with the gills as shadows, strongest near the rim.
  const through = fall(3.0, 5.0, z).mul(top).mul(lamella.mul(0.5).add(0.5)).mul(after.mul(0.2).add(0.07))
  const spotLight = top.mul(o.spots).mul(float(0.5).sub(breath.mul(0.3)))
  const stemLight = stem.mul(breath.mul(0.08).add(0.05))
  const own = o.color.mul(gillLight.add(rimLight).add(through).add(spotLight).add(stemLight))
  if (!o.flare) return own.mul(nightBloomNode)
  return Fn(() => {
    const woken = vec3(0).toVar()
    const flare = o.flare.toVar()
    If(flare.greaterThan(0.001), () => {
      woken.assign(stirredColor(o.color).mul(flare).mul(gill.mul(lamella).mul(1.1).add(rim.mul(0.8))))
    })
    return own.add(woken).mul(nightBloomNode)
  })()
}

// ---------------------------------------------------------------------------------------
// Corals and anemones
// ---------------------------------------------------------------------------------------

export interface PolypInputs {
  color: N
  /** 0..1 how much this part of the colony can glow. */
  mask: N
  /** The colony's own position times the polyp density (about 7.5 a metre). */
  cells: N
  /** 0..1 the way a ripple runs: root to tip, stem to rim. */
  along: N
  /** 0..1 of a cycle this limb runs behind the colony. An anemone's arms take turns round the crown. */
  organ: N
  /** 0..1, different for every colony. */
  colony: N
  /** 1 all light comes from polyps; 0 the tissue glows whole (an anemone's bulbs, a tube's throat). */
  dots: N
  world: N
  flare?: N
}

/**
 * A colony is thousands of polyps, each opening and closing in its own time. It rests dim and
 * swells on its own slow periods: the swell climbs from the root to the tips and takes the
 * colony's limbs one after another. Now and then a ripple of sparks runs through it from the
 * root, every colony on its own clock, and a slow mood drifts across the reef that wakes more
 * polyps where it passes.
 */
export function polypGlow(o: PolypInputs): N {
  const active: N = o.flare ? o.mask.add(o.flare) : o.mask
  return Fn(() => {
    const out = vec3(0).toVar()
    const act = active.toVar()
    If(act.greaterThan(0.001), () => {
      // Skip 3D floor/hash3/length polyp cell lattice on non-polyp tissue pixels (o.dots == 0).
      // Compute polyp mask + cell hashes first so the ~94% of polyp coral pixels outside a dot
      // skip drift/swell sin() calls completely when o.dots >= 0.999.
      const polyp = float(0).toVar()
      const cellH = float(0).toVar()
      const cellH2 = float(0).toVar()
      const dots = o.dots.toVar()
      If(dots.greaterThan(0.001), () => {
        // One polyp to a cell, off centre by its own hash, so the lattice does not show.
        const cells = o.cells.toVar()
        const cell = floor(cells)
        const h = hash3(cell).toVar()
        // Three cells in ten are bare: check bare gate before computing h2/h3/fract/dot/sqrt (~26% skip).
        const bare = fract(h.mul(29.3)).toVar()
        If(bare.greaterThan(0.26), () => {
          const h2 = fract(h.mul(61.7)).toVar(), h3 = fract(h.mul(113.3))
          const dp = fract(cells).sub(0.5).sub(vec3(h, h2, h3).sub(0.5).mul(0.6)).toVar()
          const d2 = dp.dot(dp).toVar()
          // Skip sqrt() and smoothsteps on the ~94% of cell volume outside radius 0.24.
          If(d2.lessThan(0.0576), () => {
            const polypVal = fall(0.09, 0.24, d2.sqrt()).mul(hermite(bare, 0.26, 25)).toVar()
            polyp.assign(polypVal)
            cellH.assign(h)
            cellH2.assign(h2)
          })
        })
      })
      const own = vec3(0).toVar()
      const mask = o.mask.toVar()
      If(mask.greaterThan(0.001), () => {
        const body = float(0).toVar()
        // Evaluate world drift/swell mood (2 sin() calls) only when tissue or a polyp dot uses it.
        If(polyp.greaterThan(0.001).or(dots.lessThan(0.999)), () => {
          const drift = sin(o.world.z.mul(0.021).add(time.mul(0.07))).mul(1.6)
          const swell = unit(sin(o.world.x.mul(0.047).add(o.world.z.mul(0.036)).sub(time.mul(0.19)).add(drift))).toVar()
          const mood = still(swell.mul(swell), 0.4).toVar()
          const polypLight = float(0).toVar()
          If(polyp.greaterThan(0.001), () => {
            const open = unit(sin(time.mul(cellH2.mul(0.5).add(0.35)).add(cellH.add(o.colony).mul(TAU)))).toVar()
            polypLight.assign(polyp.mul(still(open.mul(open), 0.5).mul(mood.mul(0.6).add(0.4)).mul(1.9).add(0.35)))
          })
          const tissue = mood.mul(0.14).add(0.08)
          body.assign(mix(tissue, polypLight, dots))
        })
        // 11 to 18 seconds between a colony's ripples, most of that time quiet.
        const carried = float(0).toVar()
        If(bioPulseNode.greaterThan(0.001), () => {
          const s = fract(time.mul(o.colony.mul(0.035).add(0.055)).add(o.colony.mul(7.31)).add(o.organ)).mul(3.0).sub(0.5).toVar()
          const ripple = still(front(o.along, s, 0.5), 0)
          // Through polyps a ripple is a run of sparks, never a lit band across the colony.
          carried.assign(ripple.mul(mix(float(0.42), polyp.mul(2.4).add(0.03), dots)))
        })
        // Skip bioSwell (4 sin() calls + swellTint) on ~77% of polyp pixels where body == 0 and no ripple passes.
        If(body.add(carried).greaterThan(0.001), () => {
          // The colony's own swell: at the root first, the tips a couple of seconds on, limb after limb.
          const rise = bioSwell(o.colony, o.along.mul(2.4).add(o.organ.mul(5))).toVar()
          const level = swellLevel(rise)
          own.assign(swellTint(o.color, rise).mul(mask).mul(body.mul(level).add(carried)))
        })
      })
      if (!o.flare) {
        out.assign(own.mul(nightBloomNode))
      } else {
        const woken = vec3(0).toVar()
        const flare = o.flare.toVar()
        If(flare.greaterThan(0.001), () => {
          woken.assign(stirredColor(o.color).mul(stirred(flare, o.along.add(o.organ), o.colony)).mul(mix(float(0.3), polyp.mul(1.6), dots)).mul(mask.mul(0.9).add(0.1)))
        })
        out.assign(own.add(woken).mul(nightBloomNode))
      }
    })
    return out
  })()
}

// ---------------------------------------------------------------------------------------
// Crystals and chimneys
// ---------------------------------------------------------------------------------------

export interface MineralInputs {
  color: N
  mask: N
  /** World position, metres: every formation gets its own fractures. */
  world: N
  /** Unit vector from the eye to the surface, world. */
  sight: N
  /** 0..1 foot to tip. */
  along: N
  /** 0..1, different for every spire. */
  organ: N
  /** 0 a crystal, 1 a hydrothermal chimney. */
  vent: N
  /** The surface's normal against the line of sight: 1 looking straight into it. */
  facing: N
}

/**
 * Mineral light is inside the stone. A crystal shows it along two sheets of fractures, one a
 * quarter of a metre in and one deeper: followed along the line of sight, they slide against
 * each other as the eye moves, which is what says the light is inside and not painted on. Each
 * spire holds a faint charge and fills now and then, on its own periods, from its foot to its
 * tip. A chimney is dark crust whose cracks show the heat rising behind them, round a throat
 * that stays hot; it surges on its own periods too.
 */
export function mineralGlow(o: MineralInputs): N {
  return Fn(() => {
    const out = vec3(0).toVar()
    const m = o.mask.toVar()
    If(m.greaterThan(0.001), () => {
      // Share hash1(o.organ) across primary and lagged crystal swells; skip all 4 sin() when bioPulseNode == 0.
      const organ = o.organ.toVar()
      const a = float(0).toVar(), b = float(0).toVar()
      const fa = float(0).toVar(), pa = float(0).toVar()
      const fb = float(0).toVar(), pb = float(0).toVar()
      const t0 = time.sub(o.along.mul(3)).toVar()
      const rise = float(0.35).toVar()
      If(bioPulseNode.greaterThan(0.001), () => {
        a.assign(hash1(organ))
        b.assign(hash1(organ.add(0.371)))
        fa.assign(a.mul(0.09).add(0.09))
        pa.assign(a.mul(TAU * 7))
        fb.assign(b.mul(0.04).add(0.04))
        pb.assign(b.mul(TAU * 11))
        const sw = sin(t0.mul(fa).add(pa)).mul(0.6).add(sin(t0.mul(fb).add(pb)).mul(0.4)).toVar()
        const swH = float(0).toVar()
        If(sw.greaterThan(0.2), () => {
          If(sw.lessThan(0.92), () => { swH.assign(hermite(sw, 0.2, 1 / 0.72)) }).Else(() => { swH.assign(1) })
        })
        rise.assign(still(swH, 0.35))
      })
      const glowLevel = float(0).toVar()
      If(o.vent.lessThan(0.5), () => {
        // Thin sheets where the noise crosses zero, a quarter of a metre in, plus a deeper sheet.
        const near = o.world.add(o.sight.mul(0.26))
        const nearN = abs(mx_noise_float(near.mul(vec3(1.7, 0.42, 1.7)))).toVar()
        const seam = float(0).toVar()
        If(nearN.lessThan(0.13), () => { seam.assign(fall(0.0, 0.13, nearN)) })
        const deepAt = o.world.add(o.sight.mul(0.8)).mul(vec3(1.1, 0.34, 1.1))
        const deepN = abs(mx_noise_float(deepAt)).toVar()
        const deep = float(0).toVar()
        If(deepN.lessThan(0.22), () => { deep.assign(fall(0.0, 0.22, deepN)) })
        const into = o.facing.clamp(0, 1).toVar()
        const core = into.mul(into).mul(o.along.mul(0.6).add(0.4))
        const charge = swellLevel(rise).toVar()
        const deepTerm = float(0).toVar()
        // Skip both lagged crystal swell sin() calls on the ~75% of crystal pixels outside the deep fracture sheet.
        If(deep.greaterThan(0.001), () => {
          const riseDeep = float(0.35).toVar()
          If(bioPulseNode.greaterThan(0.001), () => {
            const t1 = t0.sub(1.1).toVar()
            const sw1 = sin(t1.mul(fa).add(pa)).mul(0.6).add(sin(t1.mul(fb).add(pb)).mul(0.4)).toVar()
            const swH1 = float(0).toVar()
            If(sw1.greaterThan(0.2), () => {
              If(sw1.lessThan(0.92), () => { swH1.assign(hermite(sw1, 0.2, 1 / 0.72)) }).Else(() => { swH1.assign(1) })
            })
            riseDeep.assign(still(swH1, 0.35))
          })
          deepTerm.assign(deep.mul(0.45).mul(swellLevel(riseDeep)))
        })
        glowLevel.assign(seam.mul(0.75).add(core.mul(0.2)).mul(charge).add(deepTerm).add(0.03))
      }).Else(() => {
        const heatAt = vec3(o.world.x.mul(0.8), o.world.y.mul(0.6).sub(time.mul(0.3)), o.world.z.mul(0.8))
        const heat = unit(mx_noise_float(heatAt)).toVar()
        const hot = still(heat.mul(heat), 0.3).toVar()
        const throat = hermite(m, 0.8, 1 / 0.15).toVar()
        const crust = float(0).toVar()
        // Skip chimney surface crack 3D noise on solid-hot throat pixels (m >= 0.95, throat == 1).
        If(throat.lessThan(0.999), () => {
          const seam = fall(0.0, 0.075, abs(mx_noise_float(o.world.mul(vec3(2.3, 0.8, 2.3)))))
          crust.assign(seam.mul(hot.mul(1.5).add(0.2)))
        })
        glowLevel.assign(mix(crust, hot.mul(0.3).add(0.5), throat).mul(rise.mul(0.45).add(0.55)))
      })
      out.assign(swellTint(o.color, rise).mul(m).mul(glowLevel).mul(nightBloomNode))
    })
    return out
  })()
}

// ---------------------------------------------------------------------------------------
// Translucent crystals (issue #314, preview `water.crystalTranslucency`)
// ---------------------------------------------------------------------------------------

/**
 * The numbers of a translucent crystal, shared by the shader below and the plain functions
 * beside it (which the tests read, and which say in one place what the shader computes).
 */
export const CRYSTAL = {
  /** How far the line of sight bends on its way into the stone (`refract`'s ratio; 1 is no bend). */
  eta: 0.76,
  /** Metres into the stone the drifting veins lie, and the slow waves behind them. */
  veinDepth: 0.32,
  waveDepth: 0.95,
  /** Metres a second the veins climb at `water.crystalDrift` 1: about a spire's height a minute. */
  rise: 0.12,
  /** The deeper sheet climbs this many times as fast, so the two slide against each other. */
  deepRise: 1.7,
  /**
   * How much brighter than `mineralGlow`'s the light is by day, falling to nothing after dark
   * (when the night's own bloom carries it): in daylight the lit facets outshine the shipped
   * glow, and light that moves has to be seen to move.
   */
  dayLift: 0.9,
  /** The veins lean as they climb: metres sideways (x, z) for each metre up. */
  lean: [0.22, -0.14] as const,
  /**
   * `along` (0 foot, 1 tip) over which a spire goes from solid to clear. The foot stands inside
   * its host rock to about a quarter of the way along, and rock seen inside a spire reads as a
   * fault; so a spire is milky stone below and clear quartz above, as a real point is.
   */
  footSolid: 0.2,
  footClear: 0.36,
  /** Metres from the eye inside which the deep sheet, the waves and the ridges are drawn at full, and past which they are not drawn. */
  lightNear: 30,
  lightFar: 58,
  /** A spire is a six-sided prism (`crystalCluster` in reefShapes.ts). */
  sides: 6,
} as const

/** Clear share of a flat face (`water.crystalClarity`). */
export const crystalClarityNode = uniform(0.3).setGroup(renderGroup).onRenderUpdate(() => Math.max(0, Math.min(0.7, crystalClarity.value)))
/** Brightness of a translucent crystal's light (`water.crystalLight`). */
export const crystalLightNode = uniform(1).setGroup(renderGroup).onRenderUpdate(() => Math.max(0, Math.min(2.5, crystalLight.value)))
/** Metres a second the inner light climbs: 0 with `water.crystalDrift` or `water.bioPulse` at 0. */
export const crystalRiseNode = uniform(CRYSTAL.rise).setGroup(renderGroup)
  .onRenderUpdate(() => crystalRiseRate(crystalDrift.value, waterBioPulse.value))

/** Metres a second the inner light climbs for the two settings that move it. */
export function crystalRiseRate(drift: number, pulse = 1): number {
  return CRYSTAL.rise * Math.max(0, Math.min(4, drift)) * Math.max(0, Math.min(1, pulse))
}

const step01 = (lo: number, hi: number, x: number): number => {
  const t = Math.max(0, Math.min(1, (x - lo) / (hi - lo)))
  return t * t * (3 - 2 * t)
}

/**
 * 0..1: how near a point of a spire's skin is to one of its ridges: the six edges between its
 * faces (`around`, 0..1 round the spire) and the two creases across it where the shaft turns
 * into the tip (`along` a third and two thirds).
 */
export function crystalRidge(around: number, along: number): number {
  const f = around * CRYSTAL.sides - Math.floor(around * CRYSTAL.sides)
  const edge = 1 - step01(0.02, 0.13, Math.min(f, 1 - f))
  const a = along * 3
  const crease = 1 - step01(0.01, 0.05, Math.abs(a - Math.round(a)))
  return Math.max(edge, crease * 0.7)
}

/**
 * How solid a point of a crystal is drawn, 1 hiding everything behind it. The middle of a flat
 * face seen straight on lets `clarity` of what is behind it through; a face seen at a glancing
 * angle, a ridge and the foot where the spire leaves its rock are solid. `facing` is the
 * surface normal against the line of sight (1 straight into it).
 */
export function crystalOpacity(facing: number, ridge: number, along: number, clarity: number): number {
  const g = 1 - Math.max(0, Math.min(1, facing))
  const clear = (1 - g * g) * (1 - ridge) * step01(CRYSTAL.footSolid, CRYSTAL.footClear, along)
  return 1 - Math.max(0, Math.min(0.7, clarity)) * clear
}

type V3 = readonly [number, number, number]

/** GLSL's `refract`: `sight` and `normal` unit vectors, the normal facing the eye. */
export function crystalRefract(sight: V3, normal: V3, eta = CRYSTAL.eta): [number, number, number] {
  const d = sight[0] * normal[0] + sight[1] * normal[1] + sight[2] * normal[2]
  const k = 1 - eta * eta * (1 - d * d)
  if (k < 0) return [0, 0, 0]
  const s = eta * d + Math.sqrt(k)
  return [eta * sight[0] - s * normal[0], eta * sight[1] - s * normal[1], eta * sight[2] - s * normal[2]]
}

/**
 * Where the inner light seen at a point of a crystal's skin is read from: `depth` metres along
 * the bent line of sight into the stone, then down by what the light has climbed in `seconds`
 * (and a little sideways: it leans). Two eyes looking at the same point of the skin read two
 * different places inside, which is what makes the light sit in the stone and not on it.
 */
export function crystalInteriorPoint(at: V3, sight: V3, normal: V3, depth: number, seconds = 0, rate: number = CRYSTAL.rise): [number, number, number] {
  const ray = crystalRefract(sight, normal)
  const climbed = seconds * rate
  return [
    at[0] + ray[0] * depth + climbed * CRYSTAL.lean[0],
    at[1] + ray[1] * depth - climbed,
    at[2] + ray[2] * depth + climbed * CRYSTAL.lean[1],
  ]
}

export interface CrystalInputs {
  color: N
  mask: N
  /** World position, metres. */
  world: N
  /** Unit vector from the eye to the surface, world. */
  sight: N
  /** The surface's unit normal, world, facing the eye. */
  normal: N
  /** 0..1 foot to tip. */
  along: N
  /** 0..1, different for every spire. */
  organ: N
  /** The surface's normal against the line of sight: 1 looking straight into it. */
  facing: N
  /** 1 within `CRYSTAL.lightNear` metres of the eye, 0 past `CRYSTAL.lightFar`. A vertex's worth of work: carry it in a varying. */
  near: N
}

const crystalOpacityF16 = wgslFn(`
fn crystalOpacityF16(facingIn: f32, aroundIn: f32, alongIn: f32, nearIn: f32, clarityIn: f32) -> f32 {
  if (clarityIn <= 0.001 || alongIn <= ${CRYSTAL.footSolid.toFixed(4)}) { return 1.0; }
  let along = f16(alongIn);
  var foot: f16 = 1.0h;
  if (along < ${CRYSTAL.footClear.toFixed(4)}h) {
    foot = smoothstep(${CRYSTAL.footSolid.toFixed(4)}h, ${CRYSTAL.footClear.toFixed(4)}h, along);
  }
  var ridge: f16 = 0.0h;
  let near = f16(nearIn);
  if (near > 0.001h) {
    let f = f16(fract(aroundIn * ${CRYSTAL.sides.toFixed(1)}));
    let fEdge = min(f, 1.0h - f);
    var edge: f16 = 0.0h;
    if (fEdge < 0.13h) {
      if (fEdge > 0.02h) { edge = 1.0h - smoothstep(0.02h, 0.13h, fEdge); }
      else { edge = 1.0h; }
    }
    let a = along * 3.0h;
    let aCrease = abs(a - floor(a + 0.5h));
    var crease: f16 = 0.0h;
    if (aCrease < 0.05h) {
      if (aCrease > 0.01h) { crease = 1.0h - smoothstep(0.01h, 0.05h, aCrease); }
      else { crease = 1.0h; }
    }
    ridge = max(edge, crease * 0.7h) * near;
  }
  let g = 1.0h - clamp(f16(facingIn), 0.0h, 1.0h);
  let clear = (1.0h - g * g) * (1.0h - ridge) * foot;
  return f32(1.0h - f16(clarityIn) * clear);
}
`)

const shoalOrgansF16 = wgslFn(`
fn shoalOrgansF16(heightIn: f32, tailIn: f32, bodyIn: f32) -> f32 {
  if (bodyIn <= 0.001) { return 0.0; }
  let h = f16(heightIn);
  let t = f16(tailIn);
  let flank = (1.0h - smoothstep(0.05h, 0.22h, abs(h + 0.08h))) * smoothstep(0.1h, 0.2h, t) * (1.0h - smoothstep(0.68h, 0.8h, t));
  let keel = (1.0h - smoothstep(0.06h, 0.2h, abs(h + 0.72h))) * smoothstep(0.2h, 0.3h, t) * (1.0h - smoothstep(0.55h, 0.68h, t)) * 0.55h;
  let band = flank + keel;
  if (band <= 0.001h) { return 0.0; }
  let s = f16(sin(tailIn * ${(TAU * 9).toFixed(5)})) * 0.5h + 0.5h;
  let spot = smoothstep(0.55h, 0.95h, s);
  return f32(spot * band * f16(bodyIn));
}
`)

/** `crystalRidge` and `crystalOpacity` as nodes. `near` fades the ridges out before they are thinner than a pixel. */
export function crystalOpacityNode(o: { facing: N; around: N; along: N; near: N }): N {
  return Fn((_: unknown[], builder: N) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      return crystalOpacityF16({
        facingIn: o.facing, aroundIn: o.around, alongIn: o.along, nearIn: o.near, clarityIn: crystalClarityNode,
      })
    }
    const out = float(1).toVar()
    // Solid foot (along <= footSolid) and zero clarity skip all ridge fract/smoothstep work.
    If(crystalClarityNode.greaterThan(0.001).and(o.along.greaterThan(CRYSTAL.footSolid)), () => {
      const foot = float(1).toVar()
      If(o.along.lessThan(CRYSTAL.footClear), () => {
        foot.assign(hermite(o.along, CRYSTAL.footSolid, 1 / (CRYSTAL.footClear - CRYSTAL.footSolid)))
      })
      const ridge = float(0).toVar()
      const near = o.near.toVar()
      If(near.greaterThan(0.001), () => {
        const f = fract(o.around.mul(CRYSTAL.sides)).toVar()
        const fEdge = min(f, float(1).sub(f)).toVar()
        const edge = float(0).toVar()
        If(fEdge.lessThan(0.13), () => {
          If(fEdge.greaterThan(0.02), () => { edge.assign(fall(0.02, 0.13, fEdge)) })
            .Else(() => { edge.assign(1) })
        })
        const a = o.along.mul(3).toVar()
        const aCrease = abs(a.sub(floor(a.add(0.5)))).toVar()
        const crease = float(0).toVar()
        If(aCrease.lessThan(0.05), () => {
          If(aCrease.greaterThan(0.01), () => { crease.assign(fall(0.01, 0.05, aCrease)) })
            .Else(() => { crease.assign(1) })
        })
        ridge.assign(max(edge, crease.mul(0.7)).mul(near))
      })
      const g = float(1).sub(o.facing.clamp(0, 1)).toVar()
      const clear = float(1).sub(g.mul(g)).mul(float(1).sub(ridge)).mul(foot)
      out.assign(float(1).sub(crystalClarityNode.mul(clear)))
    })
    return out
  })()
}

export function crystalGlow(o: CrystalInputs): N {
  return Fn(() => {
    const out = vec3(0).toVar()
    const m = o.mask.toVar()
    If(m.greaterThan(0.001).and(crystalLightNode.greaterThan(0.001)), () => {
      const ray = refract(o.sight, o.normal, float(CRYSTAL.eta)).toVar()
      const climbed = time.mul(crystalRiseNode).toVar()
      const lean = vec3(climbed.mul(CRYSTAL.lean[0]), climbed.negate(), climbed.mul(CRYSTAL.lean[1])).toVar()
      // Thin sheets where the noise crosses zero, a third of a metre in.
      const seamN = abs(mx_noise_float(o.world.add(ray.mul(CRYSTAL.veinDepth)).add(lean).mul(vec3(1.7, 0.42, 1.7)))).toVar()
      const seam = float(0).toVar()
      If(seamN.lessThan(0.13), () => { seam.assign(fall(0.0, 0.13, seamN)) })
      // The spire's own charge, as `mineralGlow` works it out; skip all 4 sin() when bioPulseNode == 0.
      const organ = o.organ.toVar()
      const a = float(0).toVar(), b = float(0).toVar()
      const fa = float(0).toVar(), pa = float(0).toVar()
      const fb = float(0).toVar(), pb = float(0).toVar()
      const t0 = time.sub(o.along.mul(3)).toVar()
      const rise = float(0.35).toVar()
      If(bioPulseNode.greaterThan(0.001), () => {
        a.assign(hash1(organ))
        b.assign(hash1(organ.add(0.371)))
        fa.assign(a.mul(0.09).add(0.09))
        pa.assign(a.mul(TAU * 7))
        fb.assign(b.mul(0.04).add(0.04))
        pb.assign(b.mul(TAU * 11))
        const sw = sin(t0.mul(fa).add(pa)).mul(0.6).add(sin(t0.mul(fb).add(pb)).mul(0.4)).toVar()
        const swH = float(0).toVar()
        If(sw.greaterThan(0.2), () => {
          If(sw.lessThan(0.92), () => { swH.assign(hermite(sw, 0.2, 1 / 0.72)) }).Else(() => { swH.assign(1) })
        })
        rise.assign(still(swH, 0.35))
      })
      const charge = swellLevel(rise).toVar()
      // The deeper sheet and the waves behind the veins: near the eye only.
      const deepLight = float(0).toVar()
      const surge = float(0.5).toVar()
      const near = o.near.toVar()
      If(near.greaterThan(0.001), () => {
        const deepAt = o.world.add(ray.mul(CRYSTAL.waveDepth)).toVar()
        const deepN = abs(mx_noise_float(deepAt.add(lean.mul(CRYSTAL.deepRise)).mul(vec3(1.1, 0.34, 1.1)))).toVar()
        const deep = float(0).toVar()
        If(deepN.lessThan(0.22), () => { deep.assign(fall(0.0, 0.22, deepN)) })
        If(deep.greaterThan(0.001), () => {
          const riseDeep = float(0.35).toVar()
          If(bioPulseNode.greaterThan(0.001), () => {
            const t1 = t0.sub(1.1).toVar()
            const sw1 = sin(t1.mul(fa).add(pa)).mul(0.6).add(sin(t1.mul(fb).add(pb)).mul(0.4)).toVar()
            const swH1 = float(0).toVar()
            If(sw1.greaterThan(0.2), () => {
              If(sw1.lessThan(0.92), () => { swH1.assign(hermite(sw1, 0.2, 1 / 0.72)) }).Else(() => { swH1.assign(1) })
            })
            riseDeep.assign(still(swH1, 0.35))
          })
          deepLight.assign(deep.mul(0.45).mul(swellLevel(riseDeep)).mul(near))
        })
        // surge only multiplies seam: skip wave sin() on the ~75% of near crystal pixels outside the vein sheet.
        If(seam.greaterThan(0.001), () => {
          const wave = unit(sin(deepAt.y.mul(1.15).add(deepAt.x.add(deepAt.z).mul(0.5)).sub(climbed.mul(2.1)).add(organ.mul(TAU)))).toVar()
          surge.assign(mix(float(0.5), wave.mul(wave), near))
        })
      })
      const into = o.facing.clamp(0, 1).toVar()
      const core = into.mul(into).mul(o.along.mul(0.6).add(0.4))
      const g = float(1).sub(into).toVar()
      const level = seam.mul(0.75).mul(surge.mul(0.9).add(0.55)).add(core.mul(0.2)).add(g.mul(g).mul(0.1)).mul(charge).add(deepLight).add(0.03)
      const bloom = nightBloomNode.add(float(1).sub(nightVisNode).mul(CRYSTAL.dayLift))
      out.assign(swellTint(o.color, rise).mul(m).mul(level).mul(crystalLightNode).mul(bloom))
    })
    return out
  })()
}

// ---------------------------------------------------------------------------------------
// Kelp, seaweed, plumes and grass
// ---------------------------------------------------------------------------------------

export interface VeinInputs {
  color: N
  /** 0..1 up the plant. */
  u: N
  /** -1..1 across a blade; on a droplet (a float pod, a pearl, a spore nodule) 1.6 round its girth to 2 at its points. */
  across: N
  mask: N
  /** Radians: this stalk's own. */
  phase: N
  /** Radians: this plant's own. */
  plant: N
  /** The angle the plant's sway is at, so a droplet glints as its frond swings. */
  sway: N
  /** Veins across a blade: 1 a midrib, 3 adds one each side of it. */
  ribs?: number
  /** Nodes up a full-height vein. */
  nodes?: number | N
  /** 0..1: how much the droplets answer the pulse climbing the vein (a plume's pearls do). */
  chorus?: number | N
  flare?: N
  /** Optional uniform scale multiplier; when <= 0.001 the whole glow shader early-outs. */
  scale?: N
}

/**
 * A plant's light is a fine vein with brighter nodes, a small pulse climbing it now and then,
 * and droplets that glint with the water's motion. Every plant keeps its own time: how fast its
 * sap climbs and its nodes breathe come from the plant, and its slow swell runs up each stalk
 * in turn, the nodes lighting from the foot.
 */
export function veinGlow(o: VeinInputs): N {
  const active: N = o.flare ? o.mask.add(o.flare) : o.mask
  const ribs = o.ribs ?? 1
  const chorus = o.chorus ?? 0
  const chorusIsNode = typeof chorus !== 'number'
  const nodesParam = o.nodes ?? 5
  const nodeFreq: N = typeof nodesParam === 'number' ? float(TAU * nodesParam) : nodesParam.mul(TAU)
  return Fn(() => {
    const out = vec3(0).toVar()
    const act = (o.scale ? active.mul(o.scale) : active).toVar()
    If(act.greaterThan(0.001), () => {
      const drop = float(0).toVar()
      // ~95% of kelp/seaweed/grass pixels are blades (across <= 1.0 < 1.3): skip droplet Hermite.
      If(o.across.greaterThan(1.3), () => {
        If(o.across.lessThan(1.5), () => { drop.assign(hermite(o.across, 1.3, 5)) }).Else(() => { drop.assign(1) })
      })
      // Check blade midrib before evaluating sap/breathe/bioSwell (8 sin() calls): ~90% of blade
      // pixels lie outside the midrib with drop == 0 and produce zero own light.
      // For single-rib blades (ribs === 1), unit(cos(across * PI)) > 0.93 only for |across| < 0.17,
      // skipping cos() + Hermite on ~83% of blade pixels.
      const line = float(0).toVar()
      const lineBand: N = ribs === 1 ? drop.lessThan(0.999).and(abs(o.across).lessThan(0.175)) : drop.lessThan(0.999)
      If(lineBand, () => {
        line.assign(hermite(unit(cos(o.across.mul(Math.PI * ribs))), 0.93, 1 / 0.065))
      })
      const point = o.across.sub(1.6).mul(2.5).clamp(0, 1).toVar()
      const own = vec3(0).toVar()
      const mask = o.mask.toVar()
      If(mask.greaterThan(0.001).and(line.greaterThan(0.001).or(drop.greaterThan(0.001))), () => {
        // The plant's own numbers: one for its tempo, one for its swell.
        const own2 = hash1(o.plant.mul(0.159).add(0.53)).toVar()
        const calm = float(0.5).toVar()
        If(bioPulseNode.greaterThan(0.001), () => {
          calm.assign(still(breathe(time.mul(own2.mul(0.3).add(0.22)).add(o.plant).add(o.phase)), 0.5))
        })
        // The swell climbs the plant over three seconds, stalk after stalk.
        const rise = bioSwell(own2, o.u.mul(3).add(o.phase.mul(0.45))).toVar()
        const level = swellLevel(rise).toVar()
        const computeSap = (): N => {
          const own1 = hash1(o.plant.mul(0.159))
          // 9 to 20 seconds between pulses of sap, each stalk a little after the last.
          const s = fract(time.mul(own1.mul(0.06).add(0.05)).add(o.plant.mul(0.31)).add(o.phase.mul(0.17))).mul(2.6).sub(0.5).toVar()
          return still(front(o.u, s, 0.25), 0)
        }
        const sharedSap = chorusIsNode || chorus > 0 ? computeSap().toVar() : null
        const vein = float(0).toVar()
        If(line.greaterThan(0.001), () => {
          const sap = sharedSap ?? computeSap()
          const bead = hermite(unit(sin(o.u.mul(nodeFreq).add(o.phase))), 0.8, 1 / 0.17)
          vein.assign(line.mul(bead.mul(calm.mul(0.45).add(0.25)).add(0.1).mul(level).add(sap.mul(1.3))).mul(mask.mul(2.2)))
        })
        const dropLight = float(0).toVar()
        If(drop.greaterThan(0.001), () => {
          const glint = unit(sin(o.sway.mul(2).add(o.phase.mul(2.3)))).toVar()
          const baseDrop = calm.mul(0.25).add(0.2).add(still(glint.mul(glint), 0.3).mul(0.4)).mul(level)
          const withChorus = sharedSap ? baseDrop.add(sharedSap.mul(chorusIsNode ? chorus.mul(0.9) : 0.9 * chorus)) : baseDrop
          dropLight.assign(mask.mul(withChorus).mul(point.mul(point).mul(0.7).add(0.3)))
        })
        own.assign(swellTint(o.color, rise).mul(mix(vein, dropLight, drop)))
      })
      const mult = o.scale ? nightBloomNode.mul(o.scale) : nightBloomNode
      if (!o.flare) {
        out.assign(own.mul(mult))
      } else {
        const woken = vec3(0).toVar()
        const flare = o.flare.toVar()
        If(flare.greaterThan(0.001), () => {
          const own1 = hash1(o.plant.mul(0.159))
          woken.assign(stirredColor(o.color).mul(stirred(flare, o.u, own1)).mul(mix(line.mul(0.9).add(0.05), point.mul(0.5).add(0.25), drop)).mul(mask.mul(1.5).add(0.12)))
        })
        out.assign(own.add(woken).mul(mult))
      }
    })
    return out
  })()
}

// ---------------------------------------------------------------------------------------
// Fish
// ---------------------------------------------------------------------------------------

export interface ShoalInputs {
  color: N
  /** 0 at the nose to 1 at the tip of the tail. */
  tailward: N
  /** -1 the belly to 1 the back, on the body. */
  height: N
  /** 0 the body, 1 a fin; between them where a fin joins it. */
  fin: N
  /** Radians: the fish's place in the shoal, so the call passes round it. */
  turn: N
  /** 0..1.25 a vehicle is near. */
  flare?: N
  /** Optional uniform scale multiplier; when <= 0.001 the whole glow shader early-outs. */
  scale?: N
}

/**
 * A fish carries a row of photophores along its lateral line and a paler row low on the belly,
 * faint until it is that fish's turn to signal. Then a pulse runs from its gills to its tail
 * and each photophore lights as the pulse reaches it, and the trailing edge of the tail takes
 * the last of it. The call passes round the shoal, each shoal on its own period; a vehicle
 * close by sets the whole shoal flickering head to tail.
 */
export function shoalGlow(o: ShoalInputs): N {
  const active: N = o.flare ? nightVisNode.add(o.flare) : nightVisNode
  return Fn((_: unknown[], builder: N) => {
    const useF16 = useShaderF16(builder)
    if (useF16) enableF16(builder)
    const out = vec3(0).toVar()
    const act = (o.scale ? active.mul(o.scale) : active).toVar()
    If(act.greaterThan(0.001), () => {
      const body = float(1).sub(o.fin).toVar()
      // Skip lateral-line photophore sin() and smoothsteps on fin-only pixels.
      const organs = float(0).toVar()
      if (useF16) {
        organs.assign(shoalOrgansF16({ heightIn: o.height, tailIn: o.tailward, bodyIn: body }))
      } else {
        If(body.greaterThan(0.001), () => {
          const flank = fall(0.05, 0.22, abs(o.height.add(0.08))).mul(hermite(o.tailward, 0.1, 10)).mul(fall(0.68, 0.8, o.tailward))
          const keel = fall(0.06, 0.2, abs(o.height.add(0.72))).mul(hermite(o.tailward, 0.2, 10)).mul(fall(0.55, 0.68, o.tailward)).mul(0.55)
          const band = flank.add(keel).toVar()
          // Skip photophore sin() outside the narrow lateral-line and belly strips (~80% of fish body pixels).
          If(band.greaterThan(0.001), () => {
            const spot = hermite(unit(sin(o.tailward.mul(TAU * 9))), 0.55, 2.5)
            organs.assign(spot.mul(band).mul(body))
          })
        })
      }
      // The call: about one fish in seven is signalling at a time, and its pulse takes a second
      // and a half to run its length. Skip call trig during daylight when nightVisNode == 0.
      const own = hash1(o.turn.mul(0.159)).toVar()
      const ownLight = vec3(0).toVar()
      If(nightVisNode.greaterThan(0.001), () => {
        const clock = time.mul(own.mul(0.25).add(0.4)).add(o.turn).toVar()
        const calling = hermite(unit(sin(clock)), 0.82, 1 / 0.14).toVar()
        // ~85% of fish are not signalling at a given moment; skip front() pulse math when quiet.
        const runPulse = float(0).toVar()
        If(calling.greaterThan(0.001), () => {
          const runS = fract(clock.mul(0.75)).mul(1.5).sub(0.2).toVar()
          const run = front(o.tailward, runS, 0.3)
          runPulse.assign(calling.mul(run.mul(1.5).add(0.25)))
        })
        const signal = still(runPulse, 0.1).toVar()
        // The fins are glass: only the last of the pulse shows, along the tail's trailing edge.
        const edge = float(0).toVar()
        If(o.fin.greaterThan(0.001).and(o.tailward.greaterThan(0.86)), () => {
          edge.assign(o.fin.mul(hermite(o.tailward, 0.86, 1 / 0.14)).mul(signal.mul(0.5).add(0.03)))
        })
        const light = organs.mul(signal.add(0.1)).add(edge).add(body.mul(0.012))
        ownLight.assign(o.color.mul(light).mul(nightVisNode))
      })
      const mult = o.scale ? nightBloomNode.mul(o.scale) : nightBloomNode
      if (!o.flare) {
        out.assign(ownLight.mul(mult))
      } else {
        const woken = vec3(0).toVar()
        const flare = o.flare.toVar()
        If(flare.greaterThan(0.001), () => {
          woken.assign(stirredColor(o.color).mul(stirred(flare, o.tailward, own)).mul(organs.mul(1.4).add(o.fin.mul(0.06))))
        })
        out.assign(ownLight.add(woken).mul(mult))
      }
    })
    return out
  })()
}

// ---------------------------------------------------------------------------------------
// Sunken structures
// ---------------------------------------------------------------------------------------

/** Metres of inlay to one segment: several times an inlay's width, so the joints read as panel seams and not as hatching. */
const CONDUIT_SEGMENT = 2.3

export interface ConduitInputs {
  color: N
  mask: N
  /** The structure's own position, metres. */
  pos: N
  /** 0..1, different for every structure. */
  site: N
  /** 0..1.25 a vehicle is near. */
  near?: N
}

/**
 * Made things do not breathe. A structure's inlays are cut into segments with dark joints; each
 * segment holds one of three levels and changes it in a step, and a brighter mark walks the
 * inlays one segment at a time. A vehicle coming near brings every segment up, steadily.
 */
export function conduitGlow(o: ConduitInputs): N {
  return Fn(() => {
    const out = vec3(0).toVar()
    const m = o.mask.toVar()
    If(m.greaterThan(0.001), () => {
      // Height plus distance from the axis: a mast is cut level, a spoke or rib across its run, and
      // an inlay circling the axis is left whole. Parallel cuts on the diagonal read as stripes.
      const q = o.pos.y.add(length(o.pos.xz)).mul(INV_CONDUIT_SEGMENT).toVar()
      const seg = floor(q).toVar(), f = fract(q).toVar()
      // Since 0.03 < 0.5, >94% of conduit pixels sit inside the segment (fEdge >= 0.03 -> joint == 1): skip Hermite.
      const fEdge = min(f, float(1).sub(f)).toVar()
      const joint = float(1).toVar()
      If(fEdge.lessThan(0.03), () => {
        If(fEdge.greaterThan(0.012), () => { joint.assign(hermite(fEdge, 0.012, 1 / 0.018)) })
          .Else(() => { joint.assign(0) })
      })
      If(joint.greaterThan(0.001), () => {
        const site = o.site.toVar()
        const pulseVal = float(0.6).toVar()
        // When bioPulseNode == 0, still(level, 0.5)*0.3 + 0.45 + still(mark, 0)*0.7 === 0.6: skip 2x hash1 and lap/mark.
        If(bioPulseNode.greaterThan(0.001), () => {
          const tick = floor(time.mul(0.45).add(hash1(seg).mul(5)))
          const level = floor(hash1(seg.add(tick.mul(13.7)).add(site.mul(31))).mul(3)).mul(0.5)
          const lap = seg.sub(floor(seg.mul(INV_CONDUIT_LAP)).mul(48))
          const mark = fall(0.5, 1.5, abs(lap.sub(floor(fract(time.mul(0.09).add(site)).mul(48)))))
          pulseVal.assign(still(level, 0.5).mul(0.3).add(0.45).add(still(mark, 0).mul(0.7)))
        })
        const hum = unit(sin(time.mul(0.33).add(site.mul(TAU)))).mul(0.12).add(0.88)
        const light = joint.mul(pulseVal).mul(hum)
        const woken = o.near ? light.add(joint.mul(o.near).mul(0.8)) : light
        out.assign(o.color.mul(m).mul(woken).mul(nightBloomNode))
      })
    })
    return out
  })()
}
