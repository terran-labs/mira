/**
 * The light of the seabed at night, one language per kind of thing (issue #182). Before this,
 * every species shared one function that scrolled the same sine bands along it, so a mushroom, a
 * rock crystal and a wreck all wore the same moving stripes.
 *
 *   fungalGlow    sea mushrooms: thin gills under the cap, a soft rim, a slow breath
 *   polypGlow     corals and anemones: polyps that open and close, ripples that run a colony
 *   mineralGlow   crystals and chimneys: light held inside, seen through fractures and cracks
 *   veinGlow      kelp, seaweed and plumes: a fine vein with nodes, and droplets that glint
 *   shoalGlow     fish: a row of photophores that blink when it is that fish's turn
 *   conduitGlow   sunken structures: segmented inlays that step, never fade
 *
 * All of it is arithmetic on what the geometry already carries: no textures. Nothing here calls
 * pow() or takes a screen derivative, and every helper builds on both WebGPU and WebGL 2.
 *
 * The wake (`stirBioWake`, `wakeFlare`) is shared: a vehicle moving through the water stirs the
 * life near it into light, and the light lingers along the path it drove.
 */
import { Vector4 } from 'three/webgpu'
import {
  abs, atan, cos, dot, float, floor, fract, length, min, mix, mx_noise_float, renderGroup, sin, smoothstep, time, uniform, vec3,
} from 'three/tsl'
import { liquidDaylightNode } from '../water/daylight'
import { waterBioPulse, waterBioWake, waterNightGlow } from '../water/params'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

const TAU = Math.PI * 2

/** How much the light moves (`water.bioPulse`): 0 holds every glow steady, 1 is the default. */
export const bioPulseNode = uniform(1).setGroup(renderGroup).onRenderUpdate(() => Math.max(0, Math.min(2, waterBioPulse.value)))

/** Nighttime bioluminescent bloom multiplier (`water.nightGlow`). */
export const nightGlowNode = uniform(1.25).setGroup(renderGroup).onRenderUpdate(() => Math.max(0, Math.min(2.5, waterNightGlow.value)))

/** Smooth 0 (bright daylight) -> 1 (dusk/night) underwater darkness visibility factor. */
export const nightVisNode = smoothstep(float(0.65), float(0.08), liquidDaylightNode)

/** Every glow is this much brighter after dark. */
export const nightBloomNode = float(1).add(nightVisNode.mul(nightGlowNode))

// ---------------------------------------------------------------------------------------
// Small parts
// ---------------------------------------------------------------------------------------

const unit = (s: N): N => s.mul(0.5).add(0.5)
/** 1 below `lo`, 0 above `hi`. */
const fall = (lo: number | N, hi: number | N, x: N): N => float(1).sub(smoothstep(lo, hi, x))
const hash1 = (x: N): N => fract(sin(x.mul(91.3458)).mul(47453.5453))
const hash3 = (p: N): N => fract(sin(dot(p, vec3(127.1, 311.7, 74.7))).mul(43758.5453))
/** The moving value at the default, the resting one with `water.bioPulse` at 0. */
const still = (moving: N, rest: number): N => mix(float(rest), moving, min(bioPulseNode, float(1.5)))
/** A slow swell 0..1 that rises a little faster than it falls. */
const breathe = (phase: N): N => unit(sin(phase.add(sin(phase).mul(0.55))))
/** A front at `s` moving up `x`: brightest at the front, with a tail fading behind it. */
const front = (x: N, s: N, tail: number): N => {
  const fade = smoothstep(s.sub(tail), s, x)
  return fall(s, s.add(0.05), x).mul(fade).mul(fade)
}
/** Stirred light is bluer and paler than the organism's own. */
const stirredColor = (color: N): N => mix(color, vec3(0.42, 0.86, 1.0), 0.55)

// ---------------------------------------------------------------------------------------
// The wake
// ---------------------------------------------------------------------------------------

/** The vehicle now, and the last places it stirred. */
const WAKE_POINTS = 4
/** Below this speed (m/s) the water is not stirred; at the upper one it is stirred fully. */
const WAKE_MIN_SPEED = 0.8
const WAKE_FULL_SPEED = 9
/** Seconds for stirred light to fade to about a third. */
const WAKE_LINGER = 1.1
const wakeVecs = Array.from({ length: WAKE_POINTS }, () => new Vector4(0, -1e5, 0, 0))
const wakeNodes = wakeVecs.map(v => uniform(v).setGroup(renderGroup).onRenderUpdate(() => v))
const wakeDrops: { x: number; y: number; z: number; born: number; strength: number }[] = []
let wakeHead = 0
let wakeTime = NaN
let wakeWorld = 2048
const worldSizeNode = uniform(2048).setGroup(renderGroup).onRenderUpdate(() => wakeWorld)

/**
 * Tell the seabed where the player's vehicle is (canonical tile coordinates) and how fast it
 * moves. Call once a frame. A parked vehicle stirs nothing; a moving one lights what it passes
 * and leaves that light fading behind it.
 */
export function stirBioWake(x: number, y: number, z: number, speed: number, worldSize: number, now = performance.now() / 1000): void {
  // A broken pose must not reach the shaders: one non-finite uniform blackens every glow that reads it.
  if (!Number.isFinite(x + y + z + worldSize) || !(worldSize > 0)) return
  const dt = Number.isFinite(wakeTime) ? Math.max(0, Math.min(0.25, now - wakeTime)) : 0
  wakeTime = now
  wakeWorld = worldSize
  const k = Math.max(0, Math.min(1, (speed - WAKE_MIN_SPEED) / (WAKE_FULL_SPEED - WAKE_MIN_SPEED)))
  const want = Math.max(0, Math.min(2, waterBioWake.value)) * k * k * (3 - 2 * k)
  wakeHead = Math.max(want, wakeHead * Math.exp(-dt / 0.6))
  if (!Number.isFinite(wakeHead)) wakeHead = 0
  wakeVecs[0].set(x, y, z, wakeHead)
  const wrap = (d: number): number => d - worldSize * Math.round(d / worldSize)
  const last = wakeDrops[0]
  const moved = last ? Math.hypot(wrap(x - last.x), y - last.y, wrap(z - last.z)) : Infinity
  if (wakeHead > 0.05 && moved > Math.max(4, speed * 0.7)) {
    wakeDrops.unshift({ x, y, z, born: now, strength: wakeHead })
    wakeDrops.length = Math.min(wakeDrops.length, WAKE_POINTS - 1)
  }
  for (let i = 1; i < WAKE_POINTS; i++) {
    const d = wakeDrops[i - 1]
    if (d) wakeVecs[i].set(d.x, d.y, d.z, d.strength * Math.exp(-(now - d.born) / WAKE_LINGER))
    else wakeVecs[i].set(0, -1e5, 0, 0)
  }
}

/**
 * 0..1.25: how stirred the water at `pos` (world) is, within `reach` metres of the wake.
 * Cheap enough for a vertex; wrap it in a varying.
 */
export function wakeFlare(pos: N, reach = 7): N {
  const r2 = reach * reach
  let sum: N = float(0)
  for (const u of wakeNodes) {
    const rx = pos.x.sub(u.x), rz = pos.z.sub(u.z)
    const dx = rx.sub(floor(rx.div(worldSizeNode).add(0.5)).mul(worldSizeNode))
    const dz = rz.sub(floor(rz.div(worldSizeNode).add(0.5)).mul(worldSizeNode))
    const dy = pos.y.sub(u.y).mul(0.7)
    const d2 = dx.mul(dx).add(dz.mul(dz)).add(dy.mul(dy))
    sum = sum.add(u.w.mul(fall(r2 * 0.05, r2, d2)))
  }
  return min(sum, float(1.25))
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
  const gill = smoothstep(0.7, 1.0, z).mul(fall(2.0, 2.5, z)).mul(o.under ?? 1)
  const rim = smoothstep(2.55, 3.0, z).mul(fall(3.0, 3.3, z))
  const top = smoothstep(3.3, 4.0, z)
  const around = atan(o.capZ, o.capX.add(1e-5)).div(TAU)
  const stem = fall(0.9, 1.0, z).mul(z).mul(z)
  const radial = z.sub(1).clamp(0, 1)
  const clock = time.mul(0.52).add(o.phase)
  const breath = still(breathe(clock), 0.6)
  const after = still(breathe(clock.sub(0.9)), 0.6)
  // 1 on a gill's edge, 0 in the dark between two gills.
  const ridge = float(1).sub(abs(sin(around.mul(Math.PI * lamellae))))
  // Where the gills crowd together at the stem they merge into an even glow.
  const lamella = mix(float(0.3), smoothstep(0.62, 0.97, ridge), smoothstep(0.04, 0.3, radial))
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
  const stirred = stirredColor(o.color).mul(o.flare).mul(gill.mul(lamella).mul(1.1).add(rim.mul(0.8)))
  return own.add(stirred).mul(nightBloomNode)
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
 * A colony is thousands of polyps, each opening and closing in its own time. Now and then a
 * ripple runs through it from the root, every colony on its own clock, and a slow mood drifts
 * across the reef that wakes more polyps where it passes.
 */
export function polypGlow(o: PolypInputs): N {
  // One polyp to a cell, off centre by its own hash, so the lattice does not show.
  const cell = floor(o.cells)
  const h = hash3(cell), h2 = fract(h.mul(61.7)), h3 = fract(h.mul(113.3))
  const d = length(fract(o.cells).sub(0.5).sub(vec3(h, h2, h3).sub(0.5).mul(0.6)))
  // Three cells in ten are bare, and none sits on the lattice.
  const polyp = fall(0.09, 0.24, d).mul(smoothstep(0.26, 0.3, fract(h.mul(29.3))))
  const open = unit(sin(time.mul(h2.mul(0.5).add(0.35)).add(h.add(o.colony).mul(TAU))))
  const drift = sin(o.world.z.mul(0.021).add(time.mul(0.07))).mul(1.6)
  const swell = unit(sin(o.world.x.mul(0.047).add(o.world.z.mul(0.036)).sub(time.mul(0.19)).add(drift)))
  const mood = still(swell.mul(swell), 0.4)
  // 11 to 18 seconds between a colony's ripples, most of that time quiet.
  const s = fract(time.mul(o.colony.mul(0.035).add(0.055)).add(o.colony.mul(7.31)).add(o.organ)).mul(3.0).sub(0.5)
  const ripple = still(front(o.along, s, 0.5), 0)
  const polypLight = polyp.mul(still(open.mul(open), 0.5).mul(mood.mul(0.6).add(0.4)).mul(1.9).add(0.35))
  const tissue = mood.mul(0.14).add(0.08)
  const body = mix(tissue, polypLight, o.dots)
  // Through polyps a ripple is a run of sparks, never a lit band across the colony.
  const carried = ripple.mul(mix(float(0.42), polyp.mul(2.4).add(0.03), o.dots))
  const own = o.color.mul(o.mask).mul(body.add(carried))
  if (!o.flare) return own.mul(nightBloomNode)
  const stirred = stirredColor(o.color).mul(o.flare).mul(mix(float(0.3), polyp.mul(1.6), o.dots)).mul(o.mask.mul(0.9).add(0.1))
  return own.add(stirred).mul(nightBloomNode)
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
 * spire charges and fades over half a minute. A chimney is dark crust whose cracks show the
 * heat rising behind them, round a throat that stays hot.
 */
export function mineralGlow(o: MineralInputs): N {
  const grain = mix(vec3(1.7, 0.42, 1.7), vec3(2.3, 0.8, 2.3), o.vent)
  // Thin sheets where the noise crosses zero. A chimney's are cracks in its surface.
  const near = o.world.add(o.sight.mul(mix(float(0.26), float(0), o.vent)))
  const seam = fall(0.0, mix(float(0.13), float(0.075), o.vent), abs(mx_noise_float(near.mul(grain))))
  // One more sample does two jobs: a crystal's deeper sheet, a chimney's rising heat.
  const deepAt = o.world.add(o.sight.mul(0.8)).mul(vec3(1.1, 0.34, 1.1))
  const heatAt = vec3(o.world.x.mul(0.8), o.world.y.mul(0.6).sub(time.mul(0.3)), o.world.z.mul(0.8))
  const second = mx_noise_float(mix(deepAt, heatAt, o.vent))
  const deep = fall(0.0, 0.22, abs(second))
  const into = o.facing.clamp(0, 1)
  const core = into.mul(into).mul(o.along.mul(0.6).add(0.4))
  const charge = still(breathe(time.mul(0.21).add(o.organ.mul(TAU))), 0.6)
  const crystal = seam.mul(0.75).add(deep.mul(0.45)).add(core.mul(0.2)).mul(charge.mul(0.65).add(0.35)).add(0.03)
  const heat = unit(second)
  const hot = still(heat.mul(heat), 0.3)
  const throat = smoothstep(0.8, 0.95, o.mask)
  const chimney = mix(seam.mul(hot.mul(1.5).add(0.2)), hot.mul(0.3).add(0.5), throat)
  return o.color.mul(o.mask).mul(mix(crystal, chimney, o.vent)).mul(nightBloomNode)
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
  nodes?: number
  /** 0..1: how much the droplets answer the pulse climbing the vein (a plume's pearls do). */
  chorus?: number
  flare?: N
}

/**
 * A plant's light is a fine vein with brighter nodes, a small pulse climbing it now and then,
 * and droplets that glint with the water's motion.
 */
export function veinGlow(o: VeinInputs): N {
  const drop = smoothstep(1.3, 1.5, o.across)
  // A droplet is brightest at its two points (2) and dimmer round its girth (1.6).
  const point = o.across.sub(1.6).mul(2.5).clamp(0, 1)
  const line = smoothstep(0.93, 0.995, unit(cos(o.across.mul(Math.PI * (o.ribs ?? 1)))))
  const bead = smoothstep(0.8, 0.97, unit(sin(o.u.mul(TAU * (o.nodes ?? 5)).add(o.phase))))
  const s = fract(time.mul(0.09).add(o.plant.mul(0.31)).add(o.phase.mul(0.17))).mul(2.6).sub(0.5)
  const sap = still(front(o.u, s, 0.25), 0)
  const calm = still(breathe(time.mul(0.4).add(o.plant).add(o.phase)), 0.5)
  const vein = line.mul(bead.mul(calm.mul(0.45).add(0.25)).add(sap.mul(1.3)).add(0.1)).mul(o.mask.mul(2.2))
  const glint = unit(sin(o.sway.mul(2).add(o.phase.mul(2.3))))
  const dropLight = o.mask.mul(calm.mul(0.25).add(0.2).add(still(glint.mul(glint), 0.3).mul(0.4)).add(sap.mul(0.9 * (o.chorus ?? 0))))
  const own = o.color.mul(mix(vein, dropLight.mul(point.mul(point).mul(0.7).add(0.3)), drop))
  if (!o.flare) return own.mul(nightBloomNode)
  const stirred = stirredColor(o.color).mul(o.flare).mul(mix(line.mul(0.9).add(0.05), point.mul(0.5).add(0.25), drop)).mul(o.mask.mul(1.5).add(0.12))
  return own.add(stirred).mul(nightBloomNode)
}

// ---------------------------------------------------------------------------------------
// Fish
// ---------------------------------------------------------------------------------------

/**
 * A fish carries a row of photophores along its flank, faint until it is that fish's turn to
 * signal: then they blink a few times. `turn` (radians) is the fish's place in the shoal, so the
 * call passes round it.
 */
export function shoalGlow(color: N, tailward: N, turn: N): N {
  const row = smoothstep(0.75, 0.98, unit(sin(tailward.mul(TAU * 6))))
  const call = smoothstep(0.86, 0.97, unit(sin(time.mul(0.55).add(turn))))
  const blink = unit(sin(time.mul(8).add(turn.mul(3))))
  const light = row.mul(still(call.mul(blink.mul(blink).mul(0.9).add(0.5)), 0.1).add(0.12)).add(0.03)
  return color.mul(light).mul(nightVisNode).mul(nightBloomNode)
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
  // Height plus distance from the axis: a mast is cut level, a spoke or rib across its run, and
  // an inlay circling the axis is left whole. Parallel cuts on the diagonal read as stripes.
  const q = o.pos.y.add(length(o.pos.xz)).div(CONDUIT_SEGMENT)
  const seg = floor(q), f = fract(q)
  const joint = smoothstep(0.012, 0.03, f).mul(fall(0.97, 0.988, f))
  const tick = floor(time.mul(0.45).add(hash1(seg).mul(5)))
  const level = floor(hash1(seg.add(tick.mul(13.7)).add(o.site.mul(31))).mul(3)).mul(0.5)
  const lap = seg.sub(floor(seg.div(48)).mul(48))
  const mark = fall(0.5, 1.5, abs(lap.sub(floor(fract(time.mul(0.09).add(o.site)).mul(48)))))
  const hum = unit(sin(time.mul(0.33).add(o.site.mul(TAU)))).mul(0.12).add(0.88)
  const light = joint.mul(still(level, 0.5).mul(0.3).add(0.45).add(still(mark, 0).mul(0.7))).mul(hum)
  const woken = o.near ? light.add(joint.mul(o.near).mul(0.8)) : light
  return o.color.mul(o.mask).mul(woken).mul(nightBloomNode)
}
