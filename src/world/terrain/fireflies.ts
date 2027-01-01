/**
 * Dusk life: the points of light that rise out of the grass as evening comes on.
 *
 * This is the look and the behaviour of the ground cover's night-life layer (flora.ts plants
 * it, groundcover.ts owns its instances, budget and day gate). One additive soft-point
 * material draws every fly on every world; nothing here is a texture and nothing is built
 * after the world's first frame. Each fly is one instanced quad whose whole life is a pure
 * function of its seed (its cell's random turn) and the clock, so there is no per-fly state
 * to simulate, send or save, and every player sees the same meadow.
 *
 *  - Rising: each fly comes out at its own moment of dusk and climbs from the grass tips to
 *    its flying height. By day none is drawn.
 *  - Wandering: two slow sines an axis at unrelated rates, about a quarter of a metre a
 *    second, round the cell it was planted in.
 *  - Blinking: a quick rise and a slow fade once a beat. Each fly keeps its own place in the
 *    beat, but every forty seconds or so a patch of meadow falls into step over a few seconds
 *    and then drifts apart again, as real fireflies do. Patches differ, so the far side of a
 *    field is rarely in time with this one. A vehicle among them breaks the step.
 *  - Scattering: flies move away from a vehicle, further the faster it goes, and close in
 *    behind it (FireflyScare below).
 *  - Weather: a share of them stays down in a strong wind or a storm.
 *
 * Embers (flora.ts marks a layer's flies as embers; the volcanic worlds' spores) share the
 * material but keep their own character: they rise on the heat and drift downwind as they
 * cool, flicker instead of blinking, and never fall into step.
 */
import { softenParticle } from '../../fx/softDepth'
import * as THREE from 'three/webgpu'
import { Fn, If, attribute, cameraPosition, cos, float, fract, inverseSqrt, mix, renderGroup, sin, smoothstep, time, uniform, uv, varying, vec2, vec3, vec4 } from 'three/tsl'
import { defineParam } from '../../../shared/params'
import { applyCurve } from '../curve'
import { vertexStageOnly } from '../../vehicles/effects/vertexStage'

const P = { group: 'Terrain', scope: 'client' } as const
// How many there are is the room's `terrain.nightLife` and this device's `cover.nightLife`.
export const fireflyHeight = defineParam({ ...P, id: 'fireflies.height', label: 'Fireflies: flying height (m)', default: 0.9, min: 0.2, max: 3, step: 0.05 })
export const fireflyWander = defineParam({ ...P, id: 'fireflies.wander', label: 'Fireflies: how far they wander (m)', default: 2.2, min: 0, max: 6, step: 0.1 })
export const fireflyBlinkRate = defineParam({ ...P, id: 'fireflies.blinkRate', label: 'Fireflies: blinks per second', default: 0.4, min: 0.1, max: 2, step: 0.05 })
export const fireflySync = defineParam({ ...P, id: 'fireflies.sync', label: 'Fireflies: how strongly they fall into step', default: 0.75, min: 0, max: 1, step: 0.05 })
export const fireflyFlee = defineParam({ ...P, id: 'fireflies.flee', label: 'Fireflies: how far they scatter from a vehicle (m)', default: 7, min: 0, max: 15, step: 0.5 })
export const fireflyBrightness = defineParam({ ...P, id: 'fireflies.brightness', label: 'Fireflies: brightness', default: 1, min: 0, max: 3, step: 0.05 })

/** Vehicles the flies part round: the three nearest, and where each was a moment ago. */
const SCARERS = 6

/** What the material reads each frame. Set by GroundCover.update and FireflyScare. */
export const fireflies = {
  /** 0 by day, 1 at night. */
  night: uniform(0).setGroup(renderGroup),
  /** The ground cover's glow scale: keeps lights from burning out as the night exposure rises. */
  glow: uniform(1).setGroup(renderGroup),
  /** Share of the flies that are out in this weather, 0..1. */
  out: uniform(1).setGroup(renderGroup),
  /** The wind an ember is carried on as it rises: metres downwind (x, z) per quarter of its life. */
  wind: uniform(new THREE.Vector2()).setGroup(renderGroup),
  /** x, z, radius in metres, weight 0..1. */
  scare: Array.from({ length: SCARERS }, () => uniform(new THREE.Vector4(0, 0, 1, 0)).setGroup(renderGroup)),
  height: uniform(fireflyHeight.value).setGroup(renderGroup),
  wander: uniform(fireflyWander.value).setGroup(renderGroup),
  rate: uniform(fireflyBlinkRate.value).setGroup(renderGroup),
  sync: uniform(fireflySync.value).setGroup(renderGroup),
  brightness: uniform(fireflyBrightness.value).setGroup(renderGroup),
}

/** Copy the sliders to the uniforms: six assignments, no shader is rebuilt. */
export function applyFireflyParams(): void {
  fireflies.height.value = fireflyHeight.value
  fireflies.wander.value = fireflyWander.value
  fireflies.rate.value = fireflyBlinkRate.value
  fireflies.sync.value = fireflySync.value
  fireflies.brightness.value = fireflyBrightness.value
}

/** How far a fly at the centre of a scare is moved, as a share of the scare's radius. */
export const SCARE_PUSH = 0.3
/** Height above the grass where a passing vehicle starts and finishes losing its influence. */
export const GLADE_SCARE_HEIGHT = { full: 1, calm: 2.5 } as const
/** Near-camera fade band (m) and angular core cap so a close firefly never swells into a moon-sized disc (#615). */
export const FIREFLY_NEAR_FADE_START = 0.65
export const FIREFLY_NEAR_FADE_END = 2.2
export const FIREFLY_MAX_ANGULAR_CORE = 0.022

/** Pure CPU twin of the firefly near-camera fade and angular size cap (#615). */
export function fireflyNearScale(dist: number, core: number): { nearFade: number; drawn: number } {
  const t = Math.max(0, Math.min(1, (dist - FIREFLY_NEAR_FADE_START) / (FIREFLY_NEAR_FADE_END - FIREFLY_NEAR_FADE_START)))
  const nearFade = t * t * (3 - 2 * t)
  const drawn = Math.min(Math.max(core, dist * 0.0022), dist * FIREFLY_MAX_ANGULAR_CORE)
  return { nearFade, drawn }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Node = any

/**
 * The material for a night-life layer whose treadmill reaches `reach` metres; `reachScale` is
 * the ground cover's share of that reach drawn at this graphics level. Instances carry the
 * ground cover's attributes: aOrigin (the fly's cell on the ground), aParam (x its random
 * turn, y its size, z 1 for an ember) and aPlantTint (its colour).
 */
export function fireflyMaterial(reach: number, reachScale: Node): THREE.SpriteNodeMaterial {
  const origin = attribute<'vec3'>('aOrigin', 'vec3')
  const param = attribute<'vec4'>('aParam', 'vec4')
  const tint = attribute<'vec3'>('aPlantTint', 'vec3')
  const turn = param.x
  const ember = param.z
  // Four unrelated numbers in 0..1 from the one random turn.
  const f = fireflies
  const hermite = (x: Node, e0: number | Node, invSpan: number | Node): THREE.Node<'float'> => {
    const t = (e0 === 0 ? x.mul(invSpan) : x.sub(e0).mul(invSpan)).clamp(0, 1).toVar()
    return t.mul(t).mul(float(3).sub(t.mul(2)))
  }
  const invHermite = (x: Node, e1: number | Node, invSpan: number | Node): THREE.Node<'float'> =>
    float(1).sub(hermite(x, e1, invSpan))
  const drawnReachShared = reachScale.mul(reach).toVar()
  // Compute emergence, weather flight gate, h1, and goneAt once per vertex so flyState and flyLook
  // share them instead of repeating fract hashes and both Hermite ramps per firefly vertex.
  const flyPrep = Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar() // (emerge, flying, goneAt, h1)
    If(f.night.greaterThan(0.001).and(param.y.greaterThan(0.001)), () => {
      const emerge = float(1).toVar()
      If(f.night.lessThan(0.999), () => {
        emerge.assign(hermite(f.night, fract(turn.mul(11.9)).mul(0.5), 2))
      })
      If(emerge.greaterThan(0.001), () => {
        const flying = float(1).toVar()
        If(f.out.lessThan(0.999), () => {
          flying.assign(invHermite(fract(turn.mul(5.39)), f.out, 1 / 0.06))
        })
        If(flying.greaterThan(0.001), () => {
          // Tighten coarse origin reject to each fly's own goneAt + wander + scare margin before 4x wander trig + 6-scare loop.
          const h1 = fract(turn.mul(1.37)).toVar()
          const oRel = origin.sub(cameraPosition).toVar()
          const goneAt: Node = h1.mul(0.45).add(0.5).mul(drawnReachShared).toVar()
          const maxReach: Node = goneAt.add(f.wander).add(8).toVar()
          If(oRel.dot(oRel).lessThan(maxReach.mul(maxReach)), () => {
            out.assign(vec4(emerge, flying, goneAt, h1))
          })
        })
      })
    })
    return out
  })().toVar()
  // Keep fireflies in the draw list by day (zero-size quads, precompiled pipeline) while
  // skipping wander trig, the 6-vehicle scare loop, and blink math on daytime vertices,
  // empty treadmill cells, un-emerged dusk flies, storm-grounded flies, and out-of-reach cells.
  const flyState = Fn(() => {
    // Sentinel w = -1 marks culled/daytime/empty flies so flyLook skips duplicate reach & emergence checks.
    const out = vec4(origin, float(-1)).toVar()
    If(flyPrep.x.greaterThan(0.001), () => {
      const emerge = flyPrep.x
      const h1 = flyPrep.w
      const h2 = fract(turn.mul(7.13)).toVar(), h3 = fract(turn.mul(3.71)).toVar()
      const t = time

      // Wandering: about 0.2 m/s on the slow sine and 0.3 on the quick one at the default radius.
      const f1 = h2.mul(0.09).add(0.11).toVar(), f2 = h3.mul(0.14).add(0.27).toVar()
      const wx = sin(t.mul(f1).add(turn)).mul(0.62).add(sin(t.mul(f2).add(turn.mul(2.3))).mul(0.38))
      const wz = cos(t.mul(f1.mul(0.83)).add(turn.mul(1.7))).mul(0.62).add(sin(t.mul(f2.mul(1.21)).add(turn.mul(0.6))).mul(0.38))
      // Branch firefly vs ember displacement so embers skip bob sin() and fireflies skip ember age math.
      const clustered = float(param.w.greaterThan(0)).toVar()
      const atOff = vec2(0, 0).toVar()
      const upVal = float(0).toVar()
      If(ember.lessThan(0.5), () => {
        const bob = sin(t.mul(0.5).add(turn.mul(3.1))).mul(0.22)
        const heightScale = mix(h1.mul(0.9).add(0.35), param.w, clustered)
        atOff.assign(vec2(wx, wz).mul(f.wander))
        upVal.assign(f.height.mul(heightScale).mul(mix(float(0.12), float(1), emerge)).add(bob.mul(emerge)))
      }).Else(() => {
        const age = fract(t.mul(h2.mul(0.03).add(0.035)).add(h1)).toVar()
        atOff.assign(vec2(wx, wz).mul(f.wander.mul(0.3)).add(f.wind.mul(age).mul(4)))
        upVal.assign(age.mul(h3.mul(2).add(2.5)).add(0.15))
      })
      let at: Node = vec2(origin.x, origin.z).add(atOff).toVar()
      let up: Node = upVal

      // Away from vehicles. The push falls from SCARE_PUSH of the radius at the centre to nothing
      // at the edge, gently enough that flies never cross over one another even where a vehicle's
      // two scares coincide: a clear ring opens round it and the displaced flies crowd its rim.
      // Uniform-guard the entire 6-vehicle scare block when no vehicle scare is active.
      const fear: Node = float(0).toVar(), push: Node = vec2(0, 0).toVar()
      const anyScare: Node = f.scare[0].w.add(f.scare[1].w).add(f.scare[2].w).add(f.scare[3].w).add(f.scare[4].w).add(f.scare[5].w)
      If(anyScare.greaterThan(0.001), () => {
        const calm = float(1).toVar()
        If(clustered.greaterThan(0.5), () => {
          calm.assign(invHermite(up, GLADE_SCARE_HEIGHT.full, 1 / (GLADE_SCARE_HEIGHT.calm - GLADE_SCARE_HEIGHT.full)).mul(0.65))
        })
        const radiusScale = mix(float(1), float(0.72), clustered).toVar()
        for (const s of f.scare) {
          If(s.w.greaterThan(0.001), () => {
            const d = at.sub(vec2(s.x, s.y)).toVar()
            const radius = s.z.mul(radiusScale).toVar()
            const d2 = d.dot(d).toVar()
            If(d2.lessThan(radius.mul(radius)), () => {
              const invLen = inverseSqrt(d2.max(1e-6)).toVar()
              const len = d2.mul(invLen)
              const w = smoothstep(radius, radius.mul(0.25), len).mul(s.w).mul(calm).toVar()
              push.addAssign(d.mul(w.mul(s.z).mul(SCARE_PUSH).mul(invLen.min(5))))
              If(w.greaterThan(fear), () => { fear.assign(w) })
            })
          })
        }
      })
      at = at.add(push).toVar()
      up = up.add(fear.mul(0.7))
      out.assign(vec4(at.x, origin.y.add(up), at.y, fear))
    })
    return out
  })().toVar()
  const centre = flyState.xyz
  const flyLook = Fn(() => {
    const out = vec2(0, 0).toVar()
    // Fast-exit on any fly already culled by flyState (daytime, empty, un-emerged, grounded, or out of reach).
    If(flyState.w.greaterThanEqual(0), () => {
      const goneAt = flyPrep.z
      const relCam = centre.sub(cameraPosition).toVar()
      const distSq: Node = relCam.dot(relCam).toVar()
      // Skip fract hashes, sqrt, and firefly blink trig for fireflies beyond their fade radius.
      If(distSq.lessThan(goneAt.mul(goneAt)), () => {
        const h1 = flyPrep.w
        const h2 = fract(turn.mul(7.13)).toVar(), h3 = fract(turn.mul(3.71)).toVar()
        const t = time
        const dist = distSq.sqrt().toVar()
        const fadeStart = goneAt.sub(drawnReachShared.mul(0.2)).toVar()
        const inReach = float(1).toVar()
        If(dist.greaterThan(fadeStart), () => {
          inReach.assign(invHermite(dist, fadeStart, float(5).div(drawnReachShared.max(1e-4))))
        })
        const nearFade = smoothstep(FIREFLY_NEAR_FADE_START, FIREFLY_NEAR_FADE_END, dist)
        const shown = flyPrep.x.mul(flyPrep.y).mul(inReach).mul(nearFade).toVar()
        If(shown.greaterThan(0.001), () => {
          const light = float(0).toVar()
          // Branch firefly vs ember light so fireflies skip ember sin() and embers skip 4x sync/blink trig.
          If(ember.lessThan(0.5), () => {
            const fear = flyState.w
            const region = sin(origin.x.mul(0.045).add(origin.z.mul(0.021))).add(cos(origin.z.mul(0.038).sub(origin.x.mul(0.017)))).toVar()
            const inStep = float(0).toVar()
            If(f.sync.greaterThan(0.001).and(fear.lessThan(0.999)), () => {
              const swell = sin(t.mul(0.16).add(region.mul(1.3))).mul(0.5).add(0.5).toVar()
              If(swell.greaterThan(0.25), () => {
                const sw = float(1).toVar()
                If(swell.lessThan(0.8), () => { sw.assign(hermite(swell, 0.25, 1 / 0.55)) })
                inStep.assign(sw.mul(f.sync).mul(float(1).sub(fear)))
              })
            })
            const own = h3.sub(0.5).add(sin(t.mul(h2.mul(0.07).add(0.07)).add(turn.mul(5))).mul(0.25))
            const beat = fract(t.mul(f.rate).add(region.mul(0.08)).add(own.mul(float(1).sub(inStep.mul(0.94))))).toVar()
            // Rise [0, 0.08] and fall [0.08, 0.45] meet at 0.08; skip both Hermites on dark beat >= 0.45 (55% of cycle).
            const flash = float(0).toVar()
            If(beat.lessThan(0.45), () => {
              If(beat.lessThan(0.08), () => { flash.assign(hermite(beat, 0, 12.5)) })
                .Else(() => { flash.assign(invHermite(beat, 0.08, 1 / 0.37)) })
            })
            light.assign(flash.add(0.07))
          }).Else(() => {
            const age = fract(t.mul(h2.mul(0.03).add(0.035)).add(h1)).toVar()
            const fade = float(1).toVar()
            If(age.lessThan(0.1), () => { fade.assign(hermite(age, 0, 10)) })
              .ElseIf(age.greaterThan(0.45), () => { fade.assign(invHermite(age, 0.45, 1 / 0.55)) })
            light.assign(fade.mul(sin(t.mul(7).add(turn.mul(9))).mul(0.2).add(0.8)).mul(0.6))
          })
          const core = param.y.mul(0.3).add(0.7).mul(h2.mul(0.03).add(0.045)).toVar()
          const drawn: Node = (core as Node).max(dist.mul(0.0022)).min(dist.mul(FIREFLY_MAX_ANGULAR_CORE)).toVar()
          const spread = core.div(drawn).toVar()
          out.assign(vec2(drawn.mul(5).mul(shown.mul(50).min(1)), light.mul(shown).mul(spread.mul(spread).max(spread.mul(0.3)))))
        })
      })
    })
    return out
  })().toVar()
  const material = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })
  // Vertex work only (vehicles/effects/vertexStage.ts): the fragment stage would build an unread copy.
  material.positionNode = vertexStageOnly(centre, vec3(0))
  // The quad is five cores wide: the core, and a faint halo round it.
  material.scaleNode = vertexStageOnly(vec2(flyLook.x, flyLook.x), vec2(0))
  const flyGain: Node = f.glow.mul(f.brightness).mul(8)
  // Pre-multiply uniform flyGain into tint in the vertex stage (drops extra vFireflyGain varying slot).
  const lit: Node = varying(vec4(tint.mul(flyGain) as Node, flyLook.y) as Node, 'vFirefly')
  // Guard radial sqrt/smoothstep behind r2 < 1.0 (skips 21.5% outer quad corners),
  // and compute colour blend inside the core disc (r2 < 0.0576, 5.8% of disc) so outer halo skips mix().
  const flyGainFrag: Node = flyGain.toVar()
  const shaded = Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar()
    const pUv = uv().mul(2).sub(1).toVar()
    const r2 = pUv.dot(pUv).toVar()
    If(lit.w.greaterThan(0.0001).and(r2.lessThan(1.0)), () => {
      const r = r2.sqrt().toVar()
      const h = float(1).sub(r).toVar()
      const halo = h.mul(h).mul(h).mul(0.22)
      const body = float(0).toVar()
      const col = vec3(lit.xyz).toVar()
      If(r2.lessThan(0.0576), () => {
        const b = invHermite(r, 0.05, 1 / 0.19).toVar()
        body.assign(b)
        col.assign(mix(lit.xyz, vec3(flyGainFrag), b.mul(0.35)))
      })
      out.xyz.assign(col)
      out.w.assign(body.add(halo).mul(lit.w))
    })
    return out
  })().toVar()
  material.colorNode = shaded.xyz
  material.opacityNode = shaded.w
  softenParticle(material, .08)
  material.name = 'fireflies'
  applyCurve(material)
  return material
}

interface Seen { x: number; z: number; gx: number; gz: number; r: number; seen: number }

/**
 * Points the material's scares at the vehicles near the camera.
 *
 * A vehicle scatters flies out to `fireflies.flee` metres at speed and barely at all when it
 * is parked, so a buggy left in a meadow is soon surrounded again. Each vehicle also leaves a
 * second, weaker scare that follows it about a second and a half behind: the flies close in
 * after it has gone, not the instant it passes.
 */
export class FireflyScare {
  private readonly seen = new WeakMap<THREE.Object3D, Seen>()
  private readonly nearest: { o: THREE.Object3D | null; d2: number; clearance: number }[] =
    Array.from({ length: SCARERS / 2 }, () => ({ o: null, d2: Infinity, clearance: 0 }))
  private frame = 0
  private anyActive = true

  /** Carry active scare coordinates across a toroidal world-wrap seam so scatter rings do not reset. */
  shiftTile(dx: number, dz: number): void {
    if (!Number.isFinite(dx + dz)) return
    for (let i = 0; i < this.nearest.length; i++) {
      const o = this.nearest[i].o
      if (!o) continue
      const m = this.seen.get(o)
      if (m) { m.x += dx; m.z += dz; m.gx += dx; m.gz += dz }
    }
    const scare = fireflies.scare
    for (let i = 0; i < SCARERS; i++) {
      const v = scare[i].value
      if (v.w > 0) { v.x += dx; v.y += dz }
    }
  }

  /** `heightAt` is the ground under a point; vehicles more than 6 m up do not reach the flies. */
  update(dt: number, cam: THREE.Vector3, vehicles: Iterable<THREE.Object3D> | null, heightAt: (x: number, z: number) => number): void {
    if (!Number.isFinite(dt) || dt < 0 || !Number.isFinite(cam.x + cam.z)) return
    const flee = fireflyFlee.value, scare = fireflies.scare
    if (!Number.isFinite(flee) || flee <= 0 || !vehicles) {
      if (this.anyActive) {
        for (let i = 0; i < SCARERS; i++) scare[i].value.w = 0
        this.anyActive = false
      }
      return
    }
    const slots = this.nearest
    for (let i = 0; i < slots.length; i++) { slots[i].o = null; slots[i].d2 = Infinity }
    this.frame++
    for (const o of vehicles) {
      const x = o.position.x, y = o.position.y, z = o.position.z
      if (!Number.isFinite(x + y + z)) continue
      const dx = x - cam.x, dz = z - cam.z
      const d2 = dx * dx + dz * dz
      if (d2 > 6400) continue
      const h = heightAt(x, z)
      if (!Number.isFinite(h)) continue
      const clearance = Math.max(0, y - h)
      if (clearance > 6) continue
      let i = slots.length - 1
      if (d2 >= slots[i].d2) continue
      const spare = slots[i]
      while (i > 0 && slots[i - 1].d2 > d2) { slots[i] = slots[i - 1]; i-- }
      slots[i] = spare
      spare.o = o; spare.d2 = d2; spare.clearance = clearance
    }
    const invDt = dt > 0 ? 1 / dt : 0
    const rEase = Math.min(1, dt * 2)
    const lag = Math.min(1, dt * (2 / 3))
    let activeNow = false
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i], live = scare[i * 2].value, ghost = scare[i * 2 + 1].value
      if (!s.o) {
        if (live.w !== 0) live.w = 0
        if (ghost.w !== 0) ghost.w = 0
        continue
      }
      activeNow = true
      const x = s.o.position.x, z = s.o.position.z
      let m = this.seen.get(s.o)
      let moved = 0
      if (m) {
        const mdx = x - m.x, mdz = z - m.z
        if (mdx !== 0 || mdz !== 0) moved = Math.sqrt(mdx * mdx + mdz * mdz)
      }
      // New, back after a gap, or moved further than any drive: start where it is now.
      const jumped = !m || m.seen !== this.frame - 1 || moved > 4 + 90 * dt
      if (!m) { m = { x, z, gx: x, gz: z, r: 0, seen: 0 }; this.seen.set(s.o, m) }
      if (jumped) { m.gx = x; m.gz = z; m.r = 0 }
      const speed = jumped ? 0 : moved * invDt
      const k = Math.min(1, Math.max(0, (speed - 0.5) * (1 / 7.5)))
      const want = (2.2 + (flee - 2.2) * k * k * (3 - 2 * k)) * (1 - s.clearance * (1 / 6))
      // The radius eases over about half a second, and the ghost trails by a second and a half.
      m.r += (Math.max(0, want) - m.r) * rEase
      m.gx += (x - m.gx) * lag; m.gz += (z - m.gz) * lag
      m.x = x; m.z = z; m.seen = this.frame
      live.set(x, z, Math.max(0.5, m.r), 1)
      ghost.set(m.gx, m.gz, Math.max(0.5, m.r * 0.85), 0.5)
    }
    this.anyActive = activeNow
  }
}
