/** Standalone pose and distance comparisons. Run through tools/heavy.sh with
 * node tools/deer-rig-sheet.mjs output.png [desktop|phone] [buck|doe|fawn] [rig|coat|levels|face]
 */
import { writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const [output, profile, kind = 'buck', view = 'rig'] = process.argv.slice(2)
process.env.MIRA_NO_ROOM_SERVER = '1'
const server = await createServer({
  server: { host: '127.0.0.1', port: 0 }, logLevel: 'error',
  plugins: [{
    name: 'deer-sheet',
    resolveId(id) { if (id === '/sheet.js') return process.cwd() + id },
    load(id) { if (id.endsWith('/sheet.js')) return "export * from 'three/webgpu'" },
  }],
})
await server.listen()
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal'] })
try {
  const page = await browser.newPage()
  page.on('console', message => console.log(message.text()))
  await page.route('**/sheet.html', route => route.fulfill({ contentType: 'text/html', body: '<title>Mule deer</title>' }))
  await page.goto(new URL('/sheet.html', server.resolvedUrls.local[0]).href)
  const sheet = await page.evaluate(async ({mobile, kind, view}) => {
    const T = await import('/sheet.js')
    const { muleDeer } = await import('/src/world/creatures/worldFauna/deer.ts')
    const { MULE_DEER: species } = await import('/src/world/creatures/worldFauna/species.ts')
    const { FaunaBatch } = await import('/src/world/creatures/worldFauna/batch.ts')
    const { joint, materials, randomStream } = await import('/src/world/creatures/worldFauna/sculpt.ts')
    const { applyCreatureLegs, applyCreaturePose, trunkHeight } = await import('/src/world/creatures/rig.ts')
    const { newCreaturePose, settlePose } = await import('/src/world/creatures/pose.ts')
    const levels = view === 'levels', shorn = view === 'rig', portrait = view === 'face'
    const lines = portrait ? ['Listening', 'Chewing', 'Blink', 'Looking back'] :
      levels ? ['Standing', 'Grazing', 'Long stride', 'At a distance'] :
      ['Standing', 'Grazing', 'Drinking', 'Long stride', 'Looking back', 'Foreleg folded', 'Cross slope']
    const w = mobile ? 390 : 600, h = portrait ? Math.round(w*.73) : mobile ? 375 : 480
    const sheet = document.createElement('canvas')
    sheet.width = (levels ? 3 : shorn ? 2 : 1)*w
    sheet.height = lines.length*h
    const pen = sheet.getContext('2d')
    const renderer = new T.WebGPURenderer({ forceWebGL: true })
    await renderer.init()
    renderer.setSize(w, h)
    const scene = new T.Scene(), top = joint(scene, 'Deer')
    scene.background = new T.Color(0xe3e6e4)
    const camera = new T.OrthographicCamera(-1.14*w/h, 1.14*w/h, 1.14, -1.14, .02, 15)
    const sun = new T.DirectionalLight(0xfff8eb, 2.7)
    sun.position.set(2, 4, 2)
    scene.add(sun, new T.HemisphereLight(0xf4f9ff, 0x736556, 1.65))
    const grey = new T.MeshStandardMaterial({ color: 0xaaaaa6, roughness: .87 })
    const plane = new T.Mesh(new T.PlaneGeometry(16, 16), new T.MeshStandardMaterial({ color: 0xb2b9bb }))
    scene.add(plane)
    const batch = new FaunaBatch(), palette = materials(mobile)
    const member = { spec: { species, scale: 1 } }
    const root = joint(top, kind)
    let slope = 0
    const lake = new T.Mesh(new T.PlaneGeometry(6, 8), new T.MeshStandardMaterial({ color: 0x6c9cac }))
    lake.rotation.x = -Math.PI/2
    const edge = species.legs[0].footX + species.shore + .012
    lake.position.set(3 + edge, -.012, 0)
    scene.add(lake)
    const land = (x, z) => lake.visible && x > edge ? -.11 : z*slope
    const { rig, animate } = muleDeer({ batch, palette, mobile, random: randomStream(7) }, root, kind,
      species.legs, trunkHeight(member), land)
    batch.build(top, shorn ? grey : palette.fur, shorn ? grey : palette.polished, false)
    root.userData.level = 0
    // Find this animal's first natural blink. The opening frame is awake.
    let blinkAt = 0
    if (portrait) {
      const lid = root.getObjectByName('Right upper lid')
      let most = 0
      for (let frame = 0; frame < 7 * 60; frame++) {
        animate(frame / 60, { feed: 0, alert: 0, turn: 0, rest: 0, pace: 0, stride: 0 })
        if (lid.rotation.x > most) { most = lid.rotation.x; blinkAt = frame / 60 }
      }
    }
    const bones = top.children.find(m => m.isSkinnedMesh).skeleton.bones
    // Three advances its skinning uniforms once per animation frame. Capture one pose
    // per renderer frame so the skeleton and the skin are always the same take.
    let i = 0
    await new Promise(resolve => renderer.setAnimationLoop(() => {
      const row = levels ? Math.floor(i/3) : i
      const label = lines[row], stride = label === 'Long stride', folded = label === 'Foreleg folded'
      const back = label === 'Looking back', drink = label === 'Drinking'
      const column = levels ? i%3 : 0
      root.userData.level = column
      slope = label === 'Cross slope' ? .32 : 0
      lake.visible = drink
      plane.position.x = drink ? edge-8 : 0
      plane.rotation.x = -Math.PI/2 - Math.atan(slope)
      const at = newCreaturePose(4)
      at.hx = 1
      at.roll = -Math.atan(slope)
      for (const [j, leg] of species.legs.entries()) {
        const foot = at.feet[j]
        foot.x = leg.footX + (drink && j === 0 ? species.shore : 0)
        foot.z = leg.footZ
        foot.y = land(foot.x, foot.z)
        foot.hx = 1
        if (stride) foot.x += [1,-1,-1,1][j] * species.fast.stride * species.fast.duty / 2
        if (folded && j === 0) { foot.stance = 0; foot.swing = .5; foot.y = .31; foot.x -= .07 }
      }
      settlePose(member, land, at)
      applyCreaturePose(rig, member, at)
      const time = label === 'Blink' ? blinkAt : label === 'Chewing' ? 3.05 : label === 'Listening' ? 0 : 2.7
      animate(time, { feed: +(label === 'Grazing' || drink), drink: +drink, waterY: lake.position.y,
        alert: +back, turn: 2.32, rest: 0, until: .9, pace: +(stride || folded), stride: stride ? 0 : .27, gait: stride ? species.fast : undefined })
      applyCreatureLegs(rig, member, at)
      batch.sync()
      camera.position.set(slope ? 3.95 : back ? -1.5 : .49, back ? 2.96 : 1.23, slope ? 1.5 : 4)
      camera.lookAt(.12, .97, 0)
      camera.zoom = label === 'At a distance' ? .24 : 1
      if (portrait) {
        const eye = root.getObjectByName('Gaze').getWorldPosition(new T.Vector3())
        camera.position.copy(eye).add(new T.Vector3(back ? -2.6 : 2.4,.5,3.4))
        camera.lookAt(eye.x, eye.y+.05, eye.z)
        camera.zoom = 3.55
      }
      camera.updateProjectionMatrix()
      renderer.render(scene, camera)
      const point = bone => {
        const p = new T.Vector3().setFromMatrixPosition(bone.matrixWorld).project(camera)
        return [(1+p.x)*w/2, (1-p.y)*h/2]
      }
      pen.save()
      pen.translate(column*w, row*h)
      pen.drawImage(renderer.domElement, 0, 0)
      pen.fillStyle = '#203439'
      pen.font = '600 20px system-ui'
      pen.fillText(levels ? label + " / " + ["near","middle","far"][column] : label, 16, 28)
      if (shorn) {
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
      }
      pen.restore()
      if (++i === lines.length * (levels ? 3 : 1)) {
        renderer.setAnimationLoop(null)
        resolve()
      }
    }))
    return sheet.toDataURL()
  }, { mobile: profile === 'phone', kind, view })
  await writeFile(output, Buffer.from(sheet.split(',')[1], 'base64'))
} finally {
  await browser.close()
  await server.close()
}
