import {signal,infer} from './signal.mjs'
import {history,windowBars} from './history.mjs'
import {read,save,folder} from './sources.mjs'
import {filters,gapLimit} from './paper.mjs'
import fs from 'node:fs'
const db=history(),scores=read('scores'),dates=db.index.map(x=>x[0]),last=dates.length-1
const plans=new Map()
for(const [j,rows] of scores){
 const list=[]
 for(const [code,p,prev] of rows){
 const s=db.stocks[code],i=s.pos(dates[j]),a=[]
 for(let t=i-19;t<=i;t++)a.push(s.at(t))
 const f=filters(s,a,19,p)
 if(f.flags.length)continue
 list.push({code,p,prev,amount:f.amount,sector:s.sector,close:a[19][4]})
 }
 plans.set(j,list)
}
const limit=(s,st,d)=>s.venue==='BJ'?.30:/^(68|30)/.test(s.code)?.20:st===1&&d<'2026-07-06'?.05:.10
const model=read('ensemble')
function test(key,min,fee,allowEarly=false){
 let early=0
 const start=scores[0][0]+1,held=new Map(),log=[],daily=[]
 let nav=1e6,cash=nav,peak=nav,dd=0,wins=0,closed=0,blocked=0,fees=0,writeoffs=0
 const trade=(d,side,c,value,cost,signal)=>log.push([d,side,c,value.toFixed(2),cost.toFixed(2),signal])
 for(let j=start;j<=last;j++){
 const d=dates[j]
 for(const [c,h] of held)if(h.s.out&&h.s.out<=d){
 held.delete(c);closed++;writeoffs++;trade(d,'退出归零',c,0,0,h.d)
 }
 if(allowEarly)for(const [c,h] of held){
 if(j<=h.end-4)continue
 const prevDate=dates[j-1],s=h.s,idx=s.pos(prevDate)
 if(!(idx>=60)&&!h.pending)continue
 if(!h.pending){
 const bars=Array.from({length:61},(_,k)=>s.at(idx-60+k)),x=signal(s,bars)
 if(!x||infer(x.map(Math.fround),model)>.49)continue
 }
 const t=s.pos(d),b=s.at(t)
 if(!b||t<1||b[3]/s.at(t-1)[4]-1<=-limit(s,b[7],d)+.001){blocked++;h.pending=true;continue}
 const value=h.units*b[3],cost=value*(fee+.0005)
 cash+=value-cost;fees+=cost;closed++;early++;wins+=+(value-cost>h.spent);held.delete(c)
 trade(d,'提前卖出',c,value,cost,prevDate)
 }
 const list=plans.get(j-1)
 if(list){
 const sectors=new Map()
 for(const h of held.values())sectors.set(h.s.sector,(sectors.get(h.s.sector)||0)+1)
 let quota=10-held.size
 for(const row of list.slice().sort((a,b)=>b[key]-a[key]||a.code.localeCompare(b.code))){
 const c=row.code
 if(!quota||row[key]<min)break
 if(held.has(c)||(sectors.get(row.sector)||0)>=2)continue
 quota--;sectors.set(row.sector,(sectors.get(row.sector)||0)+1)
 const s=db.stocks[c],bar=s.at(s.pos(d))
 // A blocked candidate leaves cash. No replacement after the open.
 if(!bar||bar[7]===1||Math.abs(bar[3]/row.close-1)>gapLimit){blocked++;continue}
 const lot=c.startsWith('68')?200:100
 const units=Math.floor(Math.min(nav*.08,row.amount*.01,cash/(1+fee))/(bar[1]*lot))*lot
 if(units<lot){blocked++;continue}
 const value=bar[1]*units,cost=value*fee
 cash-=value+cost;fees+=cost
 held.set(c,{s,units:value/bar[3],price:bar[3],spent:value+cost,d:dates[j-1],end:j+4})
 trade(d,'买入',c,value,cost,dates[j-1])
 }
 }
 for(const [c,h] of held){
 const i=h.s.pos(d),bar=h.s.at(i)
 if(bar)h.price=bar[4]
 if(j<h.end)continue
 if(!bar||i<1||bar[4]/h.s.at(i-1)[4]-1<=-limit(h.s,bar[7],d)+.001){blocked++;continue}
 const value=h.units*h.price,cost=value*(fee+.0005)
 cash+=value-cost;fees+=cost;closed++;wins+=+(value-cost>h.spent);held.delete(c)
 trade(d,'卖出',c,value,cost,h.d)
 }
 nav=cash
 for(const h of held.values())nav+=h.units*h.price
 if(!(cash>=-.001&&nav>0))throw Error('账户异常')
 peak=Math.max(peak,nav);dd=Math.min(dd,nav/peak-1)
 daily.push([d,nav/1e6,nav/peak-1,1-cash/nav,db.index[j][2]/db.index[start][1]])
 }
 const y=daily.findLast(r=>r[0]<'2026')[1]
 return {stats:{early,start:dates[start],end:dates[last],days:daily.length,total:nav/1e6-1,dd,fees,closed,win:closed?wins/closed:0,blocked,remaining:held.size,writeoffs,first:y-1,second:nav/1e6/y-1,benchmark:daily.at(-1)[4]-1},daily,log}
}
const tests={v2:test('prev',0,.0007),v3:test('p',0,.0007),gate:test('p',.51,.0007),stress:test('p',.51,.002),exit:test('p',.51,.0007,true)}
const stats=Object.fromEntries(Object.entries(tests).map(([k,v])=>[k,v.stats]))
console.table(stats)
save('portfolio',stats)
function csv(f,rows){fs.writeFileSync(folder+'../'+f+'.csv','\ufeff'+rows.map(r=>r.join(',')).join('\r\n'))}
csv('AI每日净值',[['日期','2.0排名','3.0排名','3.0含门槛','3.0压力','基准','含门槛回撤','含门槛仓位'],...tests.gate.daily.map(([d,v,dd,w,b],i)=>[d,tests.v2.daily[i][1],tests.v3.daily[i][1],v,tests.stress.daily[i][1],b,dd,w])])
csv('AI模拟交易',[['日期','方向','证券','成交额','费用','原信号日'],...tests.gate.log])


csv('AI提前退出对照',[['日期','方向','证券','成交额','费用','信号日'],...tests.exit.log])
