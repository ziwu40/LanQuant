import {accounts,infer} from './signal.mjs'
export const fields=['收盘涨跌','日内实体','跳空','振幅','收盘位置','上影','下影','换手','成交额','成交股数','成交均价偏离','盈利收益率','账面市值比','净资产收益率近似','经营现金流收益率','财报可用性']
export function point(s,r,delta){
 const [d,o,p,,,amt,turn,,v,h,l]=r
 if(!(o>0&&p>0&&amt>0&&v>0&&turn>=0&&l>0&&h>=l&&Number.isFinite(delta)))return
 const f=accounts(s,d,p)
 return [delta,p/o-1,o*(1+delta)/p-1,(h-l)/p,h>l?(p-l)/(h-l):.5,(h-Math.max(o,p))/p,(Math.min(o,p)-l)/p,turn,Math.log(amt),Math.log(v),p*v/amt-1,...f.values].map(Math.fround)
}
export function asBar(x){return [x.date,x.open,x.close,x.open,x.close,x.money,x.turn,/ST|退/.test(x.name)?1:0,x.volume,x.high,x.low]}
export function compute(s,q,m){
 const x=point(s,asBar(q),q.change/100)
 if(!x)return
 const {prob,parts}=infer(x,m,true)
 return {prob,parts:parts.map(p=>({...p,name:fields[p.index]}))}
}
