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
import { defineParam } from '../../../shared/params'
import { REY_BOARD_LENGTH, REY_BOARD_WIDTH, boardDeckHeight, boardWidthAt } from './boardContact'
import * as T from 'three/webgpu'
import { retire } from '../../core/retire'
import {
  abs, float, mix, pow, sin, smoothstep, uniform, uv, vec3,
} from 'three/tsl'
import { fadeGlowWithWater } from '../../world/water/glowSight'
import { attachFollowingWaterHalf, weighWaterHalf } from '../../world/water/sideOfSurface'

export const boardField = defineParam<number>({
  id: 'rey.boardField', label: 'Hoverboard field (next build)', group: 'Rey', scope: 'client',
  default: 0, min: 0, max: 3, step: 1, choices: [0, 1, 2, 3],
})
const study = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('study1065')
if (study && /^[0-3]$/.test(study)) boardField.value = Number(study)

// Sections through the boots and the four support points stay identical. Change
// only the last quarter of each half, including the wave following the tips.
function buildSnowboardFieldGeometry(length: number, width: number, segL: number, segW: number, field: number): T.BufferGeometry {
  const geom = new T.BufferGeometry()
  const verts: number[] = []
  const uvs: number[] = []
  const indices: number[] = []
  const halfL = length * 0.5
  for (let i = 0; i <= segL; i++) {
    const v = i / segL // 0 = nose (-Z), 1 = tail (+Z)
    const s = v * 2 - 1
    const halfWidth = boardWidthAt(s, width)
    const tip = Math.max(0, Math.abs(s) * 4 - 3)
    const flare = field === 1 ? .16 * tip : field === 2 ? -.45 * tip : field === 3 ? .27 * tip : 0
    for (let j = 0; j <= segW; j++) {
      const u = j / segW
      const across = u * 2 - 1
      const side = across * across
      const kick = field === 1 ? .044 * side : field === 2 ? .066 * (1 - side) : field === 3 ? -.051 * side : 0
      const cut = field === 3 ? .09 * (1 - side) : field === 1 ? .039 * side : 0
      verts.push(across * halfWidth * (1 + flare), boardDeckHeight(s, across) + kick * tip * tip,
        s * (halfL - cut * tip * tip))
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
export function createHoverboardMaterials(initialTint: T.ColorRepresentation = '#49e6ff', field = boardField.value): HoverboardShaderBundle {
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
  // One phase for the deck and its inset line. Its curvature follows the tip profile.
  const curve = field === 1 ? edgeX.mul(edgeX).mul(-3.4)
    : field === 2 ? edgeX.mul(4.8) : field === 3 ? across.mul(3.6) : edgeX.mul(1.5)
  const fieldPhase = coord.y.mul(17).add(curve).sub(time.mul(5.5))
  const fieldAA = float(1).sub(smoothstep(float(0.9), float(2.8), fieldPhase.fwidth()))
  const fieldFlow = sin(fieldPhase).mul(fieldAA).mul(0.5).add(0.5)
  const membrane = float(0.028).add(fieldFlow.mul(float(0.035).add(charge.mul(0.025))))
  const edgeCover = rim.mul(rimCoverage).max(rimFloor.mul(0.82))
    .mul(float(0.82).add(carveSide.mul(0.10)).add(cushion.mul(0.10)))
  const fieldColor = tint.mul(float(0.62).sub(rim.mul(0.28)))
  const lineColor = tint.mul(float(1.65).add(carveSide.mul(0.35)).add(cushion.mul(0.55)))
  const deckColor = mix(mix(fieldColor, lineColor, line), tint.mul(0.88), rimFloor)

  let color = deckColor
  let coverage = membrane.add(edgeCover)
  if (field) {
    // A soft return inside the rim, never a second coil. The band fades as its
    // width drops below a pixel, leaving the existing filtered rail in charge.
    const centre = field === 1 ? edgeY.mul(.052).add(.041)
      : field === 2 ? float(.093).sub(edgeY.mul(.056)) : fieldFlow.mul(.036).add(.046)
    const spread = rimFootprint.add(.018)
    const band = float(1).sub(smoothstep(0, spread, abs(rimDistance.sub(centre))))
      .mul(float(.018).div(spread)).mul(float(1).sub(undersampled))
    const light = band.mul(fieldFlow.mul(.45).add(.55)).mul(carveSide.mul(.25).add(.75))
    color = mix(deckColor, mix(tint, vec3(.91, .98, 1), .44).mul(1.55), light)
    coverage = coverage.add(light.mul(.58))
  }

  const deckMaterial = new T.MeshBasicNodeMaterial()
  deckMaterial.name = 'rey-hoverboard-deck'
  deckMaterial.userData.cloudedTransparency = true
  deckMaterial.colorNode = color
  deckMaterial.opacityNode = coverage.mul(deploy).clamp(0, 0.94)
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
  const wavePhase = coord.y.mul(8.5).add(field ? curve.mul(.57) : edgeX.mul(.9)).sub(time.mul(7.5))
  const wave = sin(wavePhase).mul(.5).add(.5)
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

  constructor(initialTint: T.ColorRepresentation = '#49e6ff', field = boardField.value) {
    this.object.name = 'rey-hoverboard'
    this.bundle = createHoverboardMaterials(initialTint, field)

    this.deckLevels = [
      buildSnowboardFieldGeometry(REY_BOARD_LENGTH, REY_BOARD_WIDTH, 24, 8, field),
      buildSnowboardFieldGeometry(REY_BOARD_LENGTH, REY_BOARD_WIDTH, 16, 4, field),
    ]
    this.deckMesh = new T.Mesh(this.deckLevels[0], this.bundle.deckMaterial)
    this.deckMesh.name = 'rey-hoverboard-deck'
    this.deckMesh.renderOrder = 2

    const waveGeometry = buildSnowboardFieldGeometry(1.66, 0.56, 28, 6, field)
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
