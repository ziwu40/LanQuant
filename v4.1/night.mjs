import {history} from './history.mjs'
import {read,save,day,feeds,folder} from './sources.mjs'
import {negative,policyFor,announcements} from './ai.mjs'
import {news,issuerNews} from './context.mjs'
import {getMarket,crosscheck,openDay,nextDate} from './market4.mjs'
import {roll,universe,candidates,finish} from './plan.mjs'
import {discuss,configured} from './deepseek.mjs'
import fs from 'node:fs'
import {setTimeout as wait} from 'node:timers/promises'
import {archive,checkCoverage} from './store41.mjs'
import {runReviews,evidenceAt} from './review41.mjs'
const store=archive()
let run
const target=day(),manual=process.argv.includes('--refresh')
const status=(stage,detail={})=>{console.log(stage,detail);save('progress41',{date:target,time:new Date().toISOString(),stage,...detail})}
const lock=folder+'night.lock'
async function main(){
 if(!openDay(target)||new Date(Date.now()+28800000).getUTCHours()<15)return status('非交易日或尚未收盘')
 if(target<'2026-12-29'||nextDate(target,5)>'2027-12-31')throw Error('需先更新交易日历')
 const prev=store.summary()
 if(!manual&&prev?.date===target)return console.log('当日计划已完成，无重复计费')
 if(fs.existsSync(lock)&&Date.now()-fs.statSync(lock).mtimeMs>3600000)fs.unlinkSync(lock)
 try{fs.closeSync(fs.openSync(lock,'wx'))}catch{console.log('已有更新');return}
 try{
 run=store.begin(target)
 status('正在同步收盘快照、名录和公告')
 const db=history(),{snap,stocks,warnings}=await getMarket(db,manual)
 run.pack("snapshot.gz",snap)
 const f=await feeds()
 warnings.push(...f.errors)
 roll(snap)
 const rows=universe(stocks,snap)
 checkCoverage(snap,rows,target)
 const picks=candidates(rows),reviews={},inbox=read('inbox',[])
 run.pack('ranking.gz',rows)
 const checked=await crosscheck(picks),policyCache=new Map()
 run.json('checks.json',{expected:picks.length,passed:[...checked.keys()],warnings})
 if(checked.size!==picks.length)throw Error('二次行情通过 '+checked.size+'/'+picks.length+'，停止付费复核')
 if(warnings.length)throw Error('数据源未完成，已停止付费复核。'+warnings.join(' / '))
 if(rows.filter(x=>x.net!=null&&x.ratio!=null).length<snap.expected*.95)throw Error('真实资金覆盖不足 95%')
 const eventList=read('events',[]).filter(e=>e.enabled&&e.date<=target&&Date.parse(target)-Date.parse(e.date)<e.days*864e5)
 status('正在复核候选股行情、新闻及政策',{count:picks.length,checked:checked.size})
 const inputs=[]
 for(const r of picks){
 const c=r.code,s=stocks[c]
 const tasks=await Promise.allSettled([news(s),announcements(c)])
 const incomplete=tasks.some(x=>x.status==='rejected')
 const related=t=>t.replace(/\s/g,'').includes(s.name.replace(/\s/g,''))||t.includes(c)
 const ann=read('ann-'+c,[]).filter(e=>e.date<=target&&Date.parse(target)-Date.parse(e.date)<15*864e5).slice(0,4)
 const articles=evidenceAt(issuerNews(c,target),target).filter(e=>related(e.title)||related(e.summary||'')).slice(0,5)
 const policy=evidenceAt(policyFor(s,inbox,target),target).slice(0,3)
 for(const item of policy){
 if(!policyCache.has(item.url)){
 let summary=''
 try{
 const url=new URL(item.url)
 if(url.protocol==='https:'&&['www.gov.cn','www.csrc.gov.cn','www.pbc.gov.cn'].includes(url.hostname)){
 const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(6500)})
 if(response.ok){
 const h=(await response.text()).replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi,'')
 summary=Array.from(h.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi),m=>m[1].replace(/<[^>]*>|&[a-z]+;/gi,'').trim()).filter(t=>t.length>35).join(' ').slice(0,270)
 }
 }
 }catch{}
 policyCache.set(item.url,summary)
 }
 item.summary=policyCache.get(item.url)
 }
 const evidence=evidenceAt([...ann,...articles,...policy],target).filter(e=>/^https?:\/\//.test(e.url)).map(({title,date,url,summary})=>({title,date,url,summary}))
 const veto=evidence.some(e=>negative.test(e.title))||ann.some(e=>negative.test(e.title))||articles.some(e=>related(e.title)&&negative.test(e.title))||eventList.some(e=>e.score<0&&['全市场',s.sector,c].includes(e.scope))
 reviews[c]={checked:!!checked.get(c),incomplete,veto,sources:evidence.map(({title,date,url})=>({title,date,url}))}
 if(evidence.length)inputs.push({name:r.name,code:c,sector:r.sector,flow:r.ratio,change:r.change,evidence})
 await wait(440)
 }
 status('正在执行公开信息研判',{inputs:inputs.length})
 run.pack('inputs.gz',inputs)
 if(inputs.length!==picks.length||Object.values(reviews).some(x=>x.incomplete))throw Error('候选资料缺失，暂停发布')
 const cacheKey='review41-'+target,memo=read(cacheKey,{}),issues=[]
 let replies
 try{
 replies=await runReviews(inputs,target,memo,async (...args)=>{
 if(day()!==target)throw Error('跨日中止')
 if(!configured())throw Error('本机未配置资讯复核')
 return discuss(...args)
 },x=>save(cacheKey,x),(code,reason)=>issues.push({code,reason}))
 }finally{run.json('rejected.json',issues)}
 for(const item of inputs)reviews[item.code].ai=replies[item.code]
 const stats=run.commit(snap,finish(rows,reviews),{warnings})
 status('已发布',{stats})
 }finally{fs.unlinkSync(lock)}
}
main().catch(e=>{const error=String(e.message).replace(/sk-[\w-]+/g,'[隐藏]').slice(0,220);run?.fail(error);status('未发布',{error,id:run?.id});process.exitCode=1})
