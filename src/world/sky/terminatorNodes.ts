/**
 * Day and night on the round planet (terminator.ts) as shader nodes: its uniforms, the sun's
 * height over a point, that point's light, and the two scene lights that use them.
 *
 * One set of uniforms on the render group, refreshed on every render from `terminatorLive`, the
 * pattern atmoNodes.ts uses. Everything here sits behind `terminatorOn`, a uniform test: with
 * sky.orbitalTerminator off each caller keeps the value it had, by the same arithmetic as
 * before, and switching it in play builds no shader.
 *
 * Two kinds of caller:
 *  - The world's own shading (terrain, water, anything the scene lights reach) lives in the flat
 *    world, where `positionWorld` is the place before curve.ts bends it: `flatFrame` gives the
 *    turn to that place, and the lights below turn the camera's light into its frame.
 *  - The sky and the cloud shells are drawn in the picture's own space, where the sun's
 *    direction is the same everywhere: they need only `drawnSunHeight` and `placeLight`.
 */
import { DirectionalLight, DirectionalLightNode, HemisphereLight, HemisphereLightNode, type LightingModel, Matrix3, type Matrix4, MeshPhysicalNodeMaterial, MeshStandardNodeMaterial, Node as ThreeNode, Vector3, Vector4, type Node, type NodeBuilder } from 'three/webgpu'
import {
  Fn, If, abs, acos, cameraViewMatrix, normalize, clamp, cos, dot, float, floor, int, inverseSqrt, max, min, mix, nodeObject, normalView, normalWorld, positionViewDirection, positionWorld, renderGroup, select, sin,
  smoothstep, sqrt, uniform, uniformArray, vec2, vec3, vec4, length,
} from 'three/tsl'
import { MOON_RISE } from './skyMath'
import { AMBIENT_HEIGHTS, AMBIENT_SCALE_MAX, LIGHT_KEYS, NEAR_BAND, SUN_SET_HEIGHT, terminatorLive } from './terminator'
import { landGroundlightHere, landShadeHere, landSkylightHere, landSunlightHere } from '../weather/terrainShade'
import { caveInside, caveMinimumRadiance, caveSkySample, keyIsSkyU } from '../terrain/caves/skyAccessNodes'
import { CAVE_FOG_FAR, CAVE_FOG_NEAR, CAVE_MIN_EDGE, CAVE_SUN_FULL, CAVE_SUN_GONE } from '../terrain/caves/skyAccessParams'
import { dimGainHere, dimMinimumLight, followsDimLight, moonlitPaint } from './dimLightNodes'
import { isSelfLit } from './selfLit'
import { resolvedQualityProfile } from '../../core/quality'

type N = any // TSL node

const live = <T,>(value: T, read: () => T): N => (uniform(value as never) as N).setGroup(renderGroup).onRenderUpdate(read)
const frameValue = new Vector4(), sunValue = new Vector3(0, 1, 0), nightValue = new Vector3(0, -1, 0)
const camLightValue = new Vector3(), nightLightValue = new Vector3(), ambientValue = new Vector4(), shapeValue = new Vector4(1, 0, 1, 0)
const sunLookValue = new Vector4(), sunRightValue = new Vector3(1, 0, 0), sunUpValue = new Vector3(0, 0, 1), starFrameValue = new Matrix3()
const keyValues = Array.from({ length: LIGHT_KEYS }, () => new Vector3())
const set3 = (v: Vector3, a: ArrayLike<number>, o = 0) => v.set(a[o], a[o + 1], a[o + 2])

export const terminatorU = {
  /** (camera ground x, camera ground z, 1 / R, gate). */
  frame: live(frameValue, () => frameValue.set(terminatorLive.camX, terminatorLive.camZ, terminatorLive.invR, terminatorLive.on)),
  sun: live(sunValue, () => set3(sunValue, terminatorLive.sun)),
  night: live(nightValue, () => set3(nightValue, terminatorLive.night)),
  camLight: live(camLightValue, () => set3(camLightValue, terminatorLive.camLight)),
  nightLight: live(nightLightValue, () => set3(nightLightValue, terminatorLive.nightLight)),
  /** The sky light's luminance at AMBIENT_HEIGHTS, and 1 / the camera's. */
  ambient: live(ambientValue, () => ambientValue.set(terminatorLive.ambientKeys[0], terminatorLive.ambientKeys[1], terminatorLive.ambientKeys[2], 1 / Math.max(terminatorLive.camAmbient, 1e-6))),
  /** (1 / softness, the sun's height at the camera, the sun's angle above the planet's edge, the sun height the sky is graded for). */
  shape: live(shapeValue, () => shapeValue.set(1 / Math.max(terminatorLive.softness, 1e-3), terminatorLive.sun[1], terminatorLive.sunClearance, terminatorLive.gradeHeight)),
  /** (look 0 to 3, corona brightness, ray strength, 1 / corona size). */
  sunLook: live(sunLookValue, () => sunLookValue.set(terminatorLive.sunLook, terminatorLive.sunGlow, terminatorLive.sunRays, 1 / Math.max(terminatorLive.sunSize, 1e-3))),
  sunRight: live(sunRightValue, () => set3(sunRightValue, terminatorLive.sunRight)),
  sunUp: live(sunUpValue, () => set3(sunUpValue, terminatorLive.sunUp)),
  /** Takes a direction in the camera's frame to the sky's own frame (the identity with the gate off). */
  starFrame: live(starFrameValue, () => {
    const m = terminatorLive.starFrame
    // Matrix3.set is row-major: row i is the frame's axis i, so M * v is v's components along them.
    return terminatorLive.on > 0 ? starFrameValue.set(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8]) : starFrameValue.identity()
  }),
}
/** The sun's light at terminator.keyHeight(i). */
const sunKeys: N = (uniformArray(keyValues, 'vec3') as N).setGroup(renderGroup).onRenderUpdate(() => {
  for (let i = 0; i < LIGHT_KEYS; i++) set3(keyValues[i], terminatorLive.sunKeys, i * 3)
})

/** True while sky.orbitalTerminator is on (and sky.planetaryAtmo with it). */
export const terminatorOn: N = terminatorU.frame.w.greaterThan(0.5)

/** terminator.softenedHeight via native WGSL smoothstep (branchless, exact match). */
const softenedFn = Fn(([hv, invSoft]: [N, N]) => {
  return hv.mul(mix(invSoft as N, float(1) as N, smoothstep(0.2, 0.5, abs(hv))))
}, { hv: 'float', invSoft: 'float', return: 'float' })
const softened = (h: N): N => softenedFn(h, terminatorU.shape.x)

/** terminator.nearWeight against the camera's own sun height via native WGSL smoothstep. */
const nearFn = Fn(([hv, camSunY]: [N, N]) => {
  return float(1).sub(smoothstep(0, NEAR_BAND, abs(hv.sub(camSunY))))
}, { hv: 'float', camSunY: 'float', return: 'float' })
const near = (h: N): N => nearFn(h, terminatorU.shape.y)

const flatFrameFn = Fn(([worldXZ, frameVec]: [N, N]) => {
  const delta = worldXZ.sub(frameVec.xy).toVar()
  const d2 = dot(delta, delta).toVar()
  const invD = inverseSqrt(max(d2, 1e-8)).toVar()
  const t = min(d2.mul(invD).mul(frameVec.z), Math.PI).toVar()
  const st = float(0).toVar()
  const ct = float(1).toVar()
  // Degree-5/4 Horner series is exact to float32 (< 3e-7 error) within 0.25 rad of the camera
  // (~65% of foreground terrain, roads, vehicles, and water), skipping sin() and cos().
  If(t.lessThan(0.25), () => {
    const t2 = t.mul(t).toVar()
    st.assign(t.mul(float(1).sub(t2.mul(float(1 / 6).sub(t2.mul(1 / 120))))))
    ct.assign(float(1).sub(t2.mul(float(0.5).sub(t2.mul(1 / 24)))))
  }).Else(() => {
    st.assign(sin(t))
    ct.assign(cos(t))
  })
  return (vec4 as N)(delta.mul(invD), st, ct)
}, { worldXZ: 'vec2', frameVec: 'vec4', return: 'vec4' })

/**
 * The turn from the camera's ground point to a flat world position: (bearing x, bearing z,
 * sin t, cos t). Call inside a shader function, under `If(terminatorOn)`.
 */
export function flatFrame(world: N): N {
  return flatFrameFn(world.xz, terminatorU.frame)
}

/** Orbit needs the drawn sphere's latitude even while ground twilight is stretched. */
export function orbitalFrame(worldXZ: N, inverseRadius: N): N {
  return flatFrameFn(worldXZ, (vec4 as N)(terminatorU.frame.xy, inverseRadius, 1))
}

/** A camera-frame sky direction's height over the place `frame` turns to (terminator.localSunHeight). */
export const heightIn = (frame: N, v: N): N => clamp((dot(v.xz, frame.xy) as N).mul(frame.z).add(v.y.mul(frame.w)), -1, 1)

/** A camera-frame sky direction in the frame of the place `frame` turns to (terminator.localSkyDirection). */
export function directionIn(frame: N, v: N): N {
  const radial = (dot(v.xz, frame.xy) as N).toVar()
  const shift = radial.mul(frame.w).sub(v.y.mul(frame.z)).sub(radial).toVar()
  return (vec3 as N)(v.x.add(frame.x.mul(shift)), radial.mul(frame.z).add(v.y.mul(frame.w)), v.z.add(frame.y.mul(shift)))
}

/** Direct light from precomputed softened height `hs` and near weight `nw`. */
const lightFromSoftNear = (hsIn: N, nwIn: N): N => Fn(([hs, nw]: [N, N]) => {
  const out = vec3(terminatorU.camLight).toVar()
  // Foreground pixels with nw >= 0.9995 blend >= 99.95% camLight: skip sqrt(), floor(), and 2x sunKeys LUT reads.
  If(nw.lessThan(0.9995), () => {
    const remote = vec3(0).toVar()
    If(hs.greaterThan(SUN_SET_HEIGHT), () => {
      const p = sqrt(clamp(hs.sub(SUN_SET_HEIGHT).mul(1 / (1 - SUN_SET_HEIGHT)), 0, 1)).mul(LIGHT_KEYS - 1).toVar()
      const i = min(floor(p), LIGHT_KEYS - 2).toVar()
      const idx = int(i).toVar()
      remote.assign(mix(sunKeys.element(idx), sunKeys.element(idx.add(1)), p.sub(i)))
    }).Else(() => {
      If(hs.lessThan(MOON_RISE), () => {
        remote.assign(terminatorU.nightLight.mul(float(1).sub(smoothstep(-0.2, MOON_RISE, hs))))
      })
    })
    out.assign(mix(remote, terminatorU.camLight, nw))
  })
  return out
})(hsIn, nwIn)

/** terminator.directLightAt as nodes: the direct light where the sun's height is `h`. */
export function lightAt(h: N): N {
  return Fn(([height]: [N]) => lightFromSoftNear(softened(height).toVar(), near(height)))(h)
}

const ambientScaleFromSoftNearFn = Fn(([hs, nw, k]: [N, N, N]) => {
  const lum = select(
    hs.lessThan(AMBIENT_HEIGHTS[1]),
    mix(k.x, k.y, smoothstep(-0.2, AMBIENT_HEIGHTS[1], hs)),
    mix(k.y, k.z, smoothstep(AMBIENT_HEIGHTS[1], 0.45, hs)),
  )
  return mix(clamp(lum.mul(k.w), 0, AMBIENT_SCALE_MAX), float(1), nw)
}, { hs: 'float', nw: 'float', k: 'vec4', return: 'float' })

const ambientScaleFn = Fn(([height, k, invSoft, camSunY]: [N, N, N, N]) => {
  return ambientScaleFromSoftNearFn(softenedFn(height, invSoft), nearFn(height, camSunY), k)
}, { height: 'float', k: 'vec4', invSoft: 'float', camSunY: 'float', return: 'float' })

/** terminator.ambientScaleAt as nodes: what the camera's sky light is multiplied by where the sun's height is `h`. */
export function ambientScaleAt(h: N): N {
  return ambientScaleFn(h, terminatorU.ambient, terminatorU.shape.x, terminatorU.shape.y)
}

/** terminator.nightAt as nodes via native WGSL smoothstep. */
export const nightAtNode = (h: N): N => float(1).sub(smoothstep(-0.2, 0, softened(h)))

/**
 * The sun's height over a point of the drawn picture (the sky, a cloud shell): `up` is the unit
 * vector from the planet's centre to the point.
 */
export const drawnSunHeight = (up: N): N => clamp(dot(spreadUp(up), terminatorU.sun), -1, 1)

/** Issue 640: terminatorLive.lightSpread, the share of a place's angle its light is worked out for. */
export const lightSpreadU: N = live(1, () => terminatorLive.lightSpread)
/** Issue 654: terminatorLive.duskLift, the dusk and dawn sky lift for the camera's sun now. */
export const duskLiftU: N = live(0, () => terminatorLive.duskLift)

/**
 * Issue 640. `up` (unit, the camera's up being +y) turned back toward the
 * camera by lightSpreadU of its angle, so the clouds and the sky take a place's light from the
 * same spread geometry as the surfaces (terminatorLive.invR, already divided by N). terminator.spreadSunHeight on the CPU.
 */
export function spreadUp(up: N): N {
  return Fn(() => {
    const out = vec3(up).toVar()
    If(lightSpreadU.lessThan(0.9999), () => {
      const a = acos(clamp(up.y, -1, 1)).mul(lightSpreadU).toVar()
      const flat = length(up.xz).toVar()
      const across = select(flat.greaterThan(1e-6), up.xz.div(max(flat, 1e-6)), vec2(0, 0)).mul(sin(a)).toVar()
      out.assign((vec3 as N)(across.x, cos(a), across.y))
    })
    return out
  })()
}

const brightness = (c: N): N => dot(c, (vec3 as N)(0.2126, 0.7152, 0.0722))

/**
 * From direction `a` to direction `b` as `t` goes 0 to 1, by way of straight up: the sun and the moon can
 * stand opposite each other, and a plain mix of those two passes through no direction at all.
 */
const turned = (a: N, b: N, t: N): N => {
  const apart = (float(1).sub(dot(a, b)) as N).mul((float(1).sub(t) as N).mul(t)).mul(2)
  return normalize((mix(a, b, t) as N).add((vec3 as N)(0, apart, 0)))
}

/**
 * A cloud's light at a place in the drawn picture where the sun's height is `h`, given the
 * light the camera's own place has (`sunlight` from `toward`). Off, both come back unchanged.
 * `ambient` multiplies the camera's sky light there. `night` is that place's night, 0 to 1,
 * and means something only with the gate on: a caller selects between it and its own.
 */
export function placeLight(h: N, sunlight: N, toward: N, fullNightMoon?: N): { sunlight: N; toward: N; ambient: N; night: N } {
  // rgb is the light, and w the share of it that is the camera's own.
  const light = Fn(() => {
    const out = (vec4 as N)(sunlight, 1).toVar()
    If(terminatorOn, () => {
      const hv = h.toVar(), n = near(hv).toVar(), away = float(1).sub(n).toVar()
      // Round the camera the layer keeps its own light (the cirrus holds the sunset longest). lightAt already
      // mixes in the ground's light at the camera by the same share: that part is taken out again, so what is
      // left is the place's own light, which is nothing where the sun hands over to the moon.
      const remote = (max as N)(lightAt(hv).sub(terminatorU.camLight.mul(n)), 0).mul(away).toVar()
      // The lookup describes light on the ground. A distant cloud scatters only a
      // fraction of the moonlight, just like the cloud beside the camera.
      if (fullNightMoon !== undefined) {
        const hs = softened(hv).toVar()
        If(hs.lessThanEqual(SUN_SET_HEIGHT), () => {
          remote.mulAssign(mix(float(1), fullNightMoon, float(1).sub(smoothstep(-0.2, 0, hs))))
        })
      }
      const own = vec3(sunlight).mul(float(1).sub(away.mul(away))).toVar(), ownBright = brightness(own).toVar()
      out.assign((vec4 as N)(remote.add(own), ownBright.div(max(ownBright.add(brightness(remote)), 1e-9))))
    })
    return out
  })().toVar()
  const dir = Fn(() => {
    const out = vec3(toward).toVar()
    If(terminatorOn, () => {
      // The direction goes with the light: as much the camera's own as the light is. Choosing one or the
      // other drew a bright line across the clouds at dawn, where the sun hands over to the moon (#1835).
      // That hand-over stands where neither gives any light, so nothing is left to jump there.
      If(light.w.lessThan(1), () => {
        const remote = vec3(select(softened(h).greaterThan(SUN_SET_HEIGHT), terminatorU.sun, terminatorU.night)).toVar()
        out.assign(turned(remote, toward, light.w))
      })
    })
    return out
  })()
  const ambient = Fn(() => {
    const out = float(1).toVar()
    If(terminatorOn, () => { out.assign(ambientScaleAt(h)) })
    return out
  })()
  const night = Fn(() => {
    const out = float(0).toVar()
    If(terminatorOn, () => { out.assign(nightAtNode(h)) })
    return out
  })()
  return { sunlight: light.xyz, toward: dir, ambient, night }
}

const daylightAtFn = Fn(([worldXZ, cameraValue, frameVec, sunVec, shapeVec]: [N, N, N, N, N]) => {
  const out = float(cameraValue).toVar()
  If(frameVec.w.greaterThan(0.5), () => {
    const f = flatFrameFn(worldXZ, frameVec).toVar()
    const h = heightIn(f, sunVec).toVar()
    out.assign(mix(clamp(softenedFn(h, shapeVec.x).mul(5), 0, 1), cameraValue, nearFn(h, shapeVec.y)))
  })
  return out
}, { worldXZ: 'vec2', cameraValue: 'float', frameVec: 'vec4', sunVec: 'vec3', shapeVec: 'vec4', return: 'float' })

/**
 * How much of the day a flat world position has, 0 to 1, for a material's own day and night
 * (the terrain's night glow, the sea's sun path): `cameraValue` round the camera and with the
 * gate off, the place's own beyond.
 */
export function daylightAt(world: N, cameraValue: N): N {
  return daylightAtFn(world.xz, cameraValue, terminatorU.frame, terminatorU.sun, terminatorU.shape)
}

const fogScaleAtFn = Fn(([worldXZ, frameVec, sunVec, ambientVec, shapeVec]: [N, N, N, N, N]) => {
  const out = float(1).toVar()
  If(frameVec.w.greaterThan(0.5), () => {
    const f = flatFrameFn(worldXZ, frameVec).toVar()
    out.assign(ambientScaleFn(heightIn(f, sunVec), ambientVec, shapeVec.x, shapeVec.y))
  })
  return out
}, { worldXZ: 'vec2', frameVec: 'vec4', sunVec: 'vec3', ambientVec: 'vec4', shapeVec: 'vec4', return: 'float' })

interface SharedTerminatorTerms {
  world: N
  frame: N
  /** (h, near(h), softened(h), ambientScale(h)) when terminatorOn; (0, 1, 0, 1) when off. */
  terms: N
}

// Share one flatFrame + heightIn + softened + near + ambientScale evaluation per (NodeBuilder, world)
// across TerminatorSunLight, TerminatorSkyLight, and fogScaleAt instead of repeating flatFrameFn 3x
// and heightIn/softenedFn/nearFn 4x per fragment across every lit shader.
const sharedTerminatorByBuilder = new WeakMap<NodeBuilder, SharedTerminatorTerms>()

function getSharedTerminator(builder: NodeBuilder, world: N): SharedTerminatorTerms {
  const cached = sharedTerminatorByBuilder.get(builder)
  if (cached && cached.world === world) return cached
  const frame = Fn(() => {
    const f = vec4(0, 0, 0, 1).toVar()
    If(terminatorOn, () => { f.assign(flatFrame(world)) })
    return f
  })().toVar()
  const terms = Fn(() => {
    const out = vec4(0, 1, 0, 1).toVar()
    If(terminatorOn, () => {
      const h = heightIn(frame, terminatorU.sun).toVar()
      const nw = near(h).toVar()
      // Skip softened() and ambientScaleFromSoftNearFn() when nw >= 0.9995 (near-camera foreground):
      // ambientScale === 1 and neither direction nor lightFromSoftNear reads hs there.
      If(nw.lessThan(0.9995), () => {
        const hs = softened(h).toVar()
        const amb: N = ambientScaleFromSoftNearFn(hs, nw, terminatorU.ambient)
        out.assign((vec4 as N)(h, nw, hs, amb))
      }).Else(() => {
        out.x.assign(h)
      })
    })
    return out
  })().toVar()
  const entry: SharedTerminatorTerms = { world, frame, terms }
  sharedTerminatorByBuilder.set(builder, entry)
  return entry
}

class SharedFogScaleNode extends ThreeNode {
  constructor(private readonly world: N, private readonly distance: N, private readonly outdoor: N) { super() }
  override getNodeType(): string { return 'float' }
  override setup(builder: NodeBuilder): ThreeNode {
    // A long view from the threshold can be almost entirely underground.
    // Subtract the covered passage (stored negative) before restoring haze
    // in front of the hill. The rock and fog floor still use sky access alone.
    const sample = caveSampleHere(builder, this.world)
    const front = this.outdoor.mul(smoothstep(CAVE_FOG_NEAR, CAVE_FOG_FAR, this.distance.add(sample.y)))
    const access = max(sample.x, front)
    const cached = sharedTerminatorByBuilder.get(builder)
    if (cached && cached.world === this.world) return (cached.terms.w as N).mul(access) as ThreeNode
    return (fogScaleAtFn(this.world.xz, terminatorU.frame, terminatorU.sun, terminatorU.ambient, terminatorU.shape) as N).mul(access) as ThreeNode
  }
}

/** What the fog's colour at a flat world position is multiplied by: the place's share of the camera's sky light. */
export function fogScaleAt(world: N, distance: N, outdoor: N): N {
  return nodeObject(new SharedFogScaleNode(world, distance, outdoor))
}

class CaveAccessNode extends ThreeNode {
  constructor(private readonly world: N) { super() }
  override getNodeType(): string { return 'float' }
  override setup(builder: NodeBuilder): ThreeNode { return caveAccessHere(builder, this.world) as ThreeNode }
}
/**
 * Sky access at a point, from the same per-shader value the sky light and fog read (#715): a material
 * that needs it too (the terrain's cave floor minimum) reuses that lookup rather than doing its own.
 */
export function caveAccessAt(world: N): N {
  return nodeObject(new CaveAccessNode(world))
}

class CaveFogFloorNode extends ThreeNode {
  constructor(private readonly world: N) { super() }
  override getNodeType(): string { return 'vec3' }
  override setup(builder: NodeBuilder): ThreeNode {
    return (caveMinimumRadiance as N).mul(caveInside(caveAccessHere(builder, this.world))) as ThreeNode
  }
}
/**
 * The least the fog's colour is inside a cave (#715): the walls' minimum (light.caveMinimum). The fog
 * there scatters only the sky light that reaches it, which deep in a cave is nearly none, so without a
 * floor thick haze (Volcanic's ash) drew distant walls into black.
 */
export function caveFogFloorAt(world: N): N {
  return nodeObject(new CaveFogFloorNode(world))
}

class CaveSurfaceMinimumNode extends ThreeNode {
  constructor(private readonly world: N) { super() }
  override getNodeType(): string { return 'vec3' }
  override setup(builder: NodeBuilder): ThreeNode {
    const within = caveInside(caveAccessHere(builder, this.world)) as N
    const facing = (normalView as N).dot(positionViewDirection).clamp(0, 1)
    return (caveMinimumRadiance as N).mul(facing.mul(1 - CAVE_MIN_EDGE).add(CAVE_MIN_EDGE)).mul(within) as ThreeNode
  }
}
/**
 * The least light a surface inside a cave shows (#715, light.caveMinimum), as the cave rock and the
 * cave floor add it: strongest facing the eye, gone in open air. For other things set in a cave's
 * walls (the cave finds and sanctums, #724), so they never go fully black either. Add it to the
 * emissive; it reuses this shader's own sky access lookup.
 */
export function caveSurfaceMinimumAt(world: N): N {
  return nodeObject(new CaveSurfaceMinimumNode(world))
}

/**
 * How far the sun's shadow map is believed at a flat world position. The map is drawn along the
 * camera's own light; a place far round the planet is lit from another angle, or by the other
 * light, so its shadows fade out between about a fifth and a half of a radian away.
 */
/** terminator.shadowTrust: skip Hermite on near ground (angleSq <= 0.04 => 1) and far side (>= 0.2 => 0). */
export function shadowTrust(world: N): N {
  return Fn(() => {
    const out = float(1).toVar()
    If(terminatorOn, () => {
      const delta = world.xz.sub(terminatorU.frame.xy).toVar()
      const invR = terminatorU.frame.z
      const a2 = dot(delta, delta).mul(invR.mul(invR))
      out.assign(float(1).sub(smoothstep(0.04, 0.2, a2)))
    })
    return out
  })()
}

/** The flat world position of the fragment being lit. */
const litWorld = (builder: NodeBuilder): N => ((builder.context as { positionWorld?: N }).positionWorld ?? positionWorld) as N

/**
 * Sky access at this pixel (#715, caves/skyAccess.ts): 1 in open air, falling with the distance
 * along a cave's passage from its nearest opening. Built once per shader and shared by the sky
 * light, the sky reflection, the night's starlight key and the fog, like the terminator's terms.
 */
const accessByBuilder = new WeakMap<NodeBuilder, { world: N; sample: N }>()
function caveSampleHere(builder: NodeBuilder, world: N): N {
  const cached = accessByBuilder.get(builder)
  if (cached && cached.world === world) return cached.sample
  const sample = caveSkySample(world).toVar()
  accessByBuilder.set(builder, { world, sample })
  return sample
}
function caveAccessHere(builder: NodeBuilder, world: N): N {
  return caveSampleHere(builder, world).x
}

// Without a roof shadow map (including phones), admit the key only at
// open cells. The existing sample's y is negative metres to an opening.
// The hemisphere and reflections keep their gradual passage falloff (#1857).
const openToMoon = (sample: N): N => smoothstep(-1, 0, sample.y)

/** A world light's colour under the dim-light rule (#1156, dimLight.ts); unchanged by day and on vehicles, water and glass. */
const inDimLight = (builder: NodeBuilder, light: N): N => followsDimLight(builder.material) ? light.mul(dimGainHere(builder)).mul(moonlitPaint()) : light

/**
 * The sun or the moon as one directional light whose colour and direction are each place's
 * own. With the gate off it is three's DirectionalLight, value for value.
 *
 * Each term is a shader function of its own that returns three's value unless the gate is on.
 * Variables shared between the two lights and assigned under a condition in the lights' own
 * stack did not reach the lighting model (the assignment was dropped), so nothing is shared.
 */
export class TerminatorSunLight extends DirectionalLight {}

/**
 * Ground draws its cracks and grain by tilting the normal, and three's light asks only that tilted normal. On a
 * wall turned away from the sun one edge of a crack leans back towards it, and shone (#1489). A material that
 * names its surface's own smooth normal here (view space) loses the sun where the surface itself turns away.
 * `keeps` is the share, 0 to 1, that takes light past that line on purpose: snow and ice (#430).
 */
export interface SunWall { normal: N; keeps: N | null }
/**
 * The sine of the sun's height over the surface where its light has gone, and where it is whole. Whole from about
 * 2 degrees, so that level ground keeps its low evening sun; gone 6 degrees past the edge, where the lit cracks were.
 */
export const SUN_WALL_DARK = -0.1, SUN_WALL_LIT = 0.03
export const setSunWall = (material: object, wall: SunWall): void => { (material as { __miraSunWall?: SunWall }).__miraSunWall = wall }
/** The sun's share on the surface being lit, or null where the material names none. */
function sunOnWall(builder: NodeBuilder, toward: N): N | null {
  const wall = (builder.material as { __miraSunWall?: SunWall } | null)?.__miraSunWall
  if (!wall) return null
  const share = smoothstep(SUN_WALL_DARK, SUN_WALL_LIT, dot(wall.normal, toward))
  return wall.keeps ? max(share, wall.keeps) : share
}
class TerminatorSunLightNode extends DirectionalLightNode {
  static get type() { return 'TerminatorSunLightNode' }
  private readonly viewDirVal = new Vector3(0, 1, 0)
  private readonly tmpTarget = new Vector3()
  private readonly viewDirNode: N
  constructor(light: DirectionalLight | null = null) {
    super(light as never)
    // Pre-compute view-space unit light direction once per render pass on CPU instead of
    // running a per-pixel mat4*vec4 + vec3 subtract + normalize() in every lit fragment shader.
    this.viewDirNode = (uniform(this.viewDirVal) as N).setGroup(renderGroup).onRenderUpdate((frame: { camera?: { matrixWorldInverse?: Matrix4 } }) => {
      const l = (this as unknown as { light: DirectionalLight | null }).light
      if (!l) return this.viewDirVal
      this.viewDirVal.setFromMatrixPosition(l.matrixWorld)
      this.tmpTarget.setFromMatrixPosition(l.target.matrixWorld)
      this.viewDirVal.sub(this.tmpTarget)
      const inv = frame?.camera?.matrixWorldInverse
      if (inv) this.viewDirVal.transformDirection(inv)
      else if (this.viewDirVal.lengthSq() > 1e-12) this.viewDirVal.normalize()
      return this.viewDirVal
    })
  }
  override setupDirect(builder?: NodeBuilder) {
    const base = (DirectionalLightNode.prototype.setupDirect as unknown as (this: unknown) => unknown).call(this) as { lightDirection: N; lightColor: N }
    const self = this as unknown as { colorNode: N; baseColorNode: N | null; shadowNode: N | null }
    // The plain colour, and the shadow three multiplied into it (or none).
    const plain = self.baseColorNode ?? self.colorNode
    const shadowed = self.colorNode !== plain
    if (!builder || (shadowed && self.shadowNode === null)) {
      const keyed = builder ? base.lightColor.mul(mix(float(1), openToMoon(caveSampleHere(builder, litWorld(builder))), keyIsSkyU)) : base.lightColor
      const share = builder ? sunOnWall(builder, this.viewDirNode) : null
      return { lightDirection: this.viewDirNode, lightColor: builder ? inDimLight(builder, share ? keyed.mul(share) : keyed) : keyed }
    }
    // #640: a render context with its own shadow lookup (the contact-shadow pass at Cinematic and
    // Ultra) used to make this light fall back to three's single sun. Its lookup is composed with the
    // per-place colour instead (below), as three composes it with the plain one.
    const { shadow, shadowLight } = builder.context as { shadow?: N; shadowLight?: unknown }
    const contact = shadow && shadowLight === this.light ? shadow : null
    const withShadow = (colour: N) => contact ? colour.mul(self.shadowNode).mul(contact) : colour.mul(self.shadowNode)
    const world = litWorld(builder)
    const { frame: termFrame, terms } = getSharedTerminator(builder, world)
    const direction = Fn(() => {
      const out = vec3(this.viewDirNode).toVar()
      If(terminatorOn, () => {
        // Round the camera the colour is the camera's own light (lightAt mixes it in by `near`), so the
        // direction is the camera's too. Choosing sun or night by this place's softened height there set
        // the camera's moonlight along the sun's direction for a band of the dusk, then turned it in one
        // step (#415). Far round the planet each place keeps its own, as the clouds' placeLight does.
        // Issue 647: the direction moves from the place's own to the camera's by the same near weight
        // the colour does. Switching it at a weight of 0.5, where the colour was still half the camera's
        // light, cut a hard edge across any slope facing between the two directions.
        If(terms.y.lessThan(0.9995), () => {
          const toward = select(terms.z.greaterThan(SUN_SET_HEIGHT), terminatorU.sun, terminatorU.night)
          // directionIn rotates a unit vector and cameraViewMatrix is orthonormal: skip transformDirection's normalize().
          const own = (cameraViewMatrix as N).mul(vec4(directionIn(termFrame, toward), 0)).xyz.toVar()
          // terminator.blendLightDirection on the CPU, the same math: where the two nearly oppose (a dusk
          // place under a full moon) their mix shrinks toward zero, so it takes the weightier unit direction.
          const m = mix(own, out, terms.y).toVar()
          const len2 = dot(m, m)
          out.assign(select(len2.greaterThan(0.01), m.mul(inverseSqrt(max(len2, 1e-8))), select(terms.y.greaterThanEqual(0.5), out, own)))
        })
      })
      return out
    })()
    const cave = caveSampleHere(builder, world)
    const maps = (this.light as DirectionalLight | null)?.shadow as { shadowNode?: { enabled?: N } } | undefined
    const roofMaps = shadowed && maps?.shadowNode?.enabled
    // On phones cave rock casts no shadow (Caverns.ts). On computers the quality level switches the shadows by a number.
    const rockCasts = resolvedQualityProfile() !== 'mobile' && roofMaps
    const colour = Fn(() => {
      const out = vec3(plain).toVar()
      If(terminatorOn, () => { out.assign(lightFromSoftNear(terms.z, terms.y)) })
      // Where the rock throws its shadow, that resolves angled shafts through a mouth or skylight. Everywhere else the
      // distance to an opening stands in for it (caveSunShare, #1028), or the noon sun lights a car deep in a cave (#1551).
      const fade = smoothstep(float(CAVE_SUN_GONE), float(CAVE_SUN_FULL), cave.x)
      const sun = rockCasts ? select(rockCasts, float(1), fade) : fade
      const moon = roofMaps ? select(roofMaps, cave.x, openToMoon(cave)) : openToMoon(cave)
      return out.mul(mix(sun, moon, keyIsSkyU))
    })()
    const dirVar = direction.toVar()
    const onWall = sunOnWall(builder, dirVar)?.toVar() ?? null
    const mat = (builder as unknown as {
      material?: {
        setupLightingModel?: unknown
        clearcoatNormalNode?: unknown
        clearcoatNormalMap?: unknown
        __miraSubsurface?: { grazing: boolean; active: N }
      }
    }).material
    const sss = mat?.__miraSubsurface
    const isStandardDirect = !sss
      && (mat?.setupLightingModel === MeshStandardNodeMaterial.prototype.setupLightingModel
        || mat?.setupLightingModel === MeshPhysicalNodeMaterial.prototype.setupLightingModel
        || (mat?.setupLightingModel as { frontFacesOnly?: boolean } | undefined)?.frontFacesOnly === true)
      && !mat?.clearcoatNormalNode && !mat?.clearcoatNormalMap
    const hasLandShade = Boolean((self.shadowNode as { land?: boolean } | null)?.land)
    const lightColor = shadowed && (isStandardDirect || sss)
      ? Fn(() => {
          // Anchor landShadeHere once at top-level before the back-facing branch whenever land shadows
          // are in the graph: TerminatorSkyLight also reads landShadeHere outside this If, so anchoring
          // it here prevents Three.js from emitting the landMap texture fetch and landShadeFn twice
          // on every front-facing pixel across all lit shaders.
          const out = (hasLandShade ? vec3(landShadeHere.mul(0)) : vec3(0)).toVar()
          const nl = dot(normalView, dirVar).toVar()
          // Back-facing pixels (NdotL <= 0) multiply direct sun light by 0 in PhysicalLightingModel;
          // skip CSM cascade projections + 5-tap Vogel PCF shadow lookups (and terminator LUT) there.
          const needsLight = sss
            ? (sss.grazing
              ? nl.greaterThan(0).or(sss.active.greaterThan(0.5).and(nl.greaterThan(-0.6)))
              : nl.greaterThan(0).or(sss.active.greaterThan(0.5)))
            : nl.greaterThan(0)
          If(onWall ? needsLight.and(onWall.greaterThan(0)) : needsLight, () => {
            out.assign(withShadow(colour))
          })
          return out
        })()
      : (shadowed ? withShadow(colour) : colour)
    return { lightDirection: dirVar, lightColor: inDimLight(builder, onWall ? lightColor.mul(onWall) : lightColor) }
  }
}
;(TerminatorSunLight as unknown as { registerNode(node: unknown): void }).registerNode(TerminatorSunLightNode)

/**
 * The sky's light, dimmed to each place's own share of it. The share goes onto the lighting
 * context's occlusion, which three multiplies into every indirect term when the lights are
 * summed: this light, and the sky's reflection with it, so a sea in the planet's night does not
 * mirror the camera's day. With the gate off the share is 1.
 */
export class TerminatorSkyLight extends HemisphereLight {
  /** Whether hills shade this light. Environment.ts multiplies its colour by landSkylightHere; the node below does the same for the light from below. */
  land = false
}
/**
 * Materials that mirror this light after all, each with its share of it from 0 to 1: a car under rock, which mirrors no sky
 * there. Metal shows nothing else of this light and would be black between lit walls (#1551).
 */
export const mirrorsSkyLight = new WeakMap<object, N>()
class TerminatorSkyLightNode extends HemisphereLightNode {
  static get type() { return 'TerminatorSkyLightNode' }
  private readonly dirVal = new Vector3(0, 1, 0)
  constructor(light: HemisphereLight | null = null) {
    super(light as never)
    // Pre-normalize the hemisphere up axis once per render pass on CPU instead of calling
    // normalize(lightPosition) on every lit pixel across all lit fragment shaders.
    ;(this as unknown as { lightDirectionNode: N }).lightDirectionNode = (uniform(this.dirVal) as N).setGroup(renderGroup).onRenderUpdate(() => {
      const l = (this as unknown as { light: HemisphereLight | null }).light
      if (!l) return this.dirVal
      this.dirVal.setFromMatrixPosition(l.matrixWorld)
      if (this.dirVal.lengthSq() > 1e-12) this.dirVal.normalize()
      else this.dirVal.set(0, 1, 0)
      return this.dirVal
    })
  }
  override setup(builder: NodeBuilder) {
    // SkyEnvironmentMap already supplies the reflection. Since r188 the base
    // setup also reflects the hemisphere, even at zero map strength (#1897).
    // Keep its diffuse blend and the inherited colour updates only, applying land groundlight share (#1842).
    const { ambientOcclusion: occlusion, irradiance } = builder.context as { ambientOcclusion?: N; irradiance: N }
    const { colorNode, groundColorNode, light } = this as unknown as { colorNode: Node<'vec3'>; groundColorNode: Node<'vec3'>; light: TerminatorSkyLight | null }
    const skyWeight = normalWorld.dot(this.lightDirectionNode as Node<'vec3'>).mul(0.5).add(0.5)
    const ground = light?.land ? (groundColorNode.mul(landGroundlightHere) as unknown as Node<'vec3'>) : groundColorNode
    irradiance.addAssign(mix(ground, colorNode, skyWeight))
    const mirrored = builder.material ? mirrorsSkyLight.get(builder.material) : undefined
    if (mirrored) {
      // Three's own setup for its reflection, at that share. Its diffuse part is added above and goes nowhere here.
      const context = builder.context as { irradiance: N; lightingModel: LightingModel }, model = context.lightingModel, reflect = model.indirectRadiance
      context.irradiance = { addAssign: () => {} } as unknown as N
      model.indirectRadiance = (radianceAt, b) => reflect.call(model, (direction, roughness) => radianceAt(direction, roughness).mul(mirrored), b)
      try { (HemisphereLightNode.prototype.setup as unknown as (this: unknown, builder: NodeBuilder) => void).call(this, builder) } finally {
        context.irradiance = irradiance; model.indirectRadiance = reflect
      }
    }
    if (!occlusion) return undefined as never
    // The place's share of the sky light, and inside a cave its sky access (#715): both are on the
    // occlusion, which three multiplies into the sky light and the sky reflection alike. three also multiplies
    // a basic material's whole colour by it, so what makes its own light takes the first and not the second:
    // a cave dimmed plasma bolts to about a third (#1138).
    const share = getSharedTerminator(builder, litWorld(builder)).terms.w
    occlusion.mulAssign(isSelfLit(builder.material) ? share : share.mul(caveAccessHere(builder, litWorld(builder))))
    // So is the dim-light rule (#1156), and with it the night's minimum light for what stands on the ground.
    if (followsDimLight(builder.material)) {
      const land = (this as unknown as { light: TerminatorSkyLight | null }).light?.land
      const least = builder.material ? dimMinimumLight(builder.material, land ? landSkylightHere : null, land ? landSunlightHere : null) : null
      if (least) irradiance.addAssign(least)
      occlusion.mulAssign(dimGainHere(builder))
    }
    return undefined as never
  }
}
;(TerminatorSkyLight as unknown as { registerNode(node: unknown): void }).registerNode(TerminatorSkyLightNode)
