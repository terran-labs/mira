/**
 * The page behind bone-cost.mjs (#1065): a crowd of animals, the same skin every time, on skeletons of
 * different sizes. Every batch is built once and shown in turn, so warm-up, clocks and heat fall on all alike.
 */
import * as THREE from 'three/webgpu'
import { FaunaBatch } from '../src/world/creatures/worldFauna/batch'
import { Sculpt, joint, materials, randomStream } from '../src/world/creatures/worldFauna/sculpt'
import { strand } from '../src/world/creatures/worldFauna/skin'

interface Case { name: string; bones: number; padded: number }
interface Sample { cpu: number; gpu: number; bytes: number; writes: number }

const query = new URLSearchParams(location.search), animals = Number(query.get('animals') ?? 40)
const CASES: Case[] = [24, 32, 48, 64].flatMap(n => [
  { name: `${n} bones, all used`, bones: n, padded: n }, { name: `12 used, padded to ${n}`, bones: 12, padded: n }])

/** A body of about 9,000 triangles over a row of bones, each a joint in a chain. */
function creature(ctx: ConstructorParameters<typeof Sculpt>[0], parent: THREE.Object3D, bones: number) {
  const root = joint(parent, 'Animal'), chain: THREE.Group[] = []
  for (let i = 0; i < bones; i++) chain.push(joint(chain.at(-1) ?? root, `Bone ${i}`, i ? 1.4 / bones : -.7, i ? 0 : .7))
  const hold = strand(root, chain[0], chain.slice(1).map((bone, i) => ({
    bone, at: new THREE.Vector3(-.7 + 1.4 * (i + 1) / bones, .7, 0), way: new THREE.Vector3(1, 0, 0), soft: 1.4 / bones })))
  const body = new Sculpt(ctx, root, 'Coat', false, hold)
  body.loft([[-.7, .7, 0, .05], [-.4, .7, 0, .22], [0, .7, 0, .25], [.4, .75, 0, .2], [.7, .9, 0, .06]], 0xccbbaa, { rings: 48, steps: 24 })
  body.finish()
  return { root, chain }
}

async function run() {
  const canvas = document.createElement('canvas')
  document.body.append(canvas)
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: false, trackTimestamp: true, forceWebGL: query.has('webgl') })
  await renderer.init()
  renderer.setPixelRatio(1)
  renderer.setSize(1920, 1080)
  renderer.shadowMap.enabled = true
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(50, 16 / 9, .1, 200)
  camera.position.set(0, 9, 18)
  camera.lookAt(0, 0, 0)
  scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1))
  // Two shadow views and the picture itself: what a desktop level draws an animal in.
  for (const x of [-6, 6]) {
    const sun = new THREE.DirectionalLight(0xffffff, 1)
    sun.position.set(x, 14, 6)
    sun.castShadow = true
    sun.shadow.mapSize.set(1024, 1024)
    Object.assign(sun.shadow.camera, { left: -14, right: 14, top: 14, bottom: -14, far: 60 })
    scene.add(sun)
  }
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(60, 60).rotateX(-Math.PI / 2), new THREE.MeshStandardNodeMaterial({ color: 0x668855 }))
  ground.receiveShadow = true
  scene.add(ground)

  const palette = materials(false)
  const crowds = CASES.map(({ bones, padded }) => {
    const top = new THREE.Group(), batch = new FaunaBatch(), herd: ReturnType<typeof creature>[] = []
    scene.add(top)
    const wide = Math.ceil(Math.sqrt(animals * 1.6))
    for (let i = 0; i < animals; i++) {
      const one = batch.alike(creature, () => creature({ mobile: false, batch, palette, random: randomStream(5) }, top, bones))
      one.root.position.set((i % wide - (wide - 1) / 2) * 1.9, 0, (Math.floor(i / wide) - animals / wide / 2) * 2)
      herd.push(one)
    }
    batch.build(top, palette.fur, palette.polished, true, undefined, padded)
    return { top, batch, herd }
  })

  let bytes = 0, writes = 0
  const queue = (renderer.backend as unknown as { device?: GPUDevice }).device?.queue
  if (queue) {
    const write = queue.writeBuffer.bind(queue)
    queue.writeBuffer = (buffer: GPUBuffer, at: number, data: AllowSharedBufferSource, from?: number, size?: number) => {
      writes++
      bytes += size !== undefined ? size * (ArrayBuffer.isView(data) ? (data as Float32Array).BYTES_PER_ELEMENT ?? 1 : 1) : data.byteLength
      write(buffer, at, data as ArrayBuffer, from, size)
    }
  }
  const frame = async (n: number, t: number): Promise<Sample> => {
    crowds.forEach((crowd, i) => { crowd.top.visible = i === n })
    bytes = writes = 0
    const start = performance.now()
    for (const { root, chain } of crowds[n].herd) {
      root.rotation.y = .3 * Math.sin(t + root.position.x)
      for (let i = 1; i < chain.length; i++) chain[i].rotation.z = 1.2 / chain.length * Math.sin(2 * t + i * .2)
    }
    crowds[n].batch.sync()
    renderer.render(scene, camera)
    const cpu = performance.now() - start
    const sent = { bytes, writes }
    await renderer.resolveTimestampsAsync(THREE.TimestampQuery.RENDER)
    return { cpu, gpu: renderer.info.render.timestamp, ...sent }
  }
  const next = () => new Promise(done => requestAnimationFrame(done))
  // Every pipeline built and every case drawn before anything counts.
  for (let n = 0; n < CASES.length; n++) for (let i = 0; i < 12; i++) { await frame(n, i / 60); await next() }
  const rows = CASES.map(() => [] as Sample[]), rounds = Number(query.get('rounds') ?? 6), frames = Number(query.get('frames') ?? 40)
  for (let round = 0; round < rounds; round++) for (let k = 0; k < CASES.length; k++) {
    const n = round % 2 ? CASES.length - 1 - k : k // there and back, so a drift cancels
    for (let i = 0; i < frames; i++) {
      const sample = await frame(n, (round * frames + i) / 60)
      if (i >= 8) rows[n].push(sample) // the first frames after a change carry its cost
      await next()
    }
  }
  const middle = (list: number[]) => { const v = [...list].sort((a, b) => a - b); return v[v.length >> 1] }
  const { triangles, drawCalls } = renderer.info.render
  return {
    backend: queue ? 'WebGPU' : 'WebGL 2', animals, triangles, drawCalls, uniformLimit: queue ? (renderer.backend as unknown as { device: GPUDevice }).device.limits.maxUniformBufferBindingSize : undefined,
    rows: CASES.map((each, n) => ({ ...each, frames: rows[n].length, cpu: middle(rows[n].map(s => s.cpu)), gpu: middle(rows[n].map(s => s.gpu)),
      bytes: middle(rows[n].map(s => s.bytes)), writes: middle(rows[n].map(s => s.writes)),
      spread: [.25, .75].map(q => [...rows[n]].map(s => s.cpu).sort((a, b) => a - b)[Math.floor(rows[n].length * q)]) })),
  }
}
run().then(result => { Object.assign(window, { result }) }, error => { Object.assign(window, { result: { error: String(error?.stack ?? error) } }) })
