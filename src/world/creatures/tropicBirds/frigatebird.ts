import { Vector3, type Group } from 'three/webgpu'
import { color, joint, mix, Sculpt, sides, smooth, type Coat } from '../worldFauna/sculpt'
import { fixed, strand } from '../worldFauna/skin'
import { farStart, nearEnd } from '../nearFloor'

const ink = color(0x121322), slate = color(0x31374a), green = color(0x245052)
const black = color(0x090b14), horn = color(0xc5c4b9), wine = color(0x641e2e), red = color(0xd74138)
const ahead = new Vector3(1, 0, 0)
const turn = Math.PI * 2
const cycle = (t: number, seconds: number) => ((t % seconds) + seconds) % seconds

// Distance from the keel, half chord, thickness above the chord. The even
// rows carry both bends and the very tip when the far loft drops alternate rows.
const wing = [
  [.022,.112,.032], [.08,.131,.041], [.174,.137,.039], [.224,.135,.037],
  [.28,.131,.032], [.38,.121,.026], [.489,.116,.022], [.55,.112,.019],
  [.596,.11,.018], [.69,.104,.016], [.792,.092,.014], [.87,.081,.012],
  [.966,.061,.009], [1.072,.035,.005], [1.15,.001,.0007],
]

function sail(root: Group, breast: Group, s: Sculpt, side: number) {
  const arm = joint(breast, 'Shoulder', .055, .023, side * .055)
  const elbow = joint(arm, 'Elbow', -.063, .008, side * .23)
  const wrist = joint(elbow, 'Wrist', .169, .028, side * .27)
  const outward = new Vector3(0, 0, side)
  s.over(strand(root, breast, [
    { bone: arm, at: new Vector3(0, 0, side * .057), way: outward, soft: .047 },
    { bone: elbow, at: new Vector3(0, 0, side * .285), way: outward, soft: .104 },
    { bone: wrist, at: new Vector3(0, 0, side * .555), way: outward, soft: .105 },
  ]))

  // One continuous surface from breast to fingertip. Sweep parallel
  // sections forward to the wrist, then back along the long outer hand.
  s.loft(wing.map(([z, w, h]) => [0, 0, side * z, h, w]), (p, top, edge) => {
    const z = Math.abs(p.z), chord = .5 + .5 * edge * side
    const hand = Math.max(0, (z - .555) / .595)
    p.x += .032 - .044 * smooth(z, .025, .222) + .132 * smooth(z, .211, .555) - .34 * hand ** 1.32
    p.y += .022 + .042 * smooth(z, .15, .556) - .076 * hand + .021 * hand ** 4
      + .009 * (1 - edge * edge) * (1 - hand)
    const mantle = smooth(top, -.2, .9) * (1 - smooth(chord, .25, .83))
    const tint = mix(ink, slate, .18 + .56 * (1 - chord) + .22 * top)
    return mix(tint, green, .42 * mantle).multiplyScalar(1 - .22 * hand)
  }, { fixedUp: [0,1,0], nearRings: 14, rings: 12, steps: 3 })

  return (stroke: number, lag: number, lift: number) => {
    arm.rotation.x = -side * (lift + .68 * stroke)
    elbow.rotation.x = side * .12 * stroke
    // The wrist trails the arm through each reversal and yields on recovery.
    wrist.rotation.set(side * (.56 * stroke - .65 * lag), -side * .13 * Math.max(0, stroke - lag), 0, 'YXZ')
  }
}

/** Apply the floor after projecting into pixels, even on a short canvas. */
export function frigatebirdLevel(distance: number, scale: number, mobile: boolean) {
  const near = nearEnd((mobile ? 8 : 22) * scale)
  return distance <= near ? 0 : distance < farStart(near, (mobile ? 20 : 45) * scale) ? 1 : 2
}

/** The flight circles carry the root. Only the joints and their shared skin live here. */
export function frigatebird(ctx: Coat, root: Group, bird: number) {
  const breast = joint(root, 'Breast')
  const head = joint(breast, 'Head', .166, .021)
  const pouch = joint(breast, 'Throat', .163, -.019)
  const fan = joint(breast, 'Fork', -.161, .006)
  const s = new Sculpt(ctx, root, 'Frigatebird', false, strand(root, breast, [
    { bone: head, at: new Vector3(.168, 0, 0), way: ahead, soft: .061 },
  ]))
  s.loft([
    [-.216,.004,0,.009,.017],[-.177,.006,0,.031,.043],[-.126,0,0,.05,.06],
    [-.066,-.006,0,.065,.074],[.002,-.009,0,.072,.079],[.058,-.008,0,.073,.077],
    [.097,-.004,0,.067,.069],[.125,.002,0,.058,.058],[.151,.012,0,.047,.048],
    [.177,.022,0,.042,.043],[.201,.029,0,.045,.043],[.222,.031,0,.046,.044],
    [.244,.03,0,.041,.04],[.265,.026,0,.03,.031],[.28,.023,0,.012,.018],
  ], (p, top) => mix(mix(ink, slate, .38 + .32 * top), green,
    .58 * smooth(top, .05, 1) * (1 - smooth(p.x, .067, .2))),
  { fixedUp: [0,1,0], rings: 12, nearRings: 18, steps: 3 })

  // The bill is fine almost to its tip, where it hooks down.
  s.over(fixed(root, head)).loft([
    [.252,.021,0,.014,.021],[.277,.019,0,.015,.018],[.32,.018,0,.011,.013],
    [.368,.017,0,.009,.01],[.398,.013,0,.01,.008],[.405,.005,0,.006,.005],[.401,-.006,0,.0007,.001],
  ], (_, h, _edge, t) => mix(slate, horn, .57 + .26 * h + .13 * t), { rings: 9, nearRings: 12, farRings: 3, steps: 2 })
  for (const side of sides) {
    s.oval([.241,.037,side*.037],[.009,.009,.005],0x705442,0,10,true)
    s.oval([.242,.037,side*.039],[.0075,.0075,.005],black,0,9,true)
    s.oval([.244,.04,side*.043],[.0016,.0016,.0013],0xe2f0ee,0,6,'only')
  }
  s.over(fixed(root, pouch)).loft([
    [.101,-.022,0,.004,.005],[.114,-.033,0,.023,.031],[.139,-.042,0,.039,.048],
    [.166,-.044,0,.042,.05],[.19,-.038,0,.037,.043],[.209,-.023,0,.025,.031],[.222,-.012,0,.004,.008],
  ], (_, top, flank, t) => mix(wine, red, .43 - .38 * top + .31 * t - .14 * Math.abs(flank)),
  // Keep two spans between throat sections even after phone thinning.
  { fixedUp: [0,1,0], rings: 10, nearRings: ctx.mobile ? 26 : 16, farRings: 3, steps: ctx.mobile ? 3 : 2 })

  // Both tail streamers share a short base, leaving daylight between the tips.
  s.over(fixed(root, fan))
  for (const side of sides) {
    s.loft([
      [-.65,.003,0,.0006,.001],[-.602,.004,0,.003,.016],[-.514,.005,0,.005,.031],
      [-.395,.006,0,.008,.045],[-.31,.006,0,.011,.051],[-.23,.007,0,.017,.043],[-.14,.008,0,.019,.026],
    ], (p, h, edge) => {
      const u = Math.max(0, (-p.x - .14) / .51)
      p.z += side * (.012 + .234 * u ** 1.42)
      return mix(ink, slate, .49 + .24 * h - .31 * u - .15 * Math.abs(edge))
    }, { rings: 9, nearRings: 12, farRings: 3, steps: 2 })
  }
  const wings = sides.map(side => sail(root, breast, s, side))
  s.finish(true)

  function pose(t: number) {
    // Two slow strokes, then a long glide. No previous frame is needed when
    // a distant bird enters view or another player joins the same room.
    const time = cycle(t + 7 * bird, 19)
    const weight = smooth(time, 0, .34) * (1 - smooth(time, 2.26, 2.6))
    const phase = turn * time / 1.3
    const stroke = weight * Math.sin(phase), lag = weight * Math.sin(phase - .54)
    const drift = turn * cycle(t, 7.6) / 7.6 + bird
    const look = turn * cycle(t, 13) / 13 + bird
    for (const move of wings) move(stroke, lag, .031 + .012 * Math.sin(drift))
    head.rotation.set(0, -.31 * Math.sin(look), -.105 + .064 * Math.sin(drift), 'YXZ')
    fan.rotation.set(.065 * Math.sin(drift), .045 * Math.sin(look), .058 * lag)
    fan.scale.z = .9 + .09 * Math.sin(drift) + .07 * stroke
    const show = cycle(t, 47)
    const breath = bird === 0 ? smooth(show, 9, 12) * (1 - smooth(show, 14, 18)) : 0
    pouch.position.y = -.003 - .016 * breath
    pouch.scale.set(.51 + .49 * breath, .15 + .85 * breath, .45 + .55 * breath)
  }
  return {
    span: 2.3, levelAt: (distance: number, scale: number) => frigatebirdLevel(distance, scale, ctx.mobile), pose,
    fit: [0, .37, 1.02, 13].map(t => () => pose(t - (t === 13 ? 0 : 7 * bird))),
  }
}
