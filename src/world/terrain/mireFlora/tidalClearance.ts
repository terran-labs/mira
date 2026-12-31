import type { Matrix4 } from 'three/webgpu'
import { boulders, formations, TIDAL_TOTEMS, GECKO_SIGNS } from '../caves/tidalProps'
import { isSafeDriveLane, tidalStoneHeight } from '../caves/tidalClub'
import type { Circle } from './geckoSites'
import { MAX_CROWD, type Resident } from './geckoWildlife'

const obstacles = [
  ...formations.map(f=>[f.x,f.z,f.r+.18]),
  ...boulders.map(([x,z,w,,d])=>[x,z,Math.max(w,d)]),
  ...TIDAL_TOTEMS.map(p=>[p.x,p.z,.42]),
  ...GECKO_SIGNS.map(p=>[p.x,p.z,.22]),
  [0,-5.1,2.38], [-13.9,-13.2,2.6], [-10.6,-8,2.25],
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
    // Keep the whole cell off the entrance and the driving ring after projection.
    if (isSafeDriveLane(u,w,.18)) return false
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
  function project(m: Matrix4) {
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
  // Nearest valid cells can lie on opposite sides of a pillar. Walk to
  // the projected goal, sliding along a free axis if the diagonal is
  // blocked. A subcell step touches only the four cells tested here.
  // Both LODs share history so a crossfade cannot advance a seat twice.
  const previous=new Float64Array(3*MAX_CROWD).fill(NaN)
  function constrain(m: Matrix4, seat?:number, beat=0) {
    project(m)
    if (seat===undefined) return
    const k=3*seat, e=m.elements
    const x=previous[k], z=previous[k+1], last=previous[k+2]
    if (Number.isFinite(last)) {
      const dx=e[12]-x, dz=e[14]-z
      const step=Math.min(.24,Math.abs(beat-last)*3.5)
      const ratio=Math.min(1,step/Math.max(1e-7,Math.hypot(dx,dz)))
      let u=Math.fround(x+dx*ratio), w=Math.fround(z+dz*ratio)
      if (!clear(x,w)) w=z
      if (!clear(u,z)) u=x
      if (!clear(u,w)) {
        if (Math.abs(dx)>Math.abs(dz)) w=z
        else u=x
      }
      if (Math.abs(u-e[12])+Math.abs(w-e[14])>1e-5) {
        e[12]=u
        e[13]=sea+tidalStoneHeight(u,w)!
        e[14]=w
      }
    }
    previous[k]=Math.fround(e[12])
    previous[k+1]=Math.fround(e[14])
    previous[k+2]=beat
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
