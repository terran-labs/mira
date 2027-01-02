import { Vector3 } from 'three/webgpu'
import { nearestImage, wrapDistance } from '../../../../shared/wrap'
import { FarGroup } from '../../../core/farGroup'
import { LateJob, orTakenBack } from '../../../core/sliced'
import { localPerson, worldPeople, worldVehicles } from '../../people'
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
import { allOf, laidHomes, type Grounds, type HomeRecipe } from '../home'
import { troutCapacity, troutHomes, type Pool } from './plan'
import { school } from './school'
import { rankedHome } from '../returnHome'

const id = 'golden-trout'
const RANGE = 72

// Include the visit's entry on the bank as well as the swimming lanes.
const grounds = (pools: Pool[]): Grounds => pools.map(p => [p.x, p.z, p.drop ? 5 : 16])

export const TROUT_HOME: HomeRecipe<Pool[]> = {
  family: id, plan: troutHomes,
  stands: (pools, untouched) => allOf(grounds(pools), untouched),
}

function* build(ctx: WorldFaunaContext, made: { drop(): void }) {
  const { game, data: { size } } = ctx
  const pools = yield* laidHomes(ctx, TROUT_HOME)
  if (!pools?.length) return { update() {}, dispose() {}, stays: () => true, reseat() {}, round: () => [] }
  const fishSkin = school(troutCapacity(ctx))
  const bodies = new LateJob((function* () {
    yield* fishSkin.build()
    for (const mesh of fishSkin.meshes()) if (!mesh.parent) game.scene.add(mesh)
  })())
  const cleanup = [fishSkin.dispose, () => bodies.drop()]
  const dispose = made.drop = () => { while (cleanup.length) cleanup.pop()!() }
  for (const mesh of fishSkin.meshes()) game.scene.add(mesh)
  const away = (eye: { x: number; z: number }) => {
    let nearest = Infinity
    for (const home of homes) {
      const pool = home.reserved?.pool
      if (pool) nearest = Math.min(nearest, wrapDistance(pool.x, pool.z, eye.x, eye.z, size))
    }
    return nearest
  }
  const nearPool = (margin = 0) => {
    const limit = RANGE + margin
    const eye = game.camera.position
    const eyePlaced = eye.x !== 0 || eye.y !== 0 || eye.z !== 0
    if (eyePlaced && away(eye) <= limit) return true
    const driver = localPerson(worldPeople())
    if (driver && away(driver) <= limit) return true
    for (const { p } of game.pendingResumes?.() ?? []) {
      if (away({ x: p[0], z: p[2] }) <= limit) return true
    }
    return false
  }
  const far = new FarGroup('Golden trout', fishSkin.meshes, away, eye => away(eye) <= RANGE, 'hidden', RANGE)
  cleanup.push(() => far.dispose())
  // The petals carry the full shader. Fish made later in the CPU batch
  // must not bring it back into the covered draw while it is waiting.
  function* warmMeshes() { if (far.ready) yield* fishSkin.meshes() }
  const warm = {
    farGroups: () => [far],
    precompileMeshes: warmMeshes, precompileQualityMeshes: warmMeshes,
    async warmCpuDuringBatch(next: (label: string) => Promise<void>) {
      if (bodies.done || !nearPool(0)) return
      await bodies.covered(next, 'Golden trout', 2)
      if (cleanup.length) update(frame)
    },
    prepareWorldCapture() {
      if (bodies.done || !nearPool(60)) return
      bodies.now()
      if (cleanup.length) update(frame)
    },
    dispose() {},
  }
  const place = (pools: Pool[]) => pools.map((pool, groupId) => ({
    pool, mark: { kind: id, groupId, x: pool.x, z: pool.z } as const, home: () => pool,
    fish: pool.runs.map(r => ({ x: r.x, z: r.z, y: pool.y, contact: false, out: false })),
  }))
  const homes = place(pools).map(s => rankedHome(ctx, [s], row => grounds([row.pool])))
  const here = () => homes.flatMap(home => home.here ? [home.here] : [])
  let schools = here()
  game.add?.(warm, 'Golden trout')
  cleanup.push(() => game.remove?.(warm))
  cleanup.push(registerWildlifeMarkSource(show => { for (const s of schools) show(s.mark) }))
  cleanup.push(registerWildlifeSource(visit => {
    for (const s of schools) for (const p of s.fish) {
      visit(p.x, p.y, p.z, .25, 3, id, 'Golden Trout', true, 18, s.home)
    }
  }))

  const at = new Vector3()
  let last = -Infinity, frame = -Infinity
  function update(seconds: number) {
    // Unseen pools wait until landing settles, then build sequentially in short pieces; approaching builds immediately (#1512).
    if (!bodies.done && game.worldInView) {
      if (nearPool(60)) bodies.now()
      else if (game.landingSettled !== false) {
        void bodies.queued(2, () => cleanup.length > 0 && game.worldInView && game.landingSettled !== false)
      }
    }
    let arrived = false
    for (const home of homes) if (home.arrive()) arrived = true
    if (arrived) { schools = here(); last = -Infinity }
    const now = last === -Infinity || (!game.isPaused && seconds !== frame) ? dayNow() : last
    const ready = far.mayDraw(game.camera.position)
    const emit = ready && now > last && now - last < .3
    last = now
    frame = seconds
    const eye = ctx.game.camera.position, water = ctx.stillWater ?? ctx.liquidHeightAt
    const cars = worldVehicles(), visitors = cars.length ? cars : worldPeople()
    for (const { pool, fish } of schools) {
      const ox = nearestImage(pool.x, eye.x, size) - pool.x, oz = nearestImage(pool.z, eye.z, size) - pool.z
      if (Math.hypot(pool.x + ox - eye.x, pool.y - eye.y, pool.z + oz - eye.z) > RANGE) continue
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
        if (!bodies.done || !ready) continue
        fishSkin.swim(p, x, z, d)
        if (!pool.drop && i % 3 === 0 && d < 24) {
          const r = pool.runs[i], drift = now * .31 + i
          fishSkin.drift(r.x + .24 * r.dx - .24 * r.dz + .13 * Math.sin(drift), pool.y,
            r.z + .24 * r.dz + .24 * r.dx + .13 * Math.cos(drift), drift)
        }
      }
    }
    fishSkin.flush()
  }

  const whereabouts: CastMember['whereabouts'] = name => {
    const shore = schools.find(s => s.pool.view)?.pool
    if (name !== id || !shore?.view) return
    const { view } = shore, r = shore.runs[0]
    // Look in from open water across the last row. A lane stays in
    // frame through both turns. Prefer one showing its flank as the
    // cover lifts and again three seconds later, whatever the room time.
    const lanes = (arrival: number) => {
      const depth = (x: number, z: number) => (z - shore.z) * r.dx - (x - shore.x) * r.dz
      const edge = Math.max(...shore.runs.map(run => depth(run.x, run.z)))
      const light = lastLight(hourWhere(shore.x, size, arrival), daylightWhere(shore.z, size, arrival).sunset)
      const cars = worldVehicles(), visitors = cars.length ? cars : worldPeople()
      return shore.runs.flatMap((run, i) => {
        if (depth(run.x, run.z) < edge - .5) return []
        let right = 0
        const flank = (dt: number) => {
          const p = troutAt(shore, i, arrival + dt, light, visitors, size, ctx.liquidHeightAt)
          if (!p || p.air) return 0
          right = Math.max(right, (p.x - run.x) * r.dx + (p.z - run.z) * r.dz)
          // The old trout is longer. Give a regular fish showing a
          // better profile the same chance to lead the picture.
          return Math.min(.49, p.length) * Math.abs(r.dx * Math.cos(p.yaw) - r.dz * Math.sin(p.yaw))
        }
        const width = Math.min(flank(0), flank(3))
        // Keep the right turn clear of the vehicle panel.
        const shift = Math.max(0, right - .46)
        return [{ x: run.x + shift * r.dx, z: run.z + shift * r.dz, y: shore.y, width }]
      }).sort((a, b) => b.width - a.width)
    }
    return { ...view.aim, hx: r.dz, hz: -r.dx, about: () => ({ view: { ...view, lanes }, way: [], home: shore.x, hour: 15 }) }
  }
  const stays: NonNullable<CastMember['stays']> = (after, _spared, untouched) => {
    ctx = { ...after, arrival: undefined }
    let left = false
    for (const home of homes) if (home.check(ctx, untouched)) left = true
    if (left) {
      schools = here()
      fishSkin.flush()
    }
    return true
  }
  function reseat(after: WorldFaunaContext) { stays(after, () => false, () => false) }
  if (typeof game.add !== 'function' || game.worldInView !== false) yield* bodies.steps()
  update(0)
  return {
    update, dispose, stays, reseat, whereabouts,
    finishEntry() {
      if (bodies.done || !nearPool(0)) return
      bodies.now()
      update(frame)
    },
    *grounds() { for (const home of homes) yield* home.grounds() },
    round: () => homes.map(home => home.reserved?.pool),
  }
}

export const GOLDEN_TROUT: CastFamily = {
  id, matches: data => hasAlpineFaunaHabitat(data) && alpineRevision(data.settings) >= 2,
  create: ctx => orTakenBack(made => build(ctx, made)),
}
