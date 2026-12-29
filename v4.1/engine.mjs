const avg=a=>a.reduce((t,x)=>t+x,0)/a.length
const vol=a=>{const m=avg(a);return Math.sqrt(a.reduce((s,x)=>s+(x-m)**2,0)/Math.max(1,a.length-1))}
const clamp=(x,a,b)=>Math.max(a,Math.min(x,b))
const gap=(a,b)=>(Date.parse(a)-Date.parse(b))/86400000
export const dateOK=s=>/^\d{4}-\d\d-\d\d$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().startsWith(s)
export const defaults={start:'2021-01-04',end:'2025-12-31',capital:1000000,count:12,perSector:2,cap:10,invest:90,trigger:15,cool:20,liquid:50,cost:7,event:false,weights:[35,30,25,10],codes:[]}
function check(ok,msg){if(!ok)throw Error(msg)}
export function parameters(o){
 const p={...defaults,...o}
 delete p.survivors;delete p.recovery
 check(typeof p.event==='boolean','事件开关无效')
 check(dateOK(p.start)&&dateOK(p.end)&&p.start<p.end,'检查日期区间')
 for(const [k,l,h] of [['capital',10000,1e10],['count',2,100],['perSector',1,100],['cap',1,100],['invest',5,100],['trigger',1,100],['cool',1,120],['liquid',0,100000],['cost',0,200]]){
 check(Number.isInteger(p[k])&&p[k]>=l&&p[k]<=h,k+' 参数允许范围 '+l+'–'+h)}
 check(Array.isArray(p.weights)&&p.weights.length===4&&p.weights.every(v=>Number.isFinite(v)&&v>=0&&v<=100)&&p.weights.some(v=>v>0),'四项权重不能全部为零')
 check(Array.isArray(p.codes)&&p.codes.every(c=>/^\d{6}$/.test(c)),'自选代码需为六位数字')
 return p
}
export function rank(list,key){
 const sorted=list.slice().sort((a,b)=>a[key]-b[key])
 for(let i=0,j;i<sorted.length;i=j){
 j=i+1
 while(j<sorted.length&&sorted[j][key]===sorted[i][key])j++
 const v=sorted.length===1?50:50*(i+j-1)/(sorted.length-1)
 for(let k=i;k<j;k++)sorted[k][key+'Rank']=v
 }
}
// Financial reports become visible strictly after the announcement date.
export function fundamental(s,d){
 const reports=s.fin.filter(r=>r[0]<d).sort((a,b)=>b[1].localeCompare(a[1])||b[0].localeCompare(a[0]))
 const r=reports[0]
 if(!r||gap(d,r[0])>240||!(r[3]>0))return
 const year=+r[1].slice(0,4),part=r[1].slice(4)
 const full=reports.find(a=>a[1]===(year-1)+'-12-31')
 const prev=reports.find(a=>a[1]===(year-1)+part)
 const ttm=k=>part==='-12-31'?r[k]:[r[k],full?.[k],prev?.[k]].every(Number.isFinite)?r[k]+full[k]-prev[k]:null
 const eps=ttm(2),cf=ttm(5)
 if(!(eps>0))return
 const roe=eps/r[3]
 return {eps,book:r[3],roe,cf:cf==null||/银行|保险|证券/.test(s.sector)?null:cf/eps,notice:r[0],period:r[1]}
}
export function prepare(db,ev,p){
 const dates=db.index.map(x=>x[0]),sector=new Map()
 const stocks=new Map(),omitted=[]
 for(const s of Object.values(db.stocks)){
 if(p.codes.length&&!p.codes.includes(s.code))continue
 if(p.survivors&&s.out&&s.out<=p.end)continue
 stocks.set(s.code,s)
 sector.set(s.code,s.sector)
 }
 check(stocks.size>0,'区间内没有可用股票，请更新数据或调整股票池')
 const cache=new Map(),audit=new Map()
 function snapshot(d){
 if(cache.has(d))return cache.get(d)
 const list=[]
 for(const s of stocks.values()){
 if(s.listed>d||s.out&&s.out<=d)continue
 const signal=s.signal(d,p.liquid*1e6)
 if(!signal)continue
 const f=fundamental(s,d)
 if(!f)continue
 list.push({code:s.code,name:s.name,sector:s.sector,...signal,...f,ep:f.eps/signal.price,bp:f.book/signal.price})
 }
 for(const key of ['ep','bp','roe','risk','turn'])rank(list,key)
 rank(list.filter(x=>x.cf!==null),'cf')
 for(const x of list){
 x.v=.7*x.epRank+.3*x.bpRank
 x.q=x.cf===null?x.roeRank:.7*x.roeRank+.3*x.cfRank
 x.l=100-x.riskRank;x.t=100-x.turnRank
 }
 audit.set(d,{date:d,active:[...stocks.values()].filter(x=>x.listed<=d&&(!x.out||x.out>d)).length,eligible:list.length,exits:list.filter(x=>stocks.get(x.code).out).length,bj:list.filter(x=>stocks.get(x.code).venue==='BJ').length})
 cache.set(d,list)
 return list
 }
 const events=ev.filter(e=>e.enabled)
 const impacts=new Map()
 function impact(d){
 if(impacts.has(d))return impacts.get(d)
 let market=0;const bias=new Map(),active=[]
 for(const e of events){
 const elapsed=gap(d,e.date)
 if(elapsed<=0||elapsed>e.days)continue
 const f=e.score*(1-(elapsed-1)/e.days)
 active.push(e.title)
 if(e.scope==='全市场')market+=f
 else for(const [c,s] of sector)if(e.scope===s||e.scope===c)bias.set(c,(bias.get(c)||0)+f)
 }
 const v={market:clamp(market,-2,2),bias,active}
 impacts.set(d,v);return v
 }
 function pick(d,o){
 const w=o.weights,sum=w.reduce((a,b)=>a+b)
 const imp=impact(d)
 const rows=snapshot(d).map(x=>{
 const event=o.event?clamp((imp.bias.get(x.code)||0)*5,-10,10):0
 const score=(x.v*w[0]+x.q*w[1]+x.l*w[2]+x.t*w[3])/sum+event
 return {...x,event,score}
 }).sort((a,b)=>b.score-a.score||b.money-a.money||a.code.localeCompare(b.code))
 const groups={},selected=[]
 for(const x of rows){
 x.reason=selected.length>=o.count?'排名靠后':(groups[x.sector]||0)>=o.perSector?'行业限额':'入选'
 if(x.reason==='入选'){selected.push(x);groups[x.sector]=(groups[x.sector]||0)+1}
 }
 return {rows,selected}
 }
 return {dates,audit,stocks,pick,impact,index:db.index,omitted}
}
export function simulate(ctx,p,detail=true){
 const {stocks,dates,index,pick,impact}=ctx
 const first=dates.findIndex((d,i)=>i>120&&d>=p.start)
 let end=dates.findLastIndex(d=>d<=p.end)
 check(first>0&&end-first>=19,'至少需要 121 日预热和 20 日回测数据')
 const resolved=[]
 const hold=new Map(),curve=[],trades=[],riskLog=[],ret=[]
 let cash=p.capital,nav=cash,peak=nav,localPeak=nav,dd=0,until=-1,lastLevel='',selected=[],fees=0,turnover=0,blocks=0,locked=0,missing=0,pending=false,stops=0
 const benchmark=index[first][1]
 let countInvested=0
 for(let i=first;i<=end;i++){
 const d=dates[i],y=dates[i-1],month=i===first||d.slice(0,7)!==y.slice(0,7)
 for(const [c,h] of hold){
 const s=stocks.get(c)
 if(s.out&&s.out<=d){
 const value=h.price*h.units,paid=p.recovery==="last"?value:0
 cash+=paid;hold.delete(c);resolved.push({d,c,value,paid})
 if(detail)trades.push({d,c,name:s.name,side:'退出',amount:paid,fee:0,why:paid?'末价回收假设':'无可核验回收款，按零处理'})
 }}
 const market=p.event?impact(y).market:0
 // Market effects are bucketed to limit churn.
 const adjustment=Math.round(market)*.05
 const cooling=i<=until
 const exposure=clamp(p.invest/100+adjustment,0,1)*(cooling?.5:1)
 const level=exposure.toFixed(4)
 if(month)selected=pick(y,p).selected
 selected=selected.filter(x=>!stocks.get(x.code).out||stocks.get(x.code).out>d)
 const bars=c=>{const s=stocks.get(c);return s.at(s.pos(d))}
 const mark=(c,h,k)=>bars(c)?.[k]??h.price
 let open=cash
 for(const [c,h] of hold)open+=h.units*mark(c,h,3)
 if(month||lastLevel!==level||pending){
 if(lastLevel!==level&&detail)riskLog.push({date:d,signal:y,type:cooling?'回撤降仓':adjustment?'事件调仓':'基础仓位',level:exposure,events:p.event?impact(y).active:[]})
 lastLevel=level;pending=false
 const weights=new Map(selected.map(x=>[x.code,Math.min(p.cap/100,exposure/p.count)]))
 const ids=[...new Set([...hold.keys(),...weights.keys()])]
 const plan=ids.map(c=>{
 const s=stocks.get(c),bar=bars(c),h=hold.get(c),value=h?h.units*mark(c,h,3):0
 return {s,c,bar,h,value,delta:open*(weights.get(c)||0)-value}
 }).sort((a,b)=>a.delta-b.delta)
 for(const {s,c,bar,h,value,delta} of plan){
 const buy=delta>0
 if(Math.abs(delta)<1)continue
 const j=s.pos(d),prev=j>0?s.at(j-1):null
 const lim=s.venue==='BJ'?.30:c.startsWith('68')||c.startsWith('30')&&d>='2020-08-24'?.20:bar?.[7]===1&&d<'2026-07-06'?.05:.10
 const move=bar&&prev?bar[3]/prev[4]-1:0
 const block=!bar||!prev||!bar[5]?'停牌或缺数据':buy&&bar[7]===1?'风险警示暂缓':buy&&move>=lim-.001?'涨停暂缓':!buy&&move<=-lim+.001?'跌停暂缓':''
 if(block){
 if(!buy){pending=true;locked++}
 blocks++
 if(detail)trades.push({d,c,name:s.name,side:buy?'买入':'卖出',amount:0,fee:0,why:block})
 continue
 }
 const rate=p.cost/10000+(buy?0:d<'2023-08-28'?.001:.0005)
 const capacity=.01*avg(Array.from({length:Math.min(j,20)},(_,k)=>s.at(j-k-1)[5]))
 const desired=Math.min(Math.abs(delta),capacity,buy?Math.max(0,cash)/(1+rate):value)
 const minShares=c.startsWith('68')?200:100
 let amount=Math.floor(desired/bar[1]/minShares)*minShares*bar[1]
 if(!buy&&desired>=value-.01)amount=value
 if(!buy&&capacity<Math.abs(delta)-1)pending=true
 if(amount<.01)continue
 const fee=amount*rate
 cash+=buy?-amount-fee:amount-fee;fees+=fee;turnover+=amount/open
 const units=(value+(buy?amount:-amount))/bar[3]
 if(units<1e-8)hold.delete(c)
 else hold.set(c,{units,price:bar[3]})
 if(detail)trades.push({d,c,name:s.name,side:buy?'买入':'卖出',amount,fee,why:Math.abs(delta)>capacity?'成交额上限':cooling?'回撤保护':month?'月度调仓':'事件或重试'})
 }
 }
 const before=nav
 nav=cash
 for(const [c,h] of hold){
 if(!bars(c))missing++
 h.price=mark(c,h,4)
 nav+=h.units*h.price
 }
 check(Number.isFinite(nav)&&nav>0&&cash>-.1,'组合会计校验失败')
 if(hold.size)countInvested++
 peak=Math.max(peak,nav)
 const draw=nav/peak-1
 dd=Math.min(dd,draw)
 if(i===until)localPeak=nav
 localPeak=Math.max(localPeak,nav)
 if(i>until&&nav/localPeak-1<=-p.trigger/100){
 until=i+p.cool;stops++
 if(detail)riskLog.push({date:d,signal:d,type:'触发保护 · 次日生效',level:exposure/2,events:[]})
 }
 ret.push(nav/before-1)
 curve.push({date:d,nav:nav/p.capital,bench:index[i][2]/benchmark,draw,exposure:1-cash/nav,n:hold.size})
 }
 check(countInvested>0,'组合未能建仓，请增加资金、增加股票或放宽成交额过滤')
 const n=ret.length,sd=vol(ret),cagr=(nav/p.capital)**(242/n)-1
 const stats={resolved:resolved.length,writeoff:resolved.reduce((a,b)=>a+b.value-b.paid,0),cagr,total:nav/p.capital-1,benchmark:curve.at(-1).bench-1,vol:sd*Math.sqrt(242),sharpe:sd?avg(ret)/sd*Math.sqrt(242):0,dd,fees,turnover,stops,blocks,locked,missing,days:n,exposure:avg(curve.map(x=>x.exposure)),start:dates[first],end:dates[end]}
 if(!detail)return stats
 const holdings=[...hold].map(([c,h])=>({code:c,name:stocks.get(c).name,weight:h.price*h.units/nav,sector:stocks.get(c).sector})).sort((a,b)=>b.weight-a.weight)
 return {stats,curve,trades,riskLog,holdings,resolved,audit:[...ctx.audit.values()],futureExits:[...new Set(trades.filter(x=>x.amount>0&&x.side==='买入'&&stocks.get(x.c).out).map(x=>x.c))],omitted:ctx.omitted}
}
export function optimize(ctx,p){
 const valid=ctx.dates.filter(d=>d>=p.start&&d<=p.end)
 check(valid.length>=360,'时间切分至少需要 360 个交易日')
 const a=Math.floor(valid.length*.60),b=Math.floor(valid.length*.80)
 const splits=[[valid[0],valid[a-1]],[valid[a],valid[b-1]],[valid[b],valid.at(-1)]]
 const run=(opt,k)=>simulate(ctx,{...opt,start:splits[k][0],end:splits[k][1]},false)
 const score=s=>s.sharpe+.5*s.cagr+.8*s.dd
 const results=[]
 for(const weights of [...new Map([p.weights,[25,25,25,25],[45,25,20,10],[15,40,35,10],[15,20,45,20]].map(w=>[w.join(),w])).values()]){
 for(const count of [...new Set([Math.max(2,p.count-3),p.count,Math.min(100,p.count+3)])]){
 const o={...p,weights,count}
 try{const train=run(o,0);results.push({weights,count,train,merit:score(train)})}catch(e){if(!e.message.includes('未能建仓'))throw e}
 }}
 check(results.length,'所有候选均未建仓')
 results.sort((a,b)=>b.merit-a.merit)
 const finalists=results.slice(0,5)
 for(const r of finalists){
 r.val=run({...p,weights:r.weights,count:r.count},1);r.quality=score(r.val)
 }
 finalists.sort((a,b)=>b.quality-a.quality||b.merit-a.merit)
 const best=finalists[0]
 return {splits,results,finalists,best,test:run({...p,weights:best.weights,count:best.count},2),base:run(p,2)}
}
