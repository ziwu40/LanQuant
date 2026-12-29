// Use full precision. All secondary features exist in both historical and daily bars.
export const order41=(a,b)=>b.prob-a.prob||b.money-a.money||a.turn-b.turn||a.price-b.price
export function ranked(rows){
 rows.sort(order41)
 for(let i=0;i<rows.length;){
  let k=i+1
  while(k<rows.length&&rows[k].prob===rows[i].prob)k++
  for(let j=i;j<k;j++)Object.assign(rows[j],{rank:i+1,ties:k-i,percentile:100*(rows.length-(i+k)/2)/rows.length})
  i=k
 }
 return rows
}
export function take41(list,n,limit=2,compare=order41){
 const counts=new Map(),picked=[]
 const sorted=list.slice().sort(compare)
 for(let i=0;i<sorted.length;){
  let j=i+1
  while(j<sorted.length&&compare(sorted[i],sorted[j])===0)j++
  const group=sorted.slice(i,j),total=new Map()
  for(const r of group)total.set(r.sector,(total.get(r.sector)||0)+1)
  for(const r of group){
   let reason=''
   if(j-i>n-picked.length&&j-i>1&&r===group[0]){for(const x of group)x.cutReason='全部排序字段相同，边界组不强行选取';return picked}
   if((counts.get(r.sector)||0)+total.get(r.sector)>limit)reason='行业名额不足'
   else if(picked.length>=n)reason='超出复核名额'
   if(reason){r.cutReason=reason;continue}
   picked.push(r);counts.set(r.sector,(counts.get(r.sector)||0)+1)
   total.set(r.sector,total.get(r.sector)-1)
  }
  i=j
 }
 return picked
}
