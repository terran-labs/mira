/**
 * TRIAL (issue 954), off for players: the clouds High marches (src/fx/post/cloudStrata.ts), marched into small maps of the sky
 * and read from them, for the levels that march no clouds. One setting, `sky.cloudMap`, read when a graph is built: at 0 no
 * shader holds any of this and no texture is made.
 *
 * Three maps. Two finished ones are blended while the third is painted, HIGH_MAP_PARTS parts of it a map, one a frame. The
 * blend moves from the older to the newer in exactly the time the third takes, so when the maps change places the picture is
 * the same before and after. Two and not three in the blend: each costs two reads, and a third only makes the sky older.
 *
 * There is one sky at every height and nothing is ever exchanged for it on the way up (the owner's wish, issue 954):
 *
 * - A map is painted from where the player really is, on the ground, in the clouds or over them. It is shown from one map's
 *   time after it was begun until three, strongest at two, and is begun where the eye will be at two if it goes on as it does.
 * - It is laid flat in the way that suits the place (MapLayout): the upper sky from below the clouds, the lower one from above
 *   them, both halves in them. Maps of two layouts hold the same clouds, so the blend from one to the other shows nothing.
 * - With each map goes a small one of how far its clouds are. The way gone since is undone per cloud by that distance.
 * - Cloud near the eye slides too fast for a map a second. It is left out of the maps by distance, and a very small map of it
 *   alone is painted every frame from where the eye is. Together they hold every cloud once.
 * - While a cloud may stand before land or sea the maps are drawn by a cover over both (`cover`), at the clouds' own depth,
 *   and not by the dome, which is only ever seen behind them.
 *
 * What depends on where a cloud stands in the sky and not on the cloud (post.cloudThinAir) is left out of the map and put on
 * when it is drawn. In the map it would jump in brightness as the player drives on.
 */
import {
  BackSide, ClampToEdgeWrapping, CustomBlending, HalfFloatType, LinearFilter, Mesh, NoBlending, NodeMaterial, OneFactor, OneMinusSrcAlphaFactor, QuadMesh,
  RGFormat, RenderTarget, RendererUtils, Vector2, Vector3, Vector4, WebGPUCoordinateSystem, type BufferGeometry, type WebGPURenderer,
} from 'three/webgpu'
import {
  Fn, If, abs, atan, cameraPosition, cameraProjectionMatrix, cameraWorldMatrix, dot, float, length, mix, normalize, outputStruct,
  positionWorld, property, select, sin, smoothstep, sqrt, texture, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl'
import type { ParamValue } from '../../../shared/params'
import { presetCell } from '../../core/quality'
import { deferTextureDispose, stampSwappableTexture } from '../../core/textureLifecycle'
import { BASE_DIP, TOWER_RISE } from '../../fx/post/cloudColumns'
import { solidShare } from '../../fx/post/cloudRelief'
import { cloudVolumeStrata } from '../../fx/post/cloudStrata'
import { postCloudAdaptive, postCloudGround, postCloudLightTaps, postCloudSun, postCloudThinAir, postCloudThinEdge } from '../../fx/post/params'
import { curveFactor } from '../curve'
import { WATER_RENDER_ORDER } from '../terrain/volcanics'
import { deckPlacement, type DeckPlacement, type PaintedDeckSource } from './paintedDeck'

type N = any // TSL node
type V3 = [number, number, number]

export const HIGH_MAP_SIZE = 512
/** Parts a map is painted in, one a frame: a map a second at 60 frames. More than one a frame is the room left for a jet. */
export const HIGH_MAP_PARTS = 64
/** The march's steps for a map's pixel: twice High's, whose neighbours and frames share theirs out and a map's cannot. */
const STEPS = 32
/** The side of the map of distances. */
const DISTANCES = 128
/** Cloud nearer than the first is the near map's alone, farther than the second the large maps', between them in shares (metres). */
export const NEAR_FROM = 60, NEAR_TO = 200
/** The near map's side and its march's steps: painted whole every frame, a quarter of a large map's part. */
const NEAR_SIZE = 64, NEAR_STEPS = 8
/** Where a cloud of the near map stands, for what may hide it. */
const NEAR_DEPTH = 80
/** The horizon and a little more, so a climb during a map's life does not run off its rim (radians). */
const RIM = 6 * Math.PI / 180
/** Frames ahead a map is painted for: the middle of the time it is shown. */
const AHEAD = 2 * HIGH_MAP_PARTS
/** The level whose clouds the map holds. */
const HIGH = 3

/**
 * How a map lies. `axis` 1: overhead is its middle; -1: straight down is. Not `whole`: laid flat without squeezing
 * (stereographic) out to `reach`, sharpest at the horizon. `whole`: every direction there is (Lambert's equal areas).
 */
export interface MapLayout { axis: 1 | -1; whole: boolean; reach: number }

/** The share of a cloud `distance` metres away that the large maps hold. The near map has the rest. */
export const farShare = (distance: number): number => { const t = Math.min(1, Math.max(0, (distance - NEAR_FROM) / (NEAR_TO - NEAR_FROM))); return t * t * (3 - 2 * t) }

/**
 * The layout for a map shown while the eye goes from `low` to `high` over the sea, with clouds from `lowest` to `top`, over a
 * planet of `radius`. From above, clouds stand past the planet's own edge as far as the sight line that grazes their tops.
 */
export function mapLayout(low: number, high: number, lowest: number, top: number, radius: number): MapLayout {
  const reach = (angle: number): number => Math.tan(Math.min(150 * Math.PI / 180, angle + RIM) / 2)
  if (high < lowest - 20) return { axis: 1, whole: false, reach: reach(Math.PI / 2 + Math.acos(Math.min(1, radius / (radius + Math.max(0, high))))) }
  if (low > top + 20) return { axis: -1, whole: false, reach: reach(Math.asin(Math.min(1, (radius + top) / (radius + low)))) }
  // A little past the last direction, whose whole rim is one point: what the filter reads there is painted too.
  return { axis: 1, whole: true, reach: 1.02 }
}
/** Where a direction lies in a map (0 to 1 each way inside it). The shader below is this, line for line, and so are the next two. */
export function toMap(d: Readonly<V3>, m: MapLayout): [number, number] {
  const up = 1 + d[1] * m.axis, k = 0.5 / (m.reach * Math.max(1e-4, m.whole ? Math.sqrt(2 * up) : up))
  return [d[0] * k + 0.5, d[2] * k + 0.5]
}
/** The unit direction a place in a map stands for. */
export function fromMap(u: number, v: number, m: MapLayout): V3 {
  const x = (u * 2 - 1) * m.reach, z = (v * 2 - 1) * m.reach, r2 = x * x + z * z
  if (!m.whole) { const k = 1 / (1 + r2); return [2 * x * k, (1 - r2) * k * m.axis, 2 * z * k] }
  const s = Math.min(1, r2), k = 2 * Math.sqrt(1 - s) * Math.sqrt(s / Math.max(r2, 1e-9))
  return [x * k, (1 - 2 * s) * m.axis, z * k]
}
/**
 * The way from a map's eye, `was` over the sea, to the cloud that the player, `eye` over it, sees toward `d` at `distance`.
 * `move` is the way from the map's place to the player's along the ground, the wind's drift with it. Ground is measured round
 * the planet, as the march measures it: a shift alone puts far clouds degrees out of place. The shader is this, line for line.
 */
export function carried(d: Readonly<V3>, distance: number, eye: number, was: number, move: readonly [number, number], radius: number): V3 {
  const flat = Math.hypot(d[0], d[2]), o = radius + eye, rise = o * d[1] * 2 + distance
  const height = eye + distance * rise / (Math.sqrt(o * o + distance * rise) + o), shell = radius + height
  const s = radius * Math.atan2(distance * flat, o + distance * d[1]) / Math.max(flat, 1e-5)
  const x = d[0] * s + move[0], z = d[2] * s + move[1], way = Math.max(Math.hypot(x, z), 1e-3), a = way / radius, half = Math.sin(a / 2)
  const k = shell * Math.sin(a) / way
  return [x * k, height - was - shell * half * half * 2, z * k]
}

interface Drawn { target: RenderTarget; distances: RenderTarget; eye: Vector3; drift: Vector2; layout: MapLayout }
/** How a map lies, as the shader has it: its axis, whether it is whole, half over its reach, its reach. */
const layoutInto = (v: Vector4, m: MapLayout): Vector4 => v.set(m.axis, m.whole ? 1 : 0, 0.5 / m.reach, m.reach)
/** A map as it is read: how it lies, and the way gone since (x, z) with its eye's height over the sea (y). */
interface Read { clouds: N; distances: N; lies: Vector4; liesU: N; move: Vector3; moveU: N }

const wrap = (d: number, size: number): number => d - Math.round(d / size) * size
const sheet = (size: number, count: number, name: string): RenderTarget => {
  const t = new RenderTarget(size, size, {
    count, depthBuffer: false, type: HalfFloatType, minFilter: LinearFilter, magFilter: LinearFilter,
    wrapS: ClampToEdgeWrapping, wrapT: ClampToEdgeWrapping, generateMipmaps: false,
  })
  for (const [i, tex] of t.textures.entries()) { tex.name = i ? `${name} distances` : name; stampSwappableTexture(tex, false) }
  if (count > 1) t.textures[1].format = RGFormat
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

/** Where a direction lies in a map (toMap). */
const placeNode = (d: N, lies: N): N => {
  const up = float(1).add(d.y.mul(lies.x)).toVar()
  return d.xz.mul(lies.z).div(select(lies.y.greaterThan(0.5), sqrt(up.max(0).mul(2)), up).max(1e-4)).add(0.5)
}
/** The direction a place in a map stands for (fromMap). `at` is -1 to 1, times the map's reach. */
const directionNode = (at: N, lies: N): N => {
  const r2: N = dot(at, at).toVar(), flat: N = float(1).div(r2.add(1)).toVar(), s: N = r2.min(1).toVar()
  const whole = lies.y.greaterThan(0.5).toVar()
  const side: N = select(whole, sqrt(s.oneMinus()).mul(2).mul(sqrt(s.div(r2.max(1e-9)))), flat.mul(2)).toVar()
  const up: N = select(whole, s.mul(2).oneMinus(), r2.oneMinus().mul(flat)).mul(lies.x)
  return vec3(at.x.mul(side), up, at.y.mul(side))
}
/** About how far the clouds are toward a direction, from how far up or down their middle is: where nothing is known better. */
const guessNode = (d: N, away: N): N => away.div(abs(d.y).max(0.12)).clamp(120, 1500)

let _state: unknown
let domeMap: HighCloudMap | null = null
/** The sky's map, for skyCloudField, so the sun is covered where the player sees cloud. One sky at a time. */
export const domeHighCloudMap = (): HighCloudMap | null => domeMap

export class HighCloudMap {
  /** For the page's own tests: parts painted, maps finished, skies painted whole at once, and what is shown. */
  readonly stats = { parts: 0, maps: 0, whole: 0, share: 0, weight: 0, eye: 0, lowest: 0, top: 0, near: 0, cover: 0, layout: '' }
  /** The clouds over land and sea. Its parent is the dome, whose box it shares. */
  readonly cover: Mesh
  /** Older, newer, and the one being painted. */
  private readonly maps: Drawn[]
  private readonly near = sheet(NEAR_SIZE, 2, 'Near cloud map')
  private readonly nearClouds: N = texture(this.near.texture)
  private readonly nearLayout: MapLayout = mapLayout(0, 0, 0, 0, 1e6)
  private readonly nearLiesU: N = uniform(layoutInto(new Vector4(), this.nearLayout))
  private readonly reads: [Read, Read]
  /** The newer map's share, 1 once there is a sky, post.cloudThinAir, 1 where the near map holds cloud. */
  private readonly showU: N = uniform(new Vector4())
  /** What the dome draws of it, and what the cover does. */
  private readonly whoU: N = uniform(new Vector2(1, 0))
  /** How far up or down the clouds' middle is from the eye, and from the eye of the map being painted. */
  private readonly awayU: N = uniform(300)
  /** The eye from the planet's middle, the eye over the sea, the planet's radius. */
  private readonly eyeU: N = uniform(new Vector3(1, 0, 1e6))
  private readonly paintAwayU: N = uniform(300)
  private readonly paintEye: N = uniform(new Vector3())
  private readonly paintLies: N = uniform(new Vector4(1, 0, 0.5, 1))
  /** The stretch painted, and 1 for the far share of it or 0 for the near. */
  private readonly stretch: N = uniform(new Vector3(0, 1e9, 1))
  private readonly steps: N = uniform(STEPS, 'int')
  private readonly invSteps: N = uniform(1 / STEPS)
  private readonly painted: N
  private readonly painter: QuadMesh
  private readonly gather: QuadMesh
  private readonly placement = {} as DeckPlacement
  /** The sky as it stood when the map being painted was begun: its parts are a second apart and must meet. */
  private readonly frozen = {
    clouds: {} as { offset: { x: number; y: number } } & Record<string, unknown>, sunDirection: new Vector3(0, 1, 0), lightDirection: new Vector3(0, 1, 0),
    sunColor: { r: 0, g: 0, b: 0 }, horizonColor: { r: 0, g: 0, b: 0 },
  }
  private readonly eye = new Vector3()
  /** The eye's way in a frame, evened out over a few. */
  private readonly stride = new Vector3()
  private readonly last = { eye: new Vector3(), sun: new Vector3(), size: 0, weather: undefined as unknown, elevation: 0 }
  private part = 0
  private made = false
  /** The last frame jumped, so the next step is the first of a new way. */
  private fresh = true
  /** Only the newer of the two holds a sky yet. */
  private single = true
  private disposed = false

  constructor(private readonly source: () => PaintedDeckSource | null, box: BufferGeometry, farPlane: N) {
    const drawn = (name: string): Drawn => ({ target: sheet(HIGH_MAP_SIZE, 2, `High cloud map ${name}`), distances: sheet(DISTANCES, 1, `High cloud distances ${name}`), eye: new Vector3(), drift: new Vector2(), layout: this.nearLayout })
    this.maps = [drawn('A'), drawn('B'), drawn('C')]
    const read = (m: Drawn): Read => {
      const lies = new Vector4(1, 0, 0.5, 1), move = new Vector3()
      return { clouds: texture(m.target.texture), distances: texture(m.distances.texture), lies, liesU: uniform(lies), move, moveU: uniform(move) }
    }
    this.reads = [read(this.maps[0]), read(this.maps[1])]
    this.painted = texture(this.maps[2].target.textures[1])

    // High's own march, its sight line from the place in the map and its eye from where the map was begun.
    const sums: N = property('vec2', 'highCloudDistances')
    const clouds = Fn(() => {
      const at = uv().mul(2).sub(1).mul(this.paintLies.w).toVar(), r2 = dot(at, at).toVar(), out = vec4(0).toVar()
      sums.assign(vec2(0))
      // A whole map is painted a little past its rim, for the filter.
      If(r2.lessThan(this.paintLies.w.mul(this.paintLies.w).mul(this.paintLies.y.mul(0.2).add(1))), () => {
        const direction = directionNode(at, this.paintLies).toVar()
        const camera = { projInv: null, camWorld: { mul: (v: N) => v }, camPos: this.paintEye }
        out.assign(cloudVolumeStrata(null, camera, this.frozen as never, {
          scale: 1, steps: STEPS, look: 2, lightTaps: atHigh(postCloudLightTaps) < 2.5 ? 2 : 3, adaptive: postCloudAdaptive.def.default,
          softEdge: atHigh(postCloudThinEdge) > 0 || atHigh(postCloudThinAir) > 0, skySun: atHigh(postCloudSun) > 0, groundLight: atHigh(postCloudGround) > 0,
          map: {
            sums, setting: atHigh, pixelAngle: r2.add(1).reciprocal().mul(this.paintLies.w).mul(4 / HIGH_MAP_SIZE), steps: this.steps, invSteps: this.invSteps,
            from: this.stretch.x, to: this.stretch.y,
            share: (distance: N): N => { const far = smoothstep(NEAR_FROM, NEAR_TO, distance).toVar(); return mix(far.oneMinus(), far, this.stretch.z) },
          },
        }, undefined, undefined, direction.mul(1e6)))
      })
      return out
    })()
    this.painter = quad('High cloud map', outputStruct(clouds, vec4(sums, 0, 1)))
    // How far the cloud round each place in the finished map is, as 100 m over it: what stands there, or beside it, or else a guess.
    this.gather = quad('High cloud distances', Fn(() => {
      const at: N = uv(), d = directionNode(at.mul(2).sub(1).mul(this.paintLies.w), this.paintLies).toVar()
      const sum = vec2(float(100).div(guessNode(d, this.paintAwayU)), 1).mul(1e-3).toVar(), px = 1 / HIGH_MAP_SIZE
      const tap = (x: number, y: number, weight: number) => sum.addAssign(this.painted.sample(at.add(vec2(x * px, y * px))).level(float(0)).xy.mul(weight))
      for (const x of [-1.5, 1.5]) for (const y of [-1.5, 1.5]) tap(x, y, 1)
      for (let i = 0; i < 16; i++) { const a = i * Math.PI / 8, r = i % 2 ? 6 : 13; tap(Math.cos(a) * r, Math.sin(a) * r, 0.04) }
      return vec4(sum.x.div(sum.y), 0, 0, 1)
    })())

    const m = new NodeMaterial(), seen: N = property('vec4', 'highCloudSeen'), away: N = property('float', 'highCloudAway')
    m.name = 'High cloud cover'
    m.side = BackSide // The eye is in the box.
    m.transparent = true
    m.depthWrite = false
    m.fog = m.toneMapped = false
    m.blending = CustomBlending
    m.blendSrc = OneFactor
    m.blendDst = OneMinusSrcAlphaFactor
    // Nothing to draw while the dome has them: every corner in one point.
    m.vertexNode = farPlane.mul(this.whoU.y)
    // Three asks for the depth first. The reads are made there, once for both.
    m.depthNode = Fn((_: unknown[], builder: N) => {
      const d = normalize((positionWorld as N).sub(cameraPosition)).toVar(), { coordinateSystem, reversedDepthBuffer } = builder.renderer
      this.look(d, seen, away)
      seen.a.lessThan(0.0005).discard()
      const ahead = away.mul(dot(d, (cameraWorldMatrix as N).element(2).xyz.negate())).max(0.5).toVar()
      const clip = (cameraProjectionMatrix as N).mul(vec4(0, 0, ahead.negate(), 1)).toVar(), z = clip.z.div(clip.w)
      return (coordinateSystem === WebGPUCoordinateSystem || reversedDepthBuffer === true ? z : z.mul(0.5).add(0.5)).clamp(0, 1)
    })()
    m.colorNode = seen
    this.cover = new Mesh(box, m)
    this.cover.name = 'High cloud cover'
    this.cover.frustumCulled = false
    this.cover.visible = false
    // After the sea and before the sprays, flames and glass round the player.
    this.cover.renderOrder = WATER_RENDER_ORDER + 0.5
    this.cover.userData.waterSortExempt = 'drawn only with the eye at the clouds or over them, and then they stand before the sea'
    domeMap = this
    if (typeof window !== 'undefined') (window as unknown as { __highMap?: unknown }).__highMap = this.stats
  }

  /** 1 once there is a sky to show. */
  get share(): N { return this.showU.y }
  /** The share of it the dome draws: none while the cover does. */
  get domeShare(): N { return this.showU.y.mul(this.whoU.x) }

  /** High's clouds toward a unit direction: premultiplied light, and opacity in a, as the march gives them. Inside a shader function. */
  node(direction: N): N { const out = vec4(0).toVar(), far = float(0).toVar(); this.look(direction, out, far); return out }

  /** The same into `out`, and into `far` about how many metres away they are. */
  private look(direction: N, out: N, far: N): void {
    const guess = guessNode(direction, this.awayU).toVar(), inverse = float(0).toVar()
    const flat = length(direction.xz).toVar(), { x: o, y: eye, z: radius } = this.eyeU
    // From a map's eye to the cloud at a distance from the player's (carried).
    const from = (distance: N, m: Read): N => {
      const rise = o.mul(direction.y).mul(2).add(distance).mul(distance).toVar(), height = eye.add(rise.div(sqrt(o.mul(o).add(rise)).add(o))).toVar(), shell = radius.add(height).toVar()
      const at = direction.xz.mul(radius.mul(atan(distance.mul(flat), o.add(distance.mul(direction.y)))).div(flat.max(1e-5))).add(m.moveU.xz).toVar()
      const way = length(at).max(1e-3).toVar(), a = way.div(radius).toVar(), half = sin(a.mul(0.5)).toVar()
      const side = at.mul(shell.mul(sin(a)).div(way)).toVar()
      return vec3(side.x, height.sub(m.moveU.y).sub(shell.mul(half).mul(half).mul(2)), side.y)
    }
    const one = (m: Read, weight: N): N => {
      const first = from(guess, m).toVar(), long = length(first).max(1).toVar()
      const there = float(100).div(m.distances.sample(placeNode(first.div(long), m.liesU)).level(float(0)).x.max(0.01))
      // That is from the map's eye. From the player's it is as much more or less as the guess was.
      const near = there.add(guess).sub(long).max(20).toVar()
      inverse.addAssign(weight.mul(100).div(near))
      const place = placeNode(normalize(from(near, m)), m.liesU).toVar(), off = place.sub(0.5).mul(2).toVar()
      return m.clouds.sample(place).level(float(0)).mul(select(dot(off, off).lessThan(1).or(m.liesU.y.greaterThan(0.5)), float(1), float(0))).mul(weight)
    }
    out.assign(one(this.reads[0], this.showU.x.oneMinus()).add(one(this.reads[1], this.showU.x)))
    // Low, far cloud gives way to the air in front of it, as the march has it (post.cloudThinAir, #1053), where it stands now.
    out.mulAssign(float(1).sub(smoothstep(0.1, 0.5, direction.y).oneMinus().mul(this.showU.z)))
    far.assign(float(100).div(inverse.max(0.01)))
    If(this.showU.w.greaterThan(0), () => {
      const n = this.nearClouds.sample(placeNode(direction, this.nearLiesU)).level(float(0)).toVar(), behind = n.a.oneMinus().toVar()
      const back = out.a.mul(behind).toVar()
      far.assign(mix(far, float(NEAR_DEPTH), n.a.div(n.a.add(back).max(1e-4))))
      out.assign(n.add(out.mul(behind)))
    })
  }

  /** Build the painter's shaders behind a cover. */
  discover(renderer: WebGPURenderer): void { if (!this.made) this.update(renderer) }

  /** Before each frame's sky: paint what is due, and say where this frame looks from. */
  update(renderer: WebGPURenderer): void {
    const src = this.disposed ? null : this.source(), c = src?.clouds
    if (!src || !c || !(c.worldSize > 0)) { this.showU.value.y = this.stats.share = 0; this.cover.visible = false; return }
    const p = deckPlacement(c, undefined, this.placement), radius = 1 / Math.max(curveFactor(), 1e-6), show = this.showU.value as Vector4
    const lowest = p.base - p.spread * BASE_DIP * p.thickness, top = p.base + p.thickness * (1 + TOWER_RISE * p.spread), middle = p.base + 0.35 * p.thickness
    if (src.eye) this.eye.set(src.eye.x, Math.max(0, src.eye.y), src.eye.z)
    const l = this.last, sun = src.sunDirection, here = this.eye
    const stepX = wrap(here.x - l.eye.x, c.worldSize), stepY = here.y - l.eye.y, stepZ = wrap(here.z - l.eye.z, c.worldSize)
    // Another sky, not a drift: a new world, a jump across it, the clock set. Painted whole at once.
    const other = !this.made || l.size !== c.worldSize || l.weather !== c.weatherMap || l.elevation !== c.elevation
      || Math.hypot(stepX, stepY, stepZ) > 60
      || l.sun.x * sun.x + l.sun.y * sun.y + l.sun.z * sun.z < 0.9986
    l.eye.copy(here); l.sun.set(sun.x, sun.y, sun.z); l.size = c.worldSize; l.weather = c.weatherMap; l.elevation = c.elevation
    // The first step after a jump is taken as it is: there is nothing before it to even out with.
    if (other) this.stride.set(0, 0, 0)
    else { const k = this.fresh ? 1 : 0.1; this.stride.x += (stepX - this.stride.x) * k; this.stride.y += (stepY - this.stride.y) * k; this.stride.z += (stepZ - this.stride.z) * k }
    this.fresh = other
    this.awayU.value = Math.abs(middle - here.y)
    ;(this.eyeU.value as Vector3).set(radius + here.y, here.y, radius)
    if (other) {
      for (const m of this.maps) { renderer.initRenderTarget(m.target); renderer.initRenderTarget(m.distances) }
      const newer = this.maps[1]
      this.begin(newer, src, radius, lowest, top, middle)
      this.paint(renderer, newer, -1)
      this.finish(renderer, newer)
      this.made = this.single = true
      this.part = 0
      this.stats.whole++
    } else {
      const next = this.maps[2]
      if (this.part === 0) this.begin(next, src, radius, lowest, top, middle)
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
    const near = here.y > lowest - NEAR_TO && here.y < top + NEAR_TO
    if (near) this.paintNear(renderer, c)
    this.reads.forEach((r, i) => {
      const m = this.maps[i]
      r.clouds.value = m.target.texture
      r.distances.value = m.distances.texture
      layoutInto(r.lies, m.layout)
      const x = wrap(here.x - m.eye.x + (p.driftX - m.drift.x) / p.tileScale, c.worldSize), z = wrap(here.z - m.eye.z + (p.driftZ - m.drift.y) / p.tileScale, c.worldSize)
      r.move.set(x, m.eye.y, z)
    })
    // The cover takes the clouds over just under the lowest of them, and gives them back a little lower. Both draw the same.
    const who = this.whoU.value as Vector2, over = here.y > lowest - (who.y > 0 ? 30 : 15)
    who.set(over ? 0 : 1, over ? 1 : 0)
    this.cover.visible = true
    const under = Math.min(1, Math.max(0, (here.y - p.base) / p.thickness))
    show.set(this.single ? 1 : this.part / HIGH_MAP_PARTS, 1, atHigh(postCloudThinAir) * solidShare(p.density) * (1 - under * under * (3 - 2 * under)), near ? 1 : 0)
    const lies = this.maps[1].layout
    Object.assign(this.stats, { weight: show.x, share: 1, eye: here.y, lowest, top, near: show.w, cover: who.y, layout: lies.whole ? 'whole' : lies.axis > 0 ? 'up' : 'down' })
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (domeMap === this) domeMap = null
    for (const m of this.maps) { deferTextureDispose(m.target); deferTextureDispose(m.distances) }
    deferTextureDispose(this.near)
    for (const q of [this.painter, this.gather, this.cover]) (q.material as NodeMaterial).dispose()
    this.cover.removeFromParent()
  }

  /** Take the sky and the eye as they stand, for a whole map. */
  private begin(map: Drawn, src: PaintedDeckSource, radius: number, lowest: number, top: number, middle: number): void {
    const f = this.frozen, c = src.clouds, light = src.lightDirection ?? src.sunDirection, p = this.placement
    f.sunDirection.set(src.sunDirection.x, src.sunDirection.y, src.sunDirection.z)
    f.lightDirection.set(light.x, light.y, light.z)
    for (const [to, from] of [[f.sunColor, src.sunColor], [f.horizonColor, src.horizonColor]] as const) if (from) { to.r = from.r; to.g = from.g; to.b = from.b }
    f.clouds = {
      coverage: c.coverage, density: c.density, scale: c.scale, elevation: c.elevation, offset: { x: c.offset.x, y: c.offset.y },
      atmosphere: c.atmosphere, worldSize: c.worldSize, look: c.look, speed: c.speed, sky: c.sky, weatherMap: c.weatherMap,
    }
    const now = this.eye.y, then = Math.max(2, now + this.stride.y * AHEAD), end = now + this.stride.y * (AHEAD + HIGH_MAP_PARTS)
    map.eye.set(this.eye.x + this.stride.x * AHEAD, then, this.eye.z + this.stride.z * AHEAD)
    map.drift.set(p.driftX, p.driftZ)
    map.layout = mapLayout(Math.min(now, end), Math.max(now, end), lowest, top, radius)
    this.paintAwayU.value = Math.abs(middle - then)
  }

  /** Point the painter at a large map. The near one may have had it since. */
  private aim(map: Drawn): void {
    this.paintEye.value.copy(map.eye)
    layoutInto(this.paintLies.value, map.layout)
    ;(this.stretch.value as Vector3).set(NEAR_FROM, 1e9, 1)
    this.steps.value = STEPS
    this.invSteps.value = 1 / STEPS
  }

  /** Paint one part of a map, or all of it with `part` under 0. */
  private paint(renderer: WebGPURenderer, map: Drawn, part: number): void {
    const t = map.target, rows = HIGH_MAP_SIZE / HIGH_MAP_PARTS
    this.aim(map)
    t.scissorTest = part >= 0
    if (part >= 0) t.scissor.set(0, part * rows, HIGH_MAP_SIZE, rows)
    this.draw(renderer, this.painter, t)
    t.scissorTest = false
  }

  /** The cloud round the eye, whole, from where the eye and the wind are now. */
  private paintNear(renderer: WebGPURenderer, c: PaintedDeckSource['clouds']): void {
    const offset = this.frozen.clouds.offset, { x, y } = offset
    this.paintEye.value.copy(this.eye)
    layoutInto(this.paintLies.value, this.nearLayout)
    ;(this.stretch.value as Vector3).set(0, NEAR_TO, 0)
    this.steps.value = NEAR_STEPS
    this.invSteps.value = 1 / NEAR_STEPS
    offset.x = c.offset.x; offset.y = c.offset.y
    this.draw(renderer, this.painter, this.near)
    offset.x = x; offset.y = y
  }

  private finish(renderer: WebGPURenderer, map: Drawn): void {
    this.aim(map)
    this.painted.value = map.target.textures[1]
    this.draw(renderer, this.gather, map.distances)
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
