import * as THREE from 'three/webgpu'
import { freeRetired, type RetireRenderer } from '../../core/retire'
import { paletteFor } from '../../world/terrain/palettes'
import { cameraInWater, liquidDaylight } from '../../world/water/daylight'
import { visibleBounds } from '../vehicleLab/logic'
import type { Exhibit, Model } from './types'

interface Tile {
  model: Model
  scene: THREE.Scene
  camera: THREE.PerspectiveCamera
  canvas: HTMLCanvasElement
  surface: CanvasRenderingContext2D
  centre: THREE.Vector3
  radius: number
  floor?: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>
  last: number
  underwater: boolean
}

export class Stage {
  private readonly renderer = new THREE.WebGPURenderer({ antialias: true })
  private tiles: Tile[] = []
  private version = 0
  private next = 0
  private yaw = -.68
  private pitch = .52
  private zoom = 1
  private readonly ready: Promise<unknown>

  constructor(private grid: HTMLElement) {
    this.renderer.shadowMap.enabled = true
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.ready = this.renderer.init()
    let drag: { x: number; y: number; id: number } | undefined
    grid.addEventListener('pointerdown', event => {
      if (!(event.target instanceof HTMLCanvasElement)) return
      drag = { x: event.clientX, y: event.clientY, id: event.pointerId }
      event.target.setPointerCapture(event.pointerId)
    })
    grid.addEventListener('pointermove', event => {
      if (drag?.id !== event.pointerId) return
      this.yaw -= (event.clientX - drag.x) * .013
      this.pitch = THREE.MathUtils.clamp(this.pitch + (event.clientY - drag.y) * .008, .06, 1.45)
      drag = { x: event.clientX, y: event.clientY, id: event.pointerId }
    })
    grid.addEventListener('lostpointercapture', () => { drag = undefined })
    grid.addEventListener('wheel', event => {
      if (this.tiles.length !== 1 || !(event.target instanceof HTMLCanvasElement)) return
      event.preventDefault()
      this.zoom = THREE.MathUtils.clamp(this.zoom * Math.exp(event.deltaY * .001), .45, 3)
    }, { passive: false })
    void this.ready.then(() => this.renderer.setAnimationLoop(() => this.draw()), () => {})
  }

  async show(exhibit: Exhibit, looks: readonly { look: number; label: string }[]) {
    const version = ++this.version
    for (const tile of this.tiles) {
      tile.model.dispose?.()
      tile.floor?.geometry.dispose()
      tile.floor?.material.dispose()
      tile.scene.traverse(obj => { if (obj instanceof THREE.DirectionalLight) obj.dispose() })
      tile.scene.clear()
    }
    this.tiles = []
    this.grid.replaceChildren()
    this.grid.classList.toggle('single', looks.length === 1)
    this.zoom = 1
    await this.ready
    const framing = new THREE.Box3()
    for (const { look, label } of looks) {
      if (version !== this.version) return
      const camera = new THREE.PerspectiveCamera(34, 1, .02, 3000)
      const model = await exhibit.build(look, { renderer: this.renderer, camera })
      if (version !== this.version) { model.dispose?.(); return }
      const scene = new THREE.Scene()
      const palette = paletteFor(look)
      const underwater = exhibit.category === 'Creatures' || /kelp|seagrass|seaweed|lantern-plume/.test(exhibit.id)
      scene.background = new THREE.Color(underwater ? palette.seaDeep : palette.groundDark)
        .lerp(new THREE.Color(underwater ? 0x30595e : 0x737d77), .48)
      scene.fog = new THREE.FogExp2(scene.background, .001)
      scene.add(model.object, new THREE.HemisphereLight(0xfff9ea, 0x899697, 2.15))
      const key = new THREE.DirectionalLight(0xffedcf, 2.7)
      key.position.set(-4, 7, 3)
      scene.add(key)
      const box = exhibit.category === 'Vegetation' ? new THREE.Box3().setFromObject(model.object) : visibleBounds(model.object)
      const centre = box.isEmpty() ? new THREE.Vector3() : box.getCenter(new THREE.Vector3())
      if (exhibit.category === 'Structures') centre.y = Math.max(0, box.max.y) * .44
      if (model.radius && exhibit.category !== 'Vehicles') centre.set(0, 0, 0)
      let radius = model.radius ?? box.getBoundingSphere(new THREE.Sphere()).radius
      if (!(radius > 0 && Number.isFinite(radius))) radius = 3
      key.position.multiplyScalar(radius)
      if (exhibit.category === 'Structures' || exhibit.category === 'Vehicles') {
        key.castShadow = true
        Object.assign(key.shadow.camera, { left: -radius, right: radius, top: radius, bottom: -radius, far: radius * 14 })
        key.shadow.normalBias = radius * .001
        key.shadow.mapSize.set(512, 512)
      }
      const figure = document.createElement('figure')
      const canvas = document.createElement('canvas')
      canvas.setAttribute('aria-label', exhibit.label + ' in ' + label)
      const caption = document.createElement('figcaption')
      caption.textContent = label
      figure.append(canvas, caption)
      this.grid.append(figure)
      const surface = canvas.getContext('2d', { alpha: false })!
      const tile: Tile = { model, scene, camera, canvas, surface, centre, radius, underwater, last: 0 }
      if (exhibit.category === 'Structures' || exhibit.category === 'Vehicles') {
        const floor = new THREE.Mesh(new THREE.PlaneGeometry(radius * 120, radius * 120),
          new THREE.MeshStandardMaterial({color: new THREE.Color(palette.groundDark).lerp(new THREE.Color(0x46514a), .5), roughness: 1}))
        floor.receiveShadow = true
        floor.rotation.x = -Math.PI / 2
        floor.position.y = exhibit.category === 'Structures' ? -.025 : box.min.y - .01
        scene.add(floor)
        tile.floor = floor
      }
      this.tiles.push(tile)
      framing.expandByPoint(centre)
    }
    // Use one camera target and one metre scale for every biome, including different landmarks.
    const target = framing.getCenter(new THREE.Vector3())
    const fit = Math.max(...this.tiles.map(tile => tile.radius + tile.centre.distanceTo(target)))
    for (const tile of this.tiles) {
      tile.centre.copy(target)
      tile.radius = fit
    }
  }

  private draw() {
    if (!this.tiles.length) return
    const tile = this.tiles[this.next++ % this.tiles.length]
    const { canvas, camera, radius, centre } = tile
    const scale = Math.min(devicePixelRatio, 1.5)
    const w = Math.round(canvas.clientWidth * scale), h = Math.round(canvas.clientHeight * scale)
    if (!w || !h) return
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h }
    const backing = this.renderer.domElement
    if (backing.width !== w || backing.height !== h) this.renderer.setSize(w, h, false)
    camera.aspect = w / h
    camera.updateProjectionMatrix()
    const distance = radius * (this.tiles.length > 1 && camera.aspect > 1.5 ? 2.65 : 3.5) * this.zoom
    camera.position.setFromSphericalCoords(distance, Math.PI / 2 - this.pitch, this.yaw).add(centre)
    camera.lookAt(centre)
    const now = performance.now()
    tile.model.update?.(tile.last ? Math.min(.25, (now - tile.last) / 1000) : 0)
    tile.last = now
    cameraInWater.value = Number(tile.underwater)
    liquidDaylight.value = tile.underwater ? .15 : 1
    this.renderer.render(tile.scene, camera)
    tile.surface.drawImage(backing, 0, 0)
    canvas.dataset.drawn = 'true'
    freeRetired(this.renderer as unknown as RetireRenderer)
  }
}
