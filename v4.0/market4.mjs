import {day,read,save} from './sources.mjs'
import {snapshot,batch} from './snapshot.mjs'
import {setTimeout as wait} from 'node:timers/promises'
const off=[['01-01','01-03'],['02-05','02-13'],['04-03','04-05'],['05-01','05-05'],['06-09','06-09'],['09-15','09-15'],['10-01','10-07']]
export function openDay(d){
 return ![0,6].includes(new Date(d).getUTCDay())&&!(d.startsWith('2027')&&off.some(([a,b])=>d.slice(5)>=a&&d.slice(5)<=b))
}
export function nextDate(date,n=1){
 let d=date
 while(n){d=new Date(Date.parse(d)+864e5).toISOString().slice(0,10);if(openDay(d))n--}
 return d
}
async function get(url){
 const r=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(15000)})
 if(!r.ok)throw Error('数据源 '+r.status)
 return r.json()
}
export async function roster(db){
 const added=read('listings4',{})
 const url='https://push2.eastmoney.com/api/qt/clist/get?pn=1&pz=100&po=1&np=1&fltt=2&fid=f26&fs=m:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23,m:0+t:81+s:2048&fields=f12,f14,f26,f2,f124'
 const a=(await get(url)).data.diff
 for(const {f12:c,f14:name,f26} of a){
 if(!/^(60[0135]|68[8]|00[0123]|30[01]|92\d)\d{3}$/.test(c)||db.stocks[c]||!/^\d{8}$/.test(f26))continue
 const d=String(f26).replace(/^(\d{4})(\d\d)(\d\d)$/,'$1-$2-$3')
 if(d>db.end&&d<=day())added[c]={code:c,name,listed:d,fin:[],sector:'新上市',venue:c[0]==='6'?'SH':c[0]==='9'?'BJ':'SZ'}
 }
 save('listings4',added)
 return added
}
export async function refreshFinance(){
 const updates=read('finance4',{}),since=new Date(Date.parse(day())-45*864e5).toISOString().slice(0,10)
 const root='https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPT_LICO_FN_CPD&columns=SECURITY_CODE,REPORTDATE,NOTICE_DATE,BASIC_EPS,BPS,MGJYXJJE&sortColumns=NOTICE_DATE,SECURITY_CODE&sortTypes=-1,1&pageSize=500&source=WEB&client=WEB&filter='+encodeURIComponent("(NOTICE_DATE>='"+since+"')(SECURITY_TYPE=\"A股\")")
 let pages=1,n=0
 for(let page=1;page<=pages&&page<=35;page++){
 const result=(await get(root+'&pageNumber='+page)).result
 if(!result)break
 pages=result.pages
 for(const r of result.data){
 const c=r.SECURITY_CODE,d=r.NOTICE_DATE.slice(0,10),end=r.REPORTDATE.slice(0,10)
 if(!/^\d{6}$/.test(c)||d>day()||end>=d)continue
 updates[c]??={}
 updates[c][end]=[d,end,r.BASIC_EPS,r.BPS,null,r.MGJYXJJE];n++
 }
 await wait(320)
 }
 save('finance4',updates)
 return n
}
export function live(db){
 const stocks={...db.stocks,...read('listings4',{})}
 for(const [c,updates] of Object.entries(read('finance4',{}))){
 const s=stocks[c]
 if(!s)continue
 const rows=Object.values(updates).filter(x=>x[0]>db.end)
 if(rows.length)stocks[c]={...s,fin:s.fin.concat(rows).sort((a,b)=>a[0].localeCompare(b[0]))}
 }
 return stocks
}
export async function getMarket(db,force=false){
 const warnings=[]
 try{await roster(db)}catch{warnings.push('新股清单更新失败，沿用本地名录')}
 try{await refreshFinance()}catch{warnings.push('财报增量更新失败，沿用现有公告')}
 const stocks=live(db)
 const prior=read('snapshot'),target=day()
 if(force||prior?.date!==target){
 const result=await snapshot(stocks)
 if(result.failed)warnings.push('快照批次失败 '+result.failed)
 }else{
 const ids=new Set(prior.rows.map(x=>x.code)),list=Object.values(stocks).filter(x=>!x.out&&!ids.has(x.code))
 if(list.length&&list.length<=70)try{
 const data=await batch(list)
 save('snapshot',{date:target,expected:Object.values(stocks).filter(x=>!x.out).length,rows:prior.rows.concat(data)})
 }catch{warnings.push('未能补充新股快照')}
 }
 const snap=read('snapshot')
 if(snap.date!==target||snap.rows.length<.95*snap.expected)throw Error('当日收盘行情不足 95%，不发布新名单')
 save('close-'+target,snap)
 return {snap,stocks,warnings}
}
export async function crosscheck(rows){
 const verdict=new Map()
 for(let i=0;i<rows.length;i+=45){
 const list=rows.slice(i,i+45)
 try{
 const response=await fetch('https://qt.gtimg.cn/q='+list.map(r=>r.venue.toLowerCase()+r.code).join(','),{signal:AbortSignal.timeout(9000),redirect:'error'})
 const t=new TextDecoder('gb18030').decode(await response.arrayBuffer())
 for(const line of t.split(';')){
 const a=line.split('~'),r=list.find(x=>x.code===a[2])
 if(!r||a[30]?.slice(0,8)!==r.date.replaceAll('-','')||+a[30].slice(8,12)<1500)continue
 if(Math.abs(+a[3]-r.price)<.011&&Math.abs(+a[5]-r.open)<.011&&Math.abs(+a[33]-r.high)<.011&&Math.abs(+a[34]-r.low)<.011)verdict.set(r.code,true)
 }
 }catch{}
 await wait(270)
 }
 return verdict
}
