/**
 * Rey's Snowboard-Style Glowing Energy Field Hoverboard (#459).
 *
 * Follows the owner's 8 December 2026 look specification strictly:
 *   'Hoverboard should use similar maglev-style glows as the hovercraft does, but it should be
 *   one continuous glow wave underneath the whole board rather than separate coils in different
 *   areas of the craft. You can keep it clean and simple: a glowing force field for the board
 *   with the maglev underneath. You don't need hard structures on the board.'
 *
 * Geometry:
 *   - Zero solid structural hardware boxes, zero bitmap textures.
 *   - Twin-tip snowboard-shaped glowing energy membrane with gently upturned nose & tail kicks.
 *   - Single unbroken travelling maglev wave ribbon flowing continuously along the entire
 *     underside of the board, flaring warmly when automatic maglev landing cushion activates.
 *   - The membrane and the wave split per fragment at the local water surface.
 *   - The wave is cast on the surface under the board (`conformGlow`): every corner of it lies on
 *     the land or the liquid below, wider and fainter the higher the board rides, and gone well
 *     above the ground. Nothing of it hangs in the air (the owner, 31 December 2026: "The glow
 *     underneath the board should actually be projected onto the ground surface. It shouldn't
 *     just be a surface floating below him.").
 */
import { REY_BOARD_LENGTH, REY_BOARD_WIDTH, boardDeckHeight, boardWidthAt } from './boardContact'
import * as T from 'three/webgpu'
import { retire } from '../../core/retire'
import {
  abs, attribute, cameraPosition, float, mix, modelWorldMatrixInverse, positionLocal, pow, sin, smoothstep, uniform, uv, vec3, vec4,
} from 'three/tsl'
import { fadeGlowWithWater } from '../../world/water/glowSight'
import { attachFollowingWaterHalf, weighWaterHalf } from '../../world/water/sideOfSurface'
import { BOARD_REZ_SECONDS, BoardEmitter } from './boardEmitter'

/** Build a smooth twin-tip snowboard deck BufferGeometry with gently kicked nose & tail. */
function buildSnowboardFieldGeometry(length = 1.72, width = 0.48, segL = 24, segW = 8): T.BufferGeometry {
  const geom = new T.BufferGeometry()
  const verts: number[] = []
  const uvs: number[] = []
  const indices: number[] = []
  const halfL = length * 0.5
  for (let i = 0; i <= segL; i++) {
    const v = i / segL // 0 = nose (-Z), 1 = tail (+Z)
    const s = v * 2 - 1
    const halfWidth = boardWidthAt(s, width)
    for (let j = 0; j <= segW; j++) {
      const u = j / segW
      const across = u * 2 - 1
      verts.push(across * halfWidth, boardDeckHeight(s, across), s * halfL)
      uvs.push(u, v)
    }
  }

  const row = segW + 1
  for (let i = 0; i < segL; i++) {
    for (let j = 0; j < segW; j++) {
      const a = i * row + j
      const b = a + 1
      const c = a + row
      const d = c + 1
      indices.push(a, c, b, b, c, d)
    }
  }

  geom.setAttribute('position', new T.Float32BufferAttribute(verts, 3))
  geom.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2))
  geom.setIndex(indices)
  geom.computeVertexNormals()
  return geom
}

/**
 * The glow lies this far above the surface it is cast on (m). The land as drawn is made of flat
 * triangles, coarser on a phone, and on a curved slope they stand a few centimetres proud of the
 * land's own heights: at 0.05 a triangle of the glow was hidden there.
 */
export const GLOW_GROUND_MARGIN = 0.08
/** The glow is whole with the board up to this high above the surface, and gone at the second height (m). */
export const GLOW_FULL_HEIGHT = 0.9
export const GLOW_FADE_HEIGHT = 3.2
/** How much wider than the board the pool is at the surface, and how much more for each metre of height. */
export const GLOW_SPREAD = 1.2
export const GLOW_SPREAD_PER_M = 0.4
/**
 * The glow is drawn this much nearer the eye than it lies (m), along the line of sight, so it
 * stays where it is on the screen. The land as drawn is flat triangles, coarser on a phone, and
 * on a slope they stand proud of the land's own heights by more than any margin that would still
 * look laid on the ground: a strip of the glow was hidden there. It is less than the ride
 * height, so the glow never comes in front of his boots.
 */
export const GLOW_SIGHT_PULL = 0.25
/** A surface this far above the board still takes the glow, and from the second height none (m). */
const GLOW_BURIED = 0.2, GLOW_BURIED_END = 0.45
/** The glow is made of this many strips along and across. Each corner asks the surface once a frame. */
const GLOW_ALONG = 20, GLOW_ACROSS = 4
const GLOW_LENGTH = 1.66, GLOW_WIDTH = 0.56
/** No corner of the glow is further than this from the board (m): its bounds for culling and the water split. */
const GLOW_BOUNDS = Math.hypot(GLOW_FADE_HEIGHT + 1.5, GLOW_LENGTH * 0.5 * (GLOW_SPREAD + GLOW_SPREAD_PER_M * GLOW_FADE_HEIGHT))

const ease = (t: number): number => { const u = t < 0 ? 0 : t > 1 ? 1 : t; return u * u * (3 - 2 * u) }

/** How many times wider than the board the pool of light is, for a board `height` above the surface. */
export function glowSpread(height: number): number {
  const h = Number.isFinite(height) ? Math.max(0, Math.min(GLOW_FADE_HEIGHT, height)) : 0
  return GLOW_SPREAD + GLOW_SPREAD_PER_M * h
}

/**
 * How strong the glow is on a surface `height` below the board, 0 to 1. Whole near the surface,
 * thinner as the same light covers more of it, and gone at `GLOW_FADE_HEIGHT`. A surface well
 * above the board takes none: the light is cast down.
 */
export function glowStrength(height: number): number {
  if (!Number.isFinite(height) || height >= GLOW_FADE_HEIGHT || height <= -GLOW_BURIED_END) return 0
  const fade = 1 - ease((height - GLOW_FULL_HEIGHT) / (GLOW_FADE_HEIGHT - GLOW_FULL_HEIGHT))
  const buried = ease((height + GLOW_BURIED_END) / (GLOW_BURIED_END - GLOW_BURIED))
  return fade * buried * GLOW_SPREAD / glowSpread(height)
}

export interface HoverboardShaderBundle {
  readonly deckMaterial: T.MeshBasicNodeMaterial
  readonly waveMaterial: T.MeshBasicNodeMaterial
  readonly time: { value: number }
  readonly deploy: { value: number }
  readonly speed: { value: number }
  readonly cushion: { value: number }
  readonly carve: { value: number }
  readonly tint: { value: T.Color }
}

/**
 * Create the two procedural TSL materials for Rey's energy hoverboard:
 *   1) Glowing twin-tip force-field deck membrane with razor-bright perimeter rim.
 *   2) Single continuous travelling maglev glow wave running nose-to-tail underneath.
 */
export function createHoverboardMaterials(initialTint: T.ColorRepresentation = '#49e6ff'): HoverboardShaderBundle {
  const time = uniform(0)
  const deploy = uniform(0)
  const speed = uniform(0)
  const cushion = uniform(0)
  const carve = uniform(0)
  const tint = uniform(new T.Color(initialTint))

  const coord = uv()
  // Use board-space distances so the short ends and long rails carry the same thin rim.
  const across = coord.x.sub(0.5).mul(2)
  const edgeX = abs(across)
  const edgeY = abs(coord.y.sub(0.5)).mul(2)
  const tipTaper = float(1).sub(smoothstep(float(0.72), float(1), edgeY).mul(0.8))
  const sideDistance = float(1).sub(edgeX).mul(tipTaper).mul(REY_BOARD_WIDTH * 0.43)
  const endDistance = float(1).sub(edgeY).mul(REY_BOARD_LENGTH * 0.5)
  const rimDistance = sideDistance.min(endDistance)
  // Keep a colored outline at grazing angles and filter the bright inner line separately.
  const metresPerPixel = rimDistance.fwidth().max(0.0001)
  const rimFootprint = metresPerPixel.mul(0.65)
  const rimWidth = float(0.034).add(rimFootprint)
  const rim = float(1).sub(smoothstep(float(0.005), rimWidth, rimDistance))
  const rimCoverage = float(0.034).div(rimWidth).max(0.45)
  const lineWidth = float(0.009).add(rimFootprint)
  const line = float(1).sub(smoothstep(float(0.002), lineWidth, abs(rimDistance.sub(0.016))))
    .mul(float(0.009).div(lineWidth))
  // Keep a roughly one-pixel color band when the authored rim becomes subpixel.
  // Bound it in board space so an edge-on deck does not fill with the rail color.
  const undersampled = smoothstep(float(0.024), float(0.054), metresPerPixel)
  const pixelBand = float(1).sub(smoothstep(metresPerPixel.mul(0.65), metresPerPixel.mul(1.4), rimDistance))
  const edgeLimit = float(1).sub(smoothstep(float(0.048), float(0.095), rimDistance))
  const rimFloor = pixelBand.mul(edgeLimit).mul(undersampled)
  const carveSide = across.mul(carve).max(0)
  const charge = speed.mul(0.035).min(1)

  // Constant phase velocity keeps the stream continuous as speed and cushion change.
  const fieldPhase = coord.y.mul(17).add(edgeX.mul(1.5)).sub(time.mul(5.5))
  const fieldAA = float(1).sub(smoothstep(float(0.9), float(2.8), fieldPhase.fwidth()))
  const fieldFlow = sin(fieldPhase).mul(fieldAA).mul(0.5).add(0.5)
  const membrane = float(0.028).add(fieldFlow.mul(float(0.035).add(charge.mul(0.025))))
  const edgeCover = rim.mul(rimCoverage).max(rimFloor.mul(0.82))
    .mul(float(0.82).add(carveSide.mul(0.10)).add(cushion.mul(0.10)))
  const fieldColor = tint.mul(float(0.62).sub(rim.mul(0.28)))
  const lineColor = tint.mul(float(1.65).add(carveSide.mul(0.35)).add(cushion.mul(0.55)))
  const deckColor = mix(mix(fieldColor, lineColor, line), tint.mul(0.88), rimFloor)

  // The arc touches down at 14%. A pair of scan lines travels from the
  // waist to the tips. A short lattice precedes each line in deck UVs,
  // so it follows the kicked ends and reverses exactly on a second tap.
  const front = deploy.sub(.14).mul(1.26)
  const distance = edgeY.sub(front)
  const pixel = edgeY.fwidth().clamp(.002, .04)
  const solid = smoothstep(pixel.negate(), pixel, distance).oneMinus()
  const scan = smoothstep(.004, pixel.add(.022), abs(distance)).oneMinus()
  const wireDistance = (cells: typeof edgeY) =>
    abs(cells.add(.5).fract().sub(.5)).div(cells.fwidth().clamp(.015, .5))
  const wires = wireDistance(coord.x.mul(6)).min(wireDistance(coord.y.mul(24)))
  const grid = smoothstep(.36, 1.35, wires).oneMinus()
  const fringe = smoothstep(0, .18, distance).oneMinus().mul(smoothstep(-.06, 0, distance))
    .mul(smoothstep(.13, .18, deploy))
  const energy = scan.max(fringe.mul(grid.mul(.86).add(.1)))
  const plasma = mix(vec3(.025, 1.6, 3.4), vec3(1.35, 4.8, 5.8), scan)

  const deckMaterial = new T.MeshBasicNodeMaterial()
  deckMaterial.name = 'rey-hoverboard-deck'
  deckMaterial.userData.cloudedTransparency = true
  deckMaterial.colorNode = mix(deckColor, plasma, energy.mul(2.5).min(1))
  deckMaterial.opacityNode = membrane.add(edgeCover).clamp(0, .94).mul(solid).max(energy)
  deckMaterial.transparent = true
  deckMaterial.depthWrite = false
  deckMaterial.fog = false
  // Straight alpha lets the rim replace bright reflections. Water halves weight coverage once.
  deckMaterial.blending = T.NormalBlending
  deckMaterial.side = T.DoubleSide
  deckMaterial.forceSinglePass = true
  fadeGlowWithWater(deckMaterial, 'alpha')
  weighWaterHalf(deckMaterial)

  // One soft pool of light cast on the surface below. A positive floor keeps the wave joined
  // between crests. `glowReach` is how much of it reaches each corner (`conformGlow`).
  const wave = sin(coord.y.mul(8.5).add(edgeX.mul(0.9)).sub(time.mul(7.5))).mul(0.5).add(0.5)
  const centerFocus = pow(float(1).sub(edgeX.mul(edgeX)).max(0), float(2))
  const nearestEnd = coord.y.min(float(1).sub(coord.y))
  const endFade = smoothstep(float(0), float(0.16), nearestEnd)
  const waveBand = float(0.085).add(wave.mul(0.12)).add(charge.mul(0.035))
  const maglevStrength = centerFocus.mul(endFade).mul(waveBand).mul(float(1).add(cushion.mul(1.1))).mul(solid)
  const waveColor = mix(tint, vec3(0.82, 0.98, 1), cushion.mul(0.22))
    .mul(float(1.1).add(cushion.mul(0.65)))

  const waveMaterial = new T.MeshBasicNodeMaterial()
  waveMaterial.name = 'rey-hoverboard-wave'
  waveMaterial.userData.cloudedTransparency = true
  waveMaterial.colorNode = waveColor
  waveMaterial.opacityNode = maglevStrength.mul(deploy).mul(attribute('glowReach', 'float')).mul(2.2).clamp(0, 0.96)
  waveMaterial.transparent = true
  waveMaterial.depthWrite = false
  waveMaterial.fog = false
  waveMaterial.blending = T.AdditiveBlending
  waveMaterial.side = T.DoubleSide
  waveMaterial.forceSinglePass = true
  // Drawn a little nearer the eye than it lies (`GLOW_SIGHT_PULL`), so drawn land does not hide it.
  const eye = modelWorldMatrixInverse.mul(vec4(cameraPosition, 1)).xyz
  waveMaterial.positionNode = positionLocal.add(eye.sub(positionLocal).normalize().mul(GLOW_SIGHT_PULL))
  waveMaterial.polygonOffset = true
  waveMaterial.polygonOffsetFactor = -4
  waveMaterial.polygonOffsetUnits = -4
  fadeGlowWithWater(waveMaterial, 'additive')
  weighWaterHalf(waveMaterial)

  return { deckMaterial, waveMaterial, time, deploy, speed, cushion, carve, tint }
}

/**
 * Visual assembly for Rey's hoverboard: glowing twin-tip energy deck + continuous unbroken
 * travelling maglev wave cast on the surface underneath (zero solid structural parts).
 */
export class EnergyHoverboard {
  readonly object = new T.Group()
  readonly emitter = new BoardEmitter()
  readonly deckMesh: T.Mesh
  readonly waveMesh: T.Mesh
  readonly bundle: HoverboardShaderBundle
  private readonly deckLevels: readonly T.BufferGeometry[]
  private readonly detachDeckHalf: () => void
  private readonly detachWaveHalf: () => void
  private level: 0 | 1 | 2 = 0
  private deployAmount = 0
  private elapsed = 0
  /** The wave's corners as built: the board's own outline, in the board's frame. */
  private readonly waveRest: Float32Array
  private readonly glowPoint = new T.Vector3()
  private readonly glowInverse = new T.Matrix4()
  /** Some of the glow reached a surface on the last frame. */
  private glowCast = false

  constructor(initialTint: T.ColorRepresentation = '#49e6ff') {
    this.object.name = 'rey-hoverboard'
    this.bundle = createHoverboardMaterials(initialTint)
    this.emitter.update(0, 0, this.bundle.tint.value)
    this.object.add(this.emitter.arc.mesh)

    this.deckLevels = [
      buildSnowboardFieldGeometry(REY_BOARD_LENGTH, REY_BOARD_WIDTH, 24, 8),
      buildSnowboardFieldGeometry(REY_BOARD_LENGTH, REY_BOARD_WIDTH, 16, 4),
    ]
    this.deckMesh = new T.Mesh(this.deckLevels[0], this.bundle.deckMaterial)
    this.deckMesh.name = 'rey-hoverboard-deck'
    this.deckMesh.renderOrder = 2

    const waveGeometry = buildSnowboardFieldGeometry(GLOW_LENGTH, GLOW_WIDTH, GLOW_ALONG, GLOW_ACROSS)
    // Nothing is lit until the glow has been cast on a surface.
    waveGeometry.setAttribute('glowReach', new T.Float32BufferAttribute(new Float32Array(waveGeometry.getAttribute('position').count), 1))
    this.waveMesh = new T.Mesh(waveGeometry, this.bundle.waveMaterial)
    this.waveMesh.name = 'rey-hoverboard-maglev-wave'
    this.waveMesh.renderOrder = 1
    this.waveRest = Float32Array.from(waveGeometry.getAttribute('position').array)

    this.object.add(this.deckMesh, this.waveMesh)
    this.object.visible = false
    const deckReach = Math.max(...this.deckLevels.map(boardReach))
    this.detachDeckHalf = attachFollowingWaterHalf(this.deckMesh, deckReach)
    this.detachWaveHalf = attachFollowingWaterHalf(this.waveMesh, GLOW_BOUNDS)
    // The corners lie on the surface, up to `GLOW_BOUNDS` from the board: cull by that, not by the outline.
    waveGeometry.boundingSphere = new T.Sphere(new T.Vector3(), GLOW_BOUNDS)
  }

  get detail(): 0 | 1 | 2 {
    return this.level
  }

  setDetail(level: 0 | 1 | 2): void {
    if (level === this.level) return
    this.level = level
    this.emitter.baton.dock.visible = level === 0
    this.emitter.update(this.deployAmount, this.elapsed, this.bundle.tint.value)
    // The character far tier supplies a combined rider and board silhouette.
    this.deckMesh.visible = level !== 2
    this.waveMesh.visible = level === 0
    if (level !== 2) {
      const geometry = this.deckLevels[level]
      this.deckMesh.geometry = geometry
      const farDeck = this.deckMesh.children.find(child => child.userData.waterFarHalf === true)
      if (farDeck instanceof T.Mesh) farDeck.geometry = geometry
    }
  }

  setTint(color: T.ColorRepresentation): void {
    this.bundle.tint.value.set(color)
    this.emitter.update(this.deployAmount, this.elapsed, this.bundle.tint.value)
  }

  get deployed(): number {
    return this.deployAmount
  }

  update(dt: number, active: boolean, speed: number, carve: number, cushion: number): void {
    const step = Number.isFinite(dt) && dt > 0 ? dt : 0
    this.elapsed += Math.min(step, .1)
    // Spend real elapsed time on the sweep even if a frame was missed.
    const delta = Math.min(1, step / BOARD_REZ_SECONDS)
    this.deployAmount = active ? Math.min(1, this.deployAmount + delta) : Math.max(0, this.deployAmount - delta)
    this.emitter.update(this.deployAmount, this.elapsed, this.bundle.tint.value)

    this.bundle.time.value = this.elapsed
    this.bundle.deploy.value = this.deployAmount
    this.bundle.speed.value = Math.max(0, Math.min(80, Number.isFinite(speed) ? speed : 0))
    this.bundle.carve.value = Math.max(-1, Math.min(1, Number.isFinite(carve) ? carve : 0))
    this.bundle.cushion.value = Math.max(0, Math.min(1, Number.isFinite(cushion) ? cushion : 0))

    this.object.visible = this.deployAmount > 0.01
  }

  /**
   * Cast the glow on the surface under the board. Call once the board stands where it will be
   * drawn. `surfaceAt` is the height of the land or liquid at a place in the world; without one
   * the glow is off, as it is for a stowed board.
   *
   * Each corner of the wave is the board's outline carried straight down: spread about the
   * board's middle by `glowSpread`, then set on the surface under it, `GLOW_GROUND_MARGIN` clear.
   * Its strength is `glowStrength` of its own height under the board, so a bank beside the board
   * is lit more than a hollow, and a board turned on its side or over casts nothing down.
   */
  conformGlow(surfaceAt: ((x: number, z: number) => number) | undefined): void {
    const wave = this.waveMesh, geometry = wave.geometry
    const position = geometry.getAttribute('position') as T.BufferAttribute
    const reach = geometry.getAttribute('glowReach') as T.BufferAttribute
    const dark = (): void => {
      if (!this.glowCast) return
      ;(reach.array as Float32Array).fill(0)
      reach.needsUpdate = true
      this.glowCast = false
    }
    if (!surfaceAt || !this.object.visible || !wave.visible) return dark()
    wave.updateWorldMatrix(true, false)
    const world = wave.matrixWorld, e = world.elements
    // The underside faces down by the board's own up axis.
    const facing = ease((e[5] / (Math.hypot(e[4], e[5], e[6]) || 1) - 0.15) / 0.5)
    const middle = surfaceAt(e[12], e[14])
    const height = e[13] - middle
    if (!(facing > 0) || !Number.isFinite(height) || height > GLOW_FADE_HEIGHT + 1.5) return dark()
    const spread = glowSpread(height)
    const inverse = this.glowInverse.copy(world).invert()
    const rest = this.waveRest, p = this.glowPoint
    const out = position.array as Float32Array, lit = reach.array as Float32Array
    let cast = false
    for (let n = 0; n < position.count; n++) {
      p.set(rest[n * 3] * spread, rest[n * 3 + 1], rest[n * 3 + 2] * spread).applyMatrix4(world)
      const surface = surfaceAt(p.x, p.z)
      const known = Number.isFinite(surface)
      const strength = known ? glowStrength(p.y - surface) * facing : 0
      // A wall beside the board is not climbed, and a place that is not known keeps the middle's height.
      p.y = known
        ? Math.max(p.y - GLOW_FADE_HEIGHT - 1.5, Math.min(surface, p.y + GLOW_BURIED_END)) + GLOW_GROUND_MARGIN
        : middle + GLOW_GROUND_MARGIN
      p.applyMatrix4(inverse)
      out[n * 3] = p.x; out[n * 3 + 1] = p.y; out[n * 3 + 2] = p.z
      lit[n] = strength
      cast ||= strength > 0
    }
    if (!cast) return dark()
    position.needsUpdate = true
    reach.needsUpdate = true
    this.glowCast = true
  }

  dispose(): void {
    this.emitter.dispose()
    this.detachDeckHalf()
    this.detachWaveHalf()
    this.object.removeFromParent()
    for (const geometry of this.deckLevels) geometry.dispose()
    this.waveMesh.geometry.dispose()
    this.bundle.deckMaterial.dispose()
    this.bundle.waveMaterial.dispose()
    retire(this.object)
  }
}

function boardReach(geometry: T.BufferGeometry): number {
  geometry.computeBoundingSphere()
  const { center, radius } = geometry.boundingSphere!
  return center.length() + radius
}
