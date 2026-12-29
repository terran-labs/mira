import * as T from 'three/webgpu'
import { attribute, mix as blend, uniform, uv, vec2, vec3, texture, positionGeometry, smoothstep } from 'three/tsl'
import { lodDitherKeep } from '../../lod/lodFadeNode'
import { useRoughEnvironment } from '../vegBlend'
import { fixed, strand, type Hold } from '../../creatures/worldFauna/skin'
import { useHeadlightsOnly } from '../../creatures/worldFauna/coatLight'
import { Sculpt, scenery, joint, color, mix, smooth, sides, type Coat, type Socket, type Paint } from '../../creatures/worldFauna/sculpt'
import { animalOutput } from '../../../fx/post/animalHistory'
import { mossLight } from './geckoLight'
import { hotExposureNode } from '../../../vehicles/skins/hotExposure'

const V = T.Vector3

/** Staggered rows of scales. The same relief is mip filtered away as the animal recedes. */
export function geckoPalette(mobile: boolean) {
  const n = 128, pixels = new Uint8Array(n*n*4)
  const map = new T.DataTexture(pixels, n, n)
  map.wrapS = map.wrapT = T.RepeatWrapping
  map.magFilter = T.LinearFilter
  map.minFilter = T.LinearMipmapLinearFilter
  map.generateMipmaps = true
  map.needsUpdate = true
  const iris = new Uint8Array(n*n*4)
  const lens = new T.DataTexture(iris,n,n)
  lens.magFilter = T.LinearFilter
  lens.minFilter = T.LinearMipmapLinearFilter
  lens.generateMipmaps = true
  lens.needsUpdate = true
  // Warm the final material under cover, then fill its two small maps in slices.
  function* paintSteps() {
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      if (!x && y%8 === 0) yield
      const a = (x + 4 * (Math.floor(y/8) % 2)) % 8 - 3.5, b = y % 8 - 3.5
      const shade = 248 - 61 * smooth(Math.hypot(a, b), 1, 4.8)
      pixels.set([shade, shade, shade, 255], (y*n+x)*4)
    }
    // Paint flecks across the scales, independent of the triangles beneath.
    for (let j = 0; j < 11; j++) {
      const cx = (j*43+9)%n, cy = (j*j*29+11)%n, r = 3+j%5
      for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) {
        const i = 4*(((y+cy+n)%n)*n+(x+cx+n)%n)
        pixels[i+3] = Math.round(255*smooth(Math.hypot(x,y),r-1,r))
      }
    }
    const gold = color(0xffb74d), rim = color(0x083c38), black = color(0x030c15), white = color(0xffffff)
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      if (!x && y%8 === 0) yield
      const a = (x/64-1)*1.5, b = (y/64-1)*1.5, r = Math.hypot(a,b), angle = Math.atan2(b,a)
      const ray = .25*Math.sin(41*angle+2*r)+.16*Math.sin(67*angle-r)
      const tint = mix(gold,sea,.52+.38*b+ray)
      tint.lerp(rim,smooth(r,.84,.97))
      tint.lerp(black,1-smooth(Math.hypot(a*2.6,b),.66,.71))
      tint.lerp(white,1-smooth(Math.hypot(a-.23,b-.4),.11,.15))
      tint.lerp(dorsal, smooth(r,.97,1.055))
      iris.set([255*tint.r,255*tint.g,255*tint.b,255],4*(y*n+x))
    }
    map.needsUpdate = lens.needsUpdate = true
  }
  const fur = scenery(new T.MeshStandardNodeMaterial({ name: 'Mire scales',
    roughness: .97, bumpMap: mobile ? null : map, bumpScale: .00032 }), mobile)
  useRoughEnvironment(fur)
  const polished = scenery(new T.MeshStandardNodeMaterial({ name: 'Gecko eyes', vertexColors: true, roughness: .16 }), mobile)
  // Each skinned mesh supplies its singer's throat pressure and colour.
  const quiet = new T.Vector4(0,0,0,0)
  const voice = uniform(quiet).onObjectUpdate(({object}) => object?.userData.geckoVoice ?? quiet)
  const pressure = uniform(0).onObjectUpdate(({object}) => Number(object?.userData.geckoRoot?.pressure ?? 0))
  const white = new T.Vector3(1,1,1)
  const dye = uniform(white).onObjectUpdate(({object}) => object?.userData.geckoRoot?.dye ?? white)
  const pigment = attribute<'vec3'>('color','vec3')
  const scales = texture(map,uv())
  const coat = blend(scales.rgb,vec3(2.9,.62,.085),scales.a.oneMinus().mul(pigment.g.sub(pigment.r).mul(2).clamp(0,1)))
  // A crease in the skin follows the hinge. Its edges stay inside the silhouette.
  const p = positionGeometry
  const line = p.y.sub(.264).sub(smoothstep(.53,.585,p.x).oneMinus().mul(.005)).abs()
  const lip = smoothstep(.001,.0038,line).oneMinus().mul(smoothstep(.515,.56,p.x))
  const pit = p.x.sub(.708).pow(2).add(p.z.abs().sub(.082).pow(2))
  const nostril = smoothstep(.00005,.00019,pit).oneMinus().mul(smoothstep(.30,.314,p.y))
  // The batch merges middle and far eyes into the coat. A separate UV tile
  // keeps the same iris and catchlight even on a very small ring of vertices.
  const eye = uv().x.lessThan(-4)
  const lensUV = eye.select(uv().add(vec2(8,0)),uv())
  const closed = uniform(0).onObjectUpdate(({object}) => Number(object?.userData.geckoRoot?.closed ?? 0))
  const lidLine = lensUV.y.sub(.46).sub(lensUV.x.sub(.5).abs().pow(2).mul(.56)).abs()
  // The clear window and the coloured lid share the same dome on every tier.
  const tones = [0xffa339,0xffd665,0xe87841,0x6fe1ad].map(hex=>new T.Vector3().fromArray(new T.Color(hex).toArray()))
  const tone = uniform(tones[0]).onObjectUpdate(({object}) => tones[(object?.userData.geckoRoot?.iris ?? 0)%tones.length])
  const rim = smoothstep(.309,.351,lensUV.sub(.5).length())
  const base = texture(lens,lensUV).rgb
  const rays = base.r.max(base.g)
  const tint = blend(tone.mul(rays),base,smoothstep(.6,.9,base.b.min(base.r)))
  const lid = blend(vec3(.019,.34,.122),vec3(.058,.23,.122),smoothstep(3.5,5,dye.x)).mul(dye)
  const blink = smoothstep(.008,.041,lidLine).mul(.94).add(.06)
  const irisColor = blend(tint,lid.mul(blink.sub(1).mul(closed).add(1)),rim.max(closed))
  // U measures distance along each loft. Only the trunk reaches this tile.
  // The legs start again at zero, even where the elbows cross the flanks.
  const trunk = uv().x.greaterThan(3).select(1,0)
  const side = smoothstep(.05,.31,p.x.add(.065).abs()).oneMinus().mul(smoothstep(.15,.31,p.y).oneMinus()).mul(trunk)
  const stretch = side.mul(pressure)
  // Dye only the jade stripes. Cream bellies, eyes and lanterns keep their own colour.
  const stripe = smoothstep(.05,.28,pigment.g.sub(pigment.r))
  const skin = coat.mul(blend(vec3(1),dye,stripe)).mul(lip.mul(.74).add(nostril.mul(.93)).oneMinus())
  // Jade has almost no red. On warm coats take the stripe brightness
  // from green instead. Never amplify red at the edge of the cream belly.
  const copper = smoothstep(3.5,5,dye.x).mul(stripe)
  const dyed = vec3(pigment.g.mul(.17),pigment.g.mul(.68),pigment.b).mul(skin)
  const albedo = blend(pigment.mul(skin),dyed,copper).mul(stretch.mul(.65).add(1))
  fur.colorNode = eye.select(irisColor,albedo.min(.82))
  // Radiance fades to zero before the pouch meets the jaw. Scales cast tiny shadows across it.
  const radial = p.x.sub(.35).div(.151).abs().pow(2).add(p.z.div(.143).abs().pow(2))
  const pouch = smoothstep(.01,1,radial).oneMinus().mul(smoothstep(.14,.24,p.y).oneMinus())
  const patch = p.x.add(.065).div(.22).abs().pow(2).add(p.z.div(.16).abs().pow(2))
  const flash = smoothstep(.9,1,pressure).mul(trunk).mul(smoothstep(0,1,patch).oneMinus())
    .mul(smoothstep(.065,.16,p.y).oneMinus())
  const warm = vec3(1,.48,.12).mul(flash).mul(scales.r.pow(2)).mul(.36)
  const moss = mossLight()
  const day = warm.add(voice.xyz.mul(pouch).mul(scales.r.pow(2)).mul(voice.w.min(1).mul(1.38).add(.11))).mul(.24)
  // Reflect from the patterned skin, leaving the mouth crease dark. The
  // amber spreads up the sides instead of outlining the underside.
  // Voices normally occupy [0,1]. The shared phrase lifts only the
  // soloist above that range, holding the colour through a long note.
  const featured = smoothstep(1,2,voice.w)
  const soloLight = voice.xyz.mul(scales.r).mul(pigment.g.mul(.60).add(pouch.mul(.62))).mul(featured).mul(hotExposureNode())
  const wash = moss.light.mul(pigment.max(0).sqrt().add(.09)).mul(skin)
  const warmth = smoothstep(.91,1,pressure).mul(trunk).mul(smoothstep(.02,.145,p.y).oneMinus())
    .mul(smoothstep(.035,.24,p.x.add(.065).abs()).oneMinus())
  const bellyLight = vec3(1,.51,.15).mul(warmth).mul(scales.r).mul(.16).mul(hotExposureNode())
  // The white fleck in the texture disappears in the first few mip levels.
  // Reflect the moss in the iris and retain one wet point on the cornea.
  const fleck = smoothstep(.028,.083,lensUV.sub(vec2(.577,.633)).length()).oneMinus()
  const catchlight = vec3(fleck.mul(1.08).mul(hotExposureNode()).mul(moss.night).mul(closed.oneMinus()))
  const reflection = moss.light.mul(blend(base.r.mul(.44).add(base.g.mul(.12)),irisColor.g.mul(.26),rim.max(closed))).add(catchlight)
  const cornea = irisColor.mul(.35).mul(moss.night.oneMinus()).add(reflection)
  fur.emissiveNode = eye.select(cornea,day.mul(moss.night.oneMinus()).add(wash).add(soloLight.mul(moss.night)).add(bellyLight.mul(moss.night)))
  polished.emissiveNode = reflection
  const fade = uniform(1).onObjectUpdate(({object}) => Number(object?.userData.geckoRoot?.fade ?? 1))
  fur.maskNode = polished.maskNode = lodDitherKeep(fade)
  polished.colorNode = irisColor
  polished.roughnessNode = smoothstep(.29,.37,uv().sub(.5).length()).mul(.77).add(.18).max(closed)
  fur.outputNode = polished.outputNode = animalOutput
  useHeadlightsOnly(fur); useHeadlightsOnly(polished)
  return { fur, polished, moss, paintSteps, dispose() { lens.dispose(); map.dispose(); fur.dispose(); polished.dispose() } }
}

// The head runs from .27 to .77. The widest section is .42 across and .23 deep.
const profile = [
  [-.87,.085,.49,0],[-.925,.074,.535,.022],[-1.03,.062,.53,.031],[-1.12,.055,.44,.041],
  [-1.13,.062,.31,.052],[-1.055,.08,.17,.065],[-.93,.097,.073,.079],[-.76,.117,.021,.093],
  [-.56,.134,0,.104,.112],[-.39,.15,0,.116,.143],[-.29,.159,0,.126,.164],
  [-.23,.162,0,.132,.171],[-.17,.165,0,.138,.176],[-.115,.168,0,.143,.18],
  [-.06,.172,0,.147,.182],[0,.177,0,.148,.18],[.07,.184,0,.144,.175],[.14,.193,0,.135,.164],
  [.21,.218,0,.124,.14],[.27,.252,0,.107,.124],[.34,.283,0,.106,.163],
  [.435,.295,0,.106,.21],[.51,.298,0,.099,.194],[.57,.298,0,.09,.164],
  [.665,.292,0,.077,.126],[.722,.29,0,.067,.109],[.758,.29,0,.057,.085],[.776,.286,0,.042,.059],[.783,.278,0,.022,.034],[.784,.262,0,0],
]
// The far loft retains alternate sections. Subdivide just the curling end
// so it keeps every bend and the other tiers get a smooth arc between bones.
const outline = profile.flatMap((b,i) => {
  if (i>=8) return [b]
  const a=profile[Math.max(0,i-1)], c=profile[i+1], d=profile[i+2]
  return [b,b.map((v,k)=>(9*(v+c[k])-a[k]-d[k])/16)]
})
const dorsal = color(0x24ad68), jade = color(0x04564e), sea = color(0x64ffd7), cream = color(0xecffbb)
const paint: Paint = (p, top, flank, t) => {
  const row = t*(outline.length-1)
  t = (row<16 ? row*.5 : row-8)/(profile.length-1)
  const band = Math.sin(t * 59 + 1.4 * flank + .62 * Math.sin(8*flank))
  const skin = mix(jade, dorsal, .5 + .42 * band + .18 * top)
  const stripe = Math.abs(top - .45 - .14 * Math.sin(t * 38))
  skin.lerp(sea, .28 * (1 - smooth(stripe, .01, .39)))
  if (top < -.42) skin.lerp(sea,.45*(1-smooth(Math.abs(p.x-.35),.015,.133)))
  return skin.lerp(cream, .79*(1 - smooth(top, -.69, -.12)))
}

export function* sculptGecko(ctx: Coat) {
  const root = new T.Group()
  root.userData.bellyShade = true
  root.name = 'Mire gecko'
  const hips = joint(root, 'hips', -.29,.159)
  const belly = joint(hips, 'belly', .225,.058)
  const chest = joint(hips, 'chest', .43,.034)
  const neck = joint(chest, 'neck', .13,.059)
  const skull = joint(neck, 'skull', .09,.04)
  const jaw = joint(skull, 'jaw', .105,-.022)
  const sac = joint(neck, 'pouch', .092,-.06)
  const tail = [hips]
  for (const i of [8,6,4,2]) {
    const a = profile[i], b = profile[i+2]
    tail.push(joint(tail.at(-1)!, 'tail', a[0]-b[0], a[1]-b[1], a[2]-b[2]))
  }
  const legs = sides.flatMap(side => sides.map(end => {
    const x = end > 0 ? .14 : -.29
    const socket: Socket = { at: new V(x,.141,side*.15), way: new V(0,-.22,side), along: .082, across: .067 }
    const shoulder = joint(end > 0 ? chest : hips, 'shoulder', 0,.141-(end > 0 ? .193 : .159),side*.15)
    const elbow = joint(shoulder,'elbow',-end*.105,-.023,side*.161)
    const foot = joint(elbow,'foot',end*.18,-.092,side*.025)
    return { socket, side, end, x, shoulder, elbow, foot }
  }))
  // Blend down the spine, then split the lower snout and throat from the skull.
  const cut = (bone: T.Object3D, x: number, soft: number) => ({ bone, at: new V(x,0,0), way: new V(1,0,0), soft })
  const spine = strand(root,tail[4],[cut(tail[3],-1.08,.085),cut(tail[2],-.94,.13),
    cut(tail[1],-.65,.16),cut(hips,-.42,.14),cut(chest,-.08,.2),cut(neck,.21,.09),cut(skull,.34,.075)])
  const body: Hold = {
    root, bones: [...spine.bones,sac,jaw,belly],
    weigh(p,amount,shares) {
      const chin = smooth(p.x,.46,.57)*(1-smooth(p.y,.251,.282))
      const pouch = smooth(p.x,.17,.32)*(1-smooth(p.x,.4,.51))*(1-smooth(p.y,.167,.248))
      if (chin) shares.set(jaw,amount*chin)
      if (pouch) shares.set(sac,amount*pouch)
      // Carry the dome to the hip and shoulder without changing the width
      // at the equator or the clearance underneath.
      const radius = (p.x+.065)/(.245+.105*smooth(p.y,.20,.32))
      const flank = Math.exp(-.78*radius**2 - .58*radius**4)
      const rest = amount*(1-chin-pouch)
      if (flank) shares.set(belly,rest*flank)
      spine.weigh(p,rest*(1-flank),shares)
    },
  }
  const skin = new Sculpt(ctx, root, 'Gecko skin',false,body)
  skin.loft(outline, paint, { rings: 33, nearRings: ctx.mobile ? 34 : 36, farRings: 10, steps: 3, grain: 1.8, fixedUp: [0,1,0], sockets: legs.map(l => l.socket) })
  for (const { socket, side: s, end: e, x, shoulder, elbow, foot } of legs) {
    yield
    skin.over(strand(root,shoulder,[
      { bone: elbow, at: new V(x-.105*e,.118,.311*s),way: new V(.25*e,-.5,s),soft:.068 },
      { bone: foot, at: new V(x+.035*e,.055,.331*s),way: new V(e,-.55,0),soft:.046 },
    ]))
    skin.limb(socket, [
      [x-.029*e,.14,.205*s,.063,.077],[x-.091*e,.13,.271*s,.058,.064],
      [x-.105*e,.118,.311*s,.049],[x-.054*e,.086,.327*s,.043],
      [x+.035*e,.047,.331*s,.032],[x+.075*e,.026,.336*s,.024,.04],
      [x+.1*e,.021,.36*s,.019,.047],[x+.124*e,.019,.38*s,0],
    ], (_,top,_side,t) => mix(top < 0 ? cream : dorsal, sea, t*t), { rings: 10, nearRings: 16, steps: 3, fixedUp: [0,1,0] })
    skin.over(fixed(root,foot))
    for (let k = -2; k <= 2; k++) {
      const angle = .77 + k*.59, length = .144 - .009*k*k
      const toe = (d: number, y: number, h: number, w: number) =>
        [x + e*(.093 + d*length*Math.cos(angle)), y, s*(.355 + d*length*Math.sin(angle)), h, w]
      skin.loft([toe(.03,.021,.012,.014),toe(.42,.026,.011,.012),toe(.7,.014,.009,.011),
        toe(.86,.008,.009,.031),toe(.965,.007,.008,.025),toe(1.02,.009,0,0)],
      (_,top,_side,t) => mix(dorsal, top < 0 ? cream : sea, t), { rings: 7, steps: 1, near: 'only', fixedUp: [0,1,0] })
    }
  }
  // A folded hibiscus petal. It folds back inside the mouth between visits.
  const petal = joint(skull,'petal',.39,-.037)
  skin.over(fixed(root,petal))
  const rose = color(0xec426a), blush = color(0xffb2ac)
  skin.loft([[.74,.255,0,0],[.81,.258,0,.011,.03],[.865,.26,.005,.013,.068],
    [.915,.27,.011,.014,.106],[.965,.294,.019,.015,.127],[1.01,.332,.028,.014,.135],
    [1.04,.379,.04,.012,.118],[1.043,.413,.052,.01,.084],[1.023,.437,.069,0]],
    (_,top,side,t)=>mix(rose,blush,.17+.29*t+.25*side*side+.12*top),
    {rings:12,farRings:8,steps:2,fixedUp:[0,1,0]})
  const head = fixed(root,skull)
  const eyes = new Sculpt(ctx, root, 'Iris and pupil', true,head)
  for (const s of sides) {
    // A soft ridge rises out of the cheek, leaving a shallow window for the eye.
    const eye = (d: number, r: number) => [.544+d*.56,.318+d*.10,s*(.147+d*.822),r,r*1.04]
    // One uninterrupted surface from buried lid through dark limbus to cornea.
    eyes.loft([eye(-.074,0),eye(-.045,.074),eye(-.021,.082),eye(.001,.079),
      eye(.021,.074),eye(.026,.069),eye(.028,.064),eye(.033,.055),eye(.04,.036),eye(.044,0)],
      0xffffff, {rings:18, nearRings:26, steps:2, fixedUp:[0,1,0]})
  }
  yield* skin.finishSteps(false,g => {
    const {position:p,uv,normal} = g.attributes
    const round = new V(), before = new V()
    for (let i=0;i<p.count;i++) {
      const x = p.getX(i), y = p.getY(i), z = Math.abs(p.getZ(i))
      // Roll up the margins of the petal, leaving the middle vein low.
      if (x > .79) {
        const across = p.getZ(i)-.04*smooth(x,.81,1.04)
        p.setY(i,y+2.35*across*across)
        continue
      }
      // Project the rounded nose onto a plane so the scales do not converge on the pole.
      if (x > .665 && x < .79) {
        uv.setXY(i, 4 + p.getZ(i)*5, 4 + y*5)
        round.set((x-.678)/.106**2,(y-.29)/.074**2,p.getZ(i)/.124**2).normalize()
        before.fromBufferAttribute(normal,i).lerp(round,smooth(x,.665,.755)).normalize()
        normal.setXYZ(i,before.x,before.y,before.z)
      }
      // Sink the cheek underneath the single lid before it can cut through the iris.
      if (x > .4 && x < .69 && z > .087) {
        const w = .822*(x-.544)-.56*(z-.147)
        const along = .56*(x-.544)+.822*(z-.147)
        const recess = (1-smooth(Math.hypot(w,y-.318),.057,.088))*Math.max(0,along-.004)
        p.setX(i,x-.56*recess)
        p.setZ(i,Math.sign(p.getZ(i))*(z-.822*recess))
      }
      const pit = Math.hypot(x-.708,z-.082)
      if (pit < .019 && y > .30) {
        p.setY(i,y-.006*(1-pit/.019))
      }
    }
  })
  yield* eyes.finishSteps(false,(g,level) => {
    const {position:p,uv} = g.attributes
    for (let i=0;i<p.count;i++) {
      const x = p.getX(i)-.544, z = Math.abs(p.getZ(i))-.147
      const a = (.82*x-.574*z)/.071, b = (p.getY(i)-.318-.10*(.56*x+.8*z))/.071
      uv.setXY(i,.5+a/3-(level ? 8 : 0),.5+b/3)
    }
  })
  return { root, hips, petal, belly, chest, neck, skull, sac, jaw, tail: tail.slice(1), legs }
}
