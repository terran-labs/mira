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
import { DirectionalLight, DirectionalLightNode, HemisphereLight, HemisphereLightNode, Matrix3, type Matrix4, MeshPhysicalNodeMaterial, MeshStandardNodeMaterial, Node as ThreeNode, Vector3, Vector4, type Node, type NodeBuilder } from 'three/webgpu'
import {
  Fn, If, abs, acos, cameraPosition, cameraViewMatrix, normalize, clamp, cos, dot, float, floor, int, inverseSqrt, max, min, mix, nodeObject, normalView, positionViewDirection, positionWorld, renderGroup, select, sin,
  smoothstep, sqrt, uniform, uniformArray, vec2, vec3, vec4, length,
} from 'three/tsl'
import { MOON_RISE } from './skyMath'
import { AMBIENT_HEIGHTS, AMBIENT_SCALE_MAX, LIGHT_KEYS, NEAR_BAND, SUN_SET_HEIGHT, terminatorLive } from './terminator'
import { landShadeHere, landSkylightHere, landSunlightHere } from '../weather/terrainShade'
import { caveInside, caveMinimumRadiance, caveSkyAccess, caveSkyField, doorstepSkyAt, keyIsSkyU } from '../terrain/caves/skyAccessNodes'
import { CAVE_MIN_EDGE, THRESHOLD_OUTSIDE } from '../terrain/caves/skyAccessParams'
import { dimGainHere, dimMinimumLight, followsDimLight } from './dimLightNodes'
import { isSelfLit } from './selfLit'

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

/** True where a place's direct light is the sun's (terminator.sunLit). */
export const sunLitNode = (h: N): N => softened(h).greaterThan(SUN_SET_HEIGHT)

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

/**
 * A cloud's light at a place in the drawn picture where the sun's height is `h`, given the
 * light the camera's own place has (`sunlight` from `toward`). Off, both come back unchanged.
 * `ambient` multiplies the camera's sky light there. `night` is that place's night, 0 to 1,
 * and means something only with the gate on: a caller selects between it and its own.
 */
export function placeLight(h: N, sunlight: N, toward: N, fullNightMoon?: N): { sunlight: N; toward: N; ambient: N; night: N } {
  const light = Fn(() => {
    const out = vec3(sunlight).toVar()
    If(terminatorOn, () => {
      const hv = h.toVar()
      // Round the camera the layer keeps its own light (the cirrus holds the sunset longest).
      const remote = vec3(lightAt(hv)).toVar()
      // The lookup describes light on the ground. A distant cloud scatters only a
      // fraction of the moonlight, just like the cloud beside the camera.
      if (fullNightMoon !== undefined) {
        const hs = softened(hv).toVar()
        If(hs.lessThanEqual(SUN_SET_HEIGHT), () => {
          remote.mulAssign(mix(float(1), fullNightMoon, float(1).sub(smoothstep(-0.2, 0, hs))))
        })
      }
      out.assign(mix(remote, sunlight, near(hv)))
    })
    return out
  })()
  const dir = Fn(() => {
    const out = vec3(toward).toVar()
    If(terminatorOn, () => {
      const hv = h.toVar()
      If(near(hv).lessThan(0.5), () => {
        out.assign(select(sunLitNode(hv), terminatorU.sun, terminatorU.night))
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
  return { sunlight: light, toward: dir, ambient, night }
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
  constructor(private readonly world: N) { super() }
  override getNodeType(): string { return 'float' }
  override setup(builder: NodeBuilder): ThreeNode {
    // The fog inside a cave scatters only the sky light that reaches it (#715).
    const access = caveAccessHere(builder, this.world)
    const cached = sharedTerminatorByBuilder.get(builder)
    if (cached && cached.world === this.world) return (cached.terms.w as N).mul(access) as ThreeNode
    return (fogScaleAtFn(this.world.xz, terminatorU.frame, terminatorU.sun, terminatorU.ambient, terminatorU.shape) as N).mul(access) as ThreeNode
  }
}

/** What the fog's colour at a flat world position is multiplied by: the place's share of the camera's sky light. */
export function fogScaleAt(world: N): N {
  return nodeObject(new SharedFogScaleNode(world))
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

class CaveThresholdNode extends ThreeNode {
  constructor(private readonly world: N) { super() }
  override getNodeType(): string { return 'float' }
  override setup(builder: NodeBuilder): ThreeNode {
    caveAccessHere(builder, this.world)
    const cached = accessByBuilder.get(builder)
    return (cached?.threshold ?? float(-THRESHOLD_OUTSIDE)) as ThreeNode
  }
}
/**
 * Signed metres to the nearest cave threshold at a point (#817, skyAccessNodes.ts caveSkyField):
 * negative outside, positive inside, the same number in the terrain's ground and the cave's rock, so
 * the two can cross-fade across a mouth and agree at every point. It rides the sky light's own
 * lookup: no texture read of its own. Only a material that sets `userData.caveThreshold` gets it;
 * any other reads fully outside. First use it at the top level of a shader function, never under a
 * condition (the shared value is assigned where it is first built).
 */
export function caveThresholdAt(world: N): N {
  return nodeObject(new CaveThresholdNode(world))
}

class CaveOwnRockNode extends ThreeNode {
  constructor(private readonly world: N) { super() }
  override getNodeType(): string { return 'float' }
  override setup(builder: NodeBuilder): ThreeNode {
    caveAccessHere(builder, this.world)
    return (accessByBuilder.get(builder)?.own ?? float(0)) as ThreeNode
  }
}
/** 1 near a cave cut from its hill's own rock (#819), else 0; from the same lookup as `caveThresholdAt`, on the same terms. */
export function caveOwnRockAt(world: N): N {
  return nodeObject(new CaveOwnRockNode(world))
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
const accessByBuilder = new WeakMap<NodeBuilder, { world: N; access: N; threshold: N | null; own: N | null }>()
function caveAccessHere(builder: NodeBuilder, world: N): N {
  const cached = accessByBuilder.get(builder)
  if (cached && cached.world === world) return cached.access
  // The two materials that meet at a cave mouth also take the signed distance to its threshold (#817),
  // from the same texture read. Every other lit shader keeps the access alone, unchanged.
  const wantsThreshold = (builder.material as { userData?: { caveThreshold?: boolean } } | null)?.userData?.caveThreshold === true
  if (wantsThreshold) {
    const field = (caveSkyField(world) as N).toVar()
    const access = field.x as N, threshold = field.y as N, own = field.z as N
    accessByBuilder.set(builder, { world, access, threshold, own })
    return access
  }
  const access = (caveSkyAccess(world) as N).toVar()
  accessByBuilder.set(builder, { world, access, threshold: null, own: null })
  return access
}

/** A world light's colour under the dim-light rule (#1156, dimLight.ts); unchanged by day and on vehicles, water and glass. */
const inDimLight = (builder: NodeBuilder, light: N): N => followsDimLight(builder.material) ? light.mul(dimGainHere(builder)) : light

/**
 * The sun or the moon as one directional light whose colour and direction are each place's
 * own. With the gate off it is three's DirectionalLight, value for value.
 *
 * Each term is a shader function of its own that returns three's value unless the gate is on.
 * Variables shared between the two lights and assigned under a condition in the lights' own
 * stack did not reach the lighting model (the assignment was dropped), so nothing is shared.
 */
export class TerminatorSunLight extends DirectionalLight {}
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
    const self = this as unknown as { colorNode: N; baseColorNode: N | null; shadowColorNode: N | null; shadowNode: N | null }
    // The plain colour, and the shadow three multiplied into it (or none).
    const plain = self.baseColorNode ?? self.colorNode
    const shadowed = self.colorNode !== plain
    if (!builder || (shadowed && self.shadowNode === null)) {
      // The night's starlight key is sky light: caves darken it with depth (#715). The sun is untouched.
      const keyed = builder ? base.lightColor.mul(mix(float(1), caveAccessHere(builder, litWorld(builder)), keyIsSkyU)) : base.lightColor
      return { lightDirection: this.viewDirNode, lightColor: builder ? inDimLight(builder, keyed) : keyed }
    }
    // #640: a render context with its own shadow lookup (the contact-shadow pass at Cinematic and
    // Ultra) used to make this light fall back to three's single sun. Its lookup is composed with the
    // per-place colour instead (below), as three composes it with the plain one.
    const ctxShadow = shadowed && self.colorNode !== self.shadowColorNode
      ? (builder.context as { getShadow?: (light: unknown, builder: NodeBuilder) => N }).getShadow
      : undefined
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
    const access = caveAccessHere(builder, world)
    // The hill over a spring's cave casts nothing into the sun's shadow maps: the land's own shade keeps the sun
    // out, and a phone at Medium draws none, so the sun came through the hill and lit the foot of the cave's
    // back wall (#819). The sun fades over the way in at every level.
    const cave = accessByBuilder.get(builder)
    const roof = cave?.own && cave.threshold ? float(1).sub(cave.own.mul(smoothstep(0.5, 8, cave.threshold))) : null
    const colour = Fn(() => {
      const out = vec3(plain).toVar()
      If(terminatorOn, () => { out.assign(lightFromSoftNear(terms.z, terms.y)) })
      // The night's starlight key is sky light: caves darken it with depth (#715). The sun keeps its shadows.
      const lit = out.mul(mix(float(1), access, keyIsSkyU))
      return roof ? lit.mul(roof) : lit
    })()
    const dirVar = direction.toVar()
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
        || mat?.setupLightingModel === MeshPhysicalNodeMaterial.prototype.setupLightingModel)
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
          If(needsLight, () => {
            out.assign(ctxShadow ? ctxShadow({ light: (this as unknown as { light: unknown }).light, shadowColorNode: colour.mul(self.shadowNode) }, builder) : colour.mul(self.shadowNode))
          })
          return out
        })()
      : (shadowed ? (ctxShadow ? ctxShadow({ light: (this as unknown as { light: unknown }).light, shadowColorNode: colour.mul(self.shadowNode) }, builder) : colour.mul(self.shadowNode)) : colour)
    return { lightDirection: dirVar, lightColor: inDimLight(builder, lightColor) }
  }
}
;(TerminatorSunLight as unknown as { registerNode(node: unknown): void }).registerNode(TerminatorSunLightNode)

/**
 * The sky's light, dimmed to each place's own share of it. The share goes onto the lighting
 * context's occlusion, which three multiplies into every indirect term when the lights are
 * summed: this light, and the sky's reflection with it, so a sea in the planet's night does not
 * mirror the camera's day. With the gate off the share is 1 and it is three's HemisphereLight.
 */
export class TerminatorSkyLight extends HemisphereLight {
  /** Whether hills shade this light (Environment.ts multiplies its colour by landSkylightHere). */
  land = false
}
/** Hue of the light under a cave's roof, which has come off its stone. */
export const CAVE_LIGHT_HUE = [1.04, 1, 0.94] as const
/** What ground in a hill's shadow sends back up of the sky light it still gets: its mean albedo. */
const SHADED_GROUND = 0.28
/** The share of its sky light a cave keeps when looked into from the open, 34 m off and more. */
const CAVE_FROM_AFAR = 0.1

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
    // Going in at a doorway of the hill's own rock (#819), light has come off stone and not straight from
    // the sky or the open country: it keeps its strength and eases to the hue of light off stone. It eases
    // over the whole way in, since a tall brow looks at the sky for metres past its door. On the hill, nothing.
    const self = this as unknown as { colorNode: N; groundColorNode: N }, plain = self.colorNode, country = self.groundColorNode
    const land = Boolean((this as unknown as { light: TerminatorSkyLight | null }).light?.land)
    let sky = plain
    // The share of the sky's light a hill's shade leaves here, or null: what the night's minimum is measured from.
    let skyShare: N | null = land ? landSkylightHere : null
    // What makes its own light takes nothing from a cave, so it does not look one up (#1138).
    const selfLit = isSelfLit(builder.material)
    if (!selfLit) caveAccessHere(builder, litWorld(builder))
    const cave = selfLit ? undefined : accessByBuilder.get(builder)
    let unlit: N | null = null
    if (cave?.own && cave.threshold) {
      // Eyes used to the day see little past a cave's door, and get used to its dark as they come up to it. A
      // cave in its hill's shadow was lighter within than its own brow, and read as a stain on the hill. The
      // cave's own rock takes it too: left out, the back wall stood as a pale smooth lens in the dark.
      const eye = cameraPosition.sub(litWorld(builder))
      const eye2 = eye.dot(eye).toVar()
      unlit = mix(1, CAVE_FROM_AFAR, cave.own.mul(smoothstep(1, 8, cave.threshold)).mul(smoothstep(12 * 12, 34 * 34, eye2)))
      // A hill's shade takes a share of the sky's light as well, which draws a mountain's shadow at sunset.
      // Standing in that shade before a cave, the eye is used to it: the rock round the door was near black
      // under a bright blue sky. It is given back near the door and near the eye alone, so from down the
      // hill the shade is one shade and no pale ring stands round the mouth.
      if (land) {
        const given = mix(float(1), float(1).div((landSkylightHere as N).max(0.2)), doorstepSkyAt(cave.own, cave.threshold, eye2)).toVar()
        sky = plain.mul(given)
        skyShare = landSkylightHere.mul(given)
        self.colorNode = sky
      }
    }
    if (cave?.own && cave.threshold && !(builder.material as { userData?: { caveRock?: boolean } }).userData?.caveRock) {
      const deep = cave.own.mul(smoothstep(3, 12, cave.threshold)).mul(0.9)
      // The light from below is sunlit country's, green as its meadows. Before a cave the ground is stone, earth
      // and water, so a brow leaning out over it takes the hue of light off stone: under the meadow's it was a
      // teal stain on granite. Before a mouth in its hill's shadow the ground has no sun to send back either,
      // and returns its share of the sky instead: a pale ring stood round every shaded cave. A hill's face
      // looks up and hardly sees either, so this comes in over the last metres before the door.
      const sunlit: N | null = land ? landSunlightHere : null
      const stony = (light: N): N => vec3(CAVE_LIGHT_HUE[0], CAVE_LIGHT_HUE[1], CAVE_LIGHT_HUE[2]).mul(light.dot(vec3(0.2126, 0.7152, 0.0722)))
      const before = cave.own.mul(smoothstep(-THRESHOLD_OUTSIDE, -4, cave.threshold))
      const below = mix(country, sunlit ? mix(sky.mul(SHADED_GROUND), stony(country), sunlit) : stony(country), before)
      const offStone = (light: N): N => mix(light, stony(light), deep)
      self.colorNode = offStone(sky)
      self.groundColorNode = offStone(below)
    }
    ;(HemisphereLightNode.prototype.setup as unknown as (this: unknown, builder: NodeBuilder) => void).call(this, builder)
    self.colorNode = plain
    self.groundColorNode = country
    const { ambientOcclusion: occlusion, irradiance } = builder.context as { ambientOcclusion?: N; irradiance?: N }
    if (!occlusion) return undefined as never
    // The place's share of the sky light, and inside a cave its sky access (#715): both are on the
    // occlusion, which three multiplies into the sky light and the sky reflection alike. three also multiplies
    // a basic material's whole colour by it, so what makes its own light takes the first and not the second:
    // a cave dimmed plasma bolts to about a third (#1138). Nor does it take what a cave loses to eyes outside it.
    const share = getSharedTerminator(builder, litWorld(builder)).terms.w
    if (selfLit) occlusion.mulAssign(share)
    else {
      const within = caveAccessHere(builder, litWorld(builder))
      occlusion.mulAssign(share.mul(unlit ? within.mul(unlit) : within))
    }
    // So is the dim-light rule (#1156), and with it the night's minimum light for what stands on the ground.
    if (followsDimLight(builder.material)) {
      const least = irradiance ? dimMinimumLight(builder.material, skyShare) : null
      if (least) irradiance.addAssign(least)
      occlusion.mulAssign(dimGainHere(builder))
    }
    return undefined as never
  }
}
;(TerminatorSkyLight as unknown as { registerNode(node: unknown): void }).registerNode(TerminatorSkyLightNode)
