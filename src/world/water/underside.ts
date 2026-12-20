/**
 * The water's underside seen from below (#785): Snell's window and the mirror round it.
 *
 * What the owner saw (v26.12.2000, Orrara, 14 m down looking up): "Why is this a view of above
 * from below the waters level so ridiculously regular?" The window was a smooth circle with a soft
 * white ring and the sky inside it barely bent. It was drawn from the view direction alone: a 4
 * degree smoothstep at a 66 degree cone, a fixed white band painted round it, and a wave normal
 * that on a calm lake hardly tilts. Real water breaks all three.
 *
 * What is drawn now, per pixel of the underside:
 *  - The surface normal is the waves' plus a capillary and a wind-ripple layer driven by the
 *    water's own `water.ripple` and `water.chop`, each layer faded before it is smaller than a
 *    pixel (the footprint), so the far surface does not shimmer.
 *  - The window is where a ray from the eye can leave the water: the angle to that normal under the
 *    critical angle (`water.underTirAngle`, 48.6 degrees for water to air), its edge as sharp as the
 *    pixel allows. Red leaves at a slightly wider angle than blue, so the edge carries a thin
 *    coloured fringe where the ripples cross it.
 *  - The light through it is split by the exact water-to-air Fresnel terms: transmission falls to
 *    nothing at the critical angle, so the edge darkens into the mirror instead of glowing.
 *  - Inside, the sky is seen along the refracted ray: zenith blue overhead, the bright haze of the
 *    horizon compressed into the rim, the sun where the refracted ray finds it. The captured sky
 *    (the scene copy, with its clouds) shows through in the middle of the window, where it lies.
 *  - Outside is total internal reflection of the water below: bright where the reflected ray runs
 *    level through the lit water, dark where it looks down. The ripples turn it into ribbons.
 *
 * No texture is sampled. Everything here runs only for underside pixels (faceDirection < 0).
 */
import { Fn, cos, dot, float, max, min, mix, pow, sin, smoothstep, sqrt, vec3, vec4, wgslFn } from 'three/tsl'
import { enableF16, useShaderF16 } from '../../core/shaderF16'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Refractive index of water; red and blue for the coloured edge (about 1.331 and 1.343). */
export const WATER_IOR = 1.333
const IOR_RED = 1.331, IOR_BLUE = 1.343
/** Cosine-offsets of red and blue's critical angles from the middle one. */
const CRIT = (n: number) => Math.cos(Math.asin(1 / n))
export const DISPERSION_COS = { red: CRIT(IOR_RED) - CRIT(WATER_IOR), blue: CRIT(IOR_BLUE) - CRIT(WATER_IOR) }

/**
 * The slope (x, z) the underside's ripples add at world point `p`, time `t`. `strength` is
 * water.ripple, `chop` water.chop, `footprint` the metres a pixel covers there. Two layers: a
 * capillary one (about 0.5 to 1.2 m) and a wind-ripple one (about 2 to 4 m), each three waves in
 * directions that share no lattice, their phase bent by a slow field and by the swell under them
 * so they never line up into a grid. `.z` of the result is how much the normal turns across one
 * pixel (its slope times its wavenumber times the footprint), for the window's edge width.
 */
function undersideRippleSlopeTsl(p: N, t: N, swell: { x: N; z: N }, strength: N, chop: N, footprint: N): N {
  const amp = float(0.035).add(strength.mul(0.07)).add(chop.mul(0.06)).toVar()
  const fadeFine = float(1).sub(smoothstep(0.07, 0.22, footprint)).toVar()
  const fadeWide = float(1).sub(smoothstep(0.35, 1.1, footprint)).toVar()
  // The slow bend: one sine pair over tens of metres, plus the swell's own slope.
  const bend = sin(p.x.mul(0.137).add(p.z.mul(0.211)).add(t.mul(0.21))).mul(1.7)
    .add(sin(p.z.mul(0.173).sub(p.x.mul(0.097)).sub(t.mul(0.17))).mul(1.3))
    .add(swell.x.mul(9)).add(swell.z.mul(-7)).toVar()
  const fine = cos(vec3(4.9, -2.4, 6.8).mul(p.x).add(vec3(1.3, 7.6, -9.4).mul(p.z))
    .add(vec3(t.mul(-2.15), t.mul(3.05), t.mul(-3.81))).add(bend)).mul(vec3(0.095, 0.08, 0.055)).toVar()
  const wide = cos(vec3(1.71, -0.83, 2.37).mul(p.x).add(vec3(0.62, 2.29, -1.18).mul(p.z))
    .add(vec3(t.mul(-0.93), t.mul(1.21), t.mul(-1.47))).add(bend.mul(0.6))).mul(vec3(0.17, 0.13, 0.1)).toVar()
  const sx: N = fine.x.mul(0.96).sub(fine.y.mul(0.30)).add(fine.z.mul(0.58)).mul(fadeFine)
    .add(wide.x.mul(0.93).sub(wide.y.mul(0.38)).add(wide.z.mul(0.71)).mul(fadeWide))
  const sz: N = fine.x.mul(0.26).add(fine.y.mul(0.95)).sub(fine.z.mul(0.81)).mul(fadeFine)
    .add(wide.x.mul(0.36).add(wide.y.mul(0.92)).sub(wide.z.mul(0.7)).mul(fadeWide))
  const turn: N = amp.mul(footprint).mul(fadeFine.mul(8.5).add(fadeWide.mul(2.6)))
  return vec3(sx.mul(amp), sz.mul(amp), turn)
}

export interface UndersideInputs {
  /** Unit ray from the eye to this point of the surface (pointing up through it). */
  lookUp: N
  /** Unit surface normal, pointing up out of the water, ripples included. */
  normal: N
  /** Cosine of the critical angle (water.underTirAngle). */
  critCos: N
  /** Least half-width of the window's edge, as a cosine (water.underWindowSoftness). */
  minEdge: N
  /**
   * How much the angle to the normal changes across one pixel, in cosine: the edge is never
   * sharper than that, so it does not alias. (Not a screen derivative: this runs in the
   * underside's branch, where derivatives are not allowed.)
   */
  pixelCos: N
  sunDir: N
  sunCol: N
  shallow: N
  deep: N
  /** Daylight on the water (0 at night). */
  dayLight: N
}

/**
 * The underside's colour and how much of the captured sky shows through it: vec4(rgb, seeThrough),
 * where seeThrough feeds the surface opacity as `mix(1, underWindowOpacity, seeThrough)`.
 */
function undersideShadeTsl(o: UndersideInputs): N {
  const cosI = dot(o.lookUp, o.normal).toVar()
  // The edge as sharp as the pixel allows.
  const edge = max(o.pixelCos, o.minEdge).toVar()
  const winR = smoothstep(o.critCos.add(DISPERSION_COS.red).sub(edge), o.critCos.add(DISPERSION_COS.red).add(edge), cosI)
  const winG = smoothstep(o.critCos.sub(edge), o.critCos.add(edge), cosI).toVar()
  const winB = smoothstep(o.critCos.add(DISPERSION_COS.blue).sub(edge), o.critCos.add(DISPERSION_COS.blue).add(edge), cosI)
  const win = vec3(winR, winG, winB).toVar()
  // Snell: the refracted ray into the air, and the exact Fresnel transmission from water to air.
  const n = WATER_IOR
  const sinT2 = float(n * n).mul(float(1).sub(cosI.mul(cosI))).toVar()
  const cosT = sqrt(max(float(1).sub(sinT2), 0)).toVar()
  const rs = cosI.mul(n).sub(cosT).div(cosI.mul(n).add(cosT).max(1e-5))
  const rp = cosT.mul(n).sub(cosI).div(cosT.mul(n).add(cosI).max(1e-5))
  const fresnel = rs.mul(rs).add(rp.mul(rp)).mul(0.5).min(1).toVar()
  const transmit = win.mul(float(1).sub(fresnel)).toVar()
  const refracted = o.lookUp.mul(n).add(o.normal.mul(cosT.sub(cosI.mul(n)))).toVar()
  const elevation = refracted.y.max(0).toVar()
  // The sky along the refracted ray: haze at the horizon (compressed into the rim), blue overhead.
  const horizonHaze = vec3(0.78, 0.87, 0.93)
  const zenith = vec3(0.31, 0.6, 0.9)
  const sky = mix(horizonHaze, zenith, smoothstep(0.02, 0.55, elevation)).toVar()
  const toSun = max(dot(refracted.normalize(), o.sunDir), 0).toVar()
  const sun = o.sunCol.mul(pow(toSun, 900).mul(14).add(pow(toSun, 24).mul(0.35))).mul(smoothstep(-0.05, 0.1, o.sunDir.y))
  // Outside: the water below, mirrored. Level reflected rays run through lit water; steep ones look into the dark.
  const reflected = o.lookUp.sub(o.normal.mul(cosI.mul(2))).toVar()
  // The band is narrow, so the ripples' small turns of the reflected ray read as ribbons of light.
  const mirror = mix(o.deep.mul(0.75), o.shallow.mul(0.68), smoothstep(-0.62, -0.12, reflected.y)).toVar()
  const rgb = sky.add(sun).mul(transmit).add(mirror.mul(vec3(1).sub(transmit))).mul(o.dayLight)
  // The captured sky shows where it truly lies: the middle of the window. Near the rim the refracted
  // rays graze the horizon, which the copy does not hold; the analytic haze stands there.
  const seeThrough = winG.mul(float(1).sub(fresnel)).mul(smoothstep(0.18, 0.5, elevation))
  return vec4(rgb, min(seeThrough, 1))
}

// The same two functions as one compact f16 WGSL body each, for WebGPU devices with shader-f16
// (the phone's water shader has a size budget: tests/water/mobile-sea-tier.test.ts).
const undersideRippleF16 = wgslFn(`
fn undersideRippleF16(p : vec3<f32>, t : f32, swell : vec2<f32>, strength : f32, chopIn : f32, footprint : f32) -> vec3<f32> {
  let amp = 0.035 + strength * 0.07 + chopIn * 0.06;
  let fadeFine = 1.0 - smoothstep(0.07, 0.22, footprint);
  let fadeWide = 1.0 - smoothstep(0.35, 1.1, footprint);
  let bend = sin(p.x * 0.137 + p.z * 0.211 + t * 0.21) * 1.7 + sin(p.z * 0.173 - p.x * 0.097 - t * 0.17) * 1.3 + swell.x * 9.0 - swell.y * 7.0;
  let fine = vec3<f16>(cos(vec3<f32>(4.9, -2.4, 6.8) * p.x + vec3<f32>(1.3, 7.6, -9.4) * p.z + vec3<f32>(-2.15, 3.05, -3.81) * t + bend)) * vec3<f16>(0.095h, 0.08h, 0.055h);
  let wide = vec3<f16>(cos(vec3<f32>(1.71, -0.83, 2.37) * p.x + vec3<f32>(0.62, 2.29, -1.18) * p.z + vec3<f32>(-0.93, 1.21, -1.47) * t + bend * 0.6)) * vec3<f16>(0.17h, 0.13h, 0.1h);
  let ff = f16(fadeFine);
  let fw = f16(fadeWide);
  let sx = dot(fine, vec3<f16>(0.96h, -0.30h, 0.58h)) * ff + dot(wide, vec3<f16>(0.93h, -0.38h, 0.71h)) * fw;
  let sz = dot(fine, vec3<f16>(0.26h, 0.95h, -0.81h)) * ff + dot(wide, vec3<f16>(0.36h, 0.92h, -0.7h)) * fw;
  return vec3<f32>(f32(sx) * amp, f32(sz) * amp, amp * footprint * (fadeFine * 8.5 + fadeWide * 2.6));
}
`)

const undersideShadeF16 = wgslFn(`
fn undersideShadeF16(lookUp : vec3<f32>, normal : vec3<f32>, critCos : f32, minEdge : f32, pixelCos : f32,
  sunDir : vec3<f32>, sunCol : vec3<f32>, shallow : vec3<f32>, deep : vec3<f32>, dayLight : f32) -> vec4<f32> {
  let cosI = dot(lookUp, normal);
  let edge = max(pixelCos, minEdge);
  let c = vec3<f32>(critCos + -0.001281, critCos, critCos + 0.006284);
  let win = smoothstep(c - vec3<f32>(edge), c + vec3<f32>(edge), vec3<f32>(cosI));
  let sinT2 = 1.776889 * (1.0 - cosI * cosI);
  let cosT = sqrt(max(1.0 - sinT2, 0.0));
  let rs = (cosI * 1.333 - cosT) / max(cosI * 1.333 + cosT, 1e-5);
  let rp = (cosT * 1.333 - cosI) / max(cosT * 1.333 + cosI, 1e-5);
  let fresnel = min((rs * rs + rp * rp) * 0.5, 1.0);
  let transmit = vec3<f16>(win * (1.0 - fresnel));
  let refracted = lookUp * 1.333 + normal * (cosT - cosI * 1.333);
  let elevation = max(refracted.y, 0.0);
  let sky = mix(vec3<f16>(0.78h, 0.87h, 0.93h), vec3<f16>(0.31h, 0.6h, 0.9h), f16(smoothstep(0.02, 0.55, elevation)));
  let toSun = max(dot(normalize(refracted), sunDir), 0.0);
  let sun = vec3<f16>(sunCol * ((pow(toSun, 900.0) * 14.0 + pow(toSun, 24.0) * 0.35) * smoothstep(-0.05, 0.1, sunDir.y)));
  let reflY = lookUp.y - normal.y * cosI * 2.0;
  let mirror = mix(vec3<f16>(deep) * 0.75h, vec3<f16>(shallow) * 0.68h, f16(smoothstep(-0.62, -0.12, reflY)));
  let rgb = ((sky + sun) * transmit + mirror * (vec3<f16>(1.0h) - transmit)) * f16(dayLight);
  return vec4<f32>(vec3<f32>(rgb), min(win.y * (1.0 - fresnel) * smoothstep(0.18, 0.5, elevation), 1.0));
}
`)

/** See undersideRippleSlopeTsl. Returns vec3(slope x, slope z, normal turn across a pixel). */
export function undersideRippleSlope(p: N, t: N, swell: { x: N; z: N }, strength: N, chop: N, footprint: N): N {
  return Fn((_: unknown[], builder: N) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      return undersideRippleF16({ p, t, swell: vec3(swell.x, swell.z, 0).xy, strength, chopIn: chop, footprint })
    }
    return undersideRippleSlopeTsl(p, t, swell, strength, chop, footprint)
  })()
}

/** See undersideShadeTsl. vec4(rgb, seeThrough). */
export function undersideShade(o: UndersideInputs): N {
  return Fn((_: unknown[], builder: N) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      return undersideShadeF16({ ...o })
    }
    return undersideShadeTsl(o)
  })()
}
