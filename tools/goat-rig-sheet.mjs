/**
 * Shorn goat and skeleton on one sheet. Run from the checkout with
 * tools/heavy.sh node tools/goat-rig-sheet.mjs /tmp/sheet.png [phone]
 * Only this page replaces the groom and leaves the beard off.
 */
import { writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const [output, profile] = process.argv.slice(2)
process.env.MIRA_NO_ROOM_SERVER = '1'
const server = await createServer({
  server: { host: '127.0.0.1', port: 0 }, logLevel: 'error',
  plugins: [{
    name: 'shorn-goat', enforce: 'pre',
    transform(source, file) {
      if (file.endsWith('/goatFleece.ts')) return 'export const comb = () => undefined'
      if (file.endsWith('/mountainGoat.ts')) return source.replace('if (beard) {', 'if (false) {')
    },
    resolveId(id) { if (id === '/sheet.js') return process.cwd() + id },
    load(id) { if (id.endsWith('/sheet.js')) return "export * from 'three/webgpu'" },
  }],
})
await server.listen()
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal'] })
try {
  const page = await browser.newPage()
  page.on('console', message => console.log(message.text()))
  await page.route('**/sheet.html', route => route.fulfill({ contentType: 'text/html', body: '<title>Mountain goat</title>' }))
  await page.goto(new URL('/sheet.html', server.resolvedUrls.local[0]).href)
  const sheet = await page.evaluate(async mobile => {
    const T = await import('/sheet.js')
    const { mountainGoat } = await import('/src/world/creatures/worldFauna/mountainGoat.ts')
    const { MOUNTAIN_GOAT: species } = await import('/src/world/creatures/worldFauna/goatHabitat.ts')
    const { FaunaBatch } = await import('/src/world/creatures/worldFauna/batch.ts')
    const { joint, materials, randomStream } = await import('/src/world/creatures/worldFauna/sculpt.ts')
    const { applyCreatureLegs, applyCreaturePose, trunkHeight } = await import('/src/world/creatures/rig.ts')
    const { legOn } = await import('/src/world/creatures/plan.ts')
    const { newCreaturePose, standPose, walkPose, settlePose } = await import('/src/world/creatures/pose.ts')
    const w = 680, h = 450
    const sheet = document.createElement('canvas')
    sheet.width = 2*w
    sheet.height = 7*h
    const pen = sheet.getContext('2d')
    const renderer = new T.WebGPURenderer({ forceWebGL: true })
    await renderer.init()
    renderer.setSize(w, h)
    const scene = new T.Scene(), top = joint(scene, 'Goats')
    scene.background = new T.Color(0xe3e6e4)
    const camera = new T.OrthographicCamera(-1.17, 1.17, .78, -.78, .02, 15)
    const sun = new T.DirectionalLight(0xfff8eb, 2.7)
    sun.position.set(2, 4, 2)
    scene.add(sun, new T.HemisphereLight(0xf4f9ff, 0x736556, 1.65))
    const grey = new T.MeshStandardMaterial({ color: 0xaaaaa6, roughness: .87 })
    const plane = new T.Mesh(new T.PlaneGeometry(16, 16), new T.MeshStandardMaterial({ color: 0xb2b9bb }))
    scene.add(plane)
    const batch = new FaunaBatch(), palette = materials(mobile)
    const member = { spec: { species, scale: 1 } }
    const root = joint(top, 'Billy')
    let slope = 0
    const land = (x, z) => z * slope
    const { rig, animate } = mountainGoat({ batch, palette, mobile, random: randomStream(7) }, root, 'billy',
      species.legs, trunkHeight(member), land)
    batch.build(top, grey, grey, false)
    root.userData.level = 0
    const bones = top.children.find(m => m.isSkinnedMesh).skeleton.bones
    const lines = ['Standing', 'Grazing', 'Looking back', 'Long stride', 'Foreleg folded', 'Cross slope', 'Inside the turn']
    const seat = { x: 0, z: 0, hx: 1, hz: 0 }
    const n = 101, ds = .08, gait = species.walk
    const path = { n, ds, length: (n - 1) * ds, x: Array.from({ length: n }, (_, k) => k * ds),
      z: new Float64Array(n), hx: new Float64Array(n).fill(1), hz: new Float64Array(n), u: new Float64Array(n) }
    const walk = legOn(path, gait, 1, gait.speed, 0)
    // The right forefoot has just landed. Take the whole pose at this event,
    // including the other three legs and the phase of the shoulder blades.
    const landing = Math.floor(path.u[50]) + gait.phases[0]
    const k = path.u.findIndex(u => u >= landing)
    const distance = ds * (k - (path.u[k] - landing) / (path.u[k] - path.u[k-1]))
    // Three advances its skinning uniforms once per animation frame. Capture one pose
    // per renderer frame so the skeleton and the skin are always the same take.
    let i = 0
    await new Promise(resolve => renderer.setAnimationLoop(() => {
      const label = lines[i]
      slope = i === 5 ? .39 : 0
      plane.rotation.x = -Math.PI/2 - Math.atan(slope)
      const at = newCreaturePose(4)
      // The slope cache belongs to a particular surface, even for a fixed sole.
      rig.tread = (x, z) => land(x, z)
      if (i === 3) {
        walkPose(member, walk, walk.pre + walk.ramp / 2 + distance / gait.speed, seat, land, at)
        for (const foot of at.feet) foot.x -= at.x
        at.x = 0
      } else {
        standPose(member, seat, land, at)
        if (i === 4) {
          at.feet[0].swing = .5
          at.feet[0].stance = 0
          at.feet[0].y = .31
          at.feet[0].x -= .07
        }
      }
      settlePose(member, land, at)
      applyCreaturePose(rig, member, at)
      animate(2.7, { feed: +(i === 1), alert: +(i === 2 || i === 6), turn: 2.4, rest: 0, pace: +(i === 3 || i === 4), stride: at.stride })
      applyCreatureLegs(rig, member, at)
      batch.sync()
      camera.position.set(i === 5 ? 3.95 : i === 2 ? -1.5 : .49, i === 2 ? 2.69 : .98, i === 5 ? -1.5 : i === 6 ? -4 : 4)
      camera.zoom = i === 2 || i === 6 ? .9 : 1
      camera.updateProjectionMatrix()
      camera.lookAt(.11, i === 2 || i === 6 ? .74 : .65, 0)
      renderer.render(scene, camera)
      const point = bone => {
        const p = new T.Vector3().setFromMatrixPosition(bone.matrixWorld).project(camera)
        return [(1+p.x)*w/2, (1-p.y)*h/2]
      }
      pen.save()
      pen.translate(0, i*h)
      pen.drawImage(renderer.domElement, 0, 0)
      pen.fillStyle = '#203439'
      pen.font = '600 20px system-ui'
      pen.fillText(label, 21, 34)
      pen.translate(w, 0)
      pen.drawImage(renderer.domElement, 0, 0)
      for (const bone of bones) {
        if (!bones.includes(bone.parent)) continue
        pen.beginPath()
        pen.moveTo(...point(bone.parent))
        pen.lineTo(...point(bone))
        pen.strokeStyle = '#0f3444'
        pen.lineWidth = 5
        pen.stroke()
        pen.strokeStyle = '#95f5df'
        pen.lineWidth = 2
        pen.stroke()
      }
      for (const bone of bones) {
        pen.beginPath()
        pen.arc(...point(bone), 4.5, 0, 2*Math.PI)
        pen.fillStyle = '#ffca63'
        pen.fill()
        pen.strokeStyle = '#0f3444'
        pen.stroke()
      }
      pen.restore()
      if (++i === lines.length) {
        renderer.setAnimationLoop(null)
        resolve()
      }
    }))
    return sheet.toDataURL()
  }, profile === 'phone')
  await writeFile(output, Buffer.from(sheet.split(',')[1], 'base64'))
} finally {
  await browser.close()
  await server.close()
}
