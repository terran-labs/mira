import type { Node, Texture } from 'three/webgpu'
import { Color, FrontSide, MeshBasicNodeMaterial, Vector2, Vector3, Vector4 } from 'three/webgpu'
import {
  Fn, If, attribute, cameraPosition, exp, float, floor, fract, length, max, mix, modelWorldMatrix, positionGeometry, positionLocal, positionWorld, renderGroup, sin,
  smoothstep, texture, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl'
import { NO_BED } from '../world/water/bed'
import { fireNoise, fireRamp } from '../vehicles/effects/sprites'
import { clipmapNodes } from '../world/water/clipmap'
import type { WaveSource } from '../world/water/surface'
import * as p from './params'
import { qualityLevel } from '../core/quality'
import { lavaFarTexture } from '../../shared/previewParams'

/** Smooth value noise keeps both backends on ordinary arithmetic and interpolation. */
const hash = (v: Node<'vec2'>) => fract(sin(v.dot(vec2(127.1, 311.7))).mul(43758.5453))
const noise = (v: Node<'vec2'>) => {
  const i = floor(v), f = fract(v), u = f.mul(f).mul(float(3).sub(f.mul(2)))
  return mix(mix(hash(i), hash(i.add(vec2(1, 0))), u.x), mix(hash(i.add(vec2(0, 1))), hash(i.add(vec2(1, 1))), u.x), u.y)
}

/** Maximum simultaneous vehicle-lava contact collars driven in shader uniforms (WebGPU + WebGL 2 safe). */
export const LAVA_CONTACTS = 8
export interface LavaContact { x: number; y: number; z: number; radius: number }

let currentContacts: LavaContact[] = []
/** Every lava surface's `setContacts`, so vehicle effects update them all together. */
const sinkers = new Set<(list: readonly LavaContact[]) => void>()

/** Update the active list of vehicles intersecting lava (up to LAVA_CONTACTS nearest). */
export function setLavaContacts(list: readonly LavaContact[]): void {
  currentContacts = list.slice(0, LAVA_CONTACTS).map((c) => ({ ...c }))
  for (const set of sinkers) set(currentContacts)
}

/** Read current vehicle-lava contact collars for ambient intersection flames. */
export function getLavaContacts(): readonly LavaContact[] {
  return currentContacts
}

/** Compatibility helper setting slot 0 or clearing all contacts when null. */
export function setLavaSunk(at: { x: number; y: number; z: number } | null, radius = 3.2): void {
  setLavaContacts(at ? [{ x: at.x, y: at.y, z: at.z, radius }] : [])
}

/** Swell components a lava surface carries (the liquid-feel lava field has four). */
const SWELL = 4

export interface LavaOptions {
  /** A ribbon whose uv is (across, along) in metres: the pattern flows along it. */
  river?: boolean
  /** Glow where the lava meets land, from the bed height texture (`setBed`). */
  shoreline?: boolean
  /** A surface to the horizon: the crack pattern fades into its average glow far away. */
  far?: boolean
  /** Drawn on the clipmap (clipmap.ts) at the sea level, not on its own mesh. */
  clipmap?: boolean
  /**
   * A river whose ribbon carries the `confluence` attribute (falls.ts confluenceLine): where it
   * lies in a lake or pool it is drawn exactly as that still lava is, and over the run beside it
   * the two patterns cross-fade (issue 289).
   */
  confluence?: boolean
}

/**
 * Lava, alive. Unlit HDR colour, so it glows without lights and whatever the sun does.
 *
 *  - Open melt, creeping. Its temperature varies in broad slow regions folded by two nested
 *    eddies, so the surface reads as thick liquid fire: dull red where it has cooled, the molten
 *    colour in the body, yellow white in the hottest threads and upwellings (issue 211: the
 *    earlier surface was mostly black crust with cracks, sliding too fast).
 *  - Dark skin in sparse, soft-edged rafts (lava.crust says how readily it forms), drawn out
 *    along the flow, with bright seams running through it.
 *  - Bubbles: here and there a dome of brighter melt swells over several seconds, then bursts in
 *    a ring of light.
 *  - The shore, from the same bed height texture the water uses (src/world/water/bed.ts): the
 *    shallows cool and skin over, and a broken thread of fresh melt laps at the contact.
 *  - Three looks (params.ts SURFACE_LOOKS, lava.surfaceLook), each a row of uniforms.
 *  - A slow, heavy swell from the shared wave field (`setWaveSource`).
 *  - Translucent round a vehicle sinking into it (`setSunk`), so it glows through the top layer.
 *
 * Pattern coordinates are world metres (`positionWorld.xz`), or for a river its own
 * across-and-along uv so the crust runs downstream. A river with `confluence` is both: its own
 * pattern along its free length, the still lava's world pattern where it lies in a lake or pool,
 * and a cross-fade of the two colours between. Each pattern is only evaluated where it shows, so
 * the free river costs what it did. Mixing the coordinates instead would shear the pattern: the
 * two differ by the river's whole length, and the difference grows with the clock.
 */
export function createLavaMaterial(options: LavaOptions | boolean = {}, legacyShoreline = false, legacyFar = false) {
  const o: LavaOptions = typeof options === 'boolean' ? { river: options, shoreline: legacyShoreline, far: legacyFar } : options
  const river = !!o.river
  const clock = uniform(0), speed = uniform(0), scale = uniform(0), crust = uniform(0), glow = uniform(0)
  // 0..1: turns the glow down when the camera's exposure is turned up at night, so lava stays
  // orange instead of burning out to white, and drops cooled crust emission much further.
  const dim = uniform(1), crustDim = uniform(1), crustGlowU = uniform(0.35), fissureGap = uniform(1.6)
  /** The surface look (params.ts SURFACE_LOOKS), one uniform per number: a change builds nothing. */
  const lookKeys = ['flow', 'swirl', 'stretch', 'warmth', 'contrast', 'veins', 'veinWidth', 'cells', 'skin', 'skinDark', 'skinAtSinks', 'lap', 'margin', 'far'] as const
  const lookUniform = (value: number) => uniform(value)
  const look = Object.fromEntries(lookKeys.map((k) => [k, lookUniform(p.surfaceLook()[k])])) as Record<typeof lookKeys[number], ReturnType<typeof lookUniform>>
  /** The distant sea's pattern (lava.farTexture): 0 flat glow, 1 rifts, 2 convection, 3 veins; its size and strength. */
  const macroStyle = uniform(0), macroScale = uniform(1), macroContrast = uniform(1)
  /** 1 at Medium quality and up: the domain warp and the bubbles. */
  const detail = uniform(1)
  const direction = uniform(new Vector2()), molten = uniform(new Color()), altitude = uniform(0)
  /** The flow direction still lava creeps in, in world metres: what a river settles into. */
  const stillDirection = uniform(new Vector2())
  const bedMap = texture(NO_BED)
  /** (1 / tile size, half a texel, height the texture is relative to). */
  const bedFrame = uniform(new Vector3(1 / 2048, 0, 0))
  const bedAt = (xz: Node<'vec2'>, vertex = false) => {
    const s = bedMap.sample(xz.mul(bedFrame.x).add(bedFrame.y.add(0.5)))
    return (vertex ? s.level(float(0)) : s).r.add(bedFrame.z)
  }
  /** Active vehicles intersecting lava: (x, surfaceY, z, radius); radius 0 when unused. */
  const contacts = Array.from({ length: LAVA_CONTACTS }, () => uniform(new Vector4(0, -1e6, 0, 0)))
  const hasContacts = uniform(0)
  const contactGlow = uniform(1)
  // Swell: (kx, kz, phase, amplitude) per component and the shoaling numbers.
  const swell = Array.from({ length: SWELL }, () => uniform(new Vector4()))
  const shoalDepth = uniform(1.6), shoalFloor = uniform(0.35), shoalLip = uniform(0.3)
  let source: WaveSource | null = null
  const shoal = (d: Node<'float'>) => smoothstep(0, shoalLip, d).mul(shoalFloor.add(float(1).sub(shoalFloor).mul(smoothstep(0, shoalDepth, d))))
  const swellAt = (w: Node<'vec2'>, cell: Node<'float'>) => {
    let h: Node<'float'> = float(0)
    for (const u of swell) {
      const lengthOf = float(Math.PI * 2).div(vec2(u.x, u.y).length().max(1e-4))
      h = h.add(u.w.mul(smoothstep(cell.mul(3), cell.mul(5), lengthOf)).mul(sin(u.x.mul(w.x).add(u.y.mul(w.y)).add(u.z))))
    }
    return h
  }

  // Front side only: from above, a back face is the lava sea curving away past the horizon,
  // and no camera is ever under lava (ChaseCamera clamps every mode above it).
  const material = new MeshBasicNodeMaterial({ side: FrontSide })
  if (o.clipmap) {
    const grid = clipmapNodes()
    const w = grid.world
    material.positionNode = vec3(grid.local.x, swellAt(w, grid.fadeCell).mul(shoal(altitude.sub(bedAt(w, true)))), grid.local.y)
  } else {
    const spacing = uniform(3).onObjectUpdate(({ object }) => (object?.userData as { spacing?: number } | undefined)?.spacing ?? 3)
    const w = modelWorldMatrix.mul(vec4(positionGeometry, 1)).xz
    material.positionNode = positionLocal.add(vec3(0, swellAt(w, spacing).mul(shoal(positionGeometry.y.sub(bedAt(w, true)))), 0))
  }

  // Shared by every pattern drawn on this surface: the distance, bubbles, the vehicle collars
  // and the depth of lava over the bed. In world metres, so a river and the pool it enters have
  // the same ones.
  const distance = positionWorld.sub(cameraPosition).length()
  const farFade = o.far ? smoothstep(250, 1400, distance) : float(0)

  // Bubbles (Medium and up), in world metres: one possible bubble per 6 m cell, about a third of cells active.
  const cellSize = 6
  const bubbles = Fn(() => {
    const out = vec2(0, 0).toVar()
    If(detail.greaterThan(0.5).and(distance.lessThan(380)), () => {
      const g = positionWorld.xz.div(cellSize)
      const id = floor(g)
      const h2 = hash(id.add(17.1))
      If(h2.greaterThan(0.62), () => {
        const f = fract(g)
        const h1 = hash(id)
        const period = h1.mul(6).add(4)
        const phase = fract(clock.div(period).add(h1.mul(3.7)))
        const centre = vec2(hash(id.add(3.3)).mul(0.5).add(0.25), hash(id.add(9.1)).mul(0.5).add(0.25))
        const r = length(f.sub(centre)).mul(cellSize).mul(noise(f.mul(5).add(id)).mul(0.35).add(0.83))
        const radius = smoothstep(0, 0.85, phase).mul(1.25).add(0.2)
        const swelling = float(1).sub(smoothstep(0.86, 0.88, phase))
        const dome = float(1).sub(smoothstep(radius.mul(0.1), radius, r)).mul(swelling)
        const rimDark = smoothstep(radius.mul(0.7), radius, r).mul(float(1).sub(smoothstep(radius, radius.mul(1.25), r))).mul(swelling)
        const burstT = smoothstep(0.88, 1, phase)
        const ring = float(1).sub(smoothstep(0, 0.35, r.sub(radius.add(burstT.mul(2.5))).abs())).mul(float(1).sub(burstT)).mul(float(1).sub(swelling))
        const active = smoothstep(0.62, 0.66, h2)
        // Soft and uneven: a swelling of brighter melt and a broken ripple, never a disc or a drawn ring.
        const bubbleNow = active.mul(max(dome.mul(0.6), ring.mul(0.3).mul(noise(f.mul(9).add(id.mul(1.7))))))
        out.assign(vec2(bubbleNow, rimDark.mul(active)))
      })
    })
    return out
  })()
  const bubble = bubbles.x
  const rimDarkNow = bubbles.y

  // Where a vehicle sits in the lava its weight breaks the crust: a ring of open melt round the
  // hull, ragged at its outer edge and shot through with brighter veins that crawl. It was one
  // smooth disc four metres across, white to its edge, which read as a spotlight on the lava
  // (issue 160); the fire itself is the vehicle's own particles (vehicles/effects lavaFire).
  // (Its pulse runs in world metres on a confluence river, so it is the pool's own there.)
  const pulseAt = river && !o.confluence ? uv() : positionWorld.xz
  const hullGlow = Fn(() => {
    const hRim = float(0).toVar(), hCore = float(0).toVar()
    If(hasContacts.greaterThan(0.5), () => {
      const pulse = sin(clock.mul(3.4).add(pulseAt.x.mul(0.85)).add(pulseAt.y.mul(0.72))).mul(0.14).add(1.0)
      const broken = noise(positionWorld.xz.mul(1.6).add(clock.mul(0.22))).mul(0.6).add(noise(positionWorld.xz.mul(4.1).sub(clock.mul(0.35))).mul(0.4))
      const veins = smoothstep(0.42, 0.7, broken)
      for (const c of contacts) {
        If(c.w.greaterThan(0), () => {
          const dXZ = positionWorld.xz.sub(c.xz).length()
          const inY = float(1).sub(smoothstep(0.5, 3.5, positionWorld.y.sub(c.y).abs()))
          const safeR = max(c.w, float(0.25))
          const ragged = max(float(0), dXZ.add(broken.sub(0.5).mul(safeR).mul(0.55)))
          const collar = smoothstep(safeR.mul(0.3), safeR.mul(0.75), dXZ).mul(float(1).sub(smoothstep(safeR.mul(0.85), safeR.mul(1.45), ragged)))
          const pool = float(1).sub(smoothstep(float(0), safeR.mul(0.8), dXZ)).mul(0.4)
          const strength = collar.mul(veins.mul(0.7).add(0.28)).max(pool).mul(inY).mul(pulse).mul(contactGlow)
          hRim.assign(hRim.max(strength))
          hCore.assign(hCore.max(collar.mul(veins).mul(inY).mul(contactGlow).mul(0.5)))
        })
      }
    })
    return vec2(hRim, hCore)
  })()
  const hullRim = hullGlow.x
  const hullCore = hullGlow.y

  // Lava over the bed here, for the shore (one read of the bed texture; explicit mip 0 when
  // evaluated inside the near-distance guard so WebGPU uniformity stays intact).
  const shoreDepthNode = o.shoreline ? (o.clipmap ? altitude : positionWorld.y).sub(bedAt(positionWorld.xz, !!o.far)) : null

  /**
   * The surface's colour for one pattern: `metres` are its coordinates and `direction` the way it
   * creeps in them. Everything it builds is its own, so two patterns can each sit in a branch.
   */
  const shade = (metres: Node<'vec2'>, direction: Node<'vec2'>, shoreDepth: Node<'float'> | null, bubble: Node<'float'>, hullRim: Node<'float'>, hullCore: Node<'float'>): Node<'vec3'> => {
    // Pattern space. The flow frame draws the pattern out along the flow (`stretch`), which is what
    // makes skin rafts and veins read as carried by a thick liquid instead of scattered on it.
    const across = vec2(direction.y.negate(), direction.x)
    const flowFrame = across.mul(metres.dot(across)).add(direction.mul(metres.dot(direction).div(max(float(1), look.stretch))))
    const coordinates = flowFrame.mul(scale.div(max(float(0.25), fissureGap)))
    const offset = direction.mul(clock).mul(speed).mul(look.flow)
    // Two slow eddies, one inside the other, bend the pattern as it creeps: the folded, ropy look of
    // thick lava. Medium and up only, and skipped past the far fade where the sea settles to average glow.
    const warp = Fn(() => {
      const w = vec2(0, 0).toVar()
      If(detail.greaterThan(0.5).and(farFade.lessThan(0.99)), () => {
        const slow = vec2(noise(coordinates.mul(0.3).add(clock.mul(0.011))), noise(coordinates.mul(0.3).add(vec2(5.2, 1.3)).sub(clock.mul(0.011)))).sub(0.5)
        const inner = coordinates.add(slow.mul(look.swirl))
        w.assign(slow.mul(look.swirl).add(vec2(noise(inner.mul(0.85).sub(clock.mul(0.017))), noise(inner.mul(0.85).add(vec2(3.1, 8.4)).add(clock.mul(0.014)))).sub(0.5).mul(look.swirl.mul(0.45))))
      })
      return w
    })()
    const q = coordinates.add(warp).sub(offset)
    const a = noise(q), b = noise(q.mul(2.17).add(offset.mul(0.43)))
    // A third, finer layer so the surface still has detail when a vehicle is sitting in it.
    const c = noise(q.mul(6.3).sub(offset.mul(1.7)))
    const field = a.mul(0.6).add(b.mul(0.26)).add(c.mul(0.14))
    // Temperature of the open melt: broad slow regions, hot where fresh lava wells up, with the
    // finer field riding on them so no patch is one flat colour.
    const broad = noise(q.mul(0.42).add(vec2(7.3, -4.1)))
    const upwelling = smoothstep(0.3, 0.78, broad)
    // Ropes: fine folds lying across the flow, the wrinkled skin of lava pushed from behind.
    const ropes = noise(vec2(q.dot(across).mul(1.3), q.dot(direction).mul(5.5)).add(vec2(b, a).mul(2.2)))
    // Bright threads along the seams where sheets of the flow meet; they come and go with `broad`.
    const gap = field.sub(0.5).abs()
    const seams = float(1).sub(smoothstep(float(0), look.veinWidth, gap)).mul(mix(float(0.3), float(1), smoothstep(0.25, 0.7, noise(q.mul(0.9).add(vec2(-2.7, 6.1))))))
    // Dark skin, in sparse rafts with soft edges: over cool melt, or gathered where cells sink.
    const raft = mix(noise(q.mul(0.75).add(vec2(11.9, 3.3))).mul(0.62).add(b.mul(0.38)), float(1).sub(broad).mul(0.7).add(b.mul(0.3)), look.skinAtSinks)
    const skinLevel = crust.mul(look.skin)

    // The shore. Lava cools where it runs thin over the bank: the shallows darken and skin over,
    // their seams still glowing, and right at the contact a thread of fresh melt laps in and out.
    // The thread is broken along the shore by noise, so no pool wears an even bright ring.
    let rim: Node<'float'> = float(0), margin: Node<'float'> = float(0)
    if (shoreDepth) {
      const depth = shoreDepth
      // Guard all 4 shoreline noises behind the shallow shore band (-0.4..3.7 m) so deep lava sea skips them.
      const shore = Fn(() => {
        const out = vec2(0, 0).toVar()
        const d = depth.toVar()
        If(d.lessThan(3.7).and(d.greaterThan(-0.4)), () => {
          const creep = sin(clock.mul(0.32).add(noise(metres.mul(0.08)).mul(6.28))).mul(0.12).add(noise(metres.mul(0.4).add(clock.mul(0.06))).mul(0.22))
          const broken = smoothstep(0.3, 0.72, noise(metres.mul(0.27).add(vec2(clock.mul(0.04), clock.mul(-0.03)))))
          const r = float(1).sub(smoothstep(0, 0.34, d.add(creep))).mul(smoothstep(-0.4, 0, d)).mul(broken.mul(0.8).add(0.2)).mul(look.lap)
          const ragged = noise(metres.mul(0.55)).sub(0.5).mul(0.9)
          const m = float(1).sub(smoothstep(0.5, 3.2, d.add(ragged))).mul(smoothstep(-0.2, 0.25, d)).mul(look.margin)
          out.assign(vec2(r, m))
        })
        return out
      })()
      rim = shore.x
      margin = shore.y
    }
    // Heat of the open melt, 0 (dull red) to 1 (yellow white), and how much skin lies over it.
    const melt = look.warmth.add(broad.sub(0.5).mul(look.contrast)).add(field.sub(0.5).mul(look.contrast).mul(0.7))
      .add(upwelling.sub(0.5).mul(look.cells)).add(seams.mul(look.veins)).add(ropes.sub(0.5).mul(0.13)).sub(margin.mul(0.3))
    const skinEdge = float(0.74).sub(skinLevel.mul(0.3)).sub(margin.mul(0.07))
    const skin = smoothstep(skinEdge, skinEdge.add(0.09), raft).mul(look.skinDark).mul(float(1).sub(seams.mul(0.75)))
    const crustMix = skin.mul(float(1).sub(max(rim, hullRim)))

    // The melt's colour by temperature: dull red where it has cooled, the molten colour in the
    // body, yellow white only in the hottest threads and upwellings.
    const hot = molten.mul(glow).mul(dim)
    const white = vec3(1, 0.64, 0.24).mul(glow).mul(dim).mul(1.2)
    const heat = max(max(melt, bubble.mul(0.95)), max(rim, hullRim)).clamp(0, 1)
    const amber = vec3(1, 0.36, 0.05).mul(glow).mul(dim)
    const body = mix(mix(mix(hot.mul(0.1), hot.mul(0.5), smoothstep(0, 0.34, heat)), hot, smoothstep(0.34, 0.62, heat)), amber, smoothstep(0.62, 0.86, heat))
    const lit = mix(body, white, max(smoothstep(0.88, 1, heat).mul(0.8), hullCore.mul(0.9)))
    // Skip crust ember noise + pow(5) on open glowing melt pixels where crustMix is 0.
    return Fn(() => {
      const out = lit.toVar()
      const cm = crustMix.toVar()
      If(cm.greaterThan(0.001), () => {
        const en = noise(q.mul(3.1))
        const en2 = en.mul(en)
        const ember = en2.mul(en2).mul(en).mul(0.09).mul(crustGlowU)
        const crustBase = vec3(0.032, 0.02, 0.022).mul(crustDim).mul(mix(float(0.35), float(1), crustGlowU))
        // Skin is thin: the melt under it shows through as a dull red, so it never reads as a grey slab.
        const crustColour = crustBase.add(molten.mul(glow).mul(crustDim).mul(ember.add(0.03)))
        out.assign(mix(out, crustColour, cm))
      })
      return out
    })()
  }

  let near: Node<'vec3'>
  if (river && o.confluence) {
    // (blend, fade) from falls.ts confluenceLine; lava is opaque and uses the blend alone.
    const settle = attribute<'vec2'>('confluence', 'vec2').x
    near = Fn(() => {
      // Evaluated here, outside both branches, so neither reads a value only the other set.
      const depth = shoreDepthNode ? shoreDepthNode.toVar() : null
      const b = bubble.toVar(), rimGlow = hullRim.toVar(), core = hullCore.toVar()
      const out = vec3(0, 0, 0).toVar()
      If(settle.lessThan(0.999), () => { out.assign(shade(uv(), direction, depth, b, rimGlow, core).mul(float(1).sub(settle))) })
      If(settle.greaterThan(0.001), () => { out.addAssign(shade(positionWorld.xz, stillDirection, depth, b, rimGlow, core).mul(settle)) })
      return out
    })()
  } else {
    near = shade(river ? uv() : positionWorld.xz, direction, shoreDepthNode, bubble, hullRim, hullCore)
  }

  const hot = molten.mul(glow).mul(dim), skinLevel = crust.mul(look.skin)
  // Far away the pattern is smaller than a pixel: the sea settles to its average glow.
  // Skip the entire near pattern (8+ noises, bed fetch, bubbles) past the far fade distance.
  const farColour = hot.mul(look.far).mul(mix(float(1), float(0.55), skinLevel))
  /**
   * The distant sea's own pattern (issue 311, lava.farTexture). The flat average read as an orange
   * disc from a summit or the air, so past the near band the sea wears a pattern hundreds of
   * metres across: two reads of the value noise on coordinates bent by sines, no bed read, no
   * fine detail. Everything in it is wider than a pixel by construction: `foot` is a pixel's
   * footprint on the sea in pattern cells (it grows with distance squared over the camera's
   * height, so it is large toward the horizon from the ground), thin lines widen with it, and the
   * whole pattern settles to its own average where a cell nears a pixel. It drifts with the flow.
   * One branch per look on a uniform, so changing the look builds nothing.
   */
  const farMacro = (): Node<'vec3'> => {
    const out = farColour.toVar()
    const size = float(150).mul(macroScale).mul(max(float(0.5), fissureGap).div(1.6))
    const w = positionWorld.xz.sub(direction.mul(clock.mul(speed).mul(look.flow).mul(3))).div(size)
    const t = clock.mul(0.012)
    const bend = vec2(sin(w.y.mul(1.15).add(t).add(sin(w.x.mul(0.63)).mul(1.7))), sin(w.x.mul(0.94).sub(t).add(sin(w.y.mul(0.71)).mul(1.5))))
    const m = w.add(bend.mul(0.34))
    const n1 = noise(m).toVar()
    // The second read is turned against the first, so the lattice of neither shows as a grid.
    const n2 = noise(vec2(m.x.mul(0.8).sub(m.y.mul(0.6)), m.x.mul(0.6).add(m.y.mul(0.8))).mul(2.3).add(vec2(17.3, 5.1))).toVar()
    const height = max(cameraPosition.y.sub(positionWorld.y).abs(), float(2))
    const foot = distance.mul(distance).div(height).mul(0.0015).div(size).toVar()
    const keep = float(1).sub(smoothstep(0.16, 0.7, foot)).mul(macroContrast).clamp(0, 1.5)
    const gold = vec3(1, 0.42, 0.07).mul(glow).mul(dim)
    // Cooled crust as the near pattern draws it: nearly black, with the melt under it a dull red.
    const cover = crust.mul(0.8).add(0.35).clamp(0, 1)
    const crustBase = vec3(0.032, 0.02, 0.022).mul(crustDim).mul(mix(float(0.35), float(1), crustGlowU))
    const underglow = molten.mul(glow).mul(crustDim).mul(crustGlowU)
    If(macroStyle.lessThan(1.5), () => {
      // 1. Plates and rifts. The level line of the first read is the spreading rift, wide and
      // incandescent, swelling and pinching along its length; the second read's line is a finer
      // fracture that only cuts the plates on one side of it, so cracks end instead of closing
      // into rings. The plates are cooled crust, each side its own tone, warmer toward a rift.
      const gap1 = n1.sub(0.5).abs(), gap2 = n2.sub(0.5).abs()
      const half1 = float(0.012).add(n2.mul(0.05)).add(foot.mul(0.5))
      const half2 = float(0.01).add(n1.mul(0.03)).add(foot.mul(0.6))
      const major = float(1).sub(smoothstep(half1.mul(0.25), half1, gap1))
      const minor = float(1).sub(smoothstep(half2.mul(0.2), half2, gap2)).mul(smoothstep(0.5, 0.62, n1)).mul(smoothstep(-0.35, 0.25, bend.y)).mul(0.75)
      const rift = max(major, minor)
      const halo = float(1).sub(smoothstep(0, 0.16, gap1))
      const tone = smoothstep(0.47, 0.53, n1).mul(0.6).add(smoothstep(0.47, 0.53, n2).mul(0.4))
      const plate = mix(hot.mul(0.26), crustBase.mul(tone.mul(1.8).add(0.5)), cover)
        .add(underglow.mul(halo.mul(halo).mul(0.5).add(tone.mul(0.12))))
        .add(hot.mul(halo.mul(halo).mul(0.2).add(tone.mul(0.05))))
      const molt = mix(hot, gold, rift.mul(rift))
      out.assign(mix(farColour.mul(0.8), mix(plate, molt, rift), keep))
    }).ElseIf(macroStyle.lessThan(2.5), () => {
      // 2. Convection: broad bands following the field's contours, bright where melt wells up
      // and sinking to crimson and charcoal in the eddies between.
      const bands = sin(n1.mul(2.1).add(n2.mul(0.9)).mul(6.283)).mul(0.5).add(0.5)
      const upwell = smoothstep(0.52, 0.86, n2)
      const eddy = float(1).sub(smoothstep(0.22, 0.6, n1))
      const heat = float(0.42).add(bands.sub(0.5).mul(0.5)).add(upwell.mul(0.5)).sub(eddy.mul(0.42).mul(cover.add(0.4))).clamp(0, 1)
      const cool = mix(hot.mul(0.16), crustBase.add(underglow.mul(0.2)), cover.mul(0.7))
      const ramp = mix(mix(mix(cool, hot.mul(0.42), smoothstep(0, 0.35, heat)), hot.mul(0.95), smoothstep(0.35, 0.68, heat)), gold, smoothstep(0.72, 1, heat).mul(0.85))
      out.assign(mix(farColour, ramp, keep))
    }).Else(() => {
      // 3. Veins: a dark glassy crust dusted with ash, a branching net of thin bright rivers and
      // pockets of ember glow. Mostly dark: the light is in the lines. Three families of level
      // line (each read, and where the two agree) make the net; the second and third only show
      // near the first, so they read as its tributaries.
      const trunkGap = n1.sub(0.5).abs()
      const half = float(0.011).add(foot.mul(0.45))
      const near1 = float(1).sub(smoothstep(0.04, 0.3, trunkGap))
      const trunk = float(1).sub(smoothstep(half.mul(0.2), half, trunkGap))
      const branch = float(1).sub(smoothstep(half.mul(0.15), half.mul(0.8), n2.sub(0.5).abs())).mul(near1)
      const twig = float(1).sub(smoothstep(half.mul(0.15), half.mul(0.7), n1.sub(n2).abs())).mul(near1).mul(near1)
      const vein = max(trunk, max(branch.mul(0.8), twig.mul(0.55)))
      const pocket = smoothstep(0.56, 0.9, n2.mul(0.6).add(n1.mul(0.4)).add(bend.x.mul(0.07)))
      const ash = vec3(0.06, 0.054, 0.056).mul(crustDim).mul(smoothstep(0.3, 0.75, n2)).mul(cover)
      const glass = crustBase.mul(1.3).add(ash).add(underglow.mul(0.06)).add(hot.mul(mix(float(0.1), float(0.02), cover)))
        .add(hot.mul(pocket.mul(pocket)).mul(0.32)).add(hot.mul(near1.mul(near1)).mul(0.07))
      out.assign(mix(farColour.mul(0.5), mix(glass, mix(hot, gold, vein.mul(vein)).mul(1.15), vein), keep))
    })
    return out
  }
  // Unlit HDR colour is emissive without adding any real lights or requiring sunlight.
  material.colorNode = o.far
    ? Fn(() => {
      const far = farColour.toVar()
      const ff = farFade.toVar()
      // How bright the distant pattern is here against the flat glow. The near pattern takes it on
      // early in the blend, so plates and rifts arrive as light and shade on the fine detail and
      // the detail then thins away inside them: no band where two unrelated patterns overlap.
      const shade = float(1).toVar()
      // Only where the far colour shows at all, so the near band pays nothing for it.
      If(macroStyle.greaterThan(0.5).and(ff.greaterThan(0.001)), () => {
        far.assign(farMacro())
        const weight = vec3(0.5, 0.4, 0.1)
        shade.assign(mix(float(1), far.dot(weight).div(max(farColour.dot(weight), float(1e-4))).clamp(0.12, 2.5), smoothstep(0.001, 0.3, ff)))
      })
      const out = far.toVar()
      If(ff.lessThan(0.999), () => {
        out.assign(mix(near.mul(shade), far, ff).mul(float(1).sub(rimDarkNow.mul(0.1))))
      })
      return out
    })()
    : near.mul(float(1).sub(rimDarkNow.mul(0.1)))
  // Lava is 100% opaque so plunging vehicles disappear beneath the surface rather than showing through.
  material.transparent = false
  material.depthWrite = true

  const update = (dt: number, level = 0, exposureDim = 1, crustExposureDim = exposureDim) => {
    dim.value = exposureDim
    crustDim.value = crustExposureDim
    crustGlowU.value = p.crustGlow.value
    fissureGap.value = p.fissureSpacing.value
    contactGlow.value = p.contactGlow.value
    // A world setting can arrive from any build: whatever it holds, one of the four looks.
    macroStyle.value = Number.isFinite(lavaFarTexture.value) ? Math.max(0, Math.min(3, Math.round(lavaFarTexture.value))) : 0
    macroScale.value = Number.isFinite(p.farScale.value) ? Math.max(0.1, p.farScale.value) : 1
    macroContrast.value = Number.isFinite(p.farContrast.value) ? Math.max(0, p.farContrast.value) : 1
    detail.value = Math.round(qualityLevel.value) >= 2 ? 1 : 0
    const wear = p.surfaceLook()
    for (const k of lookKeys) look[k].value = wear[k]
    clock.value += dt; speed.value = p.flowSpeed.value; scale.value = p.noiseScale.value
    crust.value = p.crustAmount.value; glow.value = p.glowIntensity.value; altitude.value = level
    direction.value.set(river ? 0 : Math.cos(p.flowDirection.value), river ? 1 : Math.sin(p.flowDirection.value))
    stillDirection.value.set(Math.cos(p.flowDirection.value), Math.sin(p.flowDirection.value))
    molten.value.setRGB(p.glowRed.value, p.glowGreen.value, p.glowBlue.value)
    const field = source?.() ?? null
    for (let i = 0; i < SWELL; i++) {
      const s = field?.components[i]
      swell[i].value.set(s ? s.kx : 0, s ? s.kz : 0, s ? s.phase : 0, s && s.active !== false ? s.amplitude : 0)
    }
    shoalDepth.value = Math.max(1e-3, field?.shoalDepth ?? 1)
    shoalFloor.value = field?.shoalFloor ?? 0
    shoalLip.value = Math.max(1e-3, field?.shoalLip ?? 1e-3)
  }
  const setBed = (bed: { texture: Texture; size: number; reference: number } | null) => {
    bedMap.value = bed?.texture ?? NO_BED
    bedFrame.value.set(1 / (bed?.size ?? 2048), bed ? 0.5 / (bed.texture.image as { width: number }).width : 0, bed?.reference ?? 0)
  }
  /** The shared field's swell for this surface's body. */
  const setWaveSource = (next: WaveSource | null) => { source = next }
  /** Update the 8 active vehicle contact collars on this lava surface. */
  const setContacts = (list: readonly LavaContact[]) => {
    let any = 0
    for (let i = 0; i < LAVA_CONTACTS; i++) {
      const c = list[i]
      if (c && c.radius > 0) { contacts[i].value.set(c.x, c.y, c.z, c.radius); any = 1 }
      else contacts[i].value.w = 0
    }
    hasContacts.value = any
  }
  const setSunk = (at: { x: number; y: number; z: number } | null, radius = 3.2) => {
    setContacts(at ? [{ x: at.x, y: at.y, z: at.z, radius }] : [])
  }
  sinkers.add(setContacts)
  setContacts(currentContacts)
  update(0)
  // Drawn first among opaque/liquid things before flames and smoke.
  const renderOrder = -10
  return { material, update, setBed, setWaveSource, setSunk, setContacts, renderOrder }
}

/**
 * Fire as soft volume (issue 210, docs/ART-STYLE.md section 7). The earlier flame was one
 * teardrop per quad, nearly solid: a sticker with a border. A wisp here is one thin layer of
 * glowing gas: strands of noise drawn out along the rise, inside an envelope that falls away to
 * nothing on every side well inside its quad, and eaten away from the tip down. It carries
 * little light and hides almost nothing, so a fire is many layers adding up, bright where they
 * overlap and dissolving into the air at its edges. Nothing in it is a threshold: every edge is
 * a wide smoothstep or a gaussian.
 *
 * The numbers that set its character are the fire look (params.ts FIRE_LOOKS, lava.fireLook),
 * read as shared uniforms, so vents and the fires over open lava change together and at once.
 */
// TSL nodes of mixed type, as in vehicles/effects/sprites.ts whose noise and ramp these share.
type N = any // eslint-disable-line @typescript-eslint/no-explicit-any
type F = Node<'float'>
export interface FireLookNodes { width: F; height: F; flow: F; grain: F; filament: F; reach: F; light: F; cover: F; warmth: F; haze: F; emberSize: F; emberLight: F; smoke: F }
let fireLookShared: FireLookNodes | null = null
export function fireLookNodes(): FireLookNodes {
  if (fireLookShared) return fireLookShared
  const keys = ['width', 'height', 'flow', 'grain', 'filament', 'reach', 'light', 'cover', 'warmth', 'haze', 'emberSize', 'emberLight', 'smoke'] as const
  const group = (u: unknown, read: () => number) => (u as { setGroup(g: unknown): { onRenderUpdate(f: () => number): F } }).setGroup(renderGroup).onRenderUpdate(read)
  return fireLookShared = Object.fromEntries(keys.map((k) => [k, group(uniform(p.fireLook()[k]), () => p.fireLook()[k])])) as unknown as FireLookNodes
}

/** What a wisp hands back: how much gas is at this pixel and how hot it is, both 0 to 1, and its root glow. */
export interface WispShape { density: N; heat: N; haze: N }

/**
 * One wisp on an upright quad. `q.x` runs -1 to 1 across it and `q.y` 0 at the root to 1 at the
 * top. `flow` is seconds times the wisp's own speed. `spread` (0 or 1) is a fire line: a low
 * uneven curtain along a crack instead of one column. `loose` (0 or 1) is a wisp that has left
 * the fire and is rising: soft at its lower end too.
 */
export function flameWisp(q: N, seed: N, flow: N, turbulence: N, spread: N = float(0), loose: N = float(0)): WispShape {
  const L: Record<keyof FireLookNodes, N> = fireLookNodes()
  const y = q.y.clamp(0, 1), t = flow.mul(L.flow)
  // The whole column sways and folds, more the higher it is: slow, large, never a shear.
  const w1 = fireNoise(vec2(q.x.mul(1.1).add(seed.x.mul(37)), y.mul(1.5).sub(t.mul(0.6))))
  const w2 = fireNoise(vec2(q.x.mul(2.4).add(seed.y.mul(19)), y.mul(3.1).sub(t.mul(1.2))))
  const x = q.x.add(w1.sub(0.5).mul(0.95).add(w2.sub(0.5).mul(0.4)).mul(mix(y.pow(0.8), float(0.7), loose)).mul(turbulence))
  // Strands: noise three times longer than wide, climbing, bent by the same fold.
  const fine = x.mul(mix(float(1), float(2.6), spread)).mul(L.grain)
  const s1 = fireNoise(vec2(fine.mul(2.1).add(seed.x.mul(11)), y.mul(L.grain).mul(0.8).sub(t.mul(1.5)).add(w1.mul(1.2))))
  const s2 = fireNoise(vec2(fine.mul(4.9).add(seed.y.mul(7)), y.mul(L.grain).mul(1.9).sub(t.mul(2.6))))
  const strands = s1.mul(0.65).add(s2.mul(0.35))
  // Envelope: a gaussian across, narrowing gently upward (a curtain for a fire line, broken into
  // uneven clumps), a soft foot, and a long fade to the top that starts at `reach`.
  const edgeFade = float(1).sub(smoothstep(0.6, 0.98, q.x.abs()))
  const sideCore = Fn(() => {
    const out = float(0).toVar()
    If(spread.greaterThan(0.5), () => {
      out.assign(smoothstep(0.22, 0.7, fireNoise(vec2(q.x.mul(2.3).add(seed.x.mul(5)), t.mul(0.15).add(seed.y.mul(9))))).mul(float(1).sub(smoothstep(0.5, 0.95, q.x.abs()))))
    }).Else(() => {
      const column = x.div(mix(float(0.5), float(0.22), y))
      out.assign(exp(column.mul(column).mul(-1.6)))
    })
    return out
  })()
  const side = sideCore.mul(edgeFade)
  const foot = smoothstep(0, mix(float(0.16), float(0.42), loose), y)
  const top = float(1).sub(smoothstep(L.reach, 1, y)).pow(1.4)
  // Thinning: the strands must be denser the higher they are to show at all, over a wide soft band.
  const thin = smoothstep(y.mul(0.6).sub(0.15), y.mul(0.6).add(0.4), strands)
  const density = side.mul(foot).mul(top).mul(thin).mul(mix(float(0.4), float(1.5), strands.pow(L.filament))).clamp(0, 1)
  // Only the dense heart of a layer is hot, so a stack of layers keeps its structure instead of
  // burning out to one white patch at the root.
  const heat = density.pow(1.1).mul(mix(float(1), float(0.42), y)).mul(L.warmth).clamp(0, 1)
  // A wide, faint glow round the root: the hot air the fire stands in. It wavers slowly.
  const haze = Fn(() => {
    const out = float(0).toVar()
    If(loose.lessThan(0.999).and(y.lessThan(0.95)).and(q.x.abs().lessThan(0.98)), () => {
      const waver = fireNoise(vec2(q.x.mul(1.7).add(seed.y.mul(13)), y.mul(2.2).sub(t.mul(0.9)))).mul(0.6).add(0.55)
      out.assign(exp(q.x.mul(q.x).mul(-2.6)).mul(edgeFade).mul(float(1).sub(y).pow(2.2)).mul(smoothstep(0, 0.08, y).mul(0.7).add(0.3)).mul(waver).mul(L.haze).mul(float(1).sub(loose)))
    })
    return out
  })()
  return { density, heat, haze }
}

/**
 * A wisp as premultiplied light and a little cover, for a material blended with sprites.ts
 * `applyFireBlend`. `body` (lava.flameBody) scales the cover, which the look caps low: a wisp
 * dims what is behind it just enough to hold its colour against a bright sky, and never draws
 * as a shape.
 */
export function wispOutput(shape: WispShape, strength: N, body: N): { rgb: N; alpha: N } {
  const L: Record<keyof FireLookNodes, N> = fireLookNodes()
  const light = fireRamp(shape.heat).mul(shape.density).mul(L.light).add(vec3(1.0, 0.24, 0.035).mul(shape.haze).mul(0.07))
  return { rgb: light.mul(strength), alpha: shape.density.mul(L.cover).mul(body).mul(strength.min(1)).clamp(0, 0.3) }
}
