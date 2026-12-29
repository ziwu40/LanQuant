import {read,save,day} from './sources.mjs'
import {pathToFileURL} from 'node:url'
import {setTimeout as wait} from 'node:timers/promises'
export async function batch(list){
 const ids=list.map(s=>(s.venue==='SH'?'1.':'0.')+s.code).join(',')
 const url='https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&fields=f12,f14,f2,f3,f5,f6,f8,f15,f16,f17,f18,f62,f184,f124&secids='+ids
 const response=await fetch(url,{signal:AbortSignal.timeout(9000),redirect:'error'})
 if(!response.ok)throw Error('行情源 '+response.status)
 const data=await response.json(),out=[]
 for(const x of data.data?.diff||[]){
 const d=day(x.f124*1000)
 if(!list.some(s=>s.code===x.f12)||d!==day()||new Date(x.f124*1000+28800000).getUTCHours()<15)continue
 if(![x.f2,x.f3,x.f5,x.f6,x.f8,x.f15,x.f16,x.f17].every(Number.isFinite)||x.f2<=0||x.f5<=0||x.f6<=0||x.f15<Math.max(x.f2,x.f17)||x.f16>Math.min(x.f2,x.f17))continue
 const ok=Number.isFinite(x.f62)&&Number.isFinite(x.f184)&&Math.abs(100*x.f62/x.f6-x.f184)<.1
 out.push({code:x.f12,name:x.f14,date:d,open:x.f17,high:x.f15,low:x.f16,close:x.f2,change:x.f3,turn:x.f8,volume:x.f5*100,money:x.f6,net:ok?x.f62:null,ratio:ok?x.f184:null})
 }
 return out
}
export async function snapshot(stocks,log=()=>{},stop=()=>false){
 const list=Object.values(stocks).filter(s=>!s.out)
 const prior=read('snapshot')
 const cache=new Map(prior?.date===day()?prior.rows.map(x=>[x.code,x]):[])
 let done=0,failed=0,consecutive=0
 for(let i=0;i<list.length&&!stop();i+=70){
 const group=list.slice(i,i+70)
 try{
 const data=await batch(group)
 for(const r of data)cache.set(r.code,r)
 consecutive=0
 }catch{failed++;consecutive++}
 done+=group.length
 log({done,total:list.length,updated:cache.size,current:'全市场收盘快照',failures:failed?['未完成批次 '+failed]:[]})
 if(consecutive>=3)break
 await wait(800)
 }
 if(!cache.size)throw Error('未获得当天已收盘快照，保留已有数据')
 const rows=[...cache.values()]
 save('snapshot',{date:day(),rows,expected:list.length})
 return {done,total:list.length,updated:rows.length,failed,valid:rows.filter(x=>x.net!=null).length}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)console.log(await snapshot(read('universe').stocks))
