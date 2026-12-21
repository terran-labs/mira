/**
 * Approved Desert Biome Procedural Species (#802):
 *  1. Colossal Cathedral Agave (`desert-giant-agave`) — 3.5 to 6 m wide sculpted rosette + star-flower spire
 *  2. Towering Sculpted Candelabra / Organ-Pipe Cactus (`desert-colossal-cactus`) — 6 to 10 m fluted colossus
 *  3. Socotra Dragon-Blood / Desert Canopy Tree (`desert-dragon-tree`) — dichotomous umbrella canopy
 *
 * Every builder emits an interleaved `THREE.BufferGeometry` (`BiomeFloraMesh`, 1 vertex buffer)
 * compatible with `BiomeFloraForest`, `createBiomeFloraMaterial`, and `bakeImpostors`.
 */
import type { BufferGeometry } from 'three/webgpu'
import { rng } from '../noise'
import { biomeSprayUV, biomeSurfaceUV } from './biomeFloraAtlasPaint'
import {
  BiomeFloraMesh,
  add,
  clamp01,
  cross3,
  hexLin,
  len,
  lerp,
  mixRGB,
  norm,
  scaleRGB,
  sub,
  v3,
  type FxFlags,
  type RGB,
  type Vec,
} from './biomeFloraMaterial'

export type BiomeFloraLOD = 'hero' | 'mid'
export type DesertSpeciesId =
  | 'desert-giant-agave'
  | 'desert-colossal-cactus'
  | 'desert-dragon-tree'

const GOLDEN_ANGLE = 2.399963229728653
const scaleVec = (v: Vec, s: number): Vec => v3(v.x * s, v.y * s, v.z * s)

/** Tapered tube along a 3D polyline with parallel-transport normals and periodic UV tiling. */
function appendTube(
  out: BiomeFloraMesh,
  pts: Vec[],
  radii: number[],
  sides: number,
  uvFn: (u: number, v: number) => [number, number],
  colAt: (t: number, ang: number) => RGB,
  leaf: number,
  fx: FxFlags = {},
  capTip = true,
  vPeriod = 2.4,
): void {
  if (pts.length < 2) return
  let accLen = 0
  const cumLen = [0]
  for (let i = 1; i < pts.length; i++) {
    accLen += len(sub(pts[i], pts[i - 1]))
    cumLen.push(accLen)
  }
  const totalLen = Math.max(1e-4, accLen)
  let prevU = v3(1, 0, 0)
  const start = out.vertexCount

  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]
    const t = cumLen[i] / totalLen
    const r = radii[i]
    const tang = norm(sub(pts[Math.min(i + 1, pts.length - 1)], pts[Math.max(i - 1, 0)]))
    const dotUT = prevU.x * tang.x + prevU.y * tang.y + prevU.z * tang.z
    let u = sub(prevU, scaleVec(tang, dotUT))
    if (len(u) < 1e-4) u = cross3(tang, Math.abs(tang.y) > 0.9 ? v3(1, 0, 0) : v3(0, 1, 0))
    u = norm(u)
    prevU = u
    const w = norm(cross3(tang, u))
    const vCoord = (cumLen[i] / vPeriod) % 1

    for (let j = 0; j <= sides; j++) {
      const s = j / sides
      const ang = s * Math.PI * 2
      const ca = Math.cos(ang)
      const sa = Math.sin(ang)
      const n = v3(u.x * ca + w.x * sa, u.y * ca + w.y * sa, u.z * ca + w.z * sa)
      out.vertex(add(p, n, r), n, colAt(t, ang), uvFn(s, vCoord), leaf, fx)
    }
  }
  const stride = sides + 1
  for (let i = 0; i + 1 < pts.length; i++) {
    for (let j = 0; j < sides; j++) {
      const a = start + i * stride + j
      out.quad(a, a + stride, a + stride + 1, a + 1)
    }
  }
  if (capTip) {
    const lastP = pts[pts.length - 1]
    const lastTang = norm(sub(lastP, pts[pts.length - 2]))
    const tipIdx = out.vertex(
      add(lastP, lastTang, radii[radii.length - 1] * 0.45),
      lastTang,
      colAt(1, 0),
      uvFn(0.5, 1),
      leaf,
      fx,
    )
    const lastRing = start + (pts.length - 1) * stride
    for (let j = 0; j < sides; j++) out.tri(lastRing + j, tipIdx, lastRing + j + 1)
  }
}

/** 1. Colossal Cathedral Agave (`desert-giant-agave`). */
export function buildCathedralAgave(
  seed = 1,
  level: BiomeFloraLOD = 'hero',
  blooming = true,
): BufferGeometry {
  const random = rng(seed * 9137 + 11)
  const out = new BiomeFloraMesh()
  const hero = level === 'hero'

  const baseDeep = hexLin(0x2d5853)
  const midSage = hexLin(0x528d84)
  const bloomBlue = hexLin(0x88b9b2)
  const marginCopper = hexLin(0xa8582c)
  const tipBronze = hexLin(0x4a2216)

  const bladeCount = hero ? 42 : 24
  const segs = hero ? 9 : 5

  appendTube(
    out,
    [v3(0, -0.35, 0), v3(0, 0.35, 0), v3(0, 0.85, 0)],
    [0.64, 0.56, 0.28],
    hero ? 10 : 6,
    (u, v) => biomeSurfaceUV('succulentSkin', u, v),
    t => mixRGB(baseDeep, midSage, t * 0.5),
    0.2,
    { wax: 0.4, rough: -0.1 },
    true,
  )

  for (let i = 0; i < bladeCount; i++) {
    const f = i / (bladeCount - 1)
    const az = i * GOLDEN_ANGLE + (random() - 0.5) * 0.14
    const dirX = Math.cos(az)
    const dirZ = Math.sin(az)
    const sideX = -dirZ
    const sideZ = dirX

    const bladeLen = lerp(2.8, 1.5, Math.pow(f, 0.85)) * lerp(0.92, 1.09, random())
    const maxW = lerp(0.46, 0.24, f) * lerp(0.92, 1.08, random())
    const maxThick = lerp(0.21, 0.11, f)
    const pitch0 = lerp(0.24, 1.32, Math.pow(f, 0.82)) + (random() - 0.5) * 0.08
    const recurve = lerp(0.48, -0.08, f)
    const rootR = lerp(0.46, 0.12, f)
    const rootY = lerp(0.12, 0.62, f)

    const ringVerts: number[][] = []
    const spinePos: Vec[] = []
    const spineTang: Vec[] = []

    for (let s = 0; s <= segs; s++) {
      const t = s / segs
      const angle = pitch0 - recurve * Math.sin(t * Math.PI * 0.82) + 0.22 * t * t * (1 - f * 0.6)
      const prev = s === 0 ? v3(dirX * rootR, rootY, dirZ * rootR) : spinePos[s - 1]
      const step = bladeLen / segs
      const p =
        s === 0
          ? prev
          : v3(
              prev.x + dirX * Math.cos(angle) * step,
              prev.y + Math.sin(angle) * step,
              prev.z + dirZ * Math.cos(angle) * step,
            )
      spinePos.push(p)
      spineTang.push(v3(dirX * Math.cos(angle), Math.sin(angle), dirZ * Math.cos(angle)))
    }

    for (let s = 0; s < segs; s++) {
      const t = s / segs
      const p = spinePos[s]
      const tang = norm(spineTang[s])
      const side = v3(sideX, 0, sideZ)
      const up = norm(cross3(side, tang))

      const wProfile =
        Math.sin(Math.pow(clamp01(t), 0.58) * Math.PI * 0.94) * 0.88 + (1 - t) * 0.34
      const halfW = maxW * 0.5 * Math.max(0.05, wProfile) * (1 - Math.pow(t, 3.2) * 0.92)
      const thick = maxThick * Math.pow(1 - t, 1.15) * (0.45 + 0.55 * Math.sin(Math.min(1, t * 2.2) * Math.PI * 0.5))
      const channelDepth = halfW * 0.26 * (1 - t * 0.5)

      const ao = lerp(0.55, 1.08, Math.pow(t, 0.55)) * lerp(0.84, 1.05, f)
      const bodyCol = scaleRGB(mixRGB(mixRGB(baseDeep, midSage, clamp01(t * 1.25)), bloomBlue, Math.pow(t, 0.9) * 0.68), ao)
      const edgeCol = scaleRGB(mixRGB(marginCopper, tipBronze, Math.pow(t, 1.5)), lerp(0.82, 1.08, t))
      const bellyCol = scaleRGB(mixRGB(baseDeep, midSage, t * 0.7), ao * 0.88)

      const waxAmt = lerp(0.45, 0.92, t)
      const leafW = lerp(0.28, 0.58, t)

      const pLeft = add(add(p, side, -halfW), up, channelDepth)
      const pMidTop = add(p, up, -channelDepth * 0.45)
      const pRight = add(add(p, side, halfW), up, channelDepth)
      const pBellyR = add(add(p, side, halfW * 0.48), up, -thick)
      const pBellyL = add(add(p, side, -halfW * 0.48), up, -thick)

      const nLeft = norm(add(add(side, up, 0.55), side, -2))
      const nMidTop = up
      const nRight = norm(add(side, up, 0.55))
      const nBellyR = norm(add(add(side, up, -1.6), side, -0.3))
      const nBellyL = norm(add(add(side, up, -1.6), side, -1.7))

      ringVerts.push([
        out.vertex(pLeft, nLeft, edgeCol, biomeSurfaceUV('succulentSkin', 0.05, t), leafW, { wax: waxAmt * 0.5, rough: -0.22 }),
        out.vertex(pMidTop, nMidTop, bodyCol, biomeSurfaceUV('succulentSkin', 0.5, t), leafW, { wax: waxAmt, rough: -0.18 }),
        out.vertex(pRight, nRight, edgeCol, biomeSurfaceUV('succulentSkin', 0.95, t), leafW, { wax: waxAmt * 0.5, rough: -0.22 }),
        out.vertex(pBellyR, nBellyR, bellyCol, biomeSurfaceUV('succulentSkin', 0.75, t), leafW * 0.7, { wax: waxAmt * 0.85, rough: -0.16 }),
        out.vertex(pBellyL, nBellyL, bellyCol, biomeSurfaceUV('succulentSkin', 0.25, t), leafW * 0.7, { wax: waxAmt * 0.85, rough: -0.16 }),
      ])

      // Sculpted serrated copper marginal teeth along both edges in hero LOD
      if (hero && s >= 1 && s <= segs - 2) {
        const toothSize = lerp(0.055, 0.032, t) * (0.75 + 0.35 * (1 - f * 0.4))
        for (const sgn of [-1, 1]) {
          const edgeBase = sgn < 0 ? pLeft : pRight
          const edgeNext = add(edgeBase, tang, (bladeLen / segs) * 0.32)
          const edgePrev = add(edgeBase, tang, -(bladeLen / segs) * 0.14)
          const toothTip = add(add(add(edgeBase, side, sgn * toothSize * 1.45), tang, toothSize * 0.55), up, toothSize * 0.35)
          const tn = norm(add(up, side, sgn * 0.7))
          const tCol = mixRGB(marginCopper, tipBronze, 0.45)
          const i0 = out.vertex(edgePrev, tn, edgeCol, biomeSurfaceUV('succulentSkin', 0.05, t), 0.1, { rough: -0.28 })
          const i1 = out.vertex(edgeNext, tn, edgeCol, biomeSurfaceUV('succulentSkin', 0.05, t + 0.04), 0.1, { rough: -0.28 })
          const i2 = out.vertex(toothTip, tn, tCol, biomeSurfaceUV('succulentSkin', 0.02, t + 0.02), 0.1, { rough: -0.32 })
          out.tri(i0, i1, i2)
        }
      }
    }

    for (let s = 0; s + 1 < ringVerts.length; s++) {
      const a = ringVerts[s]
      const b = ringVerts[s + 1]
      for (let k = 0; k < 5; k++) {
        const kn = (k + 1) % 5
        out.quad(a[k], b[k], b[kn], a[kn])
      }
    }

    const lastRing = ringVerts[ringVerts.length - 1]
    const lastP = spinePos[segs]
    const lastTang = norm(spineTang[segs])
    const thornTip = add(lastP, lastTang, lerp(0.24, 0.16, f))
    const tipIdx = out.vertex(thornTip, lastTang, tipBronze, biomeSurfaceUV('succulentSkin', 0.5, 1), 0.1, { wax: 0.15, rough: -0.35 })
    for (let k = 0; k < 5; k++) out.tri(lastRing[k], tipIdx, lastRing[(k + 1) % 5])
  }

  if (blooming) {
    const spireH = lerp(7.2, 8.1, random())
    const stalkPts: Vec[] = []
    const stalkRad: number[] = []
    const stalkSegs = hero ? 10 : 6
    const leanX = (random() - 0.5) * 0.28
    const leanZ = (random() - 0.5) * 0.28
    for (let i = 0; i <= stalkSegs; i++) {
      const t = i / stalkSegs
      stalkPts.push(v3(leanX * t * t + Math.sin(t * 4) * 0.04, 0.4 + t * (spireH - 0.4), leanZ * t * t))
      stalkRad.push(lerp(0.18, 0.045, Math.pow(t, 0.8)))
    }
    const stalkBaseCol = hexLin(0x526b4b)
    const stalkTopCol = hexLin(0xa37c42)
    appendTube(
      out,
      stalkPts,
      stalkRad,
      hero ? 8 : 5,
      (u, v) => biomeSurfaceUV('dragonBark', u, v),
      t => mixRGB(stalkBaseCol, stalkTopCol, t),
      0.1,
      { wax: 0.35, rough: 0.05 },
      true,
      1.8,
    )

    const armCount = hero ? 8 : 5
    const goldenStarCol = hexLin(0xffcb45)
    const amberGlowCol = hexLin(0xffa424)
    for (let a = 0; a < armCount; a++) {
      const f = a / (armCount - 1)
      const y = lerp(spireH * 0.54, spireH * 0.96, f)
      const az = a * GOLDEN_ANGLE + random() * 0.5
      const reach = lerp(1.25, 0.42, Math.pow(f, 0.9)) * lerp(0.9, 1.12, random())
      const tStalk = clamp01((y - 0.4) / (spireH - 0.4))
      const root = v3(leanX * tStalk * tStalk, y, leanZ * tStalk * tStalk)
      const dx = Math.cos(az)
      const dz = Math.sin(az)
      const midP = add(root, v3(dx * reach * 0.62, reach * 0.14, dz * reach * 0.62))
      const tipP = add(root, v3(dx * reach, reach * 0.38, dz * reach))
      appendTube(
        out,
        [root, midP, tipP],
        [lerp(0.055, 0.03, f), lerp(0.038, 0.022, f), 0.02],
        hero ? 5 : 4,
        (u, v) => biomeSurfaceUV('dragonBark', u, v),
        t => mixRGB(stalkTopCol, amberGlowCol, t * 0.4),
        0.1,
        { rough: 0.05 },
        false,
        1.2,
      )

      const blossomCards = hero ? 6 : 4
      const panicleR = lerp(0.56, 0.36, f)
      const budC = add(tipP, v3(0, 0.08, 0))
      const budSides = 6
      const budStart = out.vertexCount
      for (let j = 0; j < budSides; j++) {
        const ba = (j / budSides) * Math.PI * 2
        out.vertex(
          add(budC, v3(Math.cos(ba) * panicleR * 0.72, 0, Math.sin(ba) * panicleR * 0.72)),
          norm(v3(Math.cos(ba), 0.5, Math.sin(ba))),
          amberGlowCol,
          biomeSurfaceUV('succulentSkin', 0.5, 0.5),
          0.65,
          { glow: 0.78, rough: -0.25 },
        )
      }
      const budTop = out.vertex(add(budC, v3(0, 0.24, 0)), v3(0, 1, 0), goldenStarCol, biomeSurfaceUV('succulentSkin', 0.5, 0.9), 0.7, { glow: 1.05, rough: -0.28 })
      const budBot = out.vertex(add(budC, v3(0, -0.08, 0)), v3(0, -1, 0), stalkTopCol, biomeSurfaceUV('succulentSkin', 0.5, 0.1), 0.4, { glow: 0.35 })
      for (let j = 0; j < budSides; j++) {
        const jn = (j + 1) % budSides
        out.tri(budStart + j, budStart + jn, budTop)
        out.tri(budStart + jn, budStart + j, budBot)
      }

      for (let c = 0; c < blossomCards; c++) {
        const ca = (c / blossomCards) * Math.PI * 2 + random() * 0.4
        const offR = c === 0 ? 0 : panicleR * 0.54
        const center = add(tipP, v3(Math.cos(ca) * offR, (c === 0 ? 0.22 : 0.14) + (random() - 0.5) * 0.06, Math.sin(ca) * offR))
        const sz = lerp(0.46, 0.32, f) * lerp(0.9, 1.16, random())
        for (let tilt = 0; tilt < 2; tilt++) {
          const rot = ca + tilt * Math.PI * 0.5
          const rx = Math.cos(rot) * sz
          const rz = Math.sin(rot) * sz
          const upH = sz * (tilt === 0 ? 0.95 : 0.75)
          const n = norm(v3(Math.cos(ca) * 0.3, 1, Math.sin(ca) * 0.3))
          const col = mixRGB(goldenStarCol, amberGlowCol, random() * 0.3)
          const fx: FxFlags = { glow: 0.95, rough: -0.25 }
          const v0 = out.vertex(add(center, v3(-rx, -upH * 0.35, -rz)), n, col, biomeSprayUV('desertBlossom', 0, 0), 0.84, fx)
          const v1 = out.vertex(add(center, v3(rx, -upH * 0.35, rz)), n, col, biomeSprayUV('desertBlossom', 1, 0), 0.84, fx)
          const v2 = out.vertex(add(center, v3(rx, upH * 0.85, rz)), n, col, biomeSprayUV('desertBlossom', 1, 1), 0.84, fx)
          const v3i = out.vertex(add(center, v3(-rx, upH * 0.85, -rz)), n, col, biomeSprayUV('desertBlossom', 0, 1), 0.84, fx)
          out.quad(v0, v1, v2, v3i)
        }
      }
    }

    const apex = stalkPts[stalkPts.length - 1]
    for (let k = 0; k < (hero ? 4 : 2); k++) {
      const a = (k / 4) * Math.PI
      const sz = 0.56
      const rx = Math.cos(a) * sz
      const rz = Math.sin(a) * sz
      const fx: FxFlags = { glow: 1.05, rough: -0.25 }
      const v0 = out.vertex(add(apex, v3(-rx, -0.08, -rz)), v3(0, 1, 0), goldenStarCol, biomeSprayUV('desertBlossom', 0, 0), 0.84, fx)
      const v1 = out.vertex(add(apex, v3(rx, -0.08, rz)), v3(0, 1, 0), goldenStarCol, biomeSprayUV('desertBlossom', 1, 0), 0.84, fx)
      const v2 = out.vertex(add(apex, v3(rx, sz * 1.45, rz)), v3(0, 1, 0), goldenStarCol, biomeSprayUV('desertBlossom', 1, 1), 0.84, fx)
      const v3i = out.vertex(add(apex, v3(-rx, sz * 1.45, -rz)), v3(0, 1, 0), goldenStarCol, biomeSprayUV('desertBlossom', 0, 1), 0.84, fx)
      out.quad(v0, v1, v2, v3i)
    }
  }

  return out.build(`desert-giant-agave-${blooming ? 'bloom' : 'rosette'}-${level}`)
}

/** 2. Towering Sculpted Candelabra / Organ-Pipe Cactus (`desert-colossal-cactus`). */
export function buildColossalCactus(seed = 1, level: BiomeFloraLOD = 'hero'): BufferGeometry {
  const random = rng(seed * 7331 + 29)
  const out = new BiomeFloraMesh()
  const hero = level === 'hero'

  const troughCol = hexLin(0x3a613c)
  const crestCol = hexLin(0x6e9d59)
  const crownSunCol = hexLin(0x88b464)
  const magentaDeep = hexLin(0xb80c68)
  const magentaBright = hexLin(0xf52a96)
  const goldHeart = hexLin(0xffd23f)

  const buildFlutedColumn = (
    pts: Vec[],
    radii: number[],
    ribs: number,
    withBlossoms: boolean,
  ): void => {
    const samplesPerRib = hero ? 4 : 2
    const ringSides = ribs * samplesPerRib
    const fluteDepth = 0.175
    const start = out.vertexCount
    let prevU = v3(1, 0, 0)
    let accLen = 0
    const cumLen = [0]
    for (let i = 1; i < pts.length; i++) {
      accLen += len(sub(pts[i], pts[i - 1]))
      cumLen.push(accLen)
    }
    const totalLen = Math.max(1e-4, accLen)

    for (let i = 0; i < pts.length; i++) {
      const p = pts[i]
      const t = cumLen[i] / totalLen
      const baseR = radii[i]
      const tang = norm(sub(pts[Math.min(i + 1, pts.length - 1)], pts[Math.max(i - 1, 0)]))
      const dotUT = prevU.x * tang.x + prevU.y * tang.y + prevU.z * tang.z
      let u = sub(prevU, scaleVec(tang, dotUT))
      if (len(u) < 1e-4) u = cross3(tang, Math.abs(tang.y) > 0.9 ? v3(1, 0, 0) : v3(0, 1, 0))
      u = norm(u)
      prevU = u
      const w = norm(cross3(tang, u))

      const domeFade = i >= pts.length - 2 ? lerp(1, 0.25, (i - (pts.length - 3)) / 2) : 1
      const vCoord = (cumLen[i] / 1.45) % 1

      for (let j = 0; j <= ringSides; j++) {
        const ang = (j / ringSides) * Math.PI * 2
        const ribPhase = (j % samplesPerRib) / samplesPerRib
        const wave = -Math.cos(ribPhase * Math.PI * 2)
        const r = baseR * (1 + fluteDepth * domeFade * wave)

        const dWave = Math.sin(ribPhase * Math.PI * 2) * ribs * fluteDepth * domeFade * 0.58
        const ca = Math.cos(ang)
        const sa = Math.sin(ang)
        const radDir = v3(u.x * ca + w.x * sa, u.y * ca + w.y * sa, u.z * ca + w.z * sa)
        const tanDir = v3(-u.x * sa + w.x * ca, -u.y * sa + w.y * ca, -u.z * sa + w.z * ca)
        const domeTilt = i === pts.length - 1 ? 0.65 : i === pts.length - 2 ? 0.25 : 0
        const n = norm(add(add(radDir, tanDir, -dWave), tang, domeTilt))

        const q = add(p, radDir, r)
        const crestFactor = clamp01(wave * 0.5 + 0.5)
        const col = mixRGB(
          mixRGB(troughCol, crestCol, Math.pow(crestFactor, 0.85)),
          crownSunCol,
          Math.pow(t, 1.4) * 0.35,
        )
        const ao = lerp(0.76, 1.06, crestFactor) * lerp(0.84, 1.05, t)
        const uTex = ribPhase * 0.5 + 0.25
        out.vertex(
          q,
          n,
          scaleRGB(col, ao),
          biomeSurfaceUV('cactusSkin', uTex, vCoord),
          lerp(0.28, 0.62, crestFactor),
          { wax: lerp(0.25, 0.58, crestFactor), rough: -0.14 },
        )
      }
    }

    const stride = ringSides + 1
    for (let i = 0; i + 1 < pts.length; i++) {
      for (let j = 0; j < ringSides; j++) {
        const a = start + i * stride + j
        out.quad(a, a + stride, a + stride + 1, a + 1)
      }
    }

    const apexP = pts[pts.length - 1]
    const apexTang = norm(sub(apexP, pts[pts.length - 2]))
    const apexR = radii[radii.length - 1]
    const capIdx = out.vertex(
      add(apexP, apexTang, apexR * 0.55),
      apexTang,
      crownSunCol,
      biomeSurfaceUV('cactusSkin', 0.5, 0.5),
      0.45,
      { wax: 0.45, rough: -0.12 },
    )
    const lastRing = start + (pts.length - 1) * stride
    for (let j = 0; j < ringSides; j++) out.tri(lastRing + j, capIdx, lastRing + j + 1)

    if (withBlossoms) {
      const blossomCount = hero ? 7 : 4
      const ringR = apexR * 0.86
      for (let b = 0; b < blossomCount; b++) {
        const ba = (b / blossomCount) * Math.PI * 2 + random() * 0.3
        const bNorm = norm(v3(Math.cos(ba), 0.72, Math.sin(ba)))
        const bCenter = add(apexP, v3(Math.cos(ba) * ringR, apexR * 0.32, Math.sin(ba) * ringR))
        const bSide = norm(cross3(bNorm, Math.abs(bNorm.y) > 0.9 ? v3(1, 0, 0) : v3(0, 1, 0)))
        const bUp = norm(cross3(bSide, bNorm))

        const petals = hero ? 6 : 4
        const pLen = lerp(0.32, 0.42, random())
        const pW = pLen * 0.42
        for (let k = 0; k < petals; k++) {
          const pa = (k / petals) * Math.PI * 2 + ba * 0.5
          const radial = norm(add(scaleVec(bSide, Math.cos(pa)), bUp, Math.sin(pa)))
          const pDir = norm(add(radial, bNorm, 0.72))
          const pSide = norm(cross3(pDir, bNorm))
          const pBase = add(bCenter, radial, 0.04)
          const pMid = add(pBase, pDir, pLen * 0.55)
          const pTip = add(add(pBase, pDir, pLen), radial, pLen * 0.18)
          const fx: FxFlags = { glow: 0.72, rough: -0.35 }

          const v0 = out.vertex(add(pBase, pSide, -pW * 0.35), bNorm, magentaDeep, biomeSurfaceUV('succulentSkin', 0.2, 0.1), 0.8, fx)
          const v1 = out.vertex(add(pBase, pSide, pW * 0.35), bNorm, magentaDeep, biomeSurfaceUV('succulentSkin', 0.8, 0.1), 0.8, fx)
          const v2 = out.vertex(add(pMid, pSide, pW * 0.58), bNorm, magentaBright, biomeSurfaceUV('succulentSkin', 0.9, 0.55), 0.82, fx)
          const v3i = out.vertex(add(pMid, pSide, -pW * 0.58), bNorm, magentaBright, biomeSurfaceUV('succulentSkin', 0.1, 0.55), 0.82, fx)
          const vTip = out.vertex(pTip, pDir, magentaBright, biomeSurfaceUV('succulentSkin', 0.5, 0.95), 0.84, { glow: 0.78, rough: -0.35 })
          out.quad(v0, v1, v2, v3i)
          out.tri(v3i, v2, vTip)
        }

        const sz = pLen * 0.62
        const fxGold: FxFlags = { glow: 1.05, rough: -0.3 }
        const gCenter = add(bCenter, bNorm, 0.14)
        const c0 = out.vertex(add(add(gCenter, bSide, -sz), bUp, -sz), bNorm, goldHeart, biomeSprayUV('desertBlossom', 0, 0), 0.84, fxGold)
        const c1 = out.vertex(add(add(gCenter, bSide, sz), bUp, -sz), bNorm, goldHeart, biomeSprayUV('desertBlossom', 1, 0), 0.84, fxGold)
        const c2 = out.vertex(add(add(gCenter, bSide, sz), bUp, sz), bNorm, goldHeart, biomeSprayUV('desertBlossom', 1, 1), 0.84, fxGold)
        const c3 = out.vertex(add(add(gCenter, bSide, -sz), bUp, sz), bNorm, goldHeart, biomeSprayUV('desertBlossom', 0, 1), 0.84, fxGold)
        out.quad(c0, c1, c2, c3)
      }
    }
  }

  const mainH = lerp(8.2, 9.4, random())
  const trunkPts: Vec[] = []
  const trunkRad: number[] = []
  const tSegs = hero ? 14 : 8
  const leanX = (random() - 0.5) * 0.35
  const leanZ = (random() - 0.5) * 0.35
  for (let i = 0; i <= tSegs; i++) {
    const t = i / tSegs
    const y = lerp(-0.45, mainH, t)
    const sway = Math.sin(t * Math.PI) * 0.14
    trunkPts.push(v3(leanX * t + sway, y, leanZ * t))
    const dome = t > 0.92 ? Math.cos(((t - 0.92) / 0.08) * Math.PI * 0.44) : 1
    const r = lerp(0.56, 0.44, t) * (0.94 + 0.12 * Math.sin(t * Math.PI)) * dome
    trunkRad.push(Math.max(0.18, r))
  }
  buildFlutedColumn(trunkPts, trunkRad, hero ? 12 : 9, true)

  const armCount = hero ? 5 : 4
  const azBase = random() * Math.PI * 2
  for (let a = 0; a < armCount; a++) {
    const az = azBase + (a / armCount) * Math.PI * 2 + (random() - 0.5) * 0.38
    const startH = lerp(mainH * 0.26, mainH * 0.62, a / Math.max(1, armCount - 1))
    const outReach = lerp(1.35, 2.05, random()) * (1 - 0.25 * (a / armCount))
    const armTopH = Math.min(mainH * 0.94, startH + lerp(2.6, 4.4, random()))
    const dx = Math.cos(az)
    const dz = Math.sin(az)

    const aPts: Vec[] = []
    const aRad: number[] = []
    const aSegs = hero ? 12 : 7
    for (let i = 0; i <= aSegs; i++) {
      const t = i / aSegs
      const radOut = outReach * Math.pow(Math.sin(Math.min(1, t * 1.65) * Math.PI * 0.5), 0.82)
      const vertical =
        t < 0.35
          ? -0.22 * Math.sin((t / 0.35) * Math.PI) + (t / 0.35) * 0.35
          : 0.35 + ((t - 0.35) / 0.65) * (armTopH - startH - 0.35)
      aPts.push(v3(dx * (0.34 + radOut), startH + vertical, dz * (0.34 + radOut)))
      const pinch = t < 0.14 ? lerp(0.62, 1.0, t / 0.14) : 1
      const dome = t > 0.9 ? Math.cos(((t - 0.9) / 0.1) * Math.PI * 0.44) : 1
      aRad.push(Math.max(0.14, lerp(0.36, 0.31, t) * pinch * dome))
    }
    buildFlutedColumn(aPts, aRad, hero ? 10 : 8, true)
  }

  const pipes = hero ? 2 : 1
  for (let p = 0; p < pipes; p++) {
    const az = azBase + p * 2.7 + 0.9
    const h = lerp(4.2, 5.8, random())
    const dx = Math.cos(az)
    const dz = Math.sin(az)
    const pPts: Vec[] = []
    const pRad: number[] = []
    const pSegs = hero ? 9 : 6
    for (let i = 0; i <= pSegs; i++) {
      const t = i / pSegs
      const spread = 0.58 + 0.55 * Math.sin(Math.min(1, t * 1.4) * Math.PI * 0.5)
      pPts.push(v3(dx * spread, lerp(-0.4, h, t), dz * spread))
      const dome = t > 0.9 ? Math.cos(((t - 0.9) / 0.1) * Math.PI * 0.44) : 1
      pRad.push(Math.max(0.14, lerp(0.36, 0.28, t) * dome))
    }
    buildFlutedColumn(pPts, pRad, hero ? 10 : 8, true)
  }

  return out.build(`desert-colossal-cactus-${seed}-${level}`)
}

/** 3. Socotra Dragon-Blood / Desert Canopy Tree (`desert-dragon-tree`). */
export function buildDragonTree(seed = 1, level: BiomeFloraLOD = 'hero'): BufferGeometry {
  const random = rng(seed * 5843 + 19)
  const out = new BiomeFloraMesh()
  const hero = level === 'hero'

  const barkBase = hexLin(0xd2c8b6)
  const barkDark = hexLin(0x9d8f7b)
  const foliageTint = hexLin(0xd4e8dc)

  const forkY = lerp(2.5, 3.0, random())
  const leanX = (random() - 0.5) * 0.28
  const leanZ = (random() - 0.5) * 0.28
  const trunkPts = [
    v3(0, -0.5, 0),
    v3(leanX * 0.2, 0.55, leanZ * 0.2),
    v3(leanX * 0.55, forkY * 0.55, leanZ * 0.55),
    v3(leanX, forkY, leanZ),
  ]
  appendTube(
    out,
    trunkPts,
    [0.64, 0.46, 0.39, 0.34],
    hero ? 10 : 6,
    (u, v) => biomeSurfaceUV('dragonBark', u, v),
    t => mixRGB(barkDark, barkBase, 0.35 + 0.55 * t),
    0,
    { rough: 0.12 },
    false,
    2.2,
  )

  const tips: Vec[] = []
  const umbrellaRx = 4.25
  const umbrellaRy = 1.45

  const branch = (
    origin: Vec,
    dir: Vec,
    length: number,
    r0: number,
    depth: number,
    maxDepth: number,
  ): void => {
    const r1 = r0 * 0.72
    const mid = add(add(origin, dir, length * 0.52), v3(0, length * 0.08, 0))
    const end = add(origin, dir, length)
    const sides = depth <= 1 ? (hero ? 7 : 5) : hero ? 5 : 4
    appendTube(
      out,
      [origin, mid, end],
      [r0, (r0 + r1) * 0.5, r1],
      sides,
      (u, v) => biomeSurfaceUV('dragonBark', u, v),
      t => mixRGB(barkDark, barkBase, 0.45 + 0.45 * t),
      0,
      { rough: 0.1 },
      depth === maxDepth,
      1.6,
    )

    if (depth >= maxDepth) {
      tips.push(end)
      return
    }

    const children = depth === 0 ? 3 : 2
    const baseAz = Math.atan2(dir.z, dir.x)
    const spread = depth === 0 ? 0.68 : lerp(0.46, 0.34, depth / maxDepth)
    for (let k = 0; k < children; k++) {
      const childAz =
        depth === 0
          ? (k / children) * Math.PI * 2 + random() * 0.6
          : baseAz + (k === 0 ? -1 : 1) * (0.55 + random() * 0.42) + (random() - 0.5) * 0.25
      const horiz = Math.min(0.86, Math.hypot(dir.x, dir.z) * 0.72 + spread * (1 - 0.16 * depth))
      const vert = Math.sqrt(Math.max(0.18, 1 - horiz * horiz)) * lerp(1.05, 1.32, depth / maxDepth)
      const cDir = norm(v3(Math.cos(childAz) * horiz, vert, Math.sin(childAz) * horiz))
      const cLen = length * lerp(0.76, 0.88, random())
      branch(end, cDir, cLen, r1 * 0.96, depth + 1, maxDepth)
    }
  }

  branch(trunkPts[3], norm(v3(leanX * 0.15, 1, leanZ * 0.15)), 1.55, 0.32, 0, hero ? 4 : 3)

  let minY = Infinity, maxY = -Infinity, maxR = 0
  for (const t of tips) {
    minY = Math.min(minY, t.y)
    maxY = Math.max(maxY, t.y)
    maxR = Math.max(maxR, Math.hypot(t.x, t.z))
  }
  const domeC = v3(leanX * 0.7, (minY + maxY) * 0.5 + 0.35, leanZ * 0.7)
  const domeRx = Math.max(umbrellaRx * 0.78, maxR + 0.85)
  const domeRy = Math.max(umbrellaRy * 0.75, (maxY - minY) * 0.55 + 0.65)

  const domeNormal = (p: Vec): Vec =>
    norm(
      v3(
        (p.x - domeC.x) / (domeRx * domeRx),
        (p.y - domeC.y) / (domeRy * domeRy) + 0.25,
        (p.z - domeC.z) / (domeRx * domeRx),
      ),
    )

  const domeAO = (p: Vec): number => {
    const dy = clamp01((p.y - (domeC.y - domeRy)) / (domeRy * 2))
    const dr = clamp01(Math.hypot(p.x - domeC.x, p.z - domeC.z) / domeRx)
    return lerp(0.46, 1.12, Math.pow(dy * 0.72 + dr * 0.28, 0.88))
  }

  const addRosetteCard = (root: Vec, dir: Vec, cardLen: number, cardW: number, roll: number, tone: number) => {
    const axis = norm(dir)
    const ref = Math.abs(axis.y) > 0.92 ? v3(1, 0, 0) : v3(0, 1, 0)
    const side0 = norm(cross3(ref, axis))
    const up0 = cross3(axis, side0)
    const side = norm(add(scaleVec(side0, Math.cos(roll)), up0, Math.sin(roll)))
    const up = norm(cross3(axis, side))
    const start = out.vertexCount
    for (let i = 0; i < 3; i++) {
      const t = i / 2
      const p = add(root, axis, t * cardLen)
      const w = cardW * (0.72 + 0.28 * Math.sin(t * Math.PI))
      for (let j = 0; j < 3; j++) {
        const across = j - 1
        const q = add(add(p, side, across * w), up, -0.18 * w * Math.abs(across))
        out.vertex(
          q,
          domeNormal(q),
          scaleRGB(foliageTint, domeAO(q) * tone),
          biomeSprayUV('dragonRosette', t, (across + 1) * 0.5),
          1,
          { wax: 0.45, rough: -0.05 },
        )
      }
    }
    for (let i = 0; i < 2; i++) {
      for (let j = 0; j < 2; j++) {
        const a = start + i * 3 + j
        out.quad(a, a + 3, a + 4, a + 1)
      }
    }
  }

  const cardsPerTip = hero ? 5 : 3
  for (const tip of tips) {
    const outward = norm(v3(tip.x - domeC.x, (tip.y - domeC.y) * 0.65 + 0.85, tip.z - domeC.z))
    for (let k = 0; k < cardsPerTip; k++) {
      const az = (k / cardsPerTip) * Math.PI * 2 + random() * 0.7
      const tilt = lerp(0.25, 0.82, random())
      const dir = norm(
        add(
          outward,
          v3(Math.cos(az) * tilt, lerp(0.1, 0.55, random()), Math.sin(az) * tilt),
          0.75,
        ),
      )
      const sz = lerp(1.18, 1.65, random()) * (hero ? 1.0 : 1.24)
      addRosetteCard(add(tip, dir, -sz * 0.25), dir, sz, sz * 0.54, random() * Math.PI, lerp(0.88, 1.12, random()))
    }
  }

  const crownClusters = hero ? 44 : 24
  for (let i = 0; i < crownClusters; i++) {
    const u = random() * Math.PI * 2
    const r = Math.sqrt(random()) * domeRx * 0.94
    const domeHeight = Math.sqrt(Math.max(0, 1 - (r / (domeRx * 1.04)) ** 2))
    const p = v3(
      domeC.x + Math.cos(u) * r,
      domeC.y - domeRy * 0.12 + domeHeight * domeRy * 0.95,
      domeC.z + Math.sin(u) * r,
    )
    const dir = norm(v3(Math.cos(u) * 0.55, 0.85, Math.sin(u) * 0.55))
    const sz = lerp(1.35, 1.85, random())
    addRosetteCard(add(p, dir, -sz * 0.3), dir, sz, sz * 0.58, random() * Math.PI, lerp(0.92, 1.14, random()))
  }

  // Inner umbrella dome volume shell (leaf = 0.92 -> dissolves gently where edge-on)
  const rings = hero ? 3 : 2
  const sides = hero ? 10 : 7
  const atDome = (lat: number, lon: number): Vec =>
    v3(
      domeC.x + Math.cos(lat) * Math.cos(lon) * domeRx * 0.86,
      domeC.y + Math.sin(lat) * domeRy * 0.82,
      domeC.z + Math.cos(lat) * Math.sin(lon) * domeRx * 0.86,
    )
  for (let r = 0; r < rings; r++) {
    const la0 = lerp(-0.08, Math.PI * 0.44, r / rings)
    const la1 = lerp(-0.08, Math.PI * 0.44, (r + 1) / rings)
    for (let s = 0; s < sides; s++) {
      const lo0 = (s / sides) * Math.PI * 2
      const lo1 = ((s + 1) / sides) * Math.PI * 2
      const pts = [atDome(la0, lo0), atDome(la0, lo1), atDome(la1, lo1), atDome(la1, lo0)]
      const u0 = 0.15 + 0.4 * random()
      const v0 = 0.2 + 0.3 * random()
      const uvs: [number, number][] = [
        [u0, v0],
        [u0 + 0.35, v0],
        [u0 + 0.35, v0 + 0.35],
        [u0, v0 + 0.35],
      ]
      const ids = pts.map((q, m) =>
        out.vertex(
          q,
          domeNormal(q),
          scaleRGB(foliageTint, domeAO(q) * 0.82),
          biomeSprayUV('dragonRosette', uvs[m][0], uvs[m][1]),
          0.92,
          { wax: 0.35 },
        ),
      )
      out.quad(ids[0], ids[3], ids[2], ids[1])
    }
  }

  return out.build(`desert-dragon-tree-${seed}-${level}`)
}
