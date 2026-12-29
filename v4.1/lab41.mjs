import {guards} from './filters4.mjs'
import {order41,take41} from './rank41.mjs'
import {history} from './history.mjs'
import {read,save,folder} from './sources.mjs'
import {gapLimit} from './paper.mjs'
import fs from 'node:fs'
const db=history(),scores=read('universal'),dates=db.index.map(x=>x[0]),last=dates.length-1
function panel(source,guardOpts={}){
 const result=new Map()
 for(const [j,group] of source){
   if(dates[j]<'2025')continue
   const pool=[]
   for(const [code,prob] of group){
    const s=db.stocks[code],i=s.pos(dates[j]),a=s.at(i)
    const q={date:a[0],close:a[2],money:a[5],turn:a[6],change:Math.round((a[4]/s.at(i-1)[4]-1)*1e4)/100,st:a[7]===1}
    if(guards(s,q,guardOpts).reasons.length)continue
    pool.push({code,prob,amount:q.money,money:q.money,turn:q.turn,sector:s.sector,price:a[2],close:a[4]})
   }
   result.set(j,pool)
 }
 return result
}
const legacy=(a,b)=>b.prob-a.prob||a.code.localeCompare(b.code)
function choose(pool,order=order41,min=.51,options={}){
 return new Map([...pool].map(([j,list])=>[j,list.filter(x=>x.prob>=min).sort(order)]))
}

const limit=(s,st,d)=>s.venue==='BJ'?.30:/^(68|30)/.test(s.code)?.20:st===1&&d<'2026-07-06'?.05:.10

function simulate(plans,fee,mode="close",trace=false,options={}){
 let slots=0,retained=0,notional=0,exposure=0,flat=0;const picks=new Set()

 const start=scores[0][0]+1,held=new Map(),log=[],daily=[]
 let nav=1e6,cash=nav,peak=nav,dd=0,wins=0,closed=0,blocked=0,fees=0,writeoffs=0
 const trade=(d,side,c,value,cost,signal)=>{notional+=value;if(trace)log.push([d,side,c,value.toFixed(2),cost.toFixed(2),signal])}
 for(let j=start;j<=last;j++){
 const d=dates[j]
 for(const [c,h] of held)if(h.s.out&&h.s.out<=d){
 held.delete(c);closed++;writeoffs++;trade(d,'退出归零',c,0,0,h.d)
 }
 const list=plans.get(j-1)
 if(list){
 const due=mode!=='close'&&plans.has(j+4)?j+5:j+4
 const desired=new Set(take41(list,10).map(r=>r.code))
 for(const [c,h] of held){
   if(mode==='close'||h.end>j)continue
   if(mode==='retain'&&desired.has(c)){h.end=due;retained++;if(trace)log.push([d,'续持',c,0,0,dates[j-1]]);continue}
   const i=h.s.pos(d),bar=h.s.at(i)
   if(!bar||i<1||bar[3]/h.s.at(i-1)[4]-1<=-limit(h.s,bar[7],d)+.001){
    blocked++;if(trace)log.push([d,'开盘退出受阻',c,0,0,h.d]);continue
   }
   const value=h.units*bar[3],cost=value*(fee+.0005)
   cash+=value-cost;fees+=cost;closed++;wins+=+(value-cost>h.spent);held.delete(c)
   trade(d,'开盘卖出',c,value,cost,h.d)
 }
 const sectors=new Map()
 for(const h of held.values())sectors.set(h.s.sector,(sectors.get(h.s.sector)||0)+1)
 let quota=(options.n||10)-held.size
 for(const row of list){
 const c=row.code
 if(!quota)break
 if(held.has(c)||(sectors.get(row.sector)||0)>=(options.industry||2))continue
 quota--;sectors.set(row.sector,(sectors.get(row.sector)||0)+1);slots++;picks.add(d+c)

 const s=db.stocks[c],bar=s.at(s.pos(d))
 // A blocked candidate leaves cash. No replacement after the open.
 if(!bar||bar[7]===1||Math.abs(bar[3]/row.close-1)>gapLimit){blocked++;if(trace)log.push([d,'开盘受阻',c,0,0,dates[j-1]]);continue}
 const lot=c.startsWith('68')?200:100
 const units=Math.floor(Math.min(nav*(options.weight??.08),row.amount*.01,cash/(1+fee))/(bar[1]*lot))*lot
 if(units<lot){blocked++;if(trace)log.push([d,'资金或手数不足',c,0,0,dates[j-1]]);continue}
 const value=bar[1]*units,cost=value*fee
 cash-=value+cost;fees+=cost
 held.set(c,{s,units:value/bar[3],price:bar[3],spent:value+cost,d:dates[j-1],end:due})
 trade(d,'买入',c,value,cost,dates[j-1])
 }
 }
 for(const [c,h] of held){
 const i=h.s.pos(d),bar=h.s.at(i)
 if(bar)h.price=bar[4]
 if(j<h.end)continue
 if(!bar||i<1||bar[4]/h.s.at(i-1)[4]-1<=-limit(h.s,bar[7],d)+.001){blocked++;if(trace)log.push([d,'收盘退出受阻',c,0,0,h.d]);continue}
 const value=h.units*h.price,cost=value*(fee+.0005)
 cash+=value-cost;fees+=cost;closed++;wins+=+(value-cost>h.spent);held.delete(c)
 trade(d,'卖出',c,value,cost,h.d)
 }
 nav=cash
 for(const h of held.values())nav+=h.units*h.price
 if(!(cash>=-.001&&nav>0))throw Error('账户异常')
 peak=Math.max(peak,nav);dd=Math.min(dd,nav/peak-1)
 exposure+=1-cash/nav;if(held.size===0)flat++
 daily.push([d,nav/1e6,nav/peak-1,1-cash/nav,db.index[j][2]/db.index[start][1]])
 }
 function segmentDD(block){
 let peak=block[0],worst=0
 for(const v of block){peak=Math.max(peak,v);worst=Math.min(worst,v/peak-1)}
 return worst
}
const y=daily.findLast(r=>r[0]<'2026')[1]
 return {picks,stats:{dd25:segmentDD([1,...daily.filter(r=>r[0]<"2026").map(r=>r[1])]),dd26:segmentDD([y,...daily.filter(r=>r[0]>="2026").map(r=>r[1])]),slots,retained,notional,turnover:notional/(2e6),exposure:exposure/daily.length,flat,start:dates[start],end:dates[last],days:daily.length,total:nav/1e6-1,dd,fees,closed,win:closed?wins/closed:0,blocked,remaining:held.size,writeoffs,first:y-1,second:nav/1e6/y-1,benchmark:daily.at(-1)[4]-1},daily,log}
}

const pool=panel(scores),base=choose(pool,legacy),updated=choose(pool)
const output=[],logs=[['情景','日期','方向','代码','成交额','费用','信号日']]
const write=(name,rows)=>fs.writeFileSync(folder+'../'+name+'.csv','\ufeff'+rows.map(a=>a.join(',')).join('\r\n'))
function add(name,plans,mode='close',options={},trace=false){
 for(const fee of [.0007,.002]){
  const r=simulate(plans,fee,mode,trace,options)
  output.push({name,bp:Math.round(fee*10000),...r.stats})
  if(trace)for(const line of r.log)logs.push([name+'-'+Math.round(fee*10000),...line])
 }
}
add('4.0 代码序',base,'close',{},true)
if(Math.abs(output[0].total-read('universalTest').gate.total)>1e-9)throw Error('未复现4.0，停止导出')
add('4.1 成交额',updated,'close',{},true)
add('取消门槛',choose(pool,order41,0))
add('同日开盘全换',updated,'open',{},true)
add('同日开盘续持',updated,'retain',{},true)
for(const k of ['walk','grid']){
 const data=read(k+'Scores41')
 if(data)add(k==='walk'?'滚动树数':'滚动扩展',choose(panel(data)))
}
for(const t of [20,40]){
 const data=read('fixed'+t)
 if(data)add('同规则 '+t+' 棵',choose(panel(data)))
}
for(const options of [{n:5},{n:15},{industry:1},{industry:3},{weight:.05},{weight:.1}]){
 add(Object.keys(options)[0]+'='+Object.values(options)[0],choose(pool,order41,.51,options),'close',options)
}
for(const opts of [{amount:3e7},{amount:1e8},{turn:10},{turn:20},{change:5},{change:9},{age:60},{age:120}]){
 add(Object.keys(opts)[0]+'='+Object.values(opts)[0],choose(panel(scores,opts)))
}
const overlap=(a,b)=>{let n=0,t=0;for(const [j,rows] of a){const head=x=>{const seen=new Map(),head=[];for(const r of x){let k=seen.get(r.sector)||0;if(k>=2)continue;seen.set(r.sector,k+1);head.push(r);if(head.length===10)break}return head};const codes=new Set(head(b.get(j)).map(r=>r.code));for(const r of head(rows)){n++;t+=+codes.has(r.code)}}return t/n}
let seed=20261228
const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296}
const ties=[],small=new Map([...pool].map(([j,a])=>[j,a.filter(x=>x.prob>=.51)]))
for(let n=0;n<200;n++){
 const startSeed=seed
 for(const a of small.values())for(const x of a)x.lot=random()
 const plans=choose(small,(a,b)=>b.prob-a.prob||a.lot-b.lot)
 ties.push({seed:startSeed,overlap:overlap(base,plans),...simulate(plans,.0007).stats})
}
const distribution={}
for(const key of ['total','second','dd','flat','overlap']){
 const ordered=ties.map(x=>x[key]).sort((a,b)=>a-b)
 distribution[key]=[9,49,99,149,189].map(i=>ordered[i])
}
const share=ties.filter(x=>x.second<=output[0].second).length/ties.length
const report={updatedOverlap:overlap(base,updated),distribution,share,output}
const fields=['name','bp','total','first','second','dd','dd25','dd26','closed','retained','notional','turnover','fees','blocked','exposure','flat']
write('4.1参数对照',[['方法','单边基点','累计','2025','2026段','回撤','2025回撤','2026回撤','平仓','续持','双边成交额','单边成交额折初始本金倍数','费用','受阻','平均仓位','收盘空仓日'],...output.map(r=>fields.map(k=>r[k]))])
write('4.1逐笔执行',logs)
write('4.1同分打乱',[['初始种子','与代码序重合率',...fields.slice(2)],...ties.map(r=>[r.seed,r.overlap,...fields.slice(2).map(k=>r[k])])])
save('lab41',report)
console.log('overlap',report.updatedOverlap,share,distribution)
console.table(output.slice(0,14).map(({name,bp,total,second,dd,retained})=>({name,bp,total,second,dd,retained})))

