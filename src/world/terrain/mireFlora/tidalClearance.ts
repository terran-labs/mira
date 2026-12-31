import type { Matrix4 } from 'three/webgpu'
import { boulders, formations, TIDAL_TOTEMS, GECKO_SIGNS } from '../caves/tidalProps'
import { tidalStoneHeight } from '../caves/tidalClub'
import type { Circle } from './geckoSites'
import type { Resident } from './geckoWildlife'

const obstacles = [
  ...formations.map(f=>[f.x,f.z,f.r+.18]),
  ...boulders.map(([x,z,w,,d])=>[x,z,Math.max(w,d)]),
  ...TIDAL_TOTEMS.map(p=>[p.x,p.z,.42]),
  ...GECKO_SIGNS.map(p=>[p.x,p.z,.22]),
  [0,-5.1,1.75], [-13.9,-13.2,2.6], [-10.6,-8,2.25],
  [13,13,1.7], [-13,13,1.7],
]

// Cache the eroded walkable floor in hall space. Spare half a cell diagonal
// keeps the whole footprint clear between samples, including a sideways dodge.
export function walkableFloor(site: Circle) {
  const {dirX,dirZ} = site.tidal!
  const grid = new Int8Array(193*193)
  function clear(x:number,z:number) {
    const a=Math.round(x*4), b=Math.round(z*4)
    if (Math.abs(a)>95 || b < -80 || b>110) return false
    const key = (b+80)*193+a+96
    if (grid[key]) return grid[key]>0
    grid[key]=-1
    const u=a*.25,w=b*.25
    if ((tidalStoneHeight(u,w) ?? 0)<.53) return false
    for (let i=0;i<obstacles.length;i++) {
      const o=obstacles[i]
      if ((u-o[0])**2+(w-o[1])**2 < (o[2]+1.16)**2) return false
    }
    if (!site.canStand?.(site.x-dirZ*u-dirX*w,site.z+dirX*u-dirZ*w,1.38)) return false
    grid[key]=1
    return true
  }
  // Search in distance order once per occupied cell. A rejected step cannot
  // leave the model, outfit and contact field at three different positions.
  const offsets: number[][]=[]
  for (let i=-20;i<=20;i++) for (let k=-20;k<=20;k++) offsets.push([i,k,i*i+k*k])
  offsets.sort((a,b)=>a[2]-b[2])
  const nearest = new Int32Array(grid.length)
  const sea = site.tidal!.tidalHall!.sea-site.y
  function constrain(m: Matrix4) {
    const e=m.elements,x=e[12],z=e[14]
    if (clear(x,z)) return
    const a=Math.round(x*4), b=Math.round(z*4), key=(b+80)*193+a+96
    let chosen=nearest[key]
    if (!chosen) {
      for (let j=0;j<offsets.length;j++) {
        const off=offsets[j]
        if (clear((a+off[0])*.25,(b+off[1])*.25)) { chosen=j+1; break }
      }
      nearest[key]=chosen
    }
    const u=chosen ? (a+offsets[chosen-1][0])*.25 : 0
    const w=chosen ? (b+offsets[chosen-1][1])*.25 : 0
    e[12]=u
    e[13]=sea+tidalStoneHeight(u,w)!
    e[14]=w
  }
  return {clear,constrain}
}

// Read back the Float32 pose actually submitted for this seat, after
// parenting riders. The frame includes the current wrapped world image.
export function placeShield(resident: Resident, pose: Matrix4, frame: Matrix4) {
  const e=pose.elements
  const p=resident.root.position.setFromMatrixPosition(pose).applyMatrix4(frame)
  const f=frame.elements
  const scale=Math.hypot(e[0],e[1],e[2])
  resident.root.rotation.y=Math.atan2(-(f[2]*e[0]+f[10]*e[2]),f[0]*e[0]+f[8]*e[2])
  resident.bounds.rx=resident.bounds.radius=scale*1.09
  resident.bounds.ry=.68*scale
  resident.bounds.rz=.72*scale
  resident.bounds.offsetY=.29*scale
  resident.gone=false
  return p
}
