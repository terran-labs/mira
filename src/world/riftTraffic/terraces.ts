import { wrapCoord } from '../../../shared/wrap'
import { lots } from '../architecture/riftColony/lots'
import { MAX_CUT_FILL, SIDE_GRADE } from '../architecture/siteGrading'
import type { TerrainData } from '../terrain/generate'
import { townAxis, type Point } from './tracks'

const footprints = lots()
const radius = 108

/** A street stays level until the cut or fill beneath an outer lot would
 * exceed ten metres. Carry that limit back across neighbouring cells so
 * adjacent houses step up together. Work in a small, unwrapped town grid. */
export function terraces(data: TerrainData, town: Point, yaw: number,
  heights: Float32Array, road: Float32Array, protect: (x:number,z:number)=>boolean) {
  const { cell, size, resolution: n } = data
  const span = Math.ceil((radius + MAX_CUT_FILL / SIDE_GRADE + cell) / cell)
  const width = span * 2 + 1, count = width * width
  const cells = new Int32Array(count)
  const lower = new Float64Array(count).fill(-Infinity)
  const upper = new Float64Array(count).fill(Infinity)
  const u = Math.cos(yaw), v = Math.sin(yaw)
  const x0 = Math.round((town.x + size/2) / cell)
  const z0 = Math.round((town.z + size/2) / cell)
  const rises = new Float64Array(count)
  let low = Infinity, high = -Infinity
  const axis = townAxis(town)
  for (let i = 0; i < count; i++) {
    const x = (i%width - span)*cell, z = (Math.floor(i/width) - span)*cell
    const k = ((z0 + z/cell + n-1)%(n-1))*n + (x0 + x/cell + n-1)%(n-1)
    cells[i] = k
    const r = Math.hypot(x,z)
    rises[i] = SIDE_GRADE / Math.SQRT2
    if (r > radius) continue
    const h = data.heights[k]
    low = Math.min(low,h)
    high = Math.max(high,h)
    lower[i] = h - MAX_CUT_FILL
    upper[i] = h + MAX_CUT_FILL
    const a = x*u - z*v, b = x*v + z*u
    const avenue = Math.abs(b) < 14 || (b >= 0 && Math.abs(a) < 14)
    rises[i] = avenue ? .13 : .22
  }
  // A vertex can belong to several neighbouring lots. Reserve all the
  // triangles supporting each floor, including the rotated corner cells.
  for (const lot of footprints) {
    const x = lot.x*u + lot.z*v, z = lot.z*u - lot.x*v
    const c = Math.cos(lot.angle+yaw), s = Math.sin(lot.angle+yaw)
    const reach = Math.hypot(lot.w,lot.d)/2 + cell*Math.SQRT2
    for (let j=Math.ceil((z-reach)/cell); j<=(z+reach)/cell; j++) {
      for (let k=Math.ceil((x-reach)/cell); k<=(x+reach)/cell; k++) {
        const dx=k*cell-x, dz=j*cell-z
        if (Math.abs(dx*c-dz*s)>lot.w/2+cell || Math.abs(dx*s+dz*c)>lot.d/2+cell) continue
        const i=(j+span)*width + k+span
        if (i>=0 && i<count && Number.isFinite(lower[i])) rises[i]=.075
      }
    }
  }
  function meet(i:number,j:number) {
    const step=cell*Math.min(rises[i],rises[j])
    lower[i]=Math.max(lower[i],lower[j]-step)
    upper[i]=Math.min(upper[i],upper[j]+step)
  }
  for (let i=0;i<count;i++) {
    if (i%width) meet(i,i-1)
    if (i>=width) meet(i,i-width)
  }
  for (let i=count-1;i>=0;i--) {
    if (i%width<width-1) meet(i,i+1)
    if (i<count-width) meet(i,i+width)
  }
  for (let i=0;i<count;i++) {
    const k=cells[i], x=(i%width-span)*cell, z=(Math.floor(i/width)-span)*cell
    const edge=Math.hypot(x,z)-radius
    if (edge>MAX_CUT_FILL/SIDE_GRADE+cell) continue
    if (protect(wrapCoord(town.x+x,size),wrapCoord(town.z+z,size))) continue
    const natural=data.heights[k]
    // The public town uses the surveyed three benches. Blend their
    // changes of level across the street instead of cutting vertical steps.
    const blend=(d:number)=>Math.max(0,Math.min(1,.5+d/30))
    const target=axis===undefined ? (low+high)/2 : 18.84-.78*blend(x+64)-2.42*blend(x-44)
    const floor=lower[i]>upper[i] ? (lower[i]+upper[i])/2 : Math.min(upper[i],Math.max(lower[i],target))
    const y=Math.max(natural-MAX_CUT_FILL,Math.min(natural+MAX_CUT_FILL,floor))
    const limit=Math.max(0,edge)*SIDE_GRADE
    const next=y+Math.max(-limit,Math.min(limit,heights[k]-y))
    heights[k]=next
    // Check both rails of the whole approach, including every triangle
    // that touches the 18 m deck. Trucks alone use a narrower strip.
    const entry=Math.abs(x*u-z*v)<9+cell*Math.SQRT2 && x*v+z*u>=0
    if (entry && edge<=0) road[k]=Math.min(road[k],8)
    else if (edge<=0 || next!==natural) road[k]=Math.min(road[k],Math.max(9,edge))
  }
}
