import {read,save,folder,day} from './sources.mjs'
import {history,windowBars} from './history.mjs'
import {analyze,scan,model} from './ai.mjs'
import {signal,infer} from './signal.mjs'
import {features,predict} from './model.mjs'
import {examples} from './events.mjs'
import fs from 'node:fs'
const db=history(),inbox=read('inbox',[]),events=read('events',examples),old=read('model')
const {rows,failures}=await scan(db,events,inbox)
const current=rows.filter(r=>r.date===day()&&r.checked),candidates=current.filter(r=>r.action.includes('模拟买入')),sell=current.filter(r=>r.action.includes('模拟卖出'))
console.log('total,failed,checked,buy,sell,flow',rows.length,failures.length,current.length,candidates.length,sell.length,current.filter(x=>x.flow!=null).length)
const cell=t=>'"'+(typeof t==='string'&&/^[=+\-@]/.test(t)?"'":'')+String(t??'').replaceAll('"','""')+'"'
fs.writeFileSync(folder+'../收盘模拟研判-'+day()+'.csv','\ufeff'+[['代码','名称','日期','复核','价格','上涨估计','净流入占比%','模型条件','风险过滤后','说明','买入区间下界','买入区间上界'],...rows.map(r=>['\t'+r.code,r.name,r.date,r.checked,r.price,r.prob,r.flow,r.raw,r.action,r.why,...(r.action.includes('模拟买入')?[r.lo,r.hi]:['',''])])].map(r=>r.map(cell).join(',')).join('\r\n'))
for(const z of [candidates[0],sell.at(-1),current.find(r=>r.code==='600519'),current.find(r=>r.code==='000001')].filter(Boolean)){
 const x=await analyze(db,{code:z.code},events,inbox)
 console.log(z,x.finance,x.volumeRatio,x.flow?.net,x.hits.length,x.policy.length)
}
const detail=[]
for(const r of current){
 const s=db.stocks[r.code]
 if(s.last!=='2026-12-10')continue
 const a=windowBars(s,s.last).concat(read('recent-'+r.code).rows)
 for(const d of ['2026-12-10','2026-12-17']){
 const i=a.findIndex(x=>x[0]===d)
 if(i<60||a[i+5]?.[0]!== (d==='2026-12-10'?'2026-12-17':'2026-12-24')||a[i][7]===1)continue
 const x=signal(s,a,i)
 if(!x)continue
 const p=infer(x.map(Math.fround),model),prev=predict(features(a,i),old).prob,ret=a[i+5][4]/a[i+1][3]-1
 detail.push([r.code,d,prev,p,ret,+(prev>=.5)===(+(ret>0)),+(p>=.5)===(+(ret>0))])
 }
}
const later={n:detail.length,dates:2,old:detail.filter(x=>x[5]).length/detail.length,new:detail.filter(x=>x[6]).length/detail.length}
console.log('December follow-up',later)
if(detail.length>0){
 save('follow',later)
 fs.writeFileSync(folder+'../十二月补充核验.csv','\ufeff代码,信号日,旧版,新版,未来五日回报,旧版命中,新版命中\r\n'+detail.map(x=>'\t'+x.join(',')).join('\r\n'))
}
