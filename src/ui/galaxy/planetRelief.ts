/**
 * Lobby planet relief (#747): real skylines at the limb and cloud tufts above it, for the one or two largest
 * worlds on screen at higher graphics levels. Everything else keeps the galaxy's fast sphere path.
 *
 * The map worker paints, beside each colour map, an R8 height map at half its size (same equirectangular uv,
 * 0 on liquid and frozen sea, faded to 0 toward the poles) with the height span it encodes and the world's radius
 * for display scale. The galaxy shader marches a bounded number of steps through a thin shell over the sphere:
 * the ground at r + A * height and cloud tufts in a band above it, so mountains cut the outline and clouds break
 * it in patches. This module holds the pure parts: which worlds get it and how strongly, the displacement, the
 * height map's mip chain (built on the CPU so one upload never regenerates the whole array's chain), and the GLSL.
 */

import type { PlanetRelief } from '../../world/planetMap'
export type { PlanetRelief }

/** Largest displacement of the ground, as a share of the world's radius: it bounds the marched shell. */
export const RELIEF_MAX_SHARE = 0.05
/** Rays meeting the sphere more steeply than this (cosine) take one corrected lookup; only flatter ones march. */
export const RIM_COS = 0.42
/** Height of the cloud band's top over its base, as a share of the radius, at full strength. */
export const CLOUD_BAND_SHARE = 0.045
/**
 * The terrain span against the world's display radius that counts as fully mountainous. The producer's radius is
 * nominal (size / pi), so the ratio only ranks worlds: rugged ones reach the full share, flat ones keep a third.
 */
export const RELIEF_REF_RATIO = 0.15

/**
 * Ground displacement as a share of the radius: the strength setting times the largest share, scaled by how
 * rugged the world is (its span against its display radius, from a third for flat worlds to whole), capped.
 */
export function reliefShare(relief: Pick<PlanetRelief, 'spanM' | 'worldRadiusM'> | undefined, strength: number): number {
  if (!relief) return 0
  const span = Number.isFinite(relief.spanM) ? Math.max(0, relief.spanM) : 0
  const radius = Number.isFinite(relief.worldRadiusM) && relief.worldRadiusM > 0 ? relief.worldRadiusM : 0
  if (span <= 0 || radius <= 0 || !(strength > 0)) return 0
  const rugged = Math.min(1, Math.max(1 / 3, (span / radius) / RELIEF_REF_RATIO))
  return Math.min(RELIEF_MAX_SHARE, RELIEF_MAX_SHARE * strength * rugged)
}

export interface ReliefMip { data: Uint8Array; width: number; height: number }

/**
 * The full mip chain of an R8 map by 2x2 box averages, level 0 first, down to 1x1. Columns wrap (the map is a
 * whole turn of longitude); rows clamp. Odd sizes take the last row or column twice.
 */
export function reliefMips(data: Uint8Array, width: number, height: number): ReliefMip[] {
  const levels: ReliefMip[] = [{ data, width, height }]
  let src = data, w = width, h = height
  while (w > 1 || h > 1) {
    const nw = Math.max(1, w >> 1), nh = Math.max(1, h >> 1), out = new Uint8Array(nw * nh)
    for (let y = 0; y < nh; y++) {
      const y0 = Math.min(h - 1, y * 2), y1 = Math.min(h - 1, y * 2 + 1)
      for (let x = 0; x < nw; x++) {
        const x0 = (x * 2) % w, x1 = (x * 2 + 1) % w
        out[y * nw + x] = (src[y0 * w + x0] + src[y0 * w + x1] + src[y1 * w + x0] + src[y1 * w + x1] + 2) >> 2
      }
    }
    levels.push({ data: out, width: nw, height: nh })
    src = out; w = nw; h = nh
  }
  return levels
}

/** Mip levels of a texture of this size, down to 1x1. */
export function mipCount(width: number, height: number): number {
  return Math.floor(Math.log2(Math.max(1, width, height))) + 1
}

/** What the lobby's quality policy allows (lobbyQuality.ts). */
export interface ReliefTier {
  /** Worlds marched at once: 0 keeps the fast path everywhere. */
  readonly worlds: number
  /** Linear march steps through the shell, then bisection steps on the ground. */
  readonly steps: number
  readonly refine: number
  /** Cloud tufts above the limb, lit, with their shadows on the ground. */
  readonly clouds: boolean
}

export const RELIEF_OFF: ReliefTier = { worlds: 0, steps: 0, refine: 0, clouds: false }

/** One candidate world, as the galaxy knows it this frame. */
export interface ReliefCandidate {
  /** Index into the shader's world arrays. */
  index: number
  centre: readonly [number, number, number]
  /** Drawn radius (after the opening's arrival). */
  radius: number
  /** The world has fully arrived and is not forming. */
  ready: boolean
  /** The relief that matches the colour map now on the GPU for this world (undefined: none yet). */
  relief: Pick<PlanetRelief, 'spanM' | 'worldRadiusM'> | undefined
  /** Cloud cover (uLook.x); 0 on airless or clear worlds. */
  cloud: number
}

export interface ReliefView {
  eye: readonly [number, number, number]
  forward: readonly [number, number, number]
  right: readonly [number, number, number]
  up: readonly [number, number, number]
  tan: number
  /** The view's centre in canvas pixels (framing x and y times the canvas size, y from the bottom), and the canvas size. */
  centre: readonly [number, number]
  size: readonly [number, number]
  /** Canvas pixels per unit of q (the shader's -1..1 short side): min side * framing zoom / 2. */
  halfPixels: number
  /** Canvas pixels per CSS pixel. */
  scale: number
}

export interface ReliefFrame {
  /** World indices marched this frame, -1 for none. */
  index: [number, number]
  /** Per slot: ground displacement A and cloud band height C, in world units, already faded. */
  shape: [number, number, number, number]
  /** Per slot: overall strength and cloud strength, 0..1. */
  fade: [number, number, number, number]
  /** Linear steps, bisection steps. */
  steps: [number, number]
}

export const NO_RELIEF: ReliefFrame = { index: [-1, -1], shape: [0, 0, 0, 0], fade: [0, 0, 0, 0], steps: [0, 0] }

/** Screen radius (CSS pixels) where relief starts to fade in, and where it is whole. */
export const RELIEF_FADE_PX: readonly [number, number] = [60, 95]

const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
  return t * t * (3 - 2 * t)
}

/**
 * Choose this frame's marched worlds: the largest on screen that have relief, fading each by its size on screen,
 * the quality ladder's shader shed, and the eye's approach (so a descent never starts inside the shell).
 */
export function chooseRelief(
  candidates: readonly ReliefCandidate[], view: ReliefView, tier: ReliefTier, exaggeration: number,
  shed: number, dive: number, chosen: number,
): ReliefFrame {
  if (tier.worlds <= 0 || shed >= 1) return NO_RELIEF
  const picked: { index: number; px: number; a: number; c: number; s: number; cs: number }[] = []
  for (const w of candidates) {
    if (!w.ready || !(w.radius > 0)) continue
    const share = reliefShare(w.relief, exaggeration)
    if (share <= 0) continue
    const dx = w.centre[0] - view.eye[0], dy = w.centre[1] - view.eye[1], dz = w.centre[2] - view.eye[2]
    const depth = dx * view.forward[0] + dy * view.forward[1] + dz * view.forward[2]
    if (depth <= w.radius) continue
    // The galaxy's own projection (the shader's q): a world wholly off the canvas is never marched.
    const perUnit = view.halfPixels / (depth * view.tan), radiusPx = w.radius * perUnit
    const sx = view.centre[0] + (dx * view.right[0] + dy * view.right[1] + dz * view.right[2]) * perUnit
    const sy = view.centre[1] + (dx * view.up[0] + dy * view.up[1] + dz * view.up[2]) * perUnit
    if (sx + radiusPx < 0 || sx - radiusPx > view.size[0] || sy + radiusPx < 0 || sy - radiusPx > view.size[1]) continue
    const px = radiusPx / Math.max(0.25, view.scale)
    let s = smooth(RELIEF_FADE_PX[0], RELIEF_FADE_PX[1], px) * (1 - Math.max(0, Math.min(1, shed)))
    // Before the eye reaches the outer shell: fade from 1.6 to 1.15 radii out, and with the dive into this world.
    const outer = w.radius * (1 + share + RELIEF_MAX_SHARE * 0.55 + CLOUD_BAND_SHARE)
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz)
    s *= smooth(outer * 1.15, outer * 1.6, dist)
    if (w.index === chosen) s *= 1 - Math.max(0, Math.min(1, dive))
    if (s <= 0.001) continue
    const cs = tier.clouds && w.cloud > 0 ? s : 0
    picked.push({ index: w.index, px, a: w.radius * share * s, c: w.radius * CLOUD_BAND_SHARE * cs, s, cs })
  }
  if (!picked.length) return NO_RELIEF
  // The chosen world first, then the largest on screen.
  picked.sort((a, b) => (b.index === chosen ? 1 : 0) - (a.index === chosen ? 1 : 0) || b.px - a.px)
  const out: ReliefFrame = { index: [-1, -1], shape: [0, 0, 0, 0], fade: [0, 0, 0, 0], steps: [tier.steps, tier.refine] }
  for (let k = 0; k < Math.min(2, tier.worlds, picked.length); k++) {
    const p = picked[k]
    out.index[k] = p.index; out.shape[k * 2] = p.a; out.shape[k * 2 + 1] = p.c; out.fade[k * 2] = p.s; out.fade[k * 2 + 1] = p.cs
  }
  return out
}

/**
 * The shader part. Needs, from the galaxy's fragment shader: noise(), hermite(), uTime, uTan, uSize, uFrame,
 * uWorld, uKind, uLook, uMapRotation and the TILT the caller substitutes. Inside MARK_ONLY it is not used.
 */
export function reliefGlsl(tilt: string): string {
  return `
uniform highp sampler2DArray uReliefMaps; uniform sampler2D uReliefClose; uniform int uReliefCloseIndex;
uniform ivec2 uReliefIdx;           // the marched worlds (-1 none)
uniform vec4 uReliefShape;          // per slot: ground displacement A, cloud band C (world units)
uniform vec4 uReliefFade;           // per slot: strength, cloud strength
uniform vec2 uReliefSteps;          // linear steps, bisection steps
// The world's body frame (tilt, spin, map alignment): the same transform the surface shading uses, as a matrix.
vec3 toBody(vec3 n, int i) {
  float tilt = ${tilt}, ct = cos(tilt), st = sin(tilt); vec3 g = vec3(n.x, ct * n.y - st * n.z, st * n.y + ct * n.z);
  float spin = uKind[i].z; g = vec3(cos(spin) * g.x + sin(spin) * g.z, g.y, -sin(spin) * g.x + cos(spin) * g.z);
  vec4 rot = uMapRotation[i];
  return g + 2.0 * cross(rot.xyz, cross(rot.xyz, g) + rot.w * g);
}
mat3 bodyBasis(int i) { return mat3(toBody(vec3(1.0, 0.0, 0.0), i), toBody(vec3(0.0, 1.0, 0.0), i), toBody(vec3(0.0, 0.0, 1.0), i)); }
vec2 bodyUv(vec3 g) { return vec2(atan(g.x, g.z) / 6.2831853 + 0.5, 0.5 - asin(clamp(g.y, -1.0, 1.0)) / 3.1415927); }
// Height 0..1 in the world's direction d (world space). lod is the footprint in small-map texels, log2 and not
// clamped: the close map has twice the texels, so it is one level finer, and each is floored at its own level 0.
float reliefHeight(int i, mat3 B, vec3 d, float lod) {
  vec2 uv = bodyUv(B * d);
  float h = i == uReliefCloseIndex ? textureLod(uReliefClose, uv, max(lod + 1.0, 0.0)).r : textureLod(uReliefMaps, vec3(uv, float(i)), max(lod, 0.0)).r;
  // Low hills lifted toward the peaks, smoothly and with a finite slope at the shore (no cliffs or cracks):
  // a ridge of a tenth of the span stands at about a fifth.
  return h * (2.0 - h);
}
// Cloud density 0..1: soft banks where the deck's own broad field (its first two octaves) has cloud, broken into
// clumps a few times smaller. Bounded: three noise lookups per sample, never the full fbm per step.
float tuftField(int i, mat3 B, vec3 d) {
  vec3 g = B * d, drift = vec3(uTime * 0.02, 0.0, uTime * 0.013);
  vec3 p = g * 3.2 + drift + 9.0 + uKind[i].w;
  float f = 0.5 * noise(p) + 0.25 * noise(p * 2.03 + 11.7) + 0.11;
  float cover = uLook[i].x;
  float bank = smoothstep(0.6 - cover * 0.3, 0.84 - cover * 0.3, f);
  if (bank <= 0.0) return 0.0;
  float clump = noise(g * 14.0 + drift * 2.5 + 3.7 + uKind[i].w);
  return bank * smoothstep(0.3, 0.9, clump * 0.75 + bank * 0.4);
}
// Fine detail for a tuft's edge, only where a ray has met one: three small octaves, 0..1.
float tuftDetail(int i, mat3 B, vec3 d) {
  vec3 g = B * d * 42.0 + vec3(uTime * 0.06, 0.0, uTime * 0.04) + uKind[i].w;
  return 0.5 * noise(g) + 0.3 * noise(g * 2.07 + 5.3) + 0.2 * noise(g * 4.3 + 1.9);
}
// The world's pixel footprint at distance t, in small-map texels: the level of detail for the height lookups.
float reliefLod(float t, float r) {
  float px = t * uTan / (0.5 * min(uSize.x, uSize.y) * uFrame.z);
  return log2(max(px / max(r, 1e-6) * ${(256 / (2 * Math.PI)).toFixed(4)}, 1e-3));
}
// March world i along the ray from the eye. x: ground hit distance (-1 none), y: tuft hit distance (-1 none),
// z: tuft thickness there, w: level of detail used.
vec4 reliefMarch(int i, mat3 B, vec3 eye, vec3 ray, float A, float C) {
  vec3 c = uWorld[i].xyz; float r = uWorld[i].w;
  // Cloud sits among the hills and rises a third of the band even where thin, so tufts stand clear of the limb.
  float cloudBase = r + 0.35 * A + 0.1 * C, cloudTop = cloudBase + C;
  float outerR = C > 0.0 ? max(r + A, cloudTop) : r + A;
  vec3 oc = eye - c; float b = dot(oc, ray);
  float disc = b * b - (dot(oc, oc) - outerR * outerR);
  if (disc <= 0.0) return vec4(-1.0, -1.0, 0.0, 0.0);
  float sq = sqrt(disc), t0 = max(-b - sq, 0.0), t1 = -b + sq;
  float inner = b * b - (dot(oc, oc) - r * r);
  float tIn = inner > 0.0 ? -b - sqrt(inner) : -1.0;
  float tEnd = tIn > 0.0 ? tIn : t1;
  if (tEnd <= t0) return vec4(tIn, -1.0, 0.0, 0.0);
  float lod = reliefLod(t0, r);
  // Inside the disc (the ray meets the sphere steeply) one corrected lookup is enough: the ground is moved back
  // along the ray by its height, and one cloud sample is taken where the ray crosses the middle of the band.
  // Only rays near the rim are marched.
  if (tIn > 0.0) {
    vec3 n0 = (oc + ray * tIn) / r; float cosIn = -dot(ray, n0);
    if (cosIn > ${RIM_COS.toFixed(3)}) {
      float h0 = reliefHeight(i, B, n0, lod);
      float tg = tIn - A * h0 / cosIn;
      float tu = -1.0, th = 0.0;
      if (C > 0.0) {
        float midR = cloudBase + 0.45 * C, mc = b * b - (dot(oc, oc) - midR * midR);
        if (mc > 0.0) {
          float tm = -b - sqrt(mc); vec3 pm = oc + ray * tm;
          th = tuftField(i, B, normalize(pm));
          if (th > 0.03) tu = tm;
        }
      }
      return vec4(tg, tu, th, lod);
    }
  }
  int steps = int(uReliefSteps.x), refine = int(uReliefSteps.y);
  float dt = max((tEnd - t0) / float(max(steps, 1)), (outerR - r) * 0.2);
  float tPrev = t0, ground = -1.0, tuft = -1.0, thick = 0.0;
  for (int k = 1; k <= 16; k++) {
    if (k > steps) break;
    float t = min(t0 + dt * float(k), tEnd);
    vec3 p = oc + ray * t; float rad = length(p); vec3 d = p / rad;
    if (C > 0.0 && tuft < 0.0 && rad > cloudBase - 0.3 * C && rad < cloudTop) {
      float th = tuftField(i, B, d);
      if (th > 0.03 && rad < cloudBase + C * (0.3 + 0.7 * th) && rad > cloudBase - 0.25 * C * th) { tuft = t; thick = th; }
    }
    if (rad <= r + A * reliefHeight(i, B, d, lod)) {
      // Bisect between the last free point and this one.
      float lo = tPrev, hi = t;
      for (int m = 0; m < 6; m++) {
        if (m >= refine) break;
        float mid = 0.5 * (lo + hi); vec3 q = oc + ray * mid; float qr = length(q);
        if (qr <= r + A * reliefHeight(i, B, q / qr, lod)) hi = mid; else lo = mid;
      }
      ground = hi; break;
    }
    tPrev = t;
    if (t >= tEnd) break;
  }
  // Every ray into the sphere meets ground by its surface (height is never below 0).
  if (ground < 0.0 && tIn > 0.0) ground = tIn;
  return vec4(ground, tuft, thick, lod);
}
// The lit ground's normal at direction d from height differences, in world space.
vec3 reliefNormal(int i, mat3 B, vec3 d, vec3 ray, float A, float lod) {
  float r = uWorld[i].w, e = exp2(max(lod, 0.0)) * ${(2 * Math.PI / 256).toFixed(6)};
  // The tangent basis follows the view ray, so it turns smoothly over the disc; differences are taken in world
  // space, so the map's longitude seam and its poles never enter them.
  vec3 side = cross(d, ray); float sl = length(side);
  vec3 t1 = sl > 1e-4 ? side / sl : normalize(cross(d, vec3(0.31, 0.83, 0.47))), t2 = cross(d, t1);
  vec3 d1 = normalize(d + t1 * e), d2 = normalize(d + t2 * e);
  vec3 p0 = d * (r + A * reliefHeight(i, B, d, lod));
  vec3 p1 = d1 * (r + A * reliefHeight(i, B, d1, lod)), p2 = d2 * (r + A * reliefHeight(i, B, d2, lod));
  vec3 n = normalize(cross(p1 - p0, p2 - p0));
  return dot(n, d) < 0.0 ? -n : n;
}
`
}
