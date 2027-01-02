/**
 * The thread of small lights over the sky floor's centre stone (issue #1089): how a player finds it.
 *
 * The owner, 25 December 2026, asked how people should come upon the floor, chose "A. A thread of
 * small lights" and added "Add lights, minimap marker, and the search": tiny living lights drift
 * up from the centre stone almost to the surface, noticed from a boat, most of all at night, and
 * followed down. The canon lead's look for them: the soft white of the stones' own flecks, never
 * gold (the whales wear it) nor amber (the guide arrow is); a loose, slow, wandering thread, denser
 * near the stone, never a beam, a column or a stream of bubbles.
 *
 * One instanced draw of soft points with no uploads: every place is worked out in the vertex
 * stage from a light's own seeded numbers and the room clock, so everyone in a room sees the same
 * lights. No collider: nothing can be bumped into.
 *
 * Seen from the air these lights take the water between them and the eye from their OWN depth, and
 * draw after the water. The water dims whatever it covers by the depth of the bed behind it, here
 * some 60 m, of which nothing survives (water.clarity is 15 m), and on a phone it has no depth copy
 * to do better with: drawn before the water, a light two metres down would be as unseen as the bed.
 * So `through` below is the water's own opacity (surface.ts waterOpacityFn: Beer-Lambert along the
 * refracted path, and the mirror's share by Fresnel) at the light's depth, and the scene's fog adds
 * the air. An exception to the draw order rule for these lights alone (the coordinator, 25 December
 * 2026). From under water they are ordinary lights in the water, and the fog is all they need.
 */
import { softenParticle } from '../../../fx/softDepth'
import * as THREE from 'three/webgpu'
import { Fn, If, attribute, cameraPosition, cos, exp, float, fract, inverseSqrt, max, mix, renderGroup, sin, smoothstep, time, uniform, uv, varying, vec2, vec3, vec4 } from 'three/tsl'
import { skyFloorLights, skyFloorLightsGlow } from '../../../../shared/skyFloorParams'
import { vertexStageOnly } from '../../../vehicles/effects/vertexStage'
import { applyCurve } from '../../curve'
import { nightVisNode } from '../../terrain/bioGlow'
import { cameraInWaterNode } from '../../water/daylight'
import { lensBlend, mediumHere } from '../../water/drawnSurface'
import { waterClarity } from '../../water/params'
import { mulberry } from './layout'

type N = any // TSL node

/** The most lights a thread holds: the size of the batch. */
export const MOST_LIGHTS = 240
/** How far under the settled sea the thread ends, metres: under the trough of an ordinary swell. */
export const LIGHTS_END = 2.5
/** Metres from the sea over the stone past which nothing is drawn, and over which the lights fade out before it. Depth is not counted. */
export const LIGHTS_FAR = 190, LIGHTS_FADE = 40
/** Seconds a light takes from the stone to the top: about 0.2 m a second. */
const RISE_SECONDS = 300
/** The slow wander of the thread and of each light repeats after this long. Every motion takes a whole number of turns in it. */
const WANDER_SECONDS = 1200
/** Over 1, lights climb faster the higher they are, so they stand closer together near the stone. */
const THINNING = 1.6
/** Radius of a light's bright middle, metres: the least, and how much more the largest has. Larger ones read as bubbles beside the stone. */
const CORE = { least: 0.016, spread: 0.026 } as const
/** Never drawn smaller than this share of its distance, or it would sparkle; its light is spread to match. */
const LEAST_ANGLE = 0.0021
/** The quad is this many cores to a side of its middle: the core and a faint halo. */
const HALO = 5
/** Brightness after dark, and by day, when the eye is far less sensitive (the sky's auto exposure). */
const GAIN = { night: 15, day: 35 } as const
/** The share of that kept under water, where no surface dims them: little beside the eye, more over the metres in `from` to `to`, so the way down still shows. */
const WET = { near: 0.17, far: 0.5, day: 0.7, from: 12, to: 45 } as const
/** The soft white of the stones' flecks. */
const PALE: readonly [number, number, number] = [0.93, 1, 0.94]
const TURN = Math.PI * 2
/** The refractive index of water, squared (surface.ts). */
const IOR2 = 1.333 * 1.333

export class SkyLights {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.SpriteNodeMaterial>
  /** The top of the centre stone, world metres, on the copy of the tile nearest the camera. */
  readonly foot = uniform(new THREE.Vector3())
  /** x metres from the stone to the thread's end, y the sea's level, z share of a rise done, w share of a wander done. */
  readonly run = uniform(new THREE.Vector4(1, 0, 0, 0))
  /** Two turns of the thread's own bends, by world, so no two floors hang alike. */
  private readonly bend = uniform(new THREE.Vector2())

  constructor(parent: THREE.Object3D) {
    const plane = new THREE.PlaneGeometry(1, 1)
    const geometry = new THREE.InstancedBufferGeometry().copy(plane as unknown as THREE.InstancedBufferGeometry)
    plane.dispose()
    const own = new Float32Array(MOST_LIGHTS * 4), rand = mulberry(0x1089)
    for (let i = 0; i < own.length; i++) own[i] = rand()
    geometry.setAttribute('skyLight', new THREE.InstancedBufferAttribute(own, 4))
    geometry.instanceCount = 0
    this.mesh = new THREE.Mesh(geometry, this.buildMaterial())
    this.mesh.name = 'sky-floor-lights'
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = 3
    this.mesh.visible = false
    this.mesh.userData.waterSortExempt = 'dimmed by the water over its own depth, not the bed\'s, so it draws after the water (#1089)'
    parent.add(this.mesh)
  }

  private buildMaterial(): THREE.SpriteNodeMaterial {
    const live = (u: N): N => u.setGroup(renderGroup).onRenderUpdate(() => u.value)
    const foot = live(this.foot), run = live(this.run), bend = live(this.bend)
    const glow: N = (uniform(1) as N).setGroup(renderGroup).onRenderUpdate(() => Math.max(0, skyFloorLightsGlow.value))
    const loss: N = (uniform(0) as N).setGroup(renderGroup).onRenderUpdate(() => -2.3 / Math.max(1e-4, waterClarity.value))
    const own: N = attribute('skyLight', 'vec4')
    const wander: N = run.w.mul(TURN)
    /** A sine making a whole number of turns in a wander, between `least` and `least + spread`, picked by `pick`. */
    const slow = (pick: N, least: number, spread: number, from: N): N => sin(wander.mul(pick.mul(spread).floor().add(least)).add(from.mul(TURN)))

    const at: N = Fn(() => {
      const climbed: N = fract(own.x.add(run.z)).pow(THINNING).toVar()
      const up: N = climbed.mul(run.x).toVar()
      // The thread's own bends: held at the stone, loose above it.
      const loose: N = smoothstep(0, 14, up).toVar()
      const bx: N = (sin(up.mul(0.11).add(wander.mul(3)).add(bend.x)) as N).mul(2.4).add((sin(up.mul(0.23).sub(wander.mul(5)).add(bend.y)) as N).mul(1.1))
      const bz: N = (cos(up.mul(0.097).sub(wander.mul(4)).add(bend.y)) as N).mul(2.4).add((sin(up.mul(0.26).add(wander.mul(7)).add(bend.x)) as N).mul(1.1))
      // Each light keeps its own place beside it, most of them close in, and drifts about that.
      const angle = own.y.mul(TURN).add(slow(own.z, 1, 3, own.w).mul(0.9))
      const reach: N = own.z.mul(mix(float(0.7), float(1.7), loose))
      const drift = vec3(slow(own.w, 14, 16, own.y), slow(own.y, 11, 13, own.z), slow(own.z, 13, 17, own.x)).mul(0.28)
      const here: N = foot.add(vec3((cos(angle) as N).mul(reach).add(bx.mul(loose)), up, (sin(angle) as N).mul(reach).add(bz.mul(loose)))).add(drift).toVar()
      // Seen through the moving surface it sways, more the deeper it lies.
      const deep = run.y.sub(here.y).clamp(0, 12)
      const sway = vec3(sin(time.mul(1.9).add(own.y.mul(40))), 0, sin(time.mul(1.6).add(own.w.mul(40)))).mul(deep.mul(0.022))
      return vec4(here.add(sway.mul(cameraInWaterNode.oneMinus())), up)
    })().toVar()

    /** x half the quad's side, y its light seen under water, z the same seen from the air. */
    const look: N = Fn(() => {
      const out = vec3(0).toVar()
      const toEye: N = cameraPosition.sub(at.xyz).toVar()
      const distance = max(toEye.length(), 0.01).toVar()
      const away = vec3(toEye.x, cameraPosition.y.sub(run.y).max(0), toEye.z).length()
      // Kindled over the stone, put out before the thread's end, faded away before it stops being drawn.
      const alive: N = (smoothstep(0, 0.7, at.w) as N).mul(float(1).sub(smoothstep(run.x.sub(1.6), run.x.sub(0.2), at.w)))
        .mul(float(1).sub(smoothstep(LIGHTS_FAR - LIGHTS_FADE, LIGHTS_FAR, away))).mul(smoothstep(0.25, 1.2, distance)).toVar()
      If(alive.greaterThan(0.001), () => {
        // Each swells and rests in its own slow time, so the thread never pulses as one.
        const swell = slow(own.x, 18, 30, own.z).mul(0.5).add(0.5)
        const core = own.w.mul(CORE.spread).add(CORE.least).toVar()
        const drawn = max(core, distance.mul(LEAST_ANGLE)).toVar()
        const spread = core.div(drawn)
        const light: N = alive.mul(swell.mul(swell).mul(0.75).add(0.25)).mul(max(spread.mul(spread), spread.mul(0.45))).toVar()
        // What the surface lets through, `up` the sine of the sight line's angle to it.
        const up = toEye.y.abs().div(distance).min(1).toVar()
        const path = run.y.sub(at.y).max(0).mul(inverseSqrt(float(1).sub(float(1).sub(up.mul(up)).div(IOR2))))
        const past = float(1).sub(up).toVar(), past2 = past.mul(past)
        const through: N = float(0.98).sub(past2.mul(past2).mul(past).mul(0.98)).mul(exp(path.mul(loss)) as N)
        const wet: N = mix(float(WET.day), mix(float(WET.near), float(WET.far), smoothstep(WET.from, WET.to, distance)), nightVisNode)
        out.assign(vec3(drawn.mul(HALO), light.mul(wet), light.mul(through)))
      })
      return out
    })().toVar()

    // Its light added to the picture, never a surface: nothing for the water's column or caustics to do.
    const material = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })
    material.name = 'Sky floor lights'
    material.positionNode = vertexStageOnly(at.xyz, vec3(0))
    material.scaleNode = vertexStageOnly(vec2(look.x.mul(2)), vec2(0))
    const seen: N = varying(look.yz, 'vSkyLight')
    const shaded: N = Fn(() => {
      const wet = mediumHere(lensBlend).toVar() // Outside the branch: the fog reads what it works out.
      const p = uv().mul(2).sub(1).toVar()
      const off = p.dot(p).toVar()
      const out = float(0).toVar()
      // Round, and nothing at all from the circle outward: no square on any screen.
      If(off.lessThan(1), () => {
        const r = off.sqrt().toVar(), rest = float(1).sub(r)
        const core = float(1).sub(smoothstep(0.04, 1.35 / HALO, r))
        out.assign(core.add(rest.mul(rest).mul(rest).mul(0.16)).mul(mix(seen.y, seen.x, wet)))
      })
      return out
    })()
    material.colorNode = vec3(...PALE).mul(mix(float(GAIN.day), float(GAIN.night), nightVisNode)).mul(glow)
    material.opacityNode = shaded.min(1)
    softenParticle(material, .12)
    applyCurve(material)
    return material
  }

  /** Hold one light, so the covered warm up builds the pipeline while the thread is out of sight. */
  warmMesh(): THREE.Mesh {
    if (this.mesh.geometry.instanceCount === 0) this.mesh.geometry.instanceCount = 1
    return this.mesh
  }

  /** Once a frame. `x`, `z` the centre stone on the copy of the tile nearest the camera, `y` its top, `away` metres to the sea over it, along the ground and up. */
  update(x: number, y: number, z: number, sea: number, seed: number, away: number, now: number): void {
    const run = sea - LIGHTS_END - y
    const count = Math.max(0, Math.min(MOST_LIGHTS, Math.round(skyFloorLights.value)))
    const on = count > 0 && run > 6 && away < LIGHTS_FAR && skyFloorLightsGlow.value > 0
    if (this.mesh.visible !== on) this.mesh.visible = on
    if (!on) return
    this.mesh.geometry.instanceCount = count
    this.foot.value.set(x, y, z)
    // Shares worked out here, where numbers are long: the room clock is Unix seconds.
    this.run.value.set(run, sea, now / RISE_SECONDS % 1, now / WANDER_SECONDS % 1)
    const rand = seed === this.seed ? null : mulberry(seed ^ 0x51f7)
    if (rand) { this.seed = seed; this.bend.value.set(rand() * TURN, rand() * TURN) }
  }
  private seed = NaN

  hide(): void { if (this.mesh.visible) this.mesh.visible = false }

  dispose(): void {
    this.mesh.parent?.remove(this.mesh)
    this.mesh.geometry.dispose()
    this.mesh.material.dispose()
  }
}
