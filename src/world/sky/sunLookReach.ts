/**
 * How far round the sky the sun's look reaches (issue 492). Pure numbers, no renderer imports:
 * the sky shader (AlienSkyMesh, the sun's look block) and the tests read the same values.
 *
 * The sun's look (sky.sunLook: the core, the bloom, the air's corona and wide dust lobe and the
 * slow fans of the physical sun) used to be drawn only where the view was within a right angle of
 * the sun (cosTheta > 0) and its chord distance under 5.5. In dusty air the corona is widened up to
 * four times (sunOptics.coronaWidth), and the wide lobe and the fans were still a large share of
 * their peak at both of those lines. The sky stopped them there: a straight edge down the sky
 * along the great circle 90 degrees from the sun, lit on the sun's side, darker and starry on the
 * other, tilted by the sun's height. Now every part of the look fades out by the angle from the
 * sun, whole within SUN_LOOK_FULL_DEG and gone at SUN_LOOK_GONE_DEG, so nothing cuts off.
 */

const DEG = Math.PI / 180
/** Within this angle of the sun its look is drawn whole, as shipped. */
export const SUN_LOOK_FULL_DEG = 50
/** Past this angle there is none of it. */
export const SUN_LOOK_GONE_DEG = 105
export const SUN_LOOK_FULL_COS = Math.cos(SUN_LOOK_FULL_DEG * DEG)
export const SUN_LOOK_GONE_COS = Math.cos(SUN_LOOK_GONE_DEG * DEG)

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x)
/** The look's share toward a view `cosTheta` (cosine of the angle from the sun): 1 near the sun, 0 far round, smooth between. */
export function sunLookWindow(cosTheta: number): number {
  const t = clamp01((cosTheta - SUN_LOOK_GONE_COS) / (SUN_LOOK_FULL_COS - SUN_LOOK_GONE_COS))
  return t * t * (3 - 2 * t)
}

export interface SunLookTerms {
  /** 1 / sky.sunSize: the look's distances are measured in it (terminatorU.sunLook.w). */
  lookW: number
  /** The air's corona: 1 / coronaWidth, its strength and the wide lobe's (sky.sunPhysA x, y, z). */
  physX: number; corona: number; lobe: number
  /** The core and the rays' gains (terminatorU.sunLook y and z). */
  glow: number; rays: number
}

/**
 * The physical sun's look (sky.sunLook 4) toward `cosTheta`, as one brightness: the CPU mirror of
 * the shader's sum of the eye's core and skirt, the air's corona and wide lobe, and the fans at their
 * brightest, times the window. The shader adds the same terms per channel with their tints; the
 * ice halo is not included (it is its own ring, set by its own angle).
 */
export function sunLookEnvelope(cosTheta: number, t: SunLookTerms): number {
  if (!(cosTheta > SUN_LOOK_GONE_COS)) return 0
  const d = Math.sqrt(Math.max(2 - 2 * cosTheta, 0)) * t.lookW / 0.34
  const core = Math.exp(-9 * d) * 0.35 + 0.005 / (d * d * 8 + 0.05)
  const dw = d * t.physX
  const corona = (Math.exp(-2.2 * dw) * 0.16 + 0.006 / (dw * dw + 0.12)) * t.corona
  const lobe = Math.exp(-0.9 * dw) * 0.07 * t.lobe
  let fans = 0
  if (t.corona > 0.0005) {
    const rT = clamp01((d - 0.02) / 0.3)
    fans = 1.15 * Math.exp(-d * t.physX) * rT * rT * (3 - 2 * rT) * Math.min(t.corona, 1.5) * 0.35
  }
  return sunLookWindow(cosTheta) * (t.glow * (core + corona + lobe) + t.rays * fans)
}
