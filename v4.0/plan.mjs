import {compute} from './dailyModel.mjs'
import {guards} from './filters4.mjs'
import {read,save,day,folder} from './sources.mjs'
import {nextDate} from './market4.mjs'
import {windowBars} from './history.mjs'
import {signal,infer} from './signal.mjs'
import fs from 'node:fs'
export function roll(snap){
 const cont=read('bridge',{})
 for(const q of snap.rows){
 const short=read('recent-'+q.code)?.rows||[]
 let a=cont[q.code]||[]
 if(short.at(-1)?.[0]===snap.date)a=short
 if(a.at(-1)?.[0]===snap.date){cont[q.code]=a.slice(-75);continue}
 const prev=a.at(-1)
 if(prev&&nextDate(prev[0])!==snap.date)a=[]
 const k=a.length?prev[4]*(1+q.change/100)/q.close:1
 a.push([q.date,q.open,q.close,q.open*k,q.close*k,q.money,q.turn,/ST|退/.test(q.name)?1:0,q.volume,q.high,q.low])
 cont[q.code]=a.slice(-75)
 }
 save('bridge',cont)
}
export function universe(stocks,snap){
 const m=read('dailyModel'),multi=read('ensemble'),cont=read('bridge',{}),rows=[]
 for(const q of snap.rows){
 const s=stocks[q.code]
 if(!s||s.out||q.date!==snap.date)continue
 const calc=compute(s,q,m)
 if(!calc)continue
 const {prob,parts}=calc
 const st=/ST|退/.test(q.name.toUpperCase())
 const {f,reasons}=guards(s,{...q,st})
 let aux=null
 if(s.n||(cont[q.code]?.length||0)>=61){
 const tail=read('recent-'+q.code)?.rows||[]
 const b=cont[q.code]||[]
 const ext=tail.at(-1)?.[0]===snap.date?tail:b
 if(ext.at(-1)?.[0]===snap.date&&Math.abs(ext.at(-1)[2]-q.close)<.011){
 const a=(s.n?windowBars(s,s.last,65):[]).concat(ext)
 const x=signal(s,a)
 if(x&&a.slice(-61).every((r,i,t)=>!i||nextDate(t[i-1][0])===r[0]||t[i-1][0]<'2026-12-10'))aux=infer(x.map(Math.fround),multi)
 }
 }
 const money=q.net!=null&&q.ratio!=null
 if(!money)reasons.push('缺少真实资金流')
 else if(q.net<0)reasons.push('主力净流出')
 const restricted=st||Date.parse(q.date)-Date.parse(s.listed)<90*864e5
 const priority=restricted?'风控观察':prob>=.51&&!reasons.length?'待核买入':prob<=.49&&money&&q.net<0?'待核卖出':'观望'
 const px=q.close,step=(x)=>Math.round(x*100)/100
 const row={code:q.code,name:q.name,date:q.date,venue:s.venue,sector:s.sector,price:px,change:q.change,open:q.open,high:q.high,low:q.low,turn:q.turn,money:q.money,net:q.net,ratio:q.ratio,volume:q.volume,prob,aux,priority,guards:reasons,finance:f,parts:parts.slice(0,4),buyLow:Math.ceil(px*.98*100-1e-6)/100,buyHigh:Math.floor(px*1.02*100+1e-6)/100,exit:step(px*.98),take:step(px*1.04),stop:step(px*.96)}
 rows.push(row)
 }
 return rows.sort((a,b)=>b.prob-a.prob||a.code.localeCompare(b.code))
}
export function candidates(rows){
 const pick=(list,n)=>{
 const counts=new Map(),result=[]
 for(const r of list){
 const k=counts.get(r.sector)||0
 if(k>=2)continue
 result.push(r);counts.set(r.sector,k+1)
 if(result.length===n)break
 }
 return result
 }
 return [...pick(rows.filter(r=>r.priority==='待核买入'),12),...pick(rows.filter(r=>r.priority==='待核卖出').reverse(),10)]
}
export function finish(rows,review){
 let buys=0,sells=0
 const aiScore=x=>review[x.code]?.ai?.direction==='正面'?1:0
 const sorted=[...rows].sort((a,b)=>{
 if(a.priority!==b.priority)return a.priority.localeCompare(b.priority)
 if(a.priority==='待核卖出')return a.prob-b.prob||a.ratio-b.ratio
 return b.prob-a.prob||aiScore(b)-aiScore(a)||b.ratio-a.ratio
 })
 for(const r of sorted){
 const buy=r.priority==='待核买入',sell=r.priority==='待核卖出',detail=review[r.code]
 r.action='观望'
 const extra=[]
 if(r.priority==='风控观察')r.action='风控观察'
 if(buy||sell){
 if(!detail)extra.push('未进入重点复核名单')
 else if(!detail.checked)extra.push('二次行情核验未通过')
 else if(buy&&!detail.ai)extra.push('缺少有效语言模型复核')
 else if(buy&&(detail.veto||detail.ai?.direction==='负面'))extra.push('资讯风险拦截')
 else if(buy&&detail.incomplete)extra.push('个股资讯源不完整')
 else if(buy&&buys<5){r.action='模拟买入';buys++}
 else if(sell&&sells<5){r.action='持仓模拟退出';sells++}
 else extra.push('已达每日展示上限')
 }
 if(detail)r.review=detail
 r.reason=['五日上涨估计 '+(r.prob*100).toFixed(2)+'%',r.ratio==null?'资金缺失':'主力净额占比 '+r.ratio.toFixed(2)+'%',r.finance.valid?'滚动每股收益 '+r.finance.eps.toFixed(2)+' 元':'财务证据不足',...(!sell?r.guards:[]),...extra].join('，')
 }
 return rows
}
const cell=x=>'"'+(typeof x==='string'&&/^[=+\-@]/.test(x)?"'":'')+String(x??'').replaceAll('"','""')+'"'
export function publish(snap,rows,info){
 const date=snap.date
 const picks=rows.filter(r=>r.action.includes('模拟')).sort((a,b)=>a.action===b.action?(a.action.includes('退出')?a.prob-b.prob:b.prob-a.prob):b.prob-a.prob)
 const stats={date,session:nextDate(date),fifth:nextDate(date,5),expected:snap.expected,covered:rows.length,deep:rows.filter(r=>r.aux!=null).length,flow:rows.filter(r=>r.net!=null).length,buys:picks.filter(r=>r.action==='模拟买入').length,sells:picks.filter(r=>r.action.includes('退出')).length,...info}
 const header=['代码','股票','行业','状态','收盘','日期','五日上涨估计','连续模型参考','当日主力净额元','净额占比%','买入最低','买入限价上限','已有仓位卖出参考限价','买入后止盈观察','买入后止损观察','理由','DeepSeek研判','反向风险']
 function csv(file,list){
 const a=[header,...list.map(x=>{const buy=x.action==='模拟买入',sell=x.action.includes('退出')
 return ['\t'+x.code,x.name,x.sector,x.action,x.price,x.date,x.prob,x.aux,x.net,x.ratio,buy?x.buyLow:'',buy?x.buyHigh:'',sell?x.exit:'',buy?x.take:'',buy?x.stop:'',x.reason,x.review?.ai?.reason,x.review?.ai?.risk]})]
 fs.writeFileSync(folder+'../'+file+'.csv','\ufeff'+a.map(t=>t.map(cell).join(',')).join('\r\n'))
 }
 csv('次日模拟计划-'+stats.session,picks);csv('全市场研判-'+date,rows)
 save('plan-'+date,{stats,rows});save('plan',{stats,rows})
 return stats
}
