export type Lot = {
  x: number; z: number; w: number; d: number; angle: number
  row: number; index: number; count: number
  use: 'tower' | 'garden' | 'house' | 'solar' | 'tanks'
}

// Test both pairs of local axes. Round districts have long rows turned at
// different angles, so axis-aligned footprints would lose whole streets.
function overlaps(a: Lot, b: Lot) {
  const dx = b.x-a.x, dz = b.z-a.z
  const c = Math.abs(Math.cos(a.angle-b.angle))
  const s = Math.abs(Math.sin(a.angle-b.angle))
  function separates(p: Lot, q: Lot) {
    const u = Math.cos(p.angle), v = Math.sin(p.angle)
    return 2*Math.abs(dx*u-dz*v)>p.w+c*q.w+s*q.d ||
      2*Math.abs(dx*v+dz*u)>p.d+s*q.w+c*q.d
  }
  return !separates(a,b) && !separates(b,a)
}

/** Shared with the grader. Coordinates are metres from the hub, with +Z
 * towards the arrival road. Width and depth span the whole plinth.
 * The door on the +Z face looks out onto the walk along each row. */
export function lots(): Lot[] {
  const result: Lot[] = [
    { x:72, z:-19, w:16, d:15, angle:0, row:0, index:0, count:1, use:'tower' },
  ]
  // The front doors line up with the avenue, leaving room for a footpath
  // between the airlocks and the guard rail. The back rows share the yard.
  for (const side of [-1,1]) for (const lane of [0,1]) {
    const count = lane ? 3 : 4
    for (let index=0;index<count;index++) result.push({
      x:side*(21+lane*15), z:58+12*index, w:11.8, d:12.9, angle:-side*Math.PI/2,
      row:side*(lane+1), index, count, use:'house',
    })
  }

  // Radial rows just outside the spiral. Leave the three avenues clear.
  // Snap centres before testing contact so peers agree at grazing corners.
  const snap = (v: number) => Math.round(v*1000)/1000
  for (const [row,count] of [[56,28],[70,36],[84,44],[98,52]]) {
    for (let index=0;index<count;index++) {
      const a = (index+0.5)*2*Math.PI/count
      const x = snap(row*Math.sin(a)), z = snap(row*Math.cos(a))
      const w = 10.4, d = 11.8
      const hx = Math.abs(Math.cos(a))*w/2 + Math.abs(Math.sin(a))*d/2
      const hz = Math.abs(Math.sin(a))*w/2 + Math.abs(Math.cos(a))*d/2
      if (Math.abs(z)-hz<11 || (z>0 && Math.abs(x)-hx<11)) continue
      const lot: Lot = { x,z,w,d,angle:a+Math.PI,row,index,count,use:'house' }
      if (result.some(other=>overlaps(lot,other))) continue
      if (row===56 && index%3===0) lot.use='garden'
      if (row===98 && z<0 && Math.abs(x)<40) lot.use=Math.abs(x)<15 ? 'tanks' : 'solar'
      result.push(lot)
    }
  }
  return result
}
