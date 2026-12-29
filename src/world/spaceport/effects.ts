import * as T from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { color, Fn, uniform, uv, vec3 } from 'three/tsl'
import { JetPlume } from '../../vehicles/jetgen/JetPlume'
import { RibbonBatch } from '../../vehicles/effects/RibbonBatch'
import { ParticleBatch } from '../../vehicles/effects/ParticleBatch'
import { dustSprite } from '../../vehicles/effects/sprites'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { airTo } from '../weather/atmosphere'
import { LOOK_MARS } from '../terrain/marsRegolith'
import { paletteFor } from '../terrain/palettes'
import { applyCurve } from '../curve'
import { flightAt, type Tower } from './schedule'
import type { Ground } from './metalwork'
import { towers, type PortSite } from './site'
import type { Flight, Hopper } from './watch'

function engines(mobile: boolean, small = false) {
  const ports = small || mobile ? [{ x: 0, y: small ? .8 : .2, z: 0, r: small ? 1.3 : 3.55 }]
    : Array.from({ length: 3 }, (_, i) => {
      const a = i * 2 * Math.PI / 3
      return { x: Math.sin(a) * 2.86, y: .03, z: Math.cos(a) * 2.86, r: 1.85 }
    })
  const jet = new JetPlume({ nozzles: [], ports }, undefined,
    { main: 8, port: (small ? 5 : 26) / ports[0].r, ports: small && mobile ? 'cone' : 'frustum',
      portWidth: [1, small ? 1.38 : 1.8], softExhaust: !small }, 32)
  jet.setLook({
    hue: mobile ? 32 : 37, length: 1, brightness: mobile ? 1.85 : 2.5, heat: mobile ? .54 : .75, diamonds: 4, pinch: .12,
    sheath: 1.5, flicker: .48, portSolid: .84, portSharp: 1.4,
    ...(small ? { portRings: 4, portSpeed: 4, portJet: mobile ? 1 : .24, portFade: mobile ? 1.2 : 1.6 }
      : { portRings: 2.6, portSpeed: .32, portJet: 0, portFade: .95 }),
  })
  const root = new T.Group()
  root.add(jet.mesh, jet.beyond)
  root.visible = false
  return {
    root,
    fire(strength: number, height = Infinity) {
      root.visible = strength > .001
      if (root.visible) jet.setLevels(0, 0, Math.min(Math.sqrt(strength), (height - 10) / 26), strength)
    },
    dispose: () => jet.dispose(),
  }
}

// The light is a small pool on the ground. It never affects the scene's light list.
function spill(scene: T.Scene, site: PortSite, ground: Ground) {
  const gain = uniform(0)
  const m = new T.MeshBasicNodeMaterial()
  m.colorNode = Fn(() => {
    const r = uv().sub(.5).length().mul(2).oneMinus().max(0)
    // The fleet borrows this additive pass. Negative U carries its own
    // falloff, independent of the rocket throttle. V selects the surface.
    const port = vec3(1, .47, .18).mul(r.mul(r)).mul(gain)
    // Square after interpolation to feather the edge of the sparse road grid.
    const intensity = uv().x.negate().sub(1)
    const white = vec3(1, .93, .82)
    const reflected = white.mul(color(paletteFor(LOOK_MARS).groundLight))
    const bar = uv().y.greaterThan(0).select(white, vec3(1, .012, .003))
    const traffic = uv().y.lessThan(0).select(reflected, bar).mul(intensity.mul(intensity))
    return uv().x.lessThan(0).select(traffic, port).mul(airTo(scene.fogNode).transmit)
  })()
  m.blending = T.AdditiveBlending
  m.transparent = true
  m.depthWrite = m.fog = false
  m.polygonOffset = true
  m.polygonOffsetFactor = m.polygonOffsetUnits = -2
  applyCurve(m)
  const pools = site.mounts.map(p => {
    const g = new T.PlaneGeometry(50, 50, 12, 12).rotateX(-Math.PI / 2)
    const a = g.attributes.position
    for (let i = 0; i < a.count; i++) a.setY(i, ground(p.x + a.getX(i), p.z + a.getZ(i)) + .045)
    // The top lip and the sand use the same pool and fade together.
    const lip = new T.RingGeometry(4.23, 6.92, 48).rotateX(-Math.PI / 2).translate(0, 10.04, 0)
    const edge = new T.CylinderGeometry(6.88, 6.88, 1.55, 48, 1, true).translate(0, 9.27, 0)
    for (const part of [lip, edge]) {
      const v = part.attributes.position
      for (let j = 0; j < v.count; j++) {
        const d = part === edge ? 1 - (v.getY(j) - 8.5) / 1.55 * .48 : Math.hypot(v.getX(j), v.getZ(j)) / 13
        part.attributes.uv.setXY(j, .5 + d * .5, .5)
      }
    }
    const pool = new T.Mesh(mergeGeometries([g, lip, edge]), m)
    for (const part of [g, lip, edge]) part.dispose()
    pool.position.set(p.x, 0, p.z)
    pool.visible = false
    registerAcrossWater(pool, 'above')
    return pool
  })
  return {
    pools, gain, material: m,
    dispose() {
      for (const p of pools) {
        unregisterAcrossWater(p)
        p.geometry.dispose()
      }
      m.dispose()
    },
  }
}

// The same additive ribbon as a wingtip. A short column of hot air follows
// the tiled belly on entry and the exhaust on ascent. A late join needs no
// flight history. Sample the same trajectory backwards for a curved entry.
function wake(scene: T.Scene, port: T.Group, site: PortSite) {
  const batch = new RibbonBatch(12, undefined, true, 1, { facing: true })
  batch.fadeIn.value = 0
  const root = new T.Group()
  root.name = 'Upper air wake'
  root.visible = false
  root.add(batch.mesh, batch.beyond)
  scene.add(root)
  const a = new T.Vector3(), b = new T.Vector3()
  const hot = new T.Color(5.2, 2.25, .85)
  return {
    root,
    draw(i: Tower, f: Flight, clock: number) {
      const entering = f.age < 0
      const heat = f.present ? Math.min(1, (f.y - 95) / 145, (1750 - f.y) / 650) : 0
      if (heat <= 0 || (!entering && f.age < 300)) return 0
      const mount = site.mounts[i]
      root.visible = true
      batch.clear()
      a.set(mount.x+f.x, mount.y + f.y, mount.z + f.z)
        .applyQuaternion(port.quaternion).add(port.position)
      const stride = Math.min(26, 6 + f.y * .027) * (entering ? 1 : -1)
      const width = entering ? 19 : 12
      const original=entering && site.entry ? flightAt(clock,i,site) : f
      for (let j = 0; j < batch.capacity; j++) {
        const head = 1 - j / batch.capacity, tail = 1 - (j + 1) / batch.capacity
        if (entering && site.entry) {
          const prev=flightAt(clock-(j+1)*.32,i,site)
          b.set(mount.x+prev.x+f.x-original.x,mount.y+prev.y,mount.z+prev.z+f.z-original.z)
            .applyQuaternion(port.quaternion).add(port.position)
        } else {
          b.copy(a)
          b.y += stride
        }
        batch.trail(a, 0, heat * head ** 2, b, heat * tail ** 2, width, 1, hot)
        a.copy(b)
      }
      return heat
    },
    dispose() {
      root.removeFromParent()
      batch.dispose()
    },
  }
}

export function landingEffects(scene: T.Scene, port: T.Group, shuttle: T.Group, site: PortSite,
  ground: Ground, mobile: boolean) {
  const trail = wake(scene, port, site)
  const heavy = towers.map(() => engines(mobile))
  const light = engines(true, true)
  const glow = spill(scene, site, ground)
  for (const jet of heavy) port.add(jet.root)
  port.add(...glow.pools)
  shuttle.add(light.root)
  const dust = new ParticleBatch(mobile ? 48 : 96, dustSprite, false, mobile ? 1 : 2, { drag: .43, wander: .55, aspect: .67 })
  const cloud = new T.Group()
  cloud.add(dust.mesh, dust.beyond)
  cloud.visible = false
  scene.add(cloud)
  const colour = new T.Color(.96, .245, .074)
  const pos = new T.Vector3(), velocity = new T.Vector3()
  let last = -Infinity, elapsed = 0, until = 0
  // Birth times belong to the room clock. Rebuild only the last six seconds
  // of a ring on a late join. A monotone local clock keeps expired puffs dead.
  function ring(clock: number, i: Tower) {
    const n = mobile ? 6 : 12
    const step = Math.floor(clock / .75)
    if (last === step) return
    const start = Math.max(step - 7, last + 1)
    last = step
    dust.opacity.value = mobile ? 2.9 : 1.85
    const p = site.mounts[i]
    for (let k = start; k <= step; k++) {
      const age = clock - k * .75
      const f = flightAt(k * .75, i)
      const strength = f.age < 0 ? Math.min(1, (f.age + 12.75) / 4, -.22 * f.age + .28)
        : f.thrust * Math.min(1, (46 - f.y) / 20)
      if (strength <= 0) continue
      until = elapsed + 6 - age
      for (let j = 0; j < n; j++) {
        const a = (j / n + k * .381966) * Math.PI * 2
        const dx = Math.cos(a), dz = Math.sin(a)
        const speed = 11 + 2.5 * Math.sin(5 * a + k)
        pos.set(p.x + 6 * dx, 1.25, p.z + 6 * dz).applyQuaternion(port.quaternion).add(port.position)
        velocity.set(speed * dx, .95 + .06 * speed, speed * dz).applyQuaternion(port.quaternion)
        dust.emit(pos, velocity, 6, 9 * strength, 4 * strength, colour, -age)
      }
    }
  }
  let previous = -Infinity
  return {
    spillMaterial: glow.material,
    ships(clock: number, flights: Flight[], distance: number) {
      const dt = clock - previous
      if (dt < 0 || dt > 1) { elapsed += 7; last = -Infinity }
      else elapsed += dt
      previous = clock
      dust.clock.value = elapsed
      for (const i of towers) {
        const f = flights[i], p = site.mounts[i], jet = heavy[i]
        const heat = trail.draw(i, f, clock)
        jet.fire(f.present ? Math.max(f.thrust, .4 * heat) : 0, f.y)
        jet.root.position.set(p.x + f.x, p.y + f.y, p.z + f.z)
        jet.root.rotation.set(f.pitch,f.yaw,0,'YXZ')
        const strength = f.thrust * Math.max(0, 1 - f.y / 46)
        glow.pools[i].visible = strength > .01 && distance < 340
        if (glow.pools[i].visible) glow.gain.value = strength * 5.2
        const landing = f.age >= -12 && f.age < 6
        const departure = f.age >= 295 && f.age < 314
        if ((landing || departure) && distance < (mobile ? 180 : 340)) ring(clock, i)
      }
      cloud.visible = elapsed < until
    },
    hide() { cloud.visible = trail.root.visible = false },
    hopper(p: Hopper) {
      light.root.position.set(p.x, p.y, p.z)
      light.fire(p.thrust)
    },
    meshes: [cloud, trail.root, ...heavy.map(j => j.root), light.root, ...glow.pools].flatMap(group => {
      const meshes: T.Mesh[] = []
      group.traverse(o => { if (o instanceof T.Mesh) meshes.push(o) })
      return meshes
    }),
    dispose() {
      for (const jet of heavy) jet.dispose()
      light.dispose()
      trail.dispose()
      glow.dispose()
      cloud.removeFromParent()
      dust.dispose()
    },
  }
}
