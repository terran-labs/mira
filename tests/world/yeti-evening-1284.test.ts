import { expect, it } from 'vitest'
import { planResidents, Residents } from '../../src/world/creatures/glacialFauna/residents'
import { coatRadius } from '../../src/world/creatures/glacialFauna/yetiCrowd'
import { outsideTrack } from '../../src/world/creatures/glacialFauna/yetiPassage'
import { glacialFissure } from '../../src/world/flora/glacialFissure'
import { glacialFieldPhases } from '../../src/world/terrain/glacialFields'
import { planGlacialFlora } from '../../src/world/terrain/glacialFlora/glacialPlacement'
import { glacialFootprint } from '../../src/world/terrain/glacialFlora/plantFootprints'
import { distanceToPolyline } from '../../src/world/terrain/raster'
import { creaturePose, newCreaturePose } from '../../src/world/creatures/pose'
import { sunDayLength } from '../../src/world/sky/skyParams'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'

// A visitor joining the same evening ten seconds later could find three
// walkers blocking each other all night. Plan once per world and replay
// each arrival with a fresh crowd, including joins partway down the aisle.
const seeds = [...Array.from({ length: 34 }, (_, i) => i + 1), 44, 58, 64, 91, 200, 373048, 526290]
it.each(seeds)('seats the whole family by dusk regardless of join time on %i', seed => {
  const saved = sunDayLength.value
  try {
    sunDayLength.value = 1200
    const data = generateTerrain(seed, settingsForRecipe(planetById('ice')!))
    sealSeam(data)
    applyRealHoleOpenings(data)
    const sampler = new HeightSampler(data)
    const plants = planGlacialFlora(sampler).map(glacialFootprint)
    const plans = planResidents(data, sampler, 1, undefined, undefined, plants)
    const { seats, hearth } = plans.gathering!
    const group = plans.yeti!.group
    // Check the whole timetable, including a local family that only turns.
    // These three hosts never leave their places to forage.
    for (const i of [0, 3, 5]) {
      const m = group.members[i]
      expect(Math.hypot(m.x - seats[i].x, m.z - seats[i].z)).toBeLessThan(.01)
      expect(m.legs.every(leg => leg.still)).toBe(true)
    }
    // Every waiting disc must be outside every other transfer, including
    // the outside bend for a parked truck. Check segments, not just samples.
    const file = group.members.flatMap((m, i) => {
      const into = m.legs.find(l => !l.still && l.to === group.stops.length - 1)
      if (!into) return []
      return [{ i, into, leave: m.legs[0], last: m.legs.at(-1)!, wait: { x: into.path.x[0], z: into.path.z[0] } }]
    }).sort((a, b) => a.into.start - b.into.start)
    if (!plans.gathering!.local) expect(file.length).toBeGreaterThan(0)
    for (const [k, current] of file.entries()) {
      const { i, into, leave, wait } = current
      const previous = file[k - 1]
      if (previous) {
        // The last turn and sit finish before the next departure. Dawn
        // uses the same corridor in the opposite order.
        const { last } = previous
        expect(into.start).toBeGreaterThanOrEqual(last.start + last.pre + last.move + last.post + 2)
        expect((previous.leave.turn ?? previous.leave).start).toBeGreaterThanOrEqual(leave.start + leave.pre + leave.move + leave.post)
      }
      expect(Math.hypot(wait.x - leave.path.x.at(-1)!, wait.z - leave.path.z.at(-1)!)).toBeLessThan(1e-6)
      const outside = outsideTrack(plans.gathering!, group.members[i], i)
      const paths = [into.path]
      if (outside) {
        const bend = outside(into.path)
        if (!bend) throw Error('No outside route past the parked truck')
        paths.push({ ...into.path, ...bend })
      }
      for (const path of paths) {
        const line = Array.from(path.x, (x, j) => ({ x, z: path.z[j] }))
        for (const { i: j, wait: p } of file) if (i !== j) {
          expect(distanceToPolyline(line, false, p.x, p.z)).toBeGreaterThanOrEqual(coatRadius(i) + coatRadius(j))
        }
      }
    }
    // A path that clears the trunk can still trample an entire flower bed.
    // Check the exact segments against the scaled leaf spread, including
    // the trips beyond the wait and the feet on the way home.
    const nearby = plants.filter(p => Math.hypot(p.x-hearth.x, p.z-hearth.z) < 70)
    const phases = glacialFieldPhases(seed)
    let picked = false
    for (const { i } of file) {
      const legs = group.members[i].legs.filter(l => !l.still)
      for (const path of new Set(legs.map(l => l.path))) {
        const line = Array.from(path.x, (x, k) => ({ x, z: path.z[k] }))
        for (const p of nearby) {
          const gap = distanceToPolyline(line, false, p.x, p.z) - p.reach - coatRadius(i)
          if (gap < -1e-8) throw Error(`Walker ${i} crossed foliage at ${p.x}, ${p.z}`)
        }
        for (const p of line) if (glacialFissure(p.x, p.z, data.size, phases))
          throw Error(`Walker ${i} crossed a crack at ${p.x}, ${p.z}`)
      }
      // A walker can wait at the plant itself or take a private leg to it.
      const out = legs[legs.length > 2 ? 1 : 0].path, k = out.n - 1
      picked ||= nearby.some(p => {
        const dx = p.x - out.x[k], dz = p.z - out.z[k], d = Math.hypot(dx, dz)
        return !p.trunkRadius && d - p.reach - coatRadius(i) < .2 && dx*out.hx[k] + dz*out.hz[k] > .99*d
      })
    }
    if (seed === 526290) expect(picked, 'The public family forages facing a real plant').toBe(true)
    const dusk = group.cycle + plans.campRest!.arrive - group.phase
    // A long visit includes the previous foraging leg. A late walker
    // could get trapped outside the waiting group for the entire evening.
    const joins = [130, 110, 120, 150, 140, 100, 90, 75, 60, 45, 30, 15]
    if ([58, 91, 2, 13, 16, 526290].includes(seed)) joins.push(200, 300, 450, 600, 750, 900, 1000)
    // Include the departure past neighbors who have no recent steps to retrace.
    if (seed === 22 || seed === 28) joins.push(170, 250, 350, 520, 680, 820, 1150)
    const visits = joins.map(before => ({ before, fps: 4 }))
    // The carrier could get stuck at 30 fps on 58 with identical 20 and
    // 60 fps visits finishing on time. Compare to the room plan directly.
    if (seed === 58) {
      for (const fps of [20, 30, 60]) for (const before of [0, 185, 1000]) visits.push({ before, fps })
      for (const before of [180, 190, 195, 200, 205, 210]) visits.push({ before, fps: 30 })
    }
    const expected = newCreaturePose(2)
    for (const { before, fps } of visits) {
      const family = new Residents(plans, sampler, data.size)
      try {
        const dt = 1 / fps
        for (let tick = -before * fps; tick <= 0; tick++) {
          const shown = dusk + tick * dt
          family.watch([], shown, dt)
          for (const one of family.yeti) {
            family.advance(one, shown, shown, [], [])
            const { pose: p, index: i } = one
            if (fps > 4 && tick % (fps / 10) === 0) {
              creaturePose(plans.yetiPlan, 0, i, shown, one.ground, expected)
              if (Math.hypot(p.x - expected.x, p.z - expected.z) > 1e-6)
                throw Error(`Walker ${i} left the room plan at ${tick / fps} s, ${fps} fps, joined ${before} s before dusk`)
            }
            for (let j = 0; j < i; j++) {
              const q = family.yeti[j].pose
              if ((p.x-q.x)**2 + (p.z-q.z)**2 < (coatRadius(i) + coatRadius(j) - 1e-9)**2)
                throw Error(`Coats ${i} and ${j} touched at ${shown}, joined ${before} s before dusk`)
            }
          }
        }
        const away = family.yeti.map(({ pose: p, index: i }) => {
          const distance = Math.hypot(p.x - seats[i].x, p.z - seats[i].z)
          return distance > .01 || p.moving ? `${i} off by ${distance.toFixed(2)}` : ''
        }).filter(Boolean)
        expect(away, `joined ${before} s before dusk at ${fps} fps`).toEqual([])
      } finally { family.dispose() }
    }
  } finally { sunDayLength.value = saved }
}, 30_000)
