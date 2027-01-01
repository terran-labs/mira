/**
 * The world from straight above, for maps (Terrain.mapColourAt): a grid of 0xRRGGBB colours
 * baked once per world, sea and freeze. Its own ground palette by height and slope, snow
 * above the snow line (on Glacial, wherever the slope holds it), shore at the waterline, the sea as water or lava, ice when frozen,
 * and the lake, pools and rivers. No renderer imports, so tests read it directly.
 */
import { Vector3 } from 'three/webgpu'
import type { TerrainData } from './generate'
import { glacialFieldPhases, LOOK_GLACIAL, sampleGlacialField } from './glacialFields'
import { glacialGroundColour, glacialTones, type RGB } from './glacialGround'
import { lavaSurfaceAt, riverProfileAt } from './lava'
import { paletteFor, SEA_ICE } from './palettes'
import {
  BADLANDS_PROVINCE_COLORS, KALRAITH_OBSIDIAN_COLORS, LOOK_BADLANDS, LOOK_KALRAITH,
  badlandsProvinces, kalraithObsidianZone, type BadlandsProvinces,
} from './regionalGeology'
import { ROAD_WIDTH } from './roadConstants'
import { obsidianMap } from './obsidianBlades/map'
import type { HeightSampler } from './sampler'
import { defaultLiquid, type LiquidSample } from './inlandLiquid'
import { sampleGrid } from './surface'
import { nearCavern } from './caves/cavernLayout'
import { CAVERN_REACH, planDistance, toLocal } from './caves/cavernShape'
import { cavernRoofAt } from './caves/cavernVolume'
import { wrapDelta } from '../../../shared/wrap'

/** Cells across the baked grid: 8 m each on a 2 km world, finer than any minimap draws. */
export const MAP_GRID = 256

/** Immutable for the lifetime of a map bake. Omitted for the standard world palette. */
export type MapSurface = Readonly<Record<
  'terrain' | 'snow' | 'shore' | 'roads' | 'sea' | 'ice' | 'rivers' | 'lakes' | 'pools' | 'lava', boolean
>>

const mixHex = (a: number, b: number, t: number): number => {
  if (!(t > 0)) return a
  if (t >= 1) return b
  const u = 1 - t
  return (
    (((a >> 16 & 255) * u + (b >> 16 & 255) * t) << 16)
    | (((a >> 8 & 255) * u + (b >> 8 & 255) * t) << 8)
    | ((a & 255) * u + (b & 255) * t)
  )
}

const encode = (c: number): number => Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055))
const hexOf = (c: Readonly<RGB>): number => (encode(c[0]) << 16) | (encode(c[1]) << 8) | encode(c[2])

/** A new world needs its first picture immediately. */
export function bakeMapColours(...args: Parameters<typeof mapColourSteps>): Uint32Array {
  const steps = mapColourSteps(...args)
  for (;;) {
    const row = steps.next()
    if (row.done) return row.value
  }
}

/** Yield between rows so a settled sea can be painted over several frames. */
export function* mapColourSteps(data: TerrainData, sampler: Pick<HeightSampler, 'heightAt' | 'normalAt'>,
  /** `open`: on a frozen sea, true where an open lead leaves water (#892). */
  sea: { sea: number; lava: boolean; frozen: boolean; snow: number; open?: (x: number, z: number) => boolean },
  /** The river lines the water is drawn at (falls.ts waterRiverLines); planned lines if undefined. */
  rivers?: readonly (readonly { x: number; y: number; z: number }[])[], layers?: MapSurface): Generator<void, Uint32Array> {
  const n = MAP_GRID, invN = 1 / n, size = data.size, pal = paletteFor(data.settings.look), dry = data.settings.dry > 0
  const summit = Math.max(1, data.layout.summitHeight), invSummit = 1 / summit
  const out = new Uint32Array(n * n), normal = new Vector3()
  const seaLevel = sea.sea, seaLava = sea.lava, seaFrozen = sea.frozen, snowLine = sea.snow
  const frozenColor = mixHex(SEA_ICE.old, SEA_ICE.floe, 0.5)
  const hit: LiquidSample = {}
  const fallback = defaultLiquid(data.settings)
  const lakeColor = seaFrozen && layers?.ice !== false ? frozenColor : mixHex(pal.seaDeep, pal.seaShallow, 0.6)
  const roadColor = mixHex(pal.roadLight, pal.roadLine, 0.35)
  const roadReach = ROAD_WIDTH * 0.65, invRoadReach = 1 / roadReach
  const hasRoad = data.roadDist.length > 0
  const shoreTop = seaLevel + 6
  const glass = layers?.terrain === false ? undefined : obsidianMap(data.bladeClusters ?? [], data.fireShelves ?? [], size, n)
  const groundDark = pal.groundDark, groundLight = pal.groundLight
  const rockDark = pal.rockDark, shore = pal.shore, snow = pal.snow
  const seaDeep = pal.seaDeep, seaShallow = pal.seaShallow
  // Select whole bodies once. Never edit the world data or filter the river lines out of order.
  const inland = !dry
  const lavaData = layers ? {
    lake: layers.lakes ? data.lava.lake : null,
    pools: layers.pools ? data.lava.pools : [],
    rivers: layers.rivers ? data.lava.rivers : [],
  } : data.lava
  const showSea = seaLava ? layers?.lava !== false : layers?.sea !== false
  const neutral = 0x28303c
  const isKalraith = data.settings.look === LOOK_KALRAITH
  const isBadlands = data.settings.look === LOOK_BADLANDS
  // Glacial's three grounds are laid by slope and the glacier's field, as its shader lays them (#1441).
  const glacial = data.settings.look === LOOK_GLACIAL ? glacialFieldPhases(data.seed) : null
  const glacialRock = glacial ? hexOf(glacialTones().rock) : 0, glacialAt: RGB = [0, 0, 0]
  const badProv: BadlandsProvinces = { painted: 1, alkali: 0, basalt: 0, hoodoo: 0 }
  const caverns = data.caverns
  const hasCaverns = Boolean(caverns && caverns.length > 0)
  const cavLocal = { s: 0, t: 0 }
  for (let iz = 0; iz < n; iz++) {
    if (iz > 0 && iz % (n / 4) === 0) yield
    const z = ((iz + 0.5) * invN - 0.5) * size
    const rowOffset = iz * n
    for (let ix = 0; ix < n; ix++) {
      const x = ((ix + 0.5) * invN - 0.5) * size
      let h = sampler.heightAt(x, z)
      let roofSlope = -1
      // Dry coastal tide-grotto roofs stand above sea level over a flooded floor: read the
      // pre-carve roof of the covering cavern so the minimap paints cliff land instead of ocean blue (#705).
      if (!dry && h <= seaLevel && hasCaverns && nearCavern(data, x, z, CAVERN_REACH)) {
        for (let ci = 0; ci < caverns!.length; ci++) {
          const cav = caverns![ci]
          const rMax = cav.clearRadius + CAVERN_REACH
          const dx = wrapDelta(x, cav.centreX, size), dz = wrapDelta(z, cav.centreZ, size)
          if (dx * dx + dz * dz > rMax * rMax) continue
          const cx = cav.centreX - dx, cz = cav.centreZ - dz
          toLocal(cav, cx, cz, cavLocal)
          if (cavLocal.s < cav.portal - 2 || planDistance(cav, cavLocal.s, cavLocal.t) >= CAVERN_REACH) continue
          const roof = cavernRoofAt(data, cav, cx, cz)
          if (roof > h && roof > seaLevel) {
            h = roof
            const dxR = cavernRoofAt(data, cav, cx + data.cell, cz) - cavernRoofAt(data, cav, cx - data.cell, cz)
            const dzR = cavernRoofAt(data, cav, cx, cz + data.cell) - cavernRoofAt(data, cav, cx, cz - data.cell)
            const inv2c = 0.5 / data.cell
            const gx = dxR * inv2c, gz = dzR * inv2c
            roofSlope = 1 - 1 / Math.sqrt(1 + gx * gx + gz * gz)
          }
        }
      }
      let c: number
      if (!dry && h <= seaLevel) {
        if (!showSea) c = neutral
        else if (seaLava) {
          const d = 1 + (h - seaLevel) / 30
          c = mixHex(0x2a0703, 0xff7a1a, 0.35 + 0.4 * (d > 0 ? d : 0))
        } else if (seaFrozen && layers?.ice !== false && !sea.open?.(x, z)) {
          c = frozenColor
        } else {
          c = mixHex(seaDeep, seaShallow, 1 + (h - seaLevel) / 40)
        }
      } else {
        const slope = roofSlope >= 0 ? roofSlope : 1 - sampler.normalAt(x, z, normal).y
        c = mixHex(groundDark, groundLight, 0.3 + 0.6 * (h > 0 ? h : 0) * invSummit)
        if (slope > 0.12) c = mixHex(c, rockDark, (slope - 0.12) * 4)
        if (glacial) {
          c = layers?.snow === false ? glacialRock : hexOf(glacialGroundColour(sampleGlacialField(x, z, size, glacial), slope, glacialAt))
        } else if (isKalraith) {
          const obs = kalraithObsidianZone(x, z, size)
          if (obs > 0.01) c = mixHex(c, slope > 0.16 ? KALRAITH_OBSIDIAN_COLORS.rockDark : KALRAITH_OBSIDIAN_COLORS.groundLight, obs * 0.9)
        } else if (isBadlands) {
          badlandsProvinces(x, z, size, badProv)
          if (badProv.alkali > 0.02 && slope < 0.25) c = mixHex(c, BADLANDS_PROVINCE_COLORS.alkaliFlat, badProv.alkali * 0.8)
          if (badProv.basalt > 0.02) c = mixHex(c, BADLANDS_PROVINCE_COLORS.basaltDark, badProv.basalt * (slope > 0.14 ? 0.85 : 0.45))
          if (badProv.hoodoo > 0.02) c = mixHex(c, BADLANDS_PROVINCE_COLORS.hoodooOchre, badProv.hoodoo * 0.65)
        }
        if (layers?.terrain === false) c = neutral
        if (layers?.shore !== false && !dry && h < shoreTop) c = mixHex(c, shore, (shoreTop - h) * 0.25)
        if (!glacial && layers?.snow !== false && h > snowLine && slope < 0.48) {
          const snowSlope = (0.48 - slope) / 0.26
          const sFactor = snowSlope < 1 ? snowSlope : 1
          const hFactor = (h - snowLine) / 30
          c = mixHex(c, snow, (hFactor < 1 ? hFactor : 1) * sFactor)
        }
        if (glass?.[rowOffset + ix]) c = mixHex(c, 0x110f0e, 0.87)
        if (hasRoad && layers?.roads !== false) {
          const rd = sampleGrid(data, data.roadDist, x, z)
          if (rd < roadReach) {
            c = mixHex(c, roadColor, (1 - rd * invRoadReach) * 0.72)
          }
        }
        // The highest inland body chooses its own colour.
        if (inland && lavaSurfaceAt(lavaData, x, z, -Infinity, rivers, undefined, riverProfileAt, hit) > h - 0.5) {
          const molten = (hit.liquid ?? fallback) === 'lava'
          if (!molten || layers?.lava !== false) c = molten ? 0xff7a1a : lakeColor
        }
      }
      out[rowOffset + ix] = c
    }
    yield
  }
  return out
}
