const take = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('study1065') : null
const profiles = {
  1: { count: 7, stations: 3, width: .052, sweep: .32, dish: .012, split: false, loop: 'silver' },
  2: { count: 5, stations: 4, width: .086, sweep: -.115, dish: .024, split: false, loop: 'accent' },
  3: { count: 6, stations: 2, width: .024, sweep: 0, dish: 0, split: true, loop: 'gloss' },
}
export const roadStudy = take === '1' || take === '2' || take === '3' ? profiles[take] : null
