/**
 * Drifting dust devils on Mars (issue 486, Phase 2; world preview `weather.dustDevils`).
 *
 * Where they are is dustDevilsField.ts: seeded, on the shared room clock, the same for every
 * player. This file draws them: one instanced draw of one open tube for all devils, bent in the
 * vertex shader into a thin, leaning, wobbling column whose foot spreads into a collar along the
 * ground, and shaded as sunlit dust in the fragment shader.
 *
 * The look (docs/ART-STYLE.md section 7: soft wisps, no cutouts):
 *   - No hard edge anywhere. A column's opacity is the dust a sight line crosses, which for a round
 *     column falls to nothing at its silhouette; it rises out of the ground over the first metres,
 *     thins away toward its top with no cap, and never becomes opaque.
 *   - Rising streaks that turn round the axis, from two noise reads in coordinates that rotate and
 *     climb with the devil's own age, so they read as dust and never as a scrolling texture.
 *   - Lit by the sun: brighter on its side, a forward scatter glow when seen toward the sun, dim
 *     at night. The world's own fog and aerial haze are applied as to any surface.
 *   - Three takes for the owner's choice, `weather.dustDevilLook`, all uniforms (no rebuild).
 *
 * Cost: one draw, 504 triangles a devil, at most DEVIL_INSTANCES instances. No texture, no render
 * target, no pass of its own. Two 3D noise reads and one fog evaluation a fragment; overdraw is the
 * columns' screen area. Count by level is `weather.dustDevilCount` (PRESET_TABLE).
 * No collider and no force: nothing here touches a vehicle.
 */
import * as THREE from 'three/webgpu'
import {
  Fn, abs, cameraPosition, clamp, cos, dot, exp, float, instancedBufferAttribute, max, mix, normalize, positionGeometry,
  positionWorld, pow, sin, smoothstep, uniform, varying, vec2, vec3, vec4,
} from 'three/tsl'
import { defineParam, worldSeed } from '../../../shared/params'
import { weatherDustDevils } from '../../../shared/previewParams'
import type { Game, System } from '../../core/Game'
import { fastNoise3 } from '../../core/shaderF16'
import { applyCurve } from '../curve'
import { seaLevel } from '../seaLevel'
import { LOOK_MARS } from '../terrain/marsRegolith'
import { terrainLook } from '../terrain/settings'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { devilsNear, type Devil, type DevilTerrain } from './dustDevilsField'
import { currentWindFrame, weatherTime, windHeading, type WindFrame } from './wind'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

const P = { group: 'Weather', scope: 'client' } as const
/** How many devils are drawn at most. Placed by graphics level (PRESET_TABLE). */
export const dustDevilCount = defineParam({ ...P, id: 'weather.dustDevilCount', label: 'Dust devils on Mars: how many at most', default: 4, min: 0, max: 6, step: 1 })
/** The three takes for the owner's choice. */
export const dustDevilLook = defineParam({ ...P, id: 'weather.dustDevilLook', label: 'Dust devils on Mars: look (1 faint and tall, 2 sunlit column, 3 broad and low)', default: 2, min: 1, max: 3, step: 1 })
export const dustDevilRange = defineParam({ ...P, id: 'weather.dustDevilRange', label: 'Dust devils on Mars: seen out to (m)', default: 1000, min: 200, max: 2000, step: 50 })
export const dustDevilOpacity = defineParam({ ...P, id: 'weather.dustDevilOpacity', label: 'Dust devils on Mars: thickness', default: 1, min: 0, max: 2.5, step: 0.05 })
export const dustDevilBrightness = defineParam({ ...P, id: 'weather.dustDevilBrightness', label: 'Dust devils on Mars: brightness', default: 1, min: 0, max: 3, step: 0.05 })
export const dustDevilGlow = defineParam({ ...P, id: 'weather.dustDevilGlow', label: 'Dust devils on Mars: glow toward the sun', default: 1, min: 0, max: 3, step: 0.05 })
export const dustDevilSpin = defineParam({ ...P, id: 'weather.dustDevilSpin', label: 'Dust devils on Mars: turning and rising speed', default: 1, min: 0, max: 3, step: 0.05 })

/** Instances allocated: the most dustDevilCount can ask for. */
export const DEVIL_INSTANCES = 6
/** Segments round the tube and rings up it (rings crowd toward the foot, where the collar is). */
export const TUBE_SEGMENTS = 18
export const TUBE_RINGS = 14

/**
 * One take on the look. Every field is a uniform's value.
 * opacity: peak thickness; height, radius: scale on the field's sizes; skirt: how far the collar
 * spreads (times the foot's radius); collar: metres the collar rises; collarDensity: how much
 * thicker the collar is; lean: scale on the field's lean; flare: widening toward the top;
 * topFade: share of the height where thinning out begins; lowFade: share of the height over which
 * the column rises into view; streaks: contrast of the rising streaks; thin: how much thinner the
 * column is at its top than in its lower third, where a dust devil is densest; colour: the
 * dust's albedo (linear), warmer than the sky so it never takes the colour of what is behind it.
 */
export interface DevilLook {
  opacity: number; height: number; radius: number; skirt: number; collar: number; collarDensity: number
  lean: number; flare: number; topFade: number; lowFade: number; streaks: number; thin: number; colour: readonly [number, number, number]
}
export const DEVIL_LOOKS: readonly [DevilLook, DevilLook, DevilLook] = [
  // 1: pale and light, tall and narrow, its streaks clearest against the sky.
  { opacity: 0.4, height: 1.25, radius: 0.7, skirt: 1.2, collar: 3, collarDensity: 0.6, lean: 0.8, flare: 1.6, topFade: 0.45, lowFade: 0.08, streaks: 0.8, thin: 0.5, colour: [0.84, 0.58, 0.4] },
  // 2: a denser sunlit column, thickest in its lower third, with a clear collar and a visible lean.
  { opacity: 0.55, height: 1, radius: 1, skirt: 2.6, collar: 7, collarDensity: 1.6, lean: 1.25, flare: 2.2, topFade: 0.5, lowFade: 0, streaks: 0.6, thin: 0.65, colour: [0.8, 0.46, 0.24] },
  // 3: broad, low and diffuse, with a wide skirt of drifting dust.
  { opacity: 0.55, height: 0.45, radius: 1.8, skirt: 2.5, collar: 14, collarDensity: 1.2, lean: 0.6, flare: 1.2, topFade: 0.35, lowFade: 0, streaks: 0.35, thin: 0.4, colour: [0.76, 0.5, 0.32] },
]

/** True where devils may be drawn: Mars with the preview on. Every other world draws nothing. */
export function dustDevilsActive(look: number, setting: number): boolean {
  return Math.round(look) === LOOK_MARS && Number(setting) > 0.5
}

/** The open tube: radius 1, height 0 to 1, rings crowded toward the foot. No caps, no seam. */
export function devilTube(): THREE.BufferGeometry {
  const pos: number[] = [], idx: number[] = []
  for (let k = 0; k <= TUBE_RINGS; k++) {
    const y = Math.pow(k / TUBE_RINGS, 1.5)
    for (let s = 0; s <= TUBE_SEGMENTS; s++) {
      // The last column repeats the first exactly, so every value along the join is identical.
      const a = (s % TUBE_SEGMENTS) / TUBE_SEGMENTS * Math.PI * 2
      pos.push(Math.cos(a), y, Math.sin(a))
    }
  }
  const row = TUBE_SEGMENTS + 1
  for (let k = 0; k < TUBE_RINGS; k++) for (let s = 0; s < TUBE_SEGMENTS; s++) {
    const a = k * row + s, b = a + row
    idx.push(a, b, a + 1, b, b + 1, a + 1)
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setIndex(idx)
  // Fixed bounds: the mesh is never frustum culled (its instances move every frame).
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6)
  return g
}

/** Every value a devil's instance carries is finite. */
export function finiteDevil(d: Devil): boolean {
  return Number.isFinite(d.x) && Number.isFinite(d.y) && Number.isFinite(d.z) && Number.isFinite(d.height) && Number.isFinite(d.radius)
    && Number.isFinite(d.lean) && Number.isFinite(d.dirX) && Number.isFinite(d.dirZ) && Number.isFinite(d.slopeX) && Number.isFinite(d.slopeZ)
    && Number.isFinite(d.alpha) && Number.isFinite(d.seed) && Number.isFinite(d.age)
}

/**
 * World points bounding a devil as the vertex shader draws it with `look`: rings up the column at
 * the shader's own radius (foot, flare and collar), wobble and lean, over the ground's slope.
 */
export function devilBounds(d: Devil, look: DevilLook): [number, number, number][] {
  const pts: [number, number, number][] = []
  const H = d.height * look.height, r0 = d.radius * look.radius
  for (let k = 0; k <= TUBE_RINGS; k++) {
    const y = Math.pow(k / TUBE_RINGS, 1.5), h = y * H
    const r = r0 * (1 + look.flare * y) + r0 * look.skirt * Math.exp(-h / look.collar) + r0 * 0.9 * y
    const lean = d.lean * look.lean * h * y
    for (let a = 0; a < 8; a++) {
      const t = a / 8 * Math.PI * 2
      const x = d.x + Math.cos(t) * r + d.dirX * lean, z = d.z + Math.sin(t) * r + d.dirZ * lean
      pts.push([x, d.y + d.slopeX * (x - d.x) + d.slopeZ * (z - d.z) + h - 0.6, z])
    }
  }
  return pts
}

export interface DevilSun { readonly sunDirection: THREE.Vector3; readonly sunColor: THREE.Color }

export class DustDevils implements System {
  readonly mesh: THREE.InstancedMesh
  private readonly material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.FrontSide })
  /** Per instance: foot x, ground y, foot z, height. */
  private readonly a0 = new THREE.InstancedBufferAttribute(new Float32Array(DEVIL_INSTANCES * 4), 4)
  /** Per instance: radius, lean, downwind x, downwind z. */
  private readonly a1 = new THREE.InstancedBufferAttribute(new Float32Array(DEVIL_INSTANCES * 4), 4)
  /** Per instance: ground slope x, slope z, alpha, seed. */
  private readonly a2 = new THREE.InstancedBufferAttribute(new Float32Array(DEVIL_INSTANCES * 4), 4)
  /** Per instance: age (seconds), spin direction (+1 or -1). */
  private readonly a3 = new THREE.InstancedBufferAttribute(new Float32Array(DEVIL_INSTANCES * 4), 4)
  private readonly u = {
    shape: uniform(new THREE.Vector4(1, 1, 2.6, 7)), // height, radius, skirt, collar
    form: uniform(new THREE.Vector4(1.5, 1.25, 2.2, 0.5)), // collarDensity, lean, flare, topFade
    mood: uniform(new THREE.Vector4(0, 0.6, 0.42, 1)), // lowFade, streaks, opacity, spin
    colour: uniform(new THREE.Color(0.78, 0.5, 0.31)),
    light: uniform(new THREE.Vector3(1, 1, 1)), // brightness, glow, night thinning
    body: uniform(0.65), // thinning with height
    sunDir: uniform(new THREE.Vector3(0, 1, 0)),
    sunCol: uniform(new THREE.Color(1, 1, 1)),
  }
  private readonly devils: Devil[] = []
  private readonly wind: WindFrame = {} as WindFrame
  private readonly heading = (t: number) => windHeading(this.wind, t)
  private held: number | null = null

  constructor(
    private readonly game: Pick<Game, 'scene' | 'camera'>,
    private readonly terrain: DevilTerrain,
    private readonly sun: DevilSun,
    private readonly player: () => { x: number; z: number } | null | undefined = () => null,
  ) {
    for (const a of [this.a0, this.a1, this.a2, this.a3]) a.setUsage(THREE.StreamDrawUsage)
    this.buildMaterial()
    this.mesh = new THREE.InstancedMesh(devilTube(), this.material, DEVIL_INSTANCES)
    this.mesh.name = 'mars-dust-devils'
    this.mesh.count = 0
    this.mesh.visible = false
    this.mesh.frustumCulled = false
    this.mesh.castShadow = false
    this.mesh.receiveShadow = false
    applyCurve(this.material)
    // Transparent: it takes part in the water's draw order like every world effect (AGENTS.md).
    registerAcrossWater(this.mesh, 'above')
    game.scene.add(this.mesh)
  }

  private buildMaterial(): void {
    const u = this.u
    const a0 = instancedBufferAttribute(this.a0) as N, a1 = instancedBufferAttribute(this.a1) as N
    const a2 = instancedBufferAttribute(this.a2) as N, a3 = instancedBufferAttribute(this.a3) as N
    const p = positionGeometry as N
    const y01 = p.y
    const H = a0.w.mul(u.shape.x)
    const h = y01.mul(H)
    const r0 = a1.x.mul(u.shape.y)
    // Radius up the column: the foot's, widening toward the top, plus the collar spreading at the ground.
    const r = r0.mul(float(1).add(u.form.z.mul(y01))).add(r0.mul(u.shape.z).mul(exp(h.negate().div(u.shape.w))))
    const age = a3.x, seed = a2.w
    // The axis: downwind lean growing with height, and a slow wobble that travels up the column.
    const lean = a1.y.mul(u.form.y).mul(h).mul(y01)
    const wob = age.mul(0.21).add(seed.mul(40)).add(h.mul(0.012))
    const wobble = vec2(cos(wob), sin(wob)).mul(r0.mul(0.9).mul(y01))
    const xz = a0.xz.add(vec2(p.x, p.z).mul(r)).add(vec2(a1.z, a1.w).mul(lean)).add(wobble)
    // The collar lies along the ground's slope at the foot; the column starts a little under it.
    const ground = a0.y.add(a2.x.mul(xz.x.sub(a0.x))).add(a2.y.mul(xz.y.sub(a0.z)))
    this.material.positionNode = vec3(xz.x, ground.add(h).sub(0.6), xz.y)

    // Streak coordinates: round the axis, turning with the devil's age, climbing up it.
    const turn = age.mul(0.55).mul(u.mood.w).mul(a3.y)
    const ct = cos(turn), st = sin(turn)
    const cx = p.x.mul(ct).sub(p.z.mul(st)), cz = p.x.mul(st).add(p.z.mul(ct))
    const streak = varying(vec3(cx.mul(2.2), h.sub(age.mul(4).mul(u.mood.w)).mul(0.03), cz.mul(2.2)).add(seed.mul(31)), 'vDevilStreak') as N
    const vNormal = varying(vec3(p.x, 0, p.z), 'vDevilNormal') as N
    const vShape = varying(vec4(y01, h, a2.z, seed), 'vDevilShape') as N

    this.material.opacityNode = Fn(() => {
      const yy = vShape.x, hh = vShape.y, alpha = vShape.z
      const n = normalize(vNormal)
      const toEye = normalize(cameraPosition.sub(positionWorld))
      // Dust along the sight line through a round column: none at the silhouette.
      const through = abs(dot(n, toEye))
      const rise = smoothstep(0.6, 2, hh) // out of the ground with no line, the collar skimming it
      const collar = float(1).add(u.form.x.mul(exp(hh.negate().div(u.shape.w))))
      const top = float(1).sub(smoothstep(u.form.w, 1, yy)) // no cap
      // Densest in the lower third and the collar, thinning with height.
      const body = float(1).sub(u.body.mul(smoothstep(0.2, 0.95, yy)))
      const low = smoothstep(0, max(u.mood.x, 0.001), yy) // the faint take rises into view over its lower part
      const n1 = fastNoise3(streak), n2 = fastNoise3(streak.mul(2.7).add(vec3(5.2, 1.3, 7.9)))
      const wisp = clamp(n1.mul(0.55).add(n2.mul(0.3)).add(0.5), 0, 1)
      const dust = mix(float(1).sub(u.mood.y), float(1).add(u.mood.y.mul(0.5)), wisp)
      // At night the dust is harder to see as well as dimmer.
      const night = mix(u.light.z, float(1), smoothstep(-0.05, 0.15, u.sunDir.y))
      return clamp(u.mood.z.mul(through).mul(rise).mul(collar).mul(top).mul(body).mul(low).mul(dust).mul(alpha).mul(night), 0, 0.75)
    })()

    this.material.colorNode = Fn(() => {
      const n = normalize(vNormal)
      const L = u.sunDir
      // Translucent dust: lit side brighter, the far side still lit through the column. The forward
      // glow is held to about the sunlit ground's own brightness at its peak (weather.dustDevilGlow 1).
      const wrap = dot(n, L).mul(0.5).add(0.5)
      const cosT = dot(normalize(positionWorld.sub(cameraPosition)), L)
      const g = 0.55, g2 = g * g
      const phase = float((1 - g2) / (4 * Math.PI)).div(pow(float(1 + g2).sub(cosT.mul(2 * g)), 1.5))
      const sunLit = (u.sunCol as N).mul(wrap.mul(0.4).add(0.6).mul(1 / Math.PI).add(phase.mul(u.light.y).mul(0.5)))
      // Light scattered in from the whole sky keeps the shaded side's body: never near black.
      const ambient = (u.sunCol as N).mul(0.22).add(vec3(0.006, 0.005, 0.004))
      return (u.colour as N).mul(sunLit.add(ambient)).mul(u.light.x)
    })()
  }

  /** Applies the chosen take and the registry's live values to the uniforms. */
  private applyLook(): void {
    const look = DEVIL_LOOKS[Math.min(3, Math.max(1, Math.round(dustDevilLook.value))) - 1]
    const u = this.u
    ;(u.shape.value as THREE.Vector4).set(look.height, look.radius, look.skirt, look.collar)
    ;(u.form.value as THREE.Vector4).set(look.collarDensity, look.lean, look.flare, look.topFade)
    ;(u.mood.value as THREE.Vector4).set(look.lowFade, look.streaks, look.opacity * dustDevilOpacity.value, dustDevilSpin.value)
    ;(u.colour.value as THREE.Color).setRGB(look.colour[0], look.colour[1], look.colour[2])
    ;(u.light.value as THREE.Vector3).set(dustDevilBrightness.value, dustDevilGlow.value, 0.35)
    u.body.value = look.thin
    const d = this.sun.sunDirection
    if (Number.isFinite(d.x) && Number.isFinite(d.y) && Number.isFinite(d.z) && d.lengthSq() > 0) (u.sunDir.value as THREE.Vector3).copy(d).normalize()
    const c = this.sun.sunColor
    if (Number.isFinite(c.r) && Number.isFinite(c.g) && Number.isFinite(c.b)) (u.sunCol.value as THREE.Color).copy(c)
  }

  /** Whether devils can be drawn on this world now. */
  active(): boolean {
    return dustDevilsActive(terrainLook.value, weatherDustDevils.value) && dustDevilCount.value > 0
  }

  /**
   * For capture tools: holds this client's devils at one moment of the shared clock (null: live).
   * Only the devils are held; nothing else in the game, and no other player, is affected.
   */
  hold(t: number | null): void { this.held = t !== null && Number.isFinite(t) ? t : null }
  /** The moment the devils are drawn at: the shared room clock, or the held moment. */
  now(): number { return this.held ?? weatherTime() }

  /** For capture tools: the devils a camera at (x, z) would draw at moment t, by the live settings. */
  devilsAt(x: number, z: number, t = this.now(), max = Math.min(DEVIL_INSTANCES, Math.round(dustDevilCount.value))): Devil[] {
    currentWindFrame(this.terrain as never, this.wind)
    const me = this.player(), out: Devil[] = []
    devilsNear(this.terrain, {
      seed: worldSeed.value, time: t, camX: x, camZ: z, range: dustDevilRange.value, max,
      sea: seaLevel(), heading: this.heading, playerX: me?.x, playerZ: me?.z,
    }, out)
    return out
  }

  /** For capture tools: world points that bound a devil as drawn with the current look. */
  boundsOf(d: Devil): [number, number, number][] {
    return devilBounds(d, DEVIL_LOOKS[Math.min(3, Math.max(1, Math.round(dustDevilLook.value))) - 1])
  }

  update(): void {
    if (!this.active()) {
      if (this.mesh.visible || this.mesh.count) { this.mesh.visible = false; this.mesh.count = 0 }
      return
    }
    const cam = this.game.camera.position
    currentWindFrame(this.terrain as never, this.wind)
    const me = this.player()
    const n = devilsNear(this.terrain, {
      seed: worldSeed.value, time: this.now(), camX: cam.x, camZ: cam.z,
      range: dustDevilRange.value, max: Math.min(DEVIL_INSTANCES, Math.round(dustDevilCount.value)),
      sea: seaLevel(), heading: this.heading, playerX: me?.x, playerZ: me?.z,
    }, this.devils)
    this.write(n)
    this.applyLook()
  }

  private write(n: number): void {
    const a0 = this.a0.array as Float32Array, a1 = this.a1.array as Float32Array
    const a2 = this.a2.array as Float32Array, a3 = this.a3.array as Float32Array
    let k = 0
    for (let i = 0; i < n; i++) {
      const d = this.devils[i]
      // A broken value draws nothing rather than a streak to infinity.
      if (!finiteDevil(d)) continue
      const o = k * 4
      a0[o] = d.x; a0[o + 1] = d.y; a0[o + 2] = d.z; a0[o + 3] = d.height
      a1[o] = d.radius; a1[o + 1] = d.lean; a1[o + 2] = d.dirX; a1[o + 3] = d.dirZ
      a2[o] = d.slopeX; a2[o + 1] = d.slopeZ; a2[o + 2] = Math.min(1, Math.max(0, d.alpha)); a2[o + 3] = d.seed
      a3[o] = d.age; a3[o + 1] = d.seed < 0.5 ? -1 : 1; a3[o + 2] = 0; a3[o + 3] = 0
      k++
    }
    this.mesh.count = k
    this.mesh.visible = k > 0
    if (k) for (const a of [this.a0, this.a1, this.a2, this.a3]) {
      a.clearUpdateRanges()
      a.addUpdateRange(0, k * 4)
      a.needsUpdate = true
    }
  }

  /**
   * The covered sweep draws this mesh so its pipeline is built before play. With no devil live at
   * that moment one invisible instance (alpha 0, well out of sight) is drawn; the next update sets
   * the real ones. Only on Mars with the preview on: every other world prepares nothing new.
   */
  *precompileMeshes(): Iterable<THREE.Mesh> {
    if (!dustDevilsActive(terrainLook.value, weatherDustDevils.value)) return
    if (this.mesh.count === 0) {
      const cam = this.game.camera.position
      const a0 = this.a0.array as Float32Array, a1 = this.a1.array as Float32Array, a2 = this.a2.array as Float32Array
      a0[0] = cam.x; a0[1] = cam.y - 1e4; a0[2] = cam.z; a0[3] = 1
      a1[0] = 1; a1[1] = 0; a1[2] = 1; a1[3] = 0
      a2[0] = 0; a2[1] = 0; a2[2] = 0; a2[3] = 0
      for (const a of [this.a0, this.a1, this.a2, this.a3]) a.needsUpdate = true
      this.mesh.count = 1
    }
    yield this.mesh
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  dispose(): void {
    unregisterAcrossWater(this.mesh)
    this.mesh.removeFromParent()
    this.mesh.dispose()
    this.mesh.geometry.dispose()
    this.material.dispose()
  }
}
