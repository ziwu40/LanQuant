// Historical attribution only. Not a tradable NAV. Match entry dates, sector and invested cash.
// Exclude a pair if the fifth close is missing or exit was constrained, and report counts.
import {history} from './history.mjs'
import {read,folder,save} from './sources.mjs'
import {guards} from './filters4.mjs'
import {gapLimit} from './paper.mjs'
import fs from 'node:fs'
const db=history(),scores=read('universal'),dates=db.index.map(v=>v[0])
const trades=fs.readFileSync(folder+'../4.1逐笔执行.csv','utf8').trim().split(/\r?\n/).slice(1).map(r=>r.split(',')).filter(r=>r[0]==='4.1 成交额-7')
const buys=trades.filter(r=>r[2]==='买入'),sells=new Map(trades.filter(r=>r[2]==='卖出').map(r=>[r[3]+r[6],r[1]]))
const groups=[]
for(const [j,all] of scores){
 const date=dates[j],orders=buys.filter(r=>r[6]===date),pool=new Map()
 const entry=dates[j+1],exit=dates[j+5],actual=new Set(orders.map(r=>r[3]))
 for(const [code] of all){
  const s=db.stocks[code],i=s.pos(date),a=s.at(i),b=s.at(s.pos(entry))
  if(!b||b[7]===1||Math.abs(b[3]/a[4]-1)>gapLimit)continue
  if(guards(s,{date,close:a[2],money:a[5],turn:a[6],change:Math.round((a[4]/s.at(i-1)[4]-1)*1e4)/100,st:a[7]===1}).reasons.length)continue
  pool.set(code,{s,sector:s.sector,amt:a[5],open:b[1],entry:b[3],code})
 }
 const outcome=x=>{
  const i=x.s.pos(exit),bar=x.s.at(i)
  if(!bar||!i)return null
  const limit=x.s.venue==='BJ'?.30:/^(68|30)/.test(x.code)?.20:bar[7]===1&&exit<'2026-07-06'?.05:.10
  if(bar[4]/x.s.at(i-1)[4]-1<=-limit+.001)return null
  return bar[4]/x.entry-1
 }
 const group=[]
 for(const [,,,code,value] of orders){
  const a=pool.get(code)
  if(!a||sells.get(code+date)!==exit||outcome(a)==null)continue
  const choices=[...pool.values()].filter(x=>!actual.has(x.code)&&x.sector===a.sector&&x.amt>=value*100&&x.open*(x.code.startsWith('68')?200:100)<=+value&&Math.abs(Math.log(x.amt/a.amt))<=Math.log(2))
  group.push({value:+value,code,ret:outcome(a),choices:choices.map(x=>({code:x.code,ret:outcome(x)}))})
 }
 groups.push({date,group})
}
let state=20261229
const rand=()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state/4294967296}
const detailed=[]
for(let trial=1;trial<=200;trial++){
 const seed=state,segments={2025:[],2026:[]}
 for(const {date,group} of groups){
  const used=new Set()
  for(const r of group){
   const options=r.choices.filter(x=>!used.has(x.code))
   if(!options.length)continue
   const x=options[Math.floor(rand()*options.length)]
   used.add(x.code)
   if(x.ret==null)continue
   segments[date.slice(0,4)].push([r.value,r.ret,x.ret])
  }
 }
 for(const [year,pairs] of Object.entries(segments)){
  const amount=pairs.reduce((s,x)=>s+x[0],0)
  const mean=k=>pairs.reduce((s,x)=>s+x[0]*x[k],0)/amount
  detailed.push({trial,seed,year,matched:pairs.length,total:buys.filter(r=>r[1].startsWith(year)).length,amount,actual:mean(1),control:mean(2),diff:mean(1)-mean(2)})
 }
}
const out={}
for(const year of ['2025','2026']){
 const a=detailed.filter(x=>x.year===year)
 const q=key=>[9,99,189].map(i=>a.map(x=>x[key]).sort((x,y)=>x-y)[i])
 out[year]={total:a[0].total,count:q('matched'),diff:q('diff')}
}
fs.writeFileSync(folder+'../4.1同行业等金额对照.csv','\ufeff'+['轮次,种子,年份,配对数,实际买入数,配对投入金额,实际五日加权毛收益,对照五日加权毛收益,差额',...detailed.map(r=>Object.values(r).join(','))].join('\r\n'))
save('match41',out)
console.log(out)
