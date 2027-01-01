/**
 * Procedural translucent multi-band ice rings for Glacial (Sylnathea) in the Galaxy Lobby (#1678).
 *
 * Matches the in-world ringed sky aesthetic (#1671, AlienSkyMesh.ts) with 100% analytical GLSL
 * ray-plane intersection inside the existing Galaxy fragment pass:
 *   - 0 external textures, 0 extra render passes, 0 extra draw calls.
 *   - Inner soft C-ring veil, bright concentric B-ring ringlets, crisp dark Cassini division,
 *     luminous outer A-ring with Encke ripple, and soft antialiased edges.
 *   - Exact 3D depth occlusion (`tRing < nearest`) so the back arc passes behind Glacial and
 *     the front arc crosses cleanly over Glacial's icy globe.
 *   - Real 3D planet shadow cast across the back ring arc from the central lobby sun at (0, 0, 0),
 *     plus delicate ring-shadow bands projected onto Glacial's sunlit hemisphere.
 */

/** Scale only the lobby globe and its rings. Keep the orbital sky geometry unchanged. */
export const GLACIAL_LOBBY_SCALE = 0.66

export function glacialLobbyScale(id?: string): number {
  return id?.split('~')[0] === 'ice' ? GLACIAL_LOBBY_SCALE : 1
}

/** Inner and outer ring radii in multiples of Glacial's drawn globe radius. */
export const GLACIAL_RING_INNER = 1.28
export const GLACIAL_RING_OUTER = 2.28

/** Cassini division and Encke ripple centres (in multiples of Glacial's globe radius). */
export const GLACIAL_RING_CASSINI = 1.91
export const GLACIAL_RING_ENCKE = 2.15

/** Natural axial tilt of Glacial's ring plane (24 degrees, squarely within 22 to 26 deg). */
export const GLACIAL_RING_TILT_DEG = 24
export const GLACIAL_RING_TILT_RAD = (GLACIAL_RING_TILT_DEG * Math.PI) / 180

/** Fixed inertial azimuth of the ring plane pole so resting and selected views read as a graceful 3D ellipse. */
export const GLACIAL_RING_AZIMUTH_RAD = -0.52

export interface GlacialRingWorld {
  readonly id: string
  readonly forming?: boolean
  readonly recipe?: string
}

export interface GlacialRingState {
  /** World slot index in Galaxy's uniform arrays (-1 when disabled or absent). */
  readonly index: number
  /** Unit ring-plane normal (xyz) and effective strength (w in 0..1). */
  readonly axis: readonly [number, number, number, number]
}

export const NO_GLACIAL_RING: GlacialRingState = {
  index: -1,
  axis: [0, 1, 0, 0],
}

const smooth = (edge0: number, edge1: number, x: number): number => {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)))
  return t * t * (3 - 2 * t)
}

/** Unit 3D normal of Glacial's tilted ring plane in Galaxy world space. */
export function glacialRingAxis(
  tiltRad = GLACIAL_RING_TILT_RAD,
  azimuthRad = GLACIAL_RING_AZIMUTH_RAD,
): [number, number, number] {
  const st = Math.sin(tiltRad)
  const ct = Math.cos(tiltRad)
  const nx = st * Math.sin(azimuthRad)
  const ny = ct
  const nz = st * Math.cos(azimuthRad)
  const inv = 1 / Math.hypot(nx, ny, nz)
  return [nx * inv, ny * inv, nz * inv]
}

/** CPU mirror of the radial multi-band density curve for deterministic unit verification. */
export function glacialRingDensity(rNorm: number): number {
  if (!Number.isFinite(rNorm) || rNorm <= GLACIAL_RING_INNER || rNorm >= GLACIAL_RING_OUTER) return 0
  const innerEdge = smooth(GLACIAL_RING_INNER, GLACIAL_RING_INNER + 0.03, rNorm)
  const outerEdge = 1 - smooth(GLACIAL_RING_OUTER - 0.03, GLACIAL_RING_OUTER, rNorm)
  const innerVeil = smooth(GLACIAL_RING_INNER, 1.50, rNorm)
  const ringlets = 0.72 + 0.20 * Math.sin(rNorm * 46.0) * Math.cos(rNorm * 24.0 + 0.8) + 0.08 * Math.sin(rNorm * 95.0)
  const bBand = 0.22 + 0.66 * innerVeil * ringlets
  const aFade = 1 - 0.34 * smooth(1.94, GLACIAL_RING_OUTER, rNorm)
  const cassiniD = (rNorm - GLACIAL_RING_CASSINI) / 0.032
  const cassini = 1 - 0.90 * Math.exp(-Math.min(cassiniD * cassiniD, 16))
  const enckeD = (rNorm - GLACIAL_RING_ENCKE) / 0.014
  const encke = 1 - 0.48 * Math.exp(-Math.min(enckeD * enckeD, 16))
  return Math.max(0, Math.min(1, innerEdge * outerEdge * bBand * aFade * cassini * encke))
}

/** CPU mirror of the planet shadow cast across the back ring arc from the central sun. */
export function glacialRingShadow(
  rel: readonly [number, number, number],
  lightDir: readonly [number, number, number],
  radius: number,
): number {
  if (!(radius > 0)) return 1
  const along = rel[0] * lightDir[0] + rel[1] * lightDir[1] + rel[2] * lightDir[2]
  if (along >= 0) return 1
  const px = rel[0] - lightDir[0] * along
  const py = rel[1] - lightDir[1] * along
  const pz = rel[2] - lightDir[2] * along
  const perp = Math.hypot(px, py, pz) / radius
  return smooth(0.93, 1.06, perp)
}

/** Resolve which lobby world slot wears Glacial's ice rings and its current strength for this frame. */
export function glacialRingState(
  worlds: readonly GlacialRingWorld[],
  arrival: ArrayLike<number>,
  onlyIndex: number,
  dive: number,
  chosenIndex: number,
  eyeDistToRingWorld?: number,
  ringWorldRadius?: number,
): GlacialRingState {
  const index = worlds.findIndex(w => !w.forming && w.id === 'ice')
  if (index < 0) return NO_GLACIAL_RING
  if (onlyIndex >= 0 && onlyIndex !== index) return NO_GLACIAL_RING
  const arriveVal = index < arrival.length ? Number(arrival[index]) : 1
  let strength = smooth(0.35, 0.95, Number.isFinite(arriveVal) ? arriveVal : 1)
  if (chosenIndex === index && dive > 0) {
    strength *= 1 - smooth(0.0, 0.35, dive)
  } else if (dive > 0) {
    strength *= 1 - smooth(0.0, 0.5, dive)
  }
  // Fade smoothly before the eye ever crosses the outer ring edge during a close dive.
  if (
    eyeDistToRingWorld !== undefined &&
    ringWorldRadius !== undefined &&
    Number.isFinite(eyeDistToRingWorld) &&
    ringWorldRadius > 0
  ) {
    const outer = ringWorldRadius * GLACIAL_RING_OUTER
    strength *= smooth(outer * 1.06, outer * 1.38, eyeDistToRingWorld)
  }
  if (strength <= 0.001) return NO_GLACIAL_RING
  const [nx, ny, nz] = glacialRingAxis()
  return { index, axis: [nx, ny, nz, strength] }
}

/**
 * GLSL ES 3.00 helper embedded inside Galaxy's single fragment shader (`#ifndef MARK_ONLY`).
 * Zero texture samplers, zero extra passes, and strictly analytical AA (no `fwidth` inside branches).
 */
export function glacialRingsGlsl(): string {
  const inner = GLACIAL_RING_INNER.toFixed(2)
  const outer = GLACIAL_RING_OUTER.toFixed(2)
  const cassini = GLACIAL_RING_CASSINI.toFixed(2)
  const encke = GLACIAL_RING_ENCKE.toFixed(2)
  return `
uniform int uRingIndex;             // world index carrying Glacial ice rings (-1 none)
uniform vec4 uRingAxis;             // xyz unit ring-plane normal, w strength (0..1)

float glacialRingBands(float rNorm, float detailFade) {
  float innerVeil = smoothstep(${inner}, 1.50, rNorm);
  float fine = 0.72 + (0.20 * sin(rNorm * 46.0) * cos(rNorm * 24.0 + 0.8) + 0.08 * sin(rNorm * 95.0)) * detailFade;
  float bBand = 0.22 + 0.66 * innerVeil * fine;
  float aFade = 1.0 - 0.34 * smoothstep(1.94, ${outer}, rNorm);
  float cassiniD = (rNorm - ${cassini}) * (1.0 / 0.032);
  float cassini = 1.0 - 0.90 * exp(-min(cassiniD * cassiniD, 16.0));
  float enckeD = (rNorm - ${encke}) * (1.0 / 0.014);
  float encke = 1.0 - 0.48 * exp(-min(enckeD * enckeD, 16.0)) * (0.45 + 0.55 * detailFade);
  return clamp(bBand * aFade * cassini * encke, 0.0, 1.0);
}

// Delicate ring shadow projected onto Glacial's sunlit hemisphere (0..1 multiplier on sunlight).
float glacialGlobeRingShadow(vec3 surfOffset, vec3 lightDir, float r) {
  if (uRingIndex < 0 || uRingAxis.w <= 0.001) return 1.0;
  vec3 ringN = uRingAxis.xyz;
  float den = dot(lightDir, ringN);
  if (abs(den) <= 0.02) return 1.0;
  float tHit = -dot(surfOffset, ringN) / den;
  if (tHit <= 0.0) return 1.0;
  float rNorm = length(surfOffset + lightDir * tHit) / max(r, 1e-5);
  if (rNorm <= ${inner} || rNorm >= ${outer}) return 1.0;
  float edge = smoothstep(${inner}, ${inner} + 0.03, rNorm) * (1.0 - smoothstep(${outer} - 0.03, ${outer}, rNorm));
  float dens = glacialRingBands(rNorm, 0.75) * edge;
  return 1.0 - 0.58 * dens * uRingAxis.w;
}

// Analytical 3D ray-plane intersection against Glacial's tilted ice rings.
// Returns vec4(ringRgb, ringAlpha) and writes the ray hit distance to ringT when hit.
vec4 glacialRingSample(vec3 eye, vec3 ray, float nearest, out float ringT) {
  ringT = 1e9;
  if (uRingIndex < 0 || uRingIndex >= uCount || uRingAxis.w <= 0.001) return vec4(0.0);
  vec4 w = uWorld[uRingIndex];
  float r = w.w;
  if (r <= 1e-4) return vec4(0.0);
  vec3 c = w.xyz;
  vec3 oc = eye - c;
  // Tight bounding-sphere reject skips >98% of screen pixels in rest view.
  float outerW = r * ${(GLACIAL_RING_OUTER + 0.08).toFixed(2)};
  float b = dot(oc, ray);
  float disc = b * b - (dot(oc, oc) - outerW * outerW);
  if (disc <= 0.0) return vec4(0.0);
  vec3 ringN = uRingAxis.xyz;
  float denom = dot(ray, ringN);
  if (abs(denom) <= 0.005) return vec4(0.0);
  float tRing = -dot(oc, ringN) / denom;
  if (tRing <= 0.001 || tRing >= nearest) return vec4(0.0);
  vec3 rel = oc + ray * tRing;
  float invR = 1.0 / r;
  float rNorm = length(rel) * invR;
  float pxWorld = tRing * uTan / (0.5 * min(uSize.x, uSize.y) * max(uFrame.z, 1e-4));
  float aaRing = clamp(pxWorld * invR / max(abs(denom), 0.14) * 1.15, 0.004, 0.14);
  if (rNorm <= ${inner} - aaRing || rNorm >= ${outer} + aaRing) return vec4(0.0);
  float edgeMask = smoothstep(${inner} - aaRing, ${inner} + aaRing, rNorm)
    * (1.0 - smoothstep(${outer} - aaRing, ${outer} + aaRing, rNorm));
  if (edgeMask <= 0.001) return vec4(0.0);
  float detailFade = 1.0 - smoothstep(0.015, 0.065, aaRing);
  float density = glacialRingBands(rNorm, detailFade);
  // Real 3D planet shadow cast across the back ring arc from the central sun at (0, 0, 0).
  vec3 light = normalize(-c);
  float alongL = dot(rel, light);
  float shadow = 1.0;
  if (alongL < 0.0) {
    float perpL = length(rel - light * alongL) * invR;
    shadow = smoothstep(0.93, 1.06, perpL);
  }
  float sunAngle = 0.48 + 0.52 * (0.42 + 0.58 * abs(dot(ringN, light)));
  float scatter = pow(max(dot(-ray, light), 0.0), 3.0) * 0.18;
  float phaseTint = smoothstep(${inner}, ${outer}, rNorm);
  vec3 iceCol = mix(vec3(0.93, 0.96, 1.00), vec3(0.72, 0.89, 1.00), phaseTint);
  // Luminous pearlescent icy dust with cool starlight fill inside the planet's umbra shadow.
  vec3 litCol = iceCol * mix(vec3(0.95, 0.98, 1.0), vec3(1.0, 0.98, 0.94), 0.40) * ((sunAngle + scatter) * 1.04);
  vec3 umbraCol = iceCol * vec3(0.48, 0.64, 0.86) * (0.08 + 0.05 * uNight);
  vec3 ringCol = mix(umbraCol, litCol, shadow);
  // Smooth grazing attenuation when viewed nearly edge-on so silhouette stays silky.
  float edgeOn = smoothstep(0.005, 0.055, abs(denom));
  float alpha = clamp(edgeMask * density * uRingAxis.w * edgeOn * 0.88, 0.0, 0.91);
  ringT = tRing;
  return vec4(ringCol, alpha);
}
`
}
