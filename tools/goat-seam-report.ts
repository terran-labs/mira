/**
 * Alpine #1528. Survey the family a fresh ?meet=goat visitor is offered, on the existing round.
 * node tools/with-vite.mjs tools/goat-seam-report.ts [seeds...]
 * Geometry and available time only. Body contacts, moving vehicles and actual frames need a replay.
 */
import * as THREE from 'three/webgpu'
import { wrapDelta } from '../shared/wrap'
import { BUGGY_EYE, BUGGY_REST } from '../src/core/chaseStand'
import type { Game } from '../src/core/Game'
import { createCast } from '../src/world/creatures/cast'
import { MEET_BERTH, MEET_HERD, meetReply } from '../src/world/creatures/meet'
import { GOAT_MAX_SLOPE, PERCH_SLOPE } from '../src/world/creatures/worldFauna/goatHabitat'
import { LINK_HOUR, planetHourFor } from '../src/world/linkStart'
import { applyPlanet } from '../src/world/planets'
import { seaLevel, snapSeaLevel } from '../src/world/seaLevel'
import { setDayClock } from '../src/world/sky/dayCycle'
import { sunDayEpoch, sunTimeOfDay } from '../src/world/sky/skyParams'
import { sunWhere } from '../src/world/sky/sunWhere'
import { faunaGround } from '../src/world/terrain/faunaGround'
import { generateTerrain } from '../src/world/terrain/generate'
import { hardGround } from '../src/world/terrain/goatTrails/hardGround'
import { openGround } from '../src/world/terrain/openGround'
import { DEFAULT_OUTCROP_RECIPES } from '../src/world/terrain/outcropRecipes'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from '../src/world/terrain/roadConstants'
import { HeightSampler } from '../src/world/terrain/sampler'
import { currentTerrainSettings } from '../src/world/terrain/settings'
import { TerrainOutcroppings } from '../src/world/terrain/TerrainOutcroppings'

const sample = [373048, 894493, 4, 7, 42, 2024, 4242, 1, 99, 123, 555, 349433, 23, 29, 145, 365, 572, 1012, 7070, 31011, 71299, 940128]
type Point = { x: number; z: number }
const dist = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.z - a.z)
const along = (a: Point, b: Point, t: number) => ({ x: a.x + t * (b.x - a.x), z: a.z + t * (b.z - a.z) })
const around = (a: Point, r: number, angle: number) => ({ x: a.x + r * Math.cos(angle), z: a.z + r * Math.sin(angle) })
const up = (rise: number) => 1 / Math.sqrt(1 + rise * rise)
const level = Math.cos(20 * Math.PI / 180) // meet.ts, EASY
const step = 3 * Math.sqrt(1 - level * level) / level + .2

function inspect(seed: number) {
  let now = 1_800_000_000
  setDayClock(() => now)
  applyPlanet('alpine', seed, { nameSeed: 1, fresh: true })
  snapSeaLevel()
  const data = generateTerrain(seed, currentTerrainSettings()), sampler = new HeightSampler(data), size = data.size
  const game = { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), isPaused: false, add() {}, remove() {} } as unknown as Game
  const walls = new TerrainOutcroppings(game.scene, {} as never, sampler, game.camera, DEFAULT_OUTCROP_RECIPES, true)
  const free = openGround(data, [walls]), water = faunaGround(sampler, seaLevel())
  const cast = createCast({ game, data, sampler, ...water, ...free, liquidHeightAt: water.stillWater })!
  try {
    const normal = new THREE.Vector3()
    const heightAt = (x: number, z: number) => sampler.heightAt(x, z)
    const upAt = (x: number, z: number) => sampler.normalAt(x, z, normal).y
    const h = (p: Point) => heightAt(p.x, p.z)
    const ground = { size, heightAt, upAt, clear: free.clear, liquidHeightAt: water.stillWater, lavaAt: () => false,
      sunAt: (x: number, z: number) => sunWhere(x, z, size) }
    const ask = (t: number, name = 'goat') => cast.whereabouts!(name, t)
    const bands = cast.goats!.bands(), preferred = ask(now)!
    const family = (p: Point) => bands.homes.findIndex(q => q.x === p.x && q.z === p.z)
    const first = family(preferred.lives!), cycle = bands.plan.groups[first].cycle
    const near = (home: Point, p: Point) => ({ x: home.x + wrapDelta(home.x, p.x, size), z: home.z + wrapDelta(home.z, p.z, size) })
    const distance = (a: Point, b: Point) => dist(a, near(a, b))
    // The link can offer a different adult or a different family. Only the latter changes the home.
    const arrivals: { g: number; position: Point }[] = []
    let missing = 0
    for (const shape of [16 / 9, 390 / 844]) for (let i = 0; i < 6; i++) {
      now = 1_800_000_041 + cycle * i / 6
      let start = meetReply('goat', ask, now, ground, shape)
      for (let j = 0; start && j < 2; j++) {
        sunTimeOfDay.value = planetHourFor(start.home, size, LINK_HOUR, now)
        sunDayEpoch.value = now
        start = meetReply('goat', ask, now, ground, shape)
      }
      if (!start?.position) { missing++; continue }
      // A start without a lens has no follow name. Identify its family by the animal in the reply.
      const at = start.animal
      const g = start.follow ? family(ask(now, start.follow)!.lives!)
        : bands.homes.reduce((best, q, i) => distance(q, at) < distance(bands.homes[best], at) ? i : best, 0)
      if (distance(bands.homes[g], at) > bands.homes[g].radius + 5) throw Error(`Unknown home on ${seed}`)
      arrivals.push({ g, position: start.position })
    }
    const hard = hardGround(data, heightAt, seaLevel(), { pbr: true, useF16: false, shift: { x: 0, y: 0 } })
    const spread = Math.max(0, ...arrivals.flatMap(a => arrivals.map(b => distance(a.position, b.position))))
    const families = [...new Set([first, ...arrivals.map(a => a.g)])].map(g => {
      const home = bands.homes[g], { members, cycle, phase, grid, stops } = bands.plan.groups[g]
      const localPoint = (p: Point) => near(home, p)
      const starts = arrivals.filter(a => a.g === g).map(a => localPoint(a.position))
      const adult = ['goat', ...preferred.instead ?? []].find(name => family(ask(now, name)!.lives!) === g)!
      const circuit = ask(now, adult)!.about!().way.map(localPoint)
      sunTimeOfDay.value = planetHourFor(home.x, size, LINK_HOUR, now)
      const sun = sunWhere(home.x, home.z, size)
      const grade = ROAD_FLAT_HALF + ROAD_SHOULDER
      const roads = data.roads.flatMap(r => r.points.map(localPoint).filter(p => dist(home, p) < bands.homes[g].radius + grade + 12))
      const clearRoad = (p: Point) => roads.every(q => dist(p, q) > grade + 4)
      const room = (p: Point) => {
        const { cell, corner, n, clearance } = grid!
        const i = Math.floor((p.x - corner[0]) / cell), j = Math.floor((p.z - corner[1]) / cell)
        return i >= 0 && j >= 0 && i < n && j < n ? clearance[j * n + i] : 0
      }
      const firm = (p: Point, r: number) => upAt(p.x, p.z) >= level && free.open(p.x, p.z, r) && h(p) > water.stillWater(p.x, p.z)
      const parks = (p: Point) => firm(p, MEET_BERTH) && [0, 1, 2, 3].every(i => Math.abs(h(around(p, 3, i * Math.PI / 2)) - h(p)) < step)
        && circuit.every(q => dist(q, p) > MEET_HERD)
      const view = (p: Point, seam: Point) => {
        const n = Math.ceil(dist(p, seam) * 4), eye = h(p) + BUGGY_EYE + BUGGY_REST
        // Check the kid's lower contact height along the whole sight line.
        for (let i = 1; i < n; i++) {
          const q = along(p, seam, i / n)
          if (h(q) + .06 > eye + (h(seam) + .2 - eye) * i / n || !free.open(q.x, q.z, .12)) return false
        }
        return true
      }
      const counts = { pauses: 0, firm: 0, rock: 0, walks: 0, time: 0, parked: 0, visible: 0 }
      let best: { score: number; seam: Point; park: Point; stop: number; spare: number; at: number; reach: number; far?: number; seen: number } | undefined
      for (let s = 0; s < stops.length; s++) {
        const arrived = Math.max(...members.map(({ legs }) => {
          const l = legs[(s + stops.length - 1) % stops.length]
          return l.start + l.pre + l.move + l.post - (s ? 0 : cycle)
        }))
        const spare = Math.min(...members.map(({ legs }) => (legs[s].turn ?? legs[s]).start)) - arrived
        if (spare < 8) continue
        counts.pauses++
        const seats = members.map(({ legs }) => ({ x: legs[s].path.x[0], z: legs[s].path.z[0] }))
        const centre = seats.reduce((p, q) => ({ x: p.x + q.x / 4, z: p.z + q.z / 4 }), { x: 0, z: 0 })
        const local = circuit.filter(p => dist(p, centre) < 8)
        const places = starts.filter(parks)
        for (const r of [15, 14, 16, 13, 17, 12, 18, 11, 19, 10, 20, 9, 21, 8, 22, 7, 23, 6, 24, 5, 25, 26, 27, 28, 29]) for (let k = 0; k < 96; k++) {
          const p = around(centre, r, Math.PI * k / 48)
          if (parks(p)) places.push(p)
        }
        for (const r of [1, 1.5, 2, 2.5, 3, 3.5, 4]) for (let k = 0; k < 48; k++) {
          const seam = around(centre, r, Math.PI * k / 24)
          if (room(seam) < .75 || !free.open(seam.x, seam.z, .8) || !clearRoad(seam) || local.some(q => dist(q, seam) < 1.1)) continue
          counts.firm++
          if (hard(seam.x, h(seam), seam.z) < .5) continue
          counts.rock++
          // Direct approaches to a low seam. Each muzzle can reach over the last part of the stone.
          const feet = seats.map((p, i) => along(seam, p, (.35 + .75 * members[i].spec.scale) / dist(p, seam)))
          const reach = Math.max(...feet.map((p, i) => dist(p, seats[i])))
          if (reach > 4.5 || feet.some((p, i) => {
            if (upAt(p.x, p.z) < up(PERCH_SLOPE)) return true
            const n = Math.max(1, Math.ceil(dist(p, seats[i]) / .2))
            for (let j = 0; j <= n; j++) {
              const q = along(seats[i], p, j / n)
              if (room(q) < .75 || !clearRoad(q) || upAt(q.x, q.z) < up(GOAT_MAX_SLOPE) || !free.open(q.x, q.z, .55)) return true
            }
            return false
          })) continue
          counts.walks++
          // A first estimate with overlapping approaches, two seconds per turn and a walk both ways.
          if (spare < 8 + 2 * reach / members[3].spec.species.walk.speed) continue
          counts.time++
          const far = starts.length ? Math.max(...starts.map(q => dist(q, seam))) : undefined
          for (const park of places) {
            const away = dist(park, seam)
            if (away < 8 || away > 25 || seats.some(q => dist(q, park) < MEET_HERD)) continue
            counts.parked++
            const light = sun ? ((park.x - seam.x) * sun.x + (park.z - seam.z) * sun.z) / away : 0
            const score = Math.abs(away - 15) + reach - light * 2 - spare * .2 + (far ?? 0) * .15
            if (best && score >= best.score) continue
            if (!view(park, seam) || !feet.every(q => view(park, along(seam, q, .4)))) continue
            counts.visible++
            best = { score, seam, park, stop: s, spare, at: (arrived - phase + cycle) % cycle, reach, far, seen: starts.filter(q => view(q, seam)).length }
          }
        }
      }
      return { g, n: starts.length, cycle, counts, best }
    })
    return { seed, first, landed: arrivals.map(a => a.g), missing, spread, families }
  } finally { cast.dispose(); walls.dispose() }
}

for (const seed of process.argv.length > 3 ? process.argv.slice(3).map(Number) : sample) {
  console.log('SEAM', JSON.stringify(inspect(seed), (_, v) => typeof v === 'number' ? +v.toFixed(3) : v))
}
