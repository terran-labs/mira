/**
 * Lobby diorama scale tuning, Araneth tidal lock + far-side Alien Base Easter egg,
 * and 100% procedural per-planet atmospheric/orbital phenomena (#1681).
 *
 * Pure module (zero Three.js, zero DOM, zero external textures, zero extra render passes):
 * embeds directly inside Galaxy.ts's single WebGL2 fragment shader alongside glacialRings.ts.
 */

/** Lobby globe scale multipliers applied to primary planets for stronger solar-system contrast (#1681). */
export const LOBBY_GLACIAL_SCALE = 0.85
export const LOBBY_DESERT_SCALE = 1.26

/** Axial tilt shared with Galaxy.ts (23.5 degrees in radians). */
export const LOBBY_AXIAL_TILT = 23.5 * Math.PI / 180

/**
 * Unit direction of the subtle Alien Base Easter egg on Araneth's far side (body coordinates,
 * where +Z faces Alpine and -Z faces strictly away from Alpine). Slightly offset in latitude
 * and longitude into a far-side crater bowl so it sweeps cleanly across the lobby view.
 */
const BASE_RAW: readonly [number, number, number] = [0.22, 0.16, -0.962]
const BASE_LEN = Math.hypot(BASE_RAW[0], BASE_RAW[1], BASE_RAW[2])
export const ARANETH_FAR_SIDE_BASE_DIR: readonly [number, number, number] = [
  BASE_RAW[0] / BASE_LEN,
  BASE_RAW[1] / BASE_LEN,
  BASE_RAW[2] / BASE_LEN,
]

/** Per-world procedural phenomenon IDs uploaded via `uniform int uPhenom[MAX]`. */
export const LOBBY_PHENOM = {
  NONE: 0,
  GLACIAL: 1,
  ALPINE: 2,
  MIRE: 3,
  TROPIC: 4,
  FIRE: 5,
  DESERT: 6,
  RIFT: 7,
  MOON: 8,
} as const

export type LobbyPhenomId = typeof LOBBY_PHENOM[keyof typeof LOBBY_PHENOM]

/** Lobby globe scale factor for a primary planet recipe ID. */
export function lobbyPlanetScale(id?: string): number {
  const base = id?.split('~')[0]
  if (base === 'ice') return LOBBY_GLACIAL_SCALE
  if (base === 'desert') return LOBBY_DESERT_SCALE
  return 1
}

/** Map a lobby world to its procedural phenomenon code (0 for forming worlds or unknown recipes). */
export function lobbyPhenomenonOf(world: { readonly id: string; readonly recipe?: string; readonly forming?: boolean }): LobbyPhenomId {
  if (world.forming) return LOBBY_PHENOM.NONE
  const recipe = (world.recipe ?? world.id).split('~')[0]
  switch (recipe) {
    case 'ice': return LOBBY_PHENOM.GLACIAL
    case 'alpine': return LOBBY_PHENOM.ALPINE
    case 'swamp': return LOBBY_PHENOM.MIRE
    case 'archipelago': return LOBBY_PHENOM.TROPIC
    case 'volcanic':
    case 'obsidian': return LOBBY_PHENOM.FIRE
    case 'desert': return LOBBY_PHENOM.DESERT
    case 'ares':
    case 'badlands': return LOBBY_PHENOM.RIFT
    case 'moon': return LOBBY_PHENOM.MOON
    default: return LOBBY_PHENOM.NONE
  }
}

/**
 * Exact spin angle (matching Galaxy.ts's axial-tilt + spin transform) that tidally locks
 * a moon's prime meridian (+Z body axis) directly toward its parent planet at every orbital phase.
 */
export function tidalLockSpin(
  moonPos: readonly [number, number, number],
  parentPos: readonly [number, number, number],
  tilt = LOBBY_AXIAL_TILT,
): number {
  const dx = parentPos[0] - moonPos[0]
  const dy = parentPos[1] - moonPos[1]
  const dz = parentPos[2] - moonPos[2]
  const len = Math.hypot(dx, dy, dz)
  if (!(len > 1e-9)) return 0
  const nx = dx / len, ny = dy / len, nz = dz / len
  const ct = Math.cos(tilt), st = Math.sin(tilt)
  // Galaxy.ts tilts normal around X first: g0 = (nx, ct*ny - st*nz, st*ny + ct*nz),
  // then spins around Y: g = (cos(s)*g0.x + sin(s)*g0.z, g0.y, -sin(s)*g0.x + cos(s)*g0.z).
  const tz = st * ny + ct * nz
  return Math.atan2(-nx, tz)
}

/**
 * Inverse helper for unit verification: transforms a body-space unit direction (e.g. +Z near face
 * or ARANETH_FAR_SIDE_BASE_DIR) back into world space under Galaxy.ts's exact spin + axial tilt.
 */
export function bodyToWorldDirection(
  bodyDir: readonly [number, number, number],
  spin: number,
  tilt = LOBBY_AXIAL_TILT,
): [number, number, number] {
  const cs = Math.cos(spin), ss = Math.sin(spin)
  // Inverse of spin rotation around Y
  const g0x = cs * bodyDir[0] - ss * bodyDir[2]
  const g0y = bodyDir[1]
  const g0z = ss * bodyDir[0] + cs * bodyDir[2]
  // Inverse of axial tilt around X
  const ct = Math.cos(tilt), st = Math.sin(tilt)
  return [
    g0x,
    ct * g0y + st * g0z,
    -st * g0y + ct * g0z,
  ]
}

const smooth = (edge0: number, edge1: number, x: number): number => {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)))
  return t * t * (3 - 2 * t)
}

export interface FirePlumeState {
  readonly index: number
  readonly strength: number
}

export const NO_FIRE_PLUME: FirePlumeState = { index: -1, strength: 0 }

/** Resolve which lobby world slot emits Fire's anti-solar volcanic/sodium ion plume and its strength. */
export function firePlumeState(
  worlds: readonly { readonly id: string; readonly recipe?: string; readonly forming?: boolean }[],
  arrival: ArrayLike<number>,
  onlyIndex: number,
  dive: number,
  chosenIndex: number,
  atmoFx: number,
): FirePlumeState {
  if (!(atmoFx > 0.001)) return NO_FIRE_PLUME
  const index = worlds.findIndex(w => !w.forming && (w.recipe ?? w.id).split('~')[0] === 'volcanic')
  if (index < 0) return NO_FIRE_PLUME
  if (onlyIndex >= 0 && onlyIndex !== index) return NO_FIRE_PLUME
  const arriveVal = index < arrival.length ? Number(arrival[index]) : 1
  let strength = atmoFx * smooth(0.45, 0.98, Number.isFinite(arriveVal) ? arriveVal : 1)
  if (dive > 0) strength *= 1 - smooth(0.0, chosenIndex === index ? 0.35 : 0.45, dive)
  if (strength <= 0.001) return NO_FIRE_PLUME
  return { index, strength }
}

/**
 * GLSL ES 3.00 helper embedded inside Galaxy.ts's single fragment shader (`#ifndef MARK_ONLY`).
 * Strictly 0 external textures, 0 extra samplers, 0 extra passes, and 0 divergent `fwidth` calls.
 */
export function lobbyAtmospheresGlsl(maxWorlds: number): string {
  const bx = ARANETH_FAR_SIDE_BASE_DIR[0].toFixed(4)
  const by = ARANETH_FAR_SIDE_BASE_DIR[1].toFixed(4)
  const bz = ARANETH_FAR_SIDE_BASE_DIR[2].toFixed(4)
  return `
uniform int uPhenom[${maxWorlds}]; // per-world procedural phenomenon ID (#1681)
uniform float uAtmoFx;             // 0 at gfx=0 Minimal, 0.65..1.0 on Low..Ultra
uniform int uPlumeIndex;           // world index emitting Fire's anti-solar volcanic plume (-1 none)
uniform float uPlumeStrength;      // 0..1 effective plume visibility

// Single swirling tropical cyclone spiral centered at unit vector c on the sphere.
float tropicCycloneMask(vec3 g, vec3 c, float handedness, float time) {
  float d = dot(g, c);
  if (d < 0.86) return 0.0;
  vec3 upRef = abs(c.y) > 0.9 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
  vec3 east = normalize(cross(upRef, c));
  vec3 north = cross(c, east);
  vec2 local = vec2(dot(g - c, east), dot(g - c, north));
  float r = length(local);
  float outer = 1.0 - smoothstep(0.08, 0.34, r);
  float eyeWall = smoothstep(0.022, 0.055, r);
  float theta = atan(local.y, local.x) * handedness;
  float spiralPhase = 2.0 * theta - 7.8 * log(r + 0.032) - time * 0.22;
  float arms = 0.5 + 0.5 * sin(spiralPhase);
  float wisps = 0.5 + 0.5 * sin(spiralPhase * 2.0 + 1.4);
  float band = smoothstep(0.18, 0.86, arms * 0.72 + wisps * 0.28);
  return outer * eyeWall * band;
}

// Graceful swirling white tropical cyclone cloud spirals for Tropic (#1681).
float lobbyTropicCyclones(vec3 gBody, float time, float seed) {
  float drift = time * 0.012 + seed * 0.37;
  float c1 = tropicCycloneMask(gBody, normalize(vec3(cos(drift + 0.4) * 0.92, 0.39, sin(drift + 0.4) * 0.92)), 1.0, time);
  float c2 = tropicCycloneMask(gBody, normalize(vec3(cos(drift + 2.6) * 0.90, -0.43, sin(drift + 2.6) * 0.90)), -1.0, time * 0.92);
  float c3 = tropicCycloneMask(gBody, normalize(vec3(cos(drift + 4.8) * 0.94, 0.28, sin(drift + 4.8) * 0.94)), 1.0, time * 1.08);
  return clamp(max(c1, max(c2, c3)) * 0.86, 0.0, 0.86);
}

// Shimmering cyan-emerald polar aurora crowns on Glacial and Alpine night poles (#1681).
vec3 lobbyPolarAurora(vec3 gBody, float dark, float rim, float time, float seed, float intensity) {
  float absLat = abs(gBody.y);
  // Auroral oval belt peaking around 66..81 degrees north and south.
  float oval = smoothstep(0.76, 0.90, absLat) * (1.0 - smoothstep(0.92, 0.992, absLat));
  if (oval <= 0.001) return vec3(0.0);
  float lon = atan(gBody.x, gBody.z);
  float hemiSign = gBody.y >= 0.0 ? 1.0 : -1.0;
  float waveA = sin(lon * 5.0 + time * 0.55 * hemiSign + seed * 1.3);
  float waveB = cos(lon * 9.0 - time * 0.82 * hemiSign + absLat * 14.0);
  float curtain = smoothstep(-0.25, 0.92, waveA * 0.58 + waveB * 0.42);
  float shimmer = 0.72 + 0.28 * sin(lon * 13.0 + time * 1.4 + seed);
  float polarEdge = smoothstep(0.78, 0.96, absLat);
  vec3 emerald = vec3(0.18, 0.96, 0.64);
  vec3 cyan = vec3(0.24, 0.84, 1.00);
  vec3 violet = vec3(0.56, 0.44, 0.98);
  vec3 auroraCol = mix(emerald, cyan, smoothstep(0.80, 0.92, absLat));
  auroraCol = mix(auroraCol, violet, 0.28 * polarEdge * smoothstep(0.3, 0.9, waveB));
  // Strongest across the night and twilight arcs, softly boosted toward the horizon limb.
  float vis = (0.14 + 0.86 * dark) * (0.65 + 0.65 * rim);
  return auroraCol * (oval * (0.38 + 0.62 * curtain) * shimmer * vis * intensity);
}

// Subtle procedural Alien Base Easter egg on Araneth's far side inside a crater bowl (#1681).
void lobbyAranethAlienBase(vec3 gBody, float gFoot, float day, float dark, float time, inout vec3 world) {
  const vec3 BASE_DIR = vec3(${bx}, ${by}, ${bz});
  float d = dot(gBody, BASE_DIR);
  if (d < 0.972) return;
  vec3 east = normalize(cross(vec3(0.0, 1.0, 0.0), BASE_DIR));
  vec3 north = cross(BASE_DIR, east);
  vec2 p = vec2(dot(gBody - BASE_DIR, east), dot(gBody - BASE_DIR, north));
  float r = length(p);
  float aa = max(0.0025, min(0.020, gFoot * 0.65));

  // Subtle dark metallic crater basin and rim so the outpost reads naturally on sunlit faces too.
  float basin = 1.0 - smoothstep(0.068, 0.115, r);
  float rimRing = exp(-pow((r - 0.098) / max(0.014, aa * 1.1), 2.0));
  world = mix(world, world * vec3(0.76, 0.80, 0.86) + vec3(0.02, 0.03, 0.04) * (0.25 + 0.75 * day), basin * 0.42);
  world += vec3(0.55, 0.62, 0.70) * rimRing * (0.04 + 0.10 * day);

  // Geometric concentric outpost ring + 3 radial spoke conduits (sci-fi crispness, zero noise clutter).
  float angle = atan(p.y, p.x);
  float hexRadius = 0.056 * (0.94 + 0.06 * cos(angle * 6.0));
  float ring = exp(-pow((r - hexRadius) / max(0.0065, aa * 0.95), 2.0));
  float spokeAng = abs(sin(angle * 1.5));
  float spokes = (1.0 - smoothstep(0.0, max(0.09, aa * 2.2), spokeAng)) * smoothstep(0.014, 0.026, r) * (1.0 - smoothstep(0.052, 0.068, r));
  // Three perimeter pad glints at 120 deg intervals on the outpost ring.
  float padAng = pow(max(0.0, cos(angle * 3.0)), 18.0);
  float pads = padAng * exp(-pow((r - hexRadius) / max(0.009, aa * 1.1), 2.0));

  // Softly breathing pale cyan-teal central beacon core (slightly visible in lobby, crisp close-up).
  float pulse = 0.66 + 0.34 * sin(time * 1.45);
  float core = exp(-pow(r / max(0.014, aa * 1.25), 2.0));
  float halo = exp(-pow(r / max(0.042, aa * 2.4), 2.0));
  float nightBoost = 0.62 + 0.68 * dark;

  vec3 teal = vec3(0.32, 0.94, 0.98);
  vec3 warmTrim = vec3(0.96, 0.84, 0.56);
  world += teal * (core * 0.82 * pulse + halo * 0.24 * pulse + ring * 0.34 + spokes * 0.22) * nightBoost;
  world += warmTrim * (pads * 0.42 * (0.78 + 0.22 * sin(time * 2.1 + 1.1))) * nightBoost;
}

// Per-planet procedural atmospheric and surface phenomena (#1681).
void lobbyPlanetPhenomena(
  int phenom,
  vec3 gBody,
  vec3 normal,
  vec3 shadeN,
  vec3 light,
  vec3 ray,
  float facing,
  float day,
  float dark,
  float wet,
  float cloud,
  float gFoot,
  float time,
  float seed,
  float atmoFx,
  inout vec3 world
) {
  if (atmoFx <= 0.001 || phenom == 0) return;
  float rim = 1.0 - clamp(dot(normal, -ray), 0.0, 1.0);

  if (phenom == ${LOBBY_PHENOM.GLACIAL}) {
    world += lobbyPolarAurora(gBody, dark, rim, time, seed, 0.72 * atmoFx);
    return;
  }
  if (phenom == ${LOBBY_PHENOM.ALPINE}) {
    world += lobbyPolarAurora(gBody, dark, rim, time, seed + 2.4, 0.52 * atmoFx);
    return;
  }
  if (phenom == ${LOBBY_PHENOM.MIRE}) {
    if (dark <= 0.001) return;
    // Bioluminescent coastal shallows and pulsing sea-cave pockets across Mire's night hemisphere.
    float coast = clamp(4.0 * wet * (1.0 - wet), 0.0, 1.0);
    float fineCoast = smoothstep(0.18, 0.82, coast);
    float patchN = noise(gBody * 11.5 + vec3(seed * 0.3, time * 0.02, 1.7));
    float caveN = noise(gBody * 26.0 + vec3(4.1, -2.3, seed * 0.7));
    float caveSparks = pow(smoothstep(0.62, 0.94, caveN), 2.5) * (0.35 + 0.65 * fineCoast);
    float pulse = 0.72 + 0.28 * sin(time * 0.95 + patchN * 6.28318);
    vec3 bioShore = mix(vec3(0.10, 0.88, 0.68), vec3(0.22, 0.98, 0.92), smoothstep(0.35, 0.85, patchN));
    float clearSky = 1.0 - cloud * 0.55;
    float glowAmt = (fineCoast * (0.30 + 0.70 * patchN) * 0.36 + caveSparks * 0.48) * pulse * dark * clearSky * atmoFx;
    world += bioShore * glowAmt;
    return;
  }
  if (phenom == ${LOBBY_PHENOM.TROPIC}) {
    // Crisp sunlit ocean specular glint sweeping across Tropic's seas.
    if (facing > 0.0 && wet > 0.25) {
      vec3 halfway = normalize(light - ray);
      float ndh = max(dot(shadeN, halfway), 0.0);
      float crispGlint = pow(ndh, 130.0) * 1.18 + pow(ndh, 28.0) * 0.24;
      float seaMask = smoothstep(0.25, 0.80, wet) * (1.0 - cloud * 0.82);
      world += mix(vec3(0.76, 0.98, 1.0), vec3(1.0, 0.97, 0.88), 0.65) * (crispGlint * seaMask * smoothstep(0.0, 0.20, facing) * atmoFx);
    }
    return;
  }
  if (phenom == ${LOBBY_PHENOM.FIRE}) {
    // Glowing night-side magma veins branching across dark volcanic rock.
    if (dark <= 0.001) return;
    float nA = noise(gBody * 9.5 + vec3(seed * 0.4, 0.0, 2.1));
    float nB = noise(gBody * 21.0 + vec3(-3.2, seed * 0.2, 4.7));
    float ridgeA = 1.0 - abs(2.0 * nA - 1.0);
    float ridgeB = 1.0 - abs(2.0 * nB - 1.0);
    float veins = pow(clamp(ridgeA, 0.0, 1.0), 6.0) * 0.75 + pow(clamp(ridgeB, 0.0, 1.0), 7.0) * 0.45 * smoothstep(0.35, 0.78, nA);
    float breathe = 0.82 + 0.18 * sin(time * 0.75 + nA * 5.5);
    vec3 magma = mix(vec3(1.0, 0.26, 0.04), vec3(1.0, 0.72, 0.22), clamp(veins * 1.4, 0.0, 1.0));
    float landMask = 0.28 + 0.72 * (1.0 - wet);
    world += magma * (veins * breathe * dark * landMask * (1.0 - cloud * 0.5) * 0.85 * atmoFx);
    return;
  }
  if (phenom == ${LOBBY_PHENOM.DESERT} || phenom == ${LOBBY_PHENOM.RIFT}) {
    bool isRift = phenom == ${LOBBY_PHENOM.RIFT};
    // Slow-drifting golden/ochre dust-storm plumes across sunlit mid-latitudes.
    float latBand = 1.0 - smoothstep(0.45, 0.88, abs(gBody.y));
    vec3 dustCoord = vec3(gBody.x * 2.2 - time * 0.022, gBody.y * 5.8, gBody.z * 2.2 + time * 0.015) + seed * 0.31;
    float plumeA = noise(dustCoord);
    float plumeB = noise(dustCoord * 2.1 + vec3(3.7, -1.2, 1.9));
    float dust = smoothstep(0.50, 0.84, plumeA * 0.65 + plumeB * 0.35) * latBand * (0.20 + 0.80 * day);
    vec3 dustCol = isRift ? vec3(0.84, 0.52, 0.32) : vec3(0.95, 0.75, 0.42);
    world = mix(world, dustCol * (0.28 + 0.82 * day), dust * (isRift ? 0.28 : 0.34) * atmoFx);

    // Faint cool-blue sunset terminator rim hugging the twilight band and grazing limb.
    float termBand = exp(-pow((facing - 0.02) / 0.14, 2.0));
    float rimGlow = 0.35 + 0.65 * pow(rim, 1.6);
    vec3 blueSunset = isRift ? vec3(0.36, 0.68, 1.0) : vec3(0.32, 0.64, 0.98);
    world += blueSunset * (termBand * rimGlow * (isRift ? 0.36 : 0.32) * atmoFx);
    return;
  }
  if (phenom == ${LOBBY_PHENOM.MOON}) {
    lobbyAranethAlienBase(gBody, gFoot, day, dark, time, world);
  }
}

// Analytical 3D anti-solar volcanic/sodium ion plume streaming gently away from the sun behind Fire (#1681).
// Returns additive RGB radiance (0 when outside bounding cone or behind an occluding globe).
vec3 lobbyFirePlumeSample(vec3 eye, vec3 ray, float nearest, float time) {
  if (uPlumeIndex < 0 || uPlumeIndex >= uCount || uPlumeStrength <= 0.001) return vec3(0.0);
  vec4 w = uWorld[uPlumeIndex];
  float r = w.w;
  if (r <= 1e-4) return vec3(0.0);
  vec3 c = w.xyz;
  float cLen = length(c);
  if (cLen <= 1e-4) return vec3(0.0);
  vec3 tailDir = c / cLen; // anti-solar unit vector away from the central sun at (0, 0, 0)
  float tailLen = r * 4.8;

  // Tight bounding sphere around the plume mid-point skips >98% of pixels immediately.
  vec3 mid = c + tailDir * (tailLen * 0.48);
  float boundR = tailLen * 0.58 + r * 0.75;
  vec3 ocMid = eye - mid;
  float bMid = dot(ocMid, ray);
  if (bMid * bMid - (dot(ocMid, ocMid) - boundR * boundR) <= 0.0) return vec3(0.0);

  // Closest approach between the view ray and the anti-solar plume axis starting at c.
  vec3 w0 = eye - c;
  float b = dot(ray, tailDir);
  float d = dot(ray, w0);
  float e = dot(tailDir, w0);
  float denom = max(1.0 - b * b, 1e-4);
  float sTail = clamp((e - b * d) / denom, r * 0.40, tailLen);
  float tRay = max(0.0, sTail * b - d);
  if (tRay <= 0.001 || tRay >= nearest) return vec3(0.0);

  vec3 onRay = eye + ray * tRay;
  vec3 onAxis = c + tailDir * sTail;
  float u = clamp((sTail - r * 0.40) / max(tailLen - r * 0.40, 1e-4), 0.0, 1.0);
  float perp = length(onRay - onAxis) / r;
  // Sleek sodium-ion streamer flaring gently outward from Fire's limb and tapering cleanly.
  float width = mix(0.40, 0.94, u);
  float radial = exp(-pow(perp / width, 2.0) * 2.5);
  if (radial <= 0.002) return vec3(0.0);
  float axial = smoothstep(0.0, 0.14, u) * pow(1.0 - u, 1.45);
  // Subtle streaming filament shimmer along the anti-solar vector.
  float wisp = 0.72 + 0.28 * sin(u * 16.0 - time * 1.15 + perp * 5.0);
  vec3 coreCol = vec3(1.00, 0.58, 0.22);
  vec3 ionCol = vec3(0.84, 0.46, 0.78);
  vec3 col = mix(coreCol, ionCol, smoothstep(0.14, 0.85, u));
  // Gentle attenuation when viewing straight down the plume axis so it never blobs.
  float viewSide = 0.42 + 0.58 * sqrt(max(0.0, 1.0 - b * b));
  return col * (radial * axial * wisp * viewSide * 0.56 * uPlumeStrength);
}
`
}
