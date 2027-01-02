// Measure along the sling from its centre, then across it to either
// binding. The palm, the cords and the leaves share this curved surface.
export function slingRow(id:number,s:number) {
  const rise=s*s*(.22+.78*s*s), load=1-rise
  const width=.028+.194*Math.pow(Math.max(0,1-s*s),.77)
  const skew=.005*load*Math.sin(4*s+id)
  const height=(q:number)=>{
    const rim=q**4*(.046+.005*Math.sin(9*s+id))
    return .205*rise+load*(rim+.003*Math.sin(11*s+q*3+id))
  }
  return {width,skew,height,load}
}

/** Both the weave and the climber measure from the same pair of lashings.
 * Positions are in the slab frame. The sling sags at the top, while the
 * loose part of the cord gives most halfway between its two ends. */
export function lashing(id:number,u:number,v:number,h:number,deck:number,sag:number,upper:boolean) {
  const sign=Math.sign(v)
  const foot={u:upper ? -1.39 : -1.59,v:sign*(upper ? 1.1 : .54),h:deck+.009}
  const along=upper ? -.30 : -.50
  const ends=[-1,1].map(side=>{
    const s=along-side*sign*.104, row=slingRow(id,s)
    return {u:u+row.width+row.skew,v:v+sign*.68*s,h:h+row.height(1),drop:row.load*sag}
  })
  const top={u:(ends[0].u+ends[1].u)/2,v:v+sign*.68*along,h:(ends[0].h+ends[1].h)/2}
  const du=top.u-foot.u,dv=top.v-foot.v,dh=top.h-foot.h
  const length=Math.hypot(du,dv,dh), heading=Math.atan2(dv,du), pitch=Math.asin(dh/length)
  const count=Math.round(length/.104)
  function strand(side:number,t:number) {
    const end=ends[side<0 ? 0 : 1]
    const bend=4*t*(1-t)
    return {u:end.u*t+(1-t)*(foot.u-side*.065*Math.sin(heading)),
      v:end.v*t+(1-t)*(foot.v+side*.065*Math.cos(heading)),
      h:foot.h+t*(end.h-foot.h)-.026*bend, drop:t*end.drop, give:.019*bend}
  }
  function palm(x:number,z:number,load:number) {
    const row=slingRow(id,sign*(z-v)/.68)
    const centre=u+row.skew
    const q=Math.min(.96,(x-centre)/row.width)
    return {u:centre+q*row.width,h:h+row.height(q)-row.load*load*sag+.006}
  }
  return {foot,top,heading,pitch,length,count,strand,palm}
}
