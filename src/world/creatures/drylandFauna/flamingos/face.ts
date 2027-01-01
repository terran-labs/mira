import type { Group } from 'three/webgpu'
import { fixed } from '../../worldFauna/skin'
import { Sculpt, joint, sides, color, mix, smooth, type Coat } from '../../worldFauna/sculpt'
import type { Plumage } from './model'

const horn=color(0x241a2a),indigo=color(0x383142),ivory=color(0xffe1c8)
const coal=color(0x110e1b),peach=color(0xffab90),butter=color(0xffbc51)

/** The fleshy base runs back under the eye. Both mandibles follow
 * the hook, with a fine seam in the closed bill. */
export function* face(ctx:Coat,root:Group,head:Group,paint:Plumage) {
  const bill=joint(head,'bill tip',.128,-.099)
  const mask=new Sculpt(ctx,head,'Eyelids',false,fixed(root,head))
  const glass=new Sculpt(ctx,head,'Bill and amber eyes',true,fixed(root,head))
  glass.loft([
    [.011,.006,0,.026,.033],[.033,.01,0,.029,.034],[.054,.008,0,.027,.029],
    [.066,.0055,0,.025,.027],[.076,.001,0,.023,.026],[.084,-.004,0,.022,.025],[.09,-.01,0,.022,.024],
    [.098,-.021,0,.021,.023],[.102,-.03,0,.0206,.022],[.106,-.041,0,.02,.021],
    [.117,-.068,0,.0165,.017],[.124,-.09,0,.009,.011],[.128,-.099,0,.002,.004],
  ],(p,h,f,t)=>{
    const end=smooth(t-.028*h,.421,.493)
    const hornShade=mix(horn,indigo,.39+.33*h+.18*f*f)
    const base=mix(mix(paint.coral,peach,.68+.29*h),ivory,.71*smooth(h,-.28,1))
    return mix(mix(paint.blush,base,smooth(p.x,.032,.069)),hornShade,end)
  },{rings:9,nearRings:ctx.mobile ? 11 : 15,steps:ctx.mobile ? 2 : 3,grain:.15})
  const lids=sides.map(s=>{
    glass.loft([[.028,.004,.031*s,.0003],[.042,.003,.0324*s,.0008],[.056,.002,.029*s,.001],
      [.074,-.004,.026*s,.001],[.087,-.014,.024*s,.001],
      [.099,-.035,.021*s,.001],[.114,-.068,.017*s,.0009],[.126,-.093,.009*s,.0005]],
    horn,{rings:5,steps:2,near:'only'})
    glass.loft([[.054,.02,.024*s,.0003],[.061,.016,.027*s,.0012],
      [.073,.011,.023*s,.0003]],paint.ruff,{rings:6,steps:2,near:'only'})
    const x=.02,y=.014,z=.041*s
    // A single convex lens. The dark limbus surrounds a narrow amber
    // iris, with the pupil on the same surface right through its edge.
    glass.loft([
      [x,y,.036*s,.009],[x,y,.0435*s,.0104],[x,y,.0445*s,.0092],
      [x,y,.045*s,.0087],[x,y,.047*s,.0058],
      [x,y,.0473*s,.0052],[x,y,.0482*s,.003],[x,y,.0485*s,.0003],
    ],(_p,h,f,t)=>t<.36 ? paint.ruff : t<.65 ? butter : coal,
    {rings:9,nearRings:ctx.mobile ? 12 : 18,steps:1,axis:[1,0,0],near:true})
    glass.oval([x+.0024,y+.0022,z+.0074*s],[.00145,.0014,.00045],0xfff9df,0,6,'only')
    const lid=joint(head,'lid '+s,x,y,z)
    mask.over(fixed(root,lid))
    mask.oval([x,y+.006,z-.0016*s],[.0112,.0024,.009],paint.blush,0,ctx.mobile ? 8 : 10,'only')
    return lid
  })
  yield* mask.finishSteps()
  yield* glass.finishSteps()
  return {bill,blink(amount:number) {
    lids[0].rotation.x=1.03-2.601*amount
    lids[1].rotation.x=-1.03+2.601*amount
  }}
}
