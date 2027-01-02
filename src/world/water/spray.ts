import * as T from 'three/webgpu'
import { attribute, cameraPosition, cos, cross, dot, float, Fn, If, inverseSqrt, max, mix, normalize, positionWorld, renderGroup, select, sin, smoothstep, uniform, uv, vec2, vec3, vec4 } from 'three/tsl'
import { fastFractalNoise3 as mx_fractal_noise_float } from '../../core/shaderF16'
import { createSoftDepthTexture, softParticleDepthFactor } from '../../fx/softDepth'
import { caveSkyAccess } from '../terrain/caves/skyAccessNodes'
import { defineParam, params, waterMeniscus, waterSplashSheets, worldGravity } from '../../../shared/params'
import { paletteFor } from '../terrain/palettes'
import { graphicsLevel, resolvedQualityProfile } from '../../core/quality'
import { applyCurve } from '../curve'
import { waterWakeLook, type Ripples } from './ripples'
import { surfaceOffsetNode } from './sideOfSurface'
import { registerAcrossWater, unregisterAcrossWater } from './acrossSurface'
import { SpraySim, sizeScale, sprayCapacity, type SprayWater, type WakeShape } from './spraySim'
export const waterSpray=defineParam<boolean>({id:'water.spray',label:'Spray and wakes',group:'Water',scope:'client',default:true})
export const waterSprayScale=defineParam({id:'water.sprayScale',label:'Spray size',group:'Water',scope:'client',default:1,min:.25,max:3,step:.05})
/** How strongly soft wakes and skip rings show: 0 none, 1 as tuned, 2 twice as dense. */
export const waterWakeStrength=defineParam({id:'water.wakeStrength',label:'Wake strength',group:'Water',scope:'client',default:1,min:0,max:2,step:.05})
/** Width of soft wakes and skip rings, as a multiple of what touches the water. */
/** A broad, low swell of disturbed water beside a hull. Off: beside-hull wakes read as drawn lines. */
export const waterBowSwell=defineParam<boolean>({id:'water.bowSwell',label:'Bow swell beside hulls',group:'Water',scope:'client',default:false})
export const waterWakeWidth=defineParam({id:'water.wakeWidth',label:'Wake width',group:'Water',scope:'client',default:1,min:.3,max:3,step:.05})
/**
 * The foam trail drawn behind a moving craft (spraySim.ts trailStrength). Off by default since
 * 30 November 2026: the owner on v26.11.3004, "These hard-edged wake textures left by vehicles
 * look absolutely terrible ... rely better on our 3D simulated ripple system". The ripple field
 * carries the wake (water.rippleVehicle); this brings the drawn strip back, at this strength.
 * Entry rings and droplets are not affected.
 */
export const waterWakeFoam=defineParam({id:'water.wakeFoam',label:'Wake foam trail (drawn strip)',group:'Water',scope:'client',default:0,min:0,max:1,step:.05})
/** The foam trail behind a moving craft (spraySim.ts foamWidth, foamLife): width and how long it lasts, as multiples of the trail before 25 November 2026. Rings are water.wakeWidth's. */
export const waterWakeFoamWidth=defineParam({id:'water.wakeFoamWidth',label:'Wake foam width',group:'Water',scope:'client',default:2,min:.5,max:4,step:.05})
export const waterWakeFoamLife=defineParam({id:'water.wakeFoamLife',label:'Wake foam persistence',group:'Water',scope:'client',default:2,min:.5,max:4,step:.05})
/**
 * Each source's push on the ripple field (ripples.ts), 1 as tuned on 30 November 2026, several
 * times the waves before (owner, v26.11.3004: "significantly more dramatic ... adjustable so that
 * I can fine-tune my ideal amount"). Vehicles: a hull's wake, its entry and exit, a cushion or a
 * downwash. Zorbs: the ball's skips, roll and breach. Effects: gear (Plasma Tag, Thunder) splashing on the water.
 * water.rippleGain scales them all. Visual only: physics never feels the field.
 */
export const waterRippleVehicle=defineParam({id:'water.rippleVehicle',label:'Ripples: vehicles',group:'Water',scope:'client',default:1,min:0,max:4,step:.05})
export const waterRippleZorb=defineParam({id:'water.rippleZorb',label:'Ripples: Zorb balls',group:'Water',scope:'client',default:1,min:0,max:4,step:.05})
export const waterRippleEffects=defineParam({id:'water.rippleEffects',label:'Ripples: gear splashes (plasma, Thunder)',group:'Water',scope:'client',default:1,min:0,max:4,step:.05})
/** Radius (m) of the patch a moving hull pushes into the ripple field at its bow and stern. */
export const waterWakeRippleWidth=defineParam({id:'water.wakeRippleWidth',label:'Ripples: wake width (m)',group:'Water',scope:'client',default:1.6,min:.5,max:6,step:.1})
/** A vehicle leaving the water going up (spraySim.ts exitSplash): its size, the Zorb breach's factor on it, and how much each metre it was under adds. */
export const waterSplashExit=defineParam({id:'water.splash.exit',label:'Exit splash size',group:'Water',scope:'client',default:1,min:0,max:3,step:.05})
export const waterSplashZorbBreach=defineParam({id:'water.splash.zorbBreach',label:'Zorb breach size',group:'Water',scope:'client',default:1,min:0,max:3,step:.05})
/** How deep (m) a Zorb's top must have gone for its breach to be full size: shallower is smaller. */
export const waterSplashZorbBreachDepth=defineParam({id:'water.splash.zorbBreachDepth',label:'Zorb breach full-size depth (m)',group:'Water',scope:'client',default:8,min:1,max:30,step:.5})
/** Size of the splash and ripple each buggy tyre leaves where it skips off the water (issue 78); 0 for none. */
export const waterSplashWheel=defineParam({id:'water.splash.wheel',label:'Tyre skip splash size',group:'Water',scope:'client',default:.65,min:0,max:3,step:.05})
/** Water flung off each powered buggy tyre in the water (wallowing and paddling): droplets per second at full churn, 0 for none. */
export const waterTyreSpray=defineParam({id:'water.tyreSpray',label:'Tyre spray amount (drops/s per tyre)',group:'Water',scope:'client',default:36,min:0,max:200,step:1})
/** Size of the drops flung off the tyres. */
export const waterTyreSpraySize=defineParam({id:'water.tyreSpraySize',label:'Tyre spray drop size',group:'Water',scope:'client',default:.75,min:.25,max:3,step:.05})
export const waterSplashDepthGain=defineParam({id:'water.splash.depthGain',label:'Exit splash gain per metre deep',group:'Water',scope:'client',default:.08,min:0,max:.3,step:.01})
/**
 * Procedural large water splash visual style (#520): eliminates the isotropic snowflake/starburst
 * artifact on large splash wisps and big droplets. Live uniform (no shader rebuild):
 *   0 = legacy isotropic wisp (production default until owner selects a look)
 *   1 = organic droplet clusters & ballistic spray ligaments (beta default)
 *   2 = layered breaking foam curtains (domain-warped soft sheets)
 *   3 = directional liquid sheet arcs & torn ribbons
 */
export const waterSplashLook=defineParam<number>({id:'water.splashLook',label:'Splash visual style: 0 legacy, 1 droplet clusters, 2 breaking foam curtains, 3 directional sheet arcs (preview)',group:'Water',scope:'client',default:1,min:0,max:3,step:1})
export const WATER_SPLASH_LOOK_NAMES = {
  0: 'Legacy isotropic',
  1: 'Organic droplet clusters',
  2: 'Breaking foam curtains',
  3: 'Directional sheet arcs',
} as const

// TSL nodes are dynamically typed; sprites.ts uses the same alias.
type N = any // eslint-disable-line @typescript-eslint/no-explicit-any

const hermite = (x: N, lo: N, invSpan: number): N => {
  if (typeof lo === 'number' && invSpan > 0) return smoothstep(lo, lo + 1 / invSpan, x)
  const shifted = lo === 0 ? x : x.sub(lo)
  return smoothstep(0, 1, invSpan === 1 ? shifted : shifted.mul(invSpan))
}
const invHermite = (x: N, lo: N, invSpan: number): N => float(1).sub(hermite(x, lo, invSpan))

/**
 * The light white water sends back: what a white diffuse surface would, lit by the scene's own
 * sun (or moon) and sky. Spray is unlit geometry, so it is given the scene's actual radiance
 * rather than a fixed white: in daylight it is as bright as sunlit sand, the brightest thing
 * about, never a grey smudge against a pale sky; at night it takes the moon and sky as the
 * ground does. Light colours carry their intensity (Environment.ts sets intensity 1, and the
 * hemisphere colour already includes pi), so a Lambert surface at about 40 degrees to the sun
 * returns sun * 0.75 / pi plus most of the sky and a little of the ground. One render-group
 * uniform.
 */
const INV_PI = 1 / Math.PI
const SPRAY_SUN_SCALE = 0.75 / Math.PI

function sprayLight(): N {
  let sun: T.DirectionalLight | null = null, hemi: T.HemisphereLight | null = null, search = 0
  let lastFrameId = -1
  let lastScene: T.Scene | null = null
  const colour = new T.Color()
  return uniform(new T.Color(1, 1, 1)).setGroup(renderGroup).onRenderUpdate(frame => {
    const scene = frame.scene as T.Scene
    const fid = frame.frameId ?? -1
    if (scene === lastScene && fid >= 0 && fid === lastFrameId) return colour
    lastScene = scene
    lastFrameId = fid
    if ((!sun || sun.parent === null || !hemi || hemi.parent === null) && search-- <= 0) {
      sun = null; hemi = null; search = 120
      scene.traverse(o => {
        if (!sun && (o as T.DirectionalLight).isDirectionalLight) sun = o as T.DirectionalLight
        if (!hemi && (o as T.HemisphereLight).isHemisphereLight) hemi = o as T.HemisphereLight
      })
    }
    // Without the scene's lights (a lab, a test), plain white.
    if (!sun && !hemi) return colour.setRGB(1, 1, 1)
    colour.setRGB(0, 0, 0)
    const s = sun as T.DirectionalLight | null, h = hemi as T.HemisphereLight | null
    if (s) {
      const sk = s.intensity * SPRAY_SUN_SCALE
      colour.r += s.color.r * sk; colour.g += s.color.g * sk; colour.b += s.color.b * sk
    }
    if (h) {
      const k = h.intensity * INV_PI
      colour.r += (h.color.r * .8 + h.groundColor.r * .2) * k
      colour.g += (h.color.g * .8 + h.groundColor.g * .2) * k
      colour.b += (h.color.b * .8 + h.groundColor.b * .2) * k
    }
    return colour
  })
}

/**
 * The planet's shallow-water colour, linear, so spray carries the sea's own tint: blue-green on
 * the alpine world, violet on the ice moon. Read from the terrain look each render.
 */
function waterTint(): N {
  const colour = new T.Color()
  let look = -1
  let lookParam = params.get('terrain.look')
  return uniform(new T.Color(.2, .6, .7)).setGroup(renderGroup).onRenderUpdate(() => {
    if (!lookParam) lookParam = params.get('terrain.look')
    const now = Number(lookParam?.value ?? 0)
    if (now !== look) { look = now; colour.set(paletteFor(now).seaShallow) }
    return colour
  })
}

/** Instanced quad with dynamic vec4 attributes; capacity fixed, count set each frame. */
function batch(capacity: number, names: string[]) {
  const plane = new T.PlaneGeometry(1, 1), g = new T.InstancedBufferGeometry().copy(plane as unknown as T.InstancedBufferGeometry); plane.dispose()
  const attributes = names.map(name => { const a = new T.InstancedBufferAttribute(new Float32Array(capacity * 4), 4).setUsage(T.StreamDrawUsage); g.setAttribute(name, a); return a })
  g.instanceCount = 0
  return { g, attributes }
}

/**
 * Droplets and mist. Each droplet is a quad in world space, its long axis along the velocity
 * as seen from the camera (so a fast drop reads as a short streak) and its short axis facing
 * the camera. Mist uses the same quad unstretched, larger and much softer.
 */
function dropletMaterial(light: N, tint: N, lava = false, octaves = 2) {
  const rimGain = !lava && resolvedQualityProfile() === 'desktop'
    ? uniform(0).setGroup(renderGroup).onRenderUpdate(() => waterMeniscus.value)
    : null
  const isLava = uniform(lava ? 1 : 0).setGroup(renderGroup)
  const lavaOn = isLava.greaterThan(0.5)
  const splashLook = uniform(0).setGroup(renderGroup).onRenderUpdate(() => Math.max(0, Math.min(3, Math.round(waterSplashLook.value))))
  const a = attribute('sprayA', 'vec4'), b = attribute('sprayB', 'vec4'), c = attribute('sprayC', 'vec4')
  const centre = a.xyz, size = a.w, velocity = b.xyz
  const seed = c.x, ageFrac = c.y, kind = c.z, stretch = c.w
  const mist = kind.greaterThan(.5).and(kind.lessThan(1.5)), wisp = kind.greaterThan(1.5).and(kind.lessThan(2.5))
  const footMist = mist.and(stretch.greaterThan(.5))
  const foot = kind.greaterThan(2.5), sheet = kind.greaterThan(3.5)
  const toCamera = cameraPosition.sub(centre).toVar()
  const toCamSq = max(dot(toCamera, toCamera), 1e-8).toVar(), invDist = inverseSqrt(toCamSq).toVar()
  const distance = toCamSq.mul(invDist).toVar(), view = toCamera.mul(invDist).toVar()
  const minDist = select(foot.or(footMist), float(.55), select(mist, float(4), select(wisp, float(3), float(1.5))))
  const rawVertAlpha = select(mist, b.w.sub(2), select(wisp, b.w.sub(4), b.w))
  const activeVert = distance.greaterThan(minDist).and(rawVertAlpha.greaterThan(0.001)).toVar()
  const q = uv().mul(2).sub(1).toVar()
  // Collapse camera-clipped and faded quads to a zero-area
  // point in the vertex stage so close-up splashes skip basis cross/normalize/cos/sin and rasterize zero pixels.
  const vertPosHalf = Fn(() => {
    const out = vec4(centre, float(0)).toVar()
    If(activeVert, () => {
      // The torn sheet carries the footfall at a distance. Let its fine streaks disappear.
      const radius = select(foot, size, size.max(distance.mul(.0014))).toVar()
      const across = velocity.sub(view.mul(dot(velocity, view))).toVar()
      const speedSq = dot(across, across).toVar()
      const invSpeed = inverseSqrt(max(speedSq, 1e-8)).toVar(), speed = speedSq.mul(invSpeed)
      const axis = select(speedSq.greaterThan(.0025), across.mul(invSpeed), normalize(cross(view, vec3(1, 0, 0)).add(vec3(0, 1e-4, 0)))).toVar()
      const side = cross(axis, view)
      // Proportional motion blur so drops read as crisp spray beads and droplets, never glass needles.
      // Organic splash styles (water.splashLook >= 1) stretch wisps slightly further along motion.
      const wispMaxHalf = select(splashLook.greaterThan(0.5), radius.mul(2.25), radius.mul(1.85))
      const maxHalf = select(wisp, wispMaxHalf, radius.mul(2.4))
      const blur = radius.add(speed.mul(.0042).mul(stretch)).min(maxHalf)
      const half = select(foot, radius.mul(stretch), select(mist, radius, blur)).toVar()
      out.assign(vec4(centre.add(side.mul(q.x.mul(radius))).add(axis.mul(q.y.mul(half).sub(half.sub(radius)))), half))
      If(sheet, () => {
        // The two sheets face across the throw in world space. Their roots stay together
        // on the water as the lips separate. Here velocity is the span from root to lip.
        const tangent = normalize(vec3(velocity.z, 0, velocity.x.negate()))
        const root = centre.sub(velocity)
        out.xyz.assign(root.add(velocity.mul(uv().y)).add(tangent.mul(q.x.mul(size))))
      })
    })
    return out
  })().toVar()
  const m = new T.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: T.DoubleSide, forceSinglePass: true })
  m.positionNode = vertPosHalf.xyz
  // Pack cover, distance, and rotated UV into one vec4 varying (dropping unused radius/half)
  // and affine shape/ahead/invLen into a second vec4 varying.
  const vGeomRQ = Fn(() => {
    const out = vec4(0, distance, 0, 0).toVar()
    If(activeVert, () => {
      const radius = size.max(distance.mul(.0014))
      const cover = size.div(radius.max(1e-4))
      const ang = seed.mul(6.2831853).toVar(), ca = cos(ang), sa = sin(ang)
      out.assign(vec4(cover, distance, q.x.mul(ca).sub(q.y.mul(sa)), q.x.mul(sa).add(q.y.mul(ca))))
    })
    return out
  })().toVarying('vSprayGeomRQ')
  const vCover = vGeomRQ.x, vDist = vGeomRQ.y, vRQ = vGeomRQ.zw
  const vShape = Fn(() => {
    const out = vec4(0, 0, 1, 0).toVar()
    If(activeVert, () => {
      const radius = size.max(distance.mul(.0014)).toVar()
      const invRad = float(1).div(radius.max(1e-4)).toVar()
      const half = vertPosHalf.w
      const lenVert = half.mul(2).sub(radius).mul(invRad).max(1e-3).toVar()
      const aheadVert = q.y.mul(half).sub(half.sub(radius)).mul(invRad)
      const bd = float(0).toVar()
      If(size.greaterThan(0.05), () => {
        If(size.lessThan(0.14), () => { bd.assign(hermite(size, 0.05, 1 / 0.09)) }).Else(() => { bd.assign(1) })
      })
      const sm = float(0).toVar()
      If(lenVert.greaterThan(1.3), () => {
        If(lenVert.lessThan(3.0), () => { sm.assign(hermite(lenVert, 1.3, 1 / 1.7)) }).Else(() => { sm.assign(1) })
      })
      out.assign(vec4(bd, sm, float(1).div(lenVert), aheadVert))
    })
    return out
  })().toVarying('vSprayShape')
  const bigDrop = vShape.x, vStretchMix = vShape.y, vInvLen = vShape.z, vAhead = vShape.w
  // Transparent water writes no depth. Interpolate signed height across the
  // airborne card, using the same local surface as the water split. The
  // separate foam batch must stay on the film.
  const aboveWater = Fn(() => {
    const height = float(1).toVar()
    If(activeVert.and(lavaOn.not()), () => {
      height.assign(surfaceOffsetNode(vertPosHalf.xyz).y.clamp(-1, 1))
    })
    return height
  })().toVarying('vSprayClearance')
  const vSpraySoft = size.mul(0.6).toVarying('vSpraySoft')
  const sprayDepthTex = createSoftDepthTexture()

  // Procedural organic splash evaluator shared by large wisps (`kind === 2`) and big water drops
  // (`big > 0.001`), switching live on `water.splashLook` (0 legacy, 1 droplet clusters, 2 breaking
  // foam curtains, 3 directional sheet arcs) with zero bitmap textures and zero snowflake symmetry (#520).
  // Built as a typed TSL Fn so wisp and big-drop branches call ONE shared WGSL helper instead of
  // inlining 4 styles and 6 FBM calls twice (~22 KB WGSL + register pressure saved).
  const evalOrganicSplashFn = Fn(([
    radialIn, aheadIn, fallIn, baseCoarse, baseFine, qXIn, uvYIn, seedIn, ageIn, lookIn, tintIn,
  ]: [N, N, N, N, N, N, N, N, N, N, N]) => {
    const outCol = vec3(0).toVar()
    const outOp = float(0).toVar()
    const wispShadow = mix(tintIn, vec3(.70, .86, .96), .42)
    const brightWhite = vec3(1.18, 1.20, 1.22)
    const fallFade = float(1).toVar()
    If(fallIn.greaterThan(0.001), () => { fallFade.assign(float(1).sub(fallIn).max(1e-4).pow(.85)) })
    const sOff = vec2(seedIn.mul(37.1), seedIn.mul(19.7))
    const sOff2 = vec2(seedIn.mul(73.3), seedIn.mul(41.9))

    If(lookIn.lessThan(0.5), () => {
      // Style 0: Legacy isotropic wisp (production fallback).
      const eIn = radialIn.add(baseCoarse.sub(.5).mul(.32)).toVar()
      If(eIn.lessThan(0.96), () => {
        const envelope = float(1).toVar()
        If(eIn.greaterThan(0.08), () => { envelope.assign(invHermite(eIn, 0.08, 1 / 0.88)) })
        const tex = baseCoarse.mul(.48).add(baseFine.mul(.58))
        const cut = ageIn.mul(.26).add(.26).toVar()
        const lacy = hermite(tex.mul(envelope.max(1e-4).pow(.65)), cut.sub(.14), 1 / 0.36).toVar()
        If(lacy.greaterThan(0.001), () => {
          outOp.assign(lacy.mul(envelope).mul(fallFade).mul(.76))
          outCol.assign(mix(wispShadow, vec3(1.16, 1.18, 1.2), hermite(lacy.mul(.55).add(uvYIn.mul(.45)), 0.22, 1 / 0.6)))
        })
      })
    }).ElseIf(lookIn.lessThan(1.5), () => {
      // Style 1 (beta default): Organic droplet clusters & anisotropic ballistic spray ligaments.
      // Strong anisotropy along motion (`aheadIn`) + asymmetric domain-warped bead breakup kills
      // circular snowflake symmetry and reads as crisp whitewater spray beads + trailing mist.
      const skewX = qXIn.add(baseCoarse.sub(.5).mul(.36)).add(aheadIn.mul(seedIn.sub(.5).mul(.45))).toVar()
      const anisoCoord = vec2(skewX.mul(3.4), aheadIn.mul(1.25).sub(ageIn.mul(.45))).add(sOff)
      const ligNoise = mx_fractal_noise_float(vec3(anisoCoord, ageIn.mul(.45)), octaves, 2.1, .5).mul(.5).add(.5).toVar()
      const beadCoord = vec2(skewX.mul(7.8).add(ligNoise.mul(1.2)), aheadIn.mul(3.6).sub(ageIn.mul(.9))).add(sOff2)
      const beadRaw = mx_fractal_noise_float(vec3(beadCoord, seedIn.mul(11.3)), octaves, 2.0, .5).toVar()
      // Ridged / cellular bead peaks: isolated crisp droplets instead of connected snowflake arms.
      const beads = float(1).sub(beadRaw.abs().mul(1.85)).clamp(0, 1).pow(2.1).toVar()
      const radialEnv = invHermite(radialIn.add(ligNoise.sub(.5).mul(.38)).add(ageIn.mul(.14)), 0.05, 1 / 0.90).toVar()
      const coreSpray = hermite(beads.mul(.68).add(ligNoise.mul(.44)).mul(radialEnv), ageIn.mul(.24).add(.18), 1 / 0.34).toVar()
      const mistUnder = radialEnv.mul(radialEnv).mul(ligNoise.mul(.5).add(.45)).mul(.28)
      const combinedOp = coreSpray.mul(.78).add(mistUnder).mul(fallFade).clamp(0, 0.92).toVar()
      If(combinedOp.greaterThan(0.001), () => {
        const crestLit = hermite(aheadIn.mul(.45).add(beads.mul(.55)).add(.22), 0.18, 1 / 0.62)
        const foamCol = mix(wispShadow, brightWhite, crestLit)
        outCol.assign(foamCol)
        outOp.assign(combinedOp)
      })
    }).ElseIf(lookIn.lessThan(2.5), () => {
      // Style 2: Layered breaking foam curtains (domain-warped crescent sheets with aqua depth).
      const arcOffset = qXIn.mul(qXIn).mul(.32)
      const curtainY = aheadIn.add(arcOffset).toVar()
      const warpCoord = vec2(qXIn.mul(2.1), curtainY.mul(1.6)).add(sOff)
      const warpN = mx_fractal_noise_float(vec3(warpCoord, ageIn.mul(.38)), octaves, 2.0, .5).toVar()
      const billowCoord = vec2(qXIn.mul(4.2).add(warpN.mul(.75)), curtainY.mul(3.0).sub(warpN.mul(.55))).add(sOff2)
      const billow = mx_fractal_noise_float(vec3(billowCoord, ageIn.mul(.6)), octaves, 2.0, .5).mul(.5).add(.5).toVar()
      const frontLip = invHermite(curtainY.sub(.42).abs().add(warpN.mul(.18)), 0.06, 1 / 0.68).toVar()
      const bodyMask = invHermite(radialIn.add(warpN.mul(.26)).add(ageIn.mul(.16)), 0.04, 1 / 0.92).toVar()
      const sheet = bodyMask.mul(billow.mul(.65).add(.35)).add(frontLip.mul(.32)).clamp(0, 1).toVar()
      // Natural erosion holes tearing open through the curtain as it ages.
      const tear = hermite(sheet.mul(billow.mul(.5).add(.55)), ageIn.mul(.30).add(.14), 1 / 0.38).toVar()
      const curtainOp = tear.mul(bodyMask).mul(fallFade).mul(.80).toVar()
      If(curtainOp.greaterThan(0.001), () => {
        const deepWater = mix(tintIn, vec3(.52, .78, .88), .35)
        const foamTop = hermite(curtainY.mul(.5).add(billow.mul(.55)).add(.25), 0.25, 1 / 0.58)
        outCol.assign(mix(deepWater, brightWhite, foamTop))
        outOp.assign(curtainOp)
      })
    }).Else(() => {
      // Style 3: Directional liquid sheet arcs & torn ribbons (swept parabolic water fan).
      const arcCurve = aheadIn.add(qXIn.mul(qXIn).mul(.46)).toVar()
      const bandDist = arcCurve.sub(.22).abs().toVar()
      const ribbonNoise = mx_fractal_noise_float(vec3(vec2(qXIn.mul(3.2), arcCurve.mul(2.4)).add(sOff), ageIn.mul(.4)), octaves, 2.0, .5).mul(.5).add(.5).toVar()
      const fingerNoise = mx_fractal_noise_float(vec3(vec2(qXIn.mul(8.5), aheadIn.mul(1.8).sub(ageIn.mul(.8))).add(sOff2), seedIn.mul(7.7)), octaves, 2.0, .5).mul(.5).add(.5).toVar()
      const arcMask = invHermite(bandDist.add(ribbonNoise.sub(.5).mul(.24)), 0.02, 1 / 0.52).mul(invHermite(qXIn.abs(), 0.28, 1 / 0.70)).toVar()
      // Trailing wind-sheared liquid fingers behind the parabolic leading arc.
      const behindMask = invHermite(arcCurve, -0.35, 1 / 0.65).mul(invHermite(radialIn, 0.12, 1 / 0.85)).toVar()
      const fingers = hermite(fingerNoise.mul(behindMask), ageIn.mul(.22).add(.26), 1 / 0.30).toVar()
      const meniscus = invHermite(bandDist, 0.0, 1 / 0.16).mul(invHermite(qXIn.abs(), 0.2, 1 / 0.72)).mul(ribbonNoise.mul(.4).add(.6)).toVar()
      const arcOp = arcMask.mul(.58).add(fingers.mul(.62)).add(meniscus.mul(.35)).mul(fallFade).clamp(0, 0.90).toVar()
      If(arcOp.greaterThan(0.001), () => {
        const glassy = mix(tintIn, vec3(.78, .92, .99), .55)
        const rimLit = meniscus.max(fingers.mul(.75)).clamp(0, 1)
        outCol.assign(mix(glassy, brightWhite, rimLit))
        outOp.assign(arcOp)
      })
    })
    return vec4(outCol, outOp)
  }, {
    radialIn: 'float', aheadIn: 'float', fallIn: 'float', baseCoarse: 'float', baseFine: 'float',
    qXIn: 'float', uvYIn: 'float', seedIn: 'float', ageIn: 'float', lookIn: 'float', tintIn: 'vec3',
    return: 'vec4',
  })

  // Branch strictly by particle kind (mist / wisp / droplet) so each fragment runs only its own
  // noise octaves, pow() shaping, and colour formula instead of evaluating all three and selecting.
  const shaped = Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar()
    If(mist, () => {
      const rawAlpha = b.w.sub(2).max(0).toVar()
      const qLenSq = q.lengthSq().toVar()
      // Skip noise, trig, and pow on near-camera/faded mist and on outer quad corners (qLen >= 1.1045 -> mistEnv == 0).
      If(rawAlpha.greaterThan(0.001).and(vDist.greaterThan(4.0).or(footMist)).and(qLenSq.lessThan(1.22)), () => {
        const coarse = mx_fractal_noise_float(vec3(vRQ.mul(2.3).add(vec2(seed.mul(37.1), seed.mul(19.7))), ageFrac.mul(.35)), octaves, 2, .5).mul(.5).add(.5).toVar()
        const mIn = qLenSq.sqrt().add(coarse.sub(.5).mul(.35)).add(ageFrac.mul(.16)).toVar()
        If(mIn.lessThan(0.92), () => {
          const mistBase = float(1).toVar()
          If(mIn.greaterThan(0.04), () => { mistBase.assign(invHermite(mIn, 0.04, 1 / 0.88)) })
          const mistEnv = mistBase.pow(1.8)
          const puffAlpha = mistEnv.mul(coarse.mul(.4).add(.6)).mul(.34)
          const dFade = float(1).toVar()
          If(footMist, () => { dFade.assign(smoothstep(.55, 1.1, vDist)) })
            .ElseIf(vDist.lessThan(10.0), () => { dFade.assign(hermite(vDist, 4.0, 1 / 6.0)) })
          const alpha = rawAlpha.mul(dFade)
          If(lavaOn, () => {
            const heat = rawAlpha.clamp(0, 1)
            out.assign(vec4(mix(vec3(.25, .2, .2), vec3(.9, .3, .06), heat.mul(.6)), puffAlpha.mul(alpha)))
          }).Else(() => {
            out.assign(vec4(mix(tint, vec3(1, 1, 1), .78).mul(1.06), puffAlpha.mul(alpha)))
          })
        })
      })
    }).ElseIf(sheet, () => {
      const toe = () => {
        // A footfall fans out from a narrow toe.
        const rise = uv().y
        const flare = rise.mul(float(2).sub(rise)).mul(.86).add(.14)
        const lateral = q.x.div(flare).toVar()
        If(lateral.abs().lessThan(1), () => {
          // Eight rounded fingers. Noise shifts their spacing and the seed picks one
          // of the inner gaps where the sheet tears almost down to the toes.
          const n = mx_fractal_noise_float(vec3(lateral.mul(6.55).add(seed.mul(26)), ageFrac.mul(.42), seed.mul(9)), 2, 2, .21).toVar()
          const phase = lateral.mul(4).add(n.mul(.15))
          const finger = float(.5).sub(cos(phase.mul(2 * Math.PI)).mul(.5)).toVar()
          const tip = sin(lateral.mul(9.96).add(seed.mul(42)).add(n)).mul(.225).add(.775)
          const gap = seed.mul(5).floor().sub(2).mul(.25)
          const base = smoothstep(.035, .185, lateral.sub(gap).abs()).mul(.30).add(.14).add(n.mul(.08))
          const lip = mix(base, tip, finger)
          const height = rise.div(lip).toVar()
          const film = float(1).sub(smoothstep(.90, 1, height.max(lateral.abs())))
          const rim = smoothstep(.74, .91, height)
          const threads = smoothstep(.23, .54, n).mul(finger)
          const foam = rim.max(threads.mul(.72)).toVar()
          const colour = mix(mix(tint, vec3(.45,.79,.93), .6), vec3(1.18,1.20,1.22), foam)
          const alpha = film.mul(foam.mul(.82).add(.12)).mul(b.w).mul(smoothstep(0,.17,rise))
          out.assign(vec4(colour, alpha.mul(smoothstep(.55, 1.1, vDist))))
        })
      }
      if (!rimGain) { toe(); return }
      If(kind.greaterThan(4.5), () => {
        // A broad breaking wave. Warp both coordinates before cutting holes, so
        // the lace curls back into the crest instead of stretching up the throw.
        const v = uv().y, u = q.x
        const curl = v.mul(v).mul(seed.sub(.5)).mul(.72)
        const xy = vec2(u.add(curl), v.mul(1.8).sub(ageFrac.mul(.52))).toVar()
        const noise = (p: N, z: number, layers: number) =>
          mx_fractal_noise_float(vec3(p, seed.mul(13).add(z).add(ageFrac.mul(.56))), layers, 2.1, .48).toVar()
        const roll = noise(xy.mul(1.35), 0, 2)
        const warped = xy.add(vec2(roll.mul(.46), roll.mul(-.32))).toVar()
        const swell = noise(warped.mul(2.45), 4, 2)
        const lace = noise(warped.add(vec2(swell.mul(.16), roll.mul(.13))).mul(6.8), 8, 2)
        const across = u.add(curl.mul(.55)).add(roll.mul(.22)).toVar()
        const arc = v.add(across.mul(across).mul(.56)).sub(roll.mul(.32)).sub(swell.mul(.20)).toVar()
        const edge = smoothstep(.70, .96, arc).oneMinus().mul(smoothstep(.67, 1, u.abs()).oneMinus())
          .mul(smoothstep(.82, 1, v).oneMinus()).mul(smoothstep(0, .14, v))
        const lip = smoothstep(.39, .73, arc)
        const holes = lace.abs().add(swell.mul(.24)).add(ageFrac.mul(.21))
        const film = smoothstep(.26, .49, holes).oneMinus()
        const froth = smoothstep(.04, .22, lace.abs()).oneMinus().max(lip).toVar()
        const white = vec3(1.12, 1.19, 1.22).add(rimGain.mul(lip).mul(froth).mul(.62))
        const water = mix(tint, vec3(.43, .76, .87), .64)
        const colour = mix(water, white, froth.mul(.78).add(.22))
        const alpha = edge.mul(film).mul(froth.mul(.44).add(.24)).mul(b.w)
        out.assign(vec4(colour, alpha.mul(smoothstep(.55, 1.1, vDist))))
      }).Else(toe)
    }).ElseIf(foot, () => {
      // v²(1-v) reaches its widest point one third back from the leading tip.
      const v = uv().y
      const width = v.mul(v).mul(float(1).sub(v)).mul(6.75).max(.001)
      const across = float(1).sub(smoothstep(.04, 1, q.x.abs().div(width)))
      const ends = smoothstep(0, .32, v).mul(float(1).sub(smoothstep(.88, 1, v)))
      const glint = mix(vec3(.75, .92, 1), vec3(1.18, 1.20, 1.22), seed.mul(.45).add(v.mul(.55)))
      const alpha = b.w.mul(across).mul(ends).mul(smoothstep(.55, 1.1, vDist))
      out.assign(vec4(glint, alpha))
    }).ElseIf(wisp, () => {
      const rawAlpha = b.w.sub(4).max(0).toVar()
      If(rawAlpha.greaterThan(0.001).and(vDist.greaterThan(3.0)), () => {
        const ahead = vAhead
        const fall = ahead.negate().mul(vInvLen).clamp(0, 1).toVar()
        const radial = float(0).toVar()
        If(ahead.greaterThan(0), () => {
          radial.assign(vec2(q.x, ahead).length())
        }).Else(() => {
          const width = float(1).sub(fall.mul(.48))
          radial.assign(vec2(q.x.div(width), fall.mul(.85)).length())
        })
        If(radial.lessThan(1.16), () => {
          const coarse = mx_fractal_noise_float(vec3(vRQ.mul(2.3).add(vec2(seed.mul(37.1), seed.mul(19.7))), ageFrac.mul(.35)), octaves, 2, .5).mul(.5).add(.5).toVar()
          const dFade = float(1).toVar()
          If(vDist.lessThan(7.5), () => { dFade.assign(hermite(vDist, 3.0, 1 / 4.5)) })
          const alpha = rawAlpha.mul(dFade)
          If(lavaOn, () => {
            const eIn = radial.add(coarse.sub(.5).mul(.32)).toVar()
            If(eIn.lessThan(0.96), () => {
              const envelope = float(1).toVar()
              If(eIn.greaterThan(0.08), () => { envelope.assign(invHermite(eIn, 0.08, 1 / 0.88)) })
              const fine = mx_fractal_noise_float(vec3(vRQ.mul(6.2).add(vec2(seed.mul(73.3), seed.mul(41.9))), ageFrac.mul(.55)), octaves, 2, .5).mul(.5).add(.5)
              const tex = coarse.mul(.48).add(fine.mul(.58))
              const cut = ageFrac.mul(.26).add(.26).toVar()
              const lacy = hermite(tex.mul(envelope.max(1e-4).pow(.65)), cut.sub(.14), 1 / 0.36).toVar()
              If(lacy.greaterThan(0.001), () => {
                const fallFade = float(1).toVar()
                If(fall.greaterThan(0.001), () => { fallFade.assign(float(1).sub(fall).max(1e-4).pow(.85)) })
                const wispAlpha = lacy.mul(envelope).mul(fallFade).mul(.76).toVar()
                const heat = rawAlpha.clamp(0, 1).toVar()
                const molten = mix(vec3(.12, .04, .02), mix(vec3(2.2, .45, .05), vec3(3.4, 1.5, .3), heat), hermite(heat, 0.15, 1 / 0.45))
                out.assign(vec4(molten.mul(wispAlpha.mul(.6).add(.4)), wispAlpha.mul(alpha)))
              })
            })
          }).Else(() => {
            const fine = float(0.5).toVar()
            If(splashLook.lessThan(0.5), () => {
              fine.assign(mx_fractal_noise_float(vec3(vRQ.mul(6.2).add(vec2(seed.mul(73.3), seed.mul(41.9))), ageFrac.mul(.55)), octaves, 2, .5).mul(.5).add(.5))
            })
            const wispRes = evalOrganicSplashFn(radial, ahead, fall, coarse, fine, q.x, uv().y, seed, ageFrac, splashLook, tint).toVar()
            If(wispRes.w.greaterThan(0.001), () => {
              out.assign(vec4(wispRes.xyz, wispRes.w.mul(alpha)))
            })
          })
        })
      })
    }).Else(() => {
      const rawAlpha = b.w.max(0).toVar()
      If(rawAlpha.greaterThan(0.001).and(vDist.greaterThan(1.5)), () => {
        const ahead = vAhead
        const fall = ahead.negate().mul(vInvLen).clamp(0, 1).toVar()
        const rs = float(0).toVar()
        If(ahead.greaterThan(0), () => {
          rs.assign(vec2(q.x, ahead).length())
        }).Else(() => {
          // fall in [0, 1] guarantees 1 - fall * 0.72 >= 0.28 > 0.
          rs.assign(q.x.abs().div(float(1).sub(fall.mul(.72))))
        })
        const big = bigDrop.toVar()
        const spDistSq = float(1).toVar()
        const radial = float(2).toVar()
        If(lavaOn.not(), () => {
          const spDx = q.x.add(.18).toVar(), spDy = ahead.sub(.18).toVar()
          spDistSq.assign(spDx.mul(spDx).add(spDy.mul(spDy)))
          If(big.greaterThan(0.001), () => {
            If(ahead.greaterThan(0), () => {
              radial.assign(rs)
            }).Else(() => {
              // Reuse rs = |q.x| / width to avoid a duplicate division in radial length.
              radial.assign(vec2(rs, fall.mul(.85)).length())
            })
          })
        })
        const bigVis = lavaOn.not().and(big.greaterThan(0.001)).and(radial.lessThan(1.16))
        const inBead = rs.lessThan(1).or(spDistSq.lessThan(0.2025))
        const hasDrop = inBead.or(bigVis)
        // Skip fractal noise and pow() on transparent outer corners of droplet and large splash quads.
        If(hasDrop, () => {
          const coarse = float(0.5).toVar()
          const fine = float(0.5).toVar()
          If(bigVis, () => {
            coarse.assign(mx_fractal_noise_float(vec3(vRQ.mul(2.3).add(vec2(seed.mul(37.1), seed.mul(19.7))), ageFrac.mul(.35)), octaves, 2, .5).mul(.5).add(.5))
          })
          // Only evaluate fine FBM when either the stretched bead is inside rs < 1 or legacy wisp needs it.
          const needFine = rs.lessThan(1).and(vStretchMix.greaterThan(0.001)).or(bigVis.and(splashLook.lessThan(0.5)))
          If(needFine, () => {
            fine.assign(mx_fractal_noise_float(vec3(vRQ.mul(6.2).add(vec2(seed.mul(73.3), seed.mul(41.9))), ageFrac.mul(.55)), octaves, 2, .5).mul(.5).add(.5))
          })
          const core = float(0).toVar()
          const tailFade = float(0).toVar()
          // Skip pow(1.6) tailFade on outer large-splash wisp pixels and on the front half (fall == 0 -> 1).
          If(inBead, () => {
            If(rs.lessThan(1), () => {
              core.assign(invHermite(rs, 0, 1).max(1e-4).pow(1.9))
            })
            tailFade.assign(1)
            If(fall.greaterThan(0.001), () => { tailFade.assign(float(1).sub(fall).max(1e-4).pow(1.6)) })
          })
          const bead = core.mul(tailFade).mul(mix(float(1), fine.mul(.5).add(.65), vStretchMix)).toVar()
          const nearDrop = float(1).toVar()
          If(vDist.lessThan(4.5), () => { nearDrop.assign(hermite(vDist, 1.5, 1 / 3.0)) })
          If(lavaOn, () => {
            const nearFactor = float(nearDrop).toVar()
            If(big.greaterThan(0.001).and(vDist.lessThan(7.5)), () => {
              nearFactor.assign(mix(nearDrop, hermite(vDist, 3.0, 1 / 4.5), big))
            })
            const alpha = rawAlpha.mul(nearFactor)
            const heat = rawAlpha.clamp(0, 1).toVar()
            const molten = mix(vec3(.12, .04, .02), mix(vec3(2.2, .45, .05), vec3(3.4, 1.5, .3), heat), hermite(heat, 0.15, 1 / 0.45))
            out.assign(vec4(molten.mul(bead.mul(.6).add(.4)), bead.mul(alpha).mul(vCover.mul(.75).add(.25)).mul(.95)))
          }).Else(() => {
            const sparkle = float(0).toVar()
            // Guard sqrt + Hermite to the 0.45 specular highlight disc (~20% of droplet quad).
            If(spDistSq.lessThan(0.2025), () => {
              sparkle.assign(invHermite(spDistSq.sqrt(), 0, 1 / 0.45))
            })
            const dropAlpha = bead.add(sparkle.mul(tailFade).mul(.35)).min(1)
            const water = mix(tint, vec3(.80, .92, .99), .48)
            const baseCol = mix(water, vec3(1.16, 1.18, 1.2), core.max(sparkle).mul(.85)).toVar()
            const baseOp = dropAlpha.mul(.88).mul(vCover.mul(.75).add(.25)).toVar()
            const col = vec3(baseCol).toVar()
            const op = float(baseOp).toVar()
            const nearFactor = float(nearDrop).toVar()
            If(bigVis, () => {
              const wispRes = evalOrganicSplashFn(radial, ahead, fall, coarse, fine, q.x, uv().y, seed, ageFrac, splashLook, tint).toVar()
              col.assign(mix(baseCol, wispRes.xyz, big))
              op.assign(mix(baseOp, wispRes.w, big))
              If(vDist.lessThan(7.5), () => {
                nearFactor.assign(mix(nearDrop, hermite(vDist, 3.0, 1 / 4.5), big))
              })
            })
            if (rimGain) {
              // Keep the sunward rim on beads only. A large drop turns into
              // aerated foam and loses the glassy edge as it breaks up.
              const edge = smoothstep(.31, .59, rs).mul(smoothstep(.59, .85, rs).oneMinus())
              const flash = rimGain.mul(big.oneMinus()).mul(tailFade).mul(vCover)
              col.addAssign(flash.mul(edge.mul(.86).add(sparkle.mul(1.5))))
              op.addAssign(flash.mul(edge).mul(.18))
            }
            out.assign(vec4(col, op.mul(rawAlpha).mul(nearFactor)))
          })
        })
      })
    })
    return out
  })().toVar()
  // Algebraic mix on binary isLava (0 or 1) instead of select(lavaOn, shaped.xyz, ...)
  // evaluates `shaped` once at top-level before opacityNode reads shaped.w instead of
  // emitting 3 duplicate copies of the 380-line droplet/mist/wisp fragment shader (-29 KB).
  m.colorNode = shaped.xyz.mul(mix(light, vec3(1, 1, 1), isLava))
  // The spray batch also draws sheets, glints and individual drops. Fade
  // the final coverage once, whichever branch supplied it.
  m.opacityNode = Fn(() => {
    const alpha = shaped.w.mul(smoothstep(0, vSpraySoft.clamp(.025, .18), aboveWater)).toVar()
    If(alpha.greaterThan(0), () => {
      alpha.mulAssign(softParticleDepthFactor(vSpraySoft, {
        depthTex: sprayDepthTex, nearFade: false, minRange: .05, maxRange: 2.8,
      }))
    })
    return alpha
  })()
  return m
}

/**
 * Foam lying on the liquid: wake strips and rings, all soft, none cut out with a hard edge.
 * A strip quad runs from one wake point to the next, each end with its own side vector, half
 * width and fade, so consecutive quads share their edges exactly. A ring has zero side
 * vectors; B.w is 2 for the soft patch a landing drop leaves.
 *
 * Foam has structure: it is densest right behind its source, then opens into separate patches
 * with clear water between that thin with age, so a trail dissolves in pieces rather than
 * fading as one shape. The patches are laid out across the strip in its own proportions, so
 * they drift apart as the strip spreads. A ring is a band of foam broken into arcs and
 * flecks. `octaves` 1 at the safe graphics level keeps it cheap.
 */
function foamMaterial(light: N, tint: N, lava = false, octaves = 2) {
  const isLava = uniform(lava ? 1 : 0).setGroup(renderGroup)
  const lavaOn = isLava.greaterThan(0.5)
  const A = attribute('foamA', 'vec4'), B = attribute('foamB', 'vec4'), S = attribute('foamSide', 'vec4'), L = attribute('foamLook', 'vec4')
  const kindLenSqRaw = S.xy.dot(S.xy).toVar()
  const ringRaw = kindLenSqRaw.lessThan(.25).toVar()
  const q = uv().mul(2).sub(1).toVar(), t = uv().y
  // Rings, collars, and ripplets ignore strip side vectors: skip vertex mix+normalize for them.
  const sides = Fn(() => {
    const out = vec2(1, 0).toVar()
    If(ringRaw.not(), () => {
      out.assign(normalize(mix(S.xy, S.zw, t).add(1e-5)))
    })
    return out
  })().toVar()
  const vSides = sides.toVarying('vFoamSides')
  const strip = mix(A.xyz, B.xyz, t).add(vec3(sides.x, 0, sides.y).mul(mix(A.w, B.w, t).mul(q.x)))
  const disc = A.xyz.add(vec3(q.x, 0, q.y).mul(A.w))
  const m = new T.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: T.DoubleSide, forceSinglePass: true })
  m.positionNode = select(ringRaw, disc, strip)
  // Hoist per-instance kindLenSq (avoids both vertex and fragment sqrt on S.xy), fade, age, and blanket to vertex varying.
  const fadeRaw = select(ringRaw, L.x, mix(L.x, L.y, t)), ageRaw = select(ringRaw, L.w, mix(L.z, L.w, t)).toVar()
  const blanketRaw = Fn(() => {
    const out = float(0).toVar()
    If(ageRaw.lessThan(0.22), () => { out.assign(invHermite(ageRaw, 0, 1 / 0.22)) })
    return out
  })()
  const vFoam = vec4(kindLenSqRaw, fadeRaw, ageRaw, blanketRaw).toVarying('vFoam')
  const kindLenSq = vFoam.x, fade = vFoam.y, age = vFoam.z, blanket = vFoam.w
  const ring = kindLenSq.lessThan(.25)
  const collar = ring.and(B.w.greaterThan(2.5))
  const ripplet = ring.and(B.w.greaterThan(1.5)).and(collar.not())
  const shaded = Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar()
    If(fade.greaterThan(0.001), () => {
      const alpha = float(0).toVar()
      const lift = float(1).toVar()
      const lace = float(0.5).toVar()
      If(ring, () => {
        // Rings: skip all 3 FBM calls on the 21.5% transparent outer quad corners (qLen >= 1),
        // and evaluate flecks/lace lazily only on pixels where the subtype's mask is non-zero.
        const qLenSq = q.lengthSq().toVar()
        If(qLenSq.lessThan(1), () => {
          const qLen = qLenSq.sqrt().toVar()
          const around = mx_fractal_noise_float(vec3(q.x.mul(2.2), q.y.mul(2.2), A.x.add(A.z).mul(.13)), octaves, 2, .5).mul(.5).add(.5).toVar()
          const opacity = float(0).toVar()
          const rr = qLen.add(around.sub(.5).mul(.12)).toVar()
          If(collar, () => {
            // A collar: lacy aerated white-water boil at the breach, opening from the center and dissolving into froth.
            const flecks = mx_fractal_noise_float(vec3(q.x.mul(7), q.y.mul(7), A.x.sub(A.z).mul(.11).add(7)), octaves, 2, .5).mul(.5).add(.5).toVar()
            const boilEdge = invHermite(rr.add(around.sub(.5).mul(.24)).add(flecks.sub(.5).mul(.18)), 0.15, 1 / 0.77).toVar()
            If(boilEdge.greaterThan(0.001), () => {
              lace.assign(mx_fractal_noise_float(vec3(positionWorld.xz.mul(2.4), 3.7), octaves, 2, .55).mul(.5).add(.5))
              const centreHole = hermite(rr.add(age.mul(.35)), 0.08, 1 / 0.47)
              const boilWeb = hermite(flecks.mul(.55).add(lace.mul(.55)), age.mul(.42).add(.26), 1 / 0.3)
              opacity.assign(boilEdge.mul(boilWeb.max(invHermite(age, 0, 1 / 0.28).mul(.35))).mul(mix(float(1), centreHole, hermite(age, 0.15, 1 / 0.6))).mul(.72))
            })
          }).ElseIf(ripplet, () => {
            const patchBase = invHermite(rr, 0, 1 / 0.95).toVar()
            If(patchBase.greaterThan(0.001), () => {
              const flecks = mx_fractal_noise_float(vec3(q.x.mul(7), q.y.mul(7), A.x.sub(A.z).mul(.11).add(7)), octaves, 2, .5).mul(.5).add(.5)
              lace.assign(mx_fractal_noise_float(vec3(positionWorld.xz.mul(2.4), 3.7), octaves, 2, .55).mul(.5).add(.5))
              opacity.assign(patchBase.mul(patchBase.sqrt()).mul(hermite(flecks.mul(.6).add(lace.mul(.5)), 0.3, 1 / 0.4)).mul(.6))
            })
          }).Else(() => {
            const thick = mix(float(.26), float(.09), age.clamp(0, 1)).mul(around.mul(.8).add(.6)).toVar()
            const centreR = float(.8)
            const ringOff = rr.sub(centreR).abs().toVar()
            const ringFoam = float(0).toVar()
            // Skip smoothstep division, outerEdge Hermite, and flecks FBM outside the ring annulus (~65% of circle).
            If(ringOff.lessThan(thick), () => {
              const band = float(1).toVar()
              If(ringOff.greaterThan(thick.mul(.2)), () => {
                band.assign(float(1).sub(smoothstep(thick.mul(.2), thick, ringOff)))
              })
              const outerEdge = centreR.add(thick.mul(float(1).sub(age.mul(1.3)).max(-1))).toVar()
              const outerGone = float(0).toVar()
              If(rr.greaterThan(outerEdge), () => { outerGone.assign(hermite(rr, outerEdge, 1 / 0.12)) })
              const bandMask = band.mul(float(1).sub(outerGone)).toVar()
              If(bandMask.greaterThan(0.001), () => {
                const flecks = mx_fractal_noise_float(vec3(q.x.mul(7), q.y.mul(7), A.x.sub(A.z).mul(.11).add(7)), octaves, 2, .5).mul(.5).add(.5).toVar()
                const arcs = hermite(around.mul(.55).add(flecks.mul(.55)).sub(age.mul(.25)), 0.4, 1 / 0.18)
                ringFoam.assign(bandMask.mul(arcs).mul(flecks.mul(.6).add(.55)))
              })
            })
            const inside = float(0).toVar()
            If(age.lessThan(0.35).and(rr.lessThan(0.75)), () => {
              inside.assign(invHermite(rr, 0.3, 1 / 0.45).mul(invHermite(age, 0, 1 / 0.35)).mul(.12))
            })
            opacity.assign(ringFoam.add(inside))
            lift.assign(ringFoam.mul(.12).add(1))
            // Lace only tints visible pixels; skip its 3D FBM wherever the ring is transparent.
            If(opacity.greaterThan(0.001), () => {
              lace.assign(mx_fractal_noise_float(vec3(positionWorld.xz.mul(2.4), 3.7), octaves, 2, .55).mul(.5).add(.5))
            })
          })
          const rimMask = float(1).toVar()
          If(qLen.greaterThan(0.92), () => { rimMask.assign(invHermite(qLen, 0.92, 1 / 0.08)) })
          alpha.assign(opacity.mul(rimMask).mul(fade).clamp(0, 1))
        })
      }).Else(() => {
        // Along the strip in metres, across it in its own proportions: patches spread as it widens.
        const along = dot(positionWorld.xz, vec2(vSides.y, vSides.x.negate()))
        const patchy = mx_fractal_noise_float(vec3(q.x.mul(1.7), along.mul(.32), 0), octaves, 2, .5).mul(.5).add(.5).toVar()
        // Strips: a feathered profile across whose edge wanders, faded smoothly to nothing before the quad edge.
        const absQx = q.x.abs().toVar()
        const edge = absQx.add(patchy.sub(.5).mul(.4)).max(0)
        const edgeBase = invHermite(edge, 0.12, 1 / 0.88).toVar()
        const quadEdge = invHermite(absQx, 0.82, 1 / 0.18).toVar()
        // Guard pow(1.3) and lace 3D FBM behind non-zero feathered strip profile.
        If(edgeBase.greaterThan(0.001).and(quadEdge.greaterThan(0.001)), () => {
          const profile = edgeBase.pow(1.3).mul(quadEdge).toVar()
          If(profile.greaterThan(0.001), () => {
            lace.assign(mx_fractal_noise_float(vec3(positionWorld.xz.mul(2.4), 3.7), octaves, 2, .55).mul(.5).add(.5))
            // Young foam is a blanket; with age it opens into patches over clear water, which thin until the last pieces go.
            const stripMask = float(0).toVar()
            If(kindLenSq.greaterThan(12.25), () => {
              stripMask.assign(hermite(patchy.mul(.65).add(lace.mul(.4)).sub(age.mul(.18)), 0.47, 1 / 0.21))
            }).Else(() => {
              const open = age.mul(.85).add(.08)
              const patches = hermite(patchy.mul(.62).add(lace.mul(.5)), open.sub(.13), 1 / 0.26)
              stripMask.assign(patches.max(blanket.mul(.85)))
            })
            alpha.assign(profile.mul(stripMask).mul(fade).clamp(0, 1))
          })
        })
      })
      // Skip lighting mixes and age Hermite curves on all transparent corners and empty ring interiors.
      If(alpha.greaterThan(0.001), () => {
        If(lavaOn, () => {
          // Churned lava: bright where the crust was broken, crusting over dark as it ages.
          const col = mix(vec3(3.2, 1.25, .2).mul(lace.mul(.4).add(.8)), vec3(.07, .035, .025), hermite(age, 0.15, 1 / 0.7)).add(vec3(2.5, .9, .1).mul(blanket.mul(.6)))
          out.assign(vec4(col, alpha))
        }).Else(() => {
          // Fresh foam is white with air; as it settles it takes the liquid's own colour.
          const fresh = invHermite(age, 0.05, 1 / 0.65)
          const col = mix(mix(tint, vec3(1, 1, 1), .55), vec3(.95, .98, 1), fresh).mul(light).mul(lace.mul(.15).add(.95)).mul(lift)
          out.assign(vec4(col, alpha.mul(.95)))
        })
      })
    })
    return out
  })().toVar()
  m.colorNode = shaded.xyz
  m.opacityNode = shaded.w
  return m
}

/**
 * What one vehicle pours into the ripple field this frame (ripples.ts; water, not lava).
 *
 * A moving hull pushes a mound up at its bow and leaves a trough at its stern, laid along its
 * path every frame. The field's waves run slower (water.rippleSpeed) than a hull at a drive, so
 * the hull outruns them and they spread behind it in a V, as a boat's wake does. A ball does the
 * same at its contact patch. Air pressing down (a cushion, a downwash) dents a wider patch.
 * `entry` is the entry splash's impact speed (m/s) when one was detected this frame, else -1;
 * `exited` marks an exit. Strength per frame scales with the frame's length, so the wake is the
 * same at any frame rate.
 */
export function vehicleRipples(ripples: Ripples, position: T.Vector3, velocity: T.Vector3, submergedFraction: number, dt: number, shape: WakeShape | undefined, entry: number, exited: boolean, transitionBurst = false): void {
  const sub = Math.max(0, Math.min(1, Number.isFinite(submergedFraction) ? submergedFraction : 0))
  const speed = Math.sqrt(velocity.x * velocity.x + velocity.z * velocity.z), frame = Math.min(.1, Math.max(0, Number.isFinite(dt) ? dt : 0)) * 60
  const ball = shape?.ball && shape.ball > 0 ? shape.ball : 0
  const k = ball ? waterRippleZorb.value : waterRippleVehicle.value
  if (!(k > 0) || !Number.isFinite(speed)) return
  const { x, z } = position
  if (sub > 0 && speed > .6) {
    const fx = velocity.x / speed, fz = velocity.z / speed, push = Math.min(.42, .05 + speed * .022) * Math.min(1, .4 + sub * 1.5) * k * frame
    // Bow and stern: a ball's patch is short, a hull about its length.
    const half = ball ? Math.max(.4, ball * .35) : 1.3, width = ball ? Math.max(.8, ball * .9) : waterWakeRippleWidth.value
    ripples.disturb(x + fx * half, z + fz * half, width, push, true)
    ripples.disturb(x - fx * half, z - fz * half, width * 1.15, -push * .85, true)
  }
  // Air pressing on the water (a cushion, a downwash) dents a wider patch of it, even at rest.
  const near = shape?.air && sub <= 0 ? Math.max(0, Math.min(1, shape.near ?? 0)) : 0
  if (near > .02) ripples.disturb(x, z, (shape!.beam ?? 1.5) * 1.5, -k * near * (shape!.air === 'cushion' ? .16 : .1) * frame)
  // Staged dive-transition wave pumping: pressurized vent depression + outer lip and plunge wake (#498, #701).
  const transVent = !ball && shape?.transitionVent && Number.isFinite(shape.transitionVent) ? Math.max(0, Math.min(1, shape.transitionVent)) : 0
  const transPlunge = !ball && shape?.transitionPlunge && Number.isFinite(shape.transitionPlunge) ? Math.max(0, Math.min(1, shape.transitionPlunge)) : 0
  if (transVent > .02) {
    const beam = Math.max(1.2, shape?.beam ?? 1.6)
    ripples.disturb(x, z, beam * 1.85, -k * transVent * .44 * frame)
    ripples.disturb(x, z, beam * 3.0, k * transVent * .24 * frame)
  }
  if (transPlunge > .02) {
    const beam = Math.max(1.2, shape?.beam ?? 1.6)
    ripples.disturb(x, z, beam * 2.1, -k * transPlunge * .36 * frame)
  }
  if (transitionBurst) {
    const size = ball ? 1 : sizeScale(shape ?? { ball: 0 }) * Math.max(1, Math.min(3, (shape?.beam ?? 1.2) / 1.2))
    const beam = Math.max(1.2, shape?.beam ?? 1.6)
    ripples.splash(x, z, (2.2 + beam * 1.1) * Math.sqrt(size), k * 2.4 * Math.min(2.5, size))
  }
  // Rings spreading from the hole: a crater, wider and deeper for a harder hit, ringed by a lip.
  if (entry >= 0) {
    // A heavier, wider craft opens a wider, deeper hole (issue 498): by its size against a buggy's
    // (sizeScale: weight and beam) and its own beam.
    const size = ball ? 1 : sizeScale(shape ?? { ball: 0 }) * Math.max(1, Math.min(3, (shape?.beam ?? 1.2) / 1.2))
    ripples.splash(x, z, ((ball ? Math.max(1.5, ball * 1.1) : 1.8) + Math.min(3, entry * .12)) * Math.sqrt(size), k * Math.min(3.2, .7 + entry * .12) * Math.min(2.5, size))
  }
  if (exited) {
    const rise = Math.max(0, velocity.y), r = (ball ? ball * 1.6 : 2.2) + Math.min(3, rise * .12)
    ripples.disturb(x, z, r, k * Math.min(2.4, .5 + rise * .1))
  }
}

/** Call update once, then vehicle for each wet or recently wet vehicle each frame. */
/** Show a batch with content (restoring its packed count if a warm-up's restore zeroed it), hide an empty one. */
function shownWhen(mesh: T.Mesh<T.InstancedBufferGeometry>, want: boolean, packed: number): void {
  const geometry = mesh.geometry
  if (want) {
    if (packed > 0 && geometry.instanceCount !== packed) geometry.instanceCount = packed
    if (!mesh.visible) mesh.visible = true
    return
  }
  // An empty batch drawing one instance is a warm-up's exposure (gear/warm.ts exposeBatch): leave it.
  if (geometry.instanceCount !== packed) return
  if (mesh.visible) mesh.visible = false
}

export class Spray {
  private sim: SpraySim | null = null
  private drops: { mesh: T.Mesh<T.InstancedBufferGeometry, T.MeshBasicNodeMaterial>; a: Float32Array; b: Float32Array; c: Float32Array; attributes: T.InstancedBufferAttribute[] } | null = null
  private foam: { mesh: T.Mesh<T.InstancedBufferGeometry, T.MeshBasicNodeMaterial>; arrays: Float32Array[]; attributes: T.InstancedBufferAttribute[] } | null = null
  private tier = -1
  private packed = -1
  /** Instances the last pack wrote: what each batch draws until the simulation changes again. */
  private drawnDrops = 0
  private drawnFoam = 0
  /**
   * `water` gives the true moving surface (Terrain.liquidHeightAt) for wakes and landings.
   * `liquid` 'lava' draws molten spray and a glowing wake that crusts over, thrown lower and
   * slower (lava is three times as dense and far more viscous), and leaves the water's ripple
   * field alone.
   */
  constructor(private scene: T.Scene, private ripples: Ripples, private water: SprayWater | null = null, private readonly liquid: 'water' | 'lava' = 'water') {}
  setWater(water: SprayWater | null) { this.water = water; this.sim?.setWater(water) }
  /** Live simulation, for tests and evidence tools. */
  get state() { return this.sim }
  private allocate(tier: number) {
    const octaves = tier === 0 ? 1 : 2
    if (this.tier >= 0 && (this.tier === 0) !== (tier === 0)) this.release()
    // Lava drops sink into the crust: no ripplets where they land.
    const cap = { ...sprayCapacity(tier), ...(this.liquid === 'lava' ? { ripplets: 0 } : {}) }
    this.sim = new SpraySim(cap, this.water, this.liquid); this.tier = tier; this.packed = -1; this.drawnDrops = this.drawnFoam = 0
    const d = batch(cap.droplets, ['sprayA', 'sprayB', 'sprayC'])
    const lava = this.liquid === 'lava'
    const segments = cap.vehicles * 3 * cap.points + cap.rings + cap.ripplets
    const f = batch(segments, ['foamA', 'foamB', 'foamSide', 'foamLook'])
    let dropMesh = this.drops?.mesh, foamMesh = this.foam?.mesh
    if (dropMesh && foamMesh) {
      const oldDrops = dropMesh.geometry, oldFoam = foamMesh.geometry
      dropMesh.geometry = d.g
      foamMesh.geometry = f.g
      oldDrops.dispose()
      oldFoam.dispose()
      if (!dropMesh.parent) this.scene.add(dropMesh, foamMesh)
    } else {
      // Spray inside a cave is lit only by the sky light that reaches it (#715).
      const light = sprayLight().mul(caveSkyAccess(positionWorld)), tint = waterTint()
      dropMesh = new T.Mesh(d.g, dropletMaterial(light, tint, lava, octaves))
      foamMesh = new T.Mesh(f.g, foamMaterial(light, tint, lava, octaves))
      dropMesh.name = `${this.liquid}-spray`; foamMesh.name = `${this.liquid}-foam`
      // After the water (transparent, no depth write) so foam lies on it; droplets after foam.
      foamMesh.renderOrder = 2; dropMesh.renderOrder = 3
      for (const mesh of [dropMesh, foamMesh]) {
        mesh.material.name = mesh.name
        mesh.frustumCulled = false; applyCurve(mesh.material); registerAcrossWater(mesh, 'above'); this.scene.add(mesh)
        // Pack at most once per change, after this frame's emissions, just before the draw.
        mesh.onBeforeRender = () => this.pack()
      }
    }
    this.drops = { mesh: dropMesh, a: d.attributes[0].array as Float32Array, b: d.attributes[1].array as Float32Array, c: d.attributes[2].array as Float32Array, attributes: d.attributes }
    this.foam = { mesh: foamMesh, arrays: f.attributes.map(x => x.array as Float32Array), attributes: f.attributes }
  }
  private pack() {
    const sim = this.sim, drops = this.drops, foam = this.foam
    if (!sim || !drops || !foam || this.packed === sim.version) return
    this.packed = sim.version
    const n = sim.packDroplets(drops.a, drops.b, drops.c)
    this.drawnDrops = n
    if (drops.mesh.geometry.instanceCount !== n) drops.mesh.geometry.instanceCount = n
    if (n > 0) {
      const attrs = drops.attributes, count = n * 4
      for (let i = 0; i < attrs.length; i++) { const a = attrs[i]; a.clearUpdateRanges(); a.addUpdateRange(0, count); a.needsUpdate = true }
    }
    const foamArrays = foam.arrays
    const m = sim.packSurface(foamArrays[0], foamArrays[1], foamArrays[2], foamArrays[3])
    this.drawnFoam = m
    if (foam.mesh.geometry.instanceCount !== m) foam.mesh.geometry.instanceCount = m
    if (m > 0) {
      const attrs = foam.attributes, count = m * 4
      for (let i = 0; i < attrs.length; i++) { const a = attrs[i]; a.clearUpdateRanges(); a.addUpdateRange(0, count); a.needsUpdate = true }
    }
  }
  update(dt: number) {
    if (!waterSpray.value) {
      if (graphicsLevel.value !== 0) { this.dispose(); return }
      // Minimal skips spray entirely. Keep its compiled draws for a return to Low.
      if (this.sim) {
        this.drops?.mesh.removeFromParent()
        this.foam?.mesh.removeFromParent()
        this.sim = null
      }
      return
    }
    // Allocated up front, not on first contact, and drawn with no instances while idle so the
    // pipelines exist before any vehicle reaches the water.
    const tier = Math.max(0, Math.min(2, Math.round(graphicsLevel.value)))
    if (!this.sim || tier !== this.tier) this.allocate(tier)
    this.sim!.step(dt)
  }
  /**
   * A level changed out of view: allocate for it now, as update would on the next
   * frame, so the preparation draw submits the batches (drawn with no instances while idle) and
   * their pipelines exist before play. Leaving Minimal, they were not in the scene at all.
   */
  prepareClimb() {
    if (!waterSpray.value) return
    const tier = Math.max(0, Math.min(2, Math.round(graphicsLevel.value)))
    if (!this.sim || tier !== this.tier) this.allocate(tier)
  }
  /**
   * Just before the draw, after every system's update (WaterEffects.prepareWorldDraw): draw a
   * batch only when it has something to draw. A batch is shown while the simulation has changed
   * since the last pack (anything emitted this frame, by any system, before the draw) or the last
   * pack wrote instances, and hidden otherwise, so an idle batch no longer costs a draw call every
   * pass of every frame. Its pipelines are still built before play: it is drawn on the frame it is
   * allocated, by the gear warm-up whenever graphics change (registered by WaterEffects,
   * gear/warm.ts), and by covered entry (WaterEffects.precompileMeshes). A batch the warm-up
   * has exposed (one instance in an empty batch) is left as it is.
   */
  settleDrawn(): void {
    const sim = this.sim, drops = this.drops, foam = this.foam
    if (!sim || !drops || !foam) return
    const changed = this.packed !== sim.version
    shownWhen(drops.mesh, changed || this.drawnDrops > 0, this.drawnDrops)
    shownWhen(foam.mesh, changed || this.drawnFoam > 0, this.drawnFoam)
  }
  /** The spray's batches, for warm-ups and covered entry. */
  get meshes(): T.Mesh[] { return this.drops && this.foam ? [this.drops.mesh, this.foam.mesh] : [] }
  /** One vehicle this frame; `shape` says what touches the liquid (spraySim.ts WakeShape). */
  vehicle(id: string, position: T.Vector3, velocity: T.Vector3, submergedFraction: number, dt: number, shape?: WakeShape, touchdown = false, crossing?: boolean) {
    if (!waterSpray.value) {
      // Spray off: the water still ripples round a moving hull, and still takes the hole an entry makes.
      if (this.liquid !== 'lava') vehicleRipples(this.ripples, position, velocity, submergedFraction, dt, shape, crossing ? SpraySim.impact(velocity.x, Math.min(0, velocity.y), velocity.z) : -1, false)
      return crossing === true
    }
    if (!this.sim) this.allocate(Math.max(0, Math.min(2, Math.round(graphicsLevel.value))))
    const sim = this.sim!
    sim.wakeStrength = waterWakeStrength.value; sim.wakeWidth = waterWakeWidth.value; sim.bowSwell = waterBowSwell.value; sim.gravity = worldGravity.value; sim.foamWidth = waterWakeFoamWidth.value; sim.foamLife = waterWakeFoamLife.value; sim.trailStrength = waterWakeFoam.value
    sim.exitScale = waterSplashExit.value; sim.zorbBreach = waterSplashZorbBreach.value; sim.zorbBreachDepth = waterSplashZorbBreachDepth.value; sim.depthGain = waterSplashDepthGain.value
    const exitsBefore = sim.exits
    const leadsBefore = sim.leadingBreaches
    const trailsBefore = sim.trailingBreaches
    const transBefore = sim.transitionBursts
    const isLava = this.liquid === 'lava'
    sim.splashSheets = !isLava && waterSplashSheets.value
    sim.restrainedWake = !isLava && waterWakeLook.value === 1
    const entering = sim.vehicle(id, position.x, position.y, position.z, velocity.x, velocity.y, velocity.z, submergedFraction, dt, waterSprayScale.value * (isLava ? .7 : 1), shape, touchdown, crossing)
    if (isLava) return entering
    const breached = sim.exits > exitsBefore || sim.leadingBreaches > leadsBefore || sim.trailingBreaches > trailsBefore
    const transBurst = sim.transitionBursts > transBefore
    vehicleRipples(this.ripples, position, velocity, submergedFraction, dt, shape, entering ? sim.lastSplash : -1, breached, transBurst)
    return entering
  }
  /**
   * A splash where something that is not a vehicle hits the surface (a shot): the same crown,
   * column and foam ring as an entry at `speed` m/s straight down, with ripples on water.
   */
  /** A big body that is not a vehicle crossing the surface (a breaching whale shark, #717): as a vehicle entry of that mass and beam. */
  bodyEntry(position: T.Vector3, velocity: T.Vector3, halfBeam: number, mass: number) {
    if (this.liquid !== 'lava') {
      const v = velocity.length()
      this.ripples.splash(position.x, position.z, 2 + halfBeam * 1.5, waterRippleEffects.value * Math.min(3, .8 + v * .12))
    }
    if (!waterSpray.value) return
    if (!this.sim) this.allocate(Math.max(0, Math.min(2, Math.round(graphicsLevel.value))))
    this.sim!.bodyEntry(position.x, position.y, position.z, velocity.x, velocity.y, velocity.z, waterSprayScale.value, halfBeam, mass)
  }

  bodyFoam(position: T.Vector3, radius: number, ring = false) {
    if (!waterSpray.value || this.liquid === 'lava') return
    this.sim?.bodyFoam(position.x, position.y, position.z, radius, ring)
  }

  impact(position: T.Vector3, speed: number) {
    // Rings of ripples whether or not spray is drawn: a crater ringed by a raised lip.
    if (this.liquid !== 'lava' && Number.isFinite(speed)) {
      const v = Math.max(0, speed)
      this.ripples.splash(position.x, position.z, 1.2 + Math.min(3, v * .1), waterRippleEffects.value * Math.min(3, .6 + v * .1))
    }
    if (!waterSpray.value) return
    if (!this.sim) this.allocate(Math.max(0, Math.min(2, Math.round(graphicsLevel.value))))
    this.sim!.impact(position.x, position.y, position.z, 0, -Math.max(0, speed), 0, waterSprayScale.value * (this.liquid === 'lava' ? .7 : 1))
  }
  /**
   * A tyre skipping off the water (src/vehicles/skip.ts `WheelSkips`): a small splash fanned along
   * the tyre's travel and a ring of ripples at the tyre, so a buggy walking across the water on its
   * tyres leaves a mark at each touch. `into` and `along` are the tyre's speeds into and along the
   * surface (m/s), (`dx`, `dz`) its heading along it.
   */
  wheelSkip(position: T.Vector3, dx: number, dz: number, into: number, along: number) {
    const size = waterSplashWheel.value
    if (!(size > 0) || this.liquid === 'lava' || !Number.isFinite(into + along + dx + dz)) return
    // As hard as the tyre struck: mostly its speed into the water, with some of its speed along it.
    const level = Math.min(1.5, 0.35 + into * 0.25) * size
    const alongScaled = .315 * along
    const impact = Math.sqrt(into * into + alongScaled * alongScaled)
    this.ripples.splash(position.x, position.z, (.6 + Math.min(1.4, impact * .06)) * size, Math.min(2.5, .5 + impact * .07) * level)
    if (!waterSpray.value) return
    if (!this.sim) this.allocate(Math.max(0, Math.min(2, Math.round(graphicsLevel.value))))
    const h = Math.sqrt(dx * dx + dz * dz) || 1, v = along * .7
    const scaleH = v / h
    this.sim!.impact(position.x, position.y, position.z, dx * scaleH, -Math.max(0, into), dz * scaleH, waterSprayScale.value * .45 * level)
  }
  /**
   * Water a powered tyre flings off as it turns in the water: one drop (or a wisp of froth) at
   * `position`, moving at (`vx`, `vy`, `vz`). WaterEffects decides how many and where.
   */
  tyreDrop(position: T.Vector3, vx: number, vy: number, vz: number, size: number, wisp = false) {
    if (!waterSpray.value || this.liquid === 'lava') return
    if (!this.sim) this.allocate(Math.max(0, Math.min(2, Math.round(graphicsLevel.value))))
    this.sim!.fling(position.x, position.y, position.z, vx, vy, vz, size, waterSprayScale.value * waterTyreSpraySize.value, wisp)
  }
  /** A toe striking the surface. A slow wader raises only loose drops. */
  footfall(at:T.Vector3, yaw:number, side:number, speed:number) {
    if (!waterSpray.value || this.liquid==='lava' || !Number.isFinite(yaw+side+speed)) return
    if (speed>1) {
      if (!this.sim) this.allocate(Math.max(0, Math.min(2, Math.round(graphicsLevel.value))))
      this.sim!.footfall(at.x,at.y,at.z,yaw,side,speed,waterSprayScale.value)
      return
    }
    const c=Math.cos(yaw),s=Math.sin(yaw)
    for (let i=0;i<6;i++) {
      const back=.44+.28*i, across=side*(.14+i*.16)
      this.tyreDrop(at,-back*c+across*s,1.24+.25*(i%3),back*s+across*c,.027+i*.003)
    }
  }
  /** Water shaken off a wet body, with no disturbance underneath it. */
  shed(at:T.Vector3, yaw:number, strength:number) {
    if (!waterSpray.value || this.liquid==='lava' || !(strength>0) || !Number.isFinite(yaw+strength)) return
    if (!this.sim) this.allocate(Math.max(0, Math.min(2, Math.round(graphicsLevel.value))))
    const c=Math.cos(yaw),s=Math.sin(yaw)
    for (let i=0;i<Math.ceil(5*strength);i++) {
      const along=(.85+.3*i)*strength,across=(i%2 ? -.5 : .36)*strength
      this.sim!.fling(at.x,at.y,at.z,along*c+across*s,(1.15+.25*(i%3))*strength,
        -along*s+across*c,.028+.004*i,waterSprayScale.value,false,true)
    }
  }
  /** A little froth worked up where a tyre churns the water: a small, soft ripple. */
  tyreFoam(x: number, z: number, strength: number) {
    if (this.liquid === 'lava' || !(strength > 0)) return
    this.ripples.splash(x, z, .45, Math.min(.8, strength))
  }
  /** Wind-blown sunlit spume/mist lifted from a breaking surf crest near the camera. */
  crestMist(position: T.Vector3, vx: number, vy: number, vz: number, size: number) {
    if (!waterSpray.value || this.liquid === 'lava') return
    if (!this.sim) this.allocate(Math.max(0, Math.min(2, Math.round(graphicsLevel.value))))
    this.sim!.fling(position.x, position.y, position.z, vx, vy, vz, size, waterSprayScale.value, true)
  }
  /** The world moved by a whole tile under the player: move what spray has left behind with it. */
  shift(dx: number, dz: number) { this.sim?.shift(dx, dz) }
  /** Clear live droplets, foam rings, ripplets and wakes on world switch without discarding compiled batches. */
  clear() {
    if (!this.sim) return
    this.sim.clear()
    this.packed = this.sim.version
    this.drawnDrops = 0
    this.drawnFoam = 0
    if (this.drops) { this.drops.mesh.geometry.instanceCount = 0; this.drops.mesh.visible = false }
    if (this.foam) { this.foam.mesh.geometry.instanceCount = 0; this.foam.mesh.visible = false }
  }
  private release() {
    for (const mesh of [this.drops?.mesh, this.foam?.mesh]) if (mesh) {
      unregisterAcrossWater(mesh)
      mesh.removeFromParent()
      mesh.dispose()
      mesh.geometry.dispose()
      mesh.material.dispose()
    }
    this.drops = this.foam = null; this.sim = null; this.tier = -1
  }
  dispose() { this.release() }
}
