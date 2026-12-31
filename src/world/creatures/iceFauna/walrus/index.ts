import { buildResident, nearArrival } from '../../residentBuild'
import { DoubleSide, Group, Vector4, type Vector3 } from 'three/webgpu'
import { float, materialColor, mix, smoothstep, uniform, uv, vec3 } from 'three/tsl'
import { faunaRange } from '../../../../../shared/faunaParams'
import { nearestImage, wrapDistance } from '../../../../../shared/wrap'
import { flashSwitches } from '../../../../core/flashSwitches'
import type { System } from '../../../../core/Game'
import { FarGroup } from '../../../../core/farGroup'
import { skipInNormalsPrePass } from '../../../../core/prePassSkip'
import { retire } from '../../../../core/retire'
import { LateJob, type SliceStep } from '../../../../core/sliced'
import { markStaticCurveTree } from '../../../curve'
import { meetAnimal } from '../../../meetLinks'
import { worldVehicles, type WorldPerson } from '../../../people'
import { rippleField } from '../../../water/ripples'
import type { WildlifeVisitor } from '../../../wildlifeRegistry'
import { buildDermalDetail } from '../../dermalDetail'
import { keepsake } from '../../keepsakes'
import { thinParts } from '../../thinParts'
import { MEET_BIG, memberOf, type Whereabouts } from '../../meet'
import { createCreatureShieldState, type CreatureShieldState } from '../../shield'
import type { CreatureShieldVisual } from '../../shieldVisual'
import { FaunaBatch } from '../../worldFauna/batch'
import type { IceFaunaContext } from '..'
import { iceSkin } from '../skin'
import { sealTrail } from '../sealTrail'
import { ease, faceScales, padRadius, sizes, straw, walrusBody, walrusSkeleton } from './body'
import { place, walrusAt, walrusClock, type WalrusPlace } from './day'
import { walrusMotion } from './pose'
import { bankPoint, LANE, WALRUS_ROOM, type HaulOut } from './site'
import { glance, NOTICE, walrusVisitor } from './visitor'

export interface IceShield {
  x: number
  z: number
  body: { yaw: number }
  pulse: number
  shield: CreatureShieldState
  field?: CreatureShieldVisual
}
type Shield = (
  a: IceShield,
  fit: { radius: number; rx: number; ry: number; rz: number },
  y: number,
  dt: number,
  now: number,
  vehicles: readonly WorldPerson[],
  cheap: boolean,
) => void

// One report for the family. The cow on the ice is always there to meet,
// even when the bull and the mother take the long swim.
export function meetWalrus(h: HaulOut | null, name: string, t: number): Whereabouts | undefined {
  const which = memberOf(name, 'walrus')
  if (!h || which === undefined || which > 3) return
  const family = [1, 0, 2, 3].map((i) => {
    const p = walrusAt(h, i, t, place())
    return { x: p.x, y: p.y, z: p.z, hx: -Math.cos(p.yaw), hz: Math.sin(p.yaw), tall: 1.36 * sizes[i], long: 3.34 * sizes[i] }
  })
  return {
    ...family[which],
    herd: family.filter((_, i) => i !== which),
    keep: MEET_BIG,
    company: 1,
    about: () => ({
      home: h.x,
      hour: 12,
      way: [-LANE, LANE, LANE + 1.6].flatMap((v) => Array.from({ length: 8 }, (_, u) => bankPoint(h, u, v))),
    }),
  }
}

function walrusSkin(mobile: boolean) {
  const palette = iceSkin(mobile, false),
    skin = palette.fur
  skin.name = 'Walrus skin'
  skin.side = DoubleSide
  // Warm blood gradually returns to the back. Neither teeth nor eyes
  // take the tint. All levels and all four bodies use this one material.
  const heat = uniform(new Vector4()),
    index = uv().x,
    mask = uv().y
  const warm = index.lessThan(0.5).select(heat.x, index.lessThan(1.5).select(heat.y, index.lessThan(2.5).select(heat.z, heat.w)))
  const flush = mix(vec3(0.78, 0.92, 1.11), vec3(1.18, 1.025, 0.998), warm)
  // Thick bossed/folded walrus hide relief and weathered mottling, masked off eyes and ivory tusks (#1738).
  const hideMask = smoothstep(-0.05, 0.15, mask)
  const dermal = buildDermalDetail({
    mobile,
    hideBump: 0.0028,
    grainBump: 0.00095,
    hideFreq: 1.15,
    grainFreq: 1.2,
    mask: hideMask,
  })
  skin.normalNode = dermal.normal
  const creviceAO = dermal.leather.negate().max(0).mul(0.085).mul(hideMask)
  const mottle = dermal.warpA.mul(0.05).add(dermal.warpB.mul(0.036)).add(dermal.grain.mul(0.024)).mul(hideMask)
  skin.colorNode = materialColor.rgb.mul(mix(vec3(1), flush, mask.max(0))).mul(float(1).sub(creviceAO).add(mottle))
  if (mobile) {
    const face = index.lessThan(.5).select(faceScales[0], index.lessThan(2.5).select(faceScales[1], faceScales[2]))
    thinParts(skin, { ...straw, padWidth: face.mul(2 * padRadius) })
  }
  const hideRough = warm.mul(0.14).add(0.66).add(dermal.leather.mul(0.065)).add(dermal.grain.mul(0.03)).clamp(0.64, 0.88)
  skin.roughnessNode = skipInNormalsPrePass(mask.lessThan(0).select(float(0.16), hideRough), float(0.72))
  return { skin, heat, dispose: () => palette.dispose() }
}

type Animate = (p: WalrusPlace, t: number, turn: number, home: HaulOut) => void
export function walrusLife(
  ctx: IceFaunaContext,
  parent: Group,
  home: () => HaulOut | null,
  mobile: boolean,
  levels: readonly number[],
  sync: Shield,
  release: (a: IceShield) => void,
) {
  const { game } = ctx
  const top = new Group(),
    batch = new FaunaBatch()
  top.name = 'Walrus haul out'
  parent.add(top)
  const palette = keepsake('walrus skin', () => walrusSkin(mobile), mobile)
  const { skin, heat } = palette
  const animals = sizes.map((scale, i) => {
    const m = walrusSkeleton(i),
      p = place()
    top.add(m.root)
    m.root.visible = false
    const a: IceShield = { x: 0, z: 0, body: p, pulse: 0, shield: createCreatureShieldState() }
    const trail = i === 0 || i === 2 ? sealTrail(mobile) : undefined
    if (trail) {
      trail.name = 'Wet belly print'
      trail.scale.set(0.49, 1, 1.28 * scale)
      top.add(trail)
    }
    return {
      m,
      p,
      a,
      trail,
      animate: undefined as Animate | undefined,
      fit: { radius: 1.87 * scale, rx: 1.92 * scale, ry: 1.08 * scale, rz: 1.15 * scale },
    }
  })
  const ground = (x: number, z: number) => {
    const h = home()
    return h ? h.sea + h.floor(x, z) : 0
  }
  batch.standIn(top, skin, skin, !mobile, animals[0].m.bones.length, ground)
  // Each hide carries the animal's index for the warmth uniform. Reserve
  // the shapes while the cast is open, before the first late slice.
  const shapes = animals.map(({ m }) => `walrus ${m.index} ${mobile ? 'phone' : 'desktop'}`)
  batch.expect(shapes)
  const job = new LateJob(sculpt())
  function* sculpt(): Generator<SliceStep, void> {
    for (const one of animals) {
      yield* batch.alikeSteps(shapes[one.m.index], () => walrusBody(batch, one.m, mobile))
      one.animate = yield* walrusMotion(one.m)
    }
    yield* batch.buildSteps(top, skin, skin, !mobile, ground)
    markStaticCurveTree(top)
  }
  // The batch's fur and gloss stand-ins both wear the same skin.
  function* warmMeshes() {
    let sentSkin = false
    for (const mesh of batch.warmMeshes(game.camera)) {
      if (mesh.material === skin) {
        if (sentSkin) continue
        sentSkin = true
      }
      yield mesh
    }
    for (const { trail } of animals)
      if (trail) {
        trail.frustumCulled = false
        yield trail
      }
  }
  /** Metres to the edge of the room they haul out, shuffle and swim in. A world without a haul out has none. */
  const away = (eye: { x: number; z: number }) => {
    const h = home()
    return h ? wrapDistance(h.x, h.z, eye.x, eye.z, h.size) - WALRUS_ROOM : Infinity
  }
  const isWalrusMeet = () => meetAnimal(flashSwitches.meet) === 'walrus'
  const nearHome = () => isWalrusMeet() || nearArrival(game, away, levels[2] * faunaRange.value)
  // Nobody else wears their skin, and their belly prints wear the shader of the seals' trail: both wait, or that one is asked for early after all (#1477).
  const far = new FarGroup('Walruses', warmMeshes, away, (eye) => away(eye) < levels[2] * faunaRange.value, 'there', undefined,
    { inSight: nearHome, sight: () => levels[2] * faunaRange.value })
  let cancelWarm: (() => void) | undefined
  const warmUp: System = {
    precompileMeshes: warmMeshes,
    precompileQualityMeshes: warmMeshes,
    // Never defer Walruses shaders when landing directly on ?meet=walrus (#1738).
    farGroups: () => isWalrusMeet() ? [] : [far],
    // The skin is visible before the driver reaches the herd. Prioritise
    // that same queued mesh by sight distance. FarGroup still owns visibility.
    queueLateShaders(request) {
      if (far.ready || cancelWarm || !home()) return
      for (const mesh of batch.warmMeshes(game.camera)) if (mesh.material === skin) {
        cancelWarm = request([mesh], () => { cancelWarm = undefined },
          eye => Math.max(0, away(eye) - levels[2] * faunaRange.value), true)
        break
      }
    },
    async warmCpuDuringBatch(next: (label: string) => Promise<void>) {
      if (home() && !job.done && nearHome()) await job.covered(next, 'Walruses', 2)
    },
    prepareWorldCapture() {
      if (home() && !job.done && nearHome()) job.now()
    },
    dispose() {},
  }
  if (typeof game.add === 'function') game.add(warmUp, 'Walruses')
  else if (home()) job.now()
  const moving: WorldPerson[] = []
  const clock = walrusClock(),
    invite = walrusVisitor()
  let live: HaulOut | null = null,
    previous = NaN
  let visit: ReturnType<typeof invite>
  const guide = place(),
    anchor = place()
  function mark(t: number) {
    const h = home()
    if (h) return live === h ? animals[1].p : walrusAt(h, 1, t, anchor)
  }
  return {
    mark,
    visit(t: number, emit: WildlifeVisitor) {
      const h = home()
      if (!h) return
      for (const { p, m } of animals) {
        const at = live === h ? p : walrusAt(h, m.index, t, guide)
        const scale = sizes[m.index]
        emit(at.x, at.y + 0.46 * scale, at.z, 1.8 * scale, 4, 'walruses', 'a walrus', true, NOTICE, () => mark(t))
      }
    },
    triangles: (level: number) =>
      home() ? batch.triangles[level] + (level < 2 ? (animals[0].trail!.geometry.index!.count * 2) / 3 : 0) : 0,
    animals: () =>
      live
        ? animals.map(({ m, p }) => ({
            name: m.root.name,
            act: p.act,
            x: m.root.position.x,
            y: m.root.position.y,
            z: m.root.position.z,
            shown: m.root.visible,
          }))
        : [],
    update(t: number, dt: number, now: number, eye: Vector3, reach: number, lift: number) {
      const h = home()
      if (!h || !Number.isFinite(lift) || !(reach > 0)) {
        for (const { m, trail, a } of animals) {
          m.root.visible = false
          if (trail) trail.visible = false
          release(a)
        }
        if (job.done) batch.sync()
        live = null
        return
      }
      const open = far.mayDraw(eye)
      if (!job.done && game.worldInView) {
        buildResident(job, game, away, eye, levels[2] * reach, { canDraw: open, allowed: () => Boolean(home()) })
      }
      const cars = worldVehicles()
      // A braked visitor is a reason to wait. Only a moving vehicle
      // can meet the ordinary Glacial shield.
      moving.length = 0
      for (const v of cars) if (v.driving || Math.hypot(v.vx ?? 0, v.vz ?? 0) > 0.08) moving.push(v)
      const at = clock(h, t, cars)
      if (t !== previous || live !== h) visit = invite(h, t, cars)
      for (const { m, p, a, trail, animate, fit } of animals) {
        const old = p.phase,
          { root, index: i } = m
        walrusAt(h, i, at, p)
        a.x = nearestImage(p.x, eye.x, h.size)
        a.z = nearestImage(p.z, eye.z, h.size)
        // The covered job solves wrists relative to the origin, even if
        // one of its slices spills into the first frames of play.
        if (!job.done) continue
        root.position.set(a.x, p.y + lift, a.z)
        const d = root.position.distanceToSquared(eye)
        if (trail) {
          trail.visible = false
          trail.frustumCulled = true
        }
        root.visible = open && d < (levels[2] * reach) ** 2
        if (!root.visible) {
          release(a)
          continue
        }
        root.userData.level = d > (levels[1] * reach) ** 2 ? 2 : d > (levels[0] * reach) ** 2 ? 1 : 0
        root.rotation.y = p.yaw
        heat.value.setComponent(i, clock.warmth(i, p, t))
        animate!(p, t, glance(p, h.size, i, t, visit), h)
        if (dt > 0) sync(a, fit, p.y + lift + 0.54 * sizes[i] * (1 - p.water), dt, now, moving, mobile)
        if (!trail || root.userData.level === 2) continue
        if (live === h && t > previous && t - previous < 0.5 && old < 78 && p.phase >= 78) {
          rippleField.splash(a.x, a.z, 1.14 * sizes[i], 0.39)
        }
        const reachIce = ease(86, 96, p.phase)
        trail.visible = reachIce > 0 && p.phase < 193
        if (trail.visible) {
          const point = bankPoint(h, 0.72 + 2.5 * reachIce, i === 0 ? -LANE : LANE)
          trail.position.set(nearestImage(point.x, eye.x, h.size), h.sea + lift, nearestImage(point.z, eye.z, h.size))
          trail.rotation.y = -Math.atan2(h.nz, h.nx)
          trail.scale.x = 0.49 * reachIce
          trail.material.opacity = 0.87 * reachIce * (1 - ease(106, 193, p.phase))
        }
      }
      if (job.done) batch.sync()
      live = h
      previous = t
    },
    dispose() {
      cancelWarm?.()
      far.dispose()
      job.drop()
      if (typeof game.remove === 'function') game.remove(warmUp, false)
      for (const { a, trail } of animals) {
        release(a)
        if (trail) {
          trail.geometry.dispose()
          trail.material.dispose()
        }
      }
      batch.dispose()
      palette.dispose()
      top.removeFromParent()
      retire(top)
    },
  }
}
