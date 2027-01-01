interface CompanyInvitation { readonly inviting: boolean }

// Let the HUD read the local invitation without loading Glacial in the lobby.
export let activeCompany: CompanyInvitation | undefined
export function showCompany(company?: CompanyInvitation) { activeCompany = company }
