/**
 * Drawing Fire's eruption history (#685) on the ground: old ash, folded glass round selected vents
 * and young downhill basalt, from the grid `fireHistory.ts` builds.
 *
 * One texture node is shared by every terrain material (near and far), as the cave sky-access and
 * lava-bank maps are: each world swaps in its own texture and the previous one is disposed, so no
 * texture outlives its world and no material gains more than this one sampled texture. The grid
 * wraps (RepeatWrapping) exactly as the tile does.
 *
 * Comparison trial: `terrain.fireHistory` is the layer's strength, 0 by default, so the default look
 * is unchanged. Costs while it is 0:
 * - cold off (never raised on this world): no deposit grid is built and nothing is uploaded; Fire's
 *   pipelines still bind the 1x1 blank texture and its sampler, and each fragment makes one uniform
 *   test and skips the layer;
 * - warm off (raised, then lowered): the same on the GPU (the world's texture is disposed and the
 *   blank bound again), but the world keeps its CPU grid (4 bytes per 8 m texel, 1 MiB at 4096 m) so
 *   raising it again needs no rebuild. As the
 * strength rises to 1 the history's glass replaces the old seedless obsidian vein mask everywhere
 * that mask is read (colour, glass sheen and the magenta fissure glow), so at full strength none of
 * the old vein pattern shows through.
 */
import * as THREE from 'three/webgpu'
import { Fn, If, color, float, mix, sin, smoothstep, texture, uniform, vec2, vec4 } from 'three/tsl'
import { defineParam, params } from '../../../shared/params'
import type { FireHistory } from './fireHistory'

type Node = any

/** Strength of Fire's history layer: 0 keeps today's ground; 1 replaces the old veins with the history in full. */
export const terrainFireHistory = defineParam({
  group: 'Terrain', scope: 'client', default: 0, min: 0, max: 1, step: 0.01,
  id: 'terrain.fireHistory', label: 'Fire: eruption history in the ground (trial)',
})

/** Deposit colours (sRGB hex). Ash is the only light one; glass and basalt read as two different blacks. */
export const FIRE_HISTORY_COLORS = {
  ashLight: 0xa69b90,
  ashDark: 0x7b7068,
  glassDeep: 0x0f0c16,
  glassFold: 0x4a4163,
  basaltFresh: 0x1c1a1f,
  basaltOld: 0x3b332f,
} as const

function historyTexture(data: Uint8Array, n: number): THREE.DataTexture {
  const t = new THREE.DataTexture(data, n, n, THREE.RGBAFormat, THREE.UnsignedByteType)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.magFilter = t.minFilter = THREE.LinearFilter
  t.generateMipmaps = false
  t.needsUpdate = true
  return t
}

const blank = historyTexture(new Uint8Array(4), 1)
const historyMap: Node = texture(blank)

/** 1 while a history is loaded. */
const uLoaded = uniform(0)
/** The layer's strength, from `terrain.fireHistory`. */
const uStrength = uniform(terrainFireHistory.value)
/** 1 / world tile size, and the tile's half size (the grid starts at -size/2). */
const uInvSize = uniform(1 / 1024)
const uHalf = uniform(512)
/** Loaded and turned up: how far the history replaces the old pattern. */
const uWeight = uLoaded.mul(uStrength)

params.onChange(id => { if (id === terrainFireHistory.def.id) uStrength.value = terrainFireHistory.value })

let loaded: FireHistory | null = null
let owner: unknown = null

/**
 * Load the current world's history, or clear it (null) for a world without one or with the trial
 * off. `by` is the terrain doing it: it becomes the texture's owner, and only the owner may release it.
 */
export function setFireHistory(history: FireHistory | null | undefined, by: unknown = null): void {
  owner = by
  const h = history ?? null
  if (h === loaded) return
  loaded = h
  const old = historyMap.value as THREE.DataTexture
  historyMap.value = h ? historyTexture(h.texels, h.n) : blank
  if (old !== blank) old.dispose()
  uLoaded.value = h ? 1 : 0
  if (h) { uInvSize.value = 1 / h.size; uHalf.value = h.size / 2 }
}

/**
 * A terrain going away releases the history it loaded. A newer terrain that has since loaded its own
 * keeps it: an old terrain's late dispose cannot clear a newer world's texture.
 */
export function releaseFireHistory(by: unknown): void {
  if (owner === by) setFireHistory(null, null)
}

/** The terrain that last loaded or cleared the history: only it acts on slider changes (#685). */
export function fireHistoryOwner(): unknown { return owner }

/** The texture bound for the history now (the shared blank when none): tests and diagnostics. */
export function fireHistoryTexture(): THREE.Texture { return historyMap.value as THREE.Texture }

/** The history currently loaded (tests and diagnostics). */
export function currentFireHistory(): FireHistory | null { return loaded }

const shared = new WeakMap<object, Node>()

/**
 * The history texel under world position `at` (x ash, y glass, z basalt, w phase), zero unless the
 * layer is loaded and turned up. One node per position node, so the obsidian mask and the surface
 * layer read the same single sample behind the same single branch.
 */
function historyAt(at: Node): Node {
  let node = shared.get(at)
  if (!node) {
    node = Fn(() => {
      const h = vec4(0, 0, 0, 0).toVar()
      If(uWeight.greaterThan(0.001), () => {
        // Texel (i, j) is centred at -size/2 + (i + 0.5) * cell, so uv = (x + size/2) / size.
        h.assign(historyMap.sample(vec2(at.x.add(uHalf), at.z.add(uHalf)).mul(uInvSize)).level(float(0)))
      })
      return h
    })()
    shared.set(at, node)
  }
  return node
}

/**
 * A deposit's amount with its edge broken up by noise `e` (about -0.4..0.4). The noise scales the
 * deposit rather than adding to it, so where a channel is absent (0: outside every vent's reach,
 * under live lava, off the history) it stays exactly absent whatever the noise.
 */
const broken = (amount: Node, e: Node, lo: number, hi: number): Node => smoothstep(lo, hi, amount.mul(e.add(1)))

/**
 * The obsidian mask with the history blended in: the old seedless vein mask `oldMask` at strength 0,
 * the history's glass at strength 1. Use it wherever the old mask was read.
 */
export function fireHistoryObsidian(oldMask: Node, at: Node): Node {
  // At weight 0 this is exactly the old mask (mix with weight 0), and historyAt skipped its sample.
  return mix(float(oldMask), historyAt(at).y, uWeight)
}

/**
 * Lay the ash and basalt (and the glass's folds) over Fire's ground colour `col` at world position
 * `at`. `cliff` and `paved` are the material's own 0..1 masks; `mid` and `fine` its noise.
 */
export function applyFireHistory(col: Node, at: Node, cliff: Node, paved: Node, mid: Node, fine: Node): Node {
  const out = col.toVar()
  If(uWeight.greaterThan(0.001), () => {
    const h = historyAt(at)
    const keep = float(1).sub(paved.mul(0.85)).mul(uStrength)
    const edge = mid.mul(0.24).add(fine.mul(0.12))

    // Old ash: pale, mottled, thin on cliffs.
    const ashAmt = broken(h.x, edge, 0.08, 0.7).mul(float(1).sub(cliff.mul(0.8))).mul(keep).toVar()
    const ashCol = mix(color(FIRE_HISTORY_COLORS.ashDark), color(FIRE_HISTORY_COLORS.ashLight), smoothstep(-0.6, 0.6, mid.add(fine.mul(0.5))))
    out.assign(mix(out, ashCol, ashAmt.mul(0.85)))

    // Folded glass: ropy bands running round the vent, bright fold crests on near-black glass.
    const glassAmt = broken(h.y, edge, 0.1, 0.6).mul(keep).toVar()
    const folds = sin(h.w.mul(6.2831853 * 7).add(mid.mul(3.5)).add(fine.mul(1.5))).mul(0.5).add(0.5)
    const glassCol = mix(color(FIRE_HISTORY_COLORS.glassDeep), color(FIRE_HISTORY_COLORS.glassFold), smoothstep(0.72, 0.96, folds).mul(0.8))
    out.assign(mix(out, glassCol, glassAmt.mul(0.95)))

    // Young basalt: fresh and smooth near its vent, rubbly and browner down the flow.
    const basaltAmt = broken(h.z, edge, 0.08, 0.55).mul(keep).toVar()
    const rubble = smoothstep(0.1, 0.9, fine.mul(0.5).add(0.5)).mul(h.w)
    const basaltCol = mix(color(FIRE_HISTORY_COLORS.basaltFresh), color(FIRE_HISTORY_COLORS.basaltOld), h.w.mul(0.6).add(rubble.mul(0.4)))
    out.assign(mix(out, basaltCol, basaltAmt.mul(0.92)))
  })
  return out
}
