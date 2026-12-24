/**
 * World arch (#993): a bench for the far view alone, served by the dev server at
 * /src/world/arch/farViewHarness.html. Not part of the game or its build.
 *
 * A plain stand-in frame on one world, with the far view of another in its opening. The near
 * world here is the same coarse copy the far view uses, drawn simply: this page judges the
 * far view, not the near ground or the monolith. No interface is drawn.
 *
 *   ?near=alpine&nearSeed=4&far=desert&farSeed=7&level=0..5&dist=38&side=6&eye=2.4&fill=0
 *   ?held=1 stands a plain vehicle in the doorway, drawn as the crossing draws it, with an orange post and
 *   an orange pane of the near world between it and the eye: with fill=1 no orange may show.
 *   ?filling=1 opens the view out over 0.18 s, holds it, dissolves it and starts again, as a crossing does.
 *   &tier=0|1|2   force a tier; without it the tier is the quality level's own for this device's profile
 *   &change=archipelago:3   after the first world is ready, change destination (to capture the swap)
 *   &hold=1   never generate the ground: the sky-and-haze view shown before it arrives
 *   &sill=1.6   the eye that far above the sill, level along the axis   &sun=x,y,z   the far world's sun direction
 *   &marker=1   a magenta post in the far world, left of centre, to prove the picture is neither mirrored nor upturned
 *   &noworker=1   generate in slices on the main thread   &drive=1   walk the eye in and out
 *
 * `window.farViewBench` reports { ready, phase, stats, ms, errors } for a capture script.
 */
import * as THREE from 'three/webgpu'
import { presetCell, resolvedQualityProfile, type QualityLevel } from '../../core/quality'
import { ARCH_OPENING_HEIGHT, ARCH_OPENING_WIDTH, type ArchSite, type FarViewTier } from './contract'
import { archFarPaint, archFarView, farViewPaintBytes, farViewTier } from './farViewParams'
import { ARCH_SHEET_ORDER, ARCH_SHEET_WIPE_ORDER, FarView } from './FarView'
import { buildFarMesh, farMeshIndices } from './farMesh'
import { buildFarWorld, farHeightAt, farRecipe, farSeaDip, type FarWorld } from './farWorld'

const q = new URLSearchParams(location.search)
const num = (k: string, d: number) => { const v = Number(q.get(k)); return q.has(k) && Number.isFinite(v) ? v : d }
const bench = { profile: '', level: -1, tier: -1, ready: false, settled: false, stats: {} as Record<string, unknown>, ms: {} as Record<string, number>, errors: [] as string[], targetBytes: 0, farEye: [0, 0, 0], farLook: [0, 0, -1], farExposure: 0, nearExposure: 0, farHour: 0, fov: 0, far: { recipe: '', seed: 0 }, horizon: { levelRow: 0, nearEyeAboveSill: 0, farEyeAboveSill: 0, farEyeAboveSea: 0, farRadius: 0, gameSeaDipDegrees: 0, drawnSeaDipDegrees: 0 } }
;(window as unknown as { farViewBench: typeof bench }).farViewBench = bench
addEventListener('error', e => bench.errors.push(String(e.message)))
addEventListener('unhandledrejection', e => bench.errors.push(String(e.reason)))

/** A gentle place above the liquid, about `share` of the way out from the centre, and the way to face from it. */
function siteOn(w: FarWorld, share: number, faceCentre: boolean): ArchSite {
  const sea = w.liquid.kind === 'none' ? w.lowest : w.liquid.level
  let best = { x: 0, z: 0, score: -Infinity }
  for (let a = 0; a < 96; a++) for (const r of [share * 0.8, share, share * 1.2]) {
    const ang = (a / 96) * Math.PI * 2, x = Math.cos(ang) * r * w.size / 2, z = Math.sin(ang) * r * w.size / 2
    const h = farHeightAt(w, x, z), dx = farHeightAt(w, x + 24, z) - farHeightAt(w, x - 24, z), dz = farHeightAt(w, x, z + 24) - farHeightAt(w, x, z - 24)
    const score = (h > sea + 3 ? 0 : -1000) - Math.abs(dx) - Math.abs(dz) - Math.abs(h - sea - 14) * 0.2
    if (score > best.score) best = { x, z, score }
  }
  const groundY = farHeightAt(w, best.x, best.z)
  const len = Math.hypot(best.x, best.z) || 1
  const s = faceCentre ? -1 : 1
  return { pose: { p: [best.x, groundY + ARCH_OPENING_HEIGHT / 2 + 0.6, best.z], n: [s * best.x / len, 0, s * best.z / len], up: [0, 1, 0] }, groundY, wet: false }
}

const renderer = new THREE.WebGPURenderer({ antialias: true, forceWebGL: q.has('webgl') })
renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
renderer.setSize(innerWidth, innerHeight)
renderer.toneMapping = THREE.ACESFilmicToneMapping
renderer.toneMappingExposure = 1
document.body.append(renderer.domElement)
await renderer.init()

const nearDest = { recipe: q.get('near') ?? 'alpine', seed: num('nearSeed', 4) }
const farDest = { recipe: q.get('far') ?? 'desert', seed: num('farSeed', 7) }
let t = performance.now()
// The bench picks its own arch sites from the finished copies: no search is run for either.
const ANYWHERE: ArchSite = { pose: { p: [0, 0, 0], n: [0, 0, 1], up: [0, 1, 0] }, groundY: 0, wet: false }
const near = buildFarWorld(nearDest, undefined, undefined, ANYWHERE)
bench.ms.nearWorld = performance.now() - t
t = performance.now()
const farCopy = buildFarWorld(farDest, undefined, undefined, ANYWHERE)
bench.ms.farWorldMainThread = performance.now() - t
Object.assign(bench.ms, Object.fromEntries(Object.entries(farCopy.timings).map(([k, v]) => ['far.' + k, v])))

// The near arch faces away from its island's centre, so the driver approaches from the shore side;
// the far arch looks in toward its world's centre, where its mountain stands.
const nearSite = siteOn(near, num('nearShare', 0.5), false)
const farSite = siteOn(farCopy, num('farShare', 0.62), true)

const scene = new THREE.Scene()
const sky = near.sky
// The near world in the game's own light and exposure, so the opening's division by this exposure is exercised as in the game.
renderer.toneMappingExposure = sky.exposure
scene.background = new THREE.Color(sky.away[0], sky.away[1], sky.away[2])
const sun = new THREE.DirectionalLight(new THREE.Color(sky.light.keyLight[0], sky.light.keyLight[1], sky.light.keyLight[2]), 1)
sun.position.set(sky.light.key[0], sky.light.key[1], sky.light.key[2])
scene.add(sun, new THREE.HemisphereLight(new THREE.Color(sky.light.fillSky[0], sky.light.fillSky[1], sky.light.fillSky[2]), new THREE.Color(sky.light.fillGround[0], sky.light.fillGround[1], sky.light.fillGround[2]), 1))
{
  const mesh = buildFarMesh(near, nearSite.pose.p[0], nearSite.pose.p[2])
  const colors = new Float32Array(mesh.colors.length / 4 * 3)
  for (let i = 0; i < colors.length / 3; i++) for (let c = 0; c < 3; c++) colors[i * 3 + c] = Math.pow(mesh.colors[i * 4 + c] / 255, 2.2)
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3))
  geo.setAttribute('normal', new THREE.BufferAttribute(mesh.normals, 3))
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  geo.setIndex(new THREE.BufferAttribute(farMeshIndices(), 1))
  const ground = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 }))
  ground.position.set(nearSite.pose.p[0], 0, nearSite.pose.p[2])
  scene.add(ground)
  if (near.liquid.kind !== 'none') {
    const sea = new THREE.Mesh(new THREE.CircleGeometry(20000, 32).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: near.liquid.deep, roughness: 0.25 }))
    sea.position.y = near.liquid.level
    scene.add(sea)
  }
}
// A stand-in frame: three dark slabs round the opening's box. The real monolith is another part.
const frame = new THREE.Group()
{
  const stone = new THREE.MeshStandardMaterial({ color: 0x15171c, roughness: 0.55, metalness: 0.2 })
  const W = ARCH_OPENING_WIDTH, H = ARCH_OPENING_HEIGHT, T = 2.4, D = 3
  const left = new THREE.Mesh(new THREE.BoxGeometry(T, H + T + 4, D), stone), right = left.clone(), top = new THREE.Mesh(new THREE.BoxGeometry(W + T * 2, T, D), stone)
  left.position.set(-W / 2 - T / 2, T / 2 - 2, 0); right.position.set(W / 2 + T / 2, T / 2 - 2, 0); top.position.set(0, H / 2 + T / 2, 0)
  // The opening's arched top: a slab with the arch cut out of it, in front of the view.
  const shape = new THREE.Shape()
  shape.moveTo(-W / 2, H / 2 - W / 2); shape.absarc(0, H / 2 - W / 2, W / 2, Math.PI, 0, true); shape.lineTo(W / 2, H / 2); shape.lineTo(-W / 2, H / 2); shape.closePath()
  const spandrel = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: D, bevelEnabled: false }), stone)
  spandrel.position.z = -D / 2
  frame.add(left, right, top, spandrel)
}
const p = nearSite.pose.p, n = nearSite.pose.n
const right = new THREE.Vector3(0, 1, 0).cross(new THREE.Vector3(n[0], n[1], n[2])).normalize()
frame.position.set(p[0], p[1], p[2])
frame.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, new THREE.Vector3(0, 1, 0), new THREE.Vector3(n[0], n[1], n[2])))
scene.add(frame)

// The tier comes the way the game's does: the quality level's own row for this device's profile
// (a phone by its user agent, src/core/device.ts). ?tier= overrides it, for desktop comparisons only.
const level = Math.max(0, Math.min(5, Math.round(num('level', 3)))) as QualityLevel
const profile = resolvedQualityProfile()
const tier: FarViewTier = q.has('tier') ? Math.max(0, Math.min(2, Math.round(num('tier', 2)))) as FarViewTier : farViewTier(Number(presetCell(archFarView.def.id, level, profile) ?? archFarView.def.default))
bench.profile = profile; bench.level = level; bench.tier = tier
// How the painted stills are painted comes from the level's row too: the light way on the mobile profile.
archFarPaint.value = Number(presetCell(archFarPaint.def.id, level, profile) ?? archFarPaint.def.default)
const view = new FarView({ renderer, tier: () => tier, curve: false, worker: !q.has('noworker'), holdGround: q.has('hold'), benchMarker: q.has('marker') })
scene.add(view.apertureMesh)
// By default the far view finds the far arch's site itself; ?farSite=bench hands it the bench's own pick.
view.setDestination(farDest, q.get('farSite') === 'bench' ? farSite : null)
bench.far = farDest
{ const hour = farRecipe(farDest).values['sun.timeOfDay']; bench.farHour = typeof hour === 'number' ? hour : 16.5 }
view.warm()
bench.targetBytes = view.targetBytes
bench.ms.paintBytes = farViewPaintBytes()

const camera = new THREE.PerspectiveCamera(num('fov', 62), innerWidth / innerHeight, 0.3, 30000)
const dist = num('dist', 38), side = num('side', 5), eye = num('eye', 2.6)
// ?sill=1.6 stands the eye that far above the opening's sill and looks level along the arch's axis:
// the far eye then stands as far above the far sill, with the same pitch, and both worlds' level
// lines fall on one screen row.
const sillY = p[1] - ARCH_OPENING_HEIGHT / 2
const place = (d: number) => {
  if (q.has('sill')) {
    const y = sillY + num('sill', 1.6)
    camera.position.set(p[0] + n[0] * d + right.x * side, y, p[2] + n[2] * d + right.z * side)
    camera.lookAt(camera.position.x - n[0] * 100, y, camera.position.z - n[2] * 100)
  } else {
    camera.position.set(p[0] + n[0] * d + right.x * side, nearSite.groundY + eye, p[2] + n[2] * d + right.z * side)
    camera.lookAt(p[0] + right.x * side * 0.3, p[1] - 1.2, p[2] + right.z * side * 0.3)
  }
  camera.updateMatrixWorld()
}
place(dist)
// ?sun=x,y,z hands the far view the far world's sun direction, as the game reported it.
{
  const sunAt = (q.get('sun') ?? '').split(',').map(Number)
  if (sunAt.length === 3 && sunAt.every(Number.isFinite)) view.setSun([sunAt[0], sunAt[1], sunAt[2]])
}
const levelPoint = new THREE.Vector3()
view.fill = num('fill', 0)
view.dissolve = num('dissolve', 0)
if (q.has('held')) {
  const solid = new THREE.MeshStandardMaterial({ color: 0x2f6fd0, roughness: 0.4 }), glass = new THREE.MeshStandardMaterial({ color: 0xbfe8ff, transparent: true, opacity: 0.45 })
  const post = new THREE.MeshBasicMaterial({ color: 0xff7a00 }), pane = new THREE.MeshBasicMaterial({ color: 0xff7a00, transparent: true, opacity: 0.6, depthWrite: false, side: THREE.DoubleSide })
  const add = (mesh: THREE.Mesh, across: number, up: number, out: number, order: number): void => {
    mesh.position.set(p[0] + right.x * across + n[0] * out, sillY + up, p[2] + right.z * across + n[2] * out)
    mesh.quaternion.copy(frame.quaternion); mesh.renderOrder = order
    scene.add(mesh)
  }
  // Half through the doorway, its nose in the far world.
  add(new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.9, 4.6), solid), 0, 0.85, 0, ARCH_SHEET_ORDER + 1)
  add(new THREE.Mesh(new THREE.SphereGeometry(0.95, 24, 16), glass), 0, 1.5, 0, ARCH_SHEET_WIPE_ORDER + 60)
  add(new THREE.Mesh(new THREE.BoxGeometry(0.25, 5, 0.25), post), -1.9, 1.5, 4.5, 0)
  add(new THREE.Mesh(new THREE.PlaneGeometry(3, 1.6), pane), 2, 1.2, 4.5, 2)
}

const change = q.get('change')
let changed = false, readyAt = 0, last = performance.now(), worst = 0, frames = 0
renderer.setAnimationLoop(() => {
  const now = performance.now(), dt = Math.min(0.05, (now - last) / 1000)
  last = now
  // ?drive=1 walks the eye in toward the frame and back, to judge how the view turns and slides.
  if (q.has('drive')) place(dist * (0.55 + 0.45 * Math.cos(now * 0.0005)))
  const t0 = performance.now()
  if (q.has('filling') && view.ready) {
    const at = (now / 1000) % 4
    if (at < 2) view.fill = Math.min(1, at / 0.18)
    else if (view.fill > 0 && !view.isReleasing) view.release(0.6)
  }
  view.update(camera, nearSite.pose, dt)
  renderer.render(scene, camera)
  if (frames++ > 20) worst = Math.max(worst, performance.now() - t0)
  bench.stats = { ...view.stats, worstFrameScriptMs: worst }
  bench.ready = view.ready
  bench.farEye = view.farEye.toArray(); bench.farLook = view.farLook.toArray()
  {
    // Where the level line falls on the screen (0 top, 1 bottom), and how high each eye stands.
    const site = view.farSite
    levelPoint.copy(camera.position).add(camera.getWorldDirection(new THREE.Vector3()).setY(0).normalize().multiplyScalar(1000)).project(camera)
    const sea = farCopy.liquid.kind === 'none' ? null : farCopy.liquid.level
    const above = site ? view.farEye.y - (site.pose.p[1] - ARCH_OPENING_HEIGHT / 2) : NaN
    const overSea = sea === null ? NaN : view.farEye.y - sea
    const dip = farSeaDip(view.farRadius, overSea)
    bench.horizon = {
      levelRow: (1 - levelPoint.y) / 2, nearEyeAboveSill: camera.position.y - sillY, farEyeAboveSill: above, farEyeAboveSea: overSea,
      // How far under level the far sea's edge sits: on the game's round planet, and as the far view's own bend draws it.
      farRadius: view.farRadius, gameSeaDipDegrees: dip.game, drawnSeaDipDegrees: dip.drawn,
    }
  }
  bench.farExposure = view.farExposure; bench.nearExposure = renderer.toneMappingExposure; bench.fov = camera.fov
  if (view.ready && !readyAt) readyAt = now
  if (readyAt && change && !changed && now - readyAt > 2500) {
    changed = true
    const [recipe, seed] = change.split(':')
    const next = { recipe, seed: Number(seed) || 1 }
    view.setDestination(next)
    readyAt = 0
  }
  // Settled: the ground has cleared out of the haze and the dim has returned.
  bench.settled = !!readyAt && now - readyAt > 2500 && (!change || changed)
})
addEventListener('resize', () => { renderer.setSize(innerWidth, innerHeight); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix() })
