/**
 * World arch (#993): what first-drive.mjs records when the driver is let go behind the picture
 * (`--drive-on`), in the driver's page and in those of the witnesses.
 *
 * Nothing here stops a page. A picture is a copy of the game's canvas made straight after a draw, and
 * it is only turned into a file once the drive is over. The vehicle is looked at after every physics step
 * and every draw, from inside the page.
 *
 * Times are the page's `performance.now`, the clock the crossing itself runs on. While the game's film
 * capture runs that is the film's clock.
 */

/** Runs in the page: `window.__archShots`, which takes pictures, says where a vehicle is and calls `after` behind every draw. */
export function installShots() {
  if (window.__archShots) return
  const { mira } = window, { game, terrain, worldArch } = mira, draw = game.drawPresentedWorld
  const net = window.miraNet ?? window.miraChat?.net
  const NO_SENSORS = 8, STANDS_ON = (0xffff << 16) | 0x0001, DOWN = { x: 0, y: -1, z: 0 }
  const shots = (window.__archShots = { pictures: [], wanted: [], after: [], error: null })
  const copy = picture => {
    picture.ready = createImageBitmap(game.renderer.domElement).then(bitmap => { picture.bitmap = bitmap }, error => { picture.error = String(error) })
    return picture
  }
  /** Only behind a draw: the canvas holds nothing outside it. */
  shots.take = (name, about = {}) => {
    const same = shots.pictures.filter(p => p.name === name || p.name.startsWith(`${name}+`)).length
    shots.pictures.push(copy({ name: same ? `${name}+${same}` : name, about }))
  }
  /** The same, in place of the last one of that name. */
  shots.keep = (name, about = {}) => {
    const at = shots.pictures.findIndex(p => p.name === name), old = shots.pictures[at]
    old?.ready.then(() => old.bitmap?.close())
    if (at >= 0) shots.pictures.splice(at, 1)
    shots.pictures.push(copy({ name, about }))
  }
  /** Of the marks in `list`, seconds, the last one passed: a slow frame may pass several. */
  shots.due = (list, ms) => {
    let last = null
    while (list.length && ms >= list[0] * 1000) last = list.shift()
    return last
  }
  /** This page's room clock against the computer's own, on which the room server runs too: behind it (negative) or ahead, ms. */
  shots.clockOff = () => (net?.clock ? net.clock.now() * 1000 - Date.now() : null)
  shots.nameOf = collider => {
    const is = other => other?.handle === collider.handle
    if (worldArch.colliders.some(is)) return 'the arch'
    if (terrain.colliders?.some(is)) return 'the ground'
    if (terrain.unseen?.stops.some(stop => is(stop.hill))) return 'a stopped cave mouth'
    for (const trunk of terrain.trees?.capsules.values() ?? []) if (is(trunk.collider) || is(trunk.foot)) return 'a tree'
    if (terrain.spaceBases?.entries.some(base => is(base.collider))) return 'a space base'
    if (terrain.ice?.some(is)) return 'the ice'
    return collider.parent() ? 'something that moves' : 'other scenery'
  }
  /** The liquid a vehicle at `at` has its wheels in, 'lava' or 'water', and how far over them it stands. Null out of it, and on ice. */
  shots.liquid = (at, vehicle) => {
    const kind = terrain.liquidKindAt?.(at.x, at.z) ?? null, deep = kind ? terrain.liquidHeightAt(at.x, at.z) - (at.y - vehicle.restHeight()) : 0
    return deep > 0.05 ? { kind, deep } : null
  }
  /** Where a vehicle is drawn: by the arch's own axes, and how high over what it stands on. */
  shots.look = vehicle => {
    const at = vehicle.object.position, v = vehicle.body.linvel(), size = terrain.wrapSize ?? 0
    const seen = { x: at.x, y: at.y, z: at.z, speed: Math.hypot(v.x, v.y, v.z), vy: v.y, front: null, side: null, over: null, on: null, buried: terrain.heightAt(at.x, at.z) - at.y, liquid: shots.liquid(at, vehicle) }
    const site = worldArch.standing
    if (site) {
      const { p, n } = site.pose, near = d => (size > 0 ? d - Math.round(d / size) * size : d), x = near(at.x - p[0]), z = near(at.z - p[2])
      seen.front = x * n[0] + z * n[2]
      seen.side = x * n[2] - z * n[0]
      seen.rise = at.y - p[1]
      // How fast each of the first two grows.
      seen.toward = v.x * n[0] + v.z * n[2]
      seen.aside = v.x * n[2] - v.z * n[0]
    }
    const hit = game.world.castRay({ origin: { x: at.x, y: at.y, z: at.z }, dir: DOWN }, 60, true, NO_SENSORS, STANDS_ON, undefined, vehicle.body)
    if (hit) { seen.over = hit.timeOfImpact - vehicle.restHeight(); seen.on = shots.nameOf(hit.collider) }
    return seen
  }
  /** All that a drive starts from: where the vehicle's body is and how it moves. */
  shots.stand = vehicle => {
    const list = v => [v.x, v.y, v.z, ...('w' in v ? [v.w] : [])], { body } = vehicle
    return { at: list(body.translation()), turn: list(body.rotation()), going: list(body.linvel()), spin: list(body.angvel()) }
  }
  /**
   * The camera against a vehicle: degrees round it from straight behind, degrees up, metres away. `arm`
   * is the share of its full arm in use and `rock` what its look-ahead for rock leaves of that.
   */
  shots.lens = vehicle => {
    const ahead = r => [-2 * (r.x * r.z + r.w * r.y), -2 * (r.y * r.z - r.w * r.x), -(1 - 2 * (r.x * r.x + r.y * r.y))]
    const lens = ahead(game.camera.quaternion), nose = ahead(vehicle.object.quaternion), deg = 180 / Math.PI
    const turn = Math.atan2(-lens[0], -lens[2]) - Math.atan2(-nose[0], -nose[2])
    return { round: Math.atan2(Math.sin(turn), Math.cos(turn)) * deg, up: Math.asin(Math.max(-1, Math.min(1, lens[1]))) * deg, away: game.camera.position.distanceTo(vehicle.object.position), arm: mira.camera.arm, rock: mira.camera.rockTrace?.[0] ?? null }
  }
  let sun = null
  /** The sun or moon on a vehicle, as it comes to the screen: how much of it, degrees round from its nose and degrees up. And the exposure. */
  shots.lit = vehicle => {
    if (!sun?.parent) { sun = null; game.scene.traverse(o => { if (!sun && o.isDirectionalLight && o.castShadow) sun = o }) }
    const live = window.__miraTerminator, exposure = game.renderer.toneMappingExposure
    if (!sun || !live?.camLight) return null
    const [r, g, b] = live.on ? live.camLight : sun.color.toArray(), { x, y, z } = sun.position, q = vehicle.object.quaternion, deg = 180 / Math.PI
    const turn = Math.atan2(x, z) - Math.atan2(-2 * (q.x * q.z + q.w * q.y), -(1 - 2 * (q.x * q.x + q.y * q.y)))
    return { much: (0.2126 * r + 0.7152 * g + 0.0722 * b) * exposure, round: Math.atan2(Math.sin(turn), Math.cos(turn)) * deg, up: Math.asin(y / (Math.hypot(x, y, z) || 1)) * deg, exposure }
  }
  game.drawPresentedWorld = function (...args) {
    const drawn = draw.apply(this, args)
    for (const name of shots.wanted.splice(0)) shots.take(name, { at: performance.now(), ...shots.look(mira.player) })
    for (const run of shots.after) try { run() } catch (error) { shots.error ??= String(error?.stack ?? error) }
    return drawn
  }
}

/**
 * Runs in the driver's page: `window.__archOn`, the whole crossing as the driver has it. From the
 * plane on it also drives (`window.__archTick`): a driver keeps their foot down while they are held.
 * `look`: `{ at, round, up }`, a driver who turns the view that many degrees aside, `at` metres before the plane.
 */
export function recordCrossing({ approach, on, dissolve, look = null }) {
  const { mira } = window, { game, terrain, worldArch, archTransit: transit } = mira, shots = window.__archShots
  const car = mira.player, body = car.body
  /** What the picture shows, or stands in for something it shows: all that may be solid while it is up. */
  const PICTURED = ['the arch', 'the ground', 'a stopped cave mouth', 'a tree', 'a space base', 'the ice']
  /**
   * `WATCH`: how long a driver is still watched with the world on show, however they came to it, in seconds of physics. A page
   * that stalls takes few steps in much time on the clock, and nothing falls between them.
   */
  const TOUCH = 0.01, DYNAMIC = 0, WATCH = 2.5
  const r = (window.__archOn = {
    phase: 'in', crossedAt: null, leftAt: null, shownAt: null, endedAt: null, done: false, driving: true, wallFrom: performance.timeOrigin,
    clockIn: null, clockOut: null, speedIn: null, speedOut: null, path: 0, steps: 0, waits: {}, openIce: false, events: [], samples: [], look,
    // Seconds of physics that moved the vehicle, none of them in the hold; and from the world on show on, how much of it was watched.
    driven: 0, watched: null,
  })
  const note = (kind, what, detail = '') => {
    const known = r.events.find(e => e.kind === kind && e.what === what)
    if (known) known.times++
    else if (r.events.length < 60) r.events.push({ kind, what, detail, times: 1, at: performance.now(), phase: r.phase })
  }

  // Everything that puts the vehicle somewhere from the plane on, let go or held to the end, and all but the crossing
  // itself while it is held. Going over the world's seam is no move on screen.
  let last = null
  const put = body.setTranslation
  body.setTranslation = function (...args) {
    if (transit.arriving || r.crossedAt !== null) {
      const from = body.translation(), to = args[0]
      const by = String(new Error().stack).split('\n').slice(2, 6).map(line => line.trim().replace(/^at /, '').replace(/\s*\(.*$/, '')).join(' < ')
      const seam = by.includes('shiftBy'), crossing = transit.arriving && by.includes('carryThrough')
      if (!crossing) note(seam ? 'seam' : 'moved', by, `${Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z).toFixed(2)} m`)
      if (!transit.arriving) last = null
    }
    return put.apply(this, args)
  }

  /** What the vehicle's own colliders touch now. A triangle mesh reports no solver contacts, so the points themselves are counted. */
  const touching = () => {
    const found = []
    for (let i = 0; i < body.numColliders(); i++) {
      const own = body.collider(i)
      game.world.contactPairsWith(own, other => {
        let real = false
        game.world.contactPair(own, other, points => { for (let k = 0; k < points.numContacts(); k++) if (points.contactDist(k) < TOUCH) real = true })
        if (real) { const at = other.translation(); found.push({ name: shots.nameOf(other), where: `shape ${other.shapeType()} at ${at.x.toFixed(1)}, ${at.y.toFixed(1)}, ${at.z.toFixed(1)}` }) }
      })
    }
    return found
  }

  const recent = []
  let slow = 0, quietUntil = 0
  /** `released`: the vehicle was let go in this very step, so physics has not moved it yet. */
  const step = (dt, released) => {
    const t = body.translation(), v = body.linvel(), speed = Math.hypot(v.x, v.y, v.z), flat = Math.hypot(v.x, v.z), was = last
    last = { x: t.x, y: t.y, z: t.z, ground: terrain.version }
    if (transit.arriving) { recent.length = 0; return }
    if (r.crossedAt === null) { r.speedIn = speed; return }
    // Off again, behind the picture or with the world on show. The first draw may have come before this first step.
    r.speedOut ??= speed
    r.steps++
    if (body.bodyType() !== DYNAMIC) note('held again', 'its body does not move by physics', `body type ${body.bodyType()}`)
    // From one world's ground to the next is the crossing itself.
    if (was && was.ground === last.ground && !released) {
      const off = Math.hypot(t.x - was.x - v.x * dt, t.y - was.y - v.y * dt, t.z - was.z - v.z * dt)
      if (off > 0.75) note('jumped', 'farther in one physics step than its speed takes it', `${off.toFixed(2)} m`)
      if (transit.drivingOn) r.path += Math.hypot(t.x - was.x, t.z - was.z)
    }
    const touched = touching(), liquid = shots.liquid(t, car), into = liquid && `the ${liquid.kind}`
    for (const { name, where } of touched) if (transit.drivingOn && !PICTURED.includes(name)) note('unseen', name, where)
    if (liquid && !r.events.some(e => e.kind === 'liquid' && e.what === into)) shots.wanted.push(`in-${liquid.kind}`)
    if (liquid) note('liquid', into)
    recent.push({ flat, touched: liquid ? [...touched, { name: into }] : touched })
    if (recent.length > 6) recent.shift()
    const before = recent[0].flat, now = performance.now()
    if (before - flat > 5 && flat < before * 0.6 && now > quietUntil) {
      quietUntil = now + 1000
      note('stopped', [...new Set(recent.flatMap(s => s.touched.map(w => w.name)))].join(' and ') || 'nothing', `from ${before.toFixed(1)} to ${flat.toFixed(1)} m/s in a tenth of a second`)
      shots.wanted.push('stopped')
    }
    slow = flat < 0.5 && game.input.external.y > 0.2 ? slow + 1 : 0
    if (slow === 75) { note(liquid ? 'held by liquid' : 'stuck', 'it did not move under throttle for a second and a half', [...touched.map(w => w.name), ...(liquid ? [`${liquid.deep.toFixed(1)} m deep in ${into}`] : [])].join(' and ') || 'touching nothing'); shots.wanted.push('stuck') }
  }
  const post = transit.postPhysics
  transit.postPhysics = function (...args) {
    const dt = typeof args[0] === 'number' ? args[0] : 0.02, held = transit.arriving, out = post.apply(this, args)
    // The step that lets it go did not move it; the one that brought it to the plane did.
    if (!held) r.driven += dt
    try { step(dt, held && !transit.arriving) } catch (error) { shots.error ??= String(error?.stack ?? error) }
    return out
  }

  /**
   * What `archTransit` waits for before it lets a driver go, as it asks for it. On a frozen sea with open water the ground
   * never counts as the one in the picture (`worldArchAsOffered`): there the driver is held until the world is shown.
   */
  const swapped = () => worldArch.awaitingGround === false
  const waits = {
    'the new ground': swapped,
    'the far deck': () => swapped() && worldArch.colliders.length > 0 && worldArch.colliders.every(c => c.isValid() && c.isEnabled()),
    "the picture's plants": () => swapped() && terrain.unseen?.known === true,
    'the picture': () => swapped() && worldArch.view?.canDriveOn === true,
    'that the ground is the one in the picture': () => swapped() && transit.hooks.asPictured?.() === true,
    'the room': () => transit.hooks.roomReady() === true,
  }

  shots.after.push(() => {
    if (r.done) return
    const at = performance.now(), held = transit.arriving, onward = transit.drivingOn
    if (mira.player !== car) note('moved', 'it is another vehicle now')
    if (r.phase === 'held' && swapped()) r.openIce = Boolean(terrain.leads?.tops)
    if (r.phase === 'held') for (const [name, come] of Object.entries(waits)) r.waits[name] = come() ? r.waits[name] ?? at : null
    if (r.phase === 'in' && held) { r.phase = 'held'; r.crossedAt = at; r.clockIn = shots.clockOff() }
    else if (r.phase === 'held' && onward) { r.phase = 'on'; r.leftAt = at; r.clockOut = shots.clockOff(); r.stood = shots.stand(car) }
    else if (r.phase === 'held' && !held) { r.phase = 'over'; r.endedAt = at }
    else if (r.phase === 'on' && !onward) { r.phase = 'shown'; r.shownAt = at }
    if (['on', 'shown', 'over'].includes(r.phase) && held) note('held again', 'another crossing began')
    const sample = { at, phase: r.phase, driven: r.driven, ...shots.look(mira.player), ...shots.lens(mira.player), lit: shots.lit(mira.player) }
    if (r.samples.length < 6000) r.samples.push(sample)

    if (r.phase === 'in') {
      if (look && sample.front <= look.at) {
        const perPixel = mira.params.get('camera.sensitivity').value * 0.1
        mira.camera.look(-look.round / perPixel, -look.up / perPixel)
        look = null
      }
      while (approach.length > 1 && sample.front <= approach[1]) approach.shift()
      if (approach.length && sample.front <= approach[0]) shots.take(`approach-${String(approach.shift()).padStart(2, '0')}`, sample)
      if (Math.abs(sample.front) < 4) shots.keep('plane-before', sample)
    } else if (r.crossedAt === at) shots.take('plane-after', sample)
    if (['on', 'shown', 'over'].includes(r.phase) && sample.over === null) note('fell', 'there is no ground within 60 m under it')
    if (r.phase === 'on' || r.phase === 'over') {
      if (sample.over > 8 && !sample.liquid) note('fell', 'it is high over the ground', `${sample.over.toFixed(1)} m, over ${sample.on}`)
    }
    if (['on', 'shown', 'over'].includes(r.phase)) {
      // On a frozen sea the ground is the ice (`heightAt`), so this is a vehicle that went through it too.
      if (sample.buried > 0.5) note('fell', r.phase === 'on' ? 'it is under the ground the picture shows' : 'it is under the ground or the ice', `${sample.buried.toFixed(1)} m`)
    }
    if (r.phase === 'on') {
      const mark = shots.due(on, at - r.leftAt)
      if (mark !== null) {
        shots.take(`on-${mark.toFixed(Number.isInteger(Math.round(mark * 100) / 10) ? 1 : 2)}s`, sample)
        // Longer behind the picture than that: one every two seconds.
        if (!on.length) on.push(mark + 2)
      }
    } else if (r.phase === 'shown') {
      const mark = shots.due(dissolve, at - r.shownAt)
      if (mark !== null) shots.take(`dissolve-${mark.toFixed(2)}s`, sample)
    }
    if (r.driving && r.phase !== 'in') window.__archTick('away')
    if (r.phase === 'shown' || r.phase === 'over') {
      r.watched ??= { from: r.driven, at, wanted: WATCH }
      r.watched.physics = r.driven - r.watched.from
      r.watched.clock = at - r.watched.at
      r.done = r.watched.physics >= WATCH - 1e-6
    }
  })
}

/**
 * Runs in the driver's page once the real world is on show: the first of the drive behind the picture made again over the real
 * deck, for a still of it from the place of the picture `like`. The test puts the vehicle back where it was let go, with the
 * speed it had, and its camera with it, and drives as before; `name` is taken as far past the plane as `like` was.
 * What went wrong, or null.
 */
export async function driveOffAgain({ like, name, limit }) {
  const { mira } = window, { game, worldArch } = mira, shots = window.__archShots, car = mira.player, lens = game.camera
  const from = window.__archOn.stood, there = shots.pictures.find(p => p.name === like)?.about
  if (!from || !there) return `there is no ${like} to take again`
  const site = worldArch.standing
  if (!site) return 'the arch it came out of is gone'
  const Matrix = lens.matrixWorld.constructor, Vector = lens.position.constructor, Turn = lens.quaternion.constructor
  const pose = ({ at, turn }) => new Matrix().compose(new Vector(...at), new Turn(...turn).normalize(), new Vector(1, 1, 1))
  const turn = pose(from).multiply(pose(shots.stand(car)).invert())
  car.carryThrough(turn)
  const [x, y, z] = from.going, [a, b, c] = from.spin, { p, n } = site.pose, side = Math.sign(there.front) || -1
  car.body.setLinvel({ x, y, z }, true)
  car.body.setAngvel({ x: a, y: b, z: c }, true)
  mira.camera.carry(turn, { p, n: n.map(v => v * side) })
  game.invalidatePostHistory()
  return new Promise(resolve => {
    const by = performance.now() + limit
    const over = why => { game.input.external.y = 0; shots.after.splice(shots.after.indexOf(run), 1); resolve(why) }
    const run = () => {
      const sample = { at: performance.now(), ...shots.look(car), ...shots.lens(car) }
      if (Math.abs(sample.front) >= Math.abs(there.front)) { shots.take(name, sample); over(null); return }
      if (sample.at > by) { over(`it came ${Math.abs(sample.front).toFixed(1)} m past the plane in ${limit / 1000} s, and ${like} was ${Math.abs(there.front).toFixed(1)} m past it`); return }
      window.__archTick('away')
    }
    shots.after.push(run)
  })
}

/**
 * Runs in the page: the first solid thing in the way of a vehicle that drives from `front` metres in front of the arch
 * to its ramp, on the centre line and `half` metres to either side of it, or null. Trees and rocks are solid only near
 * a vehicle, so the ground is asked for what it knows to stand there (as the bots ask it), not the physics.
 */
export function inTheWay({ front, half }) {
  const { terrain } = window.mira, { p, n } = terrain.worldArchSite().pose, size = terrain.wrapSize ?? 0, RAMP = 12
  const near = d => (size > 0 ? d - Math.round(d / size) * size : d)
  const built = (terrain.staticObstacles?.() ?? []).filter(o => !o.airOnly)
  for (let at = front; at > RAMP; at--) {
    const x = p[0] + n[0] * at, z = p[2] + n[2] * at
    let found = null
    const meet = (ox, oz, radius) => { found ??= { front: near(ox - p[0]) * n[0] + near(oz - p[2]) * n[2], side: near(ox - p[0]) * n[2] - near(oz - p[2]) * n[0], radius } }
    terrain.forEachSolidObstacleNear?.(x, z, half, meet)
    for (const o of built) if (Math.hypot(near(o.x - x), near(o.z - z)) < half + o.radius) meet(o.x, o.z, o.radius)
    if (found) return found
  }
  return null
}

/** Runs in the page of a witness on the near side: pictures at `marks`, seconds after player `id`'s vehicle is gone. */
export function watchLeave({ id, marks }) {
  const shots = window.__archShots, net = window.miraNet ?? window.miraChat?.net
  const r = (window.__archLeave = { last: null, goneAt: null, done: false })
  shots.after.push(() => {
    if (r.done) return
    const at = performance.now(), wall = performance.timeOrigin + at, remote = net.remotes.get(id)
    if (remote) {
      r.last = { wall, ...shots.look(remote.vehicle) }
      if (Math.abs(r.last.front) < 6) shots.keep('near-before', r.last)
      return
    }
    if (!r.last) return
    r.goneAt ??= wall
    const mark = shots.due(marks, wall - r.goneAt)
    if (mark !== null) shots.take(`near-${mark.toFixed(1)}s`, { after: wall - r.goneAt })
    r.done = marks.length === 0
  })
}

/** Runs in the page of a witness by the far arch: the first `frames` draws that have another player's vehicle in them. */
export function watchArrive({ frames }) {
  // shared/protocol.ts BOT_ID_BASE: from here up a player is a bot.
  const BOTS = 0xff00
  const shots = window.__archShots, net = window.miraNet ?? window.miraChat?.net
  const r = (window.__archArrive = { listedAt: null, sights: [], done: false })
  shots.after.push(() => {
    if (r.done) return
    for (const [id, { vehicle }] of net.remotes) {
      if (id >= BOTS) continue
      const wall = performance.timeOrigin + performance.now()
      r.listedAt ??= wall
      if (net.arrivals?.isWaiting(id) || !vehicle.object.parent || !vehicle.object.visible) return
      const sight = { wall, clock: shots.clockOff(), ...shots.look(vehicle) }
      r.sights.push(sight)
      shots.take(`far-${String(r.sights.length).padStart(2, '0')}`, sight)
      r.done = r.sights.length >= frames
      return
    }
  })
}

/**
 * Runs in the page: stand the sun still at the first of `hours` that has it between `up[0]` and `up[1]` degrees high
 * at the arch: this world's own (`far` false; the room's host sets it for everybody), or that of the world in the
 * opening, which a driver who crosses then brings with them. The hour, and how high the sun is.
 */
export async function standSun({ far, hours, up, limit }) {
  const { params, worldArch: arch } = window.mira, frame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
  const height = () => { const y = far ? arch.view?.uSun?.value?.y : window.__miraTerminator?.sun?.[1]; return typeof y === 'number' ? Math.asin(Math.max(-1, Math.min(1, y))) * 180 / Math.PI : null }
  // The far sky, light and haze follow a new sun together, some frames after it. This world's follows its clock.
  const shown = was => {
    const { view } = arch, sun = view?.sun, lit = view?.uSun?.value
    return !!sun && !!lit && sun !== was && !view.daySteps && !view.day && (sun[0] * lit.x + sun[1] * lit.y + sun[2] * lit.z) / Math.hypot(...sun) > 1 - 1e-6
  }
  const stand = async hour => {
    const by = performance.now() + limit
    if (far) {
      const was = arch.view?.sun
      arch.options.hour = () => hour; arch.light.sun = null; arch.light.next = 0
      while (!shown(was) && performance.now() < by) await frame()
      return shown(was) ? height() : null
    }
    params.set('sun.dayLength', 0); params.set('sun.timeOfDay', hour)
    for (let still = 0, last = null; still < 3 && performance.now() < by;) { await frame(); const now = height(); still = now !== null && last !== null && Math.abs(now - last) < 0.01 ? still + 1 : 0; last = now }
    return height()
  }
  let best = null
  for (const hour of hours) {
    const high = await stand(hour)
    if (high === null) return best
    const off = Math.max(up[0] - high, high - up[1], 0)
    if (!best || off < best.off) best = { hour, high, off }
    if (off === 0) return best
  }
  best.high = await stand(best.hour)
  return best
}

/** Runs in the page: one of its pictures as a PNG, and how light it is: the darkest, the mean and the lightest of 640 places, 0 to 255. */
export async function readPicture(index) {
  const { name, about, ready } = window.__archShots.pictures[index]
  await ready
  const { bitmap, error } = window.__archShots.pictures[index]
  if (!bitmap) return { name, about, error: error ?? 'no picture' }
  const small = new OffscreenCanvas(32, 20).getContext('2d', { willReadFrequently: true })
  small.drawImage(bitmap, 0, 0, 32, 20)
  const { data } = small.getImageData(0, 0, 32, 20), light = Array.from({ length: 640 }, (_, i) => data[i * 4] * 0.2126 + data[i * 4 + 1] * 0.7152 + data[i * 4 + 2] * 0.0722)
  const whole = new OffscreenCanvas(bitmap.width, bitmap.height)
  whole.getContext('2d').drawImage(bitmap, 0, 0)
  bitmap.close()
  const bytes = new Uint8Array(await (await whole.convertToBlob({ type: 'image/png' })).arrayBuffer())
  let text = ''
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return { name, about, png: btoa(text), light: [Math.min(...light), light.reduce((a, b) => a + b, 0) / 640, Math.max(...light)] }
}

/** Runs in the page: how long each animation frame between two moments took, on the page's real clock. */
export function frameLengths({ from, to }) {
  const { frames } = window.__archProbe
  return frames.flatMap((t, i) => (i > 0 && frames[i - 1] >= from && t <= to ? [{ at: frames[i - 1] - from, ms: t - frames[i - 1] }] : []))
}

/** Runs in the page: the same frames, with the pictures this tool took in each and the pipelines asked for in it. */
export function approachFrames({ from, to }) {
  const { frames, pipelines } = window.__archProbe, pictures = window.__archShots?.pictures ?? []
  const name = label => label.replace(/^renderPipeline_/, '').replace(/[_\s]?\d+$/, '') || '(no name)'
  return frames.flatMap((t, i) => {
    const began = frames[i - 1], inside = at => at >= began && at < t
    if (!(i > 0 && began >= from && t <= to)) return []
    return [{ before: to - began, ms: t - began, pictures: pictures.filter(p => inside(p.about?.at)).length, asked: pipelines.filter(p => inside(p.at)).map(p => name(p.label)) }]
  })
}

/** What was made ready on the way must not cost the driver a frame there: the longest of the last seconds before the plane. */
export function describeApproach(frames, length) {
  const name = `APPROACH the last ${(length / 1000).toFixed(0)} s before the plane`
  if (!frames.length) return `${name}: no frame seen`
  const told = f => `${ms(f.ms)}, ${(f.before / 1000).toFixed(1)} s before it${f.pictures ? ' (this tool took a picture in it)' : ''}${f.asked.length ? ` (asked for ${[...new Set(f.asked)].slice(0, 6).join(', ')})` : ''}`
  const worst = [...frames].sort((a, b) => b.ms - a.ms), asked = frames.reduce((n, f) => n + f.asked.length, 0)
  return `${name}: longest frame ${worst.slice(0, 3).map(told).join('; then ')}; over 50 ms ${frames.filter(f => f.ms > 50).length} of ${frames.length}, over 34 ms ${frames.filter(f => f.ms > 34).length}; ${asked} pipelines asked for`
}

const ms = v => `${Math.round(v)} ms`
const metres = v => (typeof v === 'number' ? `${v.toFixed(1)} m` : 'unknown')
const speed = v => (typeof v === 'number' ? `${v.toFixed(1)} m/s` : 'unknown')
const places = { moved: 'PUT SOMEWHERE ELSE', jumped: 'JUMPED', 'held again': 'HELD AGAIN', fell: 'FELL', unseen: 'MET WHAT THE PICTURE DOES NOT SHOW', stuck: 'STUCK', stopped: 'STOPPED DEAD', liquid: 'WENT INTO', 'held by liquid': 'HELD BY THE LIQUID', seam: 'went over the seam of the world' }

/** One frame's line: when it is, where the vehicle was in it and how high over what it stood on. */
export function describeFrame({ name, about, light, error }, leftAt) {
  if (error) return `FRAME ${name}: NOT SAVED, ${error}`
  const lit = `light ${light.map(v => v.toFixed(0)).join('/')}`
  if (about.after !== undefined) return `FRAME ${name}: ${ms(about.after)} after it was gone, ${lit}`
  const when = typeof about.at === 'number' && leftAt !== null ? `${about.at < leftAt ? `${ms(leftAt - about.at)} before` : `${ms(about.at - leftAt)} after`} it was let go, ` : ''
  const stood = `${about.over === null ? 'NO GROUND UNDER IT' : `${about.over.toFixed(2)} m over ${about.on}`}${about.liquid ? `, ${about.liquid.deep.toFixed(1)} m deep in the ${about.liquid.kind}` : ''}`
  return `FRAME ${name}: ${when}${metres(Math.abs(about.front))} ${about.front < 0 ? 'past' : 'in front of'} the plane, ${stood}, ${speed(about.speed)}, up and down ${speed(about.vy)}${about.round === undefined ? '' : `, ${lensOf(about)}`}, ${lit}`
}
const lensOf = s => `the camera ${s.round.toFixed(1)} degrees round and ${s.up.toFixed(1)} up, ${s.away.toFixed(1)} m off`

/** When the driver had the vehicle again: let go behind the picture, or held until the world was shown. */
const freedAt = r => r.leftAt ?? r.endedAt

/**
 * The camera against its car through the crossing. It may not move on it from the last frame before the plane to
 * the first with the driver let go, however long the hold was; more than a frame's own easing is a fault.
 */
function cameraVerdict(r) {
  const lines = [], failures = [], before = r.samples.filter(s => s.phase === 'in'), freed = freedAt(r), free = r.samples.filter(s => s.at >= freed)
  const plane = before.at(-1), first = free[0], span = (list, key) => `${Math.min(...list.map(s => s[key])).toFixed(2)} to ${Math.max(...list.map(s => s[key])).toFixed(2)}`
  if (!plane || !first) return { lines, failures: ['the camera was not seen on both sides of the crossing'] }
  const run = before.filter(s => plane.at - s.at <= 500), out = free.filter(s => s.at - freed <= 1000), last = out.at(-1)
  lines.push(`ON camera at the plane: ${lensOf(plane)}; let go: ${lensOf(first)}; ${ms(last.at - freed)} later: ${lensOf(last)}`)
  for (const [when, list] of [['the half second before the plane', run], ['the first second after it was let go', out]]) {
    lines.push(`ON camera arm in ${when}: ${span(list, 'away')} m, ${span(list, 'arm')} of its full length${list.every(s => s.rock !== null) ? `, the look-ahead for rock leaving ${span(list, 'rock')}` : ''}`)
  }
  const turned = Math.abs(((first.round - plane.round + 540) % 360) - 180), tilted = Math.abs(first.up - plane.up), moved = Math.abs(first.away - plane.away)
  if (turned > 5 || tilted > 5 || moved > 1) failures.push(`the camera is not where it was on the car: ${turned.toFixed(1)} degrees round it, ${tilted.toFixed(1)} up and ${moved.toFixed(1)} m along between the plane and being let go`)
  if (r.look && Math.abs(plane.round) < Math.abs(r.look.round) / 2) failures.push(`the view was to be turned ${r.look.round} degrees aside at the plane and is ${plane.round.toFixed(1)}`)
  return { lines, failures }
}

/** What a place may be off once the road in between is taken away, metres, and one physics step, seconds: a drawn place is up to one step old. */
const PLACE = 0.25, STEP = 0.02
/** A place by the arch's own axes, how fast each grows, and what it is called. The first is the one a crossing is driven along. */
const AXES = [['front', 'toward', 'along the way through'], ['side', 'aside', 'to the side'], ['rise', 'vy', 'up']]

/**
 * Whether a vehicle came out where it went in: the last place seen before the plane against the first once it was let go, both by their own
 * arch (`shots.look`). A crossing carries the place as it is (`applyCarry`), so between the two lies only what the vehicle drove:
 * its speed, for the seconds of physics it had, between `least` and `most` of them where the count is not known. Of those the time
 * is taken that fits best along the way through, one for all three, and what then is left may be PLACE each way.
 * The seven crossings on record from 24 and 25 December 2026 strayed 4 cm at most to the side, with no road taken away.
 */
export function placeVerdict(before, after, least, most = least) {
  if (![before, after].every(s => s && AXES.every(([at, by]) => Number.isFinite(s[at]) && Number.isFinite(s[by]))) || !(least >= 0 && most >= least)) {
    return { line: 'place by the arch: NOT SEEN on both sides of the crossing', failures: ['the place of the vehicle was not seen on both sides of the crossing'] }
  }
  const told = s => `${Math.abs(s.front).toFixed(2)} m ${s.front < 0 ? 'past' : 'in front of'} the plane, ${s.side.toFixed(2)} m to the side, ${s.rise.toFixed(2)} m up`
  const went = AXES.map(([at]) => after[at] - before[at]), rate = AXES.map(([, by]) => (before[by] + after[by]) / 2)
  const took = Math.min(most + STEP, Math.max(least - STEP, rate[0] ? went[0] / rate[0] : least))
  const off = AXES.map(([, , way], i) => ({ way, by: went[i] - rate[i] * took })), say = o => `${o.by.toFixed(2)} m ${o.way}`, bad = off.filter(o => !(Math.abs(o.by) <= PLACE))
  return {
    line: `place by the arch: at the plane ${told(before)}; let go ${told(after)}; between them ${most === least ? least.toFixed(2) : `${least.toFixed(2)} to ${most.toFixed(2)}`} s of physics, one step more or less for the drawing; with that road taken away it is off by ${off.map(say).join(', ')}, and ${PLACE} m may be left`,
    failures: bad.length ? [`the vehicle did not come out where it went in: off by ${bad.map(say).join(' and ')}, and ${PLACE} m may be left`] : [],
  }
}

/** The light on the car, from half a second before the plane to a second after it was let go. For the eye to judge with the stills: none of it is a failure. */
function lightLines(r) {
  const freed = freedAt(r), seen = r.samples.filter(s => s.lit), before = seen.filter(s => s.phase === 'in').at(-1), out = seen.filter(s => s.at >= freed)
  if (!before || !out.length) return ['ON light on the car: not seen on both sides of the crossing']
  const told = ({ lit }) => `${lit.much.toFixed(3)} from ${lit.round.toFixed(0)} degrees round and ${lit.up.toFixed(0)} up, exposure ${lit.exposure.toFixed(3)}`
  const later = out.filter(s => s.at - freed <= 1000).at(-1), run = seen.filter(s => s.at >= before.at - 500 && s.at <= later.at)
  const way = l => { const a = l.round * Math.PI / 180, u = l.up * Math.PI / 180; return [Math.sin(a) * Math.cos(u), Math.sin(u), Math.cos(a) * Math.cos(u)] }
  const steps = run.slice(1).map((s, i) => {
    const a = run[i].lit, b = s.lit, [p, q] = [way(a), way(b)]
    return { at: s.at, by: Math.abs(b.much - a.much), turned: Math.acos(Math.max(-1, Math.min(1, p[0] * q[0] + p[1] * q[1] + p[2] * q[2]))) * 180 / Math.PI }
  })
  const when = at => (at < freed ? `${ms(freed - at)} before it was let go` : `${ms(at - freed)} after`), most = key => steps.reduce((a, b) => (b[key] > a[key] ? b : a), steps[0])
  const whole = Math.abs(later.lit.much - before.lit.much), much = most('by'), turned = most('turned')
  return [
    `ON light on the car at the plane: ${told(before)}; let go: ${told(out[0])}; ${ms(later.at - freed)} later: ${told(later)}`,
    `ON light on the car, the most between two draws: ${much.by.toFixed(3)} of ${whole.toFixed(3)} in all, ${when(much.at)}; turned ${turned.turned.toFixed(1)} degrees, ${when(turned.at)}`,
  ]
}

/**
 * The road a vehicle covered in a stretch of samples, beside what its own speed makes of the same time. Physics gives at most
 * 100 ms of road a frame, so behind longer frames a vehicle crawls while its speed reads the same: neither number says it alone.
 * With `frames` every sample is a frame, and the part up to the last one over 50 ms is told as well.
 */
export function roadLine(list, when, { frames = false } = {}) {
  const seen = list.filter(s => typeof s.front === 'number' && typeof s.side === 'number')
  if (seen.length < 2) return `ROAD ${when}: the vehicle was not seen`
  const over = to => seen.slice(1, to + 1).reduce((sum, s, i) => ({
    road: sum.road + Math.hypot(s.front - seen[i].front, s.side - seen[i].side, s.y - seen[i].y),
    own: sum.own + (s.speed + seen[i].speed) / 2 * (s.at - seen[i].at) / 1000, took: s.at - seen[0].at,
  }), { road: 0, own: 0, took: 0 })
  const told = ({ road, own, took }) => `${metres(road)} in ${ms(took)}, where its own speed makes ${metres(own)}: ${Math.round(road / own * 100)}%, ${speed(road / took * 1000)} on the screen`
  const last = frames ? seen.reduce((at, s, i) => (i > 0 && s.at - seen[i - 1].at > 50 ? i : at), 0) : 0
  return `ROAD ${when}: ${told(over(seen.length - 1))}${last ? `; of it to the end of the last frame over 50 ms ${told(over(last))}` : ''}`
}

/** What the drive came to: the lines to print, and what makes it a failure. `during` and `after` are frame lengths, null in a film. */
export function driveOnVerdict({ record: r, hold, during, after }) {
  const lines = [], failures = [], since = at => ms(at - hold.startedAt)
  const waits = Object.entries(r.waits).sort((a, b) => (b[1] ?? Infinity) - (a[1] ?? Infinity)).map(([name, at]) => `${name} ${at === null ? 'NEVER' : `at ${since(at)}`}`).join(', ')
  const held = r.leftAt === null, freed = freedAt(r)
  if (held && (!r.openIce || freed === null)) {
    failures.push(`the driver was not let go behind the picture: held ${ms(hold.released)} (${hold.how}); waited for: ${waits}`)
    return { lines, failures }
  }
  // The held crossing is judged by the same rules: the speed, the camera and nothing but physics.
  if (held) {
    lines.push(`ON nobody is let go early here: the sea is frozen and has open water, and the picture shows it as whole ice. Held ${ms(hold.released)}, until the world was shown; of what an early release waits for: ${waits}`)
    if (hold.how !== 'arch') failures.push(hold.how === 'limit' ? `the world was not ready to be shown within the limit: held ${ms(hold.released)}` : `the driver came out at the ${hold.how} and not at the arch`)
  } else {
    lines.push(`ON let go ${ms(hold.released)} after the crossing; the last it waited for first: ${waits}`)
    if (hold.drove) lines.push(`ON drove ${metres(r.path)} behind the picture in ${((hold.drove.shown - hold.released) / 1000).toFixed(1)} s; the world was shown ${ms(hold.drove.shown)} after the crossing${hold.drove.replaced ? ', ANOTHER GROUND HAVING COME' : ''}`)
    else failures.push('the world was never shown to the driver')
  }
  const jump = Math.abs(r.speedOut - r.speedIn)
  lines.push(`ON speed at the plane ${speed(r.speedIn)}, let go with ${speed(r.speedOut)}`)
  if (!(jump < 0.5)) failures.push(`the speed is not carried: ${speed(r.speedIn)} at the plane, ${speed(r.speedOut)} when let go`)
  const longest = (list, from) => {
    const worst = [...list].sort((a, b) => b.ms - a.ms).slice(0, 3)
    return `${worst.map(f => `${ms(f.ms)} at ${((f.at + from) / 1000).toFixed(1)} s`).join(', ')}; over 50 ms ${list.filter(f => f.ms > 50).length} of ${list.length}, over 34 ms ${list.filter(f => f.ms > 34).length}`
  }
  if (during?.length) lines.push(`ON longest frames behind the picture, from when it was let go: ${longest(during, 0)}; longest without a physics step or a frame ${ms(hold.drove?.stall.ms ?? NaN)}`)
  if (after?.length) lines.push(`ON longest frames in the dissolve and just after, on the same clock: ${longest(after, hold.drove.shown - hold.released)}`)
  if (!during && !held) lines.push('ON longest frame: not measured, the film draws each frame in its own time')
  const drove = r.samples.filter(s => s.phase === (held ? 'over' : 'on')), stood = drove.filter(s => s.over !== null), high = stood.reduce((a, b) => (b.over > a.over ? b : a), stood[0])
  if (high) lines.push(`ON height over what it stands on: ${Math.min(...stood.map(s => s.over)).toFixed(2)} to ${high.over.toFixed(2)} m, the highest ${ms(high.at - freed)} after it was let go; fastest fall ${speed(Math.min(0, ...drove.map(s => s.vy)))}; stood on ${[...new Set(stood.map(s => s.on))].join(', ')}`)
  const wet = r.samples.filter(s => s.liquid && s.at >= freed), deepest = Math.max(0, ...wet.map(s => s.liquid.deep))
  const told = e => `${places[e.kind]}: ${e.kind === 'stopped' ? `against ${e.what}` : e.what}${e.detail ? ` (${e.detail})` : ''}, ${e.at < freed ? `${ms(freed - e.at)} before` : `${ms(e.at - freed)} after`} it was let go${['shown', 'over'].includes(e.phase) ? ', the world on show' : ''}${e.kind === 'liquid' ? `, at most ${deepest.toFixed(1)} m deep` : e.times > 1 ? `, ${e.times} times` : ''}`
  const plane = r.samples.filter(s => s.phase === 'in').at(-1), out = r.samples.find(s => s.at >= freed)
  const place = placeVerdict(plane, out, (out?.driven ?? NaN) - (plane?.driven ?? NaN)), camera = cameraVerdict(r), { watched } = r
  lines.push(`ON ${place.line}`, ...camera.lines, ...lightLines(r))
  failures.push(...place.failures, ...camera.failures)
  lines.push(watched ? `ON watched with the world on show: ${watched.physics.toFixed(2)} s of physics, in ${(watched.clock / 1000).toFixed(2)} s on the clock` : 'ON watched with the world on show: NEVER')
  if (!(watched?.physics >= watched?.wanted - 1e-6)) failures.push(`it was watched for ${(watched?.physics ?? 0).toFixed(2)} s of physics with the world on show, and a fall may need ${watched ? watched.wanted : 'more'}`)
  const again = r.events.filter(e => ['moved', 'jumped', 'held again'].includes(e.kind))
  lines.push(`ON put back or held again: ${again.length || hold.drove?.replaced ? 'YES, below' : 'never'}`)
  if (hold.drove?.replaced) failures.push('the picture was dropped: the room or a setting changed the ground under the driver')
  for (const event of r.events) {
    // Against something that can be seen a stop is only a stop, and lava and water slow and hold a vehicle by physics: look at the frame.
    if (['seam', 'liquid', 'held by liquid'].includes(event.kind) || (event.kind === 'stopped' && event.what !== 'nothing')) lines.push(`ON ${told(event)}`)
    else failures.push(told(event))
  }
  return { lines, failures }
}

/** What the witness on the near side saw last. */
export function describeLeave({ last, goneAt }, record, hold) {
  if (goneAt === null) { const line = `WITNESS on the near side ${last ? 'still has the vehicle' : 'never had the vehicle'}`; return { lines: [line], failures: [line] } }
  const front = `${metres(Math.abs(last.front))} ${last.front < 0 ? 'past' : 'in front of'} the plane`
  return { failures: [], lines: [`WITNESS on the near side last had the vehicle ${front}, at ${speed(last.speed)}; it was gone ${ms(goneAt - record.wallFrom - hold.startedAt)} after the driver crossed`] }
}

/**
 * What the witness by the far arch saw first, beside where the driver truly was at that moment. It must go as fast as
 * it says it does: one that is faster by its places runs after a place it should have been put at.
 */
export function describeArrival({ listedAt, sights }, record, hold) {
  const [first] = sights, last = sights.at(-1), wall = at => record.wallFrom + at
  if (!first) return { lines: [`WITNESS by the far arch never had the vehicle in a frame${listedAt === null ? ', nor on its list' : ''}`], failures: ['the witness by the far arch never saw the vehicle come'] }
  const truth = record.samples.reduce((a, b) => (Math.abs(wall(b.at) - first.wall) < Math.abs(wall(a.at) - first.wall) ? b : a))
  const at = s => `${metres(Math.abs(s.front))} ${s.front < 0 ? 'past' : 'in front of'} the plane, ${metres(Math.abs(s.side))} off the line`
  const covered = sights.length > 1 ? Math.hypot(last.front - first.front, last.side - first.side) / ((last.wall - first.wall) / 1000) : null
  const says = sights.reduce((sum, s) => sum + s.speed, 0) / sights.length, off = v => (typeof v === 'number' ? `${Math.round(v)} ms` : 'unknown')
  return {
    failures: covered > says * 1.25 ? [`the vehicle ran out of the far arch at ${speed(covered)} by its places, and says ${speed(says)}`] : [],
    lines: [`WITNESS by the far arch first had the vehicle ${ms(first.wall - wall(hold.startedAt))} after the crossing (${ms(first.wall - wall(record.leftAt ?? record.crossedAt))} after it was let go, on its list ${ms(first.wall - listedAt)} before): ${at(first)}, ${first.over === null ? 'NO GROUND UNDER IT' : `${first.over.toFixed(2)} m over ${first.on}`}, at ${speed(first.speed)}${covered === null ? '' : `, ${speed(covered)} by its places in ${sights.length} frames`}; the driver was then ${at(truth)}, at ${speed(truth.speed)}`,
    `WITNESS room clocks against the server's: the driver's ${off(record.clockIn)} at the plane and ${off(record.clockOut)} when let go, the witness's ${off(first.clock)}`],
  }
}
