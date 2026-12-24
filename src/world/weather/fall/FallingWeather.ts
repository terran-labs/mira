/**
 * Snow, rain, ash and ice crystals falling round the camera (#954).
 *
 * One instanced draw and no uploads in play, as the motes under water are (water/motes.ts). Each flake
 * has a fixed place in a box of the world that repeats round the lens, so it stays put as you move and
 * the air is full from the first frame: nothing has to fall in from above before a film can start. Three
 * boxes, each twice the last, put some flakes close enough to see singly and the rest out to 40 m. They are
 * centred ahead of the lens, so half of what is drawn is in view, and turning the lens moves no flake.
 * Previews 2 and 3 add a second draw, a few wide soft curtains 25 to 70 m off, which is what makes a far
 * valley side go dim. They are drawn only where they can have a soft edge against what they meet and leave
 * the picture behind them alone (`curtains`, below): phones, Safari and WebGL 2 have flakes and no curtains.
 *
 * What the temporal pass does with them: a flake is small and its vertices are placed by its shader, so it
 * rejects the picture's history as every particle does (CurvedVelocity) and cannot smear. A curtain covers
 * a third of the screen, and doing the same there would leave the whole valley behind it unsmoothed, so it
 * leaves the motion of what is behind it alone (keepVelocity), which only WebGPU can do.
 *
 * What falls is a row of looks.ts. The numbers that differ between worlds are uniforms, so every world
 * draws with the same two shaders and a change of planet builds nothing.
 *
 * It answers the world's one weather at the camera (weatherState.ts) and never pushes back: no force, no
 * grip, no change to water or ground. With `weather.fall` at 0, or at a graphics level that draws none of
 * it, there is no mesh, no material and no voice.
 */
import * as THREE from 'three/webgpu'
import {
  Fn, If, abs, attribute, cameraPosition, cross, dot, float, floor, fract, int, ivec2, length, max, min, mix, normalize, positionGeometry,
  renderGroup, select, sin, smoothstep, step, time, uniform, uv, vec3, vec4,
} from 'three/tsl'
import { worldSeed } from '../../../../shared/params'
import { recipeIdForLook } from '../../../../shared/recipes'
import { nearestImage } from '../../../../shared/wrap'
import { type CavernSample, cavernAcousticsAt } from '../../../audio/CavernAcoustics'
import type { AudioTerrain } from '../../../audio/WorldAudio'
import type { Game, System } from '../../../core/Game'
import { midPassCopyAllowed } from '../../../core/midPassCopy'
import { retire } from '../../../core/retire'
import { keepVelocity } from '../../../fx/post/keepVelocity'
import { createSoftDepthTexture, softParticleDepthFactor, softParticlesActiveNow } from '../../../fx/softDepth'
import { applyCurve } from '../../curve'
import type { Environment } from '../../Environment'
import { seaLevel } from '../../seaLevel'
import type { Terrain } from '../../Terrain'
import { terrainSnowHeight } from '../../terrain/alpineIce'
import type { TerrainData } from '../../terrain/generate'
import { terrainLook } from '../../terrain/settings'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import { waterFieldParams } from '../../water/localSurface'
import { type CockpitVolume, type CutoutSubject, cockpitDistance, cockpitVolumeOf } from '../../water/vehicleCutout'
import { FIELD_DRY, FIELD_SEA_OFFSET, waterFieldTex } from '../waterLevelMap'
import { prevailingWindBaseHeading, prevailingWindHeading, prevailingWindStrength, weatherTime } from '../wind'
import { type WeatherState, activeWeather, emptyWeather } from '../weatherState'
import { type AshField, ashField, ashShare } from './ashFall'
import { AHEAD, GRADES, LAYERS, type Squalls, VEIL_TALL, VEIL_WIDE, carry, fittedBox, squallShare, squallsAt } from './fallMath'
import { fallNow } from './fallNow'
import { type FallLook, type FallPlace, fallAmount, fallLookFor } from './looks'
import {
  fallCount, fallHold, fallOpacity, fallSize, fallSpeed, fallSquall, fallSquallLength, fallStreak, fallVeilOpacity, fallVeils, weatherFall,
} from './params'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any // TSL node

/** Smallest a flake is drawn, as an angle: about a pixel. A smaller one is drawn this wide and dimmed for it. */
const PIXEL = 0.0016
/** Longest streak, metres. */
const STREAK_MOST = 0.9
/** Metres from the lens over which a flake comes to show: one closer would be a blot. */
const LENS_CLEAR = [0.8, 2.6] as const
/**
 * From the driver's seat, how far under level what falls begins to be lost behind the nose, and is gone, as a slope
 * in the vehicle's own frame. The body is drawn see-through from there (rideVisibility.ts), so depth cannot hide
 * what falls beyond it, and a streak running on below the glass reads as rain in the cabin. A body is longer than it
 * is wide, so to the side the slopes are NOSE_SIDE times as steep. Read off the buggy's seat (24 December 2026): its
 * nose begins at 0.19 straight ahead, 36 and 48 degrees to each side, by this rule.
 */
const NOSE = [0.19, 0.3] as const, NOSE_SIDE = 1.61
/** Metres over the water in which a streak fades out, so its end is no hard line, and a height under any world's water. */
const WATER_SOFT = 0.06, NO_WATER = -1e4
/** Seconds the fall takes to follow the weather, and the camera's speed to settle. */
const EASE_SECONDS = 1.5, CAMERA_SECONDS = 0.08
/** A camera that moves faster than this was carried or cut, metres a second. */
const CAMERA_MOST = 400
/** Metres in front of a surface over which a curtain fades out, and over the sea and under the cloud's top. */
const CURTAIN_SOFT = 14, CURTAIN_FOOT = 10, CURTAIN_HEAD = 30
/**
 * After the water, and after the cloud and fog the game lays over the scene partway through (CloudBackdrop.ts
 * afterWater: whatever is over -1.25 comes later), or cloud behind a flake would cover it. Before the see-through
 * parts of vehicles (-1 and up), so glass tints what falls behind it. A far flake inside thick cloud is not dimmed
 * by the cloud in front of it: that is accepted, since the cure is a cloud march in every flake's pixel.
 */
export const FLAKE_ORDER = -1.1, VEIL_ORDER = -1.2

/** What the system reads of the sky. */
export type FallSky = Pick<Environment, 'horizonColor' | 'sunColor' | 'lightDirection'>
type FallGame = Pick<Game, 'scene' | 'camera'> & { backend?: Game['backend']; quality?: Pick<Game['quality'], 'preparePostChange'>; readonly isApplyingQuality?: boolean }

/** Added to the preview's number in what is built (`FallingWeather.built`) when the curtains are there too. */
const WITH_CURTAINS = 10

/** A quad drawn many times. `kind`: rank, which box (a share, set against the look's), speed grade, and one number of its own. */
function instances(count: number, seedFrom: number): THREE.InstancedBufferGeometry {
  const plane = new THREE.PlaneGeometry(1, 1)
  const g = new THREE.InstancedBufferGeometry().copy(plane as unknown as THREE.InstancedBufferGeometry)
  plane.dispose()
  const place = new Float32Array(count * 4), kind = new Float32Array(count * 4)
  let s = seedFrom >>> 0
  const next = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296)
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < 4; k++) place[i * 4 + k] = next()
    // Ranked evenly, so a light fall is fewer flakes all through the air, whatever the count drawn.
    kind[i * 4] = (i * 0.61803398875) % 1
    kind[i * 4 + 1] = next()
    kind[i * 4 + 2] = (2 + Math.min(GRADES - 1, Math.floor(next() * GRADES))) / GRADES
    kind[i * 4 + 3] = next()
  }
  g.setAttribute('fallPlace', new THREE.InstancedBufferAttribute(place, 4))
  g.setAttribute('fallKind', new THREE.InstancedBufferAttribute(kind, 4))
  g.instanceCount = 1
  return g
}

export class FallingWeather implements System {
  private flakes: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.MeshBasicNodeMaterial> | null = null
  private veils: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.MeshBasicNodeMaterial> | null = null
  /** What is built: 0 nothing, or the preview's number, and WITH_CURTAINS more with the curtains. */
  private built = 0
  /** What waits behind the veil, or -1, and the setting that was last asked for. */
  private queued = -1
  private setting = 0
  private amount = 0
  private started = false
  private disposed = false
  private readonly last = { x: 0, y: 0, z: 0 }
  private readonly carried = { x: 0, y: 0, z: 0 }
  private readonly here = emptyWeather()
  private readonly place: FallPlace = { rain: 0, cover: 0, top: 0, ash: 0, y: 0, snowLine: Infinity, enclosure: 0, submerged: false }
  /** Where the ash comes from, and the vents it was worked out from: a terrain built again has new ones. */
  private ash: AshField | null = null
  private ashVents: unknown = null
  private readonly cavern: CavernSample = { enclosure: 0, scale: 0, hasCrystals: 0 }
  private readonly squalls: Squalls = { ax: 0, az: 0, bx: 0, bz: 0, phaseA: 0, phaseB: 0 }
  private readonly inverse = new THREE.Matrix4()
  private readonly eye = new THREE.Vector3()
  private readonly dryBox = new THREE.Vector4()
  private readonly dryOffset = new THREE.Vector4()
  private readonly u = {
    /** Amount, near box edge, opacity, curtain opacity. */
    fall: uniform(new THREE.Vector4(0, 12, 1, 0)),
    carried: uniform(new THREE.Vector3()),
    /** The air's motion as the flakes follow it, less the camera's own; w the fall speed. */
    flow: uniform(new THREE.Vector4()),
    /** Diameter, how much it varies, sideways wander, its rate. */
    form: uniform(new THREE.Vector4(0.02, 1, 0.3, 1)),
    /** Share in the nearest box and in the nearest two, and how far a flake narrows as it turns over. */
    spread: uniform(new THREE.Vector3(1, 1, 0)),
    /** Where the boxes are centred from the lens, as a share of their edge. */
    ahead: uniform(new THREE.Vector3()),
    /** Seconds of streak, glint, share that glow, and brightness toward the light. */
    shine: uniform(new THREE.Vector4()),
    colour: uniform(new THREE.Vector3(1, 1, 1)),
    ember: uniform(new THREE.Vector3()),
    /** The light the flakes return: the sky's, and the sun or moon's. */
    sky: uniform(new THREE.Vector3()),
    sun: uniform(new THREE.Vector3()),
    toLight: uniform(new THREE.Vector3(0, 1, 0)),
    /** The liquid's height at the camera or the sea's, the higher (x), for `waterUnder`, and the top of the cloud or the ash, over which nothing falls (y). */
    between: uniform(new THREE.Vector2(-1e9, 1e9)),
    waves: uniform(new THREE.Vector4()),
    /** Phases of the two waves, and how far it clears between them. */
    phases: uniform(new THREE.Vector3()),
    /** The curtains' lean: which way they fall, a unit vector. */
    lean: uniform(new THREE.Vector3(0, -1, 0)),
  }
  /** The lens in the vehicle's own frame, and 1 while it is in the closed cockpit. */
  private readonly drySeat = new THREE.Vector4()
  private readonly dry: { inverse: N; box: N; offset: N; seat: N }

  constructor(
    private readonly game: FallGame,
    private readonly terrain: Terrain,
    private readonly sky: FallSky,
    /** The vehicle the player drives, whose closed cockpit nothing falls into. */
    private readonly vehicle: () => CutoutSubject | null | undefined = () => null,
    private readonly weather: () => Pick<WeatherState, 'at'> | null = activeWeather,
  ) {
    for (const node of Object.values(this.u)) (node as N).setGroup(renderGroup)
    const held = (value: THREE.Matrix4 | THREE.Vector4): N => (uniform(value as THREE.Vector4) as N).setGroup(renderGroup)
    this.dry = { inverse: held(this.inverse), box: held(this.dryBox), offset: held(this.dryOffset), seat: held(this.drySeat) }
    // Read as the frame is drawn, after the vehicle has moved: a frame late, a fast cockpit lets flakes in. Once, for all four.
    this.dry.inverse.onRenderUpdate(() => { this.refreshCockpit() })
    this.adopt()
  }

  /** What is drawn now, for tools and tests. */
  get meshes(): THREE.Mesh[] { return [this.flakes, this.veils].filter((m): m is NonNullable<typeof m> => m !== null) }

  // ---------------------------------------------------------------------------------------
  // Built only when asked for
  // ---------------------------------------------------------------------------------------

  /** Whether this page can draw a curtain. The quality table has a column for phones and none for Safari or WebGL 2. */
  private get curtains(): boolean { return this.game.backend !== 'webgl' && midPassCopyAllowed() }

  /** The preview that is built, 0 for none. */
  private get step(): number { return this.built % WITH_CURTAINS }

  /**
   * What should be built, as `built` counts it. A level that draws none of a thing never builds it. One that
   * was built for a higher level stays, unseen and unheard, so the climb back in play builds nothing in view.
   */
  private wanted(): number {
    const step = Math.round(weatherFall.value), same = step === this.step
    if (!(step > 0) || !(fallCount.value > 0 || same && this.flakes)) return 0
    return step + (step >= 2 && this.curtains && (fallVeils.value > 0 || same && this.veils) ? WITH_CURTAINS : 0)
  }

  /** Take the settings as they stand. Called at the start and behind the veil, never in view. */
  private readonly adopt = (): void => {
    this.queued = -1
    if (this.disposed) return
    this.setting = Math.round(weatherFall.value)
    this.build(this.wanted())
  }

  /** Nothing to do for what is already there: two changes behind one veil build once. */
  private build(wanted: number): void {
    if (wanted === this.built) return
    const step = wanted % WITH_CURTAINS, seed = (worldSeed.value | 0) * 7919 + 977
    if (step !== this.step) this.clear()
    this.built = wanted
    fallNow.built = step > 0
    if (step <= 0) return
    if (!this.flakes) {
      this.flakes = this.add('falling-flakes', instances(fallCount.def.max ?? 16000, seed), this.flakeMaterial(step), FLAKE_ORDER)
      this.started = false
    }
    if (wanted >= WITH_CURTAINS) this.veils ??= this.add('falling-curtains', instances(fallVeils.def.max ?? 32, seed + 1), this.veilMaterial(step), VEIL_ORDER)
  }

  /** A climbed level that draws what the one before did not: built now, under the climb's own cover. */
  prepareClimb(): void { this.adopt() }

  /** Put a change of the settings behind the veil, once. */
  private follow(): void {
    const wanted = this.wanted(), setting = Math.round(weatherFall.value)
    if (wanted === this.built || wanted === this.queued) return
    // A level on its way up comes to `prepareClimb` in a moment, still covered.
    if (setting === this.setting && this.game.isApplyingQuality) return
    // `queued` can stick: Game.prepareManualQuality leaves without calling `apply` when it is cancelled in its first
    // two frames (the page closing, or the Diagnostics performance check stopped). This change is then not asked for
    // again until the setting moves or the next level change comes to `prepareClimb`. The cure belongs there, not here.
    this.setting = setting; this.queued = wanted
    const veil = this.game.quality?.preparePostChange
    if (veil) veil.call(this.game.quality, 'Applying falling weather', this.adopt)
    else this.adopt()
  }

  private add(name: string, geometry: THREE.InstancedBufferGeometry, material: THREE.MeshBasicNodeMaterial, order: number) {
    applyCurve(material)
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = name
    mesh.frustumCulled = false
    mesh.castShadow = mesh.receiveShadow = false
    mesh.renderOrder = order
    mesh.visible = false
    registerAcrossWater(mesh, 'above')
    this.game.scene.add(mesh)
    return mesh
  }

  private clear(): void {
    for (const mesh of this.meshes) {
      unregisterAcrossWater(mesh)
      mesh.removeFromParent()
      mesh.geometry.dispose()
      ;(mesh.material as THREE.Material).dispose()
      retire(mesh)
    }
    this.flakes = this.veils = null
    this.built = 0
    fallNow.amount = 0
    fallNow.look = null
    fallNow.built = false
  }

  // ---------------------------------------------------------------------------------------
  // Shaders
  // ---------------------------------------------------------------------------------------

  /**
   * 1 outside the driven vehicle's closed cockpit, 0 in it (vehicleCutout.ts cockpitDistance, which keeps to
   * liquid), and with the lens in it, 0 for what is seen through the nose (NOSE). `local` is a place in the
   * vehicle's own frame. Asked of the pixel and never of the flake: at speed a streak is up to 0.9 m long, and
   * one centred outside the glass would be seen inside the car.
   */
  private outsideCockpit(local: N): N {
    const { box, offset, seat } = this.dry
    return Fn(() => {
      const keep = float(1).toVar()
      If(box.w.greaterThan(0.5), () => {
        const q: N = abs(local.sub(offset.xyz)).sub(box.xyz.sub(offset.w)).toVar()
        const d = length(max(q, vec3(0))).add(min(max(q.x, max(q.y, q.z)), 0)).sub(offset.w)
        keep.assign(smoothstep(0, 0.1, d))
        const out: N = abs(local.xz.sub(seat.xz)).toVar()
        const down = seat.y.sub(local.y).div(max(max(out.x.mul(NOSE_SIDE), out.y), 0.01))
        keep.mulAssign(float(1).sub(smoothstep(NOSE[0], NOSE[1], down).mul(seat.w)))
      })
      return keep
    })()
  }

  /** The fall at a place: all of it, or thick and thin with the squalls. fallMath.ts squallShare is this. */
  private amountAt(at: N, step: number): N {
    const amount = this.u.fall.x as N
    if (step < 3) return amount
    const w = this.u.waves as N, p = this.u.phases as N
    const wave = sin(at.x.mul(w.x).add(at.z.mul(w.y)).sub(p.x)).add(sin(at.x.mul(w.z).add(at.z.mul(w.w)).sub(p.y)).mul(0.4))
    return amount.mul(float(1).sub(p.z.mul(float(1).sub(smoothstep(-0.6, 0.8, wave)))))
  }

  /**
   * The water's height at flat world `xz`, or `dry` where there is none: what a flake stops at. One whole-texel
   * read of the water field (waterLevelMap.ts), the nearest 4 m cell and not the four blended, because a lake is
   * level and only a river slopes. For the vertex stage. What it does not know:
   *   - waves: it is the water at rest;
   *   - lava: that is drawn solid, so what falls behind its surface is hidden by depth;
   *   - frozen inland water: it is in no cell, so a flake can still show through see-through river ice;
   *   - a world without the field, the labs: there the height at the camera stands for everywhere.
   */
  private waterUnder(xz: N, dry: N): N {
    return Fn(() => {
      const level = float(this.u.between.x as N).toVar()
      If(waterFieldParams.x.greaterThan(0.5), () => {
        const res = waterFieldParams.y
        const cell = min(floor(fract(xz.mul(waterFieldParams.z).add(0.5)).mul(res)), res.sub(1)).toVar()
        const said = waterFieldTex.load(ivec2(int(cell.x), int(cell.y))).x.toVar()
        level.assign(select(said.greaterThan(FIELD_DRY / 2), said.sub(select(said.greaterThan(FIELD_SEA_OFFSET / 2), float(FIELD_SEA_OFFSET), float(0))), dry))
      })
      return level
    })()
  }

  /** Light a small white thing sends the lens from `view`, the way the lens looks at it. */
  private lit(view: N): N {
    const u = this.u
    const toward = max(dot(view, u.toLight as N), 0).toVar()
    const toward2 = toward.mul(toward).toVar()
    const halo = toward2.mul(toward2).mul(toward2).mul((u.shine as N).w)
    return (u.sky as N).add((u.sun as N).mul(halo.add(1)))
  }

  private flakeMaterial(step: number): THREE.MeshBasicNodeMaterial {
    const u = this.u as Record<string, N>
    const seat = attribute('fallPlace', 'vec4') as N, kind = attribute('fallKind', 'vec4') as N
    const scale = select(kind.y.lessThan(u.spread.x), float(LAYERS[0]), select(kind.y.lessThan(u.spread.y), float(LAYERS[1]), float(LAYERS[2])))
    const box = u.fall.y.mul(scale).toVar()
    // Where it is: its home in the box, carried by the air, wrapped into the box ahead of the lens.
    const moved = seat.xyz.mul(box).add(vec3(u.carried.x, u.carried.y.mul(kind.z).negate(), u.carried.z))
    const wander = vec3(sin(time.mul(u.form.w).add(seat.w.mul(43))) as N, 0, sin(time.mul(u.form.w).mul(0.83).add(seat.w.mul(71))) as N).mul(u.form.z)
    const within: N = fract(moved.sub(cameraPosition).div(box).sub(u.ahead)).sub(0.5).toVar()
    const local = within.add(u.ahead).mul(box).add(wander).toVar()
    const away = max(length(local), 0.001).toVar()
    const at = cameraPosition.add(local).toVar()
    const water = this.waterUnder(at.xz, float(NO_WATER)).toVar()
    // How much of it shows: gone before the box's edge and at the lens, and only its share of a light fall.
    const show = Fn(() => {
      const out = float(0).toVar()
      const side: N = abs(within).toVar()
      const edge = smoothstep(LENS_CLEAR[0], LENS_CLEAR[1], away).mul(float(1).sub(smoothstep(0.4, 0.5, max(side.x, max(side.y, side.z))))).toVar()
      // A streak shows while any of it can be over the water; the pixel ends it at the surface. Asked ahead of the branch:
      // three writes what it first meets in a branch out again outside it, and that would read the water twice.
      const dry = step01(water, at.y.add(STREAK_MOST / 2)).toVar()
      If(edge.greaterThan(0.001), () => {
        const amount = this.amountAt(at, step).mul(1.12).toVar()
        const ranked = smoothstep(kind.x, kind.x.add(0.12), amount)
        out.assign(edge.mul(ranked).mul(dry).mul(step01(at.y, u.between.y)))
      })
      return out
    })().toVar()
    // Its own size, or a pixel with the light spread over it, narrower as it turns over, and the streak its motion past
    // the lens draws.
    const own = u.form.x.mul(kind.w.mul(u.form.y).add(1)).toVar()
    const wide = max(own, away.mul(PIXEL)).toVar()
    const turned = float(1).sub(u.spread.z.mul(float(1).sub(abs(sin(time.mul(u.form.w).mul(1.7).add(seat.w.mul(97))) as N)))).toVar()
    const slim = max(own.mul(turned), away.mul(PIXEL))
    const past = vec3(u.flow.x, u.flow.y.sub(u.flow.w.mul(kind.z)), u.flow.z).toVar()
    const pace = max(length(past), 0.0001).toVar()
    const path = past.div(pace)
    const toLens = local.div(away).negate().toVar()
    const side = normalize(cross(path, toLens).add(vec3(1e-4, 0, 1e-4))).toVar()
    const along = cross(toLens, side).toVar()
    const run = min(pace.mul(u.shine.x), STREAK_MOST).mul(abs(dot(path, along))).toVar()

    const material = soft()
    // One that does not show has no area, so it costs no fragment.
    const drawn = step01(0.002, show)
    const corner = positionGeometry as N
    const spot = at
      .add(side.mul(corner.x.mul(slim).mul(2)).mul(drawn))
      .add(along.mul(corner.y.mul(wide.mul(2).add(run))).mul(drawn)).toVar()
    material.positionNode = spot
    // Even across the quad, so what reaches the pixel is its own exact place in the vehicle's frame, with no matrix sum
    // there, and its own height over the water.
    const there = vec4(this.dry.inverse.mul(vec4(spot, 1)).xyz, spot.y.sub(water)).toVarying('vFallThere') as N
    const solid = show.mul(u.fall.z).mul(own.div(wide)).mul(wide.div(wide.add(run)).sqrt().sqrt())
    const shine: N = Fn(() => {
      const light = this.lit(toLens.negate()).toVar()
      const rgb = u.colour.mul(light).mul(turned.mul(0.5).add(0.5)).toVar()
      const more = float(1).toVar()
      If(u.shine.y.greaterThan(0), () => {
        // A flash as a flat crystal turns through the light: brief, and never two in step.
        const turn = max(sin(time.mul(seat.w.mul(2.6).add(1.7)).add(kind.w.mul(97))), 0).toVar()
        const t2 = turn.mul(turn), t4 = t2.mul(t2).toVar(), flash = t4.mul(t4).mul(t4).mul(u.shine.y).toVar()
        rgb.addAssign(light.mul(flash))
        more.addAssign(flash)
      })
      If(kind.w.lessThan(u.shine.z), () => { rgb.addAssign(u.ember.mul(sin(time.mul(1.7).add(seat.w.mul(60))).mul(0.3).add(0.7))) })
      return vec4(min(rgb, vec3(8)) as N, more as N)
    })().toVar()
    const colour = vec4(shine.xyz, solid.mul(shine.w).min(1)).toVarying('vFall') as N
    // A soft round, or drawn out: thickest in the middle, and nothing by the edge of its quad.
    const from = uv().sub(0.5).mul(2).toVar(), body = max(float(1).sub(dot(from, from)), 0).toVar()
    material.colorNode = colour.xyz
    material.opacityNode = colour.w.mul(body.mul(body).mul(body)).mul(this.outsideCockpit(there.xyz)).mul(smoothstep(0, WATER_SOFT, there.w))
    return material
  }

  private veilMaterial(step: number): THREE.MeshBasicNodeMaterial {
    const u = this.u as Record<string, N>
    const seat = attribute('fallPlace', 'vec4') as N, kind = attribute('fallKind', 'vec4') as N
    const box = vec3(u.fall.y.mul(VEIL_WIDE), u.fall.y.mul(VEIL_TALL), u.fall.y.mul(VEIL_WIDE))
    // Curtains sink at a third of the pace of what is in them: a far sheet of snow is seen to drift.
    const moved = seat.xyz.mul(box).add(vec3(u.carried.x, u.carried.y.mul(1 / GRADES).negate(), u.carried.z))
    const local = fract(moved.sub(cameraPosition).div(box)).sub(0.5).mul(box).toVar()
    const flat = max(length(local.xz), 0.001).toVar()
    const at = cameraPosition.add(local).toVar()
    // A curtain is too wide for one place to speak for. Over dry ground it still ends at the sea, or at the camera's own water.
    const water = this.waterUnder(at.xz, u.between.x).toVar()
    const show = Fn(() => {
      const ring = smoothstep(20, 34, flat).mul(float(1).sub(smoothstep(54, 72, flat))).mul(float(1).sub(smoothstep(10, 24, abs(local.y))))
      // One wholly over the top or under the sea draws nothing; its fragments fade the rest, below.
      const some = step01(at.y, u.between.y.add(26 + CURTAIN_HEAD / 3)).mul(step01(water, at.y.add(26)))
      return ring.mul(this.amountAt(at, step)).mul(u.fall.w).mul(some)
    })().toVar()
    const toLens = vec3(local.x.div(flat).negate(), 0, local.z.div(flat).negate()).toVar()
    const side = normalize(cross(u.lean, toLens).add(vec3(1e-4, 0, 1e-4)))
    const corner = positionGeometry as N, drawn = step01(0.002, show)
    const material = soft()
    keepVelocity(material)
    const upright = u.lean.mul(corner.y.mul(seat.w.mul(16).add(36))).toVar()
    material.positionNode = at
      .add(side.mul(corner.x.mul(kind.w.mul(28).add(56))).mul(drawn))
      .sub(upright.mul(drawn))
    const colour = vec4(u.colour.mul(this.lit(toLens.negate())), show).toVarying('vCurtain') as N
    // Two numbers of its own, then how far this part of it is over the sea and under the top.
    const height = at.y.sub(upright.y)
    const own = vec4(kind.w, seat.w, height.sub(water), u.between.y.sub(height)).toVarying('vCurtainOwn') as N
    const depth = createSoftDepthTexture()
    material.colorNode = colour.xyz
    material.opacityNode = Fn(() => {
      const q = uv().sub(0.5).mul(2).toVar()
      const out = float(0).toVar()
      // Wide, faint and with no bright middle: one that is narrower or stronger reads as a pale column standing in the sky.
      const body = float(1).sub(smoothstep(0, 1, length(q)))
        .mul(smoothstep(0, CURTAIN_FOOT, own.z)).mul(smoothstep(-CURTAIN_HEAD / 3, CURTAIN_HEAD, own.w)).toVar()
      // Long soft wisps down the fall that bend and part: two waves across it, the wider one bent along its length.
      If(body.greaterThan(0.002), () => {
        const bend = sin(q.y.mul(2.3).add(own.x.mul(17)).add(time.mul(0.3))).mul(1.4)
        const wisps = sin(q.x.mul(6.5).add(own.y.mul(40)).add(bend)).add(sin(q.x.mul(15).sub(q.y.mul(1.7)).add(own.x.mul(90)).add(time.mul(0.45))).mul(0.55))
        // No line where it meets a hillside: it thins to nothing as it comes up to one.
        const edge = softParticleDepthFactor(float(CURTAIN_SOFT), { depthTex: depth, nearFade: false, minRange: 1, maxRange: CURTAIN_SOFT, includeDepthRead: true })
        out.assign(body.mul(mix(0.6, 1, smoothstep(-0.7, 1.4, wisps))).mul(edge).mul(colour.w))
      })
      return out
    })()
    return material
  }

  private refreshCockpit(): void {
    const vehicle = this.vehicle()
    const volume: CockpitVolume | null = !vehicle ? null : typeof vehicle.cockpitCutout === 'function' ? vehicle.cockpitCutout() : cockpitVolumeOf(vehicle.kind)
    this.dryBox.w = this.drySeat.w = 0
    if (!vehicle || !volume) return
    this.inverse.copy(vehicle.object.matrixWorld).invert()
    let sum = 0
    for (const e of this.inverse.elements) sum += Math.abs(e)
    if (!Number.isFinite(sum) || sum === 0) return
    this.dryBox.set(volume.half[0], volume.half[1], volume.half[2], 1)
    this.dryOffset.set(volume.centre[0], volume.centre[1], volume.centre[2], volume.radius)
    const eye = this.eye.setFromMatrixPosition(this.game.camera.matrixWorld).applyMatrix4(this.inverse)
    // A hand's breadth more than the volume, which sits inside the glass.
    const seated = cockpitDistance(eye.x, eye.y, eye.z, volume) < 0.1
    this.drySeat.set(eye.x, eye.y, eye.z, seated ? 1 : 0)
  }

  // ---------------------------------------------------------------------------------------
  // Each frame
  // ---------------------------------------------------------------------------------------

  update(dt: number): void {
    if (this.disposed) return
    this.follow()
    if (!this.flakes) return
    const look = fallLookFor(recipeIdForLook(terrainLook.value)), weather = this.weather()
    const cam = this.game.camera.position, count = Math.min(fallCount.def.max ?? 0, Math.round(fallCount.value))
    // None drawn is none heard.
    if (!look || !weather || !(count > 0) || !Number.isFinite(cam.x) || !Number.isFinite(cam.y) || !Number.isFinite(cam.z)) { this.hide(); return }
    const frame = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0
    const wrap = this.terrain.wrapSize
    const w = weather.at(cam.x, cam.z, undefined, this.here, cam.y)

    // The camera's own speed, which draws the flakes out as it drives through them.
    const dx = cam.x - (wrap ? nearestImage(this.last.x, cam.x, wrap) : this.last.x), dy = cam.y - this.last.y
    const dz = cam.z - (wrap ? nearestImage(this.last.z, cam.z, wrap) : this.last.z)
    // By the frame's real length: a slow frame moves the camera further, not faster.
    const took = frame ? dt : 0
    const cut = !this.started || took > 0 && Math.hypot(dx, dy, dz) > CAMERA_MOST * took
    this.last.x = cam.x; this.last.y = cam.y; this.last.z = cam.z
    const flow = this.u.flow.value, pace = look.speed * fallSpeed.value
    const still = cut || !took, ex = w.windX * look.drift - (still ? 0 : dx / took), ey = still ? 0 : -dy / took, ez = w.windZ * look.drift - (still ? 0 : dz / took)
    if (cut) flow.set(ex, ey, ez, pace)
    else if (frame) { const k = 1 - Math.exp(-frame / CAMERA_SECONDS); flow.set(flow.x + (ex - flow.x) * k, flow.y + (ey - flow.y) * k, flow.z + (ez - flow.z) * k, pace) }

    const box = fittedBox(wrap)
    carry(this.carried, w.windX * look.drift, pace, w.windZ * look.drift, frame, box)
    this.u.carried.value.set(this.carried.x, this.carried.y, this.carried.z)

    const surface = this.terrain.liquidHeightAt?.(cam.x, cam.z) ?? -Infinity
    const p = this.place, land = this.terrain as AudioTerrain, ground = land.data
    p.rain = w.rain; p.cover = w.cover; p.top = w.top; p.y = cam.y
    if (look.source === 'vents') {
      const ash = this.ashHere()
      p.ash = ashShare(ash, cam.x, cam.z, prevailingWindHeading(), prevailingWindStrength(), wrap)
      p.top = ash.top
    }
    const line = ground?.settings && ground.layout ? terrainSnowHeight(ground as Pick<TerrainData, 'settings' | 'layout'>) : Infinity
    // A world with no snow line gives a height nothing reaches: there it falls the same everywhere.
    p.snowLine = line < 1e5 ? line : Infinity
    p.enclosure = cavernAcousticsAt(land, cam, this.cavern).enclosure
    p.submerged = surface > cam.y
    const target = fallAmount(look, p, fallHold.value)
    // Full at once when a scene opens or the view is cut; otherwise it comes on and dies away. Under water it is gone.
    this.amount = cut || p.submerged ? target : this.amount + (target - this.amount) * (1 - Math.exp(-frame / EASE_SECONDS))
    this.started = true
    if (!(this.amount > 0.003) && !(target > 0.003)) { this.hide(); return }

    let here = this.amount
    if (this.step >= 3) {
      const s = squallsAt(wrap ?? this.terrain.size, prevailingWindBaseHeading(), fallSquallLength.value, weatherTime(), this.squalls)
      this.u.waves.value.set(s.ax, s.az, s.bx, s.bz)
      this.u.phases.value.set(s.phaseA, s.phaseB, fallSquall.value)
      here *= squallShare(s, cam.x, cam.z, fallSquall.value)
    }
    this.write(look, box, Math.max(surface, seaLevel()), p.top)
    this.flakes.geometry.instanceCount = count
    this.flakes.visible = true
    if (this.veils) {
      // With soft particles switched off there is no soft edge, so there are no curtains.
      const veils = look.veil > 0 && this.curtains && softParticlesActiveNow() ? Math.min(fallVeils.def.max ?? 0, Math.round(fallVeils.value)) : 0
      this.veils.geometry.instanceCount = Math.max(1, veils)
      this.veils.visible = veils > 0
    }
    fallNow.amount = here
    fallNow.look = look
  }

  private ashHere(): AshField {
    const vents = this.terrain.vents?.()
    if (!this.ash || vents !== this.ashVents) { this.ash = ashField(this.terrain); this.ashVents = vents }
    return this.ash
  }

  private write(look: FallLook, box: number, floor: number, top: number): void {
    const u = this.u, sky = this.sky.horizonColor, sun = this.sky.sunColor, light = this.sky.lightDirection
    u.fall.value.set(this.amount, box, look.opacity * fallOpacity.value, look.veil * fallVeilOpacity.value)
    this.game.camera.getWorldDirection(u.ahead.value).multiplyScalar(AHEAD)
    u.spread.value.set(look.layers[0], look.layers[1], look.tumble)
    u.form.value.set(look.size * fallSize.value, look.vary, look.flutter, look.flutterRate)
    u.shine.value.set(look.exposure * fallStreak.value, look.glint, look.embers, look.forward)
    u.colour.value.set(...look.colour)
    u.ember.value.set(...look.emberColour)
    if (Number.isFinite(sky.r + sky.g + sky.b)) u.sky.value.set(sky.r, sky.g, sky.b).multiplyScalar(look.sky)
    if (Number.isFinite(sun.r + sun.g + sun.b)) u.sun.value.set(sun.r, sun.g, sun.b).multiplyScalar(look.sun)
    if (Number.isFinite(light.x + light.y + light.z) && light.lengthSq() > 0) u.toLight.value.copy(light).normalize()
    u.between.value.set(Number.isFinite(floor) ? floor : -1e9, look.source !== 'clear' && Number.isFinite(top) ? top : 1e9)
    u.lean.value.set(this.here.windX * look.drift, -Math.max(0.5, look.speed * fallSpeed.value) * 2, this.here.windZ * look.drift).normalize()
  }

  private hide(): void {
    if (this.flakes) this.flakes.visible = false
    if (this.veils) this.veils.visible = false
    this.amount = 0
    fallNow.amount = 0
  }

  // ---------------------------------------------------------------------------------------

  /** Both shaders are built during the covered entry and behind the veil, whatever the weather is doing. */
  precompileMeshes(): Iterable<THREE.Mesh> { return this.meshes }
  precompileQualityMeshes(): Iterable<THREE.Mesh> { return this.meshes }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.clear()
  }
}

/**
 * See-through, unlit and out of the fog, and drawn once: three draws a two-sided see-through mesh twice unless told.
 * The blend stays three's normal one: the curtains' kept velocity (keepVelocity) writes zero and counts on it to leave the rest.
 */
function soft(): THREE.MeshBasicNodeMaterial {
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide })
  material.forceSinglePass = true
  material.fog = false
  // Three builds the scene's lights and their shadow reads into an unlit material too, unless told.
  material.lights = false
  return material
}

/** 1 where `v` is at or over `edge`. */
const step01 = (edge: N | number, v: N | number): N => step(edge as N, v as N)
