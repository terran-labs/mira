import * as T from 'three/webgpu'
import type { Game } from '../../../core/Game'
import { faunaRange } from '../../../../shared/faunaParams'
import { nearestImage } from '../../../../shared/wrap'
import { worldVehicles } from '../../people'
import { registerWildlifeSource } from '../../wildlifeRegistry'
import { registerWildlifeMarkSource, type WildlifeMark } from '../../wildlifeMarks'
import { guardBodies } from '../../creatures/volcanicFauna/guards'
import type { Circle } from './geckoSites'

/** Contact and avoidance stay active off camera, even when the coat is culled. */
export function geckoResident(x: number, y: number, z: number, scale = 1) {
  const root = new T.Group()
  root.position.set(x,y,z)
  const radius = .94*scale
  return { root, alarm: 0, bounds: { radius, offsetX: 0, offsetY: .17*scale,
    rx: radius, ry: .49*scale, rz: .72*scale } }
}
export type Resident = ReturnType<typeof geckoResident>

export function geckoWildlife(game: Game | undefined, residents: Resident[], sites: Circle[], size: number, mobile: boolean) {
  const tile = new T.Vector3()
  const fields = game && residents.length ? guardBodies(game,residents,size,mobile) : undefined
  const unregister = registerWildlifeSource(visit => {
    if (!faunaRange.value) return
    for (const { root, bounds } of residents) {
      const p = root.position
      visit(p.x,p.y+bounds.offsetY,p.z,bounds.radius,2,'mire-gecko','Mire geckos',true,8)
    }
  })
  // One mark per gig keeps five icons from overlapping at driving scale.
  const marks: WildlifeMark[] = sites.map(({x,z},groupId) => ({kind:'gecko',groupId,x,z}))
  const unmark = registerWildlifeMarkSource(emit => {
    if (faunaRange.value) for (const mark of marks) emit(mark)
  })
  return {
    fields,
    update(dt: number, now: number) {
      fields?.finishWarm()
      const vehicles = worldVehicles()
      for (const r of residents) {
        r.root.visible = faunaRange.value > 0
        r.alarm = Math.max(0,r.alarm - dt*2)
        const p = r.root.position
        for (const v of vehicles) {
          const dx = nearestImage(v.x,p.x,size)-p.x, dz = nearestImage(v.z,p.z,size)-p.z
          if (dx*dx+dz*dz+(p.y-v.y)**2 > ((v.radius ?? 1)+4)**2) continue
          if (dx*(v.vx ?? 0)+dz*(v.vz ?? 0) < -5) r.alarm = 1
        }
      }
      if (!game?.isPaused) fields?.update(dt,now,vehicles,tile)
    },
    dispose() { fields?.dispose(); unregister(); unmark() },
  }
}
