import * as T from 'three/webgpu'
import { Fn, uniform, uv, vec3 } from 'three/tsl'
import { JetPlume } from '../../vehicles/jetgen/JetPlume'
import { ParticleBatch } from '../../vehicles/effects/ParticleBatch'
import { dustSprite } from '../../vehicles/effects/sprites'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { airTo } from '../weather/atmosphere'
import { applyCurve } from '../curve'
import { flightAt, type Tower } from './schedule'
import type { Ground } from './metalwork'
import { towers, type PortSite } from './site'
import type { Flight, Hopper } from './watch'

function engines(mobile: boolean, small = false) {
  const ports = small || mobile ? [{ x: 0, y: small ? .8 : .2, z: 0, r: small ? 1.3 : 3.55 }]
    : Array.from({ length: 3 }, (_, i) => {
      const a = i * 2 * Math.PI / 3
      return { x: Math.sin(a) * 2.86, y: .03, z: Math.cos(a) * 2.86, r: 1.29 }
    })
  const jet = new JetPlume({ nozzles: [], ports }, undefined,
    { main: 8, port: (small ? 5 : 26) / ports[0].r, ports: 'cone' }, 32)
  jet.setLook({
    hue: 32, length: 1, brightness: 1.85, heat: .54, diamonds: 4, pinch: .12,
    sheath: 1.5, flicker: .48, portRings: 4, portSpeed: 4, portSolid: .84,
    portSharp: 1.4, portJet: 1, portFade: 1.2,
  })
  const root = new T.Group()
  root.add(jet.mesh, jet.beyond)
  root.visible = false
  return {
    root,
    fire(strength: number) {
      root.visible = strength > .001
      if (root.visible) jet.setLevels(0, 0, Math.sqrt(strength), strength)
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
    return vec3(1, .47, .18).mul(r.mul(r)).mul(gain).mul(airTo(scene.fogNode).transmit)
  })()
  m.blending = T.AdditiveBlending
  m.transparent = true
  m.depthWrite = m.fog = false
  m.polygonOffset = true
  m.polygonOffsetFactor = m.polygonOffsetUnits = -2
  applyCurve(m)
  const pools = site.mounts.map(p => {
    const g = new T.PlaneGeometry(32, 32, 12, 12).rotateX(-Math.PI / 2)
    const a = g.attributes.position
    for (let i = 0; i < a.count; i++) a.setY(i, ground(p.x + a.getX(i), p.z + a.getZ(i)) + .045)
    const pool = new T.Mesh(g, m)
    pool.position.set(p.x, 0, p.z)
    pool.visible = false
    registerAcrossWater(pool, 'above')
    return pool
  })
  return {
    pools, gain,
    dispose() {
      for (const p of pools) {
        unregisterAcrossWater(p)
        p.geometry.dispose()
      }
      m.dispose()
    },
  }
}

export function landingEffects(scene: T.Scene, port: T.Group, shuttle: T.Group, site: PortSite,
  ground: Ground, mobile: boolean) {
  const heavy = towers.map(() => engines(mobile))
  const light = engines(true, true)
  const glow = spill(scene, site, ground)
  for (const jet of heavy) port.add(jet.root)
  port.add(...glow.pools)
  shuttle.add(light.root)
  const dust = new ParticleBatch(mobile ? 48 : 96, dustSprite, false, mobile ? 1 : 2, { drag: 1.05, wander: .34 })
  const cloud = new T.Group()
  cloud.add(dust.mesh, dust.beyond)
  cloud.visible = false
  scene.add(cloud)
  const colour = new T.Color(.47, .21, .095)
  const pos = new T.Vector3(), velocity = new T.Vector3()
  let last = -Infinity, elapsed = 0, until = 0
  // Birth times belong to the room clock. Rebuild only the last two seconds
  // of a ring on a late join. A monotone local clock keeps expired puffs dead.
  function ring(clock: number, i: Tower) {
    const n = mobile ? 6 : 12
    const step = Math.floor(clock * 4)
    if (last === step) return
    const start = Math.max(step - 7, last + 1)
    last = step
    const p = site.mounts[i]
    for (let k = start; k <= step; k++) {
      const age = clock - k / 4
      const f = flightAt(k / 4, i)
      const strength = f.thrust * Math.max(0, 1 - f.y / 46)
      if (strength < .04) continue
      until = elapsed + 2 - age
      for (let j = 0; j < n; j++) {
        const a = (j / n + k * .381966) * Math.PI * 2
        const dx = Math.cos(a), dz = Math.sin(a)
        const speed = 14 + 7 * Math.sin(5 * a + k)
        pos.set(p.x + 4 * dx, .32, p.z + 4 * dz).applyQuaternion(port.quaternion).add(port.position)
        velocity.set(speed * dx, 1.1 + .06 * speed, speed * dz).applyQuaternion(port.quaternion)
        dust.emit(pos, velocity, 2, 3.5 * strength, 6 * strength, colour, -age)
      }
    }
  }
  let previous = -Infinity
  return {
    ships(clock: number, flights: Flight[], distance: number) {
      const dt = clock - previous
      if (dt < 0 || dt > 2) { elapsed += 3; last = -Infinity }
      else elapsed += dt
      previous = clock
      dust.clock.value = elapsed
      for (const i of towers) {
        const f = flights[i], p = site.mounts[i], jet = heavy[i]
        jet.fire(f.present ? f.thrust : 0)
        jet.root.position.set(p.x, p.y + f.y, p.z + f.z)
        jet.root.rotation.x = f.pitch
        const strength = f.thrust * Math.max(0, 1 - f.y / 46)
        glow.pools[i].visible = strength > .01 && distance < 340
        if (glow.pools[i].visible) glow.gain.value = strength * 1.7
        const landing = f.age >= -17 && f.age < 2
        const departure = f.age >= 295 && f.age < 310
        if ((landing || departure) && distance < (mobile ? 180 : 340)) ring(clock, i)
      }
      cloud.visible = elapsed < until
    },
    hide() { cloud.visible = false },
    hopper(p: Hopper) {
      light.root.position.set(p.x, p.y, p.z)
      light.fire(p.thrust)
    },
    meshes: [cloud, ...heavy.map(j => j.root), light.root, ...glow.pools].flatMap(group => {
      const meshes: T.Mesh[] = []
      group.traverse(o => { if (o instanceof T.Mesh) meshes.push(o) })
      return meshes
    }),
    dispose() {
      for (const jet of heavy) jet.dispose()
      light.dispose()
      glow.dispose()
      cloud.removeFromParent()
      dust.dispose()
    },
  }
}
