// BS.1770 K weighting at the synthesis rate, then absolute and relative
// loudness gates on overlapping 400 ms windows.
function weighted(samples,rate) {
  function filter(x,f,q,g) {
    const k=Math.tan(Math.PI*f/rate), z=1+k/q+k*k, a=2*(k*k-1)/z, b=(1-k/q+k*k)/z
    const v=10**(g/20), m=v**.4996667741545416
    const c=g ? (v+m*k/q+k*k)/z : 1, d=g ? 2*(k*k-v)/z : -2, e=g ? (v-m*k/q+k*k)/z : 1
    let u=0,w=0
    return x.map(value=>{const y=c*value+u; u=d*value-a*y+w; w=e*value-b*y; return y})
  }
  return filter(filter(samples,1681.97445,.707175,3.99984),38.13547,.500327,0)
}
const mean = xs=>xs.reduce((x,y)=>x+y,0)/xs.length
export function loudness(stereo,rate) {
  const [l,r]=stereo.map(x=>weighted(x,rate)), energy=[], n=rate*.4
  for(let i=0;i+n<=l.length;i+=n/4){
    let sum=0
    for(let j=i;j<i+n;j++)sum+=l[j]**2+r[j]**2
    if(sum/n>1.17e-7)energy.push(sum/n)
  }
  const gate=mean(energy)*.1
  return -.691+10*Math.log10(mean(energy.filter(e=>e>=gate)))
}
