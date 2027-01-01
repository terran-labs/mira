/**
 * TRIAL (issue 954), off for players: the clouds High marches (src/fx/post/cloudStrata.ts), marched into a small map of the
 * upper sky and read from it by the dome, for the levels that march no clouds. One setting, `sky.cloudMap`, read when a
 * graph is built: at 0 no shader holds any of this and no texture is made.
 *
 * Three maps. Two finished ones are blended on the dome while the third is painted, HIGH_MAP_PARTS parts of it a map, one a
 * frame. The blend moves from the older to the newer in exactly the time the third takes, so when the maps change places the
 * dome shows the same picture before and after. Two and not three in the blend: each costs the dome two reads, and a third
 * only makes the sky older.
 *
 * A map is the sky from one place, laid flat (stereographic): the middle is overhead, `reach` its rim, which lies just under
 * the horizon as that place sees it over the planet's curve. The way driven since is undone per cloud: with each map goes a
 * small one of how high its clouds stand, so a sight line finds the point of the sky it is really looking at.
 *
 * A map is shown from one map's time after it was begun until three, strongest at two. It is begun where the eye will be at
 * two if it goes on as it does: from where the eye is now, the clouds ahead of a hovercraft or a jet are still under a small
 * planet's horizon, and were cut off along a straight line.
 *
 * What depends on where a cloud stands in the sky and not on the cloud (the horizon's haze, post.cloudThinAir) is left out of
 * the map and put on when the dome is drawn. In the map it would jump in brightness as the player drives on.
 *
 * In the clouds and above them the map is still seen from just under them: the eye it is painted and read for never rises
 * past that, and a sight line is lifted so that the player's own horizon meets the map's (heldLift). So no sky is ever
 * exchanged for another on the way up. The price: clouds the player has risen past still hang overhead.
 */
import {
  ClampToEdgeWrapping, HalfFloatType, LinearFilter, NoBlending, NodeMaterial, QuadMesh, RGFormat, RenderTarget, RendererUtils, Vector2, Vector3,
  Vector4, type WebGPURenderer,
} from 'three/webgpu'
import { Fn, If, atan, dot, float, length, max, mix, outputStruct, property, select, sin, smoothstep, sqrt, texture, uniform, uv, vec2, vec3, vec4 } from 'three/tsl'
import type { ParamValue } from '../../../shared/params'
import { presetCell } from '../../core/quality'
import { deferTextureDispose, stampSwappableTexture } from '../../core/textureLifecycle'
import { BASE_DIP } from '../../fx/post/cloudColumns'
import { solidShare } from '../../fx/post/cloudRelief'
import { cloudVolumeStrata } from '../../fx/post/cloudStrata'
import { postCloudAdaptive, postCloudGround, postCloudLightTaps, postCloudSun, postCloudThinAir, postCloudThinEdge } from '../../fx/post/params'
import { curveFactor } from '../curve'
import { deckPlacement, type DeckPlacement, type PaintedDeckSource } from './paintedDeck'

type N = any // TSL node

export const HIGH_MAP_SIZE = 512
/** Parts a map is painted in, one a frame: a map a second at 60 frames. More than one a frame is the room left for a jet. */
export const HIGH_MAP_PARTS = 64
/** The march's steps for a map's pixel: twice High's, whose neighbours and frames share theirs out and a map's cannot. */
const STEPS = 32
/** The side of the map of heights. */
const HEIGHTS = 128
/** How far under the deck's lowest cloud the map's eye is held when the player rises past it (metres). */
const HOLD_UNDER = 30
/** The horizon and a little more, so a climb during a map's life does not run off its rim (radians). */
const RIM = 6 * Math.PI / 180
/** Frames ahead a map is painted for: the middle of the time it is shown. */
const AHEAD = 2 * HIGH_MAP_PARTS
/** The level whose clouds the map holds. */
const HIGH = 3

/** The rim of a map seen from `height` over a planet of `radius`, as the tangent of half its angle from overhead. */
export function mapReach(height: number, radius: number): number {
  const dip = Math.acos(Math.min(1, radius / (radius + Math.max(0, height))))
  return Math.tan(Math.min(150 * Math.PI / 180, Math.PI / 2 + dip + RIM) / 2)
}
/**
 * For an eye held at `held` while the player stands at `eye`, both over the sea: 1 less the upward part of a sight line, times
 * this, is the same for the held eye. Overhead stays overhead and the one's horizon falls on the other's. 1 where nothing is held.
 */
export function heldLift(eye: number, held: number, radius: number): number {
  const below = (h: number): number => { const c = radius / (radius + Math.max(0, h)); return Math.sqrt(Math.max(0, 1 - c * c)) }
  return (1 + below(held)) / (1 + below(eye))
}
/** The unit direction a place in a map stands for. `x` and `y` are -1 to 1. */
export function mapDirection(x: number, y: number, reach: number): [number, number, number] {
  const a = x * reach, b = y * reach, r2 = a * a + b * b, k = 1 / (1 + r2)
  return [2 * a * k, (1 - r2) * k, 2 * b * k]
}
/**
 * Where in an older map (0 to 1 each way) a sight line finds the cloud it meets at `height`. `eye` is where the player stands
 * over the sea, `was` the same for the map, `move` the way from the map's place to the player's along the ground, the wind's
 * drift with it. Ground is measured round the planet, as the march measures it. The shader below is this, line for line.
 */
export function mapPlace(d: readonly [number, number, number], height: number, eye: number, was: number, move: readonly [number, number], radius: number, reach: number): [number, number] {
  const flat = Math.hypot(d[0], d[2]), o = radius + eye, b = o * d[1], c = (height - eye) * (2 * radius + height + eye)
  const t = c / (Math.sqrt(b * b + c) + b), s = radius * Math.atan2(t * flat, o + t * d[1])
  const gx = d[0] / Math.max(flat, 1e-5) * s + move[0], gz = d[2] / Math.max(flat, 1e-5) * s + move[1]
  const way = Math.hypot(gx, gz), a = way / radius, shell = radius + height, half = Math.sin(a / 2)
  const across = shell * Math.sin(a), rise = height - was - 2 * shell * half * half
  const k = across / Math.max(way, 1e-4) * 0.5 / (reach * (Math.hypot(across, rise) + rise))
  return [gx * k + 0.5, gz * k + 0.5]
}

interface Drawn { target: RenderTarget; heights: RenderTarget; eye: Vector3; drift: Vector2; reach: number }
/** A map as the dome reads it. `place`: the move along the ground, the map's eye over the sea, half over its reach. */
interface Read { clouds: N; heights: N; place: Vector4; placeU: N }

const wrap = (d: number, size: number): number => d - Math.round(d / size) * size
const sheet = (size: number, count: number, name: string): RenderTarget => {
  const t = new RenderTarget(size, size, {
    count, depthBuffer: false, type: HalfFloatType, minFilter: LinearFilter, magFilter: LinearFilter,
    wrapS: ClampToEdgeWrapping, wrapT: ClampToEdgeWrapping, generateMipmaps: false,
  })
  for (const [i, tex] of t.textures.entries()) { tex.name = i ? `${name} heights` : name; stampSwappableTexture(tex, false) }
  return t
}
const quad = (name: string, fragment: N): QuadMesh => {
  const m = new NodeMaterial()
  m.name = name
  m.depthTest = m.depthWrite = false
  m.blending = NoBlending
  m.toneMapped = false
  m.fragmentNode = fragment
  const q = new QuadMesh(m)
  q.name = name
  return q
}
/** A setting as High has it on a computer: the player's level has its own, and marches nothing. Nor does a phone's High. */
export const atHigh = (param: { value: unknown; def: { id: string; default: ParamValue } }): number => Number(presetCell(param.def.id, HIGH, 'desktop') ?? param.def.default)

let _state: unknown
let domeMap: HighCloudMap | null = null
/** The sky's map, for skyCloudField, so the sun is covered where the player sees cloud. One sky at a time. */
export const domeHighCloudMap = (): HighCloudMap | null => domeMap

export class HighCloudMap {
  /** For the trial's readers, on the page as `__highMap`: maps painted whole, parts, maps finished, the share drawn. */
  readonly stats = { whole: 0, parts: 0, maps: 0, share: 0, weight: 0, reach: 0, lowest: 0, held: 0 }
  private readonly maps: [Drawn, Drawn, Drawn]
  private readonly reads: readonly [Read, Read]
  /** The eye from the planet's middle, the eye over the sea, the planet's radius, the height a sight line is first met at. */
  private readonly eyeU: N = uniform(new Vector4(1, 0, 1e6, 300))
  /** heldLift, for the frame's eye. */
  private readonly liftU: N = uniform(1)
  /** The newer map's share, the map's share of the clouds, post.cloudThinAir. */
  private readonly showU: N = uniform(new Vector3())
  private readonly eye = new Vector3()
  private readonly paintEye: N = uniform(new Vector3())
  private readonly paintReach: N = uniform(1)
  private readonly usualU: N = uniform(0.3)
  private readonly painted: N
  private readonly painter: QuadMesh
  private readonly gather: QuadMesh
  private readonly placement = {} as DeckPlacement
  /** The sky as it stood when the map being painted was begun: its parts are a second apart and must meet. */
  private readonly frozen = {
    clouds: {} as Record<string, unknown>, sunDirection: new Vector3(0, 1, 0), lightDirection: new Vector3(0, 1, 0),
    sunColor: { r: 0, g: 0, b: 0 }, horizonColor: { r: 0, g: 0, b: 0 },
  }
  /** The eye's way along the ground in a frame, evened out over a few. */
  private readonly stride = new Vector2()
  private readonly last = { eye: new Vector3(), sun: new Vector3(), size: 0, weather: undefined as unknown, elevation: 0 }
  private part = 0
  private made = false
  /** The last frame jumped, so the next step is the first of a new way. */
  private fresh = true
  /** Only the newer of the two holds a sky yet. */
  private single = true
  private disposed = false

  constructor(private readonly source: () => PaintedDeckSource | null) {
    const drawn = (name: string): Drawn => ({ target: sheet(HIGH_MAP_SIZE, 2, `High cloud map ${name}`), heights: sheet(HEIGHTS, 1, `High cloud heights ${name}`), eye: new Vector3(), drift: new Vector2(), reach: 1 })
    this.maps = [drawn('A'), drawn('B'), drawn('C')]
    for (const m of this.maps) m.target.textures[1].format = RGFormat
    const read = (m: Drawn): Read => { const place = new Vector4(0, 0, 0, 0.5); return { clouds: texture(m.target.texture), heights: texture(m.heights.texture), place, placeU: uniform(place) } }
    this.reads = [read(this.maps[0]), read(this.maps[1])]
    this.painted = texture(this.maps[2].target.textures[1])

    // High's own march, its sight line from the place in the map and its eye from where the map was begun.
    const sums: N = property('vec2', 'highCloudHeights')
    const clouds = Fn(() => {
      const p = uv().mul(2).sub(1).mul(this.paintReach).toVar(), r2 = dot(p, p).toVar(), out = vec4(0).toVar()
      sums.assign(vec2(0))
      If(r2.lessThan(this.paintReach.mul(this.paintReach)), () => {
        const k = float(1).div(r2.add(1)).toVar()
        const direction = vec3(p.x.mul(2).mul(k), float(1).sub(r2).mul(k), p.y.mul(2).mul(k)).toVar()
        const camera = { projInv: null, camWorld: { mul: (v: N) => v }, camPos: this.paintEye }
        out.assign(cloudVolumeStrata(null, camera, this.frozen as never, {
          scale: 1, steps: STEPS, look: 2, lightTaps: atHigh(postCloudLightTaps) < 2.5 ? 2 : 3, adaptive: postCloudAdaptive.def.default,
          softEdge: atHigh(postCloudThinEdge) > 0 || atHigh(postCloudThinAir) > 0, skySun: atHigh(postCloudSun) > 0, groundLight: atHigh(postCloudGround) > 0,
          map: { sums, setting: atHigh, pixelAngle: k.mul(this.paintReach).mul(4 / HIGH_MAP_SIZE) },
        }, undefined, undefined, direction.mul(1e6)))
      })
      return out
    })()
    this.painter = quad('High cloud map', outputStruct(clouds, vec4(sums, 0, 1)))
    // The height of the cloud round each place in the finished map: what stands there, or beside it, or else the deck's usual.
    this.gather = quad('High cloud heights', Fn(() => {
      const at: N = uv(), sum = vec2(this.usualU, 1).mul(1e-3).toVar(), px = 1 / HIGH_MAP_SIZE
      const tap = (x: number, y: number, weight: number) => sum.addAssign(this.painted.sample(at.add(vec2(x * px, y * px))).level(float(0)).xy.mul(weight))
      for (const x of [-1.5, 1.5]) for (const y of [-1.5, 1.5]) tap(x, y, 1)
      for (let i = 0; i < 16; i++) { const a = i * Math.PI / 8, r = i % 2 ? 6 : 13; tap(Math.cos(a) * r, Math.sin(a) * r, 0.04) }
      return vec4(sum.x.div(sum.y), 0, 0, 1)
    })())
    domeMap = this
    if (typeof window !== 'undefined') (window as unknown as { __highMap?: unknown }).__highMap = this.stats
  }

  /** The map's share of the clouds drawn: the dome's own have the rest. */
  get share(): N { return this.showU.y }

  /** High's clouds toward a unit direction: premultiplied light, and opacity in a, as the march gives them. Inside a shader function. */
  node(direction: N): N {
    const upward = float(1).sub(float(1).sub(direction.y).mul(this.liftU)).toVar(), way = direction.xz.div(length(direction.xz).max(1e-5)).toVar()
    const flat = sqrt(max(float(1).sub(upward.mul(upward)), 0)).toVar()
    const { x: o, y: eye, z: radius, w: usual } = this.eyeU, b = o.mul(upward).toVar()
    // Along the ground to where the sight line meets a height.
    const ground = (height: N): N => {
      const c = height.sub(eye).max(1).mul(radius.mul(2).add(height).add(eye)).toVar()
      const t = c.div(sqrt(b.mul(b).add(c)).add(b)).toVar()
      return way.mul(radius.mul(atan(t.mul(flat), o.add(t.mul(upward)))))
    }
    const place = (g: N, height: N, m: Read): N => {
      const at = g.add(m.placeU.xy).toVar(), s = length(at).toVar(), a = s.div(radius).toVar(), shell = radius.add(height).toVar(), half = sin(a.mul(0.5)).toVar()
      const across = shell.mul(sin(a)).toVar(), rise = height.sub(m.placeU.z).sub(shell.mul(2).mul(half).mul(half)).toVar()
      return at.mul(across.div(s.max(1e-4)).mul(m.placeU.w).div(length(vec2(across, rise)).add(rise).max(1e-3))).add(0.5)
    }
    const first = ground(usual).toVar()
    const one = (m: Read): N => {
      const height = m.heights.sample(place(first, usual, m)).level(float(0)).x.mul(1000).toVar()
      const at = place(ground(height), height, m).toVar(), off = at.sub(0.5).mul(2).toVar()
      return m.clouds.sample(at).level(float(0)).mul(select(dot(off, off).lessThan(1), float(1), float(0)))
    }
    const out = mix(one(this.reads[0]), one(this.reads[1]), this.showU.x).toVar()
    // Low, far cloud gives way to the air in front of it, as the march has it (post.cloudThinAir, #1053), where it stands now.
    out.mulAssign(float(1).sub(smoothstep(0.1, 0.5, upward).oneMinus().mul(this.showU.z)))
    return out
  }

  /** Build the painter's shaders behind a cover. */
  discover(renderer: WebGPURenderer): void { if (!this.made) this.update(renderer) }

  /** Before each frame's sky: paint what is due, and say where this frame looks from. */
  update(renderer: WebGPURenderer): void {
    const src = this.disposed ? null : this.source(), c = src?.clouds
    if (!src || !c || !(c.worldSize > 0)) { this.showU.value.y = this.stats.share = 0; return }
    const p = deckPlacement(c, undefined, this.placement), radius = 1 / Math.max(curveFactor(), 1e-6), show = this.showU.value as Vector3
    const eye = (src as { eye?: { x: number; y: number; z: number } }).eye
    if (!eye) return
    const lowest = p.base - p.spread * BASE_DIP * p.thickness, held = Math.min(eye.y, Math.max(2, lowest - HOLD_UNDER))
    this.eye.set(eye.x, held, eye.z)
    this.liftU.value = heldLift(eye.y, held, radius)
    const share = 1, l = this.last, sun = src.sunDirection
    this.stats.lowest = lowest; this.stats.held = held
    const stepX = wrap(this.eye.x - l.eye.x, c.worldSize), stepZ = wrap(this.eye.z - l.eye.z, c.worldSize)
    // Another sky, not a drift: a new world, a jump across it, the clock set. Painted whole at once.
    const other = !this.made || l.size !== c.worldSize || l.weather !== c.weatherMap || l.elevation !== c.elevation
      || Math.hypot(stepX, stepZ) > 60
      || l.sun.x * sun.x + l.sun.y * sun.y + l.sun.z * sun.z < 0.9986
    l.eye.copy(this.eye); l.sun.set(sun.x, sun.y, sun.z); l.size = c.worldSize; l.weather = c.weatherMap; l.elevation = c.elevation
    this.usualU.value = (p.base + 0.35 * p.thickness) / 1000
    // The first step after a jump is taken as it is: there is nothing before it to even out with.
    if (other) this.stride.set(0, 0)
    else { const k = this.fresh ? 1 : 0.1; this.stride.x += (stepX - this.stride.x) * k; this.stride.y += (stepZ - this.stride.y) * k }
    this.fresh = other
    if (other) {
      for (const m of this.maps) { renderer.initRenderTarget(m.target); renderer.initRenderTarget(m.heights) }
      const newer = this.maps[1]
      this.begin(newer, src, radius)
      this.paint(renderer, newer, -1)
      this.finish(renderer, newer)
      this.made = this.single = true
      this.part = 0
      this.stats.whole++
    } else {
      const next = this.maps[2]
      if (this.part === 0) this.begin(next, src, radius)
      this.paint(renderer, next, this.part)
      this.stats.parts++
      if (++this.part === HIGH_MAP_PARTS) {
        this.finish(renderer, next)
        this.maps.push(this.maps.shift()!)
        this.part = 0
        this.single = false
        this.stats.maps++
      }
    }
    this.reads.forEach((r, i) => {
      const m = this.maps[i]
      r.clouds.value = m.target.texture
      r.heights.value = m.heights.texture
      r.place.set(
        wrap(this.eye.x - m.eye.x + (p.driftX - m.drift.x) / p.tileScale, c.worldSize),
        wrap(this.eye.z - m.eye.z + (p.driftZ - m.drift.y) / p.tileScale, c.worldSize), m.eye.y, 0.5 / m.reach,
      )
    })
    ;(this.eyeU.value as Vector4).set(radius + this.eye.y, this.eye.y, radius, p.base + 0.35 * p.thickness)
    show.set(this.single ? 1 : this.part / HIGH_MAP_PARTS, share, atHigh(postCloudThinAir) * solidShare(p.density))
    this.stats.weight = show.x; this.stats.share = share; this.stats.reach = this.maps[1].reach
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (domeMap === this) domeMap = null
    for (const m of this.maps) { deferTextureDispose(m.target); deferTextureDispose(m.heights) }
    for (const q of [this.painter, this.gather]) (q.material as NodeMaterial).dispose()
  }

  /** Take the sky and the eye as they stand, for a whole map. */
  private begin(map: Drawn, src: PaintedDeckSource, radius: number): void {
    const f = this.frozen, c = src.clouds, light = src.lightDirection ?? src.sunDirection, p = this.placement
    f.sunDirection.set(src.sunDirection.x, src.sunDirection.y, src.sunDirection.z)
    f.lightDirection.set(light.x, light.y, light.z)
    for (const [to, from] of [[f.sunColor, src.sunColor], [f.horizonColor, src.horizonColor]] as const) if (from) { to.r = from.r; to.g = from.g; to.b = from.b }
    f.clouds = {
      coverage: c.coverage, density: c.density, scale: c.scale, elevation: c.elevation, offset: { x: c.offset.x, y: c.offset.y },
      atmosphere: c.atmosphere, worldSize: c.worldSize, look: c.look, speed: c.speed, sky: c.sky, weatherMap: c.weatherMap,
    }
    map.eye.set(this.eye.x + this.stride.x * AHEAD, this.eye.y, this.eye.z + this.stride.y * AHEAD)
    map.drift.set(p.driftX, p.driftZ)
    map.reach = mapReach(this.eye.y, radius)
    this.paintEye.value.copy(map.eye)
    this.paintReach.value = map.reach
  }

  /** Paint one part of a map, or all of it with `part` under 0. */
  private paint(renderer: WebGPURenderer, map: Drawn, part: number): void {
    const t = map.target, rows = HIGH_MAP_SIZE / HIGH_MAP_PARTS
    t.scissorTest = part >= 0
    if (part >= 0) t.scissor.set(0, part * rows, HIGH_MAP_SIZE, rows)
    this.draw(renderer, this.painter, t)
    t.scissorTest = false
  }

  private finish(renderer: WebGPURenderer, map: Drawn): void {
    this.painted.value = map.target.textures[1]
    this.draw(renderer, this.gather, map.heights)
  }

  private draw(renderer: WebGPURenderer, q: QuadMesh, target: RenderTarget): void {
    const mrt = renderer.getMRT()
    _state = RendererUtils.resetRendererState(renderer, _state as never)
    try {
      if (mrt) renderer.setMRT(null)
      renderer.autoClear = false
      renderer.setRenderTarget(target)
      q.render(renderer)
      renderer.setRenderTarget(null)
    } finally {
      if (mrt) renderer.setMRT(mrt)
      RendererUtils.restoreRendererState(renderer, _state as never)
    }
  }
}
