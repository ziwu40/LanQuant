import {history} from './history.mjs'
import {read,save,folder} from './sources.mjs'
import fs from 'node:fs'
const db=history(),flows={},codes=new Set(),obs=[]
for(const s of Object.values(db.stocks)){
 const rows=read('flow-'+s.code,[])
 if(rows.length>=15)flows[s.code]=new Map(rows.map(x=>[x.date,x]))
}
for(const [j,records] of read('scores4')){
 const d=db.index[j][0],end=db.index[j+5][0]
 for(const [c,p] of records){
 const r=flows[c]?.get(d)
 if(!r)continue
 const s=db.stocks[c],b=s.at(s.pos(d)),a=s.at(s.pos(db.index[j+1][0])),z=s.at(s.pos(end))
 if(!a||!z||!b||Math.abs(b[2]-r.close)>.011||Math.abs(r.net/b[5]*100-r.ratio)>.2)continue
 codes.add(c)
 obs.push({d,end,c,p,x:Math.max(-2,Math.min(2,r.ratio/10)),net:r.net,y:+(z[4]>a[3]),ret:z[4]/a[3]-1})
 }
}
const train=obs.filter(x=>x.end<'2026-09-01'),test=obs.filter(x=>x.d>='2026-09-01')
const coef=train.reduce((a,t)=>a+t.x*(t.y-t.p),0)/(500+train.reduce((a,t)=>a+t.x*t.x,0))
const avg=(a,f)=>a.length?a.reduce((n,x)=>n+f(x),0)/a.length:null
const infer=r=>Math.max(0,Math.min(1,r.p+coef*r.x))
const score=f=>({acc:avg(test,t=>+(+(f(t)>=.5)===t.y)),brier:avg(test,t=>(f(t)-t.y)**2)})
const metrics={stocks:codes.size,train:train.length,test:test.length,dates:new Set(test.map(x=>x.d)).size,coef,base:score(x=>x.p),adjusted:score(infer)}
metrics.enabled=metrics.dates>=20&&metrics.test>=5000&&metrics.adjusted.acc>metrics.base.acc&&metrics.adjusted.brier<metrics.base.brier
console.log(metrics)
save('flowTest',metrics)
fs.writeFileSync(folder+'../资金流增量检验.csv','\ufeff信号日,标签截止,代码,原分数,实际主力净额,加入资金后分数,五日毛收益\r\n'+test.map(t=>[t.d,t.end,'\t'+t.c,t.p,t.net,infer(t),t.ret].join(',')).join('\r\n'))

