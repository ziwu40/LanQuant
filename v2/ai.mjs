import {read,save,day,suggest} from './sources.mjs'
import {windowBars} from './history.mjs'
import {features,predict} from './model.mjs'
import {dateOK} from './engine.mjs'
export const model=read('model')
function ensure(v,msg){if(!v)throw Error(msg)}
const gap=(a,b)=>(Date.parse(a)-Date.parse(b))/86400000
const codeOK=c=>typeof c==='string'&&/^\d{6}$/.test(c)
const afterClose=()=>new Date(Date.now()+28800000).getUTCHours()>=15
async function get(url,encoding='gb18030'){
 const r=await fetch(url,{signal:AbortSignal.timeout(9000),redirect:'error'})
 ensure(r.ok,'行情源返回 '+r.status)
 return new TextDecoder(encoding).decode(await r.arrayBuffer())
}
function add(a,d,o,c,m,t,change,st=-1){
 const last=a.at(-1)
 ensure(dateOK(d)&&d<=day()&&d>last[0]&&gap(d,last[0])<=14&&![0,6].includes(new Date(d).getUTCDay()),'日期无效或行情中断，请先同步近期行情')
 ensure(d<day()||afterClose(),'请在北京时间收盘后使用当天日线')
 ensure([o,c,m,t].every(Number.isFinite)&&o>0&&c>0&&m>0&&t>=0&&t<=150,'开收盘、成交额或换手率无效')
 ensure(Math.abs(c/last[2]-1)<.42&&Math.abs(o/last[2]-1)<.42,'价格跳变，请核对除权、停牌和单位')
 const adj=Number.isFinite(change)&&Math.abs(c/last[2]-1-change)>.001?last[4]*(1+change)/c:last[4]/last[2]
 a.push([d,o,c,o*adj,c*adj,m,t,st,0])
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
 const [d,o,p,,pct,,,,money,tr]=row
 if(d<=s.last||d>day()||d===day()&&!afterClose())continue
 try{add(a,d,+o,+p,+money*1e4,parseFloat(tr),parseFloat(pct)/100)}catch(e){errors.push(e.message);break}
 }
 }else errors.push('搜狐未返回可用日线')
 let checked=false,name=s.name
 if(t?.[2]===c&&/^\d{14}/.test(t[30])){
 const stamp=t[30],d=stamp.slice(0,4)+'-'+stamp.slice(4,6)+'-'+stamp.slice(6,8)
 if(+stamp.slice(8,12)>=1500&&d<=day()&&+t[3]>0&&+t[6]>0){
 name=t[1]
 if(d>a.at(-1)[0]&&gap(d,a.at(-1)[0])<=4&&Math.abs(+t[4]/a.at(-1)[2]-1)<.001)
 add(a,d,+t[5],+t[3],+t[37]*10000,+t[38],NaN,/ST|退/.test(name)?1:0)
 if(a.at(-1)[0]===d){
 ensure(Math.abs(a.at(-1)[2]-Number(t[3]))<.011,'腾讯与搜狐收盘价不一致')
 checked=true
 }
 }
 }
 ensure(a.length>1,errors.join(' / ')||'未获得更新的收盘数据')
 const q={name,rows:a.slice(1),checked,asof:a.at(-1)[0],errors}
 const old=read('recent-'+c)
 ensure(!old||old.asof<=q.asof,'行情源早于已有缓存')
 save('recent-'+c,q)
 return q
}
export async function analyze(db,b,events=[],inbox=[]){
 const c=b.code
 ensure(codeOK(c)&&db.stocks[c],'请输入库内的 6 位证券代码')
 const s=db.stocks[c]
 ensure(!s.out,'已退出证券仅供历史研究')
 let err=''
 let annErr=''
 if(b.online)await Promise.all([refresh(s).catch(e=>err=e.message),announcements(c).catch(()=>annErr=' · 更新失败，显示缓存')])
 const recent=read('recent-'+c)
 const rows=windowBars(s,s.last,125).concat(recent?.rows||[])
 let name=recent?.name||s.name,manual=b.manual
 if(manual){
 const {date,open,close,money,turn}=manual
 ensure(date>=rows.at(-1)[0]&&gap(date,rows.at(-1)[0])<=4,'请先同步日线，再补录最后一个交易日')
 if(date===rows.at(-1)[0])rows.pop()
 ensure(rows.length&&[open,close,money,turn].every(Number.isFinite),'请填齐当日日线')
 add(rows,date,open,close,money*1e4,turn,NaN)
 }
 const last=rows.at(-1),date=last[0],x=features(rows)
 ensure(date>='2026-01-01'&&x,'需要 2026 年起的有效预测日、连续 61 根日线、有效换手和日均成交额至少 1000 万元')
 const {prob,parts}=predict(x,model)
 const texts=[b.news,b.policy].filter(Boolean).map(t=>String(t).slice(0,12000))
 const ann=read('ann-'+c,[]).filter(x=>x.date<=date&&gap(date,x.date)<=30)
 const hits=inbox.filter(e=>e.date<=date&&e.first<=date&&gap(date,e.date)<8&&(e.title.includes(name)||e.title.includes(c))).slice(0,8)
 const matched=events.filter(e=>e.enabled&&e.date<=date&&gap(date,e.date)<e.days&&[c,s.sector,'全市场'].includes(e.scope))
 const clues=[...ann.map(e=>e.title),...hits.map(e=>e.title),...texts].flatMap(t=>t.split(/[。\n；]/)).filter(t=>t.trim()).map(title=>({title:title.slice(0,140),score:suggest(title)}))
 const evidence=[...matched.map(({title,score})=>({title,score})),...clues.filter(z=>z.score)]
 const warning=evidence.some(e=>e.score<0)||[...texts,...ann.map(e=>e.title),...hits.map(e=>e.title)].some(t=>/立案|退市|违约|亏损|禁售|减持|处罚|限产|加征/.test(t))
 const flags=[]
 if(err)flags.push('更新未完成，使用缓存。'+err)
 if(date!==day())flags.push('并非当日收盘，信号仅供复盘')
 if(manual)flags.push('手工日线未经复核')
 else if(!recent?.checked)flags.push('缺少第二来源收盘价确认')
 if(last[7]===1||/ST|退/.test(name))flags.push('风险警示或退市标识')
 if(warning)flags.push('存在风险词或负面事件，请核对原文')
 if(Number.isFinite(b.image)&&b.image>=0&&b.image<=1&&b.image<.35)flags.push('图中下跌色占优，请核对图表区间')
 const weak=model.test.brier>=model.test.constant||model.test.acc<=.5
 if(weak)flags.push('独立测试未通过可靠性检查，不启用模型交易')
 const raw=prob>=.55?'模拟买入候选':prob<=.45?'模拟卖出或减仓候选':'持有或观望'
 const action=flags.length?(warning||/ST|退/.test(name)?'暂缓买入，持仓复核风险':'观望，暂不调仓'):raw
 return {ann,annErr,code:c,name,date,price:last[2],prob,parts,raw,action,flags,manual:!!manual,checked:!manual&&!!recent?.checked,matched:matched.length,hits:hits.length,evidence:evidence.slice(0,10),image:b.image,chart:rows.slice(-61).map(x=>[x[0],x[2]])}
}
