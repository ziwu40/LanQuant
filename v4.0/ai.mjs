import {updateContext,issuerNews,moneyFlow,compareQuote} from './context.mjs'
import {signal,accounts,infer} from './signal.mjs'
import {read,save,day,suggest} from './sources.mjs'
import {windowBars} from './history.mjs'
import {features,predict} from './model.mjs'
import {dateOK} from './engine.mjs'
export const model=read('ensemble'),oldModel=read('model')
function ensure(v,msg){if(!v)throw Error(msg)}
const gap=(a,b)=>(Date.parse(a)-Date.parse(b))/86400000
const codeOK=c=>typeof c==='string'&&/^\d{6}$/.test(c)
const afterClose=()=>new Date(Date.now()+28800000).getUTCHours()>=15
async function get(url,encoding='gb18030'){
 const r=await fetch(url,{signal:AbortSignal.timeout(9000),redirect:'error'})
 ensure(r.ok,'行情源返回 '+r.status)
 return new TextDecoder(encoding).decode(await r.arrayBuffer())
}
export function add(a,d,o,c,m,t,change,st=-1,v,h,l){
 const last=a.at(-1)
 ensure(dateOK(d)&&d<=day()&&d>last[0]&&gap(d,last[0])<=14&&![0,6].includes(new Date(d).getUTCDay()),'日期无效或行情中断，请先同步近期行情')
 ensure(d<day()||afterClose(),'请在北京时间收盘后使用当天日线')
 ensure([o,c,m,t].every(Number.isFinite)&&o>0&&c>0&&m>0&&t>=0&&t<=150,'开收盘、成交额或换手率无效')
 ensure(Math.abs(c/last[2]-1)<.42&&Math.abs(o/last[2]-1)<.42,'价格跳变，请核对除权、停牌和单位')
 const adj=Number.isFinite(change)&&Math.abs(c/last[2]-1-change)>.001?last[4]*(1+change)/c:last[4]/last[2]
 ensure(v>0&&l>0&&l<=Math.min(o,c)+.001&&h>=Math.max(o,c)-.001&&[v,h,l].every(Number.isFinite),'需有效的成交量及最高最低价')
 a.push([d,o,c,o*adj,c*adj,m,t,st,v,h,l])
}
async function announcements(c){
 const json=JSON.parse(await get('https://np-anotice-stock.eastmoney.com/api/security/ann?sr=-1&page_size=30&page_index=1&ann_type=A&stock_list='+c,'utf-8'))
 ensure(Array.isArray(json.data?.list),'公告源不可用')
 const ann=json.data.list.filter(x=>x.codes?.some(y=>y.stock_code===c)&&/^AN\d+$/.test(x.art_code)).map(x=>({date:x.notice_date.slice(0,10),title:String(x.title).slice(0,240),url:'https://data.eastmoney.com/notices/detail/'+c+'/'+x.art_code+'.html'}))
 save('ann-'+c,ann)
}
async function fetchBars(url){
 for(let k=0;k<3;k++){
 try{
 const data=JSON.parse(await get(url))[0]
 if(data?.hq?.length)return data
 }catch{}
 if(k<2)await new Promise(r=>setTimeout(r,450))
 }
}
export async function refresh(s){
 ensure(s&&codeOK(s.code)&&!s.out,'不支持该代码或已退出')
 const c=s.code,start=s.last.replaceAll('-',''),end=day().replaceAll('-','')
 const [hist,tick]=await Promise.allSettled([
 fetchBars('https://q.stock.sohu.com/hisHq?code=cn_'+c+'&start='+start+'&end='+end+'&stat=1&order=D&period=d&rt=json'),
 get('https://qt.gtimg.cn/q='+s.venue.toLowerCase()+c).then(x=>x.split('~'))])
 const a=windowBars(s,s.last,1),t=tick.value,h=hist.value
 const errors=[]
 if(h?.hq?.length&&(!h.code||h.code==='cn_'+c)){
 for(const row of h.hq.reverse()){
 const [d,o,p,,pct,l,h,v,money,tr]=row
 if(d<=s.last||d>day()||d===day()&&!afterClose())continue
 try{add(a,d,+o,+p,+money*1e4,parseFloat(tr),parseFloat(pct)/100,-1,+v*100,+h,+l)}catch(e){errors.push(e.message);break}
 }
 }else errors.push('搜狐未返回可用日线')
 let checked=false,name=s.name
 if(t?.[2]===c&&/^\d{14}/.test(t[30])){
 const stamp=t[30],d=stamp.slice(0,4)+'-'+stamp.slice(4,6)+'-'+stamp.slice(6,8)
 if(+stamp.slice(8,12)>=1500&&d<=day()&&+t[3]>0&&+t[6]>0){
 name=t[1]
 if(d>a.at(-1)[0]&&gap(d,a.at(-1)[0])<=4&&Math.abs(+t[4]/a.at(-1)[2]-1)<.001)
 add(a,d,+t[5],+t[3],+t[37]*10000,+t[38],NaN,/ST|退/.test(name)?1:0,+t[6]*100,+t[33],+t[34])
 if(a.at(-1)[0]===d){
 ensure(Math.abs(a.at(-1)[2]-Number(t[3]))<.011,'腾讯与搜狐收盘价不一致')
 checked=Math.abs(a.at(-1)[1]-Number(t[5]))<.011&&Math.abs(a.at(-1)[9]-Number(t[33]))<.011&&Math.abs(a.at(-1)[10]-Number(t[34]))<.011&&Math.abs(a.at(-1)[8]/(+t[6]*100)-1)<.02
 }
 }
 }
 ensure(a.length>1,errors.join(' / ')||'未获得更新的收盘数据')
 if(!h?.hq?.some(r=>r[0]===a.at(-1)[0]))checked=false
 const q={name,rows:a.slice(1),checked,asof:a.at(-1)[0],errors}
 const old=read('recent-'+c)
 ensure(!old||old.asof<=q.asof,'行情源早于已有缓存')
 save('recent-'+c,q)
 return q
}
export {announcements}
import {decision,filters,gapLimit} from './paper.mjs'
import fs from 'node:fs'
import {folder} from './sources.mjs'
const sectorKeywords=[[/银行|证券|保险|金融/,'金融|资本市场|银行|货币政策|降息|降准|保险|证券业'],[/电池|汽车|汽车零部件/,'新能源汽车|动力电池|汽车以旧换新|充电设施'],[/半导体|光学|电子/,'集成电路|半导体|芯片|电子信息'],[/光伏|风电|电力|电网/,'光伏|风电|新型电力|电网|储能'],[/软件|计算机|通信/,'人工智能|数据要素|算力|通信网络'],[/家电|白酒|食品|零售/,'消费品|以旧换新|消费补贴|食品安全'],[/医药|医疗|生物|化学制药/,'医保|药品|医疗器械|创新药'],[/地产|建筑/,'房地产|住房|城中村'],[/煤炭|石油|金属|矿业/,'大宗商品|矿产|原油|煤炭|能源保供']]
export const negative=/立案调查|被立案|退市风险|债务违约|亏损|禁售|减持计划|拟减持|行政处罚|限产|加征关税|业绩预减|监管措施|暂停上市|暂停交易/
export function policyFor(s,inbox,date){
 const words=['资本市场改革|印花税|股票交易|证券市场|上市公司监管|降准|降息',...sectorKeywords.filter(([re])=>re.test(s.sector)).map(z=>z[1])]
 const re=new RegExp(words.join('|'))
 return inbox.filter(e=>['中国政府网','证监会'].includes(e.source)&&e.first<=date&&e.date<=date&&gap(date,e.date)<31&&re.test(e.title)).slice(0,6)
}
export async function sync(s){
 let err='',annErr='',issues=[]
 await Promise.all([refresh(s).catch(e=>err=e.message),announcements(s.code).catch(()=>annErr=' · 公告更新失败，显示缓存'),updateContext(s).then(r=>issues=r)])
 return {err,annErr,issues}
}
export async function analyze(db,b,events=[],inbox=[]){
 const c=b.code
 ensure(codeOK(c)&&db.stocks[c],'请输入库内的 6 位证券代码')
 const s=db.stocks[c]
 ensure(!s.out,'已退出证券仅供历史研究')
 const {err,annErr,issues}=b.online?await sync(s):{err:'',annErr:'',issues:[]}
 const recent=read('recent-'+c)
 const rows=windowBars(s,s.last,125).concat(recent?.rows||[])
 let name=(recent?.name||s.name).replace(/\s/g,''),manual=b.manual
 if(manual){
 const {date,open,close,money,turn,high,low,volume}=manual
 ensure(dateOK(date)&&date>=rows.at(-1)[0]&&gap(date,rows.at(-1)[0])<=4,'请先同步日线，再补录最后一个交易日')
 if(date===rows.at(-1)[0])rows.pop()
 ensure(rows.length&&[open,close,money,turn,high,low,volume].every(Number.isFinite),'请填齐当日日线')
 ensure(volume>0&&money*1e4/volume>=low*.98&&money*1e4/volume<=high*1.02,'量价不一致，成交量按股、成交额按万元')
 add(rows,date,open,close,money*1e4,turn,NaN,-1,volume,high,low)
 }
 const last=rows.at(-1),date=last[0],x=signal(s,rows)
 ensure(date>='2026-01-01'&&x,'需要完整的 61 根日线、有效高低价与成交量、有效换手和日均成交额至少 1000 万元，请先同步')
 const {prob,parts}=infer(x.map(Math.fround),model,true)
 const baseline=predict(features(rows),oldModel).prob
 const f=filters(s,rows,rows.length-1,prob)
 const flow=moneyFlow(c,date,last[2])
 const ann=read('ann-'+c,[]).filter(x=>x.date<=date&&gap(date,x.date)<=30)
 const related=t=>t.replace(/\s/g,'').includes(name)||t.includes(c)
 const hits=[...new Map([...issuerNews(c,date),...inbox.filter(e=>e.date<=date&&e.first<=date&&gap(date,e.date)<8&&related(e.title))].map(z=>[z.title,z])).values()].slice(0,8)
 const policy=policyFor(s,inbox,date)
 const matched=events.filter(e=>e.enabled&&e.date<=date&&gap(date,e.date)<e.days&&[c,s.sector,'全市场'].includes(e.scope))
 const texts=[b.news,b.policy].filter(Boolean).map(t=>String(t).slice(0,12000))
 const clues=[...ann.filter(e=>gap(date,e.date)<=7),...hits.filter(e=>related(e.title)),...policy.filter(e=>!/(征求意见|草案|实施规则|监管办法|工作会议|答记者问)/.test(e.title)&&/补贴|限制出口|加征关税|降准|降息|减免|限产/.test(e.title))].map(e=>e.title).concat(texts)
 const evidence=[...matched.map(({title,score})=>({title,score})),...clues.flatMap(t=>t.split(/[。\n；]/)).filter(t=>t.trim()).map(t=>({title:t.slice(0,150),score:negative.test(t)?-1:suggest(t)})).filter(z=>z.score)]
 const warning=evidence.some(e=>e.score<0)
 const checked=!manual&&(!!recent?.checked||compareQuote(c,last))
 const flags=[...f.flags]
 if(err)flags.push('行情更新失败，旧缓存仅作参考。'+err)
 if(date!==day())flags.push('并非当日收盘，信号仅供复盘')
 if(manual)flags.push('手工日线未经复核')
 else if(!checked)flags.push('开高低收或成交量未核对')
 if(last[7]===1||/ST|退/.test(name))flags.push('风险警示或退市标识')
 if(warning)flags.push('存在风险词或负面事件，请核对原文')
 if(!flow)flags.push('缺少同日可核对的主力资金数据')
 else if(flow.net<0)flags.push('当日主力净流出，暂缓新增仓位')
 if(annErr||issues.length)flags.push(...[annErr,...issues.filter(z=>!(flow&&z.includes('资金流')))].filter(Boolean))
 if(Number.isFinite(b.image)&&b.image>=0&&b.image<.35)flags.push('图中下跌色占优，请核对图表区间')
 const action=decision(prob,flags,warning)
 const p=last[2],lo=Math.ceil(p*(1-gapLimit)*100-1e-6)/100,hi=Math.floor(p*(1+gapLimit)*100+1e-6)/100
 return {ann,annErr,issues,code:c,name,sector:s.sector,date,price:p,prob,baseline,parts,raw:f.raw,action,flags,manual:!!manual,checked,matched:matched.length,hits,policy,flow,evidence:evidence.slice(0,12),image:b.image,lo,hi,finance:f.finance,volumeRatio:f.volumeRatio,proxy:x[17],turn:last[6],money:last[5],chart:rows.slice(-61).map(x=>[x[0],x[1],x[2],x[9],x[10],x[8]])}
}
export async function scan(db,events,inbox){
 const rows=[],failures=[]
 for(const file of fs.readdirSync(folder).filter(f=>/^recent-\d{6}\.gz$/.test(f))){
 const code=file.slice(7,13)
 try{
 const x=await analyze(db,{code},events,inbox)
 rows.push({code,name:x.name,date:x.date,sector:x.sector,checked:x.checked,price:x.price,prob:x.prob,flow:x.flow?.ratio??null,raw:x.raw,action:x.action,why:x.flags.join(' / '),lo:x.lo,hi:x.hi})
 }catch(e){failures.push({code,err:e.message})}
 }
 rows.sort((a,b)=>b.date.localeCompare(a.date)||b.prob-a.prob||a.code.localeCompare(b.code))
 const sectors=new Map()
 let count=0
 for(const r of rows)if(r.action.includes('模拟买入')){
 const n=sectors.get(r.sector)||0
 if(n>=2||count>=10){r.action='观察池限额，观望';continue}
 count++;sectors.set(r.sector,n+1)
 }
 return {rows,failures}
}


