import { DoubleSide, Group } from 'three/webgpu'
import { cos, float, materialColor, mix, normalView, positionGeometry, positionView, sin, smoothstep, uniform, uv, vec3 } from 'three/tsl'
import { faunaRange } from '../../../../shared/faunaParams'
import { worldLavaAltitude } from '../../../../shared/params'
import { nearestImage, wrapDistance } from '../../../../shared/wrap'
import { skipInNormalsPrePass } from '../../../core/prePassSkip'
import { resolvedQualityProfile } from '../../../core/quality'
import { retire } from '../../../core/retire'
import { LateJob, orTakenBack, type SliceStep } from '../../../core/sliced'
import { markStaticCurveTree } from '../../curve'
import { worldPeople, worldVehicles, type WorldPerson } from '../../people'
import { seaSettled } from '../../seaLevel'
import { dayNow } from '../../sky/dayCycle'
import { GroundTiles } from '../../terrain/groundTiles'
import { seaFrozen } from '../../terrain/seaIce'
import { worldSeaKind } from '../../terrain/settings'
import { registerWildlifeMarkSource, type WildlifeMark } from '../../wildlifeMarks'
import { registerWildlifeSource } from '../../wildlifeRegistry'
import { memberOf, type Whereabouts } from '../meet'
import type { Gardeners } from '../waft/garden'
import { laidBedSteps } from '../waft/plant'
import type { WorldFaunaContext } from '../worldFauna'
import type { CastMember } from '../cast'
import { Arrival } from '../arrival'
import { homeSteps, livesAtSteps } from '../home'
import { keepsakeSteps } from '../keepsakes'
import { FaunaBatch } from '../worldFauna/batch'
import { BED_JOINTS, grazingBed } from './manateeBed'
import { FAMILY_BONES, lengths, manateeBody, manateeSkeleton } from './manateeBody'
import { animateManatee, NOTICE, poolTraffic, swim, swimmer, type Visit, type WaterObstacleCheck } from './manateeRound'
import { manateeHome, nearAnyManateeCave, POOL_RADIUS } from './manateeSite'
import { manateeVisitor } from './manateeVisitor'
import { chorus } from './motion'
import { frogSkin } from './skin'

/** Hero manatee LOD distances (metres): keep full near geometry past 25 m on every device (#1729). */
export const MANATEE_NEAR_DESKTOP = 28
export const MANATEE_NEAR_MOBILE = 26
export const MANATEE_FAR_START = 44

function manateeSkin(mobile: boolean) {
  const palette = frogSkin(mobile), night = uniform(0), skin = palette.fur
  skin.name = 'Manatee skin'
  skin.side = DoubleSide
  // Multi-scale bind-space weathered dermal height field: anatomical neck
  // creases, isotropic domain-warped hide mottling, and fine pore grain (#1729).
  const q = positionGeometry
  const eyeMask = smoothstep(.45, .75, uv().x)
  const algaeMask = uv().y.clamp(0, 1)
  const crease = q.x.add(q.y.mul(.12)).sub(q.y.mul(q.y).mul(.36))
  // Confine neck folds strictly to the neck (exclude flippers at |q.z| >= 0.36).
  const onNeck = smoothstep(.36, .27, q.z.abs())
  const neckZone = smoothstep(.03, .24, crease.add(.72).abs()).oneMinus().mul(onNeck)
  const foldPhase = crease.mul(36).add(sin(q.z.mul(12).add(q.y.mul(9))).mul(.85))
  const foldAA = smoothstep(.8, 2.4, foldPhase.fwidth()).oneMinus()
  const rawFold = sin(foldPhase).mul(.5).add(.5).mul(neckZone)
  const neckFolds = rawFold.mul(foldAA)

  // Isotropic domain-warped dermal hide variation (zero directional striping).
  const warpA = sin(q.x.mul(6.7).sub(q.z.mul(8.3)).add(cos(q.y.mul(7.9).add(q.x.mul(4.1))).mul(1.3)))
  const warpB = cos(q.z.mul(7.4).add(q.y.mul(6.8)).sub(sin(q.x.mul(8.1).sub(q.z.mul(3.7))).mul(1.3)))
  const wx = q.x.add(warpA.mul(.16)), wy = q.y.add(warpB.mul(.16)), wz = q.z.add(warpA.sub(warpB).mul(.12))
  const hideA = sin(wx.mul(13.2).add(wy.mul(7.4)).sub(wz.mul(11.6)))
  const hideB = cos(wx.mul(9.1).sub(wy.mul(14.3)).add(wz.mul(8.7)))
  const hideC = sin(wx.mul(16.4).sub(wy.mul(11.8)).sub(wz.mul(13.1)))
  const leather = hideA.mul(hideB).mul(.6).add(hideC.mul(.4))
  const grainPhase = wx.mul(36).add(wz.mul(32)).add(wy.mul(27))
  const grainAA = smoothstep(.9, 2.3, grainPhase.fwidth()).oneMinus()
  const rawPebble = sin(wx.mul(36).sub(wy.mul(27))).mul(cos(wz.mul(32).add(wx.mul(21))))
  const pebble = rawPebble.mul(grainAA)

  // Differentiate ONLY smooth analytical fields first, then apply fwidth AA masks
  // (taking dFdx/dFdy of fwidth is undefined in WGSL and creates quad faceting).
  const bumpScale = float(mobile ? .55 : .88).mul(eyeMask.oneMinus())
  const hx = rawFold.dFdx().mul(.0024).mul(foldAA)
    .add(leather.dFdx().mul(.0014))
    .add(rawPebble.dFdx().mul(.00055).mul(grainAA))
    .mul(bumpScale)
  const hy = rawFold.dFdy().mul(.0024).mul(foldAA)
    .add(leather.dFdy().mul(.0014))
    .add(rawPebble.dFdy().mul(.00055).mul(grainAA))
    .mul(bumpScale)
  const dx = positionView.dFdx(), dy = positionView.dFdy()
  const across = dy.cross(normalView), along = normalView.cross(dx)
  const det = dx.dot(across)
  const bump = across.mul(hx).add(along.mul(hy)).mul(det.sign())
  const dermalNormal = normalView.mul(det.abs().max(.000001)).sub(bump).normalize()
  skin.normalNode = skipInNormalsPrePass(dermalNormal, normalView)

  // Soft crevice darkening + organic weathered hide variation; never harsh rings or stripes.
  const creviceAO = neckFolds.mul(.055).add(leather.negate().max(0).mul(.045))
  const mottle = warpA.mul(.038).add(warpB.mul(.028)).add(pebble.mul(.018))
  skin.colorNode = materialColor.rgb.mul(float(1).sub(creviceAO).add(mottle))
  // Matte-wet weathered leather (0.74..0.92) with glossy dark eyes (0.16) only.
  const hideRough = float(.78).add(algaeMask.mul(.10)).add(neckFolds.mul(.05)).add(leather.mul(.035)).clamp(.74, .92)
  skin.roughnessNode = mix(hideRough, float(.16), eyeMask)
  skin.emissiveNode = vec3(.002, .008, .004).mul(algaeMask).mul(night)
  return { skin, night, dispose() { palette.dispose() } }
}

/** Real-time underwater wall, cliff, boulder, and cavern clearance guard for Mire manatees (#1729). */
export function buildManateeObstacleGuard(ctx: WorldFaunaContext, waterLevel: number): WaterObstacleCheck {
  const { sampler, data, clear, open } = ctx
  return (worldX: number, worldZ: number, radius: number) => {
    const bodyClear = radius + 0.5
    if (clear && !clear(worldX, worldZ, bodyClear)) return false
    if (open && !open(worldX, worldZ, bodyClear)) return false
    if (nearAnyManateeCave(data, worldX, worldZ, bodyClear)) return false
    const centerDepth = waterLevel - sampler.heightAt(worldX, worldZ)
    if (!Number.isFinite(centerDepth) || centerDepth < 1.8) return false
    for (let k = 0; k < 8; k++) {
      const a = k * Math.PI * 0.25
      const px = worldX + radius * Math.cos(a)
      const pz = worldZ + radius * Math.sin(a)
      const d = waterLevel - sampler.heightAt(px, pz)
      if (!Number.isFinite(d) || d < 1.55) return false
      if (Math.abs(d - centerDepth) > radius * 0.62) return false
    }
    return true
  }
}

export function* manateeSteps(ctx: WorldFaunaContext, waft?: Gardeners) {
  // Only a fresh mount receives the current gardeners. Keep the entire
  // late-built family together and pass it their new route on each mount.
  const family = yield* keepsakeSteps('manatee family', () => orTakenBack(made => build(made, ctx, waft)))
  family.rebind(ctx, waft)
  return family
}

function* build(made: { drop(): void }, ctx: WorldFaunaContext, waft?: Gardeners) {
  const { game, data } = ctx
  const { camera, scene } = game
  const ground = (x: number, z: number) => ctx.sampler.heightAt(x, z)
  let garden = waft?.route, water = worldLavaAltitude.value
  let grounds = new GroundTiles(data.size)
  function* survey(now: WorldFaunaContext) {
    const recipe = manateeHome(garden, now.data.made && waft ? yield* laidBedSteps(now) : garden)
    const { plan, asMade, asked } = yield* homeSteps(now, recipe)
    const first = asMade ? plan : yield* livesAtSteps(now, { ...recipe, stands: () => true })
    grounds = new GroundTiles(data.size)
    for (const p of [plan,first]) if (p) grounds.cover(p.x,p.z,POOL_RADIUS)
    // Away from home, whoever comes later looks over all of that ground again.
    if (!asMade && asked) grounds.add(asked)
    return plan
  }
  let home = yield* survey(ctx)
  const top = new Group(), far = new Group()
  top.name = 'Mire manatees'
  far.name = 'Manatee family'
  far.userData.level = 2
  const mobile = resolvedQualityProfile() === 'mobile'
  const batch = new FaunaBatch(), coat = manateeSkin(mobile), { skin, night } = coat
  const animals = lengths.map((_, age) => manateeSkeleton(age))
  const roots = animals.map(m => m.root)
  const poses = lengths.map(swimmer)
  const traffic: WorldPerson[] = []
  const visit = manateeVisitor()
  let trip: Visit | undefined
  top.add(far, ...roots)
  scene.add(top)
  const bed = grazingBed(top, ground)
  if (home) bed.plant(home)
  batch.standIn(top, skin, skin, false, FAMILY_BONES + BED_JOINTS)
  const bodies = new LateJob(sculpt())
  function* sculpt(): Generator<SliceStep, void> {
    for (const m of animals) yield* manateeBody(batch, far, m, mobile)
    yield* bed.build(batch, roots[0], far, mobile)
    yield* batch.buildSteps(top, skin, skin, false)
    markStaticCurveTree(top)
  }

  let disposed = false, shown = NaN, last = -Infinity, afloat = false
  function liquid(x: number, z: number) {
    const surface = ctx.liquidHeightAt(x, z)
    return Number.isFinite(surface) && surface > ground(x, z)
  }
  const warm = () => batch.warmMeshes(camera)
  const drawRange = () => (mobile ? 75 : 120) * faunaRange.value
  const warmUp = {
    precompileMeshes: warm, precompileQualityMeshes: warm, dispose() {},
    async warmCpuDuringBatch(yieldFrame: (label: string) => Promise<void>) {
      if (!home || bodies.done) return
      // The saved car and the opening camera can be on opposite sides of a seam.
      for (const p of [camera.position, worldPeople()[0]]) {
        if (p && wrapDistance(p.x, p.z, home.x, home.z, data.size) < drawRange())
          return bodies.covered(yieldFrame, 'Mire manatees', 2)
      }
    },
  }
  const registered = typeof game.add === 'function'
  if (registered) game.add(warmUp, 'Mire manatees')
  const mark: WildlifeMark = { kind: 'manatee', x: 0, z: 0, groupId: data.seed }
  const mother = { x: 0, y: 0, z: 0 }
  function familyMark() {
    if (!home || !afloat || disposed) return
    const p = roots[0].position
    mother.x = home.x + p.x
    mother.y = p.y
    mother.z = home.z + p.z
    return mother
  }
  const unmark = registerWildlifeMarkSource(emit => {
    const p = familyMark()
    if (!p) return
    mark.x = p.x
    mark.z = p.z
    emit(mark)
  })
  const unregister = registerWildlifeSource(emit => {
    if (!home || !afloat) return
    for (const m of animals) {
      const p = m.root.position
      emit(home.x + p.x, p.y, home.z + p.z, lengths[m.age] * .6, 4, 'manatee', 'Mire manatee', true, NOTICE, familyMark)
    }
  })

  // Tended mushrooms can move after a settings change. Wait through the
  // garden's settling interval, then use the new bank survey as a late joiner would.
  let pending: LateJob | undefined, absent = NaN
  function refresh(moved = false) {
    const next = waft?.route
    if (!moved && (!seaSettled() || (next === garden && water === worldLavaAltitude.value))) return
    if (!moved && garden && !next) {
      if (!Number.isFinite(absent)) absent = performance.now()
      if (performance.now() - absent < 300) return
    }
    absent = NaN
    garden = next
    water = worldLavaAltitude.value
    pending?.drop()
    top.visible = afloat = false
    home = undefined
    const grove = !moved && ctx.grove && ctx.garden ? { ...ctx.grove, grottos: ctx.garden.layout() } : ctx.grove
    const arrival = ctx.arrival && new Arrival(ctx.data, ctx.sampler, ctx.clear, ctx.plants)
    pending = new LateJob((function* () {
      home = yield* survey({ ...ctx, grove, arrival })
      if (home) bed.plant(home)
      last = -Infinity
      for (const pose of poses) pose.last = -Infinity
    })())
    if (game.worldInView) void pending.sliced()
    else pending.now()
  }

  function update(seconds: number) {
    if (disposed || !Number.isFinite(seconds)) return
    refresh()
    top.visible = afloat = false
    if (!home || worldSeaKind.value !== 1 || seaFrozen() || !seaSettled() ||
        home.water !== worldLavaAltitude.value || !liquid(home.x, home.z) || faunaRange.value <= 0) return
    // A survey can finish on a paused frame. Leave it covered until the
    // room clock can be sampled again, without booking a visit on a redraw.
    if (game.isPaused && Number.isFinite(shown) && !Number.isFinite(last)) return
    const eye = camera.position
    top.position.set(nearestImage(home.x, eye.x, data.size), 0, nearestImage(home.z, eye.z, data.size))
    if (!Number.isFinite(last) || (!game.isPaused && seconds > last)) {
      const guest = roots[1].position
      if (!liquid(home.x + guest.x, home.z + guest.z)) return
      last = seconds
      shown = dayNow()
      night.value = chorus(shown, home.x, home.size)
      poolTraffic(home, worldVehicles(), traffic)
      trip = game.isPaused ? undefined : visit(home, home.x + guest.x, home.z + guest.z, shown, traffic, liquid)
      const solidClear = buildManateeObstacleGuard(ctx, home.water)
      for (const m of animals) {
        const p = swim(poses[m.age], home, m.age, shown, traffic, trip, solidClear)
        if (!p.clear || !animateManatee(m, p, home, ground, ctx.liquidHeightAt)) {
          last = -Infinity
          return
        }
      }
    }
    afloat = true
    const range = faunaRange.value
    const distance = Math.hypot(top.position.x - eye.x, top.position.z - eye.z, home.water - eye.y)
    const inRange = distance < drawRange()
    if (!bodies.done && game.worldInView) {
      if (inRange) bodies.now()
      else if (game.landingSettled !== false) void bodies.sliced(1.5)
    }
    if (!bodies.done) return
    top.visible = inRange
    far.visible = distance > Math.max(42, MANATEE_FAR_START * range)
    const near = Math.max(25, (mobile ? MANATEE_NEAR_MOBILE : MANATEE_NEAR_DESKTOP) * range)
    for (const root of roots) {
      const p = root.position
      root.visible = true
      const close = Math.hypot(p.x + top.position.x - eye.x, p.z + top.position.z - eye.z, p.y - eye.y) < near
      root.userData.level = far.visible ? 2 : close ? 0 : 1
    }
    batch.sync()
    // The distant draw borrows all four skeletons. Batch.sync culls
    // individual roots behind the horizon, skipping their world matrices.
    // Keep those bones live whenever the family mesh itself is visible.
    if (far.visible) for (const root of roots) root.visible = true
  }

  // The link needs the mother's height before the skin has finished,
  // including when she bends up for air. Sample on separate joints so
  // looking ahead cannot advance her swim or consume a room event.
  const forecast: ReturnType<typeof manateeSkeleton>[] = []
  function whereabouts(name: string, t: number): Whereabouts | undefined {
    const pool = home, age = memberOf(name, 'manatee')
    if (!pool || !afloat || disposed || age === undefined || age >= lengths.length) return
    const solidClear = buildManateeObstacleGuard(ctx, pool.water)
    const family = animals.map(m => {
      const i = m.age
      const live = t === shown || game.isPaused
      const model = live ? m : (forecast[i] ??= manateeSkeleton(i))
      const p = live ? poses[i] : swim(swimmer(), pool, i, t, traffic, trip, solidClear)
      if (!live && (!p.clear || !animateManatee(model, p, pool, ground, ctx.liquidHeightAt))) return
      const tall = .96 * model.root.scale.x
      return { x: pool.x + p.x, z: pool.z + p.z, y: model.root.position.y - tall / 2, tall, hx: p.hx, hz: p.hz }
    })
    const at = family[age]
    if (!at) return
    const herd = family.filter((p, i): p is NonNullable<typeof p> => !!p && i !== age)
    return { ...at, long: lengths[age], herd, about: () => ({ home: pool.x, hour: 12, way: [], pool }) }
  }

  function dispose() {
    if (disposed) return
    disposed = true
    bodies.drop()
    pending?.drop()
    unregister()
    unmark()
    if (registered) game.remove(warmUp)
    batch.dispose()
    top.removeFromParent()
    retire(top)
    coat.dispose()
  }
  made.drop = dispose
  const stays: CastMember['stays'] = (after, _spared, untouched) => {
    if ((pending && !pending.done) || !untouched(grounds) ||
        (home && after.clear?.(home.x,home.z,POOL_RADIUS) === false)) return false
    ctx = after
    return true
  }
  function rebind(after: WorldFaunaContext, gardeners?: Gardeners) {
    if (ctx === after && waft === gardeners) return
    const next = gardeners?.route
    const safe = ctx.data === after.data && home && manateeHome(next).stands(home, () => true, after)
    ctx = after
    waft = gardeners
    if (safe) garden = next
    else refresh(true)
  }
  const handle = { update, stays, rebind, dispose, roots, bodies, whereabouts, round: () => home, triangles: batch.triangles, get home() { return home } }
  top.userData.fauna = handle
  update(0)
  return handle
}
