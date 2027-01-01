// Render Mira's full-detail rig in an isolated daylight stage. The camera, exposure, sun and
// cloth simulation are shared across all four sheets, including the untouched #1795 control.
import * as T from 'three/webgpu'
import { ReyRig } from '../src/vehicles/rey/ReyRig.ts'
import { REY_REST_HEIGHT } from '../src/vehicles/rey/params.ts'
import { studies, wardrobe } from './rey-suit-looks.mjs'

const panels = [
  { title: 'Front', w: 660, yaw: 32, pitch: 5 },
  { title: 'Rear', w: 802, yaw: 133, pitch: 7 },
  { title: 'Collar and breastplate', w: 996, yaw: -7, pitch: 2, close: true },
]
const h = 1080, pad = 32, gap = 10, top = 132
const width = 2 * pad + panels.reduce((s, p) => s + p.w, 0) + 2 * gap
const height = top + h + 78

function daylight(scene, renderer) {
  renderer.toneMapping = T.NeutralToneMapping
  renderer.toneMappingExposure = 1.01
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = T.PCFShadowMap
  scene.background = new T.Color(0xc3dce6)
  scene.fog = new T.FogExp2(0xede3d5, .041)
  const key = new T.DirectionalLight(0xfff5e7, 2.16)
  key.position.set(-3.6, 6, -4.7)
  key.castShadow = true
  Object.assign(key.shadow.camera, { left: -1.65, right: 1.65, top: 2.25, bottom: -1, near: .2, far: 14 })
  key.shadow.camera.updateProjectionMatrix()
  key.shadow.mapSize.set(2048, 2048)
  key.shadow.bias = -.00018
  key.shadow.normalBias = .004
  key.shadow.radius = 3
  const bounce = new T.DirectionalLight(0xffefd3, 1.28)
  bounce.position.set(2.8, 3.8, 5.3)
  scene.add(key, bounce, new T.HemisphereLight(0xf2f7ff, 0xffe2bf, 1.72))

  // The level foreground gives way to smooth, wind-shaped banks in the distance.
  const sand = new T.PlaneGeometry(90, 90, 240, 240).rotateX(-Math.PI / 2)
  const pos = sand.attributes.position
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i)
    const ridges = Math.sin(.61 * z + .22 * x + Math.sin(x * .41)) + .58 * Math.sin(.7 * x - z * .23)
    pos.setY(i, T.MathUtils.smoothstep(Math.hypot(x, z), 6, 18) * (.54 + .49 * ridges))
  }
  sand.computeVertexNormals()
  const floor = new T.Mesh(sand, new T.MeshStandardMaterial({ color: 0xcbb395, roughness: 1 }))
  floor.receiveShadow = true
  scene.add(floor)
}

function settle(scene) {
  const rig = new ReyRig()
  scene.add(rig.object)
  rig.object.position.y = REY_REST_HEIGHT
  rig.setColors('#1768b4', '#49e6ff')
  rig.setCollarLight(.7)
  const pose = { dt: 1 / 60, speed: 0, forwardSpeed: 0, lateralSpeed: 0, verticalSpeed: 0,
    steer: 0, grounded: true, boardBlend: 0, bankRad: 0, glideBlend: 0, towed: false,
    // A quartering breeze lifts the hem clear of the articulated sleeve.
    crouch: 0, look: { right: .18, up: .02 }, wind: { x: -3, y: 1, z: 3 } }
  const trace = []
  for (let i = 0; i < 120; i++) {
    rig.update({ ...pose, reset: i === 0 })
    rig.object.updateMatrixWorld(true)
    if (i >= 60) trace.push([pose.speed, pose.verticalSpeed, pose.steer, rig.object.position.y,
      rig.leftLeg.ankle.matrixWorld.elements[13], rig.rightLeg.ankle.matrixWorld.elements[13]])
  }
  if (!trace.flat().every(Number.isFinite) || rig.blink > .1) throw Error('Invalid pose')
  return { rig, trace }
}

function cameras(rig) {
  // Measure the posed body, including the real tail tip, once. Keep the same scale for both turns.
  const points = []
  rig.object.traverseVisible(mesh => {
    if (!mesh.isMesh) return
    if (mesh.isSkinnedMesh) mesh.skeleton.update()
    const g = mesh.geometry
    for (let i = 0; i < g.attributes.position.count; i++) {
      points.push(mesh.getVertexPosition(i, new T.Vector3()).applyMatrix4(mesh.matrixWorld))
    }
  })
  const bounds = new T.Box3().setFromPoints(points)
  const framing = panels.map(p => {
    const camera = new T.PerspectiveCamera(20, p.w / h, .04, 85)
    // Rey rests on one hip. Track its lateral offset to keep both shoulders in the portrait.
    const pivot = p.close
      ? new T.Vector3(rig.pelvis.getWorldPosition(new T.Vector3()).x, bounds.max.y - .435, -.075)
      : new T.Vector3(0, bounds.max.y * .5, 0)
    const d = p.close ? 3.4 : 5.4
    const angle = p.yaw * Math.PI / 180, tilt = p.pitch * Math.PI / 180
    camera.position.set(Math.sin(angle) * Math.cos(tilt), Math.sin(tilt), -Math.cos(angle) * Math.cos(tilt))
      .multiplyScalar(d).add(pivot)
    camera.lookAt(pivot)
    camera.updateMatrixWorld()
    const limits = new T.Box2()
    for (const point of points) {
      const v = point.clone().applyMatrix4(camera.matrixWorldInverse)
      limits.expandByPoint(new T.Vector2(v.x, v.y).multiplyScalar(-d / v.z))
    }
    return { ...p, camera, limits, d }
  })
  const span = Math.max(...framing.slice(0, 2).map(({ limits, camera }) => {
    const size = limits.getSize(new T.Vector2())
    return Math.max(size.y / .90, size.x / (.92 * camera.aspect))
  }))
  if (!Number.isFinite(span) || span < 1) throw Error('Invalid camera bounds')
  for (const { camera, d, close, limits, w } of framing) {
    camera.fov = 2 * Math.atan((close ? .973 : span) / (2 * d)) * 180 / Math.PI
    if (!close) {
      const center = limits.getCenter(new T.Vector2())
      camera.setViewOffset(w, h, h * center.x / span, -h * center.y / span, w, h)
    }
    camera.updateProjectionMatrix()
  }
  return framing
}

function label(ctx, id, swatches) {
  const look = studies[id]
  ctx.fillStyle = '#faf8f2'
  ctx.fillRect(0, 0, width, height)
  ctx.fillStyle = '#705c47'
  ctx.font = 'bold 21px Arial'
  ctx.fillText('MIRA     /     REY     /     SUIT STUDY     ' + (id === 'current' ? '1795' : id), pad, 39)
  ctx.fillStyle = '#292824'
  ctx.font = 'bold 54px Arial'
  ctx.fillText(look.name, pad - 2, 101)
  const x = width - pad - 5 * 95
  ctx.textAlign = 'right'
  ctx.fillStyle = '#564c40'
  ctx.font = '27px Arial'
  ctx.fillText(look.finish, x - 35, 88)
  ctx.textAlign = 'left'
  swatches.forEach((color, i) => {
    ctx.fillStyle = color
    ctx.fillRect(x + i * 95, 49, 95, 55)
    ctx.strokeStyle = '#0000000d'
    ctx.strokeRect(x + i * 95, 49, 95, 55)
  })
}

export async function makeStudio() {
  const renderer = new T.WebGPURenderer({ antialias: true, alpha: false })
  await renderer.init()
  if (!renderer.backend.isWebGPUBackend) throw Error('WebGPU is required')
  const device = renderer.backend.device
  const errors = []
  device.addEventListener('uncapturederror', event => errors.push(event.error.message))
  const scene = new T.Scene()
  daylight(scene, renderer)
  const { rig, trace } = settle(scene)
  const setLook = wardrobe(rig)
  const framing = cameras(rig)
  const sheet = document.createElement('canvas')
  sheet.width = width
  sheet.height = height
  const ctx = sheet.getContext('2d', { alpha: false })
  ctx.imageSmoothingQuality = 'high'
  const views = framing.map(({ title, camera }) => ({
    title, position: camera.position.toArray(), matrix: camera.projectionMatrix.toArray(),
  }))
  const capture = async () => {
    const id = new URLSearchParams(location.search).get('suitStudy') ?? 'current'
    const swatches = setLook(id)
    label(ctx, id, swatches)
    let x = pad
    const checks = []
    for (const { w, camera, title } of framing) {
      renderer.setSize(w * 2, h * 2, false)
      renderer.render(scene, camera)
      await device.queue.onSubmittedWorkDone()
      renderer.render(scene, camera)
      // Copy before the browser presents the WebGPU swap chain.
      ctx.drawImage(renderer.domElement, x, top, w, h)
      const pixels = ctx.getImageData(x, top, w, h).data
      let orange = 0, dark = 0, clipped = 0
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] - pixels[i + 2] > 74 && pixels[i] > 154) orange++
        if (pixels[i + 1] < 128) dark++
        if (pixels[i] > 251 && pixels[i + 1] > 251 && pixels[i + 2] > 251) clipped++
      }
      if (!orange || !dark) throw Error('Empty view ' + title)
      checks.push({ title, orange, dark, clipped, pixels: w * h })
      ctx.fillStyle = '#705c47'
      ctx.font = 'bold 24px Arial'
      ctx.fillText(title, x, height - 31)
      x += w + gap
    }
    await device.queue.onSubmittedWorkDone()
    if (errors.length) throw Error(errors.join('\n'))
    return { id, swatches, checks, png: sheet.toDataURL('image/png').split(',')[1] }
  }
  return { capture, report: { backend: 'WebGPU', width, height, views, trace } }
}
