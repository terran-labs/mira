/**
 * What the low deck's cloud is made of (#954): how dense a body is, and how solid a column of it looks from
 * outside. For whatever draws or lights that deck without marching it, a painted deck or a light map, so it is as
 * solid there as in the march (cloudStrata.ts).
 *
 * The march and this file agree by sharing the numbers below: the extinction, the density of a body and how that
 * density grows with height. The march does not call cloudSolidity. It cuts the shape noise step by step, and this
 * is what those steps add up to straight through a column that is cloud from base to top.
 */
import { clamp, exp, float, max, min, mix, renderGroup, uniform } from 'three/tsl'
import { params } from '../../../shared/params'
import { atmosphereValue } from '../../world/weather/params'
import { COVER_FILL, KIND_TOP, MOIST_TOP, deckThickness, kindTop, strataFor } from './cloudLook'
import { cloudShapeStep } from './cloudRelief'
import { postCloudBillow, postCloudBody, postCloudDepth, postCloudShape, postClouds } from './params'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Extinction per metre of full-density cloud along a sight line: cloudStrata.ts EXTINCTION, which imports this file. A test holds them equal. */
export const CLOUD_EXTINCTION = 0.04
/** Density a cloud's body is raised to with post.cloudBody at 1: a sight line is mostly absorbed in about 25 m. */
export const BODY_DENSITY = 1
/** A deck thinner than this is on its way to no cloud at all, and takes only its share of the body. */
const BODY_FADE = 0.1
/** A body's density at the deck's base, and what it gains by the deck's top, as shares of the deck's density. */
export const DENSITY_FOOT = 0.7, DENSITY_RISE = 0.6

/**
 * The deck's density with `body` (0 to 1) of post.cloudBody. Never less than the deck had, so a planet whose
 * air already makes heavy cloud (Mire) gets no heavier, and none where there is none. Built in from shape 1 up
 * (post.cloudShape, cloudRelief.ts cloudShapeStep): pass `body` as 0 under that.
 */
export function cloudBodyDensity(density: number, body: number, air = 1): number {
  if (!(density > 0) || !(body > 0)) return density
  const solid = BODY_DENSITY * Math.max(0, Math.min(1, air)) * Math.min(1, density / BODY_FADE)
  return density + Math.max(0, solid - density) * Math.min(1, body)
}

/**
 * How solid a column of the deck looks from straight below or above, 0 clear to 1 opaque.
 *
 * `cover` is the share of the column's height that is cloud: 1 inside a cloud, 0 in a gap, between them at an edge,
 * once the shape noise has been cut by coverNeed(localCover(...)). For the average over many clouds do not pass
 * their share of the sky here, which would draw one even veil. Take the solidity at a cover of 1 and multiply that
 * by the share, so the gaps stay clear.
 *
 * `kind` and `moisture` are the weather map's G and B there, `density` comes from cloudBodyDensity and `thickness`
 * is the deck's in metres (cloudLook.ts deckThickness). A slanted sight line passes `thickness` divided by the
 * sine of its height. What post.cloudBaseSpread adds to a tower's height is left out.
 */
export function cloudSolidity(cover: number, kind: number, moisture: number, density: number, thickness: number): number {
  const top = kindTop(kind, moisture)
  const depth = CLOUD_EXTINCTION * Math.max(0, density) * Math.max(0, thickness) * top * (DENSITY_FOOT + DENSITY_RISE * 0.5 * top)
  return 1 - Math.exp(-Math.max(0, Math.min(1, cover)) * depth)
}

/** The shader's copy of cloudSolidity: the same arguments as nodes. */
export function cloudSolidityNode(cover: N, kind: N, moisture: N, density: N, thickness: N): N {
  const k2 = clamp(kind, 0, 1).mul(2)
  const top = min(1, mix(float(KIND_TOP.sheet), float(KIND_TOP.cumulus), clamp(k2, 0, 1))
    .add(clamp(k2.sub(1), 0, 1).mul(KIND_TOP.tower - KIND_TOP.cumulus))
    .add(clamp(moisture, 0, 1).mul(MOIST_TOP))).toVar()
  const depth = max(0, density).mul(CLOUD_EXTINCTION).mul(max(0, thickness)).mul(top).mul(top.mul(DENSITY_RISE * 0.5).add(DENSITY_FOOT))
  return float(1).sub(exp(clamp(cover, 0, 1).mul(depth).negate()))
}

// The deck everybody shares -------------------------------------------------------------------

const world = (id: string, usual: number): number => { const v = params.get(id)?.value; return typeof v === 'number' && Number.isFinite(v) ? v : usual }

/**
 * The low deck's density and its thickness in metres as every player in a room has them: the world's own settings,
 * and the registry default of each cloud setting a player may hold at another value (weatherState.ts, WHO AGREES).
 * What one player's sliders make of the deck is in cloudStrata.ts, for the march alone.
 */
export function sharedDeck(out = { density: 0, thickness: 0 }): { density: number; thickness: number } {
  const air = Math.max(0, Math.min(2.2, atmosphereValue())), drawn = postClouds.def.default
  const body = cloudShapeStep(postCloudShape.def.default) ? postCloudBody.def.default : 0
  out.density = cloudBodyDensity(world('weather.cloudDensity', 0.4) * Math.min(1, air) * drawn, body, Math.min(1, air) * Math.min(1, drawn))
  out.thickness = deckThickness(postCloudDepth.def.default, strataFor(Math.round(world('terrain.look', 2)), air), postCloudBillow.def.default)
  return out
}
const shared = { density: 0, thickness: 0 }
const sharedDensity = uniform(0).setGroup(renderGroup).onRenderUpdate(() => sharedDeck(shared).density) as N
const sharedThickness = uniform(0).setGroup(renderGroup).onRenderUpdate(() => sharedDeck(shared).thickness) as N

/**
 * How much of the sky the deck takes where the weather map's cover is `cover` (cloudLook.ts localCover, 0 to
 * COVER_MOST), for numbers and for nodes: the share of the shape noise that clears it low in the deck, times how
 * solid a cloud there is. `kind` and `moisture` are the map's there. This is a CloudBody as weatherState.ts
 * setCloudBody takes it, which would hand the result to every slice as `solid`.
 *
 * TODO(954, travelling weather): nothing in the game reads this or sharedDeck yet. Until setCloudBody is called, weatherState.ts
 * takes a cloud to be as solid as its cover. Whoever wires it decides first what phones should get: sharedDeck follows the
 * default post.cloudShape, so it is the solid deck of Cinematic and Ultra on computers, while phones, tablets and High and
 * below draw the plain thin one. It must then be set before the sky builds a shader, which keeps the body it finds.
 */
export const cloudBody = {
  number(cover: number, kind: number, moisture: number): number {
    const deck = sharedDeck(shared)
    return Math.max(0, Math.min(1, cover)) * COVER_FILL * cloudSolidity(1, kind, moisture, deck.density, deck.thickness)
  },
  node(cover: N, kind: N, moisture: N): N {
    return clamp(cover, 0, 1).mul(COVER_FILL).mul(cloudSolidityNode(float(1), kind, moisture, sharedDensity, sharedThickness))
  },
}
