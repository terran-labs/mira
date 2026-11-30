import * as THREE from 'three/webgpu'
import type Node from 'three/src/nodes/core/Node.js'
import { abs, attribute, clamp, cos, dot, float, floor, fract, mix, normalView, positionLocal, positionViewDirection, positionWorld, sin, smoothstep, tan, time, uniform, vec3, vec4 } from 'three/tsl'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { defineParam } from '../../../shared/params'
import { hotExposureNode } from '../skins/hotExposure'
import { attachWaterHalf, waterHalfWeight } from '../../world/water/sideOfSurface'
import { loft } from './shapes'
import { MK2_FITTINGS } from './shipped'

type N = Node<'float'> | Node<'vec2'> | Node<'vec3'> | Node<'vec4'> | any // eslint-disable-line @typescript-eslint/no-explicit-any

/** How long the thrust cones are, as a multiple of their designed length. */
export const jetPlumeLength = defineParam<number>({ id: 'jet.plumeLength', label: 'Thrust plume length', group: 'Jet', scope: 'world', default: 1, min: 0, max: 3, step: .05 })
/** How bright the thrust cones are. 0 hides them. */
export const jetPlumeBrightness = defineParam<number>({ id: 'jet.plumeBrightness', label: 'Thrust plume brightness', group: 'Jet', scope: 'world', default: 1, min: 0, max: 3, step: .05 })
/** How far down the cone the white-hot root reaches, 0 none to 1 a third of its length. */
export const jetPlumeHeat = defineParam<number>({ id: 'jet.plumeHeat', label: 'Thrust plume white-hot root', group: 'Jet', scope: 'world', default: .35, min: 0, max: 1, step: .05 })
/**
 * Hue of the shockwave cones, degrees on the colour wheel: 252 renders as the original Syn3h's violet after tone mapping
 * (the owner: "more purple shockwave cones than just a white triangle").
 */
export const jetPlumeHue = defineParam<number>({ id: 'jet.plumeHue', label: 'Thrust plume colour (hue)', group: 'Jet', scope: 'world', default: 252, min: 0, max: 360, step: 1 })
/**
 * Thrust and maglev glow take the vehicle's accent colour (its hue and saturation; the flame's
 * own lightness bands stay), for the player's, bots' and other players' vehicles alike (the
 * owner, v26.11.3004: "Have the thrust color match the vehicle accent color, on the jet and the
 * hovercraft"). Off, each vehicle's fixed hue applies: jet.plumeHue, hover.glowHue.
 */
export const thrusterAccent = defineParam<boolean>({ id: 'thruster.accentColor', label: 'Thrust in the accent colour', group: 'Vehicle looks', scope: 'world', default: true })
/** Daylight contrast boost shared by every vehicle's thruster and maglev glow over bright ground. */
export const thrusterDayContrast = defineParam<number>({ id: 'thruster.dayContrast', label: 'Daylight thruster contrast', group: 'Vehicle looks', scope: 'world', default: 1, min: 0, max: 2, step: .05 })

/** Where a jet's thrust leaves it: rear nozzles (exhaust runs toward +Z) and belly ports (downward). */
export interface PlumeFittings {
  /** `ry`, when given, makes the nozzle an oval: r across, ry up and down. */
  nozzles: readonly { x: number; y: number; z: number; r: number; ry?: number }[]
  ports: readonly { x: number; y: number; z: number; r: number; rz?: number }[]
}
/** How a vehicle's cones are shaped (the mesh may differ per vehicle; the program does not). */
export interface PlumeShape {
  /** Rear cone and port cone lengths, in nozzle radii. */
  main: number; port: number
  /** Port cones: 'cone' narrows to a point (the jet's lift jets); 'frustum' widens toward the ground (a maglev glow). */
  ports: 'cone' | 'frustum'
  /** A frustum's width at the port and at its far end, in port radii. */
  portWidth?: readonly [number, number]
}

/**
 * Designed cone length in metres per metre of nozzle radius, at throttle length 1. Full
 * throttle draws 1.3 of it (the owner: full throttle should look about as half did at twice this).
 */
const MAIN_LENGTH = 8
const JET_SHAPE: PlumeShape = { main: MAIN_LENGTH, port: 5.5, ports: 'cone' }
/** The soft outer sheath round each rear cone: its width against the core, and its length. */
const SHEATH_WIDTH = 1.8, SHEATH_LENGTH = .8

let shared: { near?: THREE.Material; far?: THREE.Material } = {}
/** How far a cone bends with its nozzle, as a share of the nozzle's angle. */
const BEND = .5
/** Scale of the added light, before jet.plumeBrightness. */
const ADDED = 1.6

/**
 * What makes one vehicle's exhaust its own, all of it per object: one material and one
 * pipeline serve every thruster in the game, whatever it looks like (the owner: "a single
 * thruster shader ... just configurable properties so you have less shaders to compile").
 */
export interface ThrusterLook {
  /** Hue, degrees on the colour wheel. */
  hue: number
  /** Cone length and brightness, as multiples of the design's. */
  length: number; brightness: number
  /** How far down the cone the white-hot root reaches, 0..1. */
  heat: number
  /** Shock diamonds along a full cone, and how hard each pinches it (0 none). */
  diamonds: number; pinch: number
  /** Strength of the soft outer sheath, and how fast the flame flickers (1 the jet's). */
  sheath: number; flicker: number
  /**
   * The belly ports' own bands: how many along a port cone; how fast they travel down it
   * (rings per second, 0 standing still); how solid the cone is between them (1 a filled
   * flame, 0 hollow rings of light); and how sharp each band is.
   */
  portRings: number; portSpeed: number; portSolid: number; portSharp: number
  /** How fast a port cone fades along its length (the jet's 1.2; higher keeps only the top bright). */
  portFade?: number
  /**
   * Each port band bobbing up and down on its own (the hovercraft's maglev rings): a base rate
   * in cycles per second; how far each band's rate strays from it (0 all alike, 1 from none to
   * twice); how far it travels, as a share of the spacing between bands (0 still); and a seed
   * for the bands' rates and phases. Absent, the bands stand or travel together (portSpeed).
   */
  bob?: { rate: number; spread: number; amount: number; seed: number }
  /**
   * How fast a port's light swells and eases while it pushes (JetPlume.setPortPush), cycles per
   * second; a steady rate, so changing how hard a port pushes never jumps its phase.
   */
  portPulse?: number
  /** Daylight contrast scale over bright terrain (defaults to thruster.dayContrast). */
  dayContrast?: number
}
/** The jet's: violet, with shock diamonds. Hue, length, brightness and heat come from the registry. */
const JET_LOOK = { diamonds: 4.5, pinch: .3, sheath: .45, flicker: 1, portRings: 4.5, portSpeed: 0, portSolid: 1, portSharp: 6 }
/**
 * One material for every jet's plume: a shockwave cone. A bright core, purple with violet-white
 * shock diamonds that pinch it down its length, white hot at the nozzle, inside a soft violet
 * sheath, all flickering fast. It does not go through the showroom shading on purpose: that
 * falls back to plain lit materials at shading tier 0 and on other players' jets beyond 30
 * metres, where a plume would become a solid cone.
 *
 * Blending is premultiplied (one, one minus source alpha), which carries two layers in one draw:
 * a deep violet core blended normally, which keeps its colour against a noon sky where light
 * that is only added washes out, and the bright diamonds, root and sheath added on top. It is
 * compiled with the jet, not at first throttle: the idle glow is always drawn. Every jet shares
 * it; what differs per jet (throttle, nozzle deflection) arrives as object uniforms.
 */
function plumeMaterial(half: 'near' | 'far'): THREE.Material {
  const cached = shared[half]
  if (cached) return cached
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide })
  material.name = half === 'far' ? 'thruster beyond water' : 'thruster'; material.fog = false; material.forceSinglePass = true
  // Per vertex: x is the distance along the cone 0..1, y is 0 for a rear nozzle and 1 for a belly
  // port; which side the nozzle is on (-1 left boom, 0 main, 1 right boom); the offset from the
  // cone's axis, which the diamonds pinch; and 1 on the outer sheath, 0 on the core.
  const where: N = attribute('plume', 'vec2'), side: N = attribute('nozzle', 'float'), radial: N = attribute('radial', 'vec3'), sheath: N = attribute('sheath', 'float')
  // Per jet: length and strength of the rear cones (x, y) and of the belly cones (z, w); and the
  // nozzles' deflection in radians, as NextJet.setVector draws it (pitch, yaw, roll).
  const state: N = uniform(new THREE.Vector4()).onObjectUpdate(({ object }) => object?.userData.plume as THREE.Vector4 | undefined)
  const vector: N = uniform(new THREE.Vector3()).onObjectUpdate(({ object }) => object?.userData.plumeVector as THREE.Vector3 | undefined)
  // Per object: hue (turns), length, brightness, heat; diamonds, pinch, sheath, flicker rate.
  const look: N = uniform(new THREE.Vector4()).onObjectUpdate(({ object }) => object?.userData.thrusterLook as THREE.Vector4 | undefined)
  const look2: N = uniform(new THREE.Vector4()).onObjectUpdate(({ object }) => object?.userData.thrusterShape as THREE.Vector4 | undefined)
  // Per object, for the belly ports: ring count, ring speed, solidity, sharpness.
  const look3: N = uniform(new THREE.Vector4()).onObjectUpdate(({ object }) => object?.userData.thrusterPorts as THREE.Vector4 | undefined)
  // Per object: how fast the belly ports fade along their length; daylight contrast; saturation.
  const look4: N = uniform(new THREE.Vector4()).onObjectUpdate(({ object }) => object?.userData.thrusterPortFade as THREE.Vector4 | undefined)
  // Per object, for the belly ports' bands bobbing each on its own: rate, spread, amount, seed.
  const bob: N = uniform(new THREE.Vector4()).onObjectUpdate(({ object }) => object?.userData.thrusterBob as THREE.Vector4 | undefined)
  // Per vertex: the port's index in the whole part and its own seed in the fraction (0 on rear
  // cones), so no two ports' bands move alike. One attribute: WebGPU allows eight vertex buffers.
  const portCode: N = attribute('portSeed', 'float')
  const portSeed: N = fract(portCode), portIndex: N = floor(portCode)
  // Per object: how hard each of the first four ports pushes (setPortPush), 0 at rest. A pushing
  // port glows, bobs and pulses harder.
  const pushes: N = uniform(new THREE.Vector4()).onObjectUpdate(({ object }) => object?.userData.thrusterPush as THREE.Vector4 | undefined)
  const lengthParam: N = look.y, brightness: N = look.z, heat: N = look.w
  const port: N = where.y
  const push: N = dot(pushes, vec4(portIndex.equal(0).select(1, 0), portIndex.equal(1).select(1, 0), portIndex.equal(2).select(1, 0), portIndex.equal(3).select(1, 0))).mul(port)
  // Rear cones: the shock diamonds, standing, sharpness 6, a filled flame. Ports: their own bands.
  const DIAMONDS: N = mix(look2.x, look3.x, port), PINCH: N = look2.y.mul(float(1).sub(port))
  const drift: N = time.mul(look3.y).mul(port), sharp: N = mix(float(6), look3.w, port), solid: N = mix(float(1), look3.z, port)
  // Colours from the hue, in the shader so the hue is a uniform: HSL to RGB.
  const hsl = (dh: number, sat: number, light: number): N => {
    const rgb: N = clamp(abs(fract(look.x.add(dh / 360).add(vec3(0, 2 / 3, 1 / 3))).mul(6).sub(3)).sub(1), 0, 1)
    return rgb.sub(.5).mul(look4.z.mul(sat * (1 - Math.abs(2 * light - 1)))).add(light)
  }
  // Saturated and not too light: added light this bright clips blue first under tone mapping and
  // turns pink, so the colours stay deep and the brightness comes from how much is added.
  const core: N = hsl(0, 1, .5), shock: N = hsl(-10, 1, .6), deep: N = hsl(4, 1, .26), glow: N = hsl(8, 1, .45)
  const deepDay: N = hsl(4, 1, .11)
  const hotExp: N = hotExposureNode()
  const dayFactor: N = smoothstep(.35, .95, hotExp)
  const dayBoost: N = dayFactor.mul(look4.y)
  const deepTint: N = mix(vec3(deep), vec3(deepDay), dayBoost.min(1))
  const rear: N = float(1).sub(where.y), inner: N = float(1).sub(sheath)
  const length: N = mix(state.x, state.z, where.y).mul(lengthParam), strength: N = mix(state.y, state.w, where.y)
  const along: N = where.x
  // Each band bobs about its place at its own rate and phase, hashed from the band's index along
  // the cone (nearest at rest), its port's seed and the look's seed. The bands are narrow, so the
  // index's switch half-way between two of them falls where neither is lit.
  const bandAt: N = along.mul(DIAMONDS).sub(drift), index: N = floor(bandAt.add(.5))
  const key: N = index.mul(12.9898).add(portSeed.mul(78.233)).add(bob.w.mul(3.71))
  const h1: N = fract(sin(key).mul(43758.5453)), h2: N = fract(sin(key.mul(1.618).add(4.1)).mul(24634.6345))
  const bandRate: N = bob.x.mul(float(1).add(bob.y.mul(h1.mul(2).sub(1))))
  const travel: N = drift.add(sin(time.mul(bandRate).add(h2).mul(Math.PI * 2)).mul(bob.z.mul(push.mul(.6).add(1)).min(.45)).mul(port))
  // Shock diamonds and maglev rings: clamp base before pow so WebGL 2 never hits pow(0, fractional).
  const bandMask: N = mix(smoothstep(.06, .2, along), float(1), port).mul(inner).mul(DIAMONDS.min(1))
  const bandBase: N = cos(along.mul(DIAMONDS).sub(travel).mul(Math.PI * 2)).mul(.5).add(.5)
  const band: N = bandBase.max(1e-5).pow(sharp).mul(bandMask)
  const ringHalo: N = bandBase.max(1e-5).pow(sharp.mul(.25)).mul(bandMask)
  const stretch: N = attribute('stretch', 'vec3') as N
  // The cone is modelled one unit long; each vertex carries the vector that stretches it. It
  // bends with its nozzle: exhaust up for positive pitch, right for positive yaw, and the boom
  // cones opposite ways for roll.
  const reach: N = stretch.length().mul(length)
  // Half the nozzles' own angle: the gas leaves along the deflected nozzle and straightens behind it.
  const bend: N = vec3(tan(vector.y), tan(vector.x.add(vector.z.mul(side))), 0).mul(reach).mul(rear).mul(BEND)
  material.positionNode = positionLocal.add(stretch.mul(length.sub(1))).sub(radial.mul(band.mul(PINCH))).add(bend)
  const fade: N = float(1).sub(along).pow(mix(float(1.2), look4.x, port))
  // Seen from the side the middle of the cone is brightest; seen from behind, up the cone, its
  // walls are edge on, so the diamonds carry it there as nested rings.
  const facing: N = clamp(abs(dot(normalView, positionViewDirection)), 0, 1)
  // A fast, uneven flicker, different on each nozzle.
  const rate: N = time.mul(look2.w)
  const flicker: N = float(1).add(sin(rate.mul(61).add(side.mul(2.1))).mul(.1)).add(sin(rate.mul(37.3).add(along.mul(9)).add(side)).mul(.08))
  const pulse: N = sin(time.mul(look4.w).add(portSeed).mul(Math.PI * 2)).mul(.35).add(1)
  const power: N = strength.mul(brightness).mul(flicker).mul(float(1).add(push.mul(pulse)))
  // Core: deep saturated tint blended normally (stronger in daylight so bright snow behind it contrasts),
  // then purple/cyan core, diamonds and white-hot root added.
  const root: N = float(1).sub(smoothstep(0, heat.mul(.3).add(.03), along))
  const bandCover: N = band.max(ringHalo.mul(.65).mul(dayBoost.min(1)))
  const coverScale: N = float(1).add(dayBoost.mul(1.35))
  const coreAlpha: N = clamp(fade.mul(power).mul(facing.mul(.3).add(.6)).mul(coverScale), 0, .94).mul(inner).mul(solid.add(bandCover.mul(float(1).sub(solid))))
  const hot: N = mix(mix(vec3(core), vec3(shock), band), vec3(1), root)
  const coreLight: N = fade.mul(power).mul(facing.mul(.6).add(.25).mul(solid).add(band.mul(1.6)).add(root.mul(.8).mul(solid)))
  // Sheath: soft violet added light, with saturated daylight backing against bright snow.
  const sheathLight: N = float(1).sub(along).pow(1.8).mul(facing.pow(2)).mul(power).mul(look2.z).mul(sheath)
  const sheathAlpha: N = clamp(sheathLight.mul(.55).mul(dayBoost), 0, .55)
  const alpha: N = clamp(coreAlpha.add(sheathAlpha), 0, .95)
  material.blending = THREE.CustomBlending
  material.blendSrc = THREE.OneFactor; material.blendDst = THREE.OneMinusSrcAlphaFactor
  material.blendSrcAlpha = THREE.OneFactor; material.blendDstAlpha = THREE.OneMinusSrcAlphaFactor
  const addedScale: N = float(1).add(dayBoost.mul(.45))
  const added: N = hot.mul(coreLight).mul(inner).add(vec3(glow).mul(sheathLight)).mul(ADDED).mul(hotExp).mul(addedScale)
  const w: N = waterHalfWeight(positionWorld, half)
  material.colorNode = deepTint.mul(alpha).add(added).mul(w)
  material.opacityNode = alpha.mul(w)
  return (shared[half] = material)
}

/** Core radius along a rear cone, as a share of the nozzle's: wider at the root, then to a point. */
const coreProfile = (s: number) => s < .1 ? 1 + 3 * s : 1.3 * Math.pow(1 - (s - .1) / .9, .9)

/** A port's seed for its bands' bobbing, 0..1, from its index: the same on every machine. */
export const portSeedOf = (i: number) => { const v = Math.sin((i + 1) * 91.3458) * 47453.5453; return v - Math.floor(v) }

export function createPlumeGeometry(fittings: PlumeFittings, shape: PlumeShape = JET_SHAPE): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = []
  const cone = (x: number, y: number, z: number, r: number, port: boolean, sheath: boolean, ry = r, seed = 0) => {
    const full = r * (port ? shape.port : shape.main), L = sheath ? full * SHEATH_LENGTH : full
    // Rear cores carry enough stations for the diamonds to pinch, maglev ports for their rings;
    // jet ports and sheaths are smooth.
    const stations: [number, number][] = port ? (shape.ports === 'frustum'
      ? Array.from({ length: 14 }, (_, i) => { const s = i / 13, [w0, w1] = shape.portWidth ?? [.7, 1.6]; return [s, w0 + (w1 - w0) * s] as [number, number] })
      : [[0, .62], [.1, .7], [.4, .48], [.75, .2], [1, .01]])
      // The sheath leaves the nozzle at its own width and spreads behind it, so it never glows on the hull.
      : sheath ? Array.from({ length: 8 }, (_, i) => { const s = i / 7, spread = 1 + (SHEATH_WIDTH - 1) * Math.min(1, s / .25); return [s, spread * Math.max(.02, coreProfile(s)) / coreProfile(0)] as [number, number] })
        : Array.from({ length: 28 }, (_, i) => { const s = i / 27; return [s, Math.max(.01, coreProfile(s))] as [number, number] })
    // Maglev frustums are wide and seen from below: enough sides that a big ring stays round.
    const around = port && shape.ports === 'frustum' ? 24 : 10
    const rings = stations.map(([s, f]) => Array.from({ length: around }, (_, i) => {
      const a = i / around * Math.PI * 2, u = Math.cos(a) * r * f, v = Math.sin(a) * ry * f
      return port ? new THREE.Vector3(x + u, y - s * L, z + v) : new THREE.Vector3(x + u, y + v, z + s * L)
    }))
    const g = loft(rings, false, false), count = g.attributes.position.count, width = around + 1
    const seeds = new Float32Array(count).fill(seed)
    const where = new Float32Array(count * 2), stretch = new Float32Array(count * 3), nozzle = new Float32Array(count), radial = new Float32Array(count * 3), shell = new Float32Array(count)
    const p = g.attributes.position
    for (let i = 0; i < count; i++) {
      const s = stations[Math.floor(i / width)][0]
      where[i * 2] = s; where[i * 2 + 1] = port ? 1 : 0
      stretch[i * 3 + (port ? 1 : 2)] = (port ? -1 : 1) * s * L
      nozzle[i] = Math.abs(x) < .01 ? 0 : Math.sign(x)
      shell[i] = sheath ? 1 : 0
      // Offset from the cone's axis at this station.
      if (port) { radial[i * 3] = p.getX(i) - x; radial[i * 3 + 2] = p.getZ(i) - z } else { radial[i * 3] = p.getX(i) - x; radial[i * 3 + 1] = p.getY(i) - y }
    }
    g.setAttribute('plume', new THREE.BufferAttribute(where, 2)); g.setAttribute('stretch', new THREE.BufferAttribute(stretch, 3))
    g.setAttribute('nozzle', new THREE.BufferAttribute(nozzle, 1)); g.setAttribute('radial', new THREE.BufferAttribute(radial, 3)); g.setAttribute('sheath', new THREE.BufferAttribute(shell, 1))
    g.setAttribute('portSeed', new THREE.BufferAttribute(seeds, 1))
    parts.push(g)
  }
  for (const n of fittings.nozzles) { cone(n.x, n.y, n.z - .12, n.r, false, false, n.ry); cone(n.x, n.y, n.z - .12, n.r, false, true, n.ry) }
  fittings.ports.forEach((p, i) => cone(p.x, p.y + (shape.ports === 'frustum' ? .008 : .06), p.z, p.r, true, false, p.rz, i + portSeedOf(i)))
  const geometry = mergeGeometries(parts); parts.forEach(g => g.dispose())
  // The cones stretch in the vertex shader, so cull against their longest reach.
  geometry.computeBoundingSphere(); geometry.boundingSphere!.radius += 3 * Math.max(...fittings.nozzles.map(n => n.r * shape.main), 1)
  return geometry
}

let mk2PlumeGeometry: THREE.BufferGeometry | undefined

/**
 * The jet's thrust plume: a soft cone behind each rear nozzle and under each belly port, drawn
 * as one mesh in one draw at every detail level. Generated; no image, no particles.
 */
/** Geometries shared between vehicles of one kind (registered by their owner): never disposed by a plume. */
export const shareable = new WeakSet<THREE.BufferGeometry>()

export class JetPlume {
  readonly mesh: THREE.Mesh
  readonly beyond: THREE.Mesh
  private readonly ownsGeometry: boolean
  private readonly detachHalf: () => void
  private readonly state = new THREE.Vector4(.3, .3, .3, 0)
  private readonly colour = new THREE.Color()
  /** The nozzles' deflection the cones bend with: pitch, yaw, roll in radians (NextJet.setVector). */
  private readonly vector = new THREE.Vector3()
  private readonly look = new THREE.Vector4()
  private readonly shape = new THREE.Vector4()
  private readonly ports = new THREE.Vector4()
  /** Port fade, daylight contrast, saturation (1 the look's own), push pulse rate. */
  private readonly portFade = new THREE.Vector4(1.2, 0, 1, 0)
  /** How hard each of the first four ports pushes (setPortPush). */
  private readonly push = new THREE.Vector4()
  /** The port bands' bobbing (ThrusterLook.bob): rate, spread, amount, seed. */
  private readonly bob = new THREE.Vector4()
  /** Whether setColor has given an accent (thrusterAccent). */
  private accented = false
  private readonly hsl = { h: 0, s: 0, l: 0 }

  /** `geometry`: a vehicle's own shared cones (createPlumeGeometry); by default built from the fittings. */
  constructor(fittings: PlumeFittings, geometry?: THREE.BufferGeometry) {
    geometry ??= fittings === MK2_FITTINGS
      ? (mk2PlumeGeometry ??= createPlumeGeometry(fittings))
      : createPlumeGeometry(fittings)
    this.ownsGeometry = geometry !== mk2PlumeGeometry && !shareable.has(geometry)
    this.mesh = new THREE.Mesh(geometry, plumeMaterial('near'))
    this.mesh.name = 'jet-plume'; this.mesh.castShadow = false; this.mesh.receiveShadow = false; this.mesh.renderOrder = 2
    this.mesh.userData.plume = this.state; this.mesh.userData.plumeColor = this.colour; this.mesh.userData.plumeVector = this.vector
    this.mesh.userData.thrusterLook = this.look; this.mesh.userData.thrusterShape = this.shape; this.mesh.userData.thrusterPorts = this.ports; this.mesh.userData.thrusterPortFade = this.portFade
    this.mesh.userData.thrusterBob = this.bob; this.mesh.userData.thrusterPush = this.push
    this.beyond = new THREE.Mesh(geometry, plumeMaterial('far'))
    this.beyond.userData.plume = this.state; this.beyond.userData.plumeColor = this.colour; this.beyond.userData.plumeVector = this.vector
    this.beyond.userData.thrusterLook = this.look; this.beyond.userData.thrusterShape = this.shape; this.beyond.userData.thrusterPorts = this.ports; this.beyond.userData.thrusterPortFade = this.portFade
    this.beyond.userData.thrusterBob = this.bob; this.beyond.userData.thrusterPush = this.push
    this.detachHalf = attachWaterHalf(this.mesh, this.beyond, 2)
    this.setLook()
  }

  /** This exhaust's look (ThrusterLook); by default the jet's, from the registry. Cheap: call per frame. */
  setLook(look: ThrusterLook = { hue: jetPlumeHue.value, length: jetPlumeLength.value, brightness: jetPlumeBrightness.value, heat: jetPlumeHeat.value, ...JET_LOOK }): void {
    let hue = ((look.hue % 360) + 360) % 360 / 360, saturation = 1
    if (this.accented && thrusterAccent.value) {
      // The hue in linear light, where the shader builds its colours, so the drawn flame keeps
      // the accent's hue through the display encoding; the saturation as the eye sees it.
      hue = this.colour.getHSL(this.hsl, THREE.LinearSRGBColorSpace).h
      saturation = this.colour.getHSL(this.hsl).s
    }
    this.look.set(hue, look.length, look.brightness, look.heat)
    this.shape.set(look.diamonds, look.pinch, look.sheath, look.flicker)
    this.ports.set(look.portRings, look.portSpeed, look.portSolid, look.portSharp)
    this.portFade.set(look.portFade ?? 1.2, look.dayContrast ?? thrusterDayContrast.value, saturation, look.portPulse ?? 0)
    if (look.bob) this.bob.set(look.bob.rate, look.bob.spread, look.bob.amount, look.bob.seed)
    else this.bob.set(0, 0, 0, 0)
  }

  /** Lengths and strengths as drawn, for a vehicle that sets them itself: rear cones, then ports. */
  setLevels(rearLength: number, rearStrength: number, portLength: number, portStrength: number): void {
    this.state.set(rearLength, rearStrength, portLength, portStrength)
  }

  /**
   * How hard each of the first four ports is pushing, 0 at rest: a pushing port's light grows
   * by that share, swelling and easing at the look's portPulse rate, and its bands bob further.
   */
  setPortPush(a: number, b: number, c: number, d: number): void { this.push.set(a, b, c, d) }

  /** Bend the rear cones with their nozzles: radians, signed as NextJet.setVector. */
  setVector(pitch: number, yaw: number, roll: number): void { this.vector.set(pitch, yaw, roll) }

  /**
   * @param throttle 0..1
   * @param hover true while the belly ports carry the jet, false in forward flight.
   * A visible idle glow at rest, a strong cone under lift or thrust, a flare near full throttle.
   */
  set(throttle: number, hover: boolean): void {
    this.setLook()
    const t = Math.min(1, Math.max(0, throttle)), flare = Math.max(0, (t - .85) / .15)
    const length = .3 + .7 * t + .3 * flare, strength = .35 + 1.1 * t + .6 * flare
    // The rear nozzles idle in hover; the belly ports are shut in flight.
    if (hover) this.state.set(.3, .3, length, strength)
    else this.state.set(length, strength, .3, 0)
  }

  /** What is drawn now: [rear length, rear strength, port length, port strength]. For tests. */
  get levels(): readonly [number, number, number, number] { return [this.state.x, this.state.y, this.state.z, this.state.w] }

  /** The vehicle's accent colour, which the flame takes while thruster.accentColor is on. */
  setColor(accent: THREE.ColorRepresentation): void { this.colour.set(accent); this.accented = true }

  dispose(): void {
    this.detachHalf()
    this.mesh.removeFromParent()
    if (this.ownsGeometry) this.mesh.geometry.dispose()
  }
}
