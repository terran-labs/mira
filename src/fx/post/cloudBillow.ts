/**
 * Billow detail on the low cloud deck, added where it can be resolved (#859).
 *
 * The march already carries a detail noise that eats a cloud's edge into wisps, and fades it out
 * wherever one march step is longer than the detail, because detail finer than a step only shimmers
 * (cloudStrata.ts). At High that is nearly every cloud seen from the ground, so they read as smooth
 * blobs. The owner, 23 December 2026, shown three looks made from existing settings: "None is enough:
 * build real billow detail into the shapes".
 *
 * This adds the same detail noise after the march, at the frame's own resolution, where the reduced
 * cloud buffer is laid over the scene. It is read where the eye's line meets the middle of the deck,
 * in the march's own noise coordinates and with the wind's drift, so it stays on the cloud as the
 * camera turns and as the cloud moves. It is a pure function of the pixel and the frame: nothing is
 * kept from one frame to the next, so it adds no flicker of its own.
 *
 *   edge  bites and bulges the cloud's outline where it is partly opaque
 *   body  lightens the heads and darkens the creases between them inside the cloud
 *
 * Cost: one read of a 32^3 volume on pixels that show cloud, none elsewhere. Both settings default
 * to 0, and at 0 the graph is the graph it was. Limit: the noise sits on one level of the deck, so
 * against a tall tower seen from close under it the detail slides a little with the camera's height.
 */
import { Vector2 } from 'three/webgpu'
import { Fn, If, clamp, dot, float, max, renderGroup, texture3D, time, uniform, vec3, vec4 } from 'three/tsl'
import { atlasTiles } from './cloudLook'
import { cloudAtlas } from './cloudAtlas'
import { postCloudBillowBody, postCloudBillowEdge, postCloudBillowSize } from './params'

type N = any

/** Detail tiles to a shape tile, and the march's turnover rates, as cloudStrata.ts has them. */
const DETAIL_TILES = 4, EVOLVE = 300, EV_SHAPE = 0.004, EV_DETAIL = 0.02
/** The level of the deck the noise is read on, as a share of its thickness. */
export const BILLOW_DECK_SHARE = 0.5
/** Octave weights of the detail volume's three channels, coarse to fine. */
const OCTAVES = [0.625, 0.25, 0.125] as const
/** The detail fades between these multiples of its own coarsest cell, by distance along the eye's line: past the second it is smaller than a few pixels and would only sparkle. */
export const BILLOW_FADE_FROM = 60, BILLOW_FADE_TO = 220
/** Most the outline moves, as a share of opacity, and most the body's light changes. */
export const BILLOW_EDGE_MOST = 0.6, BILLOW_BODY_MOST = 0.35

const u = {
  edge: uniform(0).setGroup(renderGroup) as N,
  body: uniform(0).setGroup(renderGroup) as N,
  /** Noise tiles per metre, the wind's drift in tiles, and the deck level the noise is read on (m). */
  tileScale: uniform(1 / 500).setGroup(renderGroup) as N,
  drift: uniform(new Vector2()).setGroup(renderGroup) as N,
  height: uniform(400).setGroup(renderGroup) as N,
  /** The noise's vertical coordinate at that level, and how fast it turns over. */
  slice: uniform(0).setGroup(renderGroup) as N,
  rate: uniform(0).setGroup(renderGroup) as N,
  /** 1 / (fade span) and the fade's start, metres. */
  fadeFrom: uniform(1e6).setGroup(renderGroup) as N,
  invFadeSpan: uniform(1e-6).setGroup(renderGroup) as N,
}
export const cloudBillowUniforms = u

export interface CloudBillowFrame {
  base: number; thickness: number; worldSize: number; cells: number; driftX: number; driftZ: number; speed: number
}

/** Metres across one coarsest cell of the detail noise, for a deck of `cells` lattice cells across `worldSize`. */
export function billowCellMetres(worldSize: number, cells: number, noiseTiles = DETAIL_TILES): number {
  const size = Number.isFinite(worldSize) && worldSize > 0 ? worldSize : 2048
  return size / (atlasTiles(Number.isFinite(cells) && cells > 0 ? cells : 1) * billowTiles(noiseTiles) * 4)
}

/**
 * Noise tiles to a shape tile, from post.cloudBillowSize. The march's own 4 is fine wisps, which on a
 * drawn outline read as grain (first frames, 23 December 2026); about 1 makes heads a fraction of a cloud wide.
 */
export function billowTiles(setting: number): number {
  return Number.isFinite(setting) ? Math.min(DETAIL_TILES, Math.max(0.25, setting)) : 1
}

/** How much of the detail survives at `distance` metres along the eye's line, 1 near to 0 far. */
export function billowFade(distance: number, cellMetres: number): number {
  if (!Number.isFinite(distance) || !(cellMetres > 0)) return 0
  const t = Math.min(1, Math.max(0, (distance - BILLOW_FADE_FROM * cellMetres) / ((BILLOW_FADE_TO - BILLOW_FADE_FROM) * cellMetres)))
  return 1 - t
}

/**
 * Opacity after the outline has been bitten: `noise` 0..1 (0.5 leaves it alone), `edge` the setting's
 * share. Clear sky stays clear and solid cloud stays solid, whatever the noise.
 */
export function billowOpacity(opacity: number, noise: number, edge: number): number {
  if (!Number.isFinite(opacity)) return 0
  const a = Math.min(1, Math.max(0, opacity))
  if (!Number.isFinite(noise) || !Number.isFinite(edge)) return a
  const partly = 4 * a * (1 - a)
  return Math.min(1, Math.max(0, a - partly * (noise - 0.5) * 2 * Math.min(1, Math.max(0, edge)) * BILLOW_EDGE_MOST * 0.5))
}

/** Per frame, from Environment beside the cloud shadow's numbers: where the deck's noise is. No allocation. */
export function updateCloudBillow(f: CloudBillowFrame): void {
  const edge = Math.min(1, Math.max(0, Number(postCloudBillowEdge.value) || 0)), body = Math.min(1, Math.max(0, Number(postCloudBillowBody.value) || 0))
  u.edge.value = edge * BILLOW_EDGE_MOST * 0.5
  u.body.value = body * BILLOW_BODY_MOST
  if (!(edge > 0 || body > 0)) return
  const worldSize = Number.isFinite(f.worldSize) && f.worldSize > 0 ? f.worldSize : 2048
  const cells = Number.isFinite(f.cells) && f.cells > 0 ? f.cells : 1
  const base = Number.isFinite(f.base) ? f.base : 400
  const thickness = Number.isFinite(f.thickness) && f.thickness >= 0 ? f.thickness : 0
  const tiles = atlasTiles(cells), tileScale = tiles / Math.max(1, worldSize), perCell = tiles / cells
  const noiseTiles = billowTiles(Number(postCloudBillowSize.value))
  u.tileScale.value = tileScale * noiseTiles
  ;(u.drift.value as Vector2).set((Number.isFinite(f.driftX) ? f.driftX : 0) * perCell * noiseTiles, (Number.isFinite(f.driftZ) ? f.driftZ : 0) * perCell * noiseTiles)
  u.height.value = base + thickness * BILLOW_DECK_SHARE
  u.slice.value = thickness * BILLOW_DECK_SHARE * tileScale * noiseTiles
  const speed = Number.isFinite(f.speed) ? f.speed : 0
  // Big heads turn over as slowly as the shape they sit on; fine ones as fast as the march's wisps.
  u.rate.value = speed * EVOLVE * (EV_SHAPE * noiseTiles + EV_DETAIL * (noiseTiles / DETAIL_TILES))
  const cell = billowCellMetres(worldSize, cells, noiseTiles)
  u.fadeFrom.value = BILLOW_FADE_FROM * cell
  u.invFadeSpan.value = 1 / ((BILLOW_FADE_TO - BILLOW_FADE_FROM) * cell)
}

/** Whether either setting asks for the detail: the graph only carries it when one does. */
export function cloudBillowWanted(): boolean {
  return Number(postCloudBillowEdge.value) > 0 || Number(postCloudBillowBody.value) > 0
}

let detailNode: N = null
let billowFn: N = null

/**
 * The premultiplied cloud layer `deck` (rgb, opacity) with billow detail, for the pixel whose eye line
 * is the world direction `ray` from `eye`. Call only in a graph built with cloudBillowWanted().
 */
export function cloudBillow(deck: N, ray: N, eye: N): N {
  if (!billowFn) {
    detailNode = texture3D(cloudAtlas().detail)
    billowFn = Fn(([layer, dir, from]: N[]) => {
      const out = vec4(layer).toVar()
      const a = float(layer.a).toVar()
      // Clear sky and pixels looking level or down at the deck are left alone: the eye's line must climb to it.
      If(a.greaterThan(0.004).and(dir.y.greaterThan(0.03)).and(u.height.greaterThan(from.y)), () => {
        const along = u.height.sub(from.y).div(dir.y).toVar()
        const fade = clamp(float(1).sub(along.sub(u.fadeFrom).mul(u.invFadeSpan)), 0, 1).toVar()
        If(fade.greaterThan(0.004), () => {
          const place = from.xz.add(dir.xz.mul(along)).mul(u.tileScale).add(u.drift)
          const wisps = detailNode.sample(vec3(place.x, u.slice.add((time as N).mul(u.rate)), place.y)).level(float(0)).rgb
          // 0 in the creases between heads to 1 on a head; 0.5 changes nothing.
          const noise = dot(wisps, vec3(OCTAVES[0], OCTAVES[1], OCTAVES[2])).sub(0.5).mul(2).mul(fade).toVar()
          const partly = a.mul(float(1).sub(a)).mul(4)
          const bitten = clamp(a.sub(partly.mul(noise).mul(u.edge)), 0, 1).toVar()
          // Heads catch the light, creases lose it; a premultiplied layer scales with its opacity.
          const lit = float(1).add(noise.mul(u.body).mul(a))
          out.assign(vec4(layer.rgb.mul(bitten.div(max(a, 0.004))).mul(lit), bitten))
        })
      })
      return out
    })
  }
  return billowFn(deck, ray, eye)
}
