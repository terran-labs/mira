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
  const eyes = joint(head,'eyes',.091,.038)
  const ears = joint(head,'ears',.044,.092)
  const nose = joint(head,'nose',.166,.005)
  const tail = joint(body,'tail1',-.188,.015)
  const brush = joint(tail,'tail2',-.153)
  // The grain the small desert mammals took: three times the default, so the strokes are fine
  // on an animal this size.
  const winter = { rings: 14, steps: 2, grain: 3, coat: .014 }
  const coat = new Sculpt(ctx,body,'Winter ruff')
  coat.loft([
    [-.228,.004,0,.037],[-.203,.002,0,.092,.084],[-.138,-.006,0,.124,.11],
    [-.06,-.009,0,.127,.114],[.025,-.006,0,.132,.117],[.092,.002,0,.144,.126],
    [.136,.024,0,.14,.129],[.178,.043,0,.117,.112],[.209,.052,0,.067,.075],
  // Tufts are scattered about each row of the loft, so two rows a station left bare bands
  // between them: up close the coat looked knitted. Three rows a station close the bands; two
  // fewer rings pay for most of them.
  ],white,{...winter,rings:12,steps:3})
  coat.finish()
  const mask = new Sculpt(ctx,head,'Fox cheeks')
  mask.loft([
    [-.068,0,0,.04],[-.028,.008,0,.101,.101],[.021,.014,0,.107,.116],
    [.069,.016,0,.09,.101],[.101,.016,0,.068,.077],[.129,.005,0,.039,.048],[.154,.005,0,.02,.026],
  ],(p,top,side) => mix(shadow,snow,.6+.37*top-.31*smooth(p.x,.073,.128)*Math.abs(side)),
  {...winter,rings:14,coat:.008})
  mask.loft([[.138,.012,0,.009,.017],[.156,.011,0,.016,.023],[.166,.005,0,.008,.014]],
    soot,{rings:8})
  mask.finish()
  const gaze = new Sculpt(ctx,eyes,'Fox eyes',true)
  const tufts = new Sculpt(ctx,ears,'Rounded ears')
  for (const s of sides) {
    // The cheek is .085 wide here and furred: an eye centred inside it showed as a speck, or
    // not at all from the side. It now sits on the cheek, a little larger. From thirty metres,
    // where the far level starts, it is about a pixel on a phone.
    gaze.oval([0,0,s*.088],[.017,.013,.012],0x090e18,.15,9,true)
    gaze.oval([.005,.004,s*.0985],[.003,.003,.002],0xebfeff,0,5)
    tufts.loft([[0,-.039,s*.067,.033,.031],[.002,.009,s*.076,.031,.028],
      [.002,.038,s*.081,.012,.012]],
    (p,top,side,t) => mix(snow,soot,smooth(p.x,.019,.033)*smooth(t,.16,.48)*.68),
    {...winter,rings:9,coat:.004})
  }
  tufts.finish()
  gaze.finish()
  const plume = new Sculpt(ctx,tail,'Brush base')
  // The broadest ring is on the hinge. Rounded ends tuck under the
  // opposite half so the sleeping curl keeps a full brush.
  plume.loft([[-.223,0,0,.031],[-.191,0,0,.069],[-.153,0,0,.079],
    [-.109,0,0,.077],[-.059,0,0,.067],[0,0,0,.052],[.046,0,0,.024]],
  white,{...winter,rings:11,coat:.019})
  plume.finish()
  const tip = new Sculpt(ctx,brush,'Snow brush')
  tip.loft([[-.175,0,0,.006],[-.146,0,0,.04],[-.1,0,0,.064],[-.049,0,0,.076],
    [0,0,0,.079],[.038,0,0,.069],[.07,0,0,.031]],white,{...winter,rings:11,coat:.019})
  tip.finish()

  const legs = [true,false].flatMap(front => sides.map(s => {
    const id = (front ? 'fore' : 'hind') + (s < 0 ? 'L' : 'R')
    const hip = joint(body,id,front ? .115 : -.128,-.027,s*.062)
    const knee = joint(hip,id+'Paw',front ? -.008 : .017,-.11)
    const thigh = new Sculpt(ctx,hip,'Furred thigh')
    thigh.loft([[0,.03,0,.052],[0,-.055,0,front ? .05 : .061,.049],
      [knee.position.x,-.128,0,.028,.027]],white,{...winter,rings:9,coat:.008})
    thigh.finish()
    const paw = new Sculpt(ctx,knee,'Furred paw')
    paw.loft([[0,.028,0,.029,.03],[0,-.018,0,.028,.027],
      [.008,-.069,0,.03,.031],[.048,-.076,0,.017,.028]],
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
      tail.rotation.y = .85*free*signed(p.tailSway)+1.62*curl
      brush.rotation.y = .4*free*signed(p.tailSway)+1.26*curl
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
