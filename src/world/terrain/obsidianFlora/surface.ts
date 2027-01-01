/** The one material all the native plants of Fire's obsidian country wear (issue #864). */
import { volcanicLight } from '../volcanicPalette'
import * as T from 'three/webgpu'
import {
  Fn, attribute, cameraPosition, float, length, mix, modelWorldMatrix, normalViewGeometry,
  positionGeometry, positionLocal, positionPrevious, positionViewDirection, positionWorld, sin, smoothstep, uniform, varyingProperty, vec2, vec3, vec4,
} from 'three/tsl'
import { resolvedQualityProfile } from '../../../core/quality'
import { applyCurve } from '../../curve'
import { holdPlantAtNight } from '../barkGround'
import { stationaryHistory } from '../chainSlots'
import { rootInGround } from '../vegBlend'

/**
 * Some globes hold an ember in their heart after dark: the warmest third by their own shade (`shade` in grove.ts),
 * read as red over blue. It needs nothing of its own on the plant.
 */
const WARM_FROM = 1.05, WARM_TO = 1.065
/** Metres over which the reeds' ember rings fade out, before a ring is smaller than a pixel. */
const EMBER_FROM = 28, EMBER_TO = 85
/** No point of a plant higher up its shape than this, in metres, can meet the ground, so it need not read it. */
const FOOT_ZONE = 0.3
/** Warm sunlit golden-olive rim sheen by day and dual amber + turquoise night bioluminescence after dark (#1700 Round 3). */
const CRETACEOUS_GLASS_RIM = [0.11, 0.095, 0.032] as const
const CRETACEOUS_GLASS_GLOW = [0.16, 0.92, 0.94] as const
const CRETACEOUS_GLASS_AMBER = [1.02, 0.50, 0.16] as const
const CRETACEOUS_GLASS_GLOW_GAIN = 0.58

export function obsidianSurface(worldSize: number, onFire = true) {
  /** The wind: its direction, how far it bends a plant, and where its slow wave has got to (radians). */
  const windDir = uniform(new T.Vector2(1, 0)), windBend = uniform(0.4), windPhase = uniform(0)
  /** 0 by day, 1 after dark. */
  const night = uniform(0)
  const material = new T.MeshStandardNodeMaterial({ side: T.DoubleSide })
  material.name = 'Obsidian country plants'
  if (resolvedQualityProfile() === 'mobile') material.userData.leanFog = 'fx'
  const flesh = attribute('flesh', 'vec4')

  // Whole waves across the world, so a plant does not jump as the player crosses the world's seam.
  const wave = (perMetre: number) => 2 * Math.PI * Math.round(perMetre * worldSize / (2 * Math.PI)) / worldSize
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  material.positionNode = Fn((_: unknown[], builder: any) => {
    // After instancing, so in the world's own axes.
    const p = positionLocal.toVar()
    const at = modelWorldMatrix.mul(vec4(p, 1)).xyz
    const phase = at.x.mul(wave(0.19)).add(at.z.mul(wave(0.15)))
    // Both terms come round together, so the phase can wrap without a jump.
    const gust = sin(windPhase.sub(phase)).mul(0.55).add(sin(windPhase.mul(3).sub(phase.mul(2)).add(1.3)).mul(0.2)).add(0.45)
    const cross = sin(windPhase.mul(2).add(phase)).mul(0.22)
    const push = vec2(windDir.x.mul(gust).sub(windDir.y.mul(cross)), windDir.y.mul(gust).add(windDir.x.mul(cross)))
      .mul(flesh.x.mul(windBend))
    p.x.addAssign(push.x)
    p.z.addAssign(push.y)
    p.y.subAssign(length(push).mul(0.22))
    if (builder.needsPreviousData()) positionPrevious.addAssign(p.sub(positionLocal))
    return p
  })()

  // The shapes' normals already face outward from the plant on both sides of every leaf.
  material.normalNode = normalViewGeometry
  const away = length(positionWorld.sub(cameraPosition))
  const calm = smoothstep(20, 90, away)
  const edge = float(1).sub(normalViewGeometry.dot(positionViewDirection).abs()).clamp().pow(2)
  // Edges take a brighter chlorophyll rim on Fire (or warm mineral rim on legacy Obsidian).
  const pigment = attribute('pigment', 'vec3')
  const rimTint = onFire ? CRETACEOUS_GLASS_RIM : volcanicLight.rim
  material.colorNode = mix(pigment, pigment.mul(1.35).add(vec3(...rimTint)), edge.mul(flesh.w))
  // Silver is a broad brushed sheen, and settles to a matte finish with distance so nothing glitters.
  const sheen = flesh.z.mul(float(1).sub(calm))
  material.metalnessNode = sheen.mul(0.38)
  material.roughnessNode = float(0.82).sub(sheen.mul(0.34))
  const own = varyingProperty('vec3', 'vInstanceColor')
  const hearth = smoothstep(WARM_FROM, WARM_TO, own.x.div(own.z.max(0.001)))
  // Cubed, so that a reed's light is a ring at each joint and the stem between two joints has none, in the far shape too.
  const ring = flesh.y.max(0)
  const fade = night.mul(float(1).sub(smoothstep(EMBER_FROM, EMBER_TO, away)))
  const ringGlow = ring.mul(ring).mul(ring)
  const heartGlow = flesh.y.negate().max(0).mul(hearth)
  if (onFire) {
    // Reeds and fern tips glow cool turquoise; warm-hearted seed heads glow warm volcanic amber (#1700 Round 3).
    material.emissiveNode = vec3(...CRETACEOUS_GLASS_GLOW).mul(ringGlow)
      .add(vec3(...CRETACEOUS_GLASS_AMBER).mul(heartGlow))
      .mul(fade.mul(CRETACEOUS_GLASS_GLOW_GAIN))
  } else {
    const ember = ringGlow.add(heartGlow).mul(fade)
    material.emissiveNode = vec3(...volcanicLight.emission).mul(ember.mul(volcanicLight.glass))
  }

  // Keep the rooted plants legible under the same night light as the ground.
  holdPlantAtNight(material, float(0), float(1))
  // The last few centimetres are the ground itself, its colour and its light (#1067). They climb as a leaf's do and not
  // as a trunk's, or a cushion of moss would be all ground. `Shape.build` in plants.ts paints the way there.
  rootInGround(material, { layers: { fire: true }, wood: float(0), takes: positionGeometry.y.lessThan(FOOT_ZONE) })
  Object.assign(material, { stationaryPositionHistory: stationaryHistory() })
  applyCurve(material, 'instance')
  return { material, windDir, windBend, windPhase, night }
}
