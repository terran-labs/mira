/**
 * How cave glow worms are drawn (#1003): one additive material, built once under the entry cover,
 * for everything a colony shows.
 *
 * Every instance is one quad, and its kind (gwData.z) says what the quad is:
 *
 *  0  a light: a pinpoint with a soft halo, facing the eye. It is never drawn smaller than about
 *     a pixel and a half and its brightness falls as it is spread, so a far roof keeps its stars
 *     without any of them growing.
 *  1  its silk: a hanging card a hand wide, drawn only within a few metres. The fragment stage
 *     rules a handful of threads of unequal length down it, each beaded with droplets that catch
 *     the larva's own light (strongest just under it) and glint white in a headlamp.
 *  2  its reflection: the same pinpoint placed where the line of sight to its mirror image meets
 *     still water, weakened as water's own reflectance is (strong at a grazing angle, faint
 *     looking straight down) and drawn out a little along the line of sight by the ripples.
 *  3  the light a cluster throws on its own rock: a soft pool lying on the roof.
 *
 * Nothing here is a texture, and nothing is opaque or has an edge: every shape fades to nothing
 * inside its own quad (art guide, section 7).
 *
 * The light is steady. Each larva drifts a few per cent on its own slow clock and no more.
 * Disturbed by a lamp or a passing engine, the ones nearest go dim over a few seconds, each at
 * its own moment, and come back over the best part of a minute. Nothing moves and nothing flees.
 */
import * as THREE from 'three/webgpu'
import {
  Fn, If, abs, attribute, cameraPosition, cross, exp, float, floor, fract, fwidth, max, mix, modelWorldMatrix, normalize,
  positionGeometry, renderGroup, sin, smoothstep, time, uniform, uv, varying, vec2, vec3, vec4,
} from 'three/tsl'
import { applyCurve } from '../../../curve'
import type { GlowWormPlanLook } from './plan'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

export const KIND_LIGHT = 0
export const KIND_SILK = 1
export const KIND_MIRROR = 2
export const KIND_WASH = 3

/** A look: what the plan is asked for, and what the shader is given. */
export interface GlowWormLook extends GlowWormPlanLook {
  name: string
  /** The one light colour of the animal, linear RGB. */
  color: [number, number, number]
  /** Brightness of a light's core, in scene units before the exposure. */
  gain: number
  /** Halo: how many cores wide the quad is, and how strong the halo is beside the core. */
  haloSize: number
  halo: number
  /** Strength of the pools of light on the rock. */
  wash: number
  /** Strength of the silk, and how far off it is still drawn (m). */
  silk: number
  silkFar: number
  /** Strength of the reflections in still water. */
  mirror: number
}

/**
 * The three looks put to the owner on #1003. Each is one animal with one colour; they differ in
 * what kind of picture of a glow worm cave they are.
 */
export const GLOW_WORM_LOOKS: Readonly<Record<1 | 2 | 3, GlowWormLook>> = {
  // What the dark-adapted eye sees standing in the cave: thousands of faint, tight, pale
  // blue-green points in drifts, the rock barely touched.
  1: {
    name: 'Night Sky', color: [0.36, 0.95, 0.84], gain: 7, haloSize: 6, halo: 0.1, wash: 0.05,
    silk: 0.7, silkFar: 9, mirror: 0.8, density: 5.5, drift: 7, cover: 0.5, thread: 0.22,
  },
  // What a long exposure photograph shows: bluer, brighter, each point blooming, the rock and
  // the water washed with their light.
  2: {
    name: 'Long Exposure', color: [0.14, 0.78, 1.0], gain: 15, haloSize: 10, halo: 0.24, wash: 0.17,
    silk: 1.0, silkFar: 11, mirror: 1.3, density: 7.5, drift: 9, cover: 0.62, thread: 0.3,
  },
  // The colony as curtains: fewer, tighter gatherings, greener, with long beaded silk that reads
  // from across a chamber.
  3: {
    name: 'Silk Curtains', color: [0.4, 1.0, 0.6], gain: 9, haloSize: 7, halo: 0.15, wash: 0.1,
    silk: 1.9, silkFar: 22, mirror: 1.0, density: 6.5, drift: 4, cover: 0.3, thread: 0.6,
  },
}

/** What the material reads each frame. Set by CaveGlowWorms. */
export const glowWormUniforms = {
  color: uniform(new THREE.Vector3(0.36, 0.95, 0.84)).setGroup(renderGroup),
  /** gain, halo size, halo strength, wash. */
  light: uniform(new THREE.Vector4(7, 6, 0.1, 0.05)).setGroup(renderGroup),
  /** silk strength, silk reach (m), mirror strength, lamp glint 0..1. */
  extra: uniform(new THREE.Vector4(0.7, 9, 0.8, 0)).setGroup(renderGroup),
  /** Where the vehicle is (world), and how loud, 0..1. */
  disturb: uniform(new THREE.Vector4(0, 0, 0, 0)).setGroup(renderGroup),
  /** The way its lamps point over the ground (x, z), and how bright they are, 0..1. */
  beam: uniform(new THREE.Vector3(1, 0, 0)).setGroup(renderGroup),
  /** Keeps the lights from burning out as the camera's exposure rises in the dark. */
  exposure: uniform(1).setGroup(renderGroup),
}

/** Copy a look to the uniforms: no shader is rebuilt. */
export function applyGlowWormLook(look: GlowWormLook, brightness: number): void {
  const u = glowWormUniforms
  u.color.value.set(look.color[0], look.color[1], look.color[2])
  u.light.value.set(look.gain * brightness, look.haloSize, look.halo, look.wash)
  u.extra.value.x = look.silk
  u.extra.value.y = look.silkFar
  u.extra.value.z = look.mirror
}

/** Radius of a light's core in metres: the lit tail of a larva. */
export const GLOW_WORM_CORE = 0.011
/** Least drawn core, as a share of the distance: about a pixel and a half at 1080 lines. */
export const GLOW_WORM_MIN_ANGLE = 0.0013
/** How far a disturbance reaches (m): full within the first, none past the second. */
export const DISTURB_NEAR = 7
export const DISTURB_FAR = 30
/** How far a headlamp's beam dims the roof it falls on (m). */
export const BEAM_NEAR = 10
export const BEAM_FAR = 26
/** The dimmest a disturbed light goes: it never goes out. */
export const DISTURB_FLOOR = 0.14
/** Metres at which a colony fades out of the draw. */
export const GLOW_WORM_REACH = 150

/** How much of its light a larva keeps at disturbance `level` 0..1; `seed` staggers them. */
export function glowWormCalm(level: number, seed: number): number {
  const at = seed * 0.55
  const t = Math.min(1, Math.max(0, (level - at) / 0.4))
  return 1 - (1 - DISTURB_FLOOR) * t * t * (3 - 2 * t)
}

export function createGlowWormMaterial(): THREE.MeshBasicNodeMaterial {
  const u = glowWormUniforms
  const aPos = attribute<'vec3'>('gwPos', 'vec3')
  const aNrm = attribute<'vec3'>('gwNrm', 'vec3')
  const aData = attribute<'vec4'>('gwData', 'vec4')
  const seed = aData.x, own = aData.y, kind = aData.z, aux = aData.w
  const corner = positionGeometry.xy

  // x, y, z: the vertex in the mesh's own space. w: brightness of the whole quad (0 culls it).
  const placed = Fn(() => {
    const out = vec4(aPos, 0).toVar()
    const centre = modelWorldMatrix.mul(vec4(aPos, 1)).xyz.toVar()
    const toEye = cameraPosition.sub(centre).toVar()
    const dist = toEye.length().max(1e-3).toVar()
    If(dist.lessThan(GLOW_WORM_REACH), () => {
      const eyeDir = toEye.div(dist).toVar()
      const far = float(1).sub(smoothstep(GLOW_WORM_REACH * 0.7, GLOW_WORM_REACH, dist))
      // Calm: each larva answers the disturbance at its own moment.
      // Noise reaches every way from the vehicle. A lamp reaches only what its beam falls on:
      // the roof ahead and low, never the roof straight overhead.
      const from = centre.sub(u.disturb.xyz).toVar()
      const span = from.length().max(1e-3).toVar()
      const around = float(1).sub(smoothstep(DISTURB_NEAR, DISTURB_FAR, span))
      const ahead = normalize(from.xz.add(vec2(1e-5, 0))).dot(u.beam.xy)
      const inBeam = float(1).sub(smoothstep(0.25, 0.6, from.y.div(span)))
        .mul(smoothstep(0.35, 0.85, ahead)).mul(float(1).sub(smoothstep(BEAM_NEAR, BEAM_FAR, span)))
      const level = max(u.disturb.w.mul(around), u.beam.z.mul(inBeam))
      const calm = float(1).sub(smoothstep(seed.mul(0.55), seed.mul(0.55).add(0.4), level).mul(1 - DISTURB_FLOOR))
      // Steady, with a few per cent of slow drift of its own.
      const drift = sin(time.mul(seed.mul(0.11).add(0.05)).add(seed.mul(40))).mul(0.06).add(0.94)
      const alive = own.mul(calm).mul(drift).mul(far).toVar()
      const side = normalize(cross(vec3(0, 1, 0), eyeDir).add(vec3(1e-5, 0, 0))).toVar()
      const upward = cross(eyeDir, side).toVar()

      If(kind.lessThan(0.5), () => {
        // A light. Lifted toward the eye so the meshed rock, which is a little off the rock
        // field it was planned on, never swallows it.
        const core = max(float(GLOW_WORM_CORE), dist.mul(GLOW_WORM_MIN_ANGLE)).min(dist.mul(0.02)).toVar()
        const spread = float(GLOW_WORM_CORE).div(core).toVar()
        const half = core.mul(u.light.y)
        const lift = eyeDir.mul(dist.mul(0.012).add(0.22).min(dist.mul(0.5)))
        out.xyz.assign(aPos.add(lift).add(side.mul(corner.x).add(upward.mul(corner.y)).mul(half.mul(2))))
        out.w.assign(alive.mul(max(spread.mul(spread), spread.mul(0.45))))
      }).ElseIf(kind.lessThan(1.5), () => {
        // Its silk: hangs straight down, turned about the vertical to face the eye.
        const near = float(1).sub(smoothstep(u.extra.y.mul(0.55), u.extra.y, dist))
        If(near.mul(u.extra.x).greaterThan(0.002), () => {
          const lift = eyeDir.mul(0.12)
          const hang = vec3(0, -1, 0).mul(corner.y.add(0.5).mul(aux))
          out.xyz.assign(aPos.add(lift).add(side.mul(corner.x).mul(0.17)).add(hang))
          out.w.assign(alive.mul(near).mul(u.extra.x))
        })
      }).ElseIf(kind.lessThan(2.5), () => {
        // Its reflection, where the sight line to the mirror image meets the water.
        const eyeAbove = cameraPosition.y.sub(aux)
        If(eyeAbove.greaterThan(0.05).and(u.extra.z.greaterThan(0.002)), () => {
          const image = vec3(centre.x, aux.mul(2).sub(centre.y), centre.z).toVar()
          const ray = image.sub(cameraPosition).toVar()
          const path = ray.length().max(1e-3).toVar()
          const hit = cameraPosition.add(ray.mul(eyeAbove.div(cameraPosition.y.sub(image.y)))).toVar()
          const hitDist = hit.sub(cameraPosition).length().max(1e-3).toVar()
          const glance = float(1).sub(eyeAbove.div(hitDist)).clamp(0, 1)
          // The image is as far off as the whole path, but its quad is drawn on the water, nearer:
          // it is made smaller by that ratio, so it covers the angle the image does.
          const nearer = hitDist.div(path).toVar()
          const fresnel = glance.mul(glance).mul(glance).mul(0.82).add(0.18)
          // Ripples: the image wanders a little and is drawn out toward the eye.
          const wander = sin(time.mul(1.1).add(seed.mul(60))).mul(hitDist.mul(0.0035))
          const core = max(float(GLOW_WORM_CORE), path.mul(GLOW_WORM_MIN_ANGLE)).min(path.mul(0.02)).toVar()
          const spread = float(GLOW_WORM_CORE).div(core).toVar()
          const half = core.mul(u.light.y).mul(nearer)
          const local = hit.sub(centre).add(aPos).add(vec3(0, 0.04, 0)).add(side.mul(wander))
          const stretch = glance.mul(1.2).add(1.1)
          out.xyz.assign(local.add(side.mul(corner.x).add(upward.mul(corner.y).mul(stretch)).mul(half.mul(2))))
          out.w.assign(alive.mul(fresnel).mul(u.extra.z).mul(max(spread.mul(spread), spread.mul(0.45))).div(stretch))
        })
      }).Else(() => {
        // The pool of light on the rock: lies on the roof, a hand's width off it.
        const t1 = normalize(cross(aNrm, vec3(1, 0, 0)).add(vec3(0, 0, 1e-5))).toVar()
        const t2 = cross(aNrm, t1)
        out.xyz.assign(aPos.add(aNrm.mul(0.1)).add(t1.mul(corner.x).add(t2.mul(corner.y)).mul(aux)))
        out.w.assign(alive.mul(u.light.w))
      })
    })
    return out
  })().toVar()

  const material = new THREE.MeshBasicNodeMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false,
  })
  material.name = 'cave-glow-worms'
  material.positionNode = placed.xyz

  const vLit: N = varying(vec4(kind, placed.w, seed, aux), 'vGlowWorm')
  const shaded = Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar()
    const k = vLit.x, lit = vLit.y
    // How much of a quad one pixel covers. Taken here because a derivative may not sit in a branch.
    const pixel = fwidth(uv().y).toVar()
    If(lit.greaterThan(0.0005), () => {
      const p = uv().mul(2).sub(1).toVar()
      const r2 = p.dot(p).toVar()
      const tint = vec3(u.color).toVar()
      If(k.lessThan(0.5).or(k.greaterThan(1.5).and(k.lessThan(2.5))), () => {
        // A light or its reflection: a core one part in `halo size` of the quad, white at its
        // heart, inside a halo that is gone before the quad's edge.
        If(r2.lessThan(1), () => {
          const size = u.light.y
          const core = exp(r2.mul(size).mul(size).mul(-1.4))
          const edge = float(1).sub(r2).toVar()
          const halo = edge.mul(edge).mul(edge).mul(u.light.z)
          out.xyz.assign(mix(tint, vec3(1), core.mul(0.45)))
          out.w.assign(core.add(halo).mul(lit).mul(u.light.x))
        })
      }).ElseIf(k.lessThan(1.5), () => {
        // Silk: seven threads across the card, each its own length, beaded every centimetre or so.
        const across = uv().x.mul(7).toVar()
        const index = floor(across).toVar()
        const h1 = fract(sin(index.mul(12.99).add(vLit.z.mul(78.2))).mul(43758.5)).toVar()
        const h2 = fract(sin(index.mul(39.35).add(vLit.z.mul(11.1))).mul(24634.6)).toVar()
        // The card's first row is at the larva (the vertex stage hangs the rest below it).
        const down = uv().y.toVar()
        const reach = h1.mul(0.75).add(0.25)
        If(down.lessThan(reach), () => {
          const off = abs(fract(across).sub(0.5).add(h2.sub(0.5).mul(0.6))).toVar()
          const metres = down.mul(vLit.w)
          const thread = float(1).sub(smoothstep(0.0, 0.07, off))
          // Droplets a centimetre or two apart, each thread at its own spacing and each droplet its
          // own size. Where they are finer than a pixel the thread shows their average instead, so
          // they never alias into a grid of dots.
          const along = metres.mul(h2.mul(45).add(50)).add(h1.mul(17)).toVar()
          const drop = fract(sin(floor(along).mul(91.7).add(index.mul(7.3)).add(vLit.z.mul(53.1))).mul(15731.7))
          const beads = float(1).sub(smoothstep(0.0, 0.2, off)).mul(float(1).sub(smoothstep(0.08, 0.36, abs(fract(along).sub(0.5))))).mul(drop.mul(0.8).add(0.2))
          const finer = smoothstep(0.25, 0.7, pixel.mul(vLit.w).mul(h2.mul(45).add(50)))
          const bead = mix(beads, thread.mul(0.25), finer).toVar()
          // Lit by the larva above it: strong for the first hand's width, then failing.
          const fall = float(1).div(metres.mul(metres).mul(380).add(1))
          const tip = float(1).sub(smoothstep(reach.mul(0.82), reach, down))
          const glint = bead.mul(u.extra.w).mul(fract(h1.mul(17).add(metres.mul(31))).mul(0.6).add(0.2))
          out.xyz.assign(mix(tint, vec3(1), glint.clamp(0, 1)))
          out.w.assign(thread.mul(0.25).add(bead).mul(fall.mul(u.light.x).mul(0.16).add(glint.mul(1.6))).mul(tip).mul(lit))
        })
      }).Else(() => {
        If(r2.lessThan(1), () => {
          const edge = float(1).sub(r2)
          out.xyz.assign(tint)
          out.w.assign(edge.mul(edge).mul(lit).mul(u.light.x).mul(0.12))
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

/** A unit quad for the instances to be drawn with. */
export function glowWormQuad(): { position: Float32Array; uv: Float32Array; index: Uint16Array } {
  return {
    position: new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]),
    uv: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
    index: new Uint16Array([0, 1, 2, 0, 2, 3]),
  }
}
