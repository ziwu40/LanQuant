// Paid provider deliberately absent. Only first verified close per day enters the ledger.
import fs from 'node:fs'
import {createHash} from 'node:crypto'
import {gzipSync,gunzipSync} from 'node:zlib'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {day,read,save,folder} from './sources.mjs'
import {live,openDay,nextDate,getMarket} from './market4.mjs'
import {history} from './history.mjs'
import {roll,universe,candidates,finish} from './plan.mjs'
import {checkCoverage} from './store41.mjs'
import {compute} from './dailyModel.mjs'

function auc(series){
 const sorted=series.slice().sort((a,b)=>a[0]-b[0])
 let below=0,p=0,win=0
 for(let i=0;i<sorted.length;){
  let j=i,pos=0
  while(j<sorted.length&&sorted[j][0]===sorted[i][0])pos+=sorted[j++][1]
  const neg=j-i-pos
  win+=pos*(below+neg/2);p+=pos;below+=neg;i=j
 }
 return below*p?win/below/p:null
}
export function labels(window){
 if(window.length!==6||window.some((a,k)=>a.date!==(k?nextDate(window[k-1].date):window[0].date)||a.version!==window[0].version))return null
 const lookup=window.slice(1).map(x=>new Map(x.rows.map(r=>[r.code,r])))
 const returns=[]
 for(const r of window[0].rows){
  const bars=lookup.map(x=>x.get(r.code))
  if(bars.some(b=>!b||!Number.isFinite(b.change)||b.open<=0))continue
  // First session open to close, then four daily changes including ex-rights adjustments from the source.
  const gross=bars.slice(1).reduce((s,v)=>s*(1+v.change/100),bars[0].close/bars[0].open)-1
  returns.push([r.code,r.scores,gross])
 }
 const metrics=[8,20,40].map((t,k)=>{
  const obs=returns.map(([,s,g])=>[s[k],+(g>0)])
  return {t,auc:auc(obs),accuracy:obs.length?obs.filter(([s,y])=>Number(s>=.5)===y).length/obs.length:null}
 })
 return {signal:window[0].date,end:window[5].date,version:window[0].version,valid:returns.length,missing:window[0].rows.length-returns.length,metrics,returns}
}
export function freeze(snap,stocks,rows){
 const m=read('challengers41')
 const version=createHash('sha256').update(JSON.stringify(m))
 for(const f of ['track41','signal','plan','rank41','dailyModel','filters4','market4'])version.update(fs.readFileSync(new URL('./'+f+'.mjs',import.meta.url)))
 const models=[20,40].map(t=>({...m,trees:m.trees.slice(0,t)}))
 const quotes=new Map(snap.rows.map(x=>[x.code,x]))
 return {version:version.digest('hex'),date:snap.date,time:new Date().toISOString(),rows:rows.map(r=>{
  const q=quotes.get(r.code)
  return {code:r.code,open:q.open,close:q.close,change:q.change,money:q.money,turn:q.turn,sector:r.sector,net:q.net,ratio:q.ratio,priority:r.priority,checkedCandidate:r.shortlisted,finance:r.finance,scores:[r.prob,...models.map(z=>compute(stocks[r.code],q,z).prob)]}
 })}
}
export function ledger(dir){
 fs.mkdirSync(dir,{recursive:true})
 const file=d=>join(dir,d+'.gz')
 function put(record){
  const f=file(record.date)
  if(fs.existsSync(f))return false
  const tmp=f+'.'+process.pid+'.tmp'
  fs.writeFileSync(tmp,gzipSync(JSON.stringify(record)))
  try{fs.linkSync(tmp,f);return true}catch(e){if(e.code==='EEXIST')return false;throw e}finally{fs.unlinkSync(tmp)}
 }
 function summarize(){
  const dates=fs.readdirSync(dir).filter(f=>/^\d{4}-\d\d-\d\d\.gz$/.test(f)).sort()
  let window=[],evaluated=[],version,count=0
  for(const f of dates){
   const next=JSON.parse(gunzipSync(fs.readFileSync(join(dir,f))))
   if(next.version!==version){version=next.version;count=0;evaluated=[];window=[]}
   count++;window.push(next);if(window.length>6)window.shift()
   const result=labels(window)
   if(!result)continue
   const {returns,...stats}=result
   evaluated.push(stats)
   const target=join(dir,'labels-'+stats.signal+'.gz')
   if(!fs.existsSync(target))fs.writeFileSync(target,gzipSync(JSON.stringify(result)))
  }
  return {count,version,evaluated}
 }
 return {has:d=>fs.existsSync(file(d)),put,summarize}
}
async function main(){
 const date=day(),log=(stage,extra={})=>save('tracking41',{...read('tracking41',{}),stage,date,time:new Date().toISOString(),...extra})
 if(!openDay(date)||new Date(Date.now()+28800000).getUTCHours()<15)return log('休市或尚未收盘')
 if(date<'2026-12-29'||nextDate(date,5)>'2027-12-31')throw Error('超出核验日历，需维护交易日')
 const records=ledger(join(folder,'forward41'))
 if(records.has(date))return log('今日已冻结',records.summarize())
 const lock=join(folder,'night.lock')
 if(fs.existsSync(lock)&&Date.now()-fs.statSync(lock).mtimeMs<3600000)return log('有更新任务运行，本轮跳过')
 if(fs.existsSync(lock))fs.unlinkSync(lock)
 fs.closeSync(fs.openSync(lock,'wx'))
 try{
  log('同步免费行情')
  const db=history()
  const {snap,stocks,warnings}=await getMarket(db,true)
  if(warnings.length)throw Error(warnings.join(' / '))
  roll(snap)
  const rows=universe(stocks,snap)
  checkCoverage(snap,rows,date)
  const picks=candidates(rows)
  if(day()!==date)throw Error('更新跨日')
  const data=freeze(snap,stocks,rows)
  if(!records.put(data))return log('已冻结',records.summarize())
  save('preview41',{stats:{date,session:nextDate(date),fifth:nextDate(date,5),expected:snap.expected,covered:rows.length,flow:rows.filter(x=>x.net!=null).length,deep:rows.filter(x=>x.aux!=null).length,focus:picks.length,ai:0,checked:0,buys:0,sells:0,state:'免费截面'},rows:finish(rows,{})})
  log('已冻结当日分数',records.summarize())
 }catch(e){log('未冻结 · '+e.message.slice(0,180));throw e}finally{fs.unlinkSync(lock)}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(e=>{console.error(e.message);process.exitCode=1})

