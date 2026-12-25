/**
 * How cave glow worms are drawn (#1003): two small materials, built once under the entry cover,
 * for everything a colony shows.
 *
 * The first is additive. Every instance is one quad, and its kind (gwData.z) says what it is:
 *
 *  0  a light: a pinpoint inside the glare a bright point has in an eye or a lens, which falls away
 *     as the square of the distance from it and never as a disc. It is never drawn smaller than
 *     about a pixel, so a far roof keeps its stars and they do not flicker as the view moves, and
 *     it grows dimmer, not larger, with distance.
 *  1  its silk: a hanging card two hands wide, drawn only up close. The fragment stage draws two
 *     unevenly spaced sets of threads down it, each its own length, beaded with droplets that catch
 *     the larva's own light (strongest just under it) and glint white in a headlamp. Farther off,
 *     where threads are finer than the pixels, it is one fine string of light under the larva, far
 *     fainter than the larva itself.
 *  2  its reflection: the same pinpoint placed where the line of sight to its mirror image meets
 *     still water, weakened as water's own reflectance is (strong at a grazing angle, faint
 *     looking straight down), never as bright as the light itself, drawn out a little along the
 *     line of sight by the ripples, and hidden where a low roof would hide the light from the water.
 *
 * The second is the light a colony throws on its own rock, drawn on the rock's own triangles
 * (plan.ts). It multiplies what is already there instead of adding to it, so the rock keeps its
 * relief and its colour and shows them better, as rock under a light does. It lies on the rock in one
 * layer: soft cards laid over it were cut by nearer rock in straight lines, and burned where a row of
 * them was seen edge on.
 *
 * Nothing here is a texture, and nothing is opaque or has an edge: every shape fades to nothing
 * inside its own quad, and the glow to nothing on its rock (art guide, section 7).
 *
 * The light is steady. Each larva drifts a few per cent on its own slow clock and no more.
 * Disturbed by a lamp or a fast engine, the ones nearest go dim over a few seconds, each at its
 * own moment, and come back over the best part of a minute. They keep a third of their light, so a
 * roof driven under is still a sky. Nothing moves and nothing flees.
 */
import * as THREE from 'three/webgpu'
import {
  Fn, If, abs, attribute, cameraPosition, cameraProjectionMatrix, cross, exp, float, floor, fract, fwidth, max, mix,
  modelWorldMatrix, normalize, positionGeometry, pow, renderGroup, screenSize, sin, smoothstep, sqrt, step, time, uniform,
  uv, varying, vec2, vec3, vec4,
} from 'three/tsl'
import { applyCurve } from '../../../curve'
import type { GlowWormPlanLook } from './plan'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

export const KIND_LIGHT = 0
export const KIND_SILK = 1
export const KIND_MIRROR = 2

/** A look: what the plan is asked for, and what the shader is given. */
export interface GlowWormLook extends GlowWormPlanLook {
  name: string
  /** The one light colour of the animal, linear RGB. */
  color: [number, number, number]
  /**
   * Brightness of the brightest light's core close by, after exposure and before the tone map. The
   * game's is AgX (post.toneMap): 0.2 shows as a mid grey, 1 as four fifths of white, 5 as nearly white.
   */
  gain: number
  /** Glare: how many cores wide the brightest light's quad is, and how strong the glare is beside the core. */
  haloSize: number
  halo: number
  /** Light on the rock: the heart of a cluster is made e to the power of this times as bright. */
  wash: number
  /** Strength of the silk, how far off it is still drawn (m), and the share of the lights with any. */
  silk: number
  silkFar: number
  silkShare: number
  /** How fast the larva's light fails down its threads: a tenth of a metre down it is 1 / (1 + this / 100). */
  silkFall: number
  /** Strength of the reflections in still water. */
  mirror: number
}

/**
 * The three looks put to the owner on #1003. Each is one animal with one colour; they differ in
 * what kind of picture of a glow worm cave they are.
 */
export const GLOW_WORM_LOOKS: Readonly<Record<1 | 2 | 3, GlowWormLook>> = {
  // What the dark-adapted eye sees standing in the cave: a great many tight blue-green points, most
  // of them faint and a few brilliant, in drifts, the rock barely touched.
  1: {
    name: 'Night Sky', color: [0.07, 0.84, 0.8], gain: 9, haloSize: 9, halo: 0.08, wash: 0.25,
    silk: 0.15, silkFar: 5.5, silkShare: 0.5, silkFall: 90, mirror: 0.7, density: 9, drift: 7, cover: 0.55, thread: 0.24,
  },
  // What a long exposure photograph shows: bluer and brighter, more of them, each with its glare,
  // the rock's relief lit by them and a second sky in the water.
  2: {
    name: 'Long Exposure', color: [0.03, 0.55, 1.0], gain: 14, haloSize: 12, halo: 0.12, wash: 0.55,
    silk: 0.12, silkFar: 7, silkShare: 0.5, silkFall: 60, mirror: 0.7, density: 9, drift: 9, cover: 0.62, thread: 0.32,
  },
  // The colony as curtains: tighter gatherings under long beaded silk, lit most of its length,
  // that still shows from across a chamber as a fine string of light under each larva.
  3: {
    name: 'Silk Curtains', color: [0.06, 0.92, 0.64], gain: 10, haloSize: 9, halo: 0.09, wash: 0.6,
    silk: 0.45, silkFar: 26, silkShare: 0.85, silkFall: 9, mirror: 0.7, density: 10, drift: 5, cover: 0.46, thread: 0.8,
  },
}

/** What the materials read each frame. Set by CaveGlowWorms. */
export const glowWormUniforms = {
  color: uniform(new THREE.Vector3(0.07, 0.84, 0.8)).setGroup(renderGroup),
  /** gain, glare size, glare strength, how fast light fails down the silk. */
  light: uniform(new THREE.Vector4(8, 7, 0.07, 90)).setGroup(renderGroup),
  /** silk strength, silk reach (m), mirror strength, lamp glint 0..1. */
  extra: uniform(new THREE.Vector4(1, 5.5, 1, 0)).setGroup(renderGroup),
  /** Light on the rock, per channel (see GlowWormLook.wash). */
  wash: uniform(new THREE.Vector3(0.07, 0.9, 0.86)).setGroup(renderGroup),
  /** Where the vehicle is (world), and how loud, 0..1. */
  disturb: uniform(new THREE.Vector4(0, 0, 0, 0)).setGroup(renderGroup),
  /** The way its lamps point over the ground (x, z), and how bright they are, 0..1. */
  beam: uniform(new THREE.Vector3(1, 0, 0)).setGroup(renderGroup),
  /** One over the camera's exposure: the lights look the same at any hour, as the eye they are seen by adapts. */
  exposure: uniform(1).setGroup(renderGroup),
}

/** Copy a look to the uniforms: no shader is rebuilt. */
export function applyGlowWormLook(look: GlowWormLook, brightness: number): void {
  const u = glowWormUniforms, [r, g, b] = look.color
  u.color.value.set(r, g, b)
  u.light.value.set(look.gain * brightness, look.haloSize, look.halo, look.silkFall)
  u.extra.value.x = look.silk
  u.extra.value.y = look.silkFar
  u.extra.value.z = look.mirror
  const wash = look.wash * Math.min(1.5, brightness) / Math.max(r, g, b)
  u.wash.value.set(r * wash, g * wash, b * wash)
}

/**
 * A glow worm is a light, so nothing may light it. Three runs even a basic material through the scene's
 * lights and multiplies it by their occlusion, and in a cave that holds the share of the sky's light
 * that gets that far in (terminatorNodes.ts, #715): left on, a colony 30 m in shows a tenth of its
 * light, and the light it throws on its rock with it.
 */
function lightItself(material: THREE.MeshBasicNodeMaterial): void {
  material.lights = false
}

/** Radius of a light's core in metres: the lit tail of a larva. */
export const GLOW_WORM_CORE = 0.007
/** Least drawn core: this many pixels, and never less than this share of the distance. */
const MIN_CORE_PIXELS = 1.3
const MIN_CORE_ANGLE = 0.0008
/** How a light fades once it is a point: this power of its true size over its drawn size. */
const POINT_FADE = 1.05
/** Least size of a light's quad, in cores: past this a core is under a two hundredth of its middle. */
const CORE_QUAD = 2.4
/** Width of a silk card (m). */
const SILK_WIDE = 0.22
/** How far toward the eye the light on the rock is drawn, as a share of its distance: past any rounding of the depth. */
const WASH_PULL = 0.004
/** How far a disturbance reaches (m): full within the first, none past the second. */
export const DISTURB_NEAR = 7
export const DISTURB_FAR = 30
/** How far a headlamp's beam dims the roof it falls on (m). */
export const BEAM_NEAR = 10
export const BEAM_FAR = 26
/** The dimmest a disturbed light goes: it never goes out. */
export const DISTURB_FLOOR = 0.35
/** Metres at which a colony fades out of the draw. */
export const GLOW_WORM_REACH = 150

/** How much of its light a larva keeps at disturbance `level` 0..1; `seed` staggers them. */
export function glowWormCalm(level: number, seed: number): number {
  const at = seed * 0.55
  const t = Math.min(1, Math.max(0, (level - at) / 0.4))
  return 1 - (1 - DISTURB_FLOOR) * t * t * (3 - 2 * t)
}

const hash1 = (x: N): N => fract(sin(x).mul(43758.5453))

/** Smooth noise along a thread, 0..1: where its droplets have run together. */
function runs(at: N, id: N): N {
  const along = at.toVar(), n = floor(along).toVar(), f = fract(along).toVar()
  return mix(hash1(n.mul(91.7).add(id)), hash1(n.add(1).mul(91.7).add(id)), f.mul(f).mul(f.mul(-2).add(3)))
}

/** How much of its light a larva at `centre` keeps now: the disturbance, each answering at its own moment. */
function calmNode(centre: N, seed: N): N {
  const u = glowWormUniforms
  // Noise reaches every way from the vehicle. A lamp reaches only what its beam falls on:
  // the roof ahead and low, never the roof straight overhead.
  const from = centre.sub(u.disturb.xyz).toVar()
  const span = from.length().max(1e-3).toVar()
  const around = float(1).sub(smoothstep(DISTURB_NEAR, DISTURB_FAR, span))
  const ahead = normalize(from.xz.add(vec2(1e-5, 0))).dot(u.beam.xy)
  const inBeam = float(1).sub(smoothstep(0.25, 0.6, from.y.div(span)))
    .mul(smoothstep(0.35, 0.85, ahead)).mul(float(1).sub(smoothstep(BEAM_NEAR, BEAM_FAR, span)))
  const level = max(u.disturb.w.mul(around), u.beam.z.mul(inBeam))
  return float(1).sub(smoothstep(seed.mul(0.55), seed.mul(0.55).add(0.4), level).mul(1 - DISTURB_FLOOR))
}

const reachFade = (dist: N): N => float(1).sub(smoothstep(GLOW_WORM_REACH * 0.7, GLOW_WORM_REACH, dist))

/** Quad of a light as bright as `lit` on the screen, in cores: a faint one has no glare to show, and is not paid for. */
const glareSize = (lit: N): N => mix(float(CORE_QUAD), glowWormUniforms.light.y, sqrt(lit.clamp(0, 1)))

export function createGlowWormMaterial(): THREE.MeshBasicNodeMaterial {
  const u = glowWormUniforms
  const aPos = attribute<'vec3'>('gwPos', 'vec3')
  const aNrm = attribute<'vec3'>('gwNrm', 'vec3')
  const aData = attribute<'vec4'>('gwData', 'vec4')
  const seed = aData.x, own = aData.y, kind = aData.z, aux = aData.w
  const corner = positionGeometry.xy
  // The angle one pixel covers, so a light is a steady point at any size of screen.
  const pixelAngle = float(2).div((cameraProjectionMatrix as N).element(1).y.mul(screenSize.y))
  const leastCore = max(pixelAngle.mul(MIN_CORE_PIXELS), float(MIN_CORE_ANGLE))

  // x, y, z: the vertex in the mesh's own space. w: brightness of the whole quad (0 culls it).
  const placed = Fn(() => {
    const out = vec4(aPos, 0).toVar()
    const centre = modelWorldMatrix.mul(vec4(aPos, 1)).xyz.toVar()
    const toEye = cameraPosition.sub(centre).toVar()
    const dist = toEye.length().max(1e-3).toVar()
    If(dist.lessThan(GLOW_WORM_REACH), () => {
      const eyeDir = toEye.div(dist).toVar()
      const least = leastCore.toVar()
      // Steady, with a few per cent of slow drift of its own.
      const drift = sin(time.mul(seed.mul(0.11).add(0.05)).add(seed.mul(40))).mul(0.06).add(0.94)
      const awake = calmNode(centre, seed).mul(drift).mul(reachFade(dist)).toVar()
      const side = normalize(cross(vec3(0, 1, 0), eyeDir).add(vec3(1e-5, 0, 0))).toVar()
      const upward = cross(eyeDir, side).toVar()

      If(kind.lessThan(0.5), () => {
        // A light. Its glare is in the eye, not on the rock, so rock may hide a light but never cut
        // one: it is drawn nearer than its roof, at the size it has where it is, and one that hangs
        // on the far side of a ridge is gone before the ridge's edge crosses it.
        const core = max(float(GLOW_WORM_CORE), dist.mul(least)).min(dist.mul(0.02)).toVar()
        const faces = smoothstep(-0.05, 0.07, aNrm.dot(eyeDir))
        const lit = awake.mul(own).mul(faces).mul(pow(float(GLOW_WORM_CORE).div(core).min(1), POINT_FADE)).toVar()
        // Close by it is lifted less: the camera draws nothing nearer than half a metre.
        const lift = dist.mul(0.02).add(0.45).min(max(dist.sub(1.1), dist.mul(0.1))).toVar()
        const half = core.mul(glareSize(lit)).mul(float(1).sub(lift.div(dist)))
        out.xyz.assign(aPos.add(eyeDir.mul(lift)).add(side.mul(corner.x).add(upward.mul(corner.y)).mul(half.mul(2))))
        out.w.assign(lit)
      }).ElseIf(kind.lessThan(1.5), () => {
        // Its silk: hangs straight down, turned about the vertical to face the eye.
        const near = float(1).sub(smoothstep(u.extra.y.mul(0.55), u.extra.y, dist))
        If(near.mul(u.extra.x).greaterThan(0.002), () => {
          const hang = vec3(0, -1, 0).mul(corner.y.add(0.5).mul(aux))
          out.xyz.assign(aPos.add(eyeDir.mul(0.12)).add(side.mul(corner.x).mul(SILK_WIDE)).add(hang))
          out.w.assign(awake.mul(own.mul(0.6).add(0.4)).mul(near).mul(u.extra.x))
        })
      }).Else(() => {
        // Its reflection, where the sight line to the mirror image meets the water.
        const eyeAbove = cameraPosition.y.sub(aux)
        If(eyeAbove.greaterThan(0.05).and(u.extra.z.greaterThan(0.002)), () => {
          const image = vec3(centre.x, aux.mul(2).sub(centre.y), centre.z).toVar()
          const ray = image.sub(cameraPosition).toVar()
          const path = ray.length().max(1e-3).toVar()
          const hit = cameraPosition.add(ray.mul(eyeAbove.div(cameraPosition.y.sub(image.y)))).toVar()
          const hitDist = hit.sub(cameraPosition).length().max(1e-3).toVar()
          const glance = float(1).sub(eyeAbove.div(hitDist)).clamp(0, 1).toVar()
          // The image is as far off as the whole path, but its quad is drawn on the water, nearer:
          // it is made smaller by that ratio, so it covers the angle the image does.
          const nearer = hitDist.div(path).toVar()
          // Water's own reflectance, with more kept looking down than it really has, so the pool at
          // a driver's feet is not black.
          const g2 = glance.mul(glance)
          const fresnel = g2.mul(g2).mul(glance).mul(0.88).add(0.12)
          // From outside the lowest roof on the way in (aNrm, see plan.ts), a light higher than the
          // mirrored eye sees under it is hidden by that roof, and so is its image.
          const lip = modelWorldMatrix.mul(vec4(aNrm, 1)).xyz.toVar()
          const inward = centre.xz.sub(lip.xz).toVar()
          const deep = inward.length().max(0.1).toVar()
          const before = lip.xz.sub(cameraPosition.xz).dot(inward.div(deep)).max(0).toVar()
          const passes = mix(aux.mul(2).sub(cameraPosition.y), centre.y, before.div(before.add(deep)))
          const open = float(1).sub(smoothstep(lip.y.sub(0.1), lip.y.add(0.5), passes))
          // Ripples: the image wanders a little and is drawn out toward the eye.
          const wander = sin(time.mul(1.1).add(seed.mul(60))).mul(hitDist.mul(0.0035))
          const core = max(float(GLOW_WORM_CORE), path.mul(least)).min(path.mul(0.02)).toVar()
          const local = hit.sub(centre).add(aPos).add(vec3(0, 0.04, 0)).add(side.mul(wander))
          const stretch = glance.mul(1.2).add(1.1).toVar()
          const lit = awake.mul(own).mul(fresnel).mul(open).mul(u.extra.z).mul(pow(float(GLOW_WORM_CORE).div(core).min(1), POINT_FADE)).div(stretch).toVar()
          const half = core.mul(glareSize(lit)).mul(nearer)
          out.xyz.assign(local.add(side.mul(corner.x).add(upward.mul(corner.y).mul(stretch)).mul(half.mul(2))))
          out.w.assign(lit)
        })
      })
    })
    return out
  })().toVar()

  const material = new THREE.MeshBasicNodeMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false,
  })
  material.name = 'cave-glow-worms'
  lightItself(material)
  material.positionNode = placed.xyz

  // kind, brightness, seed, and the length of a silk card in metres.
  const vLit: N = varying(vec4(kind, placed.w, seed, aux), 'vGlowWorm')
  const shaded = Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar()
    const k = vLit.x, lit = vLit.y
    // How much of a quad one pixel covers. Taken here because a derivative may not sit in a branch.
    const pixel = vec2(fwidth(uv().x), fwidth(uv().y)).toVar()
    If(lit.greaterThan(0.0005), () => {
      const tint = vec3(u.color).toVar()
      If(k.greaterThan(0.5).and(k.lessThan(1.5)), () => {
        const long = vLit.w.max(1e-3).toVar()
        // Whole, so every pixel of the card hashes the same number: a blended vertex value differs
        // in its last bit from pixel to pixel, and a hash turns that into noise.
        const who = floor(vLit.z.mul(997).add(0.5)).toVar()
        // The card's first row is at the larva (the vertex stage hangs the rest below it).
        const down = uv().y.toVar()
        const metres = down.mul(long).toVar()
        const px = pixel.x.mul(SILK_WIDE).toVar(), py = pixel.y.mul(long).toVar()
        // The air is never quite still: the free ends stand a few millimetres out of true and stir.
        const ux = uv().x.add(sin(time.mul(0.35).add(who)).mul(metres).mul(metres).mul(0.012 / SILK_WIDE)).toVar()
        const strands = float(0).toVar(), beads = float(0).toVar()
        // Two sets of threads, unevenly spaced: each its own place, length and droplets.
        for (const [cells, salt] of [[9, 0], [7, 31.7]] as const) {
          const wide = SILK_WIDE / cells
          const across = ux.mul(cells).toVar()
          const index = floor(across).toVar()
          const id = index.mul(12.9898).add(who.mul(0.7133)).add(salt).toVar()
          const h1 = hash1(id).toVar(), h2 = hash1(id.mul(1.7).add(3.1)).toVar(), h3 = hash1(id.mul(2.3).add(9.7))
          const d = fract(across).sub(h2.sub(0.5).mul(0.7).add(0.5)).mul(wide).toVar()
          // Longest and closest together in the middle of the snare, ragged at its sides, and each
          // tied to its own bump of the roof, so the threads never start in a row.
          const middle = float(1).sub(abs(index.add(0.5).div(cells).mul(2).sub(1))).max(0).toVar()
          const reach = h1.mul(0.85).add(0.15).mul(sqrt(middle).mul(0.55).add(0.45)).toVar()
          const tied = hash1(id.mul(3.1).add(5.3)).mul(0.055)
          const there = step(float(0.8).sub(middle.mul(0.75)), h3).mul(step(tied, metres))
            .mul(float(1).sub(smoothstep(reach.mul(0.88), reach, down))).toVar()
          // The thread itself, a third of a millimetre wide. Never drawn thinner than a pixel:
          // it is made fainter instead, as everything finer than a pixel is below.
          const w = max(float(0.0003), px.mul(0.75)).toVar()
          strands.addAssign(exp(d.mul(d).div(w.mul(w)).negate()).mul(pow(float(0.0003).div(w), 0.8)).mul(there))
          // Droplets one to two centimetres apart, each its own size and a little out of place.
          const every = h2.mul(50).add(55).toVar()
          const along = metres.mul(every).add(h1.mul(17)).toVar()
          const hb = hash1(floor(along).mul(91.7).add(id)).toVar()
          const dy = fract(along).sub(0.5).sub(hb.sub(0.5).mul(0.6)).div(every)
          const real = hb.mul(hb).mul(0.0016).add(0.0006).toVar()
          const r = max(real, max(px, py).mul(0.75)).toVar()
          const bead = exp(d.mul(d).add(dy.mul(dy)).div(r.mul(r)).negate()).mul(pow(real.div(r), 1.1)).mul(hb.mul(0.7).add(0.45))
          // Where they are finer than the pixels the thread shows their average, so they never
          // turn into a grid of dots: what the droplets above come to along the thread and no more,
          // stronger where bigger ones have run together. Any even or brighter and it is a solid bar.
          const heavy = runs(metres.mul(22).add(h1.mul(29)), id).toVar()
          const run = exp(d.mul(d).div(r.mul(r)).negate()).mul(pow(float(0.0011).div(r).min(1), 1.1))
            .mul(r.mul(every).mul(1.4).min(1)).mul(heavy.mul(heavy).mul(heavy).mul(3.2).add(0.2))
          beads.addAssign(mix(bead, run, smoothstep(0.25, 0.5, py.mul(every))).mul(there))
        }
        // And where whole threads are finer than the pixels, the snare is a string of light a pixel
        // wide straight under the larva, and under some a shorter, fainter one beside it that starts
        // lower. Never a row of equal ones from one height: that draws a comb.
        const strings = float(0).toVar()
        const w3 = max(float(0.0025), px.mul(0.85)).toVar()
        for (const j of [0, 1]) {
          const g1 = hash1(who.mul(0.917).add(j * 7.13)).toVar(), g2 = hash1(who.mul(0.533).add(j * 3.71)).mul(0.6).add(0.4).toVar()
          const dx = ux.sub(0.5).sub(g1.sub(0.5).mul(j ? 0.8 : 0.1)).mul(SILK_WIDE).toVar()
          const top: N = j ? smoothstep(g2.mul(0.15), g2.mul(0.4), down).mul(step(0.55, g2)).mul(0.4) : float(1)
          strings.addAssign(exp(dx.mul(dx).div(w3.mul(w3)).negate()).mul(float(1).sub(smoothstep(g2.mul(0.1), g2, down))).mul(top))
        }
        const x = uv().x.mul(2).sub(1).toVar()
        const sides = float(1).sub(x.mul(x))
        // It too is brighter where droplets have run together, in stretches no finer than the pixels.
        const thick = runs(metres.mul(float(0.25).div(py).min(22)), who).toVar()
        const far = strings.mul(float(0.0025).div(w3)).mul(sides).mul(thick.mul(thick).mul(1.3).add(0.12))
        const finer = smoothstep(0.2, 0.45, px.mul(9 / SILK_WIDE)).toVar()
        const silk = mix(strands.mul(0.45).add(beads), far, finer).toVar()
        // Lit by the larva above it, failing down the thread; white where a headlamp catches it.
        const fall = float(1).div(metres.mul(metres).mul(u.light.w).add(1))
        const glint = u.extra.w.mul(hash1(floor(metres.mul(70)).add(who.mul(0.31))).mul(0.6).add(0.2)).toVar()
        out.xyz.assign(mix(tint, vec3(1), glint.mul(0.7)))
        out.w.assign(silk.mul(fall.mul(u.light.x).mul(0.16).add(glint.mul(0.8))).mul(lit))
      }).Else(() => {
        // A light or its reflection: the core, and the glare round it falling as the square of
        // the distance, brought to nothing before the quad's edge.
        const p = uv().mul(2).sub(1).toVar()
        const r2 = p.dot(p).toVar()
        If(r2.lessThan(1), () => {
          const size = glareSize(lit).toVar()
          const cores2 = r2.mul(size).mul(size).toVar()
          const core = exp(cores2.mul(-1.4)).toVar()
          const edge = float(1).sub(r2).toVar()
          const glare = edge.mul(edge).div(cores2.mul(0.55).add(1)).mul(u.light.z)
          out.xyz.assign(mix(tint, vec3(1), core.mul(0.3)))
          out.w.assign(core.add(glare).mul(lit).mul(u.light.x))
        })
      })
    })
    return out
  })().toVar()
  // Additive: what is added is colour times strength, and the strength follows the exposure.
  material.colorNode = shaded.xyz.mul(shaded.w).mul(u.exposure)
  material.opacityNode = float(1)
  applyCurve(material)
  return material
}

/** The light a colony throws on its rock: multiplies the rock already drawn (see the top). */
export function createGlowWormWashMaterial(): THREE.MeshBasicNodeMaterial {
  const u = glowWormUniforms
  const aGlow = attribute<'float'>('gwGlow', 'float')
  const placed = Fn(() => {
    const at = modelWorldMatrix.mul(vec4(positionGeometry, 1)).xyz.toVar()
    const eye = cameraPosition.sub(at).toVar()
    const dist = eye.length().max(1e-3).toVar()
    // The rock's own triangles, drawn a hair nearer the eye than the rock so that they win over it.
    const on = positionGeometry.add(eye.mul(dist.mul(WASH_PULL).add(0.02).div(dist).min(0.5)))
    return vec4(on as N, aGlow.mul(calmNode(at, float(0.35))).mul(reachFade(dist)))
  })().toVar()
  const material = new THREE.MeshBasicNodeMaterial({
    transparent: true, depthWrite: false, side: THREE.FrontSide, fog: false,
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
    blendSrc: THREE.DstColorFactor, blendDst: THREE.OneFactor,
    blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
  })
  material.name = 'cave-glow-worm-wash'
  lightItself(material)
  material.positionNode = placed.xyz
  const vWash: N = varying(placed.w, 'vGlowWormWash')
  material.colorNode = exp(vec3(u.wash).mul(vWash)).sub(1)
  material.opacityNode = float(1)
  applyCurve(material)
  return material
}

/** A unit quad for the instances to be drawn with. */
export function glowWormQuad(): { position: Float32Array; uv: Float32Array; index: Uint16Array } {
  return {
    position: new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]),
    uv: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
    index: new Uint16Array([0, 1, 2, 0, 2, 3]),
  }
}
