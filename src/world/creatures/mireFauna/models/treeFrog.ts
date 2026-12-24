import { Group, MathUtils, Vector3 } from 'three/webgpu'
import { Sculpt, color, joint, mix, sides, smooth } from '../../worldFauna/sculpt'
import type { MireBuilder, MireModel, TreeFrogPose } from './types'

const fern = color(0x4c922f), lime = color(0x97d64b), cream = color(0xfff3bc)
const toe = color(0xf6b454), moss = color(0x34532b)
const unit = (v: number) => MathUtils.clamp(v,0,1)

export const buildTreeFrog: MireBuilder<MireModel<TreeFrogPose>> = (ctx, scale = 1) => {
  const root = new Group()
  root.scale.setScalar(scale)
  const body = joint(root,'body')
  const head = joint(body,'head',.012,.005)
  const nose = joint(head,'nose',.021,.001)
  const eyes = joint(head,'eyes',.007,.008)
  const sac = joint(head,'throat',.005,-.006)
  sac.scale.setScalar(.39)
  const skin = { rings:16,steps:2,grain:.04 }
  const back = new Sculpt(ctx,body,'Leaf green back')
  back.loft([[-.028,-.002,0,.003],[-.021,0,0,.01,.011],[-.009,0,0,.013,.016],
    [.002,.002,0,.014,.017],[.012,.003,0,.012,.016],[.018,.004,0,.006]],
  (_p,top) => mix(mix(cream,fern,smooth(top,-.43,.01)),lime,smooth(top,.18,.98)),skin)
  const face = new Sculpt(ctx,head,'Cream lip')
  face.loft([[-.011,0,0,.005],[-.003,0,0,.012,.018],[.009,0,0,.012,.02],
    [.016,0,0,.008,.014],[.021,0,0,.003,.006]],
  (_p,top) => mix(cream,lime,smooth(top,-.21,.09)),skin)
  const gaze = new Sculpt(ctx,eyes,'Copper eyes',true)
  for (const s of sides) {
    back.tube([[-.023,-.002,s*.009,.0007],[-.008,-.002,s*.016,.0012],
      [.002,0,s*.017,.0012],[.013,.002,s*.016,.001]],cream,6)
    face.oval([.006,.006,s*.012],[.009,.009,.009],fern,0,8)
    gaze.oval([0,0,s*.0155],[.0068,.0067,.006],0xdca145,0,10)
    // Keep the pupil deep enough to survive the middle detail cutoff.
    gaze.oval([.001,0,s*.019],[.0056,.0026,.0039],0x152725,0,8)
    gaze.oval([.003,.002,s*.0215],[.001,.001,.001],cream,0,5)
    face.oval([.017,.005,s*.005],[.001,.0008,.001],moss,0,5)
  }
  back.finish()
  face.finish()
  gaze.finish()
  const throat = new Sculpt(ctx,sac,'Calling sac')
  throat.loft([[-.015,-.005,0,.003],[-.009,-.009,0,.012,.013],[0,-.011,0,.015,.016],
    [.01,-.009,0,.011,.012],[.015,-.005,0,.004]],
  (_p,top) => mix(toe,cream,smooth(top,-.88,.45)),skin)
  throat.finish()
  // Sculpt normally culls anything narrower than 11 mm at distance. Build the
  // leg segments in a larger local frame so the far silhouette keeps its knees.
  function segment(pivot: Group, name: string, rows: number[][], shade: typeof lime) {
    const limb = new Sculpt(ctx,pivot,name)
    limb.loft(rows.map(row => row.map(v => 3*v)),shade,{...skin,rings:9})
    const anchor = limb.finish()
    anchor.scale.setScalar(1/3)
    anchor.updateMatrix()
  }
  const legs = [true,false].flatMap(front => sides.map(s => {
    const id = (front ? 'fore' : 'hind') + (s < 0 ? 'L' : 'R')
    const hip = joint(body,id,front ? .007 : -.02,-.002,s*.011)
    const knee = joint(hip,id+'Knee',front ? -.012 : .021,-.004,s*.012)
    const foot = joint(knee,id+'Foot',front ? .021 : -.026,-.011,s*.006)
    const size = front ? .005 : .009
    segment(hip,'Folded limb',[[0,0,0,size*.66],[knee.position.x*.53,0,s*.007,size],
      [knee.position.x,-.004,s*.012,size*.7]],fern)
    segment(knee,'Spring shank',[[0,0,0,.004],[foot.position.x*.53,-.005,s*.003,front ? .004 : .0055],
      [foot.position.x,-.011,s*.006,.003]],lime)
    const web = new Sculpt(ctx,foot,'Climbing discs')
    web.oval([.002,0,0],[.005,.002,.004],lime,0,6)
    const digits = front ? 4 : 5
    for (let k=0;k<digits;k++) {
      const a = (k/(digits-1)-.5)*2.12
      const x = .014*Math.cos(a), z = s*.013*Math.sin(a)
      web.tube([[.001,0,0,.001],[x*.54,.0007,z*.58,.0008],[x,0,z,.0008]],lime,5,1)
      web.oval([x,0,z],[.002,.0009,.0019],toe,0,5)
    }
    web.finish()
    return {front,s,hip,knee,foot}
  }))
  return {root,model:{
    length:.061,stand:.019,nose,halfExtents:new Vector3(.037,.023,.046),
    pose(p) {
      const phase = unit(p.leap), stretch = Math.sin(Math.PI*phase)
      const cling = unit(p.cling)*(1-stretch), crouch = unit(p.crouch)*(1-stretch)
      const pitch = .36*Math.sin(phase*2*Math.PI)+1.29*cling
      body.rotation.z = pitch
      body.position.y = -.003*crouch
      head.rotation.set(0,-MathUtils.clamp(p.headYaw,-.51,.51),
        -.39*cling-MathUtils.clamp(p.headPitch,-.46,.46),'ZYX')
      eyes.scale.y = 1-.94*unit(p.blink)
      const voice = unit(p.call)
      head.position.y = .005+.009*voice
      head.rotation.z += .22*voice
      sac.scale.setScalar(.39+.61*voice)
      for (const {front,s,hip,knee,foot} of legs) {
        const extend = front ? stretch : -stretch
        hip.rotation.set(-s*.38*cling,-s*.36*cling,(front ? 2.57 : -2.68)*stretch)
        knee.rotation.z = -hip.rotation.z+.22*extend+.31*crouch
        foot.rotation.z = -.31*crouch-.16*extend
        foot.rotation.y = s*(front ? -.28 : .21)*cling
      }
    },
  }}
}
