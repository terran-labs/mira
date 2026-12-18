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
 */
import { REY_BOARD_LENGTH, REY_BOARD_WIDTH, boardDeckHeight, boardWidthAt } from './boardContact'
import * as T from 'three/webgpu'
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
  // Distance from board center along width (0..1) and length (0..1) for crisp glowing perimeter rim.
  const edgeX = abs(coord.x.sub(0.5)).mul(2.0)
  const edgeY = abs(coord.y.sub(0.5)).mul(2.0)
  const rim = smoothstep(float(0.68), float(0.98), edgeX.max(edgeY))
  const carveEdge = smoothstep(float(0.52), float(0.96), coord.x).mul(carve.max(float(0)))
    .add(smoothstep(float(0.52), float(0.96), float(1).sub(coord.x)).mul(carve.negate().max(float(0))))

  // Subtle flowing force-field shimmer lines across the translucent deck.
  const fieldFlow = sin(coord.y.mul(24.0).sub(time.mul(float(5.5).add(speed.mul(0.28))))).mul(0.5).add(0.5)
  const deckBody = float(0.26).add(fieldFlow.mul(0.16)).add(rim.mul(0.95)).add(carveEdge.mul(0.55))
  const deckColor = mix(tint, vec3(0.95, 0.99, 1.0), rim.mul(0.65).add(cushion.mul(0.35)).clamp(0, 0.9))
    .mul(float(1.5).add(cushion.mul(1.4)))

  const deckMaterial = new T.MeshBasicNodeMaterial()
  deckMaterial.name = 'rey-hoverboard-deck'
  deckMaterial.userData.cloudedTransparency = true
  deckMaterial.colorNode = deckColor
  deckMaterial.opacityNode = deckBody.mul(deploy).clamp(0, 0.94)
  deckMaterial.transparent = true
  deckMaterial.depthWrite = false
  deckMaterial.fog = false
  deckMaterial.blending = T.AdditiveBlending
  deckMaterial.side = T.DoubleSide
  deckMaterial.forceSinglePass = true
  fadeGlowWithWater(deckMaterial, 'additive')
  weighWaterHalf(deckMaterial)

  // Continuous unbroken travelling maglev glow wave underneath the entire board length.
  const waveSpeed = float(7.5).add(speed.mul(0.45)).add(cushion.mul(9.0))
  const wave1 = sin(coord.y.mul(14.0).sub(time.mul(waveSpeed))).mul(0.5).add(0.5)
  const wave2 = sin(coord.y.mul(28.0).sub(time.mul(waveSpeed.mul(1.35)))).mul(0.5).add(0.5)
  const centerFocus = pow(float(1).sub(edgeX).clamp(0, 1), float(0.65))
  const endFade = smoothstep(float(0.0), float(0.12), coord.y).mul(smoothstep(float(1.0), float(0.88), coord.y))
  const waveBand = wave1.mul(0.65).add(wave2.mul(0.35)).mul(0.65).add(0.35)
  const maglevStrength = centerFocus.mul(endFade).mul(waveBand).mul(float(0.75).add(cushion.mul(1.1)))
  const waveColor = mix(tint, vec3(0.82, 0.98, 1.0), wave1.mul(0.42).add(cushion.mul(0.45)).clamp(0, 0.9))
    .mul(float(2.0).add(cushion.mul(2.2)))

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

  dispose(): void {
    this.detachDeckHalf()
    this.detachWaveHalf()
    for (const geometry of this.deckLevels) geometry.dispose()
    this.waveMesh.geometry.dispose()
    this.bundle.deckMaterial.dispose()
    this.bundle.waveMaterial.dispose()
  }
}

function boardReach(geometry: T.BufferGeometry): number {
  geometry.computeBoundingSphere()
  const { center, radius } = geometry.boundingSphere!
  return center.length() + radius
}
