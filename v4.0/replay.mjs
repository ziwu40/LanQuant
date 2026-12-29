
import {history} from './history.mjs'
import {defaults,prepare,simulate,optimize} from './engine.mjs'
import {examples} from './events.mjs'
import {save,folder} from './sources.mjs'
import fs from 'node:fs'
const db=history(),p=defaults,ctx=prepare(db,examples,p)
console.time('base')
const base=simulate(ctx,p)
console.log(base.stats,base.futureExits,base.audit.slice(0,1),base.audit.at(-1));console.timeEnd('base')
const study={...base,other:simulate(ctx,{...p,event:true},false),free:simulate(ctx,{...p,trigger:100},false),eventsUsed:5}
console.time('opt')
const opt=optimize(ctx,p)
console.timeEnd('opt')
console.log(opt.best.weights,opt.best.count,opt.test.cagr,opt.base.cagr)
const biased=simulate(prepare(db,examples,{...p,survivors:true}),p,false)
const exited=new Set(),ever=new Set(),bjs=new Set(),everDate=new Map()
for(const x of base.audit)for(const row of ctx.pick(x.date,p).rows){
 const s=db.stocks[row.code]
 ever.add(row.code)
 if(s.out&&s.out<=p.end)exited.add(row.code)
 if(s.venue==='BJ')bjs.add(row.code)
 if(!everDate.has(row.code))everDate.set(row.code,x.date)
}
const stats={coverage:Object.values(db.stocks).filter(x=>x.listed<=p.end&&(!x.out||x.out>=p.start)).length,windowExits:Object.values(db.stocks).filter(x=>x.out>=p.start&&x.out<=p.end).length,ever:ever.size,exited:exited.size,bj:bjs.size,biased,exits:[...exited]}
console.log('pool',ever.size,exited.size,bjs.size,biased.cagr)
const archive={study,opt,stats,params:p,events:examples}
save('study',archive)

const ss=Object.values(db.stocks)
console.log('coverage',ss.filter(x=>x.listed<=p.end&&(!x.out||x.out>=p.start)).length,ss.filter(x=>x.listed<=p.end&&(!x.out||x.out>=p.start)&&!x.fin.length).map(x=>x.code).slice(0,20))
const csv=(file,rows)=>fs.writeFileSync(folder+'../'+file+'.csv','\ufeff'+rows.map(row=>row.join(',')).join('\r\n'))
csv('历史退出审计',[['证券代码','名称','行业（静态）','市场','上市日期','退出日期','本库首条日线','本库末条日线','补入日线数','财报条数','首次通过过滤','曾被买入'],...ss.filter(x=>x.out).map(x=>["\t"+x.code,x.name.replace(/,/g,' '),x.sector,x.venue,x.listed,x.out,x.first,x.last,x.added,x.fin.length,everDate.get(x.code)||'',base.futureExits.includes(x.code)?'是':'否'])])
csv('月度截面',[['信号日','存续记录','合格数','后来退出','北交所'],...base.audit.map(x=>[x.date,x.active,x.eligible,x.exits,x.bj])])


csv('优化结果',[['持仓数','价值','质量','低波','低换手','训练年化','训练回撤','训练得分','验证年化','验证回撤','验证得分','测试年化','测试回撤'],...opt.results.map(x=>[x.count,...x.weights,x.train.cagr,x.train.dd,x.merit,x.val?.cagr,x.val?.dd,x.quality,x===opt.best?opt.test.cagr:'',x===opt.best?opt.test.dd:'']),['原参数',...p.weights,'','','','','','',opt.base.cagr,opt.base.dd]])
