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
 *   - The wave is laid on the ground where the ground comes up to it (`conformGlow`): over a
 *     crest or across a slope it bends to the land a hand's width above it, so it is never cut
 *     off along a hard line (the owner, 31 December 2026: "some kind of smoother projector so it
 *     never cuts into the terrain").
 */
import { REY_BOARD_LENGTH, REY_BOARD_WIDTH, boardDeckHeight, boardWidthAt } from './boardContact'
import * as T from 'three/webgpu'
import { retire } from '../../core/retire'
import {
  abs, float, mix, pow, sin, smoothstep, uniform, uv, vec3,
} from 'three/tsl'
import { fadeGlowWithWater } from '../../world/water/glowSight'
import { attachFollowingWaterHalf, weighWaterHalf } from '../../world/water/sideOfSurface'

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

/** The glow keeps this far above the ground it is laid on (m). */
export const GLOW_GROUND_MARGIN = 0.04
/** No part of the glow is lifted further than this from its place under the deck (m). */
export const GLOW_MAX_LIFT = 0.6
/** Places along and across the glow where the ground is asked, on a grid. The rest is read between them. */
const GLOW_ALONG = 7, GLOW_ACROSS = 3
/** Ground this close under an asked place has every vertex checked (m). */
const GLOW_NEAR = 0.15

/**
 * How far each asked place has to rise, in metres of world height, to clear the ground by
 * `GLOW_GROUND_MARGIN`. `heights` holds the place's own height and the ground's under it, in
 * pairs. Returns the largest lift; a ground that is not known lifts nothing.
 */
export function glowLifts(heights: ArrayLike<number>, lifts: Float32Array): number {
  let most = 0
  for (let i = 0; i < lifts.length; i++) {
    const own = heights[i * 2], ground = heights[i * 2 + 1]
    const lift = Number.isFinite(own) && Number.isFinite(ground) ? Math.min(GLOW_MAX_LIFT, Math.max(0, ground + GLOW_GROUND_MARGIN - own)) : 0
    lifts[i] = lift
    if (lift > most) most = lift
  }
  return most
}

/** The lift at a point of the glow, `u` across and `v` along it (0 to 1), read between the asked places. */
export function glowLiftAt(lifts: ArrayLike<number>, u: number, v: number): number {
  const x = Math.max(0, Math.min(1, u)) * (GLOW_ACROSS - 1), z = Math.max(0, Math.min(1, v)) * (GLOW_ALONG - 1)
  const i = Math.min(GLOW_ACROSS - 2, Math.floor(x)), j = Math.min(GLOW_ALONG - 2, Math.floor(z))
  const fx = x - i, fz = z - j, at = (a: number, b: number) => lifts[b * GLOW_ACROSS + a]
  return (at(i, j) * (1 - fx) + at(i + 1, j) * fx) * (1 - fz) + (at(i, j + 1) * (1 - fx) + at(i + 1, j + 1) * fx) * fz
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

  const deckMaterial = new T.MeshBasicNodeMaterial()
  deckMaterial.name = 'rey-hoverboard-deck'
  deckMaterial.userData.cloudedTransparency = true
  deckMaterial.colorNode = deckColor
  deckMaterial.opacityNode = membrane.add(edgeCover).mul(deploy).clamp(0, 0.94)
  deckMaterial.transparent = true
  deckMaterial.depthWrite = false
  deckMaterial.fog = false
  // Straight alpha lets the rim replace bright reflections. Water halves weight coverage once.
  deckMaterial.blending = T.NormalBlending
  deckMaterial.side = T.DoubleSide
  deckMaterial.forceSinglePass = true
  fadeGlowWithWater(deckMaterial, 'alpha')
  weighWaterHalf(deckMaterial)

  // One soft underside ribbon. A positive floor keeps the wave joined between crests.
  const wave = sin(coord.y.mul(8.5).add(edgeX.mul(0.9)).sub(time.mul(7.5))).mul(0.5).add(0.5)
  const centerFocus = pow(float(1).sub(edgeX.mul(edgeX)).max(0), float(2))
  const nearestEnd = coord.y.min(float(1).sub(coord.y))
  const endFade = smoothstep(float(0), float(0.16), nearestEnd)
  const waveBand = float(0.085).add(wave.mul(0.12)).add(charge.mul(0.035))
  const maglevStrength = centerFocus.mul(endFade).mul(waveBand).mul(float(1).add(cushion.mul(1.1)))
  const waveColor = mix(tint, vec3(0.82, 0.98, 1), cushion.mul(0.22))
    .mul(float(1.1).add(cushion.mul(0.65)))

  const waveMaterial = new T.MeshBasicNodeMaterial()
  waveMaterial.name = 'rey-hoverboard-wave'
  waveMaterial.userData.cloudedTransparency = true
  waveMaterial.colorNode = waveColor
  waveMaterial.opacityNode = maglevStrength.mul(deploy).clamp(0, 0.96)
  waveMaterial.transparent = true
  waveMaterial.depthWrite = false
  waveMaterial.fog = false
  waveMaterial.blending = T.AdditiveBlending
  waveMaterial.side = T.DoubleSide
  waveMaterial.forceSinglePass = true
  fadeGlowWithWater(waveMaterial, 'additive')
  weighWaterHalf(waveMaterial)

  return { deckMaterial, waveMaterial, time, deploy, speed, cushion, carve, tint }
}

/**
 * Visual assembly for Rey's hoverboard: glowing twin-tip energy deck + continuous unbroken
 * travelling maglev wave field underneath (zero solid structural parts).
 */
export class EnergyHoverboard {
  readonly object = new T.Group()
  readonly deckMesh: T.Mesh
  readonly waveMesh: T.Mesh
  readonly bundle: HoverboardShaderBundle
  private readonly deckLevels: readonly T.BufferGeometry[]
  private readonly detachDeckHalf: () => void
  private readonly detachWaveHalf: () => void
  private level: 0 | 1 | 2 = 0
  private deployAmount = 0
  private elapsed = 0
  /** The wave's vertices as built, flat under the deck. */
  private readonly waveRest: Float32Array
  /** The ground's height under each asked place. */
  private readonly glowGround = new Float32Array(GLOW_ALONG * GLOW_ACROSS)
  /** The lowest the wave lies in its own frame: the asked places are taken there, so none is missed. */
  private readonly waveFloor: number
  private readonly glowPoint = new T.Vector3()
  private glowLifted = false

  constructor(initialTint: T.ColorRepresentation = '#49e6ff') {
    this.object.name = 'rey-hoverboard'
    this.bundle = createHoverboardMaterials(initialTint)

    this.deckLevels = [
      buildSnowboardFieldGeometry(REY_BOARD_LENGTH, REY_BOARD_WIDTH, 24, 8),
      buildSnowboardFieldGeometry(REY_BOARD_LENGTH, REY_BOARD_WIDTH, 16, 4),
    ]
    this.deckMesh = new T.Mesh(this.deckLevels[0], this.bundle.deckMaterial)
    this.deckMesh.name = 'rey-hoverboard-deck'
    this.deckMesh.renderOrder = 2

    const waveGeometry = buildSnowboardFieldGeometry(1.66, 0.56, 28, 6)
    this.waveMesh = new T.Mesh(waveGeometry, this.bundle.waveMaterial)
    this.waveMesh.name = 'rey-hoverboard-maglev-wave'
    this.waveMesh.position.y = -0.095
    this.waveMesh.renderOrder = 1
    this.waveRest = Float32Array.from(waveGeometry.getAttribute('position').array)
    let floor = Infinity
    for (let i = 1; i < this.waveRest.length; i += 3) floor = Math.min(floor, this.waveRest[i])
    this.waveFloor = floor
    // Room for the lift, so a glow laid on a crest is not culled with the flat one's bounds.
    waveGeometry.computeBoundingSphere()
    waveGeometry.boundingSphere!.radius += GLOW_MAX_LIFT

    this.object.add(this.deckMesh, this.waveMesh)
    this.object.visible = false
    const deckReach = Math.max(...this.deckLevels.map(boardReach))
    this.detachDeckHalf = attachFollowingWaterHalf(this.deckMesh, deckReach)
    this.detachWaveHalf = attachFollowingWaterHalf(this.waveMesh, boardReach(waveGeometry))
  }

  get detail(): 0 | 1 | 2 {
    return this.level
  }

  setDetail(level: 0 | 1 | 2): void {
    if (level === this.level) return
    this.level = level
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
  }

  get deployed(): number {
    return this.deployAmount
  }

  update(dt: number, active: boolean, speed: number, carve: number, cushion: number): void {
    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0
    this.elapsed += step
    const target = active ? 1 : 0
    const rate = active ? 11 : 8
    this.deployAmount += (target - this.deployAmount) * (1 - Math.exp(-rate * step))
    if (Math.abs(target - this.deployAmount) < 0.005) this.deployAmount = target

    this.bundle.time.value = this.elapsed
    this.bundle.deploy.value = this.deployAmount
    this.bundle.speed.value = Math.max(0, Math.min(80, Number.isFinite(speed) ? speed : 0))
    this.bundle.carve.value = Math.max(-1, Math.min(1, Number.isFinite(carve) ? carve : 0))
    this.bundle.cushion.value = Math.max(0, Math.min(1, Number.isFinite(cushion) ? cushion : 0))

    // Maglev wave thickens slightly underneath during landing cushion flare.
    this.waveMesh.position.y = -0.095 - this.bundle.cushion.value * 0.08
    this.object.visible = this.deployAmount > 0.01
  }

  /**
   * Lay the glow on the ground where the ground reaches it. Call once the board stands where it
   * will be drawn. `groundAt` is the height of the land at a place in the world. The ground is
   * asked at 21 places on a grid under the wave; each vertex reads the ground between them and
   * rises straight up until it is `GLOW_GROUND_MARGIN` clear, so the ribbon bends over a crest
   * or along a bank instead of passing through it. Away from the ground it costs the 21
   * questions and writes nothing.
   */
  conformGlow(groundAt: ((x: number, z: number) => number) | undefined): void {
    const wave = this.waveMesh, position = wave.geometry.getAttribute('position') as T.BufferAttribute
    const rest = this.waveRest, grounds = this.glowGround, p = this.glowPoint
    const halfL = 1.66 * 0.5, halfW = 0.56 * 0.5
    let near = false
    if (groundAt && this.object.visible && wave.visible) {
      wave.updateWorldMatrix(true, false)
      for (let j = 0; j < GLOW_ALONG; j++) {
        for (let i = 0; i < GLOW_ACROSS; i++) {
          const n = j * GLOW_ACROSS + i
          p.set((i / (GLOW_ACROSS - 1) * 2 - 1) * halfW, this.waveFloor, (j / (GLOW_ALONG - 1) * 2 - 1) * halfL).applyMatrix4(wave.matrixWorld)
          const ground = groundAt(p.x, p.z)
          // Ground that is not known is taken as far below: it lifts nothing.
          grounds[n] = Number.isFinite(ground) ? ground : p.y - 1e3
          // Near enough that a rise between two asked places could reach the glow.
          near ||= grounds[n] + GLOW_GROUND_MARGIN + GLOW_NEAR > p.y
        }
      }
    }
    if (!near) {
      if (!this.glowLifted) return
      ;(position.array as Float32Array).set(rest)
      position.needsUpdate = true
      this.glowLifted = false
      return
    }
    // Straight up in the world, said in the wave's own frame: the second row of its rotation.
    const e = wave.matrixWorld.elements
    let ux = e[1], uy = e[5], uz = e[9]
    const scale = Math.hypot(ux, uy, uz) || 1, per = 1 / (scale * scale)
    ux *= per; uy *= per; uz *= per
    const out = position.array as Float32Array
    let lifted = false
    for (let n = 0; n < position.count; n++) {
      const x = rest[n * 3], y = rest[n * 3 + 1], z = rest[n * 3 + 2]
      const ground = glowLiftAt(grounds, x / (2 * halfW) + 0.5, z / (2 * halfL) + 0.5)
      const lift = Math.min(GLOW_MAX_LIFT, Math.max(0, ground + GLOW_GROUND_MARGIN - (e[1] * x + e[5] * y + e[9] * z + e[13])))
      lifted ||= lift > 0
      out[n * 3] = x + ux * lift
      out[n * 3 + 1] = y + uy * lift
      out[n * 3 + 2] = z + uz * lift
    }
    // Near the ground but clear of it, nothing has changed and nothing is sent to the GPU.
    if (!lifted && !this.glowLifted) return
    position.needsUpdate = true
    this.glowLifted = lifted
  }

  dispose(): void {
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
