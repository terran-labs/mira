/**
 * COST TRIAL, not for players (issue 954). The painted deck (paintedDeck.ts, look 3) drawn into a stored map of the upper
 * sky that every sky pixel looks up once, in place of working the clouds out per pixel per frame. Only here to learn what
 * the two halves cost on a phone. The page's address picks the half; without it this file does nothing:
 *   ?skyMap=1  painted whole, once, and read from then on: what reading costs
 *   ?skyMap=2  painted again all the time, a piece a frame, straight into the map: reading and painting
 *   ?skyMap=3  the same, each piece into a small target of its own and copied into the map
 *   ?skyMap=4  no map: the deck drawn every frame into a picture of this frame's own view, half as wide and half as high,
 *              which the sky's pixels look up once (SkyCloudView, at the end of this file)
 *
 * Left out on purpose: the fade between two maps, weather jumps, the sun shaft mask and the glare (they keep the dome's
 * own noise), teleports, the turn of the ground's frame as the planet curves, and WebGL 2 for mode 3.
 *
 * The map is the upper sky seen from one place, laid flat (stereographic): the middle is overhead, SKY_MAP_REACH its rim,
 * ten degrees under the horizon. A sight line meets the deck's middle height; that point, moved by the way driven and the
 * wind since the map was begun, is the direction the map is read in.
 */
import {
  ClampToEdgeWrapping, HalfFloatType, LinearFilter, NoBlending, NodeMaterial, QuadMesh, RenderTarget, RendererUtils, Vector2, Vector3, Vector4,
  type WebGPURenderer,
} from 'three/webgpu'
import { Fn, If, abs, dot, float, max, select, sqrt, texture, uniform, uv, vec2, vec3, vec4 } from 'three/tsl'
import { deferTextureDispose, stampSwappableTexture } from '../../core/textureLifecycle'
import { curveFactor } from '../curve'
import { createPaintedDeck, deckPlacement, type DeckPlacement, type PaintedDeckSource } from './paintedDeck'

type N = any // TSL node

export type SkyMapMode = 0 | 1 | 2 | 3 | 4
/** The half of the trial this page runs, from its address, read once. */
export const skyMapMode: SkyMapMode = (() => {
  // The address the page was opened with: the game may have rewritten its own by the time this file loads.
  const opened = typeof performance === 'undefined' ? undefined : performance.getEntriesByType?.('navigation')[0]?.name
  const asked = opened?.startsWith('http') ? new URL(opened).searchParams.get('skyMap') : null
  return asked === '1' ? 1 : asked === '2' ? 2 : asked === '3' ? 3 : asked === '4' ? 4 : 0
})()

export const SKY_MAP_SIZE = 512
/** Pieces a map is painted in: about one map a second at 60 frames. */
export const SKY_MAP_PIECES = 64
const ROWS = SKY_MAP_SIZE / SKY_MAP_PIECES
/** The rim, as the tangent of half the angle from overhead: 100 degrees. */
export const SKY_MAP_REACH = Math.tan(50 * Math.PI / 180)
/** The deck's middle height, as a share of it, and how far under the deck the eye is held when the real one is higher (metres). */
const MIDDLE = 0.35, UNDER = 60

/** The direction a place in the map stands for, before it is made a unit length by its last factor. `p` is the place, -1 to 1. */
export function mapDirection(x: number, y: number): [number, number, number] {
  const a = x * SKY_MAP_REACH, b = y * SKY_MAP_REACH, r2 = a * a + b * b, k = 1 / (1 + r2)
  return [2 * a * k, (1 - r2) * k, 2 * b * k]
}
/** The place in the map, -1 to 1, a direction of any length is read at. */
export function mapPlace(x: number, y: number, z: number): [number, number] {
  const k = 1 / ((Math.hypot(x, y, z) + y) * SKY_MAP_REACH)
  return [x * k, z * k]
}

interface Drawn { target: RenderTarget; eye: Vector3; drift: Vector2 }
const output = (rows: number, name: string): RenderTarget => {
  const t = new RenderTarget(SKY_MAP_SIZE, rows, {
    depthBuffer: false, type: HalfFloatType, minFilter: LinearFilter, magFilter: LinearFilter,
    wrapS: ClampToEdgeWrapping, wrapT: ClampToEdgeWrapping, generateMipmaps: false,
  })
  t.texture.name = name
  stampSwappableTexture(t.texture, false)
  return t
}
const wrap = (d: number, size: number): number => d - Math.round(d / size) * size

let _state: unknown

export class SkyCloudMap {
  /** Counted for the trial's readers: whole paintings, pieces, maps finished. On the page as `__skyMap`. */
  readonly stats = { mode: skyMapMode, whole: 0, pieces: 0, maps: 0, ready: false }
  private readonly painter = createPaintedDeck()
  private readonly material = new NodeMaterial()
  private readonly quad: QuadMesh
  private front: Drawn = { target: output(SKY_MAP_SIZE, 'Sky cloud map A'), eye: new Vector3(), drift: new Vector2() }
  private back: Drawn | null = skyMapMode > 1 ? { target: output(SKY_MAP_SIZE, 'Sky cloud map B'), eye: new Vector3(), drift: new Vector2() } : null
  private readonly strip = skyMapMode === 3 ? output(ROWS, 'Sky cloud map piece') : null
  private readonly mapNode: N = texture(this.front.target.texture)
  /** Eye's height from the planet's middle; the middle height's shell less that, squared; 1 with a map to read. */
  private readonly sight = new Vector4(1, 0, 0, 0)
  private readonly sightU: N = uniform(this.sight)
  /** From the map's eye to this frame's, and the wind since. */
  private readonly moved = new Vector3()
  private readonly movedU: N = uniform(this.moved)
  private readonly rowsU: N = uniform(new Vector2(1, 0))
  private readonly placement = {} as DeckPlacement
  private readonly held = new Vector3()
  /** The sky as it stood when the map being painted was begun. */
  private readonly frozen = { sun: new Vector3(0, 1, 0), light: new Vector3(0, 1, 0), sunColor: { r: 0, g: 0, b: 0 }, horizon: { r: 0, g: 0, b: 0 }, eye: new Vector3(), coverage: NaN, density: NaN }
  private piece = 0
  private disposed = false

  constructor(private readonly source: () => PaintedDeckSource | null, haze: Record<string, N>) {
    const m = this.material
    m.name = 'Sky cloud map'
    m.depthTest = m.depthWrite = false
    m.blending = NoBlending
    m.toneMapped = false
    m.fragmentNode = Fn(() => {
      const at: N = uv()
      const p = vec2(at.x, at.y.mul(this.rowsU.x).add(this.rowsU.y)).mul(2).sub(1).mul(SKY_MAP_REACH).toVar()
      const r2 = dot(p, p).toVar()
      const out = vec4(0).toVar()
      If(r2.lessThan(SKY_MAP_REACH * SKY_MAP_REACH), () => {
        const k = float(1).div(r2.add(1)).toVar()
        const direction = vec3(p.x.mul(2).mul(k), float(1).sub(r2).mul(k), p.y.mul(2).mul(k)).toVar()
        out.assign(this.painter.node(direction, this.painter.eye, 3, haze as never))
      })
      return out
    })()
    this.quad = new QuadMesh(m)
    this.quad.name = 'Sky cloud map'
    if (typeof window !== 'undefined') (window as unknown as { __skyMap?: unknown }).__skyMap = this.stats
  }

  /** 1 when there is a map to read. */
  get ready(): N { return this.sightU.z }

  /** The clouds toward a unit direction: premultiplied light, and opacity in a, as PaintedDeck.node gives them. Inside a shader function. */
  node(direction: N): N {
    const b = this.sightU.x.mul(direction.y).toVar()
    const reach = this.sightU.y.div(sqrt(b.mul(b).add(this.sightU.y)).add(b))
    const v = direction.mul(reach).add(this.movedU).toVar()
    const k = float(0.5 / SKY_MAP_REACH).div(sqrt(dot(v, v)).add(v.y))
    return this.mapNode.sample(v.xz.mul(k).add(0.5)).level(float(0))
  }

  /** Build the painter's shader behind a cover. */
  discover(renderer: WebGPURenderer): void {
    if (this.disposed || this.stats.ready || !this.look()) return
    this.freeze()
    this.draw(renderer, this.front.target, -1)
  }

  /** Before each frame's sky: paint what is due, and say where this frame looks from. */
  update(renderer: WebGPURenderer): void {
    const src = this.disposed ? null : this.look()
    if (!src) return
    const f = this.frozen, sun = src.sunDirection
    // Another sky altogether, not a drift: the trial paints it whole at once, which a measured stretch never sees.
    const other = !this.stats.ready || f.coverage !== src.clouds.coverage || f.density !== src.clouds.density
      || f.sun.x * sun.x + f.sun.y * sun.y + f.sun.z * sun.z < 0.9994
      || Math.hypot(wrap(this.held.x - this.front.eye.x, src.clouds.worldSize), wrap(this.held.z - this.front.eye.z, src.clouds.worldSize)) > 300
    if (other) {
      this.freeze()
      this.keep(this.front)
      this.draw(renderer, this.front.target, -1)
      this.stats.whole++
      this.stats.ready = true
      this.piece = 0
    } else if (this.back) {
      if (this.piece === 0) { this.freeze(); this.keep(this.back) }
      this.draw(renderer, this.back.target, this.piece)
      this.stats.pieces++
      if (++this.piece === SKY_MAP_PIECES) {
        this.piece = 0
        const done = this.back
        this.back = this.front
        this.front = done
        this.mapNode.value = done.target.texture
        this.stats.maps++
      }
    }
    // Where this frame looks from, against the map's own place.
    const p = this.placement, size = src.clouds.worldSize, map = this.front
    const radius = 1 / Math.max(curveFactor(), 1e-6), shell = radius + p.base + MIDDLE * p.thickness, eye = radius + this.held.y
    this.sight.set(eye, (shell - eye) * (shell + eye), 1, 0)
    this.moved.set(
      wrap(this.held.x - map.eye.x + (p.driftX - map.drift.x) / p.tileScale, size), this.held.y - map.eye.y,
      wrap(this.held.z - map.eye.z + (p.driftZ - map.drift.y) / p.tileScale, size),
    )
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.painter.dispose()
    for (const t of [this.front.target, this.back?.target, this.strip]) if (t) deferTextureDispose(t)
    this.material.dispose()
  }

  /** The live sky, with this frame's placement and held eye worked out. */
  private look(): PaintedDeckSource | null {
    const src = this.source()
    if (!src || !(src.clouds.worldSize > 0)) return null
    const p = deckPlacement(src.clouds, undefined, this.placement)
    // Never nearer the deck than this, so the map holds however high the player flies.
    this.held.set(src.eye.x, Math.min(src.eye.y, p.base - UNDER), src.eye.z)
    return src
  }

  /** Take the sky as it stands, for a whole map: its pieces are painted over a second and must meet. */
  private freeze(): void {
    const src = this.source(), f = this.frozen
    if (!src) return
    f.eye.copy(this.held)
    f.sun.set(src.sunDirection.x, src.sunDirection.y, src.sunDirection.z)
    const l = src.lightDirection ?? src.sunDirection
    f.light.set(l.x, l.y, l.z)
    if (src.sunColor) { f.sunColor.r = src.sunColor.r; f.sunColor.g = src.sunColor.g; f.sunColor.b = src.sunColor.b }
    if (src.horizonColor) { f.horizon.r = src.horizonColor.r; f.horizon.g = src.horizonColor.g; f.horizon.b = src.horizonColor.b }
    const c = src.clouds
    f.coverage = c.coverage; f.density = c.density
    this.painter.source = {
      clouds: {
        coverage: c.coverage, density: c.density, scale: c.scale, elevation: c.elevation, offset: { x: c.offset.x, y: c.offset.y },
        atmosphere: c.atmosphere, worldSize: c.worldSize, look: c.look, speed: c.speed, sky: c.sky, weatherMap: c.weatherMap,
      },
      sunDirection: f.sun, lightDirection: f.light, sunColor: f.sunColor, horizonColor: f.horizon, eye: f.eye,
    }
    this.painter.prepare()
  }

  private keep(map: Drawn): void {
    map.eye.copy(this.held)
    map.drift.set(this.placement.driftX, this.placement.driftZ)
  }

  /** Paint one piece of `target`, or all of it with `piece` under 0. */
  private draw(renderer: WebGPURenderer, target: RenderTarget, piece: number): void {
    const strip = piece >= 0 ? this.strip : null, into = strip ?? target
    const rows = this.rowsU.value as Vector2
    if (strip) rows.set(1 / SKY_MAP_PIECES, piece / SKY_MAP_PIECES)
    else rows.set(1, 0)
    const mrt = renderer.getMRT()
    _state = RendererUtils.resetRendererState(renderer, _state as never)
    try {
      if (mrt) renderer.setMRT(null)
      renderer.autoClear = false
      if (piece >= 0 && !strip) {
        target.scissor.set(0, piece * ROWS, SKY_MAP_SIZE, ROWS)
        target.scissorTest = true
      }
      renderer.setRenderTarget(into)
      this.quad.render(renderer)
      renderer.setRenderTarget(null)
    } finally {
      target.scissorTest = false
      if (mrt) renderer.setMRT(mrt)
      RendererUtils.restoreRendererState(renderer, _state as never)
    }
    if (strip) {
      renderer.initRenderTarget(target)
      renderer.copyTextureToTexture(strip.texture, target.texture, null, _at.set(0, piece * ROWS))
    }
  }
}
const _at = new Vector2()

/** The view picture's share of the canvas, each way. */
export const SKY_VIEW_SHARE = 0.5

/** What both kinds of stored clouds give the dome. */
export interface StoredClouds {
  readonly ready: N
  node(direction: N): N
  discover(renderer: WebGPURenderer): void
  update(renderer: WebGPURenderer): void
  dispose(): void
}
/** The kind this page asked for. Never called at mode 0. */
export const createStoredClouds = (source: () => PaintedDeckSource | null, haze: Record<string, N>): StoredClouds =>
  skyMapMode === 4 ? new SkyCloudView(source, haze) : new SkyCloudMap(source, haze)

/**
 * Mode 4. Look 3 toward every fourth pixel of the frame about to be drawn, from the camera it is drawn with, so nothing in
 * it is ever old. The dome finds a direction's place by the camera's own axes and not by the pixel it is on, so it also
 * holds where water bends the sight line. What is outside the view has no cloud: the reflections' capture sees a clear
 * sky there, which a version for players would have to draw another way.
 */
class SkyCloudView implements StoredClouds {
  readonly stats = { mode: skyMapMode, whole: 0, pieces: 0, maps: 0, ready: false, size: [0, 0] }
  private readonly painter = createPaintedDeck()
  private readonly material = new NodeMaterial()
  private readonly quad: QuadMesh
  private readonly target = new RenderTarget(1, 1, {
    depthBuffer: false, type: HalfFloatType, minFilter: LinearFilter, magFilter: LinearFilter,
    wrapS: ClampToEdgeWrapping, wrapT: ClampToEdgeWrapping, generateMipmaps: false,
  })
  private readonly pictureNode: N = texture(this.target.texture)
  /** The camera's axes: right and up as long as the edge of the view one metre ahead (to paint), and one over that (to look up). */
  private readonly right = new Vector3(1, 0, 0)
  private readonly up = new Vector3(0, 1, 0)
  private readonly ahead = new Vector3(0, 0, -1)
  private readonly rightInv = new Vector3(1, 0, 0)
  private readonly upInv = new Vector3(0, 1, 0)
  private readonly rightU: N = uniform(this.right)
  private readonly upU: N = uniform(this.up)
  private readonly aheadU: N = uniform(this.ahead)
  private readonly rightInvU: N = uniform(this.rightInv)
  private readonly upInvU: N = uniform(this.upInv)
  private readonly readyU: N = uniform(0)
  /** The planet's edge as the sine under level: nothing is painted below it. */
  private readonly edgeU: N = uniform(0)
  private readonly canvas = new Vector2()
  private disposed = false

  constructor(private readonly source: () => PaintedDeckSource | null, haze: Record<string, N>) {
    this.target.texture.name = 'Sky cloud view'
    const m = this.material
    m.name = 'Sky cloud view'
    m.depthTest = m.depthWrite = false
    m.blending = NoBlending
    m.toneMapped = false
    m.fragmentNode = Fn(() => {
      const at: N = uv()
      const direction = this.aheadU.add(this.rightU.mul(at.x.mul(2).sub(1))).add(this.upU.mul(float(1).sub(at.y.mul(2)))).normalize().toVar()
      const out = vec4(0).toVar()
      If(direction.y.greaterThan(this.edgeU), () => { out.assign(this.painter.node(direction, this.painter.eye, 3, haze as never)) })
      return out
    })()
    this.quad = new QuadMesh(m)
    this.quad.name = 'Sky cloud view'
    if (typeof window !== 'undefined') (window as unknown as { __skyMap?: unknown }).__skyMap = this.stats
  }

  get ready(): N { return this.readyU }

  node(direction: N): N {
    const depth = dot(direction, this.aheadU).toVar()
    const at = vec2(dot(direction, this.rightInvU), dot(direction, this.upInvU)).div(max(depth, 1e-3)).toVar()
    const inside = depth.greaterThan(1e-3).and(max(abs(at.x), abs(at.y)).lessThan(1.01))
    return select(inside, this.pictureNode.sample(vec2(at.x.mul(0.5).add(0.5), float(0.5).sub(at.y.mul(0.5)))).level(float(0)), vec4(0))
  }

  discover(renderer: WebGPURenderer): void { if (!this.stats.ready) this.draw(renderer) }

  update(renderer: WebGPURenderer): void {
    if (!this.draw(renderer)) return
    this.stats.ready = true
    this.stats.pieces++
    this.stats.maps++
    this.readyU.value = 1
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.painter.dispose()
    deferTextureDispose(this.target)
    this.material.dispose()
  }

  private draw(renderer: WebGPURenderer): boolean {
    const src = this.disposed ? null : this.source(), cam = src?.camera
    if (!src || !cam || !(src.clouds.worldSize > 0)) return false
    renderer.getDrawingBufferSize(this.canvas)
    const w = Math.max(1, Math.round(this.canvas.x * SKY_VIEW_SHARE)), h = Math.max(1, Math.round(this.canvas.y * SKY_VIEW_SHARE))
    if (this.target.width !== w || this.target.height !== h) { this.target.setSize(w, h); this.stats.size = [w, h] }
    cam.updateMatrixWorld()
    const m = cam.matrixWorld.elements, p = cam.projectionMatrix.elements, x = 1 / p[0], y = 1 / p[5]
    this.right.set(m[0], m[1], m[2]).normalize()
    this.up.set(m[4], m[5], m[6]).normalize()
    this.ahead.set(-m[8], -m[9], -m[10]).normalize()
    this.rightInv.copy(this.right).multiplyScalar(1 / x); this.right.multiplyScalar(x)
    this.upInv.copy(this.up).multiplyScalar(1 / y); this.up.multiplyScalar(y)
    const cf = curveFactor(), k = cf > 0 ? 1 / (1 + Math.max(0, src.eye.y) * cf) : 1
    this.edgeU.value = -Math.sqrt(1 - k * k) - 0.01
    this.painter.source = src
    this.painter.prepare()
    const mrt = renderer.getMRT()
    _state = RendererUtils.resetRendererState(renderer, _state as never)
    try {
      if (mrt) renderer.setMRT(null)
      renderer.autoClear = false
      renderer.setRenderTarget(this.target)
      this.quad.render(renderer)
      renderer.setRenderTarget(null)
    } finally {
      if (mrt) renderer.setMRT(mrt)
      RendererUtils.restoreRendererState(renderer, _state as never)
    }
    return true
  }
}
