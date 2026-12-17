import * as T from 'three/webgpu'
import type { PlanetRecipe } from '../../world/planetRecipes'
import { AlienSkyMesh } from '../../world/sky/AlienSkyMesh'
import { SkyEnvironmentMap } from '../../world/sky/SkyEnvironmentMap'
import { currentSkyParams } from '../../world/sky/skyParams'
import { betaM, betaR, horizonColors, sunDirection, sunE, twilightAmount, twilightTint, TWILIGHT_LEVEL } from '../../world/sky/skyMath'
import type { TerrainMaterial } from '../../world/terrain/material'
import type { createWaterSurface } from '../../world/water/surface'
import { SPACE_BASE_LIGHTING, type SpaceBaseLightingId } from './spaceBasesState'

export function createSpaceBasesLighting(
  scene: T.Scene,
  renderer: T.WebGPURenderer,
  ground: TerrainMaterial,
  water: ReturnType<typeof createWaterSurface>,
  compact: boolean,
  shadowsEnabled: boolean,
) {
  const sky = new AlienSkyMesh()
  sky.scale.setScalar(9000)
  const key = new T.DirectionalLight()
  const fill = new T.HemisphereLight()
  const fog = new T.FogExp2(SPACE_BASE_LIGHTING.day.fogColor, 0)
  const reflections = new SkyEnvironmentMap(scene, renderer, sky)
  const keyAxis = new T.Vector3(0.6, 0.5, -0.5).normalize()
  const siteSize = new T.Vector3()
  const lastVehiclePosition = new T.Vector3(Infinity, Infinity, Infinity)
  const lastVehicleOrientation = new T.Quaternion()
  let lastVehicleShadow = -Infinity

  renderer.shadowMap.enabled = shadowsEnabled
  key.castShadow = shadowsEnabled
  key.shadow.autoUpdate = false
  key.shadow.mapSize.setScalar(compact ? 1024 : 1536)
  key.shadow.intensity = 0.9
  key.shadow.radius = 1.4
  ground.setDetail(0.72)
  scene.fog = fog
  scene.add(sky, key, key.target, fill)

  function invalidateShadows(): void {
    if (shadowsEnabled) key.shadow.needsUpdate = true
  }

  function aimKey(): void {
    const shadowCamera = key.shadow.camera
    const radius = Math.max(45, siteSize.length() * 0.5)
    // Include the ground where bridges and pylons cast at low light, inside one local map.
    const spread = radius + Math.min(150, Math.max(26, siteSize.y * 0.45 / keyAxis.y))
    const distance = radius + 200
    key.position.copy(key.target.position).addScaledVector(keyAxis, distance)
    Object.assign(shadowCamera, {
      left: -spread, right: spread, bottom: -spread, top: spread,
      near: 2, far: distance + spread,
    })
    // The camera fits an entire district. At that scale a fixed world-space
    // offset is smaller than one shadow texel and grazing deck samples can read
    // the next strip of their own surface. Scale both offsets with map coverage.
    const texel = 2 * spread / key.shadow.mapSize.x
    const grazing = Math.sqrt(Math.max(0, 1 - keyAxis.y * keyAxis.y))
    key.shadow.normalBias = T.MathUtils.clamp(texel * 0.65, 0.09, 0.60)
    key.shadow.bias = -Math.max(0.00012, 0.45 * texel * grazing / (shadowCamera.far - shadowCamera.near))
    shadowCamera.updateProjectionMatrix()
    invalidateShadows()
  }

  function fitSite(bounds: T.Box3): void {
    bounds.getCenter(key.target.position)
    bounds.getSize(siteSize)
    aimKey()
  }

  function apply(id: SpaceBaseLightingId, recipe: PlanetRecipe['values'], look: number): void {
    const preset = SPACE_BASE_LIGHTING[id]
    // An afternoon inspection light shows the bridge profile and retaining walls in the Day view.
    const hour = id === 'day' ? 15.1 : preset.hour
    const solar = sunDirection(hour, Number(recipe['sun.tilt'] ?? 30), Number(recipe['sun.azimuth'] ?? 0))
    const sun = new T.Vector3(...solar)
    const defaults = currentSkyParams()
    const atmosphere = {
      ...defaults,
      rayleighColor: [
        Number(recipe['sky.rayleighR'] ?? defaults.rayleighColor[0]),
        Number(recipe['sky.rayleighG'] ?? defaults.rayleighColor[1]),
        Number(recipe['sky.rayleighB'] ?? defaults.rayleighColor[2]),
      ] as [number, number, number],
      rayleigh: Number(recipe['sky.rayleigh'] ?? defaults.rayleigh),
      turbidity: Number(recipe['sky.turbidity'] ?? defaults.turbidity),
      mieCoefficient: Number(recipe['sky.mieCoefficient'] ?? defaults.mieCoefficient),
      mieDirectionalG: Number(recipe['sky.mieDirectionalG'] ?? defaults.mieDirectionalG),
      atmosphere: Number(recipe['world.atmosphere'] ?? 1),
      blueSunset: Number(recipe['sky.blueSunset'] ?? 0),
    }
    const night = id === 'night'
    sky.betaR.value.fromArray(betaR(atmosphere))
    sky.betaM.value.fromArray(betaM(atmosphere))
    sky.mieDirectionalG.value = atmosphere.mieDirectionalG
    sky.sunDirection.value.copy(sun)
    sky.sunE.value = sunE(sun.y)
    sky.twilightColor.value.fromArray(twilightTint(atmosphere)).multiplyScalar(twilightAmount(sun.y) * TWILIGHT_LEVEL)
    sky.nightColor.value.set(night ? 0.025 : 0, night ? 0.04 : 0, night ? 0.085 : 0)
    sky.starBrightness.value = night ? 1 : 0
    sky.starFieldGain.value = night ? 1 : 0

    keyAxis.copy(sun)
    if (night) keyAxis.negate()
    keyAxis.y = Math.max(keyAxis.y, night ? 0.38 : 0.23)
    keyAxis.normalize()
    key.color.setHex(preset.keyColor)
    key.intensity = preset.keyIntensity
    fill.color.setHex(preset.hemiSky)
    fill.groundColor.setHex(preset.hemiGround)
    fill.intensity = preset.hemiIntensity * (night ? 0.8 : 0.72)
    renderer.toneMappingExposure = preset.exposure

    fog.color.setHex(preset.fogColor)
    if (atmosphere.atmosphere > 0) {
      // Match the horizon in the distance while the nearby model and controls stay clear.
      const { mean } = horizonColors(solar, atmosphere)
      fog.color.lerp(new T.Color().setRGB(
        Math.min(1, mean[0]), Math.min(1, mean[1]), Math.min(1, mean[2]),
      ), 0.32)
    }
    if (look === 8) fog.color.lerp(new T.Color(0x78896b), 0.35)
    if (look === 9) fog.color.lerp(new T.Color(0xa8695b), 0.35)
    const density = Number(recipe['weather.fogDensity'] ?? preset.fogDensity)
    fog.density = atmosphere.atmosphere > 0 ? T.MathUtils.clamp(density * 1.65, 0.0005, 0.00115) : 0
    scene.userData.headlightLevel = night ? 1 : id === 'dusk' ? 0.65 : 0
    ground.setSun(sun, preset.daylight)
    water.setSun(keyAxis, key.color)
    aimKey()
    reflections.update(0, 2)
  }

  function updateVehicleShadow(vehicle: T.Object3D, now: number): void {
    if (!shadowsEnabled || now - lastVehicleShadow < (compact ? 150 : 110)) return
    if (lastVehiclePosition.distanceToSquared(vehicle.position) < 0.16
        && Math.abs(lastVehicleOrientation.dot(vehicle.quaternion)) > 0.9985) return
    lastVehiclePosition.copy(vehicle.position)
    lastVehicleOrientation.copy(vehicle.quaternion)
    lastVehicleShadow = now
    invalidateShadows()
  }

  function dispose(): void {
    reflections.dispose()
    scene.fog = null
    scene.remove(sky, key, key.target, fill)
    key.dispose()
    sky.geometry.dispose()
    for (const material of Array.isArray(sky.material) ? sky.material : [sky.material]) material.dispose()
  }

  return { apply, fitSite, invalidateShadows, updateVehicleShadow, dispose }
}
