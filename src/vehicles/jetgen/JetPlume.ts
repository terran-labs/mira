import * as THREE from 'three/webgpu'
import type Node from 'three/src/nodes/core/Node.js'
import { Fn, If, abs, atan, attribute, clamp, cos, cross, dot, float, floor, fract, mix, modelViewMatrix, normalView, positionGeometry, positionLocal, positionViewDirection, positionWorld, sin, smoothstep, tan, time, uniform, varying, vec2, vec3, vec4 } from 'three/tsl'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { defineParam, jetRepulsors, jetPortReach, jetPortGlow, jetPortTravel, jetPortIntensity } from '../../../shared/params'
import { retire } from '../../core/retire'
import { hotExposureNode } from '../skins/hotExposure'
import { attachWaterHalf, waterHalfWeight } from '../../world/water/sideOfSurface'
import { fadeGlowWithWater } from '../../world/water/glowSight'
import { applyInlineRideFade } from '../effects/rideVisibility'
import { loft } from './shapes'
import { MK2_FITTINGS } from './shipped'
import { criticalEase, type Eased } from '../damp'
import { submergedThrusters, type ThrusterOutletSource } from '../thrusterOutlets'

type N = Node<'float'> | Node<'vec2'> | Node<'vec3'> | Node<'vec4'> | any // eslint-disable-line @typescript-eslint/no-explicit-any

const hermite = (x: N, e0: number, invSpan: number): THREE.Node<'float'> => {
  const t = clamp(e0 === 0 ? x.mul(invSpan) : x.sub(e0).mul(invSpan), 0, 1).toVar()
  return t.mul(t).mul(float(3).sub(t.mul(2)))
}
const invHermite = (x: N, e1: number, invSpan: number): THREE.Node<'float'> =>
  float(1).sub(hermite(x, e1, invSpan))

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
/**
 * How solid the flame's body is, against its glow (owner, 30 November 2026: the accent-coloured
 * thrusters were "styled so aggressively they almost look like a solid object"). 1 is the old
 * up-to-95%-opaque body that darkened what was behind it; lower leaves mostly the added glow.
 */
export const thrusterOpacity = defineParam<number>({ id: 'thruster.opacity', label: 'Thrust flame opacity', group: 'Vehicle looks', scope: 'world', default: .4, min: 0, max: 1, step: .05 })
/** Daylight contrast boost shared by every vehicle's thruster and maglev glow over bright ground. */
export const thrusterDayContrast = defineParam<number>({ id: 'thruster.dayContrast', label: 'Daylight thruster contrast', group: 'Vehicle looks', scope: 'world', default: 1, min: 0, max: 2, step: .05 })
/**
 * The cones' width and height at idle, as a share of full throttle's (issue 81, the owner:
 * "scale the width and height of the thrust cones and not just their length based on the
 * throttle position"). They grow to full width with throttle, never wider than the deflectors.
 */
export const jetPlumeWidthIdle = defineParam<number>({ id: 'jet.plumeWidthIdle', label: 'Thrust plume width at idle', group: 'Jet', scope: 'world', default: .45, min: .1, max: 1, step: .05 })
/**
 * Critically damped settling time of the jet's plume, seconds: its length, width and brightness
 * with throttle and across hover and flight (issue 81: "Animate the thrusters for the jet more
 * smoothly as well, especially between hovering and flight mode"). Its direction's is jet.vectorEase.
 */
export const jetPlumeEase = defineParam<number>({ id: 'jet.plumeEase', label: 'Thrust plume ease, intensity (s)', group: 'Jet', scope: 'world', default: .3, min: 0, max: 1.5, step: .02 })
/** Critically damped settling time of the petals, collars and plume's direction, seconds. */
export const jetVectorEase = defineParam<number>({ id: 'jet.vectorEase', label: 'Thrust plume ease, direction (s)', group: 'Jet', scope: 'world', default: .22, min: 0, max: 1.5, step: .02 })
/**
 * The boom nacelles' thrust cones against the main one (issue 81: "much too large and
 * stylized. Make these more subtle"): their length; width, height and brightness follow part way.
 */
export const jetNacelleScale = defineParam<number>({ id: 'jet.nacelleScale', label: 'Nacelle thrust size', group: 'Jet', scope: 'world', default: .45, min: 0, max: 1.5, step: .05 })
/** How far the nacelle collars and their cones swing, as a share of the main petals' ("don't have them rotate quite as much"). */
export const jetNacelleVector = defineParam<number>({ id: 'jet.nacelleVector', label: 'Nacelle vectoring range', group: 'Jet', scope: 'world', default: .4, min: 0, max: 1, step: .05 })
/**
 * Under water a thruster becomes a submersible propulsor (issue 81: "it looks like they were
 * actually designed to be submersible on occasion"): a short clear turbulent jet with bubble
 * streams and a faint accent ring at the nozzle. Its length against the flame's; how many
 * bubbles it carries and sheds; how bright the ring is.
 */
export const thrusterUnderwaterLength = defineParam<number>({ id: 'thruster.underwaterLength', label: 'Underwater jet length', group: 'Vehicle looks', scope: 'world', default: .5, min: .1, max: 1.5, step: .05 })
export const thrusterUnderwaterBubbles = defineParam<number>({ id: 'thruster.underwaterBubbles', label: 'Underwater jet bubbles', group: 'Vehicle looks', scope: 'world', default: 1, min: 0, max: 2, step: .05 })
export const thrusterUnderwaterGlow = defineParam<number>({ id: 'thruster.underwaterGlow', label: 'Underwater nozzle ring glow', group: 'Vehicle looks', scope: 'world', default: .5, min: 0, max: 2, step: .05 })

/** Where a jet's thrust leaves it: rear nozzles (exhaust runs toward +Z) and belly ports (downward). */
export interface PlumeFittings {
  /**
   * `ry`, when given, makes the nozzle an oval: r across, ry up and down. `deflector`, when
   * given, is the moving lip the cone must stay inside: it reaches `reach` metres past the
   * nozzle's exit plane and narrows to `exit` times the nozzle's radius there. The cone is never
   * wider than that exit, and bends with it inside it.
   */
  nozzles: readonly { x: number; y: number; z: number; r: number; ry?: number; deflector?: { reach: number; exit: number } }[]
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
  /** A short slot needs fewer axial sections than a jet with variable deflectors. */
  segments?: { rearSides: number; core: number; sheath: number; portSides: number; port: number }
}

/**
 * Designed cone length in metres per metre of nozzle radius, at throttle length 1. Full
 * throttle draws 1.3 of it (the owner: full throttle should look about as half did at twice this).
 */
const MAIN_LENGTH = 8
const JET_SHAPE: PlumeShape = { main: MAIN_LENGTH, port: 2.2, ports: 'frustum', portWidth: [.76, 1.04] }
// Match the vertex shader's cutoff even when eased thrust approaches zero asymptotically.
const MIN_THRUST = .001
/** The soft outer sheath round each rear cone: its width against the core, and its length. */
const SHEATH_WIDTH = 1.8, SHEATH_LENGTH = .8

/** The one plume material: both water halves draw it (waterHalfWeight 'auto', set by attachWaterHalf). */
let shared: { both?: THREE.Material } = {}
/** How far a cone bends with its nozzle, as a share of the nozzle's angle. */
const BEND = .5
/** Scale of the added light, before jet.plumeBrightness. */
const ADDED = 1.6
/**
 * Where a look's rear-view glow (ThrusterLook.rearGlow) comes in, by how end-on the cone is seen:
 * the cosine of the angle between the line of sight and the cone's axis, 0 from the side and 1
 * straight up the cone. None below REAR_VIEW_FROM (within 26 degrees of side on, so the side
 * view is the look's own, unchanged), all of it from REAR_VIEW_TO (within 36 degrees of the
 * axis, which is the chase camera at any camera.height), and part of it in a rear three-quarter view.
 */
export const REAR_VIEW_FROM = .45, REAR_VIEW_TO = .8
/** The share of a look's rear-view glow that applies at `endOn` (see REAR_VIEW_FROM): the shader's own curve. */
export function rearViewWeight(endOn: number): number {
  const t = Math.min(1, Math.max(0, (Math.abs(endOn) - REAR_VIEW_FROM) / (REAR_VIEW_TO - REAR_VIEW_FROM)))
  return t * t * (3 - 2 * t)
}
/**
 * The rear-view glow is a halo round the nozzle, measured in nozzle radii from the cone's axis
 * (1 is the nozzle's lip). It starts at REAR_HALO_CLEAR, so the nozzle's face inside that (the
 * hovercraft's duct fans, whose blades sweep out to 0.99 of the flat oval duct) takes none of
 * it; it is whole just outside the lip and fades to nothing at the sheath's edge, which itself
 * swells by REAR_HALO_SWELL sheath widths as the view comes round behind so the halo has room
 * to fade.
 */
/** The rear-view glow's uniform, by name, so a test can find it in the shared material. */
export const REAR_VIEW_UNIFORM = 'thrusterRear'
export const REAR_HALO_CLEAR = 1, REAR_HALO_LIP = 1.18, REAR_HALO_SWELL = 1
/** The share of the halo's light at `radius` nozzle radii from the axis, seen straight up the cone: the shader's own curve. */
export function rearHaloWeight(radius: number, swell = 1): number {
  const step = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }
  const out = 1 - step(REAR_HALO_LIP, SHEATH_WIDTH + swell * REAR_HALO_SWELL, radius)
  return step(REAR_HALO_CLEAR, REAR_HALO_LIP, radius) * out * out
}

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
  /**
   * How much a port is a jet of exhaust and not a field (issue 367): 0 or absent, the port cone
   * keeps its modelled outline (the hovercraft's maglev fields widen toward the ground); 1, it
   * narrows to a point like a rear cone, its bands pinch it as shock diamonds do, and its push
   * pulse is a faint shimmer.
   */
  portJet?: number
  /** Daylight contrast scale over bright terrain (defaults to thruster.dayContrast). */
  dayContrast?: number
  /**
   * A halo of light round the rear nozzle as it is seen from behind, where a cone without
   * shock diamonds is hidden inside its own outline (issue 342, the owner on the hovercraft:
   * "looks absolutely perfect from the side, but it should be more visible from behind"). 0 or
   * absent: none, the jet's. It is added light only, never cover, and none of it falls on the
   * nozzle's face (REAR_HALO_CLEAR), so what is in the nozzle (the hovercraft's duct fans)
   * stays in sight; and none of it applies from the side (REAR_VIEW_FROM).
   */
  rearGlow?: number
}
/**
 * The jet's: violet, with shock diamonds. Hue, length, brightness and heat come from the registry.
 * Its belly ports as shipped to production, while jet.repulsors is 0: two hollow rings each.
 */
const JET_LOOK = { diamonds: 4.5, pinch: .3, sheath: .45, flicker: 1, portRings: 2, portSpeed: 0, portSolid: 0, portSharp: 16, portFade: 2.6, portPulse: 2.2, portJet: 0 }
/**
 * The jet's belly ports while its hover thrusters are on (jet.repulsors above 0): physical lift
 * thrusters, not maglev (the owner, 6 December 2026, issue 367: "they should look like actual
 * physical thrusters and not maglev"). A filled flame of the rear cones' family, white hot at
 * the nozzle, narrowing to a point, with standing shock diamonds as soft as the rear cones'.
 * The hovercraft keeps its hollow maglev rings (GameHover.ts, HOVER_PORT_LOOK).
 */
const JET_VTOL_PORTS = { portRings: 2.5, portSpeed: 0, portSolid: 1, portSharp: 6, portFade: 1.5, portPulse: 2.2, portJet: 1 }
const JET_PORTS_SHIPPED = { portRings: JET_LOOK.portRings, portSpeed: JET_LOOK.portSpeed, portSolid: JET_LOOK.portSolid, portSharp: JET_LOOK.portSharp, portFade: JET_LOOK.portFade, portPulse: JET_LOOK.portPulse, portJet: JET_LOOK.portJet }
/** The port-jet uniform, by name (and its key in a plume mesh's userData): the bands' travel, then ThrusterLook.portJet. */
export const PORT_JET_UNIFORM = 'thrusterPortJet'
/** How much wider a loaded port's jet is than throttle alone makes it; it stays inside its nozzle. */
const PORT_LOAD_WIDTH = .15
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
 *
 * Under water the same program draws a submersible propulsor instead, per thruster as it goes
 * under (JetPlume.setWater): a shorter, clear, turbulent jet that is mostly rim (it reads as
 * water bending light), streaked and carrying procedural bubbles, with a faint ring of the
 * accent colour at the nozzle. No texture; the bubbles that rise off it are the water's own
 * (world/water/bubbles.ts, fed through thrusterOutlets.ts).
 */
function plumeMaterial(): THREE.Material {
  const cached = shared.both
  if (cached) return cached
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide })
  material.name = 'thruster'; material.fog = false; material.forceSinglePass = true
  // Per vertex, in one attribute (WebGPU allows eight vertex buffers): x the distance along the
  // cone 0..1; y 0 for a rear nozzle and 1 for a belly port; z which side the nozzle is on (-1
  // left boom, 0 main, 1 right boom); w 1 on the outer sheath, 0 on the core. Then the offset
  // from the cone's axis, which the diamonds pinch and the throttle widens; and where the
  // nozzle's deflector starts and ends, metres from the cone's root (0, 0 without one).
  const where: N = attribute('plume', 'vec4'), radial: N = attribute('radial', 'vec3'), fit: N = attribute('fit', 'vec2')
  const side: N = where.z, sheath: N = where.w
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
  // Per object: the rear-view glow (ThrusterLook.rearGlow), then one over the first rear
  // nozzle's radius across and up, then the strength of the soft edge.
  const rearView: N = uniform(new THREE.Vector4()).setName(REAR_VIEW_UNIFORM).onObjectUpdate(({ object }) => object?.userData.thrusterRear as THREE.Vector4 | undefined)
  // Per object: width and height of the rear cones and of the ports (with throttle); the boom
  // nacelles' size and their vectoring range, as shares of the main cone's.
  const widths: N = uniform(new THREE.Vector4(1, 1, 1, 1)).onObjectUpdate(({ object }) => object?.userData.thrusterWidth as THREE.Vector4 | undefined)
  // Per object: how far under water each rear nozzle is (left, main, right) and each of the
  // first four ports, 0 in air to 1 under; and the underwater look: length, bubbles, ring glow.
  const subRear: N = uniform(new THREE.Vector4()).onObjectUpdate(({ object }) => object?.userData.thrusterSubRear as THREE.Vector4 | undefined)
  const subPort: N = uniform(new THREE.Vector4()).onObjectUpdate(({ object }) => object?.userData.thrusterSubPort as THREE.Vector4 | undefined)
  const under: N = uniform(new THREE.Vector4(.5, 1, .5, .4)).onObjectUpdate(({ object }) => object?.userData.thrusterUnder as THREE.Vector4 | undefined)
  // Per vertex: the port's index in the whole part and its own seed in the fraction (0 on rear
  // cones), so no two ports' bands move alike.
  const portCode: N = attribute('portSeed', 'float')
  const portSeed: N = fract(portCode), portIndex: N = floor(portCode)
  // Per object: how hard each of the first four ports pushes (setPortPush), 0 at rest. A pushing
  // port glows, bobs and pulses harder.
  const pushes: N = uniform(new THREE.Vector4()).onObjectUpdate(({ object }) => object?.userData.thrusterPush as THREE.Vector4 | undefined)
  const lengthParam: N = look.y, brightness: N = look.z, heat: N = look.w
  const port: N = where.y
  const portHot: N = vec4(portIndex.equal(0).select(1, 0), portIndex.equal(1).select(1, 0), portIndex.equal(2).select(1, 0), portIndex.equal(3).select(1, 0)).toVar()
  const push: N = dot(pushes, portHot).mul(port).toVar()
  const rear: N = float(1).sub(port).toVar(), inner: N = float(1).sub(sheath)
  // The boom nacelles: smaller, dimmer, and swinging less than the main cone.
  const boom: N = abs(side).mul(rear).toVar()
  const nacelleLength: N = mix(float(1), widths.z, boom), nacelleWidth: N = mix(float(1), widths.z.mul(.6).add(.4), boom)
  const nacellePower: N = mix(float(1), widths.z.mul(.7).add(.3), boom), nacelleVector: N = mix(float(1), widths.w, boom)
  // How far under water this thruster is.
  const sideHot: N = vec3(side.lessThan(-.5).select(1, 0), abs(side).lessThan(.5).select(1, 0), side.greaterThan(.5).select(1, 0))
  const sub: N = mix(dot(subRear.xyz, sideHot), dot(subPort, portHot), port).toVar()
  // Rear cones: the shock diamonds, standing, sharpness 6, a filled flame. Ports: their own bands.
  // Per object: the port bands' travel (0..1 of a band), and how much a port is a jet of exhaust
  // (ThrusterLook.portJet): a jet's bands pinch it, as the rear cones' diamonds do.
  const portFlow: N = uniform(new THREE.Vector2()).setName(PORT_JET_UNIFORM).onObjectUpdate(({ object }) => object?.userData[PORT_JET_UNIFORM] as THREE.Vector2 | undefined)
  const phase: N = portFlow.x, jetPort: N = portFlow.y.mul(port)
  const DIAMONDS: N = mix(look2.x, look3.x, port), PINCH: N = look2.y.mul(rear.add(jetPort))
  const drift: N = time.mul(look3.y).add(phase).mul(port), sharp: N = mix(float(6), look3.w, port), solid: N = mix(float(1), look3.z, port)
  // Colours from the hue, in the shader so the hue is a uniform: HSL to RGB.
  const hsl = (dh: number, sat: number, light: number): N => {
    const rgb: N = clamp(abs(fract(look.x.add(dh / 360).add(vec3(0, 2 / 3, 1 / 3))).mul(6).sub(3)).sub(1), 0, 1)
    return rgb.sub(.5).mul(look4.z.mul(sat * (1 - Math.abs(2 * light - 1)))).add(light)
  }
  // Saturated and not too light: added light this bright clips blue first under tone mapping and
  // turns pink, so the colours stay deep and the brightness comes from how much is added.
  // All 5 HSL->RGB conversions and hotExposure/dayBoost depend only on object uniforms: hoist & pack
  // the 4 exposure scalars into the .w lanes of the 4 colour varyings (saves 1 varying slot).
  const hotExp: N = hotExposureNode().toVar()
  const dayFactor: N = hermite(hotExp, 0.35, 1 / 0.6)
  const dayBoost: N = dayFactor.mul(look4.y).toVar()
  const vPlumeCore: N = vec4(hsl(0, 1, .5), hotExp).toVarying('vPlumeCore')
  const vPlumeShock: N = vec4(hsl(-10, 1, .6), dayBoost).toVarying('vPlumeShock')
  const vPlumeDeep: N = vec4(mix(vec3(hsl(4, 1, .26)), vec3(hsl(4, 1, .11)), dayBoost.min(1)), float(1).add(dayBoost.mul(1.35))).toVarying('vPlumeDeep')
  const vPlumeGlow: N = vec4(hsl(8, 1, .45), float(1).add(dayBoost.mul(.45))).toVarying('vPlumeGlow')
  const core: N = vPlumeCore.xyz, shock: N = vPlumeShock.xyz, deepTint: N = vPlumeDeep.xyz, glow: N = vPlumeGlow.xyz
  const hotExpV: N = vPlumeCore.w, dayBoostV: N = vPlumeShock.w, coverScale: N = vPlumeDeep.w, addedScale: N = vPlumeGlow.w
  const length: N = mix(state.x, state.z, port).mul(lengthParam).mul(nacelleLength).mul(mix(float(1), under.x, sub)).mul(float(1).add(clamp(push, -.75, 1.2).mul(.45).mul(port))).toVar()
  const strength: N = mix(state.y, state.w, port).mul(nacellePower).toVar()
  const strBright: N = strength.mul(brightness).toVar()
  const coneActive: N = strBright.greaterThan(MIN_THRUST).toVar()
  const along: N = where.x
  // Each band bobs about its place at its own rate and phase, hashed from the band's index along
  // the cone (nearest at rest), its port's seed and the look's seed. Skip 3x sin() on rear cones (port == 0)
  // and on inactive cones (e.g. belly ports in flight or rear cones in hover).
  const travel: N = Fn(() => {
    const out = drift.toVar()
    const p = port.toVar()
    If(coneActive.and(p.greaterThan(0.001)), () => {
      const bandAt: N = along.mul(DIAMONDS).sub(drift), index: N = floor(bandAt.add(.5))
      const key: N = index.mul(12.9898).add(portSeed.mul(78.233)).add(bob.w.mul(3.71)).toVar()
      const h1: N = fract(sin(key).mul(43758.5453)), h2: N = fract(sin(key.mul(1.618).add(4.1)).mul(24634.6345))
      const bandRate: N = bob.x.mul(float(1).add(bob.y.mul(h1.mul(2).sub(1))))
      out.assign(drift.add(sin(time.mul(bandRate).add(h2).mul(Math.PI * 2)).mul(bob.z.mul(push.mul(.6).add(1)).min(.45)).mul(p)))
    })
    return out
  })()
  // Shock diamonds and maglev rings: skip cos/pow/sqrt on outer sheath where bandMask == 0 (~50% of plume area),
  // on inactive cones, and skip 2x sqrt for ringHalo on rear cones (solid == 1) and night plumes (dayBoost == 0).
  const bandMask: N = Fn(() => {
    const aW = float(1).toVar()
    If(port.lessThan(0.999).and(along.lessThan(0.2)), () => {
      const h = float(0).toVar()
      If(along.greaterThan(0.06), () => { h.assign(hermite(along, 0.06, 1 / 0.14)) })
      aW.assign(mix(h, float(1), port))
    })
    return aW.mul(inner).mul(DIAMONDS.min(1))
  })()
  const bandPair: N = Fn(() => {
    const out = vec2(0, 0).toVar()
    const m = bandMask.toVar()
    If(coneActive.and(m.greaterThan(0.001)), () => {
      const bandBase: N = cos(along.mul(DIAMONDS).sub(travel).mul(Math.PI * 2)).mul(.5).add(.5)
      const bandRaw: N = bandBase.max(1e-5).pow(sharp).toVar()
      const haloVal = float(0).toVar()
      If(solid.lessThan(0.999).and(dayBoostV.greaterThan(0.001)), () => {
        haloVal.assign(bandRaw.sqrt().sqrt().mul(m))
      })
      out.assign(vec2(bandRaw.mul(m), haloVal))
    })
    return out
  })().toVar()
  const band: N = bandPair.x
  const ringHalo: N = bandPair.y
  const stretch: N = attribute('stretch', 'vec3') as N
  // The cone is modelled at its designed length; each vertex carries the vector that stretches
  // it: (0, 0, +s*L) on rear cones and (0, -s*L, 0) on ports, so stretch.z - stretch.y === |stretch| without sqrt.
  const designed: N = stretch.z.sub(stretch.y).toVar()
  const reach: N = designed.mul(length).toVar(), full: N = designed.div(along.max(1e-3)).mul(length).toVar()
  const lip: N = fit.x, exit: N = fit.y, beyond: N = reach.sub(exit).toVar()
  // The sheath leaves the deflector (or the nozzle) at the core's width and spreads behind it,
  // so it never glows on the hull or outside the petals.
  // A look with a rear-view glow (rearGlow) swells its sheath as the view comes round behind:
  // how end-on this rear cone is seen, from its axis in view space. Skip 2x mat4 mul + 2x normalize when rearGlow == 0 (all jets) or on belly ports.
  const astern: N = Fn(([rv]: [N]) => {
    const out = float(0).toVar()
    If(coneActive.and(rv.x.greaterThan(0.001)).and(rear.greaterThan(0.001)), () => {
      const axisView: N = modelViewMatrix.mul(vec4(0, 0, 1, 0)).xyz.normalize()
      out.assign(hermite(abs(dot(axisView, modelViewMatrix.mul(vec4(positionGeometry, 1)).xyz.normalize())), REAR_VIEW_FROM, 1 / (REAR_VIEW_TO - REAR_VIEW_FROM)).mul(rv.x.min(1)).mul(rear))
    })
    return out
  })(rearView).toVar()
  const spread: N = Fn(() => {
    const s = float(1).toVar()
    If(sheath.greaterThan(0.001).and(beyond.greaterThan(0)), () => {
      const span = full.mul(.25).add(1e-3).toVar()
      const w = float(1).toVar()
      If(beyond.lessThan(span), () => { w.assign(smoothstep(0, span, beyond)) })
      s.assign(float(1).add(w.mul(astern.mul(REAR_HALO_SWELL).add(SHEATH_WIDTH - 1)).mul(sheath)))
    })
    return s
  })()
  // Under water the jet churns: its walls ripple, faster further out, never inside a deflector.
  // Skip atan + 2 sines when in air (sub == 0, ~98% of thruster frames) or cone is inactive.
  const churn: N = Fn(() => {
    const out = float(0).toVar()
    const s = sub.toVar()
    If(coneActive.and(s.greaterThan(0.001)), () => {
      const angle = atan(mix(radial.y, radial.z, port), radial.x)
      const wobble = sin(along.mul(19).sub(time.mul(13)).add(angle.mul(3)).add(side.mul(5))).mul(.5)
        .add(sin(along.mul(31).sub(time.mul(21)).sub(angle.mul(2)).add(portSeed.mul(40))).mul(.3))
      out.assign(wobble.mul(.22).mul(s).mul(hermite(along, 0, 1 / 0.15)).mul(hermite(beyond, 0, 20)))
    })
    return out
  })()
  // A port that is a jet narrows to a point: full width at the nozzle, two thirds half way down.
  const taper: N = mix(float(1), float(1).sub(along).mul(along.mul(.6).add(1)), jetPort)
  const across: N = mix(widths.x, widths.y, port).mul(nacelleWidth).mul(spread).mul(float(1).add(churn)).mul(float(1).sub(band.mul(PINCH))).mul(taper).toVar()
  // It bends with its nozzle: exhaust up for positive pitch, right for positive yaw, and the boom
  // cones opposite ways for roll. Skip 2x tan() on belly ports (rear == 0) or inactive cones.
  const bend: N = Fn(() => {
    const out = vec3(0, 0, 0).toVar()
    const r = rear.toVar()
    If(coneActive.and(r.greaterThan(0.001)), () => {
      const inside: N = clamp(reach.sub(lip), 0, exit.sub(lip).max(0)), past: N = beyond.max(0)
      out.assign(vec3(tan(vector.y.mul(nacelleVector)), tan(vector.x.add(vector.z.mul(side)).mul(nacelleVector)), 0).mul(inside.add(past.mul(BEND))).mul(r))
    })
    return out
  })()
  // Collapse inactive cones (e.g. belly ports in flight, rear cones in hover) to degenerate zero-area
  // triangles at their root so they skip 100% of fragment rasterization and waterHalfWeight wave sines.
  const activeScale: N = coneActive.select(float(1), float(0))
  material.positionNode = positionLocal.sub(radial).add(radial.mul(across.mul(activeScale))).add(stretch.mul(length.mul(activeScale).sub(1))).add(bend)
  const oneMinusAlong: N = float(1).sub(along).max(1e-5)
  // Guard the entire fragment shader behind waterHalfWeight > 0.001 so the inactive water-half
  // pass skips flicker sines, core/sheath pows, rear halo length, and underwater propulsor math.
  // Also skip air-flame math when fully submerged (sub >= 0.999) and underwater math in air (sub <= 0.001).
  // Pass hw and rearView as explicit Fn parameters so node-graph inspections still discover rearView.
  // Project the radius onto the screen direction across the jet. A signed
  // coordinate interpolates through zero at the bright centre. The clamp
  // keeps the core lit when the eye is looking straight up the nozzle.
  const acrossView: N = Fn(() => {
    const offset = float(0).toVar()
    If(rearView.w.greaterThan(0).and(coneActive), () => {
      const axis = modelViewMatrix.mul(vec4(0, port.negate(), rear, 0)).xyz.normalize()
      const fromEye = modelViewMatrix.mul(vec4(positionGeometry.sub(radial).sub(stretch), 1)).xyz.toVar()
      const transverse = cross(axis, fromEye).toVar()
      const radius = modelViewMatrix.mul(vec4(radial, 0)).xyz
      const width = transverse.length().max(fromEye.length().mul(.2)).mul(radius.length())
      offset.assign(dot(transverse, radius).div(width.max(1e-5)))
    })
    return offset
  })()
  const vPlumeRear: N = varying(vec4(radial.xy.mul(across).mul(rearView.yz), astern, acrossView), 'vPlumeRear')
  const offAxis: N = vPlumeRear.xy
  const lit: N = vPlumeRear.z
  const w: N = waterHalfWeight(positionWorld, 'auto')
  const shaded: N = Fn(([hw, rv]: [N, N]) => {
    const out = vec4(0, 0, 0, 0).toVar()
    If(hw.greaterThan(0.001).and(coneActive), () => {
      const s = sub.toVar()
      const facing: N = clamp(abs(dot(normalView, positionViewDirection)), 0, 1).toVar()
      const airOut = vec4(0, 0, 0, 0).toVar()
      If(s.lessThan(0.999), () => {
        const rate: N = time.mul(look2.w).toVar()
        const flicker: N = float(1).add(sin(rate.mul(61).add(side.mul(2.1))).mul(.1)).add(sin(rate.mul(37.3).add(along.mul(9)).add(side)).mul(.08))
        const pushFactor = float(1).add(push.min(0)).max(0).toVar()
        const pPos = push.max(0).toVar()
        If(pPos.greaterThan(0.001), () => {
          const pulse: N = sin(time.mul(look4.w).add(portSeed).mul(Math.PI * 2)).mul(float(.35).sub(jetPort.mul(.25))).add(1)
          // pPos > 0 implies push > 0 (min(push, 0) === 0) and pulse >= 0.65 > 0.
          pushFactor.assign(float(1).add(pPos.mul(pulse)))
        })
        const power: N = strBright.mul(flicker).mul(pushFactor).toVar()
        const sheathHaloMul = float(1).toVar()
        const haloShapeVar = float(0).toVar()
        const l = lit.toVar()
        If(l.greaterThan(0.001), () => {
          const radius: N = offAxis.length().toVar()
          const haloOut = float(1).toVar()
          If(radius.greaterThan(REAR_HALO_LIP), () => {
            haloOut.assign(float(1).sub(smoothstep(REAR_HALO_LIP, l.mul(REAR_HALO_SWELL).add(SHEATH_WIDTH), radius)))
          })
          const haloSq: N = haloOut.mul(haloOut).toVar()
          sheathHaloMul.assign(mix(float(1), haloSq, l))
          If(radius.greaterThan(REAR_HALO_CLEAR), () => {
            const radH = float(1).toVar()
            If(radius.lessThan(REAR_HALO_LIP), () => { radH.assign(hermite(radius, REAR_HALO_CLEAR, 1 / (REAR_HALO_LIP - REAR_HALO_CLEAR))) })
            const facH = float(1).toVar()
            If(facing.lessThan(0.3), () => { facH.assign(hermite(facing, 0, 1 / 0.3)) })
            haloShapeVar.assign(radH.mul(haloSq).mul(facH).mul(l))
          })
        })
        const haloBase: N = haloShapeVar.mul(rv.x).mul(power)
        // Each sub-mesh is strictly core (sheath == 0) or outer sheath (sheath == 1): split into one branch
        // so outer sheath skips root/hot/band/coreCover and core skips sheathAlpha/glow.
        const alphaBase = float(0).toVar()
        const flameRgb = vec3(0, 0, 0).toVar()
        const haloFade = float(0).toVar()
        If(sheath.lessThan(0.5), () => {
          // Root glow spans [0, heat * 0.3 + 0.03] (<= 0.33): skip smoothstep division on back 67%+ of core plume.
          const root = float(0).toVar()
          const rootSpan = heat.mul(.3).add(.03).toVar()
          If(along.lessThan(rootSpan), () => {
            root.assign(float(1).sub(smoothstep(0, rootSpan, along)))
          })
          const fade: N = oneMinusAlong.pow(mix(float(1.2), look4.x, port)).toVar()
          const bandCover: N = band.max(ringHalo.mul(.65).mul(dayBoostV.min(1)))
          alphaBase.assign(clamp(fade.mul(power).mul(facing.mul(.3).add(.6)).mul(coverScale), 0, .94).mul(solid.add(bandCover.mul(float(1).sub(solid)))))
          const coreL: N = fade.mul(power).mul(facing.mul(.6).add(.25).mul(solid).add(band.mul(1.6)).add(root.mul(.8).mul(solid)))
          const hot: N = mix(mix(vec3(core), vec3(shock), band), vec3(1), root)
          flameRgb.assign(hot.mul(coreL))
          haloFade.assign(fade)
        }).Else(() => {
          const sFade: N = oneMinusAlong.pow(1.8).toVar()
          const sheathL: N = sFade.mul(facing.mul(facing)).mul(power).mul(look2.z).mul(sheathHaloMul).toVar()
          alphaBase.assign(clamp(sheathL.mul(.55).mul(dayBoostV), 0, .55))
          flameRgb.assign(vec3(glow).mul(sheathL))
          haloFade.assign(sFade)
        })
        const halo: N = haloBase.mul(haloFade)
        const alpha: N = alphaBase.min(.95).mul(under.w).toVar()
        const added: N = flameRgb.add(mix(vec3(core), vec3(glow), sheath).mul(halo)).mul(ADDED).mul(hotExpV).mul(addedScale)
        airOut.assign(vec4(deepTint.mul(alpha).add(added), alpha))
        // The light and its premultiplied cover fall away together. Preserve
        // the shock bands down the centre and the separate underwater wake.
        If(rv.w.greaterThan(0), () => {
          const x = vPlumeRear.w
          const chordSq = float(1).sub(x.mul(x).mul(flicker.mul(.4).add(.78))).max(0).toVar()
          const density = chordSq.mul(chordSq).mul(oneMinusAlong).mul(.78)
          airOut.mulAssign(mix(float(1), density, rv.w))
        })
      })
      const waterOut = vec4(0, 0, 0, 0).toVar()
      If(s.greaterThan(0.001), () => {
        const angle = atan(mix(radial.y, radial.z, port), radial.x).toVar()
        // Independent belly pads use the same relative drive as the detached bubble outlets.
        const energy = clamp(strBright.mul(push.mul(subRear.w).add(1)), 0, 2).toVar()
        const r1 = float(1).sub(facing).max(0).toVar()
        const rim = r1.mul(r1.sqrt()).toVar(), wake = oneMinusAlong.pow(1.3).toVar()
        const accelAlong = along.add(.03).pow(.52).toVar()
        const streak0 = sin(accelAlong.mul(44).sub(time.mul(26)).add(angle.mul(5))).mul(.5).add(.5).toVar()
        const streak2 = streak0.mul(streak0).toVar()
        const streak = streak2.mul(streak2).toVar()
        const cells = vec2(angle.mul(7 / (Math.PI * 2)), accelAlong.mul(full).mul(8.5).sub(time.mul(6.5))).toVar()
        const cell = floor(cells).toVar(), inCell = fract(cells).sub(.5)
        const seed = cell.x.mul(12.9898).add(cell.y.mul(78.233)).add(portSeed.mul(37.7)).add(side.mul(5.3)).add(sheath.mul(2.1)).toVar()
        const b1 = fract(sin(seed).mul(43758.5453))
        const bubble = float(0).toVar()
        // Skip 2x sin() hashes, sqrt(), div(), and 3x Hermite on empty cells, nozzle root, and outside bubble radius.
        If(along.greaterThan(0.02).and(b1.greaterThan(float(1).sub(under.y.mul(.45)))), () => {
          const b2 = fract(sin(seed.add(1.7)).mul(24634.6345)).toVar(), b3 = fract(sin(seed.add(3.1)).mul(12345.678))
          const size = b2.mul(.16).add(.14).toVar()
          const dCell = inCell.sub(vec2(b3.sub(.5).mul(.45), b2.sub(.5).mul(.45))).toVar()
          const dCellSq = dCell.dot(dCell).toVar()
          If(dCellSq.lessThan(size.mul(size)), () => {
            const relOff = dCellSq.sqrt().div(size).toVar()
            // Outer rim (relOff > 0.72) and inner core (relOff < 0.7) never overlap: evaluate only the active Hermite.
            const ring = float(1).toVar()
            If(relOff.greaterThan(0.72), () => {
              ring.assign(invHermite(relOff, 0.72, 1 / 0.28))
            }).ElseIf(relOff.lessThan(0.7), () => {
              If(relOff.lessThanEqual(0.3), () => { ring.assign(0.25) })
                .Else(() => { ring.assign(float(1).sub(invHermite(relOff, 0.3, 2.5).mul(.75)).max(0)) })
            })
            const aRamp = float(1).toVar()
            If(along.lessThan(0.12), () => { aRamp.assign(hermite(along, 0.02, 10)) })
            bubble.assign(ring.mul(aRamp).mul(float(1).sub(along.mul(.6))).mul(energy.min(1)))
          })
        })
        const ring = float(0).toVar()
        If(along.lessThan(0.07), () => {
          ring.assign(invHermite(along, 0, 1 / 0.07).mul(under.z).mul(energy.min(1)).mul(rim.mul(.6).add(.4)))
        })
        const waterAlpha: N = clamp(rim.mul(.3).add(streak.mul(.12)).add(.04).mul(wake).mul(energy.min(1.2)).add(bubble.mul(.55)).add(ring.mul(.3)), 0, .7)
          .mul(mix(float(1), float(.6), sheath)).toVar()
        const waterLight: N = vec3(.8, .93, 1).mul(rim.mul(.22).add(streak.mul(.12)).mul(wake).mul(energy).add(bubble.mul(.9)))
          .add(vec3(core).mul(ring.mul(1.4).add(wake.mul(energy).mul(.06))))
        const waterColour: N = vec3(.62, .8, .88).mul(waterAlpha.mul(.35)).add(waterLight.mul(hotExpV))
        waterOut.assign(vec4(waterColour, waterAlpha))
      })
      out.assign(mix(airOut, waterOut, s).mul(hw))
    })
    return out
  // Hollow lift rings have their own edge. Only feather solid exhaust.
  })(w, vec4(rearView.xyz, rearView.w.mul(solid))).toVar()
  material.blending = THREE.CustomBlending
  material.blendSrc = THREE.OneFactor; material.blendDst = THREE.OneMinusSrcAlphaFactor
  material.blendSrcAlpha = THREE.OneFactor; material.blendDstAlpha = THREE.OneMinusSrcAlphaFactor
  material.colorNode = shaded.xyz
  material.opacityNode = shaded.w
  // Unfogged (premultiplied): dims with the water as the hull does (issue 501).
  return (shared.both = applyInlineRideFade(fadeGlowWithWater(material, 'premultiplied'), 'premultiplied'))
}

/** Core radius along a rear cone, as a share of the nozzle's: wider at the root, then to a point. */
const coreProfile = (s: number) => s < .1 ? 1 + 3 * s : 1.3 * Math.pow(1 - (s - .1) / .9, .9)
/**
 * A cone that must stay inside a deflector: never wider than `widest` nozzle radii, the
 * deflector's exit with a margin (FIT), so at full width it sits inside the petals at any angle.
 */
const fittedProfile = (widest: number) => (s: number) => widest * (s < .1 ? 1 : Math.pow(1 - (s - .1) / .9, .9))
/** How much of a deflector's exit the widest cone fills. */
export const FIT = .85
/** Cones start this far inside their nozzle, metres, so the white-hot root lights the throat. */
const ROOT_INSET = .12

/** A port's seed for its bands' bobbing, 0..1, from its index: the same on every machine. */
export const portSeedOf = (i: number) => { const v = Math.sin((i + 1) * 91.3458) * 47453.5453; return v - Math.floor(v) }

export function createPlumeGeometry(fittings: PlumeFittings, shape: PlumeShape = JET_SHAPE): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = []
  const cone = (x: number, y: number, z: number, r: number, port: boolean, sheath: boolean, ry = r, seed = 0, deflector?: { reach: number; exit: number }) => {
    const full = r * (port ? shape.port : shape.main), L = sheath ? full * SHEATH_LENGTH : full
    const profile = deflector ? fittedProfile(deflector.exit * FIT) : coreProfile
    // Rear cores carry enough stations for the diamonds to pinch, maglev ports for their rings;
    // jet ports and sheaths are smooth. A sheath has the core's own outline: the shader spreads
    // it once it is clear of the deflector.
    const segments = shape.segments
    const spans = port ? segments?.port ?? 13 : sheath ? segments?.sheath ?? 7 : segments?.core ?? 27
    const stations: [number, number][] = port && shape.ports !== 'frustum'
      ? [[0, .62], [.1, .7], [.4, .48], [.75, .2], [1, .01]]
      : Array.from({ length: spans + 1 }, (_, i): [number, number] => {
        const s = i / spans
        if (!port) return [s, Math.max(sheath ? .02 : .01, profile(s))]
        const [w0, w1] = shape.portWidth ?? [.7, 1.6]
        return [s, w0 + (w1 - w0) * s]
      })
    // Maglev frustums are wide and seen from below: enough sides that a big ring stays round.
    const around = port && shape.ports === 'frustum' ? segments?.portSides ?? 24 : segments?.rearSides ?? 10
    const cosA = new Float64Array(around), sinA = new Float64Array(around)
    const stepA = (Math.PI * 2) / around
    for (let i = 0; i < around; i++) { const a = i * stepA; cosA[i] = Math.cos(a) * r; sinA[i] = Math.sin(a) * ry }
    const rings = stations.map(([s, f]) => {
      const ring = new Array<THREE.Vector3>(around)
      const axial = s * L
      for (let i = 0; i < around; i++) {
        const u = cosA[i] * f, v = sinA[i] * f
        ring[i] = port ? new THREE.Vector3(x + u, y - axial, z + v) : new THREE.Vector3(x + u, y + v, z + axial)
      }
      return ring
    })
    const g = loft(rings, false, false), count = g.attributes.position.count, width = around + 1
    g.deleteAttribute('uv')
    const seeds = new Float32Array(count).fill(seed)
    const where = new Float32Array(count * 4), stretch = new Float32Array(count * 3), radial = new Float32Array(count * 3), fit = new Float32Array(count * 2)
    const p = g.attributes.position, side = port || Math.abs(x) < .01 ? 0 : Math.sign(x)
    const lip = deflector ? ROOT_INSET : 0, exit = deflector ? ROOT_INSET + deflector.reach : 0
    for (let i = 0; i < count; i++) {
      const s = stations[Math.floor(i / width)][0]
      where[i * 4] = s; where[i * 4 + 1] = port ? 1 : 0; where[i * 4 + 2] = side; where[i * 4 + 3] = sheath ? 1 : 0
      stretch[i * 3 + (port ? 1 : 2)] = (port ? -1 : 1) * s * L
      fit[i * 2] = lip; fit[i * 2 + 1] = exit
      // Offset from the cone's axis at this station.
      if (port) { radial[i * 3] = p.getX(i) - x; radial[i * 3 + 2] = p.getZ(i) - z } else { radial[i * 3] = p.getX(i) - x; radial[i * 3 + 1] = p.getY(i) - y }
    }
    g.setAttribute('plume', new THREE.BufferAttribute(where, 4)); g.setAttribute('stretch', new THREE.BufferAttribute(stretch, 3))
    g.setAttribute('radial', new THREE.BufferAttribute(radial, 3)); g.setAttribute('fit', new THREE.BufferAttribute(fit, 2))
    g.setAttribute('portSeed', new THREE.BufferAttribute(seeds, 1))
    parts.push(g)
  }
  for (const n of fittings.nozzles) for (const sheath of [false, true]) cone(n.x, n.y, n.z - ROOT_INSET, n.r, false, sheath, n.ry, 0, n.deflector)
  fittings.ports.forEach((p, i) => cone(p.x, p.y + (shape.ports === 'frustum' ? .008 : .06), p.z, p.r, true, false, p.rz, i + portSeedOf(i)))
  const geometry = mergeGeometries(parts); parts.forEach(g => g.dispose())
  // The cones stretch in the vertex shader, so cull against their longest reach.
  geometry.computeBoundingSphere(); geometry.boundingSphere!.radius += 3 * Math.max(...fittings.nozzles.map(n => n.r * shape.main), 1)
  return geometry
}

/** Geometries shared between vehicles of one kind (registered by their owner): never disposed by a plume. */
export const shareable = new WeakSet<THREE.BufferGeometry>()

const jetFields: THREE.BufferGeometry[] = []
export function jetField(level: 0 | 1): THREE.BufferGeometry {
  if (!jetFields[level]) {
    const segments = level === 0
      ? { rearSides: 10, core: 14, sheath: 7, portSides: 16, port: 4 }
      : { rearSides: 5, core: 2, sheath: 2, portSides: 5, port: 1 }
    jetFields[level] = createPlumeGeometry(MK2_FITTINGS, { ...JET_SHAPE, segments })
    shareable.add(jetFields[level])
  }
  return jetFields[level]
}

/** The water a plume samples to tell which of its thrusters are under (a Terrain). */
export interface PlumeWater {
  liquidHeightAt?(x: number, z: number): number
  liquidKindAt?(x: number, z: number): 'lava' | 'water' | null
}
/** Half the band, metres, over which a thruster crossing the surface turns from flame to propulsor. */
const WATERLINE_BAND = .15
/** Seconds the flame takes to give way to the propulsor and back, so swell at the nozzle does not flicker it. */
const WATERLINE_EASE = .12
const scratch = new THREE.Vector3(), direction = new THREE.Vector3()

/**
 * The jet's thrust plume: a soft cone behind each rear nozzle and under each belly port, drawn
 * together in one draw per visible water pass while active.
 */
export class JetPlume implements ThrusterOutletSource {
  readonly mesh: THREE.Mesh
  readonly beyond: THREE.Mesh
  private readonly ownsGeometry: boolean
  private enabled = true
  private distant = false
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
  /** The port bands' travel, 0..1 of a band, and how much a port is a jet of exhaust (ThrusterLook.portJet). */
  private readonly portJet = new THREE.Vector2()
  /** Rear glow, inverse nozzle radii and edge softness. Both water passes share this vector. */
  private readonly rearView = new THREE.Vector4(0, 0, 0, 0)

  setFeather(amount: number): void {
    this.rearView.w = THREE.MathUtils.clamp(amount, 0, 1)
  }
  /** Rear and port cone width (with throttle), nacelle size, nacelle vectoring range. */
  private readonly widths = new THREE.Vector4(1, 1, 1, 1)
  /** How far under water each rear nozzle (left, main, right) and each of the first four ports is. */
  private readonly subRear = new THREE.Vector4(0, 0, 0, 0)
  private readonly subPort = new THREE.Vector4(0, 0, 0, 0)
  /** The underwater look and flame opacity: length, bubbles, ring glow, flame opacity (thruster.opacity). */
  private readonly under = new THREE.Vector4(.5, 1, .5, .4)
  private readonly defaultLook: ThrusterLook = { hue: 252, length: 1, brightness: 1, heat: .35, ...JET_LOOK }
  private readonly targetScratch = [0, 0, 0, 0, 1, 1]
  private readonly easedScratch = [0, 0, 0, 0, 0, 0]
  /** Eased rear length, rear strength, port length, port strength, rear width, port width (set). */
  private readonly eased: Eased[] = Array.from({ length: 6 }, () => ({ x: 0, v: 0 }))
  private easedOnce = false
  /** Eased submersion of each nozzle, then each port (setWater). */
  private readonly wet: Eased[]
  private readonly nozzleSides: Int8Array
  private allDry = true
  private lastDefaultLookValid = false
  private lastDefaultHue = NaN
  private lastDefaultLen = NaN
  private lastDefaultBright = NaN
  private lastDefaultHeat = NaN
  private lastDefaultRepulsors = false
  private lastDefaultAccentOn = false
  private lastDefaultAccentHue = NaN
  private lastDefaultAccentSat = NaN
  private lastDefaultDayContrast = NaN
  private lastDefaultUnderLen = NaN
  private lastDefaultUnderBub = NaN
  private lastDefaultUnderGlow = NaN
  private lastDefaultOpacity = NaN
  private readonly fittings: PlumeFittings
  private readonly shapeOf: PlumeShape
  /** Whether setColor has given an accent (thrusterAccent). */
  private accented = false
  private readonly hsl = { h: 0, s: 0, l: 0 }

  /** `geometry`: a vehicle's own shared cones (createPlumeGeometry); by default built from the fittings. */
  constructor(fittings: PlumeFittings, geometry?: THREE.BufferGeometry, shape: PlumeShape = JET_SHAPE, waterBoundsRadius = 12) {
    this.fittings = fittings; this.shapeOf = shape
    this.wet = Array.from({ length: fittings.nozzles.length + fittings.ports.length }, () => ({ x: 0, v: 0 }))
    this.nozzleSides = new Int8Array(fittings.nozzles.length)
    for (let i = 0; i < fittings.nozzles.length; i++) {
      const nx = fittings.nozzles[i].x
      this.nozzleSides[i] = Math.abs(nx) < .01 ? 0 : Math.sign(nx)
    }
    geometry ??= fittings === MK2_FITTINGS ? jetField(0) : createPlumeGeometry(fittings, shape)
    this.ownsGeometry = !shareable.has(geometry)
    this.mesh = new THREE.Mesh(geometry, plumeMaterial())
    this.mesh.name = 'jet-plume'; this.mesh.castShadow = false; this.mesh.receiveShadow = false; this.mesh.renderOrder = 2
    this.beyond = new THREE.Mesh(geometry, plumeMaterial())
    for (const mesh of [this.mesh, this.beyond]) Object.assign(mesh.userData, {
      plume: this.state, plumeColor: this.colour, plumeVector: this.vector, thrusterLook: this.look, thrusterShape: this.shape,
      thrusterPorts: this.ports, thrusterPortFade: this.portFade, thrusterBob: this.bob, thrusterRear: this.rearView, thrusterPush: this.push,
      thrusterWidth: this.widths, thrusterSubRear: this.subRear, thrusterSubPort: this.subPort, thrusterUnder: this.under,
      [PORT_JET_UNIFORM]: this.portJet,
    })
    this.detachHalf = attachWaterHalf(this.mesh, this.beyond, 2, waterBoundsRadius)
    const first = fittings.nozzles[0]
    if (first) { this.rearView.y = 1 / first.r; this.rearView.z = 1 / (first.ry ?? first.r) }
    this.setLook()
  }

  private accentHue = 0
  private accentSat = 1
  /** This exhaust's look (ThrusterLook); by default the jet's, from the registry. Cheap: call per frame. */
  setLook(look?: ThrusterLook): void {
    const accentOn = this.accented && thrusterAccent.value
    const dayContrastVal = thrusterDayContrast.value
    const underLen = thrusterUnderwaterLength.value
    const underBub = thrusterUnderwaterBubbles.value
    const underGlow = thrusterUnderwaterGlow.value
    const opacity = thrusterOpacity.value
    if (!look) {
      const hVal = jetPlumeHue.value
      const lVal = jetPlumeLength.value
      const bVal = jetPlumeBrightness.value
      const htVal = jetPlumeHeat.value
      const repOn = jetRepulsors.value > 0
      if (
        this.lastDefaultLookValid
        && hVal === this.lastDefaultHue && lVal === this.lastDefaultLen
        && bVal === this.lastDefaultBright && htVal === this.lastDefaultHeat
        && repOn === this.lastDefaultRepulsors
        && accentOn === this.lastDefaultAccentOn
        && (!accentOn || (this.accentHue === this.lastDefaultAccentHue && this.accentSat === this.lastDefaultAccentSat))
        && dayContrastVal === this.lastDefaultDayContrast
        && underLen === this.lastDefaultUnderLen && underBub === this.lastDefaultUnderBub
        && underGlow === this.lastDefaultUnderGlow && opacity === this.lastDefaultOpacity
      ) return
      this.lastDefaultLookValid = true
      this.lastDefaultHue = hVal; this.lastDefaultLen = lVal; this.lastDefaultBright = bVal; this.lastDefaultHeat = htVal
      this.lastDefaultRepulsors = repOn; this.lastDefaultAccentOn = accentOn
      this.lastDefaultAccentHue = this.accentHue; this.lastDefaultAccentSat = this.accentSat
      this.lastDefaultDayContrast = dayContrastVal
      this.lastDefaultUnderLen = underLen; this.lastDefaultUnderBub = underBub
      this.lastDefaultUnderGlow = underGlow; this.lastDefaultOpacity = opacity
      look = this.defaultLook
      look.hue = hVal
      look.length = lVal
      look.brightness = bVal
      look.heat = htVal
      // Lift thrusters while the hover thrusters are on; the shipped ports while they are off.
      const portSpec = repOn ? JET_VTOL_PORTS : JET_PORTS_SHIPPED
      look.portRings = portSpec.portRings
      look.portSpeed = portSpec.portSpeed
      look.portSolid = portSpec.portSolid
      look.portSharp = portSpec.portSharp
      look.portFade = portSpec.portFade
      look.portPulse = portSpec.portPulse
      look.portJet = portSpec.portJet
    } else {
      this.lastDefaultLookValid = false
    }
    let hue = ((look.hue % 360) + 360) % 360 / 360, saturation = 1
    if (accentOn) {
      hue = this.accentHue
      saturation = this.accentSat
    }
    this.look.set(hue, look.length, look.brightness, look.heat)
    this.shape.set(look.diamonds, look.pinch, look.sheath, look.flicker)
    this.ports.set(look.portRings, look.portSpeed, look.portSolid, look.portSharp)
    this.portFade.set(look.portFade ?? 1.2, look.dayContrast ?? dayContrastVal, saturation, look.portPulse ?? 0)
    if (look.bob) this.bob.set(look.bob.rate, look.bob.spread, look.bob.amount, look.bob.seed)
    else this.bob.set(0, 0, 0, 0)
    this.rearView.x = Math.max(0, look.rearGlow ?? 0)
    this.portJet.y = Math.min(1, Math.max(0, look.portJet ?? 0))
    this.under.set(underLen, underBub, underGlow, opacity)
    this.syncVisibility()
  }

  /** Gameplay can suppress a live drive independently of camera distance. */
  setEnabled(enabled: boolean): void {
    if (enabled === this.enabled) return
    this.enabled = enabled
    this.syncVisibility()
  }

  /** Both water halves use the same cached field. The silhouette needs neither. */
  setDetail(level: 0 | 1 | 2, field?: THREE.BufferGeometry): void {
    if (field) this.mesh.geometry = this.beyond.geometry = field
    this.distant = level === 2
    this.syncVisibility()
  }

  private syncVisibility(): void {
    // The child half has its own water visibility. Suppress the entire subtree here.
    const rear = this.state.y * Math.max(1, this.widths.z * .7 + .3)
    this.mesh.visible = this.enabled && !this.distant && Math.max(rear, this.state.w) * this.look.z > MIN_THRUST
  }

  /**
   * Lengths and strengths as drawn, for a vehicle that sets them itself: rear cones, then ports;
   * and their widths and heights, as shares of the designed cone's (1 by default).
   */
  setLevels(rearLength: number, rearStrength: number, portLength: number, portStrength: number, rearWidth = 1, portWidth = 1): void {
    this.state.set(
      Number.isFinite(rearLength) ? Math.max(0, rearLength) : 0,
      Number.isFinite(rearStrength) ? Math.max(0, rearStrength) : 0,
      Number.isFinite(portLength) ? Math.max(0, portLength) : 0,
      Number.isFinite(portStrength) ? Math.max(0, portStrength) : 0,
    )
    this.widths.x = Number.isFinite(rearWidth) ? Math.max(0.05, rearWidth) : 1
    this.widths.y = Number.isFinite(portWidth) ? Math.max(0.05, portWidth) : 1
    this.syncVisibility()
  }

  /**
   * How hard each of the first four ports is pushing, 0 at rest: a pushing port's light grows
   * by that share, swelling and easing at the look's portPulse rate, and its bands bob further.
   */
  setPortPush(a: number, b: number, c: number, d: number, independentUnderwater = false): void {
    this.push.set(
      Number.isFinite(a) ? a : 0,
      Number.isFinite(b) ? b : 0,
      Number.isFinite(c) ? c : 0,
      Number.isFinite(d) ? d : 0,
    )
    this.subRear.w = independentUnderwater ? 1 : 0
  }

  /** Bend the rear cones with their nozzles: radians, signed as NextJet.setVector. */
  setVector(pitch: number, yaw: number, roll: number): void {
    this.vector.set(
      Number.isFinite(pitch) ? pitch : 0,
      Number.isFinite(yaw) ? yaw : 0,
      Number.isFinite(roll) ? roll : 0,
    )
  }

  /**
   * @param throttle 0..1
   * @param hover true while the belly ports carry the jet, false in forward flight.
   * @param dt seconds since the last call: the plume eases there, critically damped over
   *   jet.plumeEase, through throttle changes and the change between hover and flight alike.
   *   Without it the plume is set at once.
   * A visible idle glow at rest, a strong cone under lift or thrust, a flare near full throttle.
   * Every cone grows in width and height with throttle as well as in length (jet.plumeWidthIdle).
   */
  set(throttle: number, hover: boolean, dt?: number, grounded = false, repulsorLoad = 0): void {
    this.setLook()
    const safeThrottle = Number.isFinite(throttle) ? throttle : 0
    const safeLoad = Number.isFinite(repulsorLoad) ? Math.max(0, repulsorLoad) : 0
    const t = Math.min(1, Math.max(0, safeThrottle)), flare = Math.max(0, (t - .85) / .15)
    const length = .3 + .7 * t + .3 * flare, strength = .35 + 1.1 * t + .6 * flare
    const idle = jetPlumeWidthIdle.value, width = idle + (1 - idle) * t
    // In hover the rear nozzles stay off and grounded idle hover extinguishes the belly ports;
    // in flight the belly ports are shut.
    const tgt = this.targetScratch
    if (hover) {
      const off = grounded && t <= .01 && safeLoad === 0
      // The lift thrusters' light as a whole (jet.portIntensity); the shipped ports take throttle's own.
      const intensity = this.portJet.y > 0 ? jetPortIntensity.value : 1
      tgt[0] = 0; tgt[1] = 0; tgt[2] = off ? 0 : length + safeLoad * jetPortReach.value; tgt[3] = off ? 0 : (strength + safeLoad * jetPortGlow.value) * intensity; tgt[4] = idle; tgt[5] = width + Math.min(1, safeLoad) * PORT_LOAD_WIDTH
    } else { tgt[0] = length; tgt[1] = strength; tgt[2] = .3; tgt[3] = 0; tgt[4] = width; tgt[5] = idle }
    const time = dt === undefined || !this.easedOnce ? 0 : jetPlumeEase.value
    this.easedOnce = true
    const step = dt !== undefined && Number.isFinite(dt) && dt > 0 ? Math.min(dt, .1) : 0
    // A lift thruster's shock diamonds stand still unless jet.portTravel sets them drifting under load.
    this.portJet.x = hover && safeLoad > 0 ? (this.portJet.x + step * safeLoad * jetPortTravel.value) % 1 : 0
    const v = this.easedScratch
    for (let i = 0; i < 6; i++) {
      const e = this.eased[i], target = tgt[i]
      if (e.x === target && e.v === 0) { v[i] = target; continue }
      const lightingPort = safeLoad > 0 && (i === 2 || i === 3) && target > e.x
      v[i] = criticalEase(e, target, lightingPort ? time * .2 : time, step)
    }
    this.state.set(Math.max(0, v[0]), Math.max(0, v[1]), Math.max(0, v[2]), Math.max(0, v[3]))
    this.widths.set(Math.min(1, Math.max(.05, v[4])), Math.min(1 + PORT_LOAD_WIDTH, Math.max(.05, v[5])), jetNacelleScale.value, jetNacelleVector.value)
    this.syncVisibility()
  }

  private sampleWaterPoint(water: PlumeWater | undefined, e: readonly number[], step: number, x: number, y: number, z: number, i: number): number {
    const w = this.wet[i]
    let goal = 0
    if (water?.liquidKindAt) {
      const wx = e[0] * x + e[4] * y + e[8] * z + e[12]
      const wy = e[1] * x + e[5] * y + e[9] * z + e[13]
      const wz = e[2] * x + e[6] * y + e[10] * z + e[14]
      if (water.liquidKindAt(wx, wz) === 'water') {
        const under = (water.liquidHeightAt?.(wx, wz) ?? -Infinity) - wy
        const u = Math.min(1, Math.max(0, (under + WATERLINE_BAND) * (1 / (2 * WATERLINE_BAND))))
        goal = u * u * (3 - 2 * u)
      }
    }
    if (goal === 0 && w.x === 0 && w.v === 0) return 0
    const next = criticalEase(w, goal, step > 0 ? WATERLINE_EASE : 0, step)
    return next <= 0 ? 0 : next >= 1 ? 1 : next
  }

  /**
   * Which thrusters are under water now, each eased across the waterline: a submerged one draws
   * as a propulsor and sheds bubbles (thrusterOutlets.ts).
   * Without `water`, or with dt 0 on the first call, every thruster is in air.
   */
  setWater(water: PlumeWater | undefined, dt: number): void {
    if (!water?.liquidKindAt && this.allDry) {
      submergedThrusters.delete(this)
      return
    }
    if (water?.liquidKindAt) this.mesh.updateWorldMatrix(true, false)
    const e = this.mesh.matrixWorld.elements, { nozzles, ports } = this.fittings, step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, .1) : 0
    let any = 0
    let anyActive = false
    this.subRear.set(0, 0, 0, this.subRear.w)
    for (let i = 0; i < nozzles.length; i++) {
      const n = nozzles[i], wet = this.sampleWaterPoint(water, e, step, n.x, n.y, n.z, i), side = this.nozzleSides[i]
      if (wet > any) any = wet
      if (this.wet[i].x !== 0 || this.wet[i].v !== 0) anyActive = true
      if (side < 0) this.subRear.x = wet; else if (side > 0) this.subRear.z = wet; else this.subRear.y = wet
    }
    this.subPort.set(0, 0, 0, 0)
    for (let i = 0; i < ports.length; i++) {
      const wi = nozzles.length + i
      const p = ports[i], wet = this.sampleWaterPoint(water, e, step, p.x, p.y, p.z, wi)
      if (wet > any) any = wet
      if (this.wet[wi].x !== 0 || this.wet[wi].v !== 0) anyActive = true
      if (i < 4) this.subPort.setComponent(i, wet)
    }
    this.allDry = !anyActive
    if (any > .02 && this.mesh.visible) submergedThrusters.add(this); else submergedThrusters.delete(this)
  }

  /** Each submerged thruster's exit, direction, reach and push (ThrusterOutletSource). */
  forEachOutlet(visit: (x: number, y: number, z: number, dx: number, dy: number, dz: number, reach: number, power: number) => void): void {
    if (!this.mesh.visible) return
    const m = this.mesh.matrixWorld, { nozzles, ports } = this.fittings, bubbles = thrusterUnderwaterBubbles.value
    const scale = Math.cbrt(Math.abs(m.determinant()))
    const reachScale = this.look.y * this.under.x * scale
    const stateX = this.state.x, stateY = this.state.y, stateZ = this.state.z, stateW = this.state.w
    const widthZ = this.widths.z, mainShape = this.shapeOf.main, portShape = this.shapeOf.port
    if (nozzles.length > 0) direction.set(0, 0, 1).transformDirection(m)
    for (let i = 0; i < nozzles.length; i++) {
      const n = nozzles[i], wet = this.wet[i].x
      const nacelle = this.nozzleSides[i] === 0 ? 1 : widthZ
      const power = stateY * nacelle
      if (wet < .05 || power <= 0) continue
      scratch.set(n.x, n.y, n.z).applyMatrix4(m)
      visit(scratch.x, scratch.y, scratch.z, direction.x, direction.y, direction.z, n.r * mainShape * stateX * nacelle * reachScale, power * wet * bubbles)
    }
    if (ports.length > 0) direction.set(0, -1, 0).transformDirection(m)
    for (let i = 0; i < ports.length; i++) {
      const p = ports[i], wet = this.wet[nozzles.length + i].x
      const power = stateW * (1 + (i < 4 ? this.push.getComponent(i) : 0))
      if (wet < .05 || power <= 0) continue
      scratch.set(p.x, p.y, p.z).applyMatrix4(m)
      visit(scratch.x, scratch.y, scratch.z, direction.x, direction.y, direction.z, p.r * portShape * stateZ * reachScale, power * wet * bubbles)
    }
  }

  /** What is drawn now: [rear length, rear strength, port length, port strength]. For tests. */
  get levels(): readonly [number, number, number, number] { return [this.state.x, this.state.y, this.state.z, this.state.w] }
  /** Width and height now, as shares of the designed cones': [rear, port]. For tests. */
  get width(): readonly [number, number] { return [this.widths.x, this.widths.y] }
  /** How far under water each rear nozzle (left, main, right) and the first four ports are. For tests. */
  get submerged(): { rear: readonly [number, number, number]; ports: readonly [number, number, number, number] } {
    return { rear: [this.subRear.x, this.subRear.y, this.subRear.z], ports: [this.subPort.x, this.subPort.y, this.subPort.z, this.subPort.w] }
  }

  /** The vehicle's accent colour, which the flame takes while thruster.accentColor is on. */
  setColor(accent: THREE.ColorRepresentation): void {
    this.colour.set(accent)
    this.accented = true
    // Cache linear hue and sRGB saturation here instead of recomputing getHSL twice per frame.
    this.accentHue = this.colour.getHSL(this.hsl, THREE.LinearSRGBColorSpace).h
    this.accentSat = this.colour.getHSL(this.hsl).s
  }

  private disposed = false

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    submergedThrusters.delete(this)
    this.detachHalf()
    this.mesh.removeFromParent()
    if (this.ownsGeometry) this.mesh.geometry.dispose()
    retire(this.mesh, this.beyond)
  }
}
