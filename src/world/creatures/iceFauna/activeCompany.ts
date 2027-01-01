import type { FoxCompany } from './foxCompany'

// Let the HUD read the local invitation without loading Glacial in the lobby.
export let activeCompany: FoxCompany | undefined
export function showCompany(company?: FoxCompany) { activeCompany = company }
