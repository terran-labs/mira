import { Frustum, Group, Matrix4, Sphere, Vector3, type Mesh } from 'three/webgpu'
import { materialColor, materialNormal, min, mix, normalViewGeometry, smoothstep, vec3, vertexColor } from 'three/tsl'
import { faunaRange } from '../../../../shared/faunaParams'
import { worldLavaAltitude } from '../../../../shared/params'
import { nearestImage } from '../../../../shared/wrap'
import { resolvedQualityProfile } from '../../../core/quality'
import { retire } from '../../../core/retire'
import { drain, LateJob, runSliced, type SliceStep } from '../../../core/sliced'
import { curveDrop, markStaticCurveTree } from '../../curve'
import { worldPeople, worldVehicles } from '../../people'
import { onSeaSettled, seaLevel } from '../../seaLevel'
import { dayNow } from '../../sky/dayCycle'
import { sameWorld } from '../../terrain/madeGround'
import { seaFrozen } from '../../terrain/seaIce'
import { worldSeaKind } from '../../terrain/settings'
import { plantedTropicFlora, settleTropicFlora, tropicFloraAt } from '../../terrain/tropicFlora/tropicLayout'
import { registerWildlifeSource } from '../../wildlifeRegistry'
import type { CastMember } from '../cast'
import { allOf, homeSteps, keepsHome, type Grounds, type Home, type HomeRecipe } from '../home'
import { newShielded, SeaFields, type SeaFrame } from '../seaFauna/family'
import { createTinyEvadeState, stepTinyFlyerEvade } from '../tinyYield'
import { isTropicSea } from '../seaFauna/world'
import type { WorldFaunaContext } from '../worldFauna'
import { keepsake } from '../keepsakes'
import { FaunaBatch, type ShieldEllipsoid } from '../worldFauna/batch'
import { materials, randomStream } from '../worldFauna/sculpt'
import { memberOf } from '../meet'
import { entryHeight, gliders, lean, skySweep } from './flight'
import { beside, dancer, glider, notices, tern, type Resident } from './motion'
import { circuit, couples, findShore, type Shore } from './shore'

/** The bones of the bird that has the most, for the shader all of them share. */
export const BIRD_BONES = 23
type Bird = ReturnType<typeof dancer | typeof tern | typeof glider>

function feathers(mobile: boolean) {
  const palette = materials(mobile, true)
  // The hair map mottles the white feathers and puts a blue cast on them.
  // Keep its colour and relief on the brown wings and the crown markings.
  // The material still multiplies this light by the feather's own paint.
  const paint = vertexColor()
  const white = smoothstep(.4, .66, min(paint.r, min(paint.g, paint.b)))
  palette.fur.colorNode = mix(materialColor.rgb, vec3(1.18, 1.02, .94), white)
  if (palette.fur.bumpMap) palette.fur.normalNode = mix(materialNormal, normalViewGeometry, white).normalize()
  return palette
}

/** One of each shape is sculpted. The others have joints of their own and wear its feathers. */
const SHAPES = ['booby', 'booby hen', 'tern', 'frigatebird'] as const

/** The sand they stand on, a visitor's place on it, and all that the tern and the frigatebirds fly over. */
const groundsOf = ({ pairs, park, perch, lagoon, sky }: Shore): Grounds => [
  ...pairs.flat().map(({ x, z }) => [x, z, 2] as const), [park.x, park.z, 6], [perch.x, perch.z, 2],
  [lagoon.x, lagoon.z, circuit + 1], [sky.x, sky.z, skySweep + 1],
]
/** Their beach, found in the world as it was made (home.ts): a hill raised elsewhere leaves them on it. */
const BEACH: HomeRecipe<Shore> = {
  family: 'shore birds',
  *plan(ctx) {
    const sea = worldLavaAltitude.value
    yield* settleTropicFlora(ctx.data, sea)
    return yield* findShore(ctx, sea)
  },
  stands: (shore, untouched) => allOf(groundsOf(shore), untouched),
}

function create(ctx: WorldFaunaContext) {
  const { game, sampler } = ctx
  // The world as it is now. They take nobody's place in the first view, so they are not asked about it.
  let now: WorldFaunaContext = { ...ctx, arrival: undefined }, { data } = ctx
  const { scene, camera } = game, { size } = data
  const mobile = resolvedQualityProfile() === 'mobile'
  let disposed = false
  let sea = NaN, shore: Shore | undefined, home: Home<Shore> | undefined
  let pending: Promise<void> | undefined
  let settled = worldLavaAltitude.value
  let search: Generator<SliceStep, Home<Shore>> | undefined
  const stop = onSeaSettled(() => { settled = worldLavaAltitude.value })
  function available() {
    return !disposed && sameWorld(sampler.data, data) && worldSeaKind.value === 1 && !seaFrozen()
  }
  function current(level: number) {
    return available() && level === settled && level === worldLavaAltitude.value && level === seaLevel()
  }
  function plan() {
    return current(sea) ? shore : undefined
  }

  // A covered link can finish a running search. The suspended job then
  // sees a different iterator and cannot replace this result.
  function* advance(steps: NonNullable<typeof search>, visiting: boolean): Generator<SliceStep, void> {
    while (steps === search) {
      if (!visiting && !current(sea)) {
        sea = NaN
        search = undefined
        return
      }
      const step = steps.next()
      if (step.done) {
        search = undefined
        home = step.value
        shore = home.plan
        introduce(!game.worldInView)
        return
      }
      yield step.value
    }
  }
  function begin(target: number) {
    sea = target
    shore = home = undefined
    return search = homeSteps(now, BEACH)
  }
  function prepare() {
    if (!current(settled) || sea === settled) return pending
    // After an entry timeout, wait for the plants and retry next frame.
    if (!plantedTropicFlora(data, settled)) return
    pending = runSliced(advance(begin(settled), false), 2)
      .catch(error => { console.warn('Shore bird search failed', error) })
    return pending
  }

  let placed: Shore | undefined
  const group = new Group(), batch = new FaunaBatch(), palette = keepsake('coat', () => feathers(mobile))
  group.name = 'Tropic shore birds'
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  batch.standIn(group, palette.fur, palette.polished, !mobile, BIRD_BONES, ground)
  group.visible = false
  scene.add(group)
  markStaticCurveTree(group)
  const fields = new SeaFields(scene, size, mobile)
  function resident(b: Bird, bounds: ShieldEllipsoid, sails: number, moves: boolean, index: number) {
    b.root.userData.shieldBounds = bounds
    const { place, pose, entry }: Resident = b
    const yields = b.kind === 'lagoon-tern' || b.kind === 'frigatebird'
    return {
      ...b, place, pose, entry, bounds, centre: new Vector3(), field: newShielded(), standingY: 0,
      baseX: 0, baseZ: 0,
      yields,
      evade: yields ? createTinyEvadeState(index) : undefined,
      /** This beach has room for it. */
      here: false,
      /** It has come in on this page (`introduce`, `enter`). */
      shown: false,
      /** The room time its joints are at. */
      posed: NaN,
      sails,
      /** True for flying birds whose world position changes every frame; false for static standing birds. */
      moves,
      /** Cached drawn-ground height offset for static standing birds (invalidated on shore change or >= 2 m camera move). */
      sand: 0, sandX: NaN, sandZ: NaN, sandCamX: NaN, sandCamZ: NaN,
    }
  }
  let residents: ReturnType<typeof resident>[] = [], roots: Group[] = []
  let allEntered = false
  let wasVisible = false
  /** Behind a cover all of them come in at once. In view each waits until it can do so unseen (`enter`). */
  function introduce(all: boolean) {
    for (const b of residents) {
      b.shown = all
      if (b.entry) b.entry.over = 0
    }
    allEntered = all
  }
  // Sculpted while the entry's shaders compile (#1113), a bird at a time.
  const bodies = new LateJob((function* (): Generator<SliceStep, void> {
    const [male, female, whiteTern, sailor] = SHAPES
    const birds: Bird[] = []
    // Each draws from a stream of its own: one that wears a finished shape draws fewer numbers, and the next bird must not notice.
    const coat = () => ({ mobile, batch, palette, random: randomStream(data.seed ^ (1171 + birds.length * 977)) })
    for (let i = 0; i < couples; i++) {
      birds.push(batch.alike(male, () => dancer(coat(), false, i)))
      yield
      birds.push(batch.alike(female, () => dancer(coat(), true, i)))
      yield
    }
    birds.push(batch.alike(whiteTern, () => tern(coat())))
    yield
    for (let i = 0; i < gliders; i++) {
      birds.push(batch.alike(sailor, () => glider(coat(), i)))
      yield
    }
    group.add(...birds.map(b => b.root))
    yield* batch.buildSteps(group, palette.fur, palette.polished, !mobile, ground)
    // Match monkSeals and seaFauna: only near coats cast sun shadows. Middle/far birds and tiny
    // glossy eye/beak overlays are sub-texel in shadow maps, while standing boobies keep GroundShade (#954).
    for (const child of group.children) {
      if (child.name !== 'Wildlife warm-up' && !child.name.endsWith(', near coat')) child.castShadow = false
    }
    const fits = new Map<string, ShieldEllipsoid>(), family: typeof residents = []
    for (const [i, b] of birds.entries()) {
      yield
      const shape = i < 2 * couples ? `booby ${i % 2}` : i === 2 * couples ? 'tern' : 'glider'
      const bounds = fits.get(shape) ?? batch.fitEllipsoid(b.root, b.fit, .025)!
      fits.set(shape, bounds)
      // A large bird high in the sky must not blink out there: it is drawn until it is this wide, metres a point.
      family.push(resident(b, bounds, i > 2 * couples ? b.model.span / 8 : 0, i > 2 * couples, i))
    }
    markStaticCurveTree(group)
    residents = family
    roots = birds.map(b => b.root)
    placed = undefined
    introduce(!game.worldInView)
  })())
  function* warm(): Iterable<Mesh> {
    if (disposed) return
    yield* batch.warmMeshes(camera)
    yield* fields.warm(camera)
  }
  const warmUp = {
    precompileMeshes: warm, precompileQualityMeshes: warm,
    async warmCpuDuringBatch(yieldFrame: (label: string) => Promise<void>) {
      await bodies.covered(yieldFrame, 'Building shore birds')
      await prepare()
      // Pose them as they were last, so that those by the arrival are drawn and uploaded under the cover too.
      if (Number.isFinite(frame.now)) update(frame.now)
    },
    dispose() {},
  }
  const registered = typeof game.add === 'function'
  if (registered) game.add(warmUp, 'Tropic shore birds warm-up')
  // Nobody else will open a cover for them.
  else bodies.now()

  const view = { x: 0, y: 0, z: 0, size, reach: 1 }
  const frame: SeaFrame = { t: dayNow(), dt: 0, now: NaN, view, people: [], vehicles: [], bodies: [] }
  function put(b: typeof residents[number], p: Shore) {
    b.here = b.place(p, frame.t, size)
    if (!b.here) return
    b.baseX = b.root.position.x
    b.baseZ = b.root.position.z
    b.standingY = b.root.position.y
    const { offsetX, offsetY } = b.bounds
    b.centre.set(offsetX, offsetY, 0).applyQuaternion(b.root.quaternion).add(b.root.position)
  }
  function move(p: Shore | undefined) {
    const changed = p !== placed
    placed = p
    if (!p) return
    if (changed) {
      for (const b of residents) {
        b.posed = NaN
        b.sandX = NaN
        put(b, p)
      }
      allEntered = false
      return
    }
    // Static standing birds keep their seat transforms until the shore changes; only moving gliders advance with time.
    for (const b of residents) if (b.moves) put(b, p)
  }
  // A visitor can ask before the first draw, or from across the world.
  const unregister = registerWildlifeSource(visit => {
    if (!(faunaRange.value > 0)) return
    const p = plan()
    if (p !== placed) move(p)
    if (!p) return
    for (const { centre, bounds, kind, label, here, shown } of residents) {
      if (here && shown) visit(centre.x, centre.y, centre.z, bounds.radius, 3.4, kind, label, true, notices)
    }
  })

  const eye = new Vector3(), clip = new Matrix4(), frustum = new Frustum(), body = new Sphere()
  const reach = mobile ? 80 : 120
  /** How far off a bird is drawn, metres. */
  function drawnTo(sails: number) {
    if (!sails) return reach * faunaRange.value
    // The canvas's own size over its pixel ratio. Asking the page for it can force a layout in the middle of a frame.
    const { renderer } = game, high = renderer?.domElement?.height / renderer?.getPixelRatio?.() || (mobile ? 844 : 1080)
    return sails * high / 2 * camera.projectionMatrix.elements[5]
  }
  /** Would it be seen where it is, or `over` metres higher? The round planet draws it lower than it stands. */
  function inPicture({ centre, bounds, sails }: typeof residents[number], over = 0) {
    const x = nearestImage(centre.x, eye.x, size), z = nearestImage(centre.z, eye.z, size)
    body.center.set(x, centre.y + over - curveDrop(x, z), z)
    body.radius = bounds.radius + 1
    return body.center.distanceTo(eye) < drawnTo(sails) + body.radius && frustum.intersectsSphere(body)
  }
  /**
   * The world is in view, and nothing may appear inside the picture. A bird that stands comes in when nobody looks at it,
   * and a pair together, so that neither lands beside a gap. The frigatebirds circle before the arrival and never leave
   * the picture of a driver who looks ahead (`airspace`), who would have an empty sky. Each of them comes in above the top
   * edge and sinks onto its round, over the same spot and with the same heading as on every other page.
   */
  function enter(p: Shore) {
    if (allEntered) return
    clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    frustum.setFromProjectionMatrix(clip, camera.coordinateSystem)
    let remaining = false
    for (let i = 0; i < residents.length; i++) {
      const b = residents[i], { entry } = b
      if (!b.here) continue
      if (b.shown) {
        // Nobody looks where it is or where it belongs: it may join its round at once.
        if (!entry?.over) continue
        if (inPicture(b) || inPicture(b, -entry.over)) { remaining = true; continue }
        entry.over = 0
        put(b, p)
        continue
      }
      const mate = i < 2 * couples ? residents[i ^ 1] : undefined
      b.shown = !inPicture(b) && !(mate && inPicture(mate))
      // On the near third of its round, leaning all the way, it needs the least height to clear the picture.
      if (b.shown) continue
      if (!entry || b.root.rotation.x < .9 * lean) { remaining = true; continue }
      let over = 1
      while (over <= entryHeight && inPicture(b, over)) over++
      if (over > entryHeight) { remaining = true; continue }
      entry.over = over
      b.shown = true
      put(b, p)
      remaining = true
    }
    if (!remaining) allEntered = true
  }
  function update(seconds: number) {
    if (disposed || !Number.isFinite(seconds)) return
    fields.settle()
    if (game.worldInView && sea !== settled) prepare()
    if (!bodies.done && game.worldInView) void bodies.sliced()
    const p = bodies.done ? plan() : undefined
    if (!p || !game.worldInView) introduce(!!p)
    const first = !Number.isFinite(frame.now)
    frame.dt = !first && !game.isPaused && seconds > frame.now ? seconds - frame.now : 0
    if (first || frame.dt > 0) {
      frame.now = seconds
      frame.t = dayNow()
      frame.people = worldPeople()
      frame.vehicles = worldVehicles()
      move(p)
    } else if (p !== placed) move(p)
    view.reach = faunaRange.value
    camera.getWorldPosition(eye)
    if (p && game.worldInView) enter(p)
    let anyShown = false
    if (p && view.reach > 0) {
      for (let i = 0; i < residents.length; i++) if (residents[i].shown) { anyShown = true; break }
    }
    group.visible = anyShown
    if (!group.visible) {
      if (!wasVisible) return
      wasVisible = false
      // A shield hangs in the scene, outside the hidden group.
      for (const b of residents) {
        b.root.visible = false
        fields.release(b.field)
      }
      batch.sync()
      return
    }
    wasVisible = true
    view.x = eye.x
    view.y = eye.y
    view.z = eye.z
    // Scale the measured 70 degree switches by projected pixels per metre.
    // Draw range can shorten the view, but must not bring a coarse mesh closer.
    const height = mobile ? 844 : 1080
    const { renderer } = game
    const domHeight = renderer?.domElement?.height || 0
    const pixels = domHeight || height
    const projY = camera.projectionMatrix.elements[5]
    const scale = pixels / height * projY * Math.tan(35 * Math.PI / 180)
    const high = domHeight / (renderer?.getPixelRatio?.() || 1) || height
    const sailFactor = high / 2 * projY
    const standReach = reach * view.reach
    for (let i = 0; i < residents.length; i++) {
      const b = residents[i]
      const { root, model, centre } = b
      if (!b.here || !b.shown) {
        root.visible = false
        fields.release(b.field)
        continue
      }
      const at = root.position
      if (b.yields && b.evade) {
        stepTinyFlyerEvade(b.evade, b.baseX, b.standingY, b.baseZ, frame.vehicles, frame.dt, size)
        at.x = nearestImage(b.baseX + b.evade.ox, eye.x, size)
        at.z = nearestImage(b.baseZ + b.evade.oz, eye.z, size)
      } else {
        at.x = nearestImage(b.baseX, eye.x, size)
        at.z = nearestImage(b.baseZ, eye.z, size)
      }
      const d = at.distanceTo(eye)
      const maxD = b.sails ? b.sails * sailFactor : standReach
      root.visible = d < maxD
      const level = d < model.near * scale ? 0 : d < model.mid * scale ? 1 : 2
      root.userData.level = level
      const evadeFlare = b.evade?.flare ?? 0
      if (root.visible && (b.posed !== frame.t || evadeFlare > 0.01)) {
        // Near and middle birds pose every frame (120 Hz); far LOD 2 silhouettes (> 45 m) pose at 30 Hz.
        if (level < 2 || evadeFlare > 0.01 || !Number.isFinite(b.posed) || Math.abs(frame.t - b.posed) >= 1 / 30) {
          b.pose(p!, frame.t, size, frame.people, evadeFlare)
          b.posed = frame.t
        }
      }
      // Keep the shared seats on the collider. Only the picture follows
      // the finer sand triangles, always from the pose even while paused.
      let sand = 0
      if (root.visible && root.userData.onLegs && ctx.drawnGround) {
        const camMoved2 = (eye.x - b.sandCamX) ** 2 + (eye.z - b.sandCamZ) ** 2
        if (b.sandX !== at.x || b.sandZ !== at.z || !(camMoved2 < 4)) {
          b.sand = ctx.drawnGround.heightAt(at.x, at.z) - sampler.heightAt(at.x, at.z)
          b.sandX = at.x; b.sandZ = at.z
          b.sandCamX = eye.x; b.sandCamZ = eye.z
        }
        sand = b.sand
      }
      at.y = b.standingY + sand + (b.evade?.oy ?? 0)
      if (!b.yields) {
        fields.sync(b.field, b.bounds, nearestImage(centre.x, eye.x, size), centre.y + sand,
          nearestImage(centre.z, eye.z, size), root.rotation.y, frame, !root.visible)
      } else {
        fields.release(b.field)
      }
    }
    batch.sync()
  }

  function dispose() {
    if (disposed) return
    disposed = true
    bodies.drop()
    stop()
    unregister()
    if (registered) game.remove(warmUp)
    for (const b of residents) fields.release(b.field)
    fields.dispose()
    batch.dispose()
    scene.remove(group)
    retire(group)
    palette.dispose()
  }
  function whereabouts(animal: string, t: number) {
    // Only a visit to them needs the beach before the covered warm-up
    // picks its centre. Flora reuses this map at the incoming waterline.
    if ((memberOf(animal, 'booby') !== undefined || memberOf(animal, 'frigatebird') !== undefined) && !game.worldInView && available()) {
      const target = worldLavaAltitude.value
      if (sea !== target) {
        tropicFloraAt(data, target)
        begin(target)
      }
      if (search) drain(advance(search, true))
      return shore && beside(shore, animal, size, t)
    }
    const p = plan()
    // Before the cover lifts, a link can choose a member whose body is still being made.
    if (!p) return
    if (game.worldInView) {
      const flyer = memberOf(animal, 'frigatebird'), dancer = memberOf(animal, 'booby')
      const slot = flyer !== undefined ? 2 * couples + 1 + flyer : dancer ?? 2 * couples
      if (!residents[slot]?.shown) return
    }
    return beside(p, animal, size, t)
  }
  /** After a brush stroke (#542). Where their own beach was shaped they look for another, and come to it unseen. */
  const stays: CastMember['stays'] = (after, _spared, untouched) => {
    now = { ...after, arrival: undefined }
    data = after.data
    if (search || (home && !keepsHome(now, BEACH, home, shore ? groundsOf(shore) : [], untouched))) {
      shore = home = search = undefined
      sea = NaN
    }
    return true
  }
  return { get roots() { return roots }, triangles: batch.triangles, plan, prepare, update, stays, dispose, whereabouts, round: () => shore }
}

export const TROPIC_SHORE_BIRDS = { id: 'tropic-shore-birds', matches: isTropicSea, create } as const
