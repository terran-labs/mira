import { Vector3 } from 'three/webgpu'
import type { HeightSampler } from '../../terrain/sampler'
import { rootsOf, type Crossing, type Seat } from './site'
import type { CreatureGround } from '../pose'

interface Facet {
  a: Vector3
  b: Vector3
  c: Vector3
  det: number
}

// Only the buttresses rise above the bank in the walking strip. Bin their
// actual triangles once. Each foot then needs only its own cell and cannot
// miss the tip of a root between terrain samples.
export function crossingFloor(home: Crossing, sampler: Pick<HeightSampler,'heightAt'>) {
  const {x,z,dx,dz}=home
  const offset=sampler.heightAt(x,z)
  const cells = new Map<number,Facet[]>()
  const bin=(n:number)=>Math.floor(n*6)
  const key=(u:number,v:number)=>u*256+v
  function triangle(a:Vector3,b:Vector3,c:Vector3) {
    const det=(b.x-a.x)*(c.z-a.z)-(b.z-a.z)*(c.x-a.x)
    if (Math.abs(det)<1e-9) return
    const face={a,b,c,det}
    for(let u=bin(Math.min(a.x,b.x,c.x));u<=bin(Math.max(a.x,b.x,c.x));u++) {
      for(let v=bin(Math.min(a.z,b.z,c.z));v<=bin(Math.max(a.z,b.z,c.z));v++) {
        const k=key(u,v), list=cells.get(k)
        if (list) list.push(face)
        else cells.set(k,[face])
      }
    }
  }
  for(const grid of rootsOf(home.tree)) {
    for(let j=0;j<grid.length;j++) for(let i=0;i<grid[j].length;i++) {
      const p=grid[j][i], u=p.x-x, v=p.z-z
      p.set(dx*u+dz*v,p.y-offset,dx*v-dz*u)
      if(!i||!j) continue
      const a=grid[j-1][i-1]
      triangle(a,grid[j-1][i],p)
      triangle(a,p,grid[j][i-1])
    }
  }

  function floor(u:number,v:number) {
    let y=sampler.heightAt(x+dx*u-dz*v,z+dz*u+dx*v)-offset
    const list=cells.get(key(bin(u),bin(v)))
    if(list) for(const {a,b,c,det} of list) {
      const s=((u-a.x)*(c.z-a.z)-(v-a.z)*(c.x-a.x))/det
      const t=((v-a.z)*(b.x-a.x)-(u-a.x)*(b.z-a.z))/det
      if (s>=-1e-7 && t>=-1e-7 && s+t<=1.0000001) y=Math.max(y,a.y+s*(b.y-a.y)+t*(c.y-a.y))
    }
    return y
  }
  function forSeat(seat:Seat): CreatureGround {
    const c=Math.cos(seat.facing)*seat.scale,s=Math.sin(seat.facing)*seat.scale
    return (u,v)=>floor(seat.x+c*u-s*v,seat.z+s*u+c*v)/seat.scale
  }
  return { floor, offset, forSeat }
}
