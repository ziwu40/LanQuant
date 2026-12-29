import {fileURLToPath} from 'node:url'
import {snapshot} from './snapshot.mjs'
import {replaceSnapshots} from './context.mjs'
import {history} from './history.mjs'
import {analyze,sync,scan,model} from './ai.mjs'
import {createServer} from 'node:http'
import {execFile} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {read,save,feeds,day} from './sources.mjs'
import {parameters,defaults,prepare,simulate,optimize,dateOK} from './engine.mjs'
import {examples,event} from './events.mjs'
import {archive as openArchive,deskState} from './store41.mjs'
const store=openArchive()
const port=17641,host='127.0.0.1:'+port
const assets={'/':['index.html','text/html'],'/app.js':['app.js','text/javascript'],'/style.css':['style.css','text/css']}
let early
const db=history(),archive=read('study')

let events=read('events',examples),inbox=read('inbox',[])
let job={busy:false},stopped=false
function info(){
 return {v4:{matched:read('match41'),fixed:read('fixed41'),walk:read("walk41"),grid:read("grid41"),lab:read("lab41"),model:read("dailyModel"),flow:read("flowTest"),trades:read("universalTest")},today:day(),benchmark:db.index.length,first:db.index[0]?.[0],last:db.index.at(-1)?.[0],exits:read('exits',[]),summary:db.summary,audit:archive.stats,base:archive.study.stats,model,portfolio:read('portfolio'),follow:read('follow'),
 stocks:Object.values(db.stocks).map(s=>({code:s.code,name:s.name,sector:s.sector,n:s.n,start:s.first,end:s.last,out:s.out,listed:s.listed,venue:s.venue,old:s.old,reports:s.fin.length,notice:s.fin.at(-1)?.[0]||'—'})).sort((a,b)=>a.code.localeCompare(b.code)),
 events,inbox,job,params:read('settings',defaults)}
}
function fail(msg){throw Error(msg)}
async function api(path,b){
 switch(path){
 case 'desk':{
 return {...deskState(store,read('progress41'),read('preview41')),tracking:read('tracking41')}
 }
 case 'progress4':return {...read('progress41'),running:!!job.night}
 case 'night':{
 if(job.busy||job.night)fail('正在采集，请等待本次任务结束')
 job.night=true
 const old=read('progress41')
 execFile(process.execPath,[fileURLToPath(new URL('./night.mjs',import.meta.url)),'--refresh'],{windowsHide:true},e=>{job.night=false;if(e)console.error('更新未完成，请检查收盘任务状态')})
 return {previous:old?.time}
 }
 case 'info':return info()
 case 'exit':{
 const c=b.code
 if(typeof c!=='string'||!/^\d{6}$/.test(c)||!read('exits').some(e=>e.code===c))fail('代码不在退出目录')
 early??=read('early')
 const s=db.stocks[db.rekey[c]||c],end=read('exits').find(e=>e.code===c).out,rows=(early[c]||[]).slice()
 if(s)for(let j=0;j<s.n;j++){
 const [d,o,z,,,amt,,,v]=s.at(j)
 if(d>=end)break
 rows.push([d,+o.toFixed(3),+z.toFixed(3),Math.round(v),Math.round(amt)])
 }
 return rows.map(([日期,开盘,收盘,成交量股,成交额元])=>({日期,开盘,收盘,成交量股,成交额元}))
 }
 case 'scan':return scan(db,events,inbox)
 case 'snapshot':return read('snapshot',{rows:[]})
 case 'quoteAll':{
 if(job.busy)fail('已有任务正在运行')
 stopped=false;job={busy:true,total:Object.keys(db.stocks).length,done:0,failures:[]}
 snapshot(db.stocks,r=>job={...r,busy:true},()=>stopped).then(()=>{replaceSnapshots(read('snapshot'));job.busy=false}).catch(e=>{job.busy=false;job.error=e.message})
 return job
 }
 case 'ai':return analyze(db,b,events,inbox)
 case 'job':return job
 case 'shutdown':
 if(job.busy)fail('采集进行中，请先停止采集')
 setTimeout(()=>server.close(),250)
 return {stopped:true}
 case 'study':{
 const e=events.find(v=>v.id===b.id)
 if(!e)fail('请先保存事件')
 const days=db.index.filter(r=>r[0]>e.date)
 if(!days.length||e.date<db.index[0][0])fail('事件超出行情范围或尚无后续交易日')
 const start=days[0][0]
 const pool=Object.values(db.stocks).filter(s=>e.scope==='全市场'||e.scope===s.code||e.scope===s.sector)
 return [1,5,10,20].filter(n=>days.length>=n).map(n=>{
 const last=days[n-1][0],benchmark=days[n-1][2]/days[0][1]-1
 const changes=[]
 for(const s of pool){
 const a=s.at(s.pos(start)),z=s.at(s.pos(last))
 if(a&&z)changes.push(z[4]/a[3]-1)
 }
 return {n,start,last,benchmark,size:changes.length,change:changes.length?changes.reduce((x,y)=>x+y)/changes.length:null}
 })
 }
 case 'stop':stopped=true;return job
 case 'collect':{
 if(job.busy)fail('已有任务正在运行')
 const codes=[...new Set(b.codes)]
 if(!codes.length||codes.length>100||!codes.every(c=>/^\d{6}$/.test(c)&&db.stocks[c]&&!db.stocks[c].out))fail('每批请输入 1–100 个库内在市沪深北代码')
 stopped=false;job={busy:true,done:0,total:codes.length,failures:[]}
 ;(async()=>{job.updated=0;for(const c of codes){if(stopped)break;try{const q=await sync(db.stocks[c]);if(q.err)throw Error(q.err);job.updated++;job.current=c+' 行情已更新';if(q.annErr||q.issues.length)job.failures.push(c+' '+q.annErr+' '+q.issues.join(' '))}catch(e){job.failures.push(c+' '+e.message)}job.done++;await new Promise(r=>setTimeout(r,350))}job.busy=false})()
 return job
 }
 case 'feeds':{
 const r=await feeds();inbox=read('inbox',[]);return r
 }
 case 'event':{
 const v=event(b,events,db.stocks)
 const list=[v,...events.filter(e=>e.id!==v.id)]
 save('events',list);events=list;return list
 }
 case 'remove':{
 const list=events.filter(e=>e.id!==b.id)
 save('events',list);events=list;return list
 }
 case 'events-file':{
 if(!Array.isArray(b.rows)||b.rows.length>500)fail('每次最多导入 500 条')
 const list=events.slice()
 for(const r of b.rows)list.push(event({...r,id:null},list,db.stocks))
 save('events',list);events=list;return list
 }
 case 'save':{const p=parameters(b);save('settings',p);return p}
 case 'reset':return defaults
 case 'run':
 case 'optimize':
 case 'rank':{
 const p=parameters(b.p)
 if(!db.index.length)fail('请先采集行情')
 const d=path==='rank'?b.date:p.end
 if(!dateOK(d)||d>db.index.at(-1)[0])fail('截止日期不能晚于行情末日 '+db.index.at(-1)[0])
 if(path!=='rank'&&JSON.stringify(p)===JSON.stringify(archive.params)&&JSON.stringify(events)===JSON.stringify(archive.events))return path==='run'?archive.study:archive.opt
 const ctx=prepare(db,events,{...p,end:d})
 if(path==='optimize')return optimize(ctx,p)
 if(path==='rank'){
 const date=ctx.dates.findLast(x=>x<=d)
 if(!date)fail('选股日超出数据范围')
 return {date,rows:ctx.pick(date,p).rows,active:ctx.impact(date).active,market:ctx.impact(date).market,omitted:ctx.omitted}
 }
 const result=simulate(ctx,p)
 const other=simulate(ctx,{...p,event:!p.event},false)
 const free=simulate(ctx,{...p,trigger:100},false)
 return {...result,other,free,eventsUsed:events.filter(e=>e.enabled&&e.date<p.end&&Date.parse(e.date)+e.days*864e5>=Date.parse(p.start)).length}
 }
 default:fail('未识别操作')
 }
}
export const server=createServer(async(req,res)=>{
 const json=(status,obj)=>{res.writeHead(status,{'Content-Type':'application/json;charset=utf-8'});res.end(JSON.stringify(obj))}
 res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'")
 res.setHeader('Cache-Control','no-store')
 res.setHeader('X-Content-Type-Options','nosniff')
 if(req.headers.host!==host||req.headers.origin&&req.headers.origin!=='http://'+host)return json(403,{error:'仅限本地同源访问'})
 try{
 const a=Object.hasOwn(assets,req.url)&&assets[req.url]
 if(req.method==='GET'&&a){
 const body=readFileSync(new URL('./ui/'+a[0],import.meta.url))
 res.writeHead(200,{'Content-Type':a[1]+';charset=utf-8'});res.end(body);return
 }
 if(req.method!=='POST'||!req.url.startsWith('/api/')||req.headers['x-local-app']!=='lan')return json(404,{error:'无此接口'})
 let data='';req.setEncoding('utf8')
 for await(const chunk of req){data+=chunk;if(data.length>2000000)fail('请求过大')}
 json(200,await api(req.url.slice(5),JSON.parse(data||'{}')))
 }catch(e){json(400,{error:e.message})}
})
function openPage(){
 if(process.argv.includes('--open')&&process.platform==='win32')execFile('rundll32.exe',['url.dll,FileProtocolHandler','http://'+host+'/'],{windowsHide:true},e=>{if(e)console.log('Please open the URL above.')})
}
server.on('error',async e=>{
 if(e.code==='EADDRINUSE'){
 try{
 const check=await fetch('http://'+host+'/',{redirect:'error',signal:AbortSignal.timeout(2000)})
 if((await check.text()).includes('澜研 · A 股量化研究'))return openPage()
 }catch{}
 }
 console.error(e.message);process.exitCode=1
})
server.listen(port,'127.0.0.1',()=>{
 console.log('LanQuant • http://'+host+'  |  Ctrl+C to stop')
 openPage()
})

