/** The same cut and specular response for spires, slabs and exposed crust. */
import { PhysicalLightingModel, Vector3, type NodeBuilder } from 'three/webgpu'
import { Fn, cameraViewMatrix, diffuseColor, float, glslFn, mix, normalView, positionViewDirection, renderGroup, roughness, smoothstep, uniform, vec3, vec4, wgslFn } from 'three/tsl'
import { skyAccessLight } from './caves/skyAccessNodes'
import { nightAmount, smoothstep as fade } from '../sky/skyMath'
import { compact } from '../../core/shaderF16'

type Signal = any // TSL node

export const FIRE_ROCK = [0x101222, 0x303754] as const
// Three r188 inherits the scene's 0.15 intensity whenever material.envMap
// is absent. Restore the sky's radiance before Fresnel on exposed glass.
// Keep this factor in one place for the terrain, spires and ramp caps.
// The terrain passes its bare fraction, so soil and moss retain the scene value.
const FIRE_REFLECTION = 1 / .15
const SUN = [1.05, 1, .99] as const

/** A fixed cleavage direction in world space. A cut varies slightly
 * from the next one, but stays put as the camera goes by. */
export function fireCut(plane: Signal) {
  const axis = cameraViewMatrix.mul(vec4(.8, 0, -.6, 0)).xyz
  const lean = plane.dot(axis).mul(3.7).add(.33).fract().sub(.5).abs().sub(.25)
  return { normal: plane.add(axis.mul(lean.mul(.13))).normalize(), roughness: lean.mul(.72) }
}

// Four corner sites compete by squared distance minus a weight. The
// common x² + z² cancels. A second, oblique set of faults groups the
// sites into plates. Ignore rivals on the same plate when measuring
// the gap. Those healed seams lose the change in slope and gloss too.
//
// The largest metres per pixel on the smooth hillside gives the short
// projected side. Fade the joint and tilt first. The body's value can
// outlast them because it cannot turn a sliver into a bright reflection.
// A secondary fracture that meets the boundary at less than 60 degrees
// heals into the adjacent shard. The squared dot tests either direction.
// At a three-way meeting, let the short return run into the next plate
// when both sides lead to the same neighbour.
//
// The two backends share this arithmetic. Keeping the local variables
// inside a single compact function matters for the phone shader budget.
const fracture = `
  vec2 a = p.xz + vec2(0.13,-0.19) * p.y;
  vec2 uv = (a + sin(a.yx * 0.125) * 2.6) * vec2(0.274,0.36);
  vec2 q = fract(uv);
  vec4 x = vec4(0.0,1.0,0.0,1.0) - vec4(q.x);
  vec4 z = vec4(0.0,0.0,1.0,1.0) - vec4(q.y);
  vec4 h = fract((x + vec4(uv.x)) * 0.14339 + (z + vec4(uv.y)) * 0.31971);
  vec4 w = fract(h * (h + vec4(19.19)) * 31.37);
  vec4 d = x*x + z*z - w * 0.874;
  float best = min(min(d.x,d.y),min(d.z,d.w));
  vec4 win = step(d,vec4(best));
  float pixels = (1.9 + 2.4*dot(w,win))/max(foot,0.001);
  float resolved = smoothstep(4.0,10.0,pixels);
  float body = smoothstep(1.5,5.5,pixels);
  float sharp = (1.0 - smoothstep(0.025,0.092,foot)) * resolved;

  vec2 g = uv * vec2(0.49,0.5) + uv.yx * vec2(0.17,-0.15);
  vec4 u = floor(vec4(g.x) + x*0.49 + z*0.17 + w*0.44);
  vec4 v = floor(vec4(g.y) + z*0.5 - x*0.15 - w*0.36);
  vec2 origin = vec2(dot(u,win),dot(v,win));
  vec4 ids = fract(u*0.3713 + v*0.2197);
  vec4 seeds = fract(ids*(ids + vec4(3.77))*17.23);
  float seed = dot(seeds,win);
  vec4 other = d + step(abs(seeds - vec4(seed)),vec4(0.00001))*4.0;
  float nextD = min(min(other.x,other.y),min(other.z,other.w));
  vec4 runner = step(other,vec4(nextD));
  float rival = dot(seeds,runner);
  vec4 remaining = other + runner*8.0;
  float third = min(min(remaining.x,remaining.y),min(remaining.z,remaining.w));
  float bend = dot(step(remaining,vec4(third)),step(abs(seeds-vec4(rival)),vec4(0.00001)));
  float join = bend*(1.0-smoothstep(0.12,0.58,third-best));
  float gap = (nextD - best)*1.53 + join*0.23;
  float high = step(rival,seed);

  vec2 r = g - origin - vec2(0.3,0.68);
  float turn = seed - 0.28;
  vec2 f = r + vec2(r.y,-r.x)*turn;
  vec2 wall = vec2(dot(x,runner-win),dot(z,runner-win));
  vec2 cut = vec2(0.49,0.17) + vec2(-0.15,0.5)*turn;
  vec2 axis = mix(cut,vec2(-cut.y,cut.x),step(abs(f.y),abs(f.x)));
  float cosine = dot(wall,axis);
  float acute = step(0.25*dot(wall,wall)*dot(axis,axis),cosine*cosine);
  float split = smoothstep(0.45,0.71,abs(fold) + 0.8*fract(seed*8.7)) * (1.0-acute*(1.0-smoothstep(0.1,0.73,gap)));
  float shard = min(abs(f.x),abs(f.y))*5.0;
  float edge = min(gap,shard + (1.0 - split)*0.42);
  float wedge = step(0.0,f.x*f.y);
  float lift = mix(high,wedge,step(shard,gap)*split);
  float joint = edge - (0.006 + 0.092*mix(fract((seed+rival)*11.7),0.3,step(shard,gap)) + fine*0.029);
  float aa = clamp(foot*0.5,0.019,0.14);
  float seam = (1.0 - smoothstep(-aa,aa,joint))*resolved;
  float bevel = 0.021 + 0.072*seed + mid*0.034;
  float rim = lift * sharp * smoothstep(0.0,0.032,joint) * (1.0 - smoothstep(0.016,max(0.03,bevel+0.04),joint)) * smoothstep(0.33,0.82,seed + mid);
  float shade = (1.0 - lift) * (1.0 - smoothstep(0.0,0.16,joint))*sharp;

  float t = a.x*0.82 - a.y*0.71 + mid*0.37 + 0.17*sin(0.63*a.y);
  float band = sin(t*29.0 + sin(t*7.1)*2.73 + seed*19.0) * sin(t*4.66) * sharp * smoothstep(0.58,0.8,fract(seed*17.3));
  float polish = (fract(seed*7.17)-0.5 + (wedge-0.5)*split*0.24)*body;
  vec2 tilt = sin(vec2(0.0,1.57) + vec2(seed*57.3)) * (0.033+0.06*polish);
  vec2 slope = tilt*resolved + vec2(rim*0.17);
  float tone = (1.0 + polish*0.85 + band*0.051 + rim*2.1)*(1.0 - seam*0.84)*(1.0 - shade*0.65)*(1.0 + fold*0.28);
  float facet = clamp(0.47 - polish*0.29 + fine*0.082 + band*0.012 + seam*0.35 - rim*0.37 - fold*0.055,0.16,0.89);
  float gloss = mix(0.53,facet,resolved);
  return vec4(slope,tone,gloss);
`
const fractureGL = glslFn(compact(`vec4 firePlate(vec3 p, float fine, float mid, float fold, float foot) {${fracture}}`))
// All locals are immutable. WGSL infers their types from the constructors.
const fractureGPU = wgslFn(compact(`fn firePlate(p: vec3<f32>, fine: f32, mid: f32, fold: f32, foot: f32) -> vec4<f32> {
  ${fracture.replace(/\b(?:float|vec[234]) /g, 'let ').replace(/\bvec([234])\(/g, 'vec$1f(')}
}`))

/** Relief in the lighting only. Reuse the ash grain and the footprint of
 * the smooth hillside so the native mesh cannot print through the glass. */
export function firePavement(p: Signal, plane: Signal, fine: Signal, mid: Signal, fold: Signal,
  foot: Signal) {
  const plate: Signal = Fn((_: unknown[], builder: Signal) => {
    const gpu = typeof builder.enableDirective === 'function' && builder.renderer?.backend?.isWebGPUBackend !== false
    const args = { p, fine, mid, fold, foot }
    return gpu ? fractureGPU(args) : fractureGL(args)
  })()
  const slab = plate.toVar()
  const normal = plane.add(cameraViewMatrix.mul(vec4(slab.x, 0, slab.y, 0)).xyz).normalize()
  return { normal, tone: slab.z, rough: slab.w, crack: smoothstep(.13, .45, slab.z).oneMinus() }
}

// Ash catches in the joints first. The same filtered ground grain that
// breaks up a deposit also nicks the moss edge. Only the chips need a
// separate scale. Lose them before a pixel spans their narrower side.
const ash = `
  vec2 q = p*11.8+vec2(grain);
  vec2 h = fract(floor(q)*vec2(0.317,0.673)+floor(q.yx)*vec2(0.736,0.279));
  vec2 d = fract(q)-0.22-h*0.56;
  float chip = (1.0-smoothstep(0.003,0.019,foot)) * (1.0-smoothstep(0.009,0.034,dot(d,d)+h.x*0.023));
  float grit = grain - chip*0.22;
  float cover = smoothstep(0.33,0.43,deposit*(1.0+joint*2.4)+grit*0.57);
  float growth = smoothstep(0.18,0.28,wet+joint*0.15+grit*0.62);
  float sand = clamp(0.012-wet*0.009+grit*0.026,0.005,0.027);
  vec3 loam = mix(vec3(sand),vec3(0.026,0.043,0.025)*(1.0+grit*1.7),growth);
  return vec4(loam+vec3(chip*(0.019+d.x*0.12)),cover);
`
const ashGL = glslFn(compact(`vec4 fireAsh(vec2 p, float foot, float deposit, float joint, float wet, float grain) {${ash}}`))
const ashGPU = wgslFn(compact(`fn fireAsh(p: vec2<f32>, foot: f32, deposit: f32, joint: f32, wet: f32, grain: f32) -> vec4<f32> {
  ${ash.replace(/\b(?:float|vec[234]) /g, 'let ').replace(/\bvec([234])\(/g, 'vec$1f(')}
}`))

export function fireSoil(p: Signal, foot: Signal, deposit: Signal, joint: Signal, wet: Signal, grain: Signal) {
  const colour: Signal = Fn((_: unknown[], builder: Signal) => {
    const gpu = typeof builder.enableDirective === 'function' && builder.renderer?.backend?.isWebGPUBackend !== false
    const args = { p: p.xz, foot, deposit, joint, wet, grain }
    return gpu ? ashGPU(args) : ashGL(args)
  })()
  return colour.toVar()
}

type Ground = { glass: Signal; kept: Signal; natural: Signal; sun: Vector3 }

// The hemisphere catches the bright horizon at dusk. Limit the scattered
// sky by elevation until starlight takes over. All faces share this curve.
function fireSky(sun: Vector3) {
  const value = new Vector3()
  return uniform(value).setGroup(renderGroup).onRenderUpdate(() => {
    const y = sun.y
    const night = nightAmount(y)
    const sky = skyAccessLight.groundLight
    // Roll off through sunset as the eye adapts, before the night curve.
    const daylight = .019 + .22 * Math.max(y, 0) + .067 * fade(.15, .35, y)
      + .062 * fade(-.07, .02, y)
    const level = Math.min(sky + skyAccessLight.bounce, daylight)
    return value.set(level * (1 - night) + sky * 1.52 * night, night, 1 - fade(.22, .71, y))
  })
}

class FireGlassLighting extends PhysicalLightingModel {
  private readonly glass: Signal
  private readonly kept: Signal
  private readonly nightPolish: Signal
  private readonly fill: Signal
  constructor(private readonly ground?: Ground) {
    super()
    this.glass = ground?.glass ?? float(1)
    this.kept = ground?.kept ?? float(1)
    this.fill = ground && fireSky(ground.sun)
    // Rough joints return no violet sheen.
    this.nightPolish = ground
      ? this.fill.y.mul(smoothstep(.23, .69, roughness).oneMinus())
      : float(0)
  }

  override ambientOcclusion(builder: NodeBuilder): void {
    super.ambientOcclusion(builder)
    if (!this.ground) return
    // The sky probe already includes horizon shade. Applying full cavity
    // occlusion to that again loses the grain of the rock in the shade.
    // Let the charcoal scatter some open sky in the low end of the
    // diffuse response. Leave the sun, specular sky and seams distinct.
    const { reflectedLight, ambientOcclusion } = (builder as Signal).context
    const sky = reflectedLight.indirectDiffuse
    const weights = vec3(.2126, .7152, .0722)
    const body = diffuseColor.rgb.dot(weights).clamp(0, .04).sqrt()
    // The glass mask already includes the natural surface and cave masks.
    // Their remainder is exposed soil. Fade its colour out under starlight.
    const lowSun = this.fill.z
    const soil = this.ground.natural.mul(this.kept).sub(this.glass).mul(this.fill.y.oneMinus())
    const level = this.fill.x
    const overcast = body.mul(level).mul(ambientOcclusion.mul(.27).add(.73))
    const light = sky.add(reflectedLight.directDiffuse).dot(weights)
    const lift = overcast.sub(light.mul(mix(.71, 1.12, lowSun))).max(0).mul(this.ground.natural).mul(this.kept)
    // Steep plates reflect the opposite bank. Carry the sky colour
    // through their existing diffuse fill as well as the reflection.
    const violet = vec3(.56, .08, 1.45).mul(this.nightPolish).mul(this.glass)
    // Ash and moss scatter their own colour. Keep the existing sheen
    // on bare rock and the full night response on every surface.
    // Green in excess of red distinguishes moss from neutral ash.
    const loam = diffuseColor.rgb.mul(vec3(8, 7.5, 9)).add(vec3(.165, .082, .088))
      .sub(vec3(6, 0, 0).mul(diffuseColor.g.sub(diffuseColor.r)))
    sky.addAssign(mix(vec3(.96, .96, 1.12).add(violet).mul(lift),
      loam.mul(level).mul(ambientOcclusion), soil))
  }

  override indirectSpecular(builder: NodeBuilder): void {
    // Reuse the filtered reflection. Leave irradiance, lamps and the
    // scene intensity alone. Three still applies Fresnel and occlusion.
    const { radiance } = (builder as Signal).context
    // Only a low sight line can catch the full horizon. A view down
    // onto the pavement sees the dark body beneath the polished skin.
    const grazing = smoothstep(.025, .30, normalView.dot(positionViewDirection).abs()).oneMinus()
    const face = vec3(1.45, .72, 2.8).mul(this.nightPolish).add(.12)
    const strength = this.ground ? mix(face, vec3(FIRE_REFLECTION), grazing.mul(grazing)) : float(FIRE_REFLECTION)
    radiance.mulAssign(mix(1, strength, this.glass))
    super.indirectSpecular(builder)
  }

  override direct(input: Signal, builder: NodeBuilder): void {
    if (!input.lightNode?.light?.isDirectionalLight) { super.direct(input, builder); return }
    const flash = vec3(0).toVar()
    super.direct({ ...input, reflectedLight: { ...input.reflectedLight, directSpecular: flash } }, builder)
    const weights = vec3(.2126, .7152, .0722)
    const incidence = normalView.dot(input.lightDirection).max(0)
    // The narrow polished lips catch the key. Coarse faces keep the
    // ordinary GGX lobe. Both use the key after the shadow test.
    const glint = input.lightColor.dot(weights).mul(incidence).mul(roughness.oneMinus().pow(10)).mul(.43)
    const shine = flash.dot(weights)
    const warm = vec3(...SUN).mul(this.ground ? shine.mul(.093).add(glint.mul(.35)) : shine.add(glint))
    input.reflectedLight.directSpecular.addAssign(mix(flash, warm, this.glass).mul(this.kept))
  }
}

export const fireSpecular = (ground?: () => Ground) => Object.assign(
  () => new FireGlassLighting(ground?.()), { frontFacesOnly: true },
)
