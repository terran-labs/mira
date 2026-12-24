// Three matched development studies. Arch band and step are metres.
const take = import.meta.env.DEV && typeof location !== 'undefined'
  ? new URLSearchParams(location.search).get('study1065') : null
const designs = {
  // Turbine. Wide twisted blades and a fine polished arch return.
  1: { count: 9, sweep: .32, width: .20, dish: .16, split: false, band: .044, step: .019 },
  // Switchback. Forked spokes and deep protective sills.
  2: { count: 5, sweep: .05, width: .092, dish: .20, split: true, band: .085, step: .061 },
  // Prism. Broad machined facets and short dark gaps.
  3: { count: 6, sweep: -.15, width: .34, dish: .105, split: false, band: .064, step: .033 },
}
export const roadStudy = take === '1' || take === '2' || take === '3' ? designs[take] : null
