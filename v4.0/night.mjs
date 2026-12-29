import {history} from './history.mjs'
import {read,save,day,feeds,folder} from './sources.mjs'
import {negative,policyFor,announcements} from './ai.mjs'
import {news,issuerNews} from './context.mjs'
import {getMarket,crosscheck,openDay} from './market4.mjs'
import {roll,universe,candidates,finish,publish} from './plan.mjs'
import {discuss,configured} from './deepseek.mjs'
import fs from 'node:fs'
import {setTimeout as wait} from 'node:timers/promises'
const target=day(),manual=process.argv.includes('--refresh')
const status=(stage,detail={})=>{console.log(stage,detail);save('progress4',{date:target,time:new Date().toISOString(),stage,...detail})}
const lock=folder+'night.lock'
async function main(){
 if(!openDay(target)||new Date(Date.now()+28800000).getUTCHours()<15)return status('非交易日或尚未收盘')
 const prev=read('plan')
 if(!manual&&prev?.stats.date===target)return console.log('当日计划已完成，无重复计费')
 if(fs.existsSync(lock)&&Date.now()-fs.statSync(lock).mtimeMs>3600000)fs.unlinkSync(lock)
 try{fs.closeSync(fs.openSync(lock,'wx'))}catch{console.log('已有更新');return}
 try{
 status('正在同步收盘快照、名录和公告')
 const db=history(),{snap,stocks,warnings}=await getMarket(db,manual)
 const f=await feeds()
 warnings.push(...f.errors)
 roll(snap)
 const rows=universe(stocks,snap)
 if(rows.length<snap.expected*.95)throw Error('有效估计少于名录的95%')
 const picks=candidates(rows),reviews={},inbox=read('inbox',[])
 const checked=await crosscheck(picks),policyCache=new Map()
 const eventList=read('events',[]).filter(e=>e.enabled&&e.date<=target&&Date.parse(target)-Date.parse(e.date)<e.days*864e5)
 status('正在复核候选股行情、新闻及政策',{count:picks.length,checked:checked.size})
 const inputs=[]
 for(const r of picks){
 const c=r.code,s=stocks[c]
 const tasks=await Promise.allSettled([news(s),announcements(c)])
 const incomplete=tasks.some(x=>x.status==='rejected')
 const related=t=>t.replace(/\s/g,'').includes(s.name.replace(/\s/g,''))||t.includes(c)
 const ann=read('ann-'+c,[]).filter(e=>e.date<=target&&Date.parse(target)-Date.parse(e.date)<15*864e5).slice(0,4)
 const articles=issuerNews(c,target).filter(e=>related(e.title)||related(e.summary||'')).slice(0,5)
 const policy=policyFor(s,inbox,target).slice(0,3)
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
 const evidence=[...ann,...articles,...policy].filter(e=>/^https?:\/\//.test(e.url)).map(({title,date,url,summary})=>({title,date,url,summary}))
 const veto=ann.some(e=>negative.test(e.title))||articles.some(e=>related(e.title)&&negative.test(e.title))||eventList.some(e=>e.score<0&&['全市场',s.sector,c].includes(e.scope))
 reviews[c]={checked:!!checked.get(c),incomplete,veto,sources:evidence.map(({title,date,url})=>({title,date,url}))}
 if(evidence.length)inputs.push({name:r.name,code:c,sector:r.sector,flow:r.ratio,change:r.change,evidence})
 await wait(440)
 }
 status('正在执行公开信息研判',{inputs:inputs.length})
 let applied=0
 const available=configured(),memo=read('analysis-'+target,{})
 if(available)for(let k=0;k<inputs.length;k+=5){
 const group=inputs.slice(k,k+5)
 const pending=group.filter(x=>!memo[x.code]||memo[x.code].signature!==JSON.stringify(x))
 if(pending.length)try{
 const replies=await discuss(pending)
 for(const x of replies)memo[x.code]={signature:JSON.stringify(pending.find(y=>y.code===x.code)),result:x}
 save('analysis-'+target,memo)
 }catch(e){warnings.push(e.message);break}
 }
 else warnings.push('本机未配置 DeepSeek，按本地规则复核')
 for(const item of inputs){
 const a=memo[item.code]
 if(a?.signature===JSON.stringify(item)){reviews[item.code].ai=a.result;applied++}
 }
 if(applied<picks.length)warnings.push('部分候选缺少有效 AI 证据，已标注')
 if(day()!==target)throw Error('跨日运行，保留上次快照')
 const stats=publish(snap,finish(rows,reviews),{checked:checked.size,focus:picks.length,ai:applied,warnings,generated:new Date().toISOString()})
 status('已发布',{stats})
 }finally{fs.unlinkSync(lock)}
}
main().catch(e=>{status('未发布',{error:String(e.message).replace(/sk-[\w-]+/g,'[隐藏]').slice(0,180)});process.exitCode=1})
