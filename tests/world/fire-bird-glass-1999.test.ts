import { expect, it } from 'vitest'
import { drain } from '../../src/core/sliced'
import { chimeSites } from '../../src/world/chime/sites'
import { Arrival } from '../../src/world/creatures/arrival'
import { birdFrames } from '../../src/world/creatures/obsidianFauna/birdBodies'
import { sampleBirds } from '../../src/world/creatures/obsidianFauna/birdEncounter'
import { birdFooting, glassBankSteps, onBank, perchOf, ROOSTS } from '../../src/world/creatures/obsidianFauna/glassBank'
import { planEmberlings } from '../../src/world/creatures/obsidianFauna/pack'
import { planVolcanic } from '../../src/world/creatures/volcanicFauna/plan'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planetRecipes'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { fissureAt, fissureHalfWidth } from '../../src/world/terrain/fireFissures'
import { fireBaseGround, fireSites } from '../../src/world/terrain/fireFlora/layout'
import { fireFootprint } from '../../src/world/terrain/fireFlora/plantFootprints'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { fireSoilAt } from '../../src/world/terrain/surface'
import { plantGrottos } from '../../tools/lib/plantGround'

const publicFire = 982014
const fire = PLANETS.find(p => p.id === 'volcanic')!

it.each([
  [publicFire, 'forest'], [publicFire, 'garden'], [publicFire, 'swell'],
  [1, 'forest'], [7, 'garden'], [402744, 'swell'],
] satisfies [number,string][])('keeps the flock on dry, cool glass on Fire %i (%s)', (seed, study1999) => {
  const settings = { ...settingsForRecipe(fire), study1999 }
  const data = generateTerrain(seed,settings)
  expect(data.fireCountry).toBeDefined()
  sealSeam(data)
  applyRealHoleOpenings(data)
  const sampler = new HeightSampler(data), forest = forestOccupancy(data)
  const { liquid, molten, banks } = fireBaseGround(sampler)
  const clear = (x:number,z:number,r:number) => !forest.overlaps(x,z,r)
  const ground = (x:number,z:number) => sampler.heightAt(x,z)
  const plants = fireSites(sampler,liquid,banks,undefined,{grottos:plantGrottos(sampler,liquid)}).map(fireFootprint)
  const arrival = new Arrival(data,sampler,clear,plants)
  const herd = planVolcanic(data,ground,0,clear,arrival,plants)
  const bank = drain(glassBankSteps({data,sampler,clear,plants,arrival,liquidHeightAt:liquid},herd))
  if (seed === publicFire) expect(chimeSites(data)).toHaveLength(3)
  if (!bank) throw new Error('No bank for the Glasswings and Emberlings')
  if (bank.shore !== undefined) {
    const p = onBank(bank,bank.shore,0)
    expect(ground(p.x,p.z)).toBeLessThanOrEqual(molten(p.x,p.z))
  }

  // Read both shader paths independently of the survey. Either kind of
  // hot line burns through the glass, even on a completely bare shelf.
  let wet = 0, loam = 0, hot = 0, lowest = Infinity
  function check(x:number,z:number) {
    const y = ground(x,z)
    lowest = Math.min(lowest,y)
    if (y <= liquid(x,z)) wet++
    if (Math.max(fireSoilAt(sampler,x,z,false,y),fireSoilAt(sampler,x,z,true,y)) >= .5) loam++
    if (!data.fireFissures) return
    const { distance, heat } = fissureAt(data.fireFissures,x,z)
    if (heat && distance <= fissureHalfWidth(heat)) hot++
  }
  check(bank.x,bank.z)
  expect(ROOSTS).toHaveLength(3)
  for (const i of ROOSTS.keys()) {
    const p = perchOf(bank,i)
    for (const side of [-.13,0,.13]) check(p.x-side*bank.hz,p.z+side*bank.hx)
  }
  const pack = planEmberlings(bank,seed), frames = birdFrames(pack,bank)
  const cool = birdFooting(sampler,liquid,.2)
  for (let k=0;k<96*8;k++) {
    sampleBirds(bank,pack,data.size,k/8,ground,frames,undefined,undefined,[],cool)
    for (const {body} of frames.walkers) for (const foot of body.feet) {
      if (foot.stance>0) check(foot.x,foot.z)
    }
  }
  console.info('Fire birds',seed,study1999,bank.x,bank.z,'shore',bank.shore,'lowest foot',lowest,{wet,loam,hot})
  expect({wet,loam,hot}).toEqual({wet:0,loam:0,hot:0})

  if (seed === publicFire && study1999 === 'forest') {
    // Give the same shelf a clear lake and take away every hot shore and vent.
    const lake = { ...onBank(bank,20,0), radius:8, floor:0, surface:ground(bank.x,bank.z)+10, liquid:'water' as const }
    const cold = { ...data, vents:[], caves:[], caverns:[], lava:{lake,pools:[],rivers:[]} }
    const reader = new HeightSampler(cold)
    const base = fireBaseGround(reader)
    expect(base.liquid(lake.x,lake.z)).toBe(lake.surface)
    expect(base.molten(lake.x,lake.z)).toBe(-Infinity)
    expect(drain(glassBankSteps({data:cold,sampler:reader,clear,plants,arrival,liquidHeightAt:base.liquid},herd))).toBeUndefined()
  }
})
