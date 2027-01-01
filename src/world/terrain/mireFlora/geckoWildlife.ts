import * as T from 'three/webgpu'
import type { Game } from '../../../core/Game'
import { faunaRange } from '../../../../shared/faunaParams'
import { nearestImage } from '../../../../shared/wrap'
import { worldVehicles, type WorldPerson } from '../../people'
import { registerWildlifeSource } from '../../wildlifeRegistry'
import { registerWildlifeMarkSource, type WildlifeMark } from '../../wildlifeMarks'
import { guardBodies } from '../../creatures/volcanicFauna/guards'
import type { Circle } from './geckoSites'

// Floor seats, shoulder riders, column climbers and the sampled roof.
export const MAX_CROWD = 72

/** Contact and avoidance stay active off camera, even when the coat is culled. */
export function geckoResident(x: number, y: number, z: number, scale = 1, audience?: Circle) {
  const root = new T.Group()
  root.position.set(x,y,z)
  const radius = .94*scale
  root.visible = false
  // A culled dancer has no active shield. Its seat still counts for visitors.
  return { root, audience, gone: false, welcome: 0, close: undefined as WorldPerson | undefined, bounds: { radius, offsetX: 0, offsetY: .17*scale,
    rx: radius, ry: .49*scale, rz: .72*scale } }
}
export type Resident = ReturnType<typeof geckoResident>

export function geckoWildlife(game: Game | undefined, residents: Resident[], sites: Circle[], size: number, mobile: boolean) {
  const tile = new T.Vector3()
  const fields = game && residents.length ? guardBodies(game,residents,size,mobile) : undefined
  // Bin visitors, not every resident. A 30 m query checks just the local cell,
  // including cars across the wrapping seam.
  const cells = Math.max(1, Math.floor(size/30))
  const cell = (x: number) => ((Math.floor(x*cells/size)%cells)+cells)%cells
  const bins = new Map<number,WorldPerson[]>(), moving: WorldPerson[] = []
  const unregister = registerWildlifeSource(visit => {
    if (!faunaRange.value) return
    for (const { root, bounds, gone, audience } of residents) {
      if (audience ? audience.gone : gone) continue
      const p = root.position
      visit(p.x,p.y+bounds.offsetY,p.z,bounds.radius,2,'mire-gecko','Mire geckos',true,audience?.tidal ? 12 : 8)
    }
  })
  // One mark per gig keeps five icons from overlapping at driving scale.
  const marks: WildlifeMark[] = sites.map(({x,z},groupId) => ({kind:'gecko',groupId,x,z}))
  const unmark = registerWildlifeMarkSource(emit => {
    if (faunaRange.value) for (const mark of marks) if (!sites[mark.groupId!].gone) emit(mark)
  })
  return {
    fields,
    approach(dt: number) {
      fields?.finishWarm()
      for (const bin of bins.values()) bin.length = 0
      moving.length = 0
      for (const v of worldVehicles()) {
        if (v.driving || (v.vx ?? 0)**2 + (v.vz ?? 0)**2 > .09) moving.push(v)
        const x = cell(v.x), z = cell(v.z)
        for (let i=-1;i<=1;i++) for (let j=-1;j<=1;j++) {
          const key = (x+i+cells)%cells + cells*((z+j+cells)%cells)
          let bin = bins.get(key)
          if (!bin) bins.set(key,bin=[])
          bin.push(v)
        }
      }
      for (let i=0;i<residents.length;i++) {
        const r=residents[i]
        if (fields && !r.gone) {
          fields.actors[i].radius=r.bounds.radius
          fields.actors[i].sweepSeconds=dt<.025 ? 1/60 : 1/30
        }
        r.root.visible = false
        r.welcome = Math.max(0,r.welcome-dt*2)
        const last = r.close
        r.close = undefined
        if (r.gone) continue
        const p = r.root.position, nearby = bins.get(cell(p.x)+cells*cell(p.z))
        if (!nearby?.length || !faunaRange.value) continue
        let nearest = Infinity
        for (const v of nearby) {
          const dx = nearestImage(v.x,p.x,size)-p.x, dz = nearestImage(v.z,p.z,size)-p.z
          const d2 = dx*dx+dz*dz+(p.y-v.y)**2
          if (d2 > 900) continue
          r.root.visible = true
          if (d2 > ((v.hull ?? v.radius ?? 1)+r.bounds.radius+2)**2 || d2 >= nearest) continue
          nearest = d2
          if (last?.id !== v.id && dx*(v.vx ?? 0)+dz*(v.vz ?? 0)<-3) r.welcome = 1
          r.close = v
        }
      }
    },
    contact(dt: number, now: number) {
      // A motionless hull cannot receive a shove from a moving shield.
      if (!game?.isPaused) fields?.update(dt,now,moving,tile)
    },
    dispose() { fields?.dispose(); unregister(); unmark() },
  }
}
