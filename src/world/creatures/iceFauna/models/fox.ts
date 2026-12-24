import { Group, Vector3 } from 'three/webgpu'
import { Sculpt, joint, sides, color, mix, smooth, type Paint } from '../../worldFauna/sculpt'
import { look, signed, unit } from './face'
import type { FoxPose, IceBuilder } from './types'

const snow = color(0xfff9ef), shadow = color(0xb6c8da), soot = color(0x27313d)
const white: Paint = (_p,top) => mix(shadow,snow,.64+.34*top)

export const buildFox: IceBuilder<FoxPose> = (ctx, scale = 1) => {
  const root = new Group()
  root.scale.setScalar(scale)
  const body = joint(root,'body')
  const head = joint(body,'head',.154,.052)
  const eyes = joint(head,'eyes',.106,.034)
  const ears = joint(head,'ears',.045,.083)
  const nose = joint(head,'nose',.195,.002)
  const tail = joint(body,'tail1',-.188,.015)
  const brush = joint(tail,'tail2',-.153)
  const winter = { rings: 16, steps: 2, grain: 2.2, coat: .014 }
  const coat = new Sculpt(ctx,body,'Winter ruff')
  coat.loft([
    [-.221,.004,0,.019],[-.195,.003,0,.069,.07],[-.137,.002,0,.099,.09],
    [-.055,.001,0,.1,.094],[.04,.003,0,.107,.098],[.108,.012,0,.119,.105],
    [.15,.034,0,.112,.102],[.182,.055,0,.09,.085],[.217,.061,0,.034],
  ],white,winter)
  coat.finish()
  const mask = new Sculpt(ctx,head,'Fox cheeks')
  mask.loft([
    [-.064,.002,0,.023],[-.027,.012,0,.083,.08],[.028,.019,0,.093,.099],
    [.082,.018,0,.081,.086],[.123,.01,0,.045,.058],[.158,0,0,.029,.033],[.18,.003,0,.014,.019],
  ],(p,top,side) => mix(shadow,snow,.6+.37*top-.31*smooth(p.x,.073,.128)*Math.abs(side)),
  {...winter,rings:14,coat:.008})
  mask.oval([.181,.006,0],[.014,.0108,.0108],soot,0,8)
  mask.finish()
  const gaze = new Sculpt(ctx,eyes,'Fox eyes',true)
  const tufts = new Sculpt(ctx,ears,'Rounded ears')
  for (const s of sides) {
    gaze.oval([0,0,s*.069],[.012,.0105,.0105],0x131f2a,.15,9)
    gaze.oval([.005,.004,s*.077],[.003,.003,.002],0xebfeff,0,5)
    tufts.loft([[0,-.026,s*.047,.033,.031],[0,.013,s*.054,.033,.029],
      [.002,.043,s*.06,.023,.022],[.002,.055,s*.061,.008,.008]],
    (p,top,side,t) => mix(snow,soot,smooth(p.x,.019,.033)*smooth(t,.16,.48)*.68),
    {...winter,rings:9,coat:.004})
  }
  tufts.finish()
  gaze.finish()
  const plume = new Sculpt(ctx,tail,'Brush base')
  plume.loft([[-.199,0,0,.009],[-.166,0,0,.055],[-.127,0,0,.067],[-.063,0,0,.061],
    [0,0,0,.047],[.043,0,0,.01]],white,{...winter,rings:11,coat:.019})
  plume.finish()
  const tip = new Sculpt(ctx,brush,'Snow brush')
  tip.loft([[-.156,0,0,.006],[-.13,0,0,.035],[-.085,0,0,.058],[-.038,0,0,.067],
    [0,0,0,.063],[.041,0,0,.012]],white,{...winter,rings:11,coat:.019})
  tip.finish()

  const legs = [true,false].flatMap(front => sides.map(s => {
    const id = (front ? 'fore' : 'hind') + (s < 0 ? 'L' : 'R')
    const hip = joint(body,id,front ? .115 : -.128,-.027,s*.059)
    const knee = joint(hip,id+'Paw',front ? -.012 : .022,-.096)
    const thigh = new Sculpt(ctx,hip,'Furred thigh')
    thigh.loft([[0,.044,0,.037],[0,-.029,0,front ? .045 : .055,.042],
      [knee.position.x,-.113,0,.027,.026]],white,{...winter,rings:9,coat:.008})
    thigh.finish()
    const paw = new Sculpt(ctx,knee,'Furred paw')
    paw.loft([[0,.026,0,.017],[0,-.033,0,.029,.024],
      [.001,-.082,0,.028,.028],[.051,-.092,0,.017,.026]],
    (p) => mix(shadow,snow,smooth(p.y,-.118,-.048)),{...winter,rings:9,coat:.004})
    paw.finish()
    return {front,s,hip,knee}
  }))
  return { root, model: {
    length: .85, stand: .233, nose, halfExtents: new Vector3(.52,.25,.14),
    pose(p) {
      const curl = unit(p.curl), free = 1-curl
      const leap = free*unit(p.pounce), crouch = free*unit(p.crouch)+curl
      const bow = free*unit(p.playBow), gait = free*unit(p.gait)
      const bound = smooth(gait,.5,1)
      body.position.y = -.088*crouch - .049*bow
      body.rotation.z = -.37*bow - .48*leap + .1*bound*Math.sin(p.stride)
      look(head,eyes,p,.73,.29*bow-.36*leap-.21*curl)
      head.rotation.y = free*head.rotation.y - 2.46*curl
      head.position.set(.154-.061*curl,.052-.045*curl, .078*curl)
      ears.rotation.z = .21-.49*unit(p.ears)+.67*curl
      tail.rotation.z = free*(-.21-.98*signed(p.tailLift))-.52*bow
      tail.rotation.y = .85*free*signed(p.tailSway)+1.31*curl
      brush.rotation.y = .4*free*signed(p.tailSway)+1.44*curl
      brush.rotation.z = free*(.15-.38*signed(p.tailLift))
      for (const {front,s,hip,knee} of legs) {
        const phase = p.stride + (front ? 0 : Math.PI) + (s < 0 ? Math.PI*(1-bound) : 0)
        const fold = crouch + (front ? bow : 0)
        const swing = Math.sin(phase)*gait
        const bend = (front ? -1 : 1)*(.88*fold+.42*gait*Math.max(0,Math.cos(phase)))
        hip.rotation.z = bend + .72*swing + (front ? 1.43 : -1.02)*leap
        hip.rotation.x = s*(.31*leap+.14*curl)
        knee.rotation.z = -2.1*bend - .24*swing
      }
    },
  } }
}
