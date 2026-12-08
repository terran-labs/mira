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
import { DirectionalLight, DirectionalLightNode, HemisphereLight, HemisphereLightNode, Matrix3, Vector3, Vector4, type Node, type NodeBuilder } from 'three/webgpu'
import {
  Fn, If, abs, cameraViewMatrix, clamp, cos, dot, float, floor, int, inverseSqrt, max, min, mix, positionWorld, renderGroup, select, sin,
  sqrt, uniform, uniformArray, vec3, vec4,
} from 'three/tsl'
import { MOON_RISE } from './skyMath'
import { AMBIENT_HEIGHTS, AMBIENT_SCALE_MAX, LIGHT_KEYS, NEAR_BAND, SUN_SET_HEIGHT, terminatorLive } from './terminator'

type N = any // TSL node

const hermite = (x: N, e0: number, invSpan: number): Node<'float'> => {
  const t = clamp(e0 === 0 ? x.mul(invSpan) : x.sub(e0).mul(invSpan), 0, 1).toVar()
  return t.mul(t).mul(float(3).sub(t.mul(2)))
}
const invHermite = (x: N, e1: number, invSpan: number): Node<'float'> =>
  float(1).sub(hermite(x, e1, invSpan))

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

/** terminator.softenedHeight: skip Hermite and mix for |h| <= 0.2 and |h| >= 0.5. */
const softenedFn = Fn(([hv, invSoft]: [N, N]) => {
  const out = float(hv).toVar()
  const ah = abs(hv).toVar()
  If(ah.lessThan(0.5), () => {
    If(ah.lessThanEqual(0.2), () => { out.assign(hv.mul(invSoft)) })
      .Else(() => { out.assign(hv.mul(mix(invSoft as N, float(1) as N, hermite(ah, 0.2, 1 / 0.3) as N))) })
  })
  return out
}, { hv: 'float', invSoft: 'float', return: 'float' })
const softened = (h: N): N => softenedFn(h, terminatorU.shape.x)

/** terminator.nearWeight against the camera's own sun height: skip Hermite beyond NEAR_BAND. */
const nearFn = Fn(([hv, camSunY]: [N, N]) => {
  const out = float(0).toVar()
  const dh = abs(hv.sub(camSunY)).toVar()
  If(dh.lessThan(NEAR_BAND), () => { out.assign(invHermite(dh, 0, 1 / NEAR_BAND)) })
  return out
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

/** terminator.directLightAt as nodes: the direct light where the sun's height is `h`. */
export function lightAt(h: N): N {
  return Fn(([height]: [N]) => {
    const hs = softened(height).toVar()
    const out = vec3(0).toVar()
    If(hs.greaterThan(SUN_SET_HEIGHT), () => {
      const p = sqrt(clamp(hs.sub(SUN_SET_HEIGHT).mul(1 / (1 - SUN_SET_HEIGHT)), 0, 1)).mul(LIGHT_KEYS - 1).toVar()
      const i = min(floor(p), LIGHT_KEYS - 2).toVar()
      const idx = int(i).toVar()
      out.assign(mix(sunKeys.element(idx), sunKeys.element(idx.add(1)), p.sub(i)))
    }).Else(() => {
      If(hs.lessThan(MOON_RISE), () => {
        If(hs.lessThanEqual(-0.2), () => { out.assign(terminatorU.nightLight) })
          .Else(() => { out.assign(terminatorU.nightLight.mul(invHermite(hs, -0.2, 1 / (MOON_RISE + 0.2)))) })
      })
    })
    return mix(out, terminatorU.camLight, near(height))
  })(h)
}

const ambientScaleFn = Fn(([height, k, invSoft, camSunY]: [N, N, N, N]) => {
  const hs = softenedFn(height, invSoft).toVar()
  const lum = float(0).toVar()
  If(hs.lessThan(AMBIENT_HEIGHTS[1]), () => {
    If(hs.lessThanEqual(-0.2), () => { lum.assign(k.x) })
      .Else(() => { lum.assign(mix(k.x, k.y, hermite(hs, -0.2, 1 / (AMBIENT_HEIGHTS[1] + 0.2)))) })
  }).Else(() => {
    If(hs.greaterThanEqual(0.45), () => { lum.assign(k.z) })
      .Else(() => { lum.assign(mix(k.y, k.z, hermite(hs, AMBIENT_HEIGHTS[1], 1 / (0.45 - AMBIENT_HEIGHTS[1])))) })
  })
  return mix(clamp(lum.mul(k.w), 0, AMBIENT_SCALE_MAX), float(1), nearFn(height, camSunY))
}, { height: 'float', k: 'vec4', invSoft: 'float', camSunY: 'float', return: 'float' })

/** terminator.ambientScaleAt as nodes: what the camera's sky light is multiplied by where the sun's height is `h`. */
export function ambientScaleAt(h: N): N {
  return ambientScaleFn(h, terminatorU.ambient, terminatorU.shape.x, terminatorU.shape.y)
}

/** terminator.nightAt as nodes: skip Hermite across full day (hs >= 0) and full night (hs <= -0.2). */
export const nightAtNode = (h: N): N => Fn(([hv]: [N]) => {
  const out = float(0).toVar()
  const hs = softened(hv).toVar()
  If(hs.lessThan(0), () => {
    If(hs.lessThanEqual(-0.2), () => { out.assign(1) })
      .Else(() => { out.assign(invHermite(hs, -0.2, 5)) })
  })
  return out
})(h)

/** True where a place's direct light is the sun's (terminator.sunLit). */
export const sunLitNode = (h: N): N => softened(h).greaterThan(SUN_SET_HEIGHT)

/**
 * The sun's height over a point of the drawn picture (the sky, a cloud shell): `up` is the unit
 * vector from the planet's centre to the point.
 */
export const drawnSunHeight = (up: N): N => clamp(dot(up, terminatorU.sun), -1, 1)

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
          remote.mulAssign(mix(float(1), fullNightMoon, invHermite(hs, -0.2, 5)))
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

/**
 * How much of the day a flat world position has, 0 to 1, for a material's own day and night
 * (the terrain's night glow, the sea's sun path): `cameraValue` round the camera and with the
 * gate off, the place's own beyond.
 */
export function daylightAt(world: N, cameraValue: N): N {
  return Fn(() => {
    const out = float(cameraValue).toVar()
    If(terminatorOn, () => {
      const h = heightIn(flatFrame(world), terminatorU.sun).toVar()
      out.assign(mix(clamp(softened(h).mul(5), 0, 1), cameraValue, near(h)))
    })
    return out
  })()
}

/** What the fog's colour at a flat world position is multiplied by: the place's share of the camera's sky light. */
export function fogScaleAt(world: N): N {
  return Fn(() => {
    const out = float(1).toVar()
    If(terminatorOn, () => { out.assign(ambientScaleAt(heightIn(flatFrame(world), terminatorU.sun))) })
    return out
  })()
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
      const a2 = dot(delta, delta).mul(invR.mul(invR)).toVar()
      If(a2.greaterThan(0.04), () => {
        If(a2.lessThan(0.2), () => {
          out.assign(invHermite(a2, 0.04, 1 / 0.16))
        }).Else(() => {
          out.assign(0)
        })
      })
    })
    return out
  })()
}

/** The flat world position of the fragment being lit. */
const litWorld = (builder: NodeBuilder): N => ((builder.context as { positionWorld?: N }).positionWorld ?? positionWorld) as N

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
  override setupDirect(builder?: NodeBuilder) {
    const base = (DirectionalLightNode.prototype.setupDirect as unknown as (this: unknown) => unknown).call(this) as { lightDirection: N; lightColor: N }
    const self = this as unknown as { colorNode: N; baseColorNode: N | null; shadowColorNode: N | null; shadowNode: N | null }
    // The plain colour, and the shadow three multiplied into it (or none).
    const plain = self.baseColorNode ?? self.colorNode
    const shadowed = self.colorNode !== plain
    // A caller with its own shadow lookup (context.getShadow returning another node) keeps three's light as it stands.
    if (!builder || (shadowed && (self.colorNode !== self.shadowColorNode || self.shadowNode === null))) return base
    const world = litWorld(builder)
    const direction = Fn(() => {
      const out = vec3(base.lightDirection).toVar()
      If(terminatorOn, () => {
        const frame = flatFrame(world).toVar()
        const h = heightIn(frame, terminatorU.sun).toVar()
        // Round the camera the colour is the camera's own light (lightAt mixes it in by `near`), so the
        // direction is the camera's too. Choosing sun or night by this place's softened height there set
        // the camera's moonlight along the sun's direction for a band of the dusk, then turned it in one
        // step (#415). Far round the planet each place keeps its own, as the clouds' placeLight does.
        If(near(h).lessThan(0.5), () => {
          const toward = select(sunLitNode(h), terminatorU.sun, terminatorU.night)
          // directionIn rotates a unit vector and cameraViewMatrix is orthonormal: skip transformDirection's normalize().
          out.assign((cameraViewMatrix as N).mul(vec4(directionIn(frame, toward), 0)).xyz)
        })
      })
      return out
    })()
    const colour = Fn(() => {
      const out = vec3(plain).toVar()
      If(terminatorOn, () => { out.assign(lightAt(heightIn(flatFrame(world), terminatorU.sun))) })
      return out
    })()
    return { lightDirection: direction, lightColor: shadowed ? colour.mul(self.shadowNode) : colour }
  }
}
;(TerminatorSunLight as unknown as { registerNode(node: unknown): void }).registerNode(TerminatorSunLightNode)

/**
 * The sky's light, dimmed to each place's own share of it. The share goes onto the lighting
 * context's occlusion, which three multiplies into every indirect term when the lights are
 * summed: this light, and the sky's reflection with it, so a sea in the planet's night does not
 * mirror the camera's day. With the gate off the share is 1 and it is three's HemisphereLight.
 */
export class TerminatorSkyLight extends HemisphereLight {}
class TerminatorSkyLightNode extends HemisphereLightNode {
  static get type() { return 'TerminatorSkyLightNode' }
  override setup(builder: NodeBuilder) {
    ;(HemisphereLightNode.prototype.setup as unknown as (this: unknown, builder: NodeBuilder) => void).call(this, builder)
    const occlusion = (builder.context as { ambientOcclusion?: N }).ambientOcclusion
    if (occlusion) occlusion.mulAssign(fogScaleAt(litWorld(builder)))
    return undefined as never
  }
}
;(TerminatorSkyLight as unknown as { registerNode(node: unknown): void }).registerNode(TerminatorSkyLightNode)
