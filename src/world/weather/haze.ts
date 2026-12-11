/**
 * The haze field: one model of the air's haze that everything reads, so the fog on terrain,
 * the sky's horizon band and (later) the sun shafts and headlight cones agree on where the
 * haze is and what colour it is.
 *
 * Density, per metre, at a point h metres above the sea:
 *
 *   sigma(h) = d * exp(-h / H)  +  a * exp(-h / Ha)
 *
 * the planet's height haze (weather.hazeDensity d, weather.hazeHeight H, src/world/weather/fog.ts)
 * and the thin aerial layer (a, Ha). Terrain takes it through the scene fog (fog.ts, closed form
 * along each view ray). The sky takes it here, as a band at the horizon: a sky ray grazing the
 * small curved planet passes through the lowest, densest air for a long way, so near the
 * horizon the sky fades into the same haze colour that distant land and sea fade into. Without
 * it the land took the haze while the sky above it did not, and the planet's edge was a hard
 * line (the owner, 18 November 2026: "blend the horizons of our little marble planets").
 *
 * Colour: the sky's own directional horizon colours (toward the sun, beside it, away from it;
 * Environment), shifted toward the planet's haze tint at constant brightness. One function
 * for the fog node and the sky band, so the two can never drift apart.
 */
import { defineParam } from '../../../shared/params'
import { Fn, If, dot, exp, float, max, min, mix, pow, smoothstep, sqrt, vec2, vec3, wgslFn } from 'three/tsl'
import { enableF16, useShaderF16 } from '../../core/shaderF16'

type N = any // TSL node

/**
 * How strongly the sky takes the haze at its horizon. 1 is the haze the sky ray really
 * crosses; 0 the sky as it was (a hard edge where the land's haze stops).
 */
export const horizonHaze = defineParam({ id: 'weather.horizonHaze', label: 'Haze at the sky\'s horizon', group: 'Weather', scope: 'world', default: 1, min: 0, max: 2, step: 0.05 })

/** Rec. 709 luminance weights. */
const LUM = [0.2126, 0.7152, 0.0722] as const

/** The directional haze colour's inputs, as nodes: the sky's horizon colours and the sun's bearing. */
export interface HazeColourInputs {
  toward: N; side: N; away: N
  /** Unit vector of the sun's bearing on the ground plane. */
  sunXZ: N
  /** Power of the glow toward the sun (narrow at a low sun). */
  lobe: N
  /** Precomputed CPU deltas (toward - side, away - side) when provided. */
  towardDelta?: N
  awayDelta?: N
  /** Share of the sun-ward glow the air at this pixel takes (1 open air; see Environment). */
  mid?: N
  lit?: N
}

const hazeDirectionalF16 = wgslFn(`
fn hazeDirectionalF16(
  viewV : vec3<f32>, elev : f32, hasMid : f32,
  midCol : vec3<f32>, sideCol : vec3<f32>,
  sunXZ : vec2<f32>, lobe : f32,
  towardDelta : vec3<f32>, awayDelta : vec3<f32>
) -> vec3<f32> {
  if (hasMid > 0.5 && elev >= 0.35) { return midCol; }
  var out = vec3<f16>(sideCol);
  let c = dot(viewV.xz, sunXZ);
  if (c > 0.05) {
    var lobeW : f32;
    if (lobe <= 4.001) {
      let c2 = c * c;
      lobeW = c2 * c2;
    } else {
      lobeW = pow(c, lobe);
    }
    out = out + vec3<f16>(towardDelta) * f16(lobeW);
  } else if (c < -0.001) {
    out = out + vec3<f16>(awayDelta) * f16(-c);
  }
  if (hasMid > 0.5 && elev > 0.03) {
    return vec3<f32>(mix(out, vec3<f16>(midCol), f16(smoothstep(0.03, 0.35, elev))));
  }
  return vec3<f32>(out);
}
`)

/**
 * The haze colour toward a unit view direction, before the tint. The horizontal part of the
 * view is used as it is, not normalised: a view looking down at the ground near the camera
 * points nowhere near the sun and takes the neutral side colour.
 */
export function hazeDirectionalColour(view: N, u: HazeColourInputs, horizonY?: N): N {
  const evalHorizon = (viewV: N) => {
    const out = (u.side as N).toVar() as N
    const c = vec2(viewV.x, viewV.z).dot(u.sunXZ).toVar() as N
    // Match Environment.ts: 0.05^4 = 6.25e-6 is invisible, skipping pow() near perpendicular.
    If(c.greaterThan(0.05), () => {
      const lobeW = float(0).toVar() as N
      // Daytime lobe == 4: two squarings replace exp2/log2 pow() across sunward sky haze pixels.
      If((u.lobe as N).lessThanEqual(4.001), () => {
        const c2 = c.mul(c).toVar()
        lobeW.assign(c2.mul(c2))
      }).Else(() => {
        lobeW.assign(pow(c, u.lobe))
      })
      const towardW = u.lit ? lobeW.mul(u.lit) : lobeW
      out.addAssign((u.towardDelta ?? u.toward.sub(u.side)).mul(towardW))
    }).ElseIf(c.lessThan(-0.001), () => {
      out.addAssign((u.awayDelta ?? u.away.sub(u.side)).mul(c.negate()))
    })
    return out
  }
  return Fn((_: unknown[], builder: N) => {
    const viewV = vec3(view).toVar() as N
    if (!u.lit && useShaderF16(builder)) {
      enableF16(builder)
      return hazeDirectionalF16({
        viewV,
        elev: horizonY ?? viewV.y,
        hasMid: float(u.mid ? 1 : 0),
        midCol: u.mid ?? vec3(0),
        sideCol: u.side,
        sunXZ: u.sunXZ,
        lobe: u.lobe,
        towardDelta: u.towardDelta ?? u.toward.sub(u.side),
        awayDelta: u.awayDelta ?? u.away.sub(u.side),
      })
    }
    if (!u.mid) return evalHorizon(viewV)
    const elev = (horizonY ?? viewV.y).toVar() as N
    const res = vec3(0).toVar() as N
    // Above elev >= 0.35 the horizon-to-mid ramp is 1, so skip directional dot and pow().
    If(elev.greaterThanEqual(0.35), () => {
      res.assign(u.mid)
    }).Else(() => {
      const horizon = evalHorizon(viewV)
      // All downward-looking terrain/ocean/road/vehicle pixels have elev <= 0.03: skip smoothstep and vec3 mix.
      If(elev.greaterThan(0.03), () => {
        res.assign(mix(horizon, u.mid, smoothstep(0.03, 0.35, elev)))
      }).Else(() => {
        res.assign(horizon)
      })
    })
    return res
  })() as N
}

/** Shift `color` toward `tint`'s hue at `amount`, keeping its brightness. */
export function hazeTinted(color: N, tint: N, amount: N, tintNorm?: N): N {
  return Fn(() => {
    const baseCol = vec3(color).toVar() as N
    const out = vec3(baseCol).toVar() as N
    If((amount as N).greaterThan(0.001), () => {
      const w = vec3(...LUM)
      const lum = dot(baseCol, w) as N
      // When tintNorm (= tint / max(dot(tint, LUM), 0.05)) is precomputed on CPU, skip dot/max/div.
      const tinted = tintNorm ? tintNorm.mul(lum) : tint.mul(lum.div(max(dot(tint, w), 0.05)))
      out.assign(mix(baseCol, tinted, amount))
    })
    return out
  })() as N
}

/** The haze numbers a sky ray needs, as nodes (Environment writes them each frame). */
export interface SkyHazeInputs {
  /** Height haze at sea level (per metre) and its scale height. */
  density: N; height: N
  /** Aerial layer at sea level (per metre) and its scale height. */
  aerialDensity: N; aerialHeight: N
  /** Optional CPU-precomputed density * exp(-max(camAbove, 0) / height) per layer. */
  camDensity?: N; camAerialDensity?: N
  /** Optional CPU-precomputed height * invR * (8 / pi) per layer. */
  curvedK?: N; aerialCurvedK?: N
  /** The camera's height above the sea. */
  camAbove: N
  /** 1 / the drawn planet radius (0 for a flat world). */
  invR: N
  /** Optional uniform exponential-squared fog density matched from heightFog. */
  uniformDensity?: N
}

/** Sky directions (sine of elevation) above which the band is faded to nothing. */
export const SKY_HAZE_TOP = 0.85
export const SKY_HAZE_REACH = 20000

// Approximate the integral of exp(-(s*y + s*s/(2R))/H). The denominator
// matches the Gaussian tangent column and the plane-parallel zenith column.
export function skyHazeDepth(dir: N, u: SkyHazeInputs, horizonY?: N): N {
  return Fn(() => {
    // Anchor sky haze to the curved planet's dipped horizon (skyY) when provided (#496) so no
    // horizontal dir.y = 0 shelf floats across the sky at altitude.
    const y = max(horizonY ?? dir.y, 0).toVar()
    const y2 = y.mul(y).toVar()
    const column = (height: N, density: N, camDensity?: N, curvedK?: N) => Fn(() => {
      const out = float(0).toVar()
      const effDensity = camDensity ?? density
      // Uniform guard skips both curved and flat column paths when layer density is 0,
      // and skips flat-world exp/div on curved planets (u.invR > 0).
      If(effDensity.greaterThan(1e-7), () => {
        const spanOut = float(0).toVar()
        If(u.invR.greaterThan(0), () => {
          const k = curvedK ?? height.mul(u.invR).mul(8 / Math.PI)
          const twoSlope = y.add(sqrt(y2.add(k)))
          spanOut.assign(min(height.mul(2).div(max(twoSlope, 2e-9)), float(SKY_HAZE_REACH)))
        }).Else(() => {
          const flatExponent = y.mul(SKY_HAZE_REACH).div(height).toVar()
          If(flatExponent.lessThan(0.001), () => {
            spanOut.assign(float(SKY_HAZE_REACH).mul(float(1).sub(flatExponent.mul(0.5))))
          }).Else(() => {
            spanOut.assign(height.div(max(y, 1e-9)).mul(float(1).sub(exp(flatExponent.negate()))))
          })
        })
        out.assign(camDensity ? camDensity.mul(spanOut) : density.mul(exp(max(u.camAbove, 0).div(height).negate())).mul(spanOut))
      })
      return out
    })()
    const total = column(u.height, u.density, u.camDensity, u.curvedK)
      .add(column(u.aerialHeight, u.aerialDensity, u.camAerialDensity, u.aerialCurvedK)).toVar()
    if (u.uniformDensity) {
      If(u.uniformDensity.greaterThan(1e-7), () => {
        // Smooth C-infinity floor instead of hard max(y, 0.08) kink (#496).
        const smoothY = sqrt(y2.add(0.08 * 0.08))
        const fogSpan = min(float(2800), float(420).div(smoothY.add(0.04)))
        const uni = fogSpan.mul(u.uniformDensity).toVar()
        total.addAssign(uni.mul(uni))
      })
    }
    return total
  })()
}

/** CPU twin of skyHazeDepth, for tests. */
export function skyHazeDepthCpu(dirY: number, u: { density: number; height: number; aerialDensity: number; aerialHeight: number; camAbove: number; invR: number; uniformDensity?: number }): number {
  const y = Math.max(dirY, 0)
  const column = (height: number, density: number) => {
    const slope = (y + Math.sqrt(y * y + height * u.invR * 8 / Math.PI)) / 2
    const flatExponent = y * SKY_HAZE_REACH / height
    const flatSpan = flatExponent < 0.001 ? SKY_HAZE_REACH * (1 - flatExponent / 2) : -Math.expm1(-flatExponent) * height / y
    const span = u.invR > 0 ? Math.min(height / slope, SKY_HAZE_REACH) : flatSpan
    return density * Math.exp(-Math.max(u.camAbove, 0) / height) * span
  }
  const uni = Math.min(2800, 420 / (Math.max(dirY, 0.08) + 0.04)) * (u.uniformDensity ?? 0)
  return column(u.height, u.density) + column(u.aerialHeight, u.aerialDensity) + uni * uni
}

/** The share of a sky ray's colour the haze replaces: 1 - exp(-tau), scaled by weather.horizonHaze. */
export function skyHazeAmount(tau: N, strength: N): N {
  return Fn(() => {
    const out = float(0).toVar()
    const x = tau.mul(strength).toVar()
    If(x.greaterThan(1e-6), () => {
      out.assign(float(1).sub(exp(x.negate())))
    })
    return out
  })()
}
