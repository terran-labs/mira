/**
 * The trial of a great cave in a real world (#1999), only where `terrain.deepCave` is set: a plain made by hand, a sink with a road
 * down its wall, and the gallery and the hall of water under the plain. The plain and the sink go when the new Fire land brings its
 * own; the cave stays as it is.
 */
import type { TerrainData, TerrainPass } from '../../generate'
import { smoothstep } from '../../noise'
import { CAVERN_REACH, type CaveFrame, type CavernPlacement, FLOOR_LIFT, toLocal, toWorld } from '../cavernShape'
import { capturePatch, terrainSurfaceAt } from '../realHoles'
import { deepReachBoxes, nearLand, raisePlan, type DeepPlan } from './deepPlan'
import { deepSystem } from './deepSystem'

/** Where the mouth of the trial stands in world 255104, and how high the plain over the cave stands at its lowest. */
const TRIAL: CaveFrame = { x: 496, z: 820, dirX: 1, dirZ: 0 }, PLAIN = 12
/** The plain reaches this far past the cave and its sink before it runs out into the land, metres. */
const PLAIN_MORE = 18, PLAIN_OUT = 46
/** The sink: the radius of its floor, its depth, how far its wall leans out for each metre up, and its road's width. */
const SINK = { floor: 30, deep: 40, lean: 0.35, road: 12 }
/** The road begins and ends this far to each side of the mouth, as an angle round the sink. */
const ROAD_FROM = 0.5, ROAD_TO = 5.9

/** How high the sink's wall and road stand over its floor at `r` metres from its middle; `a` runs round from the mouth, 0 to 2 pi. */
function sinkUp(r: number, a: number): number {
  const { floor, deep, lean, road } = SINK
  if (r <= floor) return 0
  const plainWall = (r - floor) / lean
  if (a < ROAD_FROM || a > ROAD_TO) return Math.min(deep, plainWall)
  const up = deep * (a - ROAD_FROM) / (ROAD_TO - ROAD_FROM), inner = floor + up * lean
  return r < inner ? plainWall : r < inner + road ? up : Math.min(deep, up + (r - inner - road) / lean)
}

/** The placement of a great cave whose plan stands at its true heights. Its toe is at the mouth. `land` is the land's height at a place of the world. */
export function deepCavern(plan: DeepPlan, mouth: CaveFrame, seed: number, land: (x: number, z: number) => number): CavernPlacement {
  const first = plan.ways[0].nodes[0], boxes = deepReachBoxes(plan, 0)
  let s1 = 0, t0 = Infinity, t1 = -Infinity
  for (let i = 0; i < boxes.length; i += 4) { t0 = Math.min(t0, boxes[i + 1]); s1 = Math.max(s1, boxes[i + 2]); t1 = Math.max(t1, boxes[i + 3]) }
  const middleS = s1 / 2, middleT = (t0 + t1) / 2, place = { x: 0, z: 0 }
  const c: CavernPlacement = {
    ...mouth, y: first.y, length: s1, bend: 0, tunnelHalf: first.half, tunnelHeight: first.height,
    chamberLong: 0, chamberWide: 0, chamberHeight: 0, apron: 12, portal: 8,
    centreX: 0, centreZ: 0, clearRadius: Math.hypot(middleS, (t1 - t0) / 2), seed, kind: 'cavern', profile: 'catenary',
    ground: { ix0: 0, iz0: 0, nx: 0, nz: 0, heights: new Float32Array(0), volcanic: new Float32Array(0) },
    // Daylight comes in at both ends, as in every cave that runs through its hill.
    ...(plan.exit ? { length: plan.exit, through: true, exitPortal: plan.exit - 8, exitApron: 12 } : {}),
  }
  toWorld(c, middleS, middleT, place)
  c.centreX = place.x; c.centreZ = place.z
  const rim = (s: number, t: number) => { toWorld(c, s, t, place); return land(place.x, place.z) }
  c.deep = { ...plan, near: nearLand(plan, rim) }
  c.skylights = plan.shafts.map(({ s, t, radius }) => { const rimY = rim(s, t); return { s, t, worldX: place.x, worldZ: place.z, radius, floorY: plan.halls[0].floor, rimY } })
  return c
}

export const deepCavePass: TerrainPass = {
  name: 'deep caves',
  run(data: TerrainData): void { if (data.settings.deepCave && data.settings.caves) layTrial(data, TRIAL) },
}

/** Make the plain and its sink at `mouth`, and put the cave under it. */
export function layTrial(data: TerrainData, mouth: CaveFrame): CavernPlacement {
  const plan = raisePlan(deepSystem('water'), PLAIN), n = data.resolution, half = data.size / 2, { floor, deep, lean, road } = SINK
  const boxes = deepReachBoxes(plan, 0), sinkS = -floor + 1, sinkReach = floor + deep * lean + road
  let s0 = sinkS - sinkReach, s1 = 0, t0 = -sinkReach, t1 = sinkReach
  for (let i = 0; i < boxes.length; i += 4) { s0 = Math.min(s0, boxes[i]); t0 = Math.min(t0, boxes[i + 1]); s1 = Math.max(s1, boxes[i + 2]); t1 = Math.max(t1, boxes[i + 3]) }
  const at = { s: 0, t: 0 }
  const plain = (x: number, z: number) => PLAIN + 1 + Math.sin(x * 0.031 + 1.3) * Math.cos(z * 0.027)
  for (let iz = 0; iz < n; iz++) for (let ix = 0; ix < n; ix++) {
    const x = -half + ix * data.cell, z = -half + iz * data.cell, i = iz * n + ix, { s, t } = toLocal(mouth, x, z, at)
    const off = Math.hypot(Math.max(0, s0 - s, s - s1), Math.max(0, t0 - t, t - t1))
    if (off > PLAIN_MORE + PLAIN_OUT) continue
    let h = plain(x, z)
    const r = Math.hypot(s - sinkS, t)
    if (r < sinkReach + 1) {
      const a = Math.atan2(t, s - sinkS)
      const low = plan.ways[0].nodes[0].y + FLOOR_LIFT, up = sinkUp(r, a < 0 ? a + 2 * Math.PI : a)
      h = low + (h - low) * up / deep
    }
    data.heights[i] += (h - data.heights[i]) * smoothstep(PLAIN_MORE + PLAIN_OUT, PLAIN_MORE, off)
  }
  return layDeepCave(data, mouth, PLAIN)
}

/** Put a great cave under land that is there already. Its toe is at `mouth`, and `low` is the lowest ground on its roof. */
export function layDeepCave(data: TerrainData, mouth: CaveFrame, low: number, part: 'water' | 'whole' = 'water'): CavernPlacement {
  const c = deepCavern(raisePlan(deepSystem(part), low), { x: mouth.x, z: mouth.z, dirX: mouth.dirX, dirZ: mouth.dirZ }, 0x1999 ^ data.seed, (x, z) => terrainSurfaceAt(data, x, z))
  capturePatch(data, c, c.clearRadius + CAVERN_REACH + 3 * data.cell)
  ;(data.caverns ??= []).push(c)
  return c
}
