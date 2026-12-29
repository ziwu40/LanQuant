import http from 'node:http'
import tls from 'node:tls'
import {setTimeout as wait} from 'node:timers/promises'
import {gzipSync,gunzipSync} from 'node:zlib'
import {existsSync,readFileSync,writeFileSync,renameSync,mkdirSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
if(process.env.HTTPS_PROXY||process.env.https_proxy)http.setGlobalProxyFromEnv?.()
if(tls.getCACertificates&&tls.setDefaultCACertificates)tls.setDefaultCACertificates([...tls.getCACertificates('default'),...tls.getCACertificates('system')])
export const folder=fileURLToPath(new URL('./data/',import.meta.url))
mkdirSync(folder,{recursive:true})
export const day=(t=Date.now())=>new Date(t+28800000).toISOString().slice(0,10)
export function save(name,obj){
 const f=join(folder,name+'.gz')
 const temp=f+'.'+process.pid+'.tmp'
 writeFileSync(temp,gzipSync(JSON.stringify(obj),{level:4}))
 renameSync(temp,f)
}
export function read(name,fallback=null){
 const f=join(folder,name+'.gz')
 return existsSync(f)?JSON.parse(gunzipSync(readFileSync(f))):fallback
}
async function get(url){
 for(let i=0;i<2;i++)try{
 const r=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(20000)})
 if(!r.ok)throw Error('HTTP '+r.status)
 return await r.json()
 }catch(e){if(i)throw Error(new URL(url).hostname+' '+(e.cause?.code||e.message.slice(0,70)));await wait(1250)}
}
const ok=(yes,msg)=>{if(!yes)throw Error(msg)}
const date=s=>String(s||'').slice(0,10)
function clean(t){return String(t||'').replace(/<[^>]*>/g,'').replace(/\s+/g,' ').trim().slice(0,200)}
function link(url,host){
 const u=new URL(url,host)
 if(u.protocol==='http:')u.protocol='https:'
 if(u.protocol!=='https:'||!/(^|\.)(gov\.cn|sina\.com\.cn|sina\.cn)$/.test(u.hostname))return ''
 return u.href
}
export function suggest(title){
 const neg=/下调评级|亏损|立案调查|退市风险|暂停上市|处罚决定|爆雷|暴跌|违约|减持|禁运|加征关税|业绩预减/
 const pos=/回购股份|增持股份|中标|业绩预增|降准|降息|免征|扩围支持|财政补贴|上调评级|分红预案/
 return +pos.test(title)-neg.test(title)
}
export async function feeds(){
 const errors=[],items=[]
 async function pull(source,url,convert){
 try{
 const data=convert(await get(url)).filter(r=>r.title&&r.url&&/^\d{4}-\d\d-\d\d$/.test(r.date)&&r.date<=day())
 ok(data.length,'列表为空或格式变化')
 items.push(...data.map(x=>({...x,source,first:day(),hint:suggest(x.title)})))
 }catch(e){errors.push(source+' '+e.message)}
 }
 await Promise.all([
 pull('中国政府网','https://www.gov.cn/zhengce/zuixin/ZUIXINZHENGCE.json',j=>j.slice(0,80).map(r=>({date:date(r.DOCRELPUBTIME),url:link(r.URL,'https://www.gov.cn/zhengce/zuixin/'),title:clean(r.TITLE)}))),
 pull('证监会','https://www.csrc.gov.cn/searchList/a1a078ee0bc54721ab6b148884c784a8?_isAgg=true&_isJson=true&_pageSize=60&_page=1',j=>j.data.results.map(r=>({date:date(r.publishedTimeStr),title:clean(r.title),url:link(r.url,'https://www.csrc.gov.cn/')}))),
 pull('新浪财经','https://feed.mix.sina.com.cn/api/roll/get?pageid=153&lid=2516&k=&num=60&page=1',j=>j.result.data.map(r=>({date:day(+r.ctime*1000),title:clean(r.title),url:link(r.url,'https://finance.sina.com.cn/')})))
 ])
 const old=read('inbox',[])
 const unique=new Map(old.map(e=>[e.url,e]))
 for(const e of items)if(!unique.has(e.url))unique.set(e.url,e)
 const list=[...unique.values()].sort((a,b)=>b.date.localeCompare(a.date)).slice(0,3000)
 if(items.length)save('inbox',list)
 return {received:items.length,total:list.length,errors,sources:[...new Set(items.map(e=>e.source))]}
}

