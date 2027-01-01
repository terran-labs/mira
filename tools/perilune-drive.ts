/** A tuning report. Each run starts at rest with the standard lunar buggy.
 * Use the Nexus run lane. Speeds and launch distances are observations. */
import { Vector3 } from 'three/webgpu'
import { params, worldGravity } from '../shared/params'
import { planetById } from '../src/world/planetRecipes'
import { FIXED_DT, GROUP_TERRAIN, GROUP_ALL, groups, RAPIER, loopSurfaces } from '../src/core/physics'
import { MiraBuggy } from '../src/vehicles/MiraBuggy'
import { lunarCircuit, loopRows, roadMesh, jumps } from '../src/world/architecture/lunarCircuit'
import { makeBed } from '../tests/vehicles/harness'

async function drive(x: number, z: number, throttle: number) {
  const bed = await makeBed()
  const world = bed.game.world
  const moon = planetById('moon')!.values
  params.set('world.gravity', moon['world.gravity'])
  params.set('world.atmosphere', moon['world.atmosphere'])
  world.gravity = { x: 0, y: -worldGravity.value, z: 0 }
  const height = 30
  const roads = lunarCircuit(() => -height)
  // The shallow and middle landings slope below the launch deck. Let the
  // Buggy reach those runways before counting a fall.
  const landing = roads.find(r => r.id.startsWith('land') && r.rows[0].centre[0] === x)
  const floor = height + (landing ? Math.min(...landing.rows.map(r => r.centre[1])) : 0)
  for (const loop of [true, false]) {
    const { vertices, indices } = roadMesh(roads.filter(r => (r.id === 'loop') === loop))
    const col = world.createCollider(RAPIER.ColliderDesc.trimesh(vertices, indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
      .setTranslation(0, height, 0).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)).setFriction(0.9))
    if (loop) loopSurfaces.add(col)
  }
  const b = bed.add(new MiraBuggy(bed.game, bed.terrain, new Vector3(x, height + 1.15, z), 0))
  b.isLocal = false
  bed.run(2)
  b.input.y = throttle
  let tick = 0, highest = 0, last = '', grounded = 0, total = 0
  let closest = 0, off = 0, highestZ = 0
  const marks: string[] = []
  const mark = (name: string) => {
    const p = b.body.translation(), v = b.body.linvel(), q = b.body.rotation()
    const up = 1 - 2*(q.x*q.x+q.z*q.z)
    marks.push(name + ' ' + [tick*FIXED_DT,p.x,p.y-height,p.z,Math.hypot(v.x,v.y,v.z),up,b.wheelsGrounded].map(n => +n.toFixed(2)).join(' '))
    last = name
  }
  for (; tick < 40/FIXED_DT; tick++) {
    bed.run(FIXED_DT)
    const p = b.body.translation(), q = b.body.rotation(), up = 1-2*(q.x*q.x+q.z*q.z)
    if (p.y < floor-1) { mark('fell'); break }
    if (p.y-height > highest) { highest = p.y-height; highestZ = p.z }
    if (x === 0 && p.z < 32 && last !== 'down') {
      let dist = Infinity
      const path = roads[1].rows
      for (let j = closest; j < Math.min(closest+12, path.length); j++) {
        const [rx,ry,rz] = path[j].centre
        const d = Math.hypot(rx-p.x, ry+height-p.y, rz-p.z)
        if (d < dist) { dist = d; closest = j }
      }
      if (closest > 5 && dist > 13 && !off) off = closest
    }
    if (x === 0) {
      if (!last && p.z < roads[1].rows[0].centre[2]) mark('entry')
      if (last === 'entry' && up < 0) mark('vertical')
      if (last === 'vertical' && up < -0.995) mark('crown')
      if (last === 'crown' && up > 0) mark('down')
      if (last === 'down' && p.z < -50 && up > 0.99 && b.wheelsGrounded) { mark('clear'); break }
      if (last) { total++; if (b.wheelsGrounded > 0) grounded++ }
    } else {
      if (!last && p.z < 80 && !b.wheelsGrounded) mark('lip')
      if (last === 'lip' && b.wheelsGrounded) { mark('land'); break }
    }
  }
  if (!['clear', 'land', 'fell'].includes(last)) mark('timeout')
  console.log(x,z,throttle,'peak',highest.toFixed(1),'at',highestZ.toFixed(0),'off',off,'touch',grounded,total,marks.join(' / '))
  b.dispose()
  world.free()
}

async function run() {
  console.log('seconds x y z speed upY wheels')
  for (const throttle of [1, 0.75, 0.55, 0.4, 0.3]) {
    for (const z of [loopRows()[0].centre[2] + 8, 70, 86, 98, 110, 125, 145, 175, 200]) await drive(0, z, throttle)
    for (const j of jumps) await drive(j.x, j.start, throttle)
  }
}
run().catch(e => { console.error(e); process.exitCode = 1 })
