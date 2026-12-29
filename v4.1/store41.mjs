import fs from 'node:fs'
import {join} from 'node:path'
import {gzipSync,gunzipSync} from 'node:zlib'
import {randomUUID} from 'node:crypto'
import {folder,day} from './sources.mjs'
import {nextDate} from './market4.mjs'

export function checkCoverage(snap,rows,target){
 if(!snap||snap.date!==target||!Number.isInteger(snap.expected)||snap.expected<=0||rows.length<snap.expected*.95||new Set(rows.map(r=>r.code)).size!==rows.length||rows.some(r=>r.date!==target||!Number.isFinite(r.prob)))throw Error('评分不足 95%、证券重复或日期/分数异常')
}
const cell=x=>'"'+(typeof x==='string'&&/^[=+\-@]/.test(x)?"'":'')+String(x??'').replaceAll('"','""')+'"'
function csv(rows,stats){
 const header=['代码','股票','行业','状态','收盘','信号日','适用日','排序分','并列名次','同分数','百分位','连续模型参考','主力净额元','主力占比%','买入下限','买入上限','理由','资讯','反向风险','批次','发布状态']
 const lines=rows.map(r=>{
 const buy=r.action==='模拟买入'
 return ['\t'+r.code,r.name,r.sector,r.action,r.price,r.date,stats.session,r.prob.toFixed(4),r.rank,r.ties,r.percentile.toFixed(2),r.aux?.toFixed(4),r.net,r.ratio,buy?r.buyLow:'',buy?r.buyHigh:'',r.reason,r.review?.ai?.reason,r.review?.ai?.risk,stats.id,stats.state]
 })
 return '\ufeff'+[header,...lines].map(r=>r.map(cell).join(',')).join('\r\n')
}
export function archive(root=join(folder,'runs41'),clock=day){
 fs.mkdirSync(root,{recursive:true})
 const read=file=>fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):null
 const pointer=join(root,'published.json')
 const summary=()=>read(pointer)
 const plan=id=>JSON.parse(gunzipSync(fs.readFileSync(join(root,id,'plan.gz'))))
 function begin(date){
  if(!/^\d{4}-\d\d-\d\d$/.test(date))throw Error('日期无效')
  const id=date+'_'+Date.now()+'_'+randomUUID().slice(0,8),dir=join(root,id)
  fs.mkdirSync(dir)
  const write=(name,value)=>fs.writeFileSync(join(dir,name),value,{flag:'wx'})
  const json=(file,x)=>write(file,JSON.stringify(x,null,2))
  const pack=(file,x)=>write(file,gzipSync(JSON.stringify(x)))
  const fail=error=>{if(!fs.existsSync(join(dir,'failure.json')))json('failure.json',{id,date,error,time:new Date().toISOString()})}
  function commit(snap,rows,meta){
   checkCoverage(snap,rows,date)
   const selected=rows.filter(r=>r.action==='模拟买入'||r.action==='持仓风险提醒')
   const focus=rows.filter(x=>x.shortlisted)
   if(!focus.length&&rows.some(x=>x.priority==='待核买入'||x.priority==='待核卖出'))throw Error('存在候选但复核队列异常')
   const checked=focus.filter(x=>x.review?.checked).length
   const ai=focus.filter(x=>x.review?.ai?.evidence?.length).length
   if(checked!==focus.length||ai!==focus.length||focus.some(x=>x.review.incomplete))throw Error('候选行情、资讯或 AI 复核不完整')
   if(selected.some(x=>!x.shortlisted||!x.review?.checked||!x.review?.ai?.evidence?.length))throw Error('复核名单外的信号不得发布')
   if(rows.some(x=>x.action==='模拟买入'&&(x.review.veto||x.review.ai.direction==='负面'||x.guards.length)))throw Error('存在未通过风控的买入记录')
   const stats={...meta,id,date,session:nextDate(date),fifth:nextDate(date,5),expected:snap.expected,covered:rows.length,deep:rows.filter(r=>r.aux!=null).length,flow:rows.filter(r=>r.net!=null).length,focus:focus.length,checked,ai,buys:selected.filter(r=>r.action==='模拟买入').length,sells:selected.filter(r=>r.action==='持仓风险提醒').length,state:selected.length?'复核完成':'复核完成，无信号',generated:new Date().toISOString()}
   write('收盘排序.csv',csv(rows,stats));write('次日模拟.csv',csv(selected,stats))
   pack('plan.gz',{stats,rows});json('stats.json',stats)
   if(plan(id).rows.length!==stats.covered)throw Error('批次回读不一致')
   if(clock()!==date||summary()?.date>date)throw Error('日期已变化，取消发布')
   const tmp=join(dir,'pending.json')
   json('pending.json',stats)
   // Only this final atomic switch makes a run readable as a published plan.
   fs.renameSync(tmp,pointer)
   return stats
  }
  return {id,pack,json,fail,commit}
 }
 return {begin,summary,current:()=>{const st=summary();return st?plan(st.id):null}}
}
export function deskState(store,progress,preview,today=day(),hour=new Date(Date.now()+28800000).getUTCHours()){
 const last=store.current(),newer=preview&&(!last||preview.stats.date>last.stats.date),p=newer?preview:last
 if(!p)return {progress,rows:[],blocked:true,why:'尚无完整批次'}
 const st=p.stats
 const failed=progress?.stage==='未发布'&&(!last||progress.time>=last.stats.generated)
 const old=st.session<today||(st.session===today&&hour>=15)
 const why=failed?'最近更新未通过，暂停信号':newer?'仅有排序快照，未发布计划':old?'已过期，限历史复盘':''
 const rows=why?p.rows.map(r=>({...r,action:r.action==='风控观察'?r.action:'仅供复盘'})):p.rows
 return {stats:st,rows,progress,blocked:!!why,why,lastSuccess:last?.stats.generated||null}
}
