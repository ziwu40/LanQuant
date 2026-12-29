import {batch} from './snapshot.mjs'
import {read,save,day} from './sources.mjs'
async function query(url){
 const r=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(9500)})
 if(!r.ok)throw Error('接口返回 '+r.status)
 return r.text()
}
async function flow(s){
 const market=s.venue==='SH'?1:0
 const url='https://push2his.eastmoney.com/api/qt/stock/fflow/daykline/get?lmt=120&klt=101&secid='+market+'.'+s.code+'&fields1=f1,f2,f3,f7&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61,f62,f63'
 const r=JSON.parse(await query(url)).data
 if(r?.code!==s.code||!r.klines?.length)throw Error('没有可核验的主力净流入')
 const a=r.klines.map(str=>str.split(',')).filter(z=>/^\d{4}-\d\d-\d\d$/.test(z[0])&&z[0]<=day()&&z[1]!==''&&z[6]!==''&&[z[1],z[6],z[11]].every(x=>Number.isFinite(+x))&&Math.abs(z[6])<=100).map(z=>({date:z[0],net:+z[1],ratio:+z[6],close:+z[11]}))
 if(a.length)save('flow-'+s.code,a)
}
export async function news(s){
 const opt={uid:'',keyword:s.code,type:['cmsArticleWebOld'],client:'web',clientType:'web',clientVersion:'curr',param:{cmsArticleWebOld:{searchScope:'default',sort:'time',pageIndex:1,pageSize:20,preTag:'',postTag:''}}}
 const text=await query('https://search-api-web.eastmoney.com/search/jsonp?cb=cb&param='+encodeURIComponent(JSON.stringify(opt)))
 const items=JSON.parse(text.slice(text.indexOf('(')+1,text.lastIndexOf(')'))).result.cmsArticleWebOld
 const a=[]
 for(const e of items){
 const date=e.date.slice(0,10),title=e.title.replace(/<[^>]*>/g,'').slice(0,150)
 if(date>day()||!/^\d{4}-\d\d-\d\d$/.test(date)||!/^https?:\/\/([\w.-]+\.)?eastmoney\.com\//.test(e.url))continue
 if(![s.code,s.name.replaceAll(' ','')].some(x=>(title+e.content).replaceAll(' ','').includes(x)))continue
 a.push({date,title,summary:String(e.content||'').replace(/<[^>]*>/g,'').slice(0,300),url:e.url.replace(/^http:/,'https:'),source:e.mediaName,first:day()})
 }
 if(a.length)save('issuer-'+s.code,a)
}
export async function updateContext(s){
 if(!s||!/^\d{6}$/.test(s.code)||s.out)throw Error('代码不可用')
 const result=await Promise.allSettled([flow(s).catch(async()=>{
 const r=(await batch([s]))[0]
 if(!r||r.net===null)throw Error('主力资金源不可用')
 const {date,net,ratio,close}=r
 save('flow-'+s.code,[...read('flow-'+s.code,[]).filter(e=>e.date<date),{date,net,ratio,close}].slice(-120))
 }),news(s)])
 return result.map((x,i)=>x.status==='rejected'?['资金流获取失败','个股新闻获取失败'][i]:'').filter(Boolean)
}
let latest=null,byCode=null
export function replaceSnapshots(x){latest=x;byCode=new Map((x?.rows||[]).map(r=>[r.code,r]))}
export function moneyFlow(c,date,p){
 const a=read('flow-'+c,[]).filter(x=>x.date<=date)
 const last=a.at(-1)
 if(!last||last.date!==date||Math.abs(last.close-p)>.011){
 if(!byCode)replaceSnapshots(read('snapshot'))
 const r=byCode.get(c)
 if(!r||r.date!==date||r.net==null||Math.abs(r.close-p)>.011)return null
 return {...r,net5:null}
 }
 return {...last,net5:a.length>=5?a.slice(-5).reduce((n,x)=>n+x.net,0):null}
}
export function issuerNews(c,date){
 return read('issuer-'+c,[]).filter(x=>x.date<=date&&x.first<=date&&Date.parse(date)-Date.parse(x.date)<=7*864e5).slice(0,6)
}

export function compareQuote(c,b){
 if(!byCode)replaceSnapshots(read('snapshot'))
 const r=byCode.get(c)
 return !!(r&&r.date===b[0]&&Math.abs(r.open-b[1])<.011&&Math.abs(r.close-b[2])<.011&&Math.abs(r.high-b[9])<.011&&Math.abs(r.low-b[10])<.011&&Math.abs(r.volume/b[8]-1)<.02)
}

