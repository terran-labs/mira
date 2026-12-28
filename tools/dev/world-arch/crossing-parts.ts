/**
 * npx tsx tools/dev/world-arch/crossing-parts.ts [volcanic ice desert alpine]
 *
 * CPU wall time per call to next(), with the destination already generated. Measure the
 * builders themselves. No browser frame waits, GPU compilation, drawing or uploads.
 */
import { registerHooks } from 'node:module'
import * as T from 'three/webgpu'
import '../../../shared/previewParams'
import { params } from '../../../shared/params'
import { canonicalSeed } from '../../../shared/publicWorldIdentity'
import type { Game, System } from '../../../src/core/Game'
import { createWorld, initPhysics } from '../../../src/core/physics'
import { drain } from '../../../src/core/sliced'
import { archGroundOf, archSite } from '../../../src/world/arch/archLayout'
import { asPlayed } from '../../../src/world/arch/archGround'
import { archClearingDiscs } from '../../../src/world/arch/archClearing'
import { worldArch } from '../../../src/world/arch/params'
import type { WorldFaunaContext } from '../../../src/world/creatures/worldFauna'
import { applyPlanet } from '../../../src/world/planets'
import { snapSeaLevel } from '../../../src/world/seaLevel'
import { generateTerrain } from '../../../src/world/terrain/generate'
import { archSeaNow } from '../../../src/world/terrain/handWork'
import { HeightSampler } from '../../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../../src/world/terrain/settings'
import { faunaGround } from '../../../src/world/terrain/faunaGround'
import '../../../src/world/water/params'

// The residents bring in the lobby marks. As in farview-skip, leave out the CSS and study shaders.
registerHooks({ load(url, context, next) {
  if (/\.css(\?|$)/.test(url)) return { format: 'module', source: 'export {}', shortCircuit: true }
  const got = next(url, context)
  return got.source && /\/src\/.*\.ts/.test(url) ? { ...got, source: String(got.source).replaceAll('import.meta.env.DEV', 'false') } : got
} })

const ms = (n: number) => n.toFixed(3) + ' ms'
function measure<R>(job: Iterator<unknown, R>, after?: () => void) {
  const times: number[] = []
  for (;;) {
    const start = performance.now(), step = job.next()
    times.push(performance.now() - start)
    after?.()
    if (step.done) return { result: step.value, times, last: times[times.length - 1] }
  }
}

async function chime({ game, data }: WorldFaunaContext) {
  const { ChimePlates } = await import('../../../src/world/chime/ChimePlates')
  let build!: () => Iterator<unknown>
  const plates = new ChimePlates(game, { data, spreadsSlowWork: true, buildsWithGround(_name, steps) {
    build = steps
    return () => {}
  } })
  let court = -1, step = 0
  const { times } = measure(build(), () => {
    if (court < 0 && game.scene.getObjectByName('Chime Sanctuary')) court = step
    step++
  })
  if (court < 0) throw Error('No Chime Sanctuary')
  console.log('Chime sanctuary stone step', ms(times[court]), 'largest plate or court step', ms(Math.max(...times)), plates.sites.length, 'plates')
  plates.dispose()
}

async function ice(ctx: WorldFaunaContext) {
  const { createGlacialResidents } = await import('../../../src/world/creatures/glacialFauna')
  const { yetiCampSteps } = await import('../../../src/world/yetiCamp')
  const { findYetiHomeCavern } = await import('../../../src/world/terrain/caves/yetiHomeCave')
  const { approachLightSteps } = await import('../../../src/world/yetiCamp/cave/approachLights')
  const family = createGlacialResidents(ctx)
  if (!family.plans.gathering) throw Error('No Yeti camp')
  const [x, , z] = ctx.data.worldArch!.pose.p
  const camp = measure(yetiCampSteps({ ...ctx, crossingAt: { x, z } }, family))
  console.log('Camp', camp.times.length, 'steps, total', ms(camp.times.reduce((a, b) => a + b)), 'longest', ms(Math.max(...camp.times)), 'harp', !!family.plans.harp)
  const cave = findYetiHomeCavern(ctx.data)
  if (!cave?.yetiSanctuary?.snowApproach) throw Error('No approach to the hall')
  const lights = measure(approachLightSteps(new T.Group(), cave, ctx.data.seed, false, (x, z) => ctx.sampler.heightAt(x, z)))
  // One yield before each near post, then one after all distant posts.
  const t = lights.times
  if (t.length <= 2) throw Error('No lamps')
  console.log('Cave approach', t.length - 2, 'lamps, plan', ms(t[0]), 'last near and all far posts', ms(t[t.length - 2]), 'finish', ms(lights.last))
  lights.result.dispose()
  camp.result.dispose()
  family.dispose()
}

async function desert(ctx: WorldFaunaContext, systems: System[]) {
  const { LIZARDS } = await import('../../../src/world/creatures/drylandFauna/lizards')
  const { settleDesertFlora } = await import('../../../src/world/terrain/biomeFlora/desertLayout')
  const { Keepsakes } = await import('../../../src/world/creatures/keepsakes')
  const { game } = ctx, keep = new Keepsakes()
  ctx.desertPlants = drain(settleDesertFlora(ctx.sampler, ctx.liquidHeightAt)).space
  const [x, , z] = ctx.data.worldArch!.pose.p
  const make = (where = ctx) => measure(keep.makeSteps(LIZARDS.id, () => LIZARDS.create(where)))
  // A real ring with one court 174 m away. Keep the camera on the far side of the world.
  const crossing = ctx.data.seed === 924523
  if (crossing) game.camera.position.set(-x, 0, -z)
  const cold = make(crossing ? { ...ctx, crossingAt: { x, z } } : ctx)
  const groups = game.scene.getObjectByName('Desert Lizards')?.userData.fauna.groups as
    { site: T.Vector3Like; bodies: { done: boolean } }[] | undefined
  const cover = systems.find(s => s.warmCpuDuringBatch && s.precompileMeshes)
  if (!groups?.length || !cover) throw Error('No lizard court')
  const ready = () => groups.filter(g => g.bodies.done).length
  console.log('Lizard cast last step', ms(cold.last), ready(), 'of', groups.length, 'courts ready')
  if (crossing) {
    const near = groups.filter(g => Math.hypot(x - g.site.x, z - g.site.z) < 200)
    if (near.length !== 1 || !near[0].bodies.done || ready() !== 1) throw Error('The arrival court alone should be ready')
    console.log('Cold crossing with court, total', ms(cold.times.reduce((a, b) => a + b)), 'longest step', ms(Math.max(...cold.times)))
    cold.result.dispose()
    keep.dispose()
    return
  }
  // The first mesh request drains prepare() and returns the first shader input.
  const meshes = measure(cover.precompileMeshes!()[Symbol.iterator]())
  console.log('Lizard stand-ins through first mesh', ms(meshes.times[0]))
  // The covered lobby asks for CPU work as well. Put the eye by the first court.
  Object.assign(game, { worldInView: false })
  game.camera.position.copy(groups[0].site)
  const before = ready(), slices: number[] = []
  let start = performance.now()
  const slice = async () => { slices.push(performance.now() - start); start = performance.now() }
  await cover.warmCpuDuringBatch!(slice)
  await slice()
  if (ready() <= before) throw Error('No nearby court prepared')
  console.log('Nearby court and lizards', ready() - before, 'courts, total', ms(slices.reduce((a, b) => a + b)), 'longest lobby slice', ms(Math.max(...slices)))
  cold.result.dispose()
  Object.assign(game, { worldInView: true })
  const worn = make()
  console.log('Lizard cast last step with reused bodies after a dig', ms(worn.last))
  worn.result.dispose()
  keep.dispose()
}

async function caves({ data, game, liquidHeightAt }: WorldFaunaContext) {
  const { CaveGlowWorms } = await import('../../../src/world/terrain/caves/glowWorms/CaveGlowWorms')
  const ground = new HeightSampler({ ...data, caverns: [] })
  const worms = new CaveGlowWorms(game.scene, ground, game.camera, liquidHeightAt)
  ground.data = data
  const start = performance.now()
  worms.rebuild()
  const elapsed = performance.now() - start
  if (!worms.hostCount) throw Error('No glow worm caves')
  console.log('Glow worm hosts and first materials', ms(elapsed), worms.hostCount, 'hosts')
  worms.dispose()
}

await initPhysics()
const asked = process.argv.slice(2), recipes = ['volcanic', 'ice', 'desert', 'alpine'] as const
if (asked.some(id => !recipes.some(recipe => recipe === id))) throw Error('Choose from ' + recipes.join(', '))
for (const recipe of recipes) for (const seed of recipe === 'desert' ? [924523, canonicalSeed(recipe)] : [canonicalSeed(recipe)]) {
  if (asked.length && !asked.includes(recipe)) continue
  applyPlanet(recipe, seed, { source: 'preset', fresh: true, resetWorld: true, nameSeed: 1 })
  params.set(worldArch.def.id, true, 'preset')
  snapSeaLevel()
  const data = asPlayed(generateTerrain(seed, currentTerrainSettings())), sea = archSeaNow()
  const site = data.worldArch = archSite(archGroundOf(data, sea), recipe, seed)
  const discs = archClearingDiscs(site), sampler = new HeightSampler(data)
  const camera = new T.PerspectiveCamera(), systems: System[] = []
  camera.position.fromArray(site.pose.p)
  const game = { scene: new T.Scene(), camera, world: createWorld(9.81), worldInView: true, backend: 'webgpu',
    isPreEntry: () => false, warmHiddenMeshes: () => () => {}, remove() {}, add(s: System) { systems.push(s); return s },
  } as unknown as Game
  const survey = faunaGround(sampler, sea.level)
  const ctx: WorldFaunaContext = { game, data, sampler, ...survey, liquidHeightAt: survey.stillWater,
    clear: (x, z, r) => discs.every(d => Math.hypot(x - d.x, z - d.z) > r + d.radius) }
  console.log(recipe, seed)
  try {
    if (recipe === 'volcanic') await chime(ctx)
    if (recipe === 'ice') await ice(ctx)
    if (recipe === 'desert') await desert(ctx, systems)
    if (recipe === 'alpine') await caves(ctx)
  } finally { game.world.free() }
}
