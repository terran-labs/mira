/**
 * The light a Land brush lays on the ground it is about to shape (#1822). The owner, 31 December 2026:
 * "Something like a green glow would look better than the current solid ring ... The glow should of
 * course drape over the surface of existing terrain rather than just intersecting it".
 *
 * One grid of points on the ground's own lattice, each at the height the ground is drawn at, so the
 * light follows every ridge and hollow and goes up with a hill while it is raised. Its colour comes
 * from the brush's shape alone (stencils.ts), painted once into a small texture when it is chosen: a fine
 * bright rim along its outline, light spilling to both sides of it, and inside a soft fill that is as
 * strong as the brush is there.
 * It gives the same light on the screen by day and by night. Inside, it dims the ground about as much
 * as it lights it: that is what shows on snow in the sun, and dark rock keeps its own shape under it.
 *
 * It is made when the Build card is first opened and its shader is built out of sight; until then
 * nothing is shown. Where the browser cannot build a shader beside the game (an old WebGL), that would
 * stop a frame in view, so there it is made with the first world and built under the entry's cover.
 * There is one for as long as the page is open, in every world, and every cover prepares it again.
 */
import * as THREE from 'three/webgpu'
import { Fn, cameraPosition, float, positionGeometry, smoothstep, texture, toneMappingExposure, uniform, vec2 } from 'three/tsl'
import { nearestImage } from '../../shared/wrap'
import type { Game, System } from '../core/Game'
import { stencilOf } from '../world/terrain/stencils'
import { registerAcrossWater } from '../world/water/acrossSurface'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

export interface BrushMark {
  readonly x: number
  readonly z: number
  /** How far the brush reaches, m. */
  readonly r: number
  /** Its shape (stencils.ts) and how far that is turned, radians. The round one without. */
  readonly shape?: number
  readonly turn?: number
  /** Nothing can be done here: the light is red. */
  readonly refused?: boolean
  /** The brush is down: the light is stronger. */
  readonly pressed?: boolean
  /** The ground under it has just changed: every point is read again at once. */
  readonly fresh?: boolean
}

const GREEN = new THREE.Color(0.1, 1, 0.34), RED = new THREE.Color(1, 0.13, 0.06)
/** Squares from the middle of the grid to its side. A wide brush takes wider squares, not more of them. */
const RINGS = 24
const SIDE = 2 * RINGS + 1
/** Ground that changed without word of it is read again in this many frames. */
const TURNS = 8
/** The shape's picture: points along a side, and how many brush widths it reaches from the middle. */
const TEXELS = 64, SPAN = 1.25
/** How far the light goes from the middle: what spills past the rim is gone by then. */
const reachOf = (r: number): number => r * 1.16 + 3

/** The squares from the middle outward, so the first rings alone can be drawn. */
function ringIndex(): Uint16Array {
  const index = new Uint16Array((2 * RINGS) ** 2 * 6)
  let at = 0
  for (let ring = 1; ring <= RINGS; ring++) {
    for (let iz = RINGS - ring; iz < RINGS + ring; iz++) {
      const edge = iz === RINGS - ring || iz === RINGS + ring - 1
      for (let ix = RINGS - ring; ix < RINGS + ring; ix += edge ? 1 : 2 * ring - 1) {
        // The ground's own two triangles: its squares are cut from the east corner to the south one.
        const a = iz * SIDE + ix, b = a + 1, c = a + SIDE
        index.set([a, c, b, b, c, c + 1], at)
        at += 6
      }
    }
  }
  return index
}

export class BrushGlow implements System {
  private made?: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicNodeMaterial>
  private readonly points = new THREE.BufferAttribute(new Float32Array(SIDE * SIDE * 3), 3).setUsage(THREE.StreamDrawUsage)
  private readonly origin: N = uniform(new THREE.Vector3())
  private readonly middle: N = uniform(new THREE.Vector2())
  private readonly radius: N = uniform(1)
  private readonly way: N = uniform(new THREE.Vector2(1, 0))
  private readonly picture = new THREE.DataTexture(new Uint16Array(TEXELS * TEXELS * 2), TEXELS, TEXELS, THREE.RGFormat, THREE.HalfFloatType)
  private readonly press: N = uniform(0)
  private readonly lift: N = uniform(0.4)
  private readonly tint: N = uniform(GREEN.clone())
  private ready = false
  private shape = -1
  private step = 0
  private rings = 0
  private turn = 0

  constructor(private readonly game: Pick<Game, 'scene' | 'camera' | 'warmHiddenMeshes' | 'buildsAside'>) {}

  precompileMeshes(): THREE.Mesh[] { return this.made || !this.game.buildsAside ? [this.mesh] : [] }
  precompileQualityMeshes(): THREE.Mesh[] { return this.made ? [this.made] : [] }

  get mesh(): THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicNodeMaterial> { return this.made ??= this.make() }

  private make(): THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicNodeMaterial> {
    this.picture.minFilter = this.picture.magFilter = THREE.LinearFilter
    this.picture.name = 'build brush shape'
    this.take(0)
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', this.points)
    geometry.setIndex(new THREE.BufferAttribute(ringIndex(), 1))
    const mesh = new THREE.Mesh(geometry, this.material())
    mesh.name = 'build-brush-glow'
    mesh.frustumCulled = false
    mesh.visible = false
    mesh.renderOrder = 4
    // It lies on the water wherever there is any, and a brush reaches further than the water sorts by distance.
    registerAcrossWater(mesh, 'above')
    this.game.scene.add(mesh)
    this.game.warmHiddenMeshes([mesh], () => { this.ready = true })
    return mesh
  }

  /** Paint a shape: how strongly it works, and how far its outline is, both in brush widths. */
  private take(shape: number): void {
    if (shape === this.shape) return
    this.shape = shape
    const stencil = stencilOf(shape), data = this.picture.image.data as Uint16Array
    const at = (i: number): number => ((i + 0.5) / TEXELS * 2 - 1) * SPAN
    for (let iz = 0, i = 0; iz < TEXELS; iz++) {
      for (let ix = 0; ix < TEXELS; ix++) {
        data[i++] = THREE.DataUtils.toHalfFloat(stencil.weight(at(ix), at(iz)))
        data[i++] = THREE.DataUtils.toHalfFloat(stencil.edge(at(ix), at(iz)))
      }
    }
    this.picture.needsUpdate = true
  }

  private material(): THREE.MeshBasicNodeMaterial {
    const m = new THREE.MeshBasicNodeMaterial({ name: 'build brush glow', transparent: true, depthWrite: false })
    // Toward the eye, so each point stays where it is on the screen and lies before the ground there,
    // which is drawn in larger triangles far away. Under a wide brush both are coarse, and a cliff came through.
    m.positionNode = Fn(() => {
      const toEye = (cameraPosition as N).sub(positionGeometry).sub(this.origin).toVar()
      const away = toEye.length().max(0.01).toVar()
      return (positionGeometry as N).add(toEye.mul(away.mul(0.006).add(this.lift).min(away.mul(0.5)).div(away)))
    })()
    const from: N = (positionGeometry as N).xz.sub(this.middle).toVarying('vBrushAt')
    // What the brush does here, and the light that is there: x the rim and what it spills, y the fill.
    const parts: N = Fn(() => {
      const r = this.radius, way = this.way
      const at = vec2(from.x.mul(way.x).sub(from.y.mul(way.y)), from.x.mul(way.y).add(from.y.mul(way.x))).div(r).toVar()
      // Past the picture's side the outline is as much further off as the place is from that side.
      const held = at.clamp(-SPAN * (1 - 1 / TEXELS), SPAN * (1 - 1 / TEXELS)).toVar()
      const shape = texture(this.picture, held.div(2 * SPAN).add(0.5)).toVar()
      const past = shape.y.add(at.distance(held)).mul(r).toVar()
      // The rim is at least a pixel and a half wide from any height, but no wider where the ground is seen edge-on:
      // there one pixel is many metres, and single ones far from the rim lit up.
      const rim: N = float(1).sub(smoothstep(0, past.fwidth().mul(1.5).clamp(0.28, r.mul(0.05).max(0.8)), past.abs())).toVar()
      const spill: N = past.max(0).div(r.mul(0.035).add(0.6)).add(past.min(0).negate().div(r.mul(0.11).add(1.2))).negate().exp().toVar()
      const fill: N = shape.x.mul(0.11).add(smoothstep(0, 0.01, past.negate().div(r)).mul(0.03)).mul(this.press.mul(0.8).add(1)).toVar()
      return vec2(rim.mul(1.5).add(spill.mul(this.press.mul(0.25).add(0.6))), fill)
    })().toVar()
    m.colorNode = (this.tint as N).mul(parts.x.add(parts.y)).div((toneMappingExposure as N).max(1e-3))
    m.opacityNode = parts.x.mul(0.55).add(parts.y.mul(1.4)).min(0.8)
    m.fog = false
    m.blending = THREE.CustomBlending
    m.blendSrc = m.blendSrcAlpha = THREE.OneFactor
    m.blendDst = m.blendDstAlpha = THREE.OneMinusSrcAlphaFactor
    return m
  }

  /**
   * Show the brush there, or nothing. `surface` is the ground as it is drawn, or the water over it;
   * `cell` and `size` are the ground's lattice and how far it goes before it repeats (0: never).
   */
  show(at: BrushMark | null, surface: (x: number, z: number) => number, cell = 4, size = 0): void {
    this.mesh.visible = !!at && this.ready
    if (!at || !this.ready) return
    const eye = this.game.camera.position
    const x = nearestImage(at.x, eye.x, size), z = nearestImage(at.z, eye.z, size), reach = reachOf(at.r)
    const step = cell * Math.ceil(reach / (cell * (RINGS - 1))), rings = Math.ceil(reach / step) + 1
    const onLattice = (v: number): number => Math.round((v + size / 2) / step) * step - size / 2
    const mx = onLattice(x), mz = onLattice(z), p = this.mesh.position
    const all = at.fresh || step !== this.step || rings > this.rings || mx !== p.x || mz !== p.z
    if (all) {
      const y = surface(mx, mz)
      p.set(mx, Number.isFinite(y) ? y : 0, mz)
      this.mesh.updateMatrixWorld()
    }
    this.step = step
    this.rings = rings
    this.turn = (this.turn + 1) % TURNS
    this.read(surface, all ? 0 : this.turn, all ? 1 : TURNS)
    this.mesh.geometry.setDrawRange(0, (2 * rings) ** 2 * 6)
    this.origin.value.copy(p)
    this.middle.value.set(x - mx, z - mz)
    this.radius.value = at.r
    this.way.value.set(Math.cos(at.turn ?? 0), Math.sin(at.turn ?? 0))
    this.take(at.shape ?? 0)
    this.lift.value = 0.4 + (step - cell) * 0.75
    this.press.value = at.pressed ? 1 : 0
    this.tint.value.copy(at.refused ? RED : GREEN)
  }

  /** Lay every `every`-th row of points on the ground, from the `first`. */
  private read(surface: (x: number, z: number) => number, first: number, every: number): void {
    const { array } = this.points, { x, y, z } = this.mesh.position, { rings, step } = this
    let moved = every === 1
    for (let iz = -rings + first; iz <= rings; iz += every) {
      for (let ix = -rings, i = ((iz + RINGS) * SIDE + ix + RINGS) * 3; ix <= rings; ix++, i += 3) {
        const h = surface(x + ix * step, z + iz * step), up = Number.isFinite(h) ? h - y : 0
        // What is not sent to the graphics card is not noted either, or ground that moves slowly would never be.
        if (!moved && Math.abs(up - array[i + 1]) <= 0.01) continue
        moved = true
        array[i] = ix * step
        array[i + 1] = up
        array[i + 2] = iz * step
      }
    }
    if (moved) this.points.needsUpdate = true
  }
}
