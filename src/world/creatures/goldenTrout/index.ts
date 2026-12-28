import { Vector3 } from 'three/webgpu'
import { nearestImage } from '../../../../shared/wrap'
import { LateJob, orTakenBack } from '../../../core/sliced'
import { worldPeople, worldVehicles } from '../../people'
import { dayNow } from '../../sky/dayCycle'
import { daylightWhere, hourWhere } from '../../sky/hourWhere'
import { alpineRevision } from '../../terrain/settings'
import { hasAlpineFaunaHabitat } from '../../terrain/worldTraits'
import { rippleField } from '../../water/ripples'
import { bodyFoam, waterStep } from '../../water/splash'
import { registerWildlifeMarkSource } from '../../wildlifeMarks'
import { registerWildlifeSource } from '../../wildlifeRegistry'
import type { CastFamily, CastMember } from '../cast'
import type { WorldFaunaContext } from '../worldFauna'
import { lastLight, troutAt } from './motion'
import { allOf, homeSteps, keepsHome, type Grounds, type HomeRecipe } from '../home'
import { troutCapacity, troutHomes, type Pool } from './plan'
import { school } from './school'

const id = 'golden-trout'

// Include the visit's entry on the bank as well as the swimming lanes.
const grounds = (pools: Pool[]): Grounds => pools.map(p => [p.x, p.z, p.drop ? 5 : 16])

export const TROUT_HOME: HomeRecipe<Pool[]> = {
  family: id, plan: troutHomes,
  stands: (pools, untouched) => allOf(grounds(pools), untouched),
}

function* build(ctx: WorldFaunaContext, made: { drop(): void }) {
  const { game, data: { size } } = ctx
  let home = yield* homeSteps({ ...ctx, arrival: undefined }, TROUT_HOME)
  if (!home.plan?.length) return { update() {}, dispose() {} }
  const bodies = school(troutCapacity(ctx))
  let search: LateJob | undefined
  const cleanup = [bodies.dispose, () => search?.drop()]
  const dispose = made.drop = () => { while (cleanup.length) cleanup.pop()!() }
  yield
  yield* bodies.build()
  for (const mesh of bodies.meshes()) game.scene.add(mesh)
  const warm = { precompileMeshes: bodies.meshes, precompileQualityMeshes: bodies.meshes, dispose() {} }
  game.add?.(warm, 'Golden trout')
  cleanup.push(() => game.remove?.(warm))

  const place = (pools: Pool[]) => pools.map((pool, groupId) => ({
    pool, mark: { kind: id, groupId, x: pool.x, z: pool.z } as const, home: () => pool,
    fish: pool.runs.map(r => ({ x: r.x, z: r.z, y: pool.y, contact: false, out: false })),
  }))
  let schools = place(home.plan)
  cleanup.push(registerWildlifeMarkSource(show => { for (const s of schools) show(s.mark) }))
  cleanup.push(registerWildlifeSource(visit => {
    for (const s of schools) for (const p of s.fish) {
      visit(p.x, p.y, p.z, .25, 3, id, 'Golden Trout', true, 18, s.home)
    }
  }))

  const at = new Vector3()
  let last = -Infinity, frame = -Infinity
  function update(seconds: number) {
    const now = last === -Infinity || (!game.isPaused && seconds !== frame) ? dayNow() : last
    const emit = now > last && now - last < .3
    last = now
    frame = seconds
    const eye = ctx.game.camera.position, water = ctx.stillWater ?? ctx.liquidHeightAt
    const cars = worldVehicles(), visitors = cars.length ? cars : worldPeople()
    for (const { pool, fish } of schools) {
      const ox = nearestImage(pool.x, eye.x, size) - pool.x, oz = nearestImage(pool.z, eye.z, size) - pool.z
      if (Math.hypot(pool.x + ox - eye.x, pool.y - eye.y, pool.z + oz - eye.z) > 72) continue
      const light = lastLight(hourWhere(pool.x, size, now), daylightWhere(pool.z, size, now).sunset)
      for (let i = 0; i < fish.length; i++) {
        const p = troutAt(pool, i, now, light, visitors, size, water)
        if (!p) continue
        const x = p.x + ox, z = p.z + oz, prev = fish[i]
        const d = Math.hypot(x - eye.x, p.y - eye.y, z - eye.z)
        const contact = p.y >= p.level - .048, out = p.air > .2
        if (emit && d < 42 && ((contact && !prev.contact) || out !== prev.out)) {
          at.set(x, p.level, z)
          if (out !== prev.out) waterStep(game, at, p.yaw, i % 2 ? -1 : 1)
          else rippleField.splash(x, z, .32, .23)
          // The flat foam ring belongs to the lake. On a sloping
          // chute the drops and the ripple field follow the water.
          if (!pool.drop) bodyFoam(game, at, out || prev.out ? .8 : .57, true)
        }
        prev.x = p.x
        prev.y = p.y
        prev.z = p.z
        prev.out = out
        prev.contact = contact
        bodies.swim(p, x, z, d)
        if (!pool.drop && i % 3 === 0 && d < 24) {
          const r = pool.runs[i], drift = now * .31 + i
          bodies.drift(r.x + .24 * r.dx - .24 * r.dz + .13 * Math.sin(drift), pool.y,
            r.z + .24 * r.dz + .24 * r.dx + .13 * Math.cos(drift), drift)
        }
      }
    }
    bodies.flush()
  }

  const whereabouts: CastMember['whereabouts'] = name => {
    const shore = home.plan?.find(p => p.view)
    if (name !== id || !shore?.view) return
    const { view } = shore, r = shore.runs[0]
    return { ...view.aim, hx: r.dz, hz: -r.dx, about: () => ({ view, way: [], home: shore.x, hour: 15 }) }
  }
  const stays: CastMember['stays'] = (after, _spared, untouched) => {
    ctx = { ...after, arrival: undefined }
    return !search && !!home.plan?.length && keepsHome(ctx, TROUT_HOME, home, grounds(home.plan), untouched)
  }
  function reseat(after: WorldFaunaContext) {
    ctx = { ...after, arrival: undefined }
    search?.drop()
    search = new LateJob((function* () {
      home = yield* homeSteps(ctx, TROUT_HOME)
      schools = place(home.plan!)
      last = -Infinity
      search = undefined
    })())
    if (game.worldInView) void search.sliced()
    else search.now()
  }
  update(0)
  return { update, dispose, stays, reseat, whereabouts }
}

export const GOLDEN_TROUT: CastFamily = {
  id, matches: data => hasAlpineFaunaHabitat(data) && alpineRevision(data.settings) >= 2,
  create: ctx => orTakenBack(made => build(ctx, made)),
}
