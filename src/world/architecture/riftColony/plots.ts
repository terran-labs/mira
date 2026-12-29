import { lots, type Lot } from './lots'
import type { TownSite } from './roads'

export type Plot = Lot & { low: number; high: number }

/** A terrain triangle is planar. Its extrema inside a plot are at a plot
 * corner, an enclosed grid vertex, or where the boundary crosses a triangle
 * edge. The sampler splits cells along x+z, including across the world seam. */
export function surveyPlots(town: TownSite, ground: {
  heightAt(x: number, z: number): number
  data: {cell: number; size: number}
}): Plot[] {
  const {cell,size} = ground.data
  const cos = Math.cos(town.yaw), sin = Math.sin(town.yaw)
  const plots: Plot[] = []
  for (const lot of lots()) {
    const x = town.x+cos*lot.x+sin*lot.z, z = town.z+cos*lot.z-sin*lot.x
    const c = Math.cos(town.yaw+lot.angle), s = Math.sin(town.yaw+lot.angle)
    const w = lot.w/2, d = lot.d/2
    let low = Infinity, high = -Infinity
    function sample(a: number, b: number) {
      const y = ground.heightAt(x+a,z+b)-town.y
      low = Math.min(low,y)
      high = Math.max(high,y)
    }
    const gx = x+size/2, gz = z+size/2
    const r = Math.hypot(w,d)
    for (let i=Math.ceil((gx-r)/cell);i*cell<=gx+r;i++) {
      for (let j=Math.ceil((gz-r)/cell);j*cell<=gz+r;j++) {
        const a = i*cell-gx, b = j*cell-gz
        if (Math.abs(c*a-s*b)<=w && Math.abs(s*a+c*b)<=d) sample(a,b)
      }
    }
    function edge(a: number, b: number, dx: number, dz: number) {
      sample(a,b)
      sample(a+dx,b+dz)
      function cross(start: number, delta: number) {
        if (Math.abs(delta)<1e-9) return
        const end = start+delta
        for (let k=Math.ceil(Math.min(start,end)/cell);k*cell<Math.max(start,end);k++) {
          const t = (k*cell-start)/delta
          sample(a+t*dx,b+t*dz)
        }
      }
      cross(gx+a,dx)
      cross(gz+b,dz)
      cross(gx+gz+a+b,dx+dz)
    }
    for (const side of [-1,1]) {
      edge(-c*w+side*s*d,s*w+side*c*d,2*w*c,-2*w*s)
      edge(side*c*w-s*d,-side*s*w-c*d,2*d*s,2*d*c)
    }
    // Make the same choice on peers whose trig differs by a few ulps.
    if (lot.use==='house' && Math.round((high-low)*1000)>3000) continue
    plots.push({...lot,low,high})
  }
  return plots
}
