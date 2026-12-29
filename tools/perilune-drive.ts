/** A tuning report. Each run starts at rest with the standard lunar buggy.
 * Use the Nexus run lane. Speeds and launch distances are observations. */
import { Vector3 } from 'three/webgpu'
import { params } from '../shared/params'
import { FIXED_DT, GROUP_TERRAIN, GROUP_ALL, groups, RAPIER, loopSurfaces } from '../src/core/physics'
import { MiraBuggy } from '../src/vehicles/MiraBuggy'
import { lunarCircuit, roadMesh, jumps } from '../src/world/architecture/lunarCircuit'
import { makeBed } from '../tests/vehicles/harness'

async function drive(x: number, z: number, throttle: number) {
  const bed = await makeBed()
  const world = bed.game.world
  params.set('world.gravity', 1.62)
  params.set('world.atmosphere', 0)
  world.gravity = { x: 0, y: -1.62, z: 0 }
  const height = 30
  const roads = lunarCircuit(() => -height)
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
  let tick = 0, airborne = 0, highest = 0, last = '', grounded = 0, total = 0
  let closest = 0, off = 0, highestZ = 0, topSpeed = 0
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
    if (p.y < height-1) { mark('fell'); break }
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
    if (up < -0.8) topSpeed = Math.max(topSpeed, -b.body.linvel().z * -1)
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
    if (b.wheelsGrounded === 0) airborne++
  }
  if (!['clear', 'land', 'fell'].includes(last)) mark('timeout')
  console.log(x,z,throttle,'peak',highest.toFixed(1),'at',highestZ.toFixed(0),'off',off,'touch',grounded,total,marks.join(' / '))
  b.dispose()
  world.free()
}

async function run() {
  console.log('seconds x y z speed upY wheels')
  for (const throttle of [1, 0.75, 0.55, 0.4, 0.3]) {
    for (const z of [70, 86, 98, 110, 125, 145, 175, 200]) await drive(0, z, throttle)
    for (const j of jumps) await drive(j.x, 156, throttle)
  }
}
run().catch(e => { console.error(e); process.exitCode = 1 })
