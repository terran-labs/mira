import { expect, it } from 'vitest'
import { MeshStandardNodeMaterial, PerspectiveCamera } from 'three/webgpu'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { decodeCreatureEvent, encodeCreatureEvent, type CreatureEvent } from '../../shared/creatureEvents'
import { drain } from '../../src/core/sliced'
import { createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import { LEVIATHAN_SHAPE } from '../../src/vehicles/cyber/shape'
import { carveHome } from '../../src/world/creatures/bigfootHomeShapes'
import { homeSolids } from '../../src/world/creatures/bigfootHomeSolids'
import { bigfootHomeSite } from '../../src/world/creatures/bigfootHomeSite'
import { prepareHomeDay } from '../../src/world/creatures/bigfootDay'
import { planBigfoot } from '../../src/world/creatures/bigfootTrail'
import { bigfootWalker } from '../../src/world/creatures/bigfootWalker'
import { receiveCreatureEvent, resetCreatureEvents, setCreatureRoom } from '../../src/world/creatures/events'
import { asideUntil } from '../../src/world/creatures/makeWay'
import { creaturePose, newCreaturePose } from '../../src/world/creatures/pose'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { daylightWhere, hourWhere } from '../../src/world/sky/hourWhere'
import { freshwaterLakesOf } from '../../src/world/terrain/forestLayout'
import { groveShade, SPECIES, TREE_STRIDE } from '../../src/world/terrain/forest'
import { stemCircle, stems } from '../../src/world/terrain/forestWood'
import { hash2 } from '../../src/world/terrain/noise'
import { wrapDelta } from '../../shared/wrap'
import { GroveFerns } from '../../src/world/terrain/groveFerns'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { sharedTerrain } from './sharedTerrain'
import { onPlanetDay } from './planetDay'

// His round is planned by Alpine's own day, as the page binds it, and not by the 720 s a fresh page has on Fire.
onPlanetDay('alpine')

function valley(seed: number) {
  const alpine = planetById('alpine')!
  const settings = settingsForRecipe({ ...alpine, values: { ...alpine.values, ...ALPINE_SIERRA_SETTINGS } })
  const data = sharedTerrain(seed, { ...settings, spaceBases: 2 })
  const trail = planBigfoot({ data, sampler: new HeightSampler(data) })
  if (!trail?.redwoods) throw Error('No redwood patrol on Alpine ' + seed)
  const { member, group, world } = trail
  const leg = member.legs[1]
  const rest = leg.start + leg.pre + leg.move + leg.post + 4 - group.phase + group.cycle
  const { x,z } = group.stops[0]
  const tree = trail.redwoods.reduce((a,b) => Math.hypot(x-a.x,z-a.z) < Math.hypot(x-b.x,z-b.z) ? a : b)
  const d = Math.hypot(x-tree.x,z-tree.z), dx = (x-tree.x)/d, dz = (z-tree.z)/d
  const car = { id: 1, x: x+13*dx, z: z+13*dz, y: world.ground(x,z)+.6, vx:0, vz:0, hull:2, honked:false }
  return { trail, data, tree, car, rest, dx, dz }
}

it.each([856324,373048,894493,4242])('keeps Bigfoot under real redwood cover between round trips on %i', seed => {
  const { trail, data } = valley(seed)
  const shade = groveShade(data)!, { group, world, member, plan } = trail
  const pose = newCreaturePose(2)
  let home = 0, samples = 0
  for (let t=0; t<group.cycle; t+=2) {
    creaturePose(plan,0,0,t,world.ground,pose)
    if (shade.at(pose.x,pose.z) >= .5) home++
    samples++
    if (!Number.isFinite(pose.x+pose.y+pose.z+pose.yaw)) throw Error('Invalid walk')
  }
  expect(home/samples).toBeGreaterThanOrEqual(.85)
  const away = member.legs.filter(l => group.stops[l.to].activity !== 'rest')
  expect(away.length).toBeGreaterThan(0)
  for (const leg of away) {
    const goal = group.stops[leg.to]
    expect(shade.at(goal.x,goal.z)).toBeLessThan(.5)
    const hour = hourWhere(member.x,data.size,leg.start+leg.pre+leg.move+leg.post-group.phase)
    if (goal.activity === 'look') {
      expect(world.ground(goal.x,goal.z)).toBeGreaterThan(world.ground(member.x,member.z))
      expect(hour >= 20 || hour < 5).toBe(true)
    } else if (goal.activity === 'graze') expect(hour > 7 && hour < 17).toBe(true)
    const next = member.legs[member.legs.indexOf(leg)+1]
    expect(next.to).toBe(0)
    expect(next.path.x.at(-1)).toBeCloseTo(member.x)
    expect(next.path.z.at(-1)).toBeCloseTo(member.z)
  }
})

it('keeps the home off his feet on every outing, including the night walk', () => {
  const { trail, data } = valley(373048)
  const site = drain(bigfootHomeSite(trail,data))
  if (!site?.hollow || !site.plants.length) throw Error('Missing Sierra home')
  expect(trail.redwoods).toContain(site.hollow.tree)
  // A fir between the driver and the scar used to fill the entire frame.
  // Project onto the finite approach, including both ends and the world seam.
  const { approach,tree } = site.hollow, { trees,size } = data
  const vx = approach.x-site.hollow.x, vz = approach.z-site.hollow.z
  for (let i=0;i<trees.length;i+=TREE_STRIDE) {
    const kind = trees[i+4]
    if (!stems[kind]) continue
    const x = wrapDelta(site.hollow.x,trees[i],size), z = wrapDelta(site.hollow.z,trees[i+2],size)
    if (Math.hypot(x,z)>40 || Math.hypot(x+site.hollow.x-tree.x,z+site.hollow.z-tree.z)<.01) continue
    const t = Math.min(1,Math.max(0,(vx*x+vz*z)/(vx*vx+vz*vz)))
    const slot = data.treeOriginalSlots?.[i/TREE_STRIDE] ?? i/TREE_STRIDE
    const stem = stemCircle(kind,trees[i+3],hash2(slot,7,data.seed),true)
    const reach = kind===SPECIES.alpineFir || kind===SPECIES.alpineHemlock ? 5*stem.girth : stem.radius
    expect(Math.hypot(x-t*vx,z-t*vz)).toBeGreaterThan(reach)
  }
  const { world, member } = trail
  for (const p of site.solids) {
    // The root flare is the only part that encloses a living tree.
    if (p!==site.hollow.skirt) expect(world.clear!(p.x,p.z,p.radius)).toBe(true)
    for (const path of trail.paths) for (let i=0; i<path.n; i++) {
      if (Math.hypot(path.x[i]-p.x,path.z[i]-p.z) < member.spec.species.radius+p.radius)
        throw Error('The trail crosses a fixture')
    }
  }
  for (const p of [site.log, site.stand, ...site.plants])
    expect(p.y).toBeCloseTo(world.ground(p.x,p.z))
})

it('keeps the trunk rooted through each handover and leaves water to the terrain', () => {
  const { trail,data } = valley(373048)
  const site = drain(bigfootHomeSite(trail,data))!
  const h = site.hollow!
  if (site.shore) {
    const { x,y,z } = site.shore
    expect(y).toBeGreaterThan(trail.world.ground(x,z))
    expect(freshwaterLakesOf(data).some(l=>l.elevation===y && Math.hypot(x-l.x,z-l.z)<l.radius)).toBe(true)
  }
  for (const detail of ['near','mid','far'] as const) {
    const { body,finds } = drain(carveHome(site,trail.world.ground,detail,data.settings.look))
    try {
      const pos = body.getAttribute('position')
      let buried = false, joined = false
      for (let i=0;i<pos.count;i++) {
        const x = site.log.x+pos.getX(i), z = site.log.z+pos.getZ(i), y = site.log.y+pos.getY(i)
        const r = Math.hypot(x-h.tree.x,z-h.tree.z)
        if (r<h.tree.bark && y>h.y+3.5) joined = true
        if (r>h.tree.radius && r<h.tree.radius+3 && y<trail.world.ground(x,z)) buried = true
      }
      if (!Number.isFinite(body.boundingSphere?.radius)) throw Error('Broken redwood')
      expect(buried && joined).toBe(true)
    } finally {
      body.dispose()
      finds?.dispose()
    }
  }
})

it.each([373048,856324,894493,4242])('reaches the shelf and exchanges one find each round wherever a hollow is built on %i', seed => {
  const { trail,data } = valley(seed)
  const site = drain(bigfootHomeSite(trail,data))!
  if (!site.hollow) return
  const day = prepareHomeDay(trail,site,data.size)!
  const h = site.hollow, stations = LEVIATHAN_SHAPE.stations
  const beam = Math.max(...stations.map(s=>s.belt[0]))
  const length = stations[stations.length-1].z-stations[0].z
  const path = site.shelfWalk![0].path
  const direct = Math.hypot(path.x[0]-path.x[path.n-1],path.z[0]-path.z[path.n-1])
  expect(path.length).toBeLessThanOrEqual(2*direct)
  for (const p of site.solids) if (p.low) {
    // A saved vehicle can start in the doorway before the house loads.
    // Its tail must clear the mouth before its nose meets the log.
    const x = p.x-h.x, z = p.z-h.z
    const along = x*h.dx+z*h.dz, across = Math.abs(x*h.dz-z*h.dx)
    if (along>=-p.radius && along<=length+p.radius) expect(across-p.radius).toBeGreaterThan(beam)
    for (let i=0; i<path.n; i++) {
      if (Math.hypot(path.x[i]-p.x,path.z[i]-p.z) < p.radius+trail.member.spec.species.radius)
        throw Error('The log or a seedling blocks the shelf')
    }
  }
  const walker = bigfootWalker(trail,data.size,day)
  const { cycle, phase } = trail.group
  let completed = 0
  for (const w of day.windows) {
    if (!Number.isFinite(w.shelf)) continue
    const reach = cycle-phase+w.start+w.shelf
    walker.advance(reach+1,[],[])
    const before = day.places
    expect(day.atShelf).toBeCloseTo(1)
    walker.advance(reach+12,[],[])
    expect(day.atShelf).toBeCloseTo(12)
    expect(day.places.slice(0,3)).toContain(before[3])
    expect(before.slice(0,3)).toContain(day.places[3])
    completed++
  }
  expect(completed).toBeGreaterThan(0)
})

// Somebody builds by the log and he is made again out of the walk he had (#542). His day at the hollow was once written into
// that walk itself, and a second day on top of the first broke off with an error: no Bigfoot until the page was loaded again.
it.each([373048,794358])('keeps his timetable when he is made again out of the same walk on %i', seed => {
  const { trail,data } = valley(seed), site = drain(bigfootHomeSite(trail,data))!
  const made = () => {
    const again = trail.again!()
    return { ...again, day: prepareHomeDay({ ...trail,...again },site,data.size)! }
  }
  const first = made(), next = made()
  expect(first.day.windows.length).toBeGreaterThan(0)
  expect(next.day.windows).toEqual(first.day.windows)
  expect(next.member.legs).toEqual(first.member.legs)
  expect(next.group.stops).toEqual(first.group.stops)
})

it('keeps a blocked find in hand and agrees with a late guest after the next exchange', () => {
  function observer() {
    const { trail, data } = valley(373048)
    const site = drain(bigfootHomeSite(trail,data))!
    const day = prepareHomeDay(trail,site,data.size)!
    const walker = bigfootWalker(trail,data.size,day)
    return { day, walker, group:trail.group }
  }
  const first = observer(), late = observer()
  const { day, walker, group } = first
  const { x,y,z } = day.site.hollow!
  const car = { id: 1, x, y:y+.5, z, hull:2 }
  const windows = day.windows.filter(w=>Number.isFinite(w.shelf))
  expect(windows.length).toBeGreaterThan(0)
  const t = group.cycle - group.phase + windows[0].start + windows[0].shelf
  const next = t + (windows[1] ? windows[1].start+windows[1].shelf-windows[0].start-windows[0].shelf : group.cycle)
  walker.advance(t+1,[],[car])
  expect(day.waiting).toBe(true)
  const carried = day.places[3]
  walker.advance(t+10,[],[car])
  expect(day.places[3]).toBe(carried)
  late.walker.advance(t+10,[],[])
  expect(late.day.places).not.toEqual(day.places)
  walker.advance(next+1,[],[])
  expect(day.places[3]).toBe(carried)
  for (let i=0;i<=240;i++) {
    const at = next+1+i/20
    walker.advance(at,[],[])
    late.walker.advance(at,[],[])
    expect(day.atShelf).toBeCloseTo(at-next)
    expect([...day.places].sort()).toEqual([0,1,2,3])
    expect(walker.pose.x).toBeCloseTo(late.walker.pose.x)
    expect(walker.pose.z).toBeCloseTo(late.walker.pose.z)
  }
  expect(day.places).toEqual(late.day.places)
  expect(day.places[3]).not.toBe(carried)
})

it('lets a saved driver out and blocks driving back into the hollow', async () => {
  await initPhysics()
  const { trail, data } = valley(373048)
  const site = drain(bigfootHomeSite(trail,data))!
  const h = site.hollow!
  const world = createWorld(0)
  try {
    const car = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(h.x,h.y+.6,h.z))
    world.createCollider(RAPIER.ColliderDesc.ball(.62),car)
    const before = world.colliders.len(), house = homeSolids(world,data.size,site)
    const drive = (speed:number) => {
      car.setLinvel({ x:speed*h.dx, y:0, z:speed*h.dz },true)
      for (let i=0;i<30;i++) {
        house.syncColliders(car,[])
        world.step()
      }
      const p = car.translation()
      return (p.x-h.x)*h.dx+(p.z-h.z)*h.dz
    }
    expect(drive(6)).toBeGreaterThan(3)
    expect(drive(-10)).toBeGreaterThan(.6)
    house.dispose()
    expect(world.colliders.len()).toBe(before)
  } finally { world.free() }
})

it('keeps fronds out of the room across the world seam and restores them when it leaves', () => {
  const camera = new PerspectiveCamera()
  camera.position.x = 511
  const material = new MeshStandardNodeMaterial()
  const ferns = new GroveFerns(Float32Array.of(-511,0,0,1,0, 508,0,0,1,0),1024,material)
  try {
    ferns.update(camera,null,200)
    expect(ferns.stats.near).toBe(2)
    ferns.update(camera,null,200,[{ x:511, z:0, radius:1 }])
    expect(ferns.stats.near).toBe(1)
    ferns.update(camera,null,200)
    expect(ferns.stats.near).toBe(2)
  } finally {
    ferns.dispose()
    material.dispose()
  }
})

it('stops on dry ground within reach of lake water at twilight', () => {
  const { trail, data } = valley(1)
  const { member, world, group } = trail
  const stop = group.stops.findIndex(s => s.activity === 'drink')
  expect(stop).toBeGreaterThan(0)
  const { x,z } = group.stops[stop]
  const lake = freshwaterLakesOf(data).find(l => Math.hypot(l.x-x,l.z-z) <= l.radius+4)!
  const d = Math.hypot(lake.x-x,lake.z-z)
  expect(world.ground(x,z)).toBeGreaterThan(lake.elevation)
  expect(world.ground(x+4*(lake.x-x)/d,z+4*(lake.z-z)/d)).toBeLessThan(lake.elevation)
  const leg = member.legs.find(l => l.to === stop)!
  const hour = hourWhere(member.x,data.size,leg.start+leg.pre+leg.move+leg.post-group.phase)
  expect(Math.abs(hour - daylightWhere(member.z, data.size).sunset)).toBeLessThan(.5)
})

it.each(['rush','toot','park'])('replays a %s on the same feet and with the same gesture for a late observer', action => {
  // By his first stop on 373048 stands a redwood he can get behind. Where none is in reach, as on 856324, he steps aside instead.
  const { trail, data, tree, car, rest, dx, dz } = valley(action === 'rush' ? 373048 : 856324)
  if (action === 'rush') { car.vx = -9*dx; car.vz = -9*dz }
  car.honked = action === 'toot'
  const walker = bigfootWalker(trail,data.size)
  const events: CreatureEvent[] = []
  resetCreatureEvents()
  setCreatureRoom({ active: () => true, speaksFor: () => true, send: e => events.push(e) })
  try {
    for (let i=0; i<=80 && !events.length; i++) walker.advance(rest+i/10,[car],[car])
    expect(events).toHaveLength(1)
    const record = decodeCreatureEvent(encodeCreatureEvent(events[0]))!
    if (car.honked) expect(record.start-rest).toBeLessThan(2)
    receiveCreatureEvent(record)
    walker.advance(record.start,[],[])
    const trip = walker.state.trip!
    const late = bigfootWalker(trail,data.size)
    const hold = asideUntil(trip) - trip.hold
    let gesture = 0
    for (let t=record.start+.1; t<record.end; t+=.1) {
      walker.advance(t,[],[])
      const { pose, look } = walker
      if (!trail.world.clear!(pose.x,pose.z,trail.member.spec.species.radius)) throw Error('Entered a trunk')
      if (!Number.isFinite(pose.y+pose.yaw+look.tilt+look.wave)) throw Error('Invalid posture')
      if (t < hold) continue
      if (!late.state.trip) receiveCreatureEvent(record)
      late.advance(t,[],[])
      expect(late.pose.x).toBeCloseTo(pose.x)
      expect(late.pose.z).toBeCloseTo(pose.z)
      expect(late.look.wave).toBe(look.wave)
      expect(late.look.rock).toBe(look.rock)
      gesture = Math.max(gesture, action === 'rush' ? Math.abs(look.rock!) : look.wave)
    }
    expect(gesture).toBeGreaterThan(0)
    const { x,z } = trip.far
    if (action === 'rush') {
      expect(trip.gaze).toBe(false)
      expect((x-tree.x)*dx+(z-tree.z)*dz).toBeLessThan(-tree.radius)
      expect(Math.abs((x-tree.x)*dz-(z-tree.z)*dx)).toBeLessThan(tree.radius)
    } else {
      expect(trip.gaze).toBe(true)
      const d = Math.hypot(x-car.x,z-car.z)
      expect(d).toBeGreaterThanOrEqual(7)
      expect(d).toBeLessThanOrEqual(12)
    }
  } finally {
    setCreatureRoom(undefined)
    resetCreatureEvents()
  }
})
