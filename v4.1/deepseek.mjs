import {validate,modelId,system} from './review41.mjs'
export {validate,badUnits} from './review41.mjs'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {openSync,closeSync,mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {read,save,day} from './sources.mjs'
const root=fileURLToPath(new URL('./data/usage/',import.meta.url))
export const configured=()=>process.env.LANQUANT_ALLOW_LLM==='1'&&!!process.env.DEEPSEEK_API_KEY?.trim()
const provider='https://api.deepseek.com'
function secret(){
 if(!configured()) throw Error('外部模型默认关闭')
 return process.env.DEEPSEEK_API_KEY.trim()
}
async function send(path,body){
 const key=secret()
 if(!/^sk-[\w-]{20,180}$/.test(key))throw Error('密钥格式无效')
 let r
 try{r=await fetch(provider+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},body:body?JSON.stringify(body):undefined,redirect:'error',signal:AbortSignal.timeout(95000)})}catch{throw Error('DeepSeek 网络连接超时或失败')}
 if(!r.ok)throw Error('DeepSeek HTTP '+r.status+({401:' 请重新配置密钥',402:' 余额不足',429:' 请求受限'}[r.status]||''))
 return r.json()
}
function reserve(){
 mkdirSync(root,{recursive:true})
 for(let i=1;i<=6;i++)try{const f=openSync(join(root,day()+'-'+i+'.call'),'wx');closeSync(f);return i}catch(e){if(e.code!=='EEXIST')throw Error('用量记录不可写')}
 throw Error('已达本日 6 次调用限额')
}
export async function discuss(batch,cut=day(),log){
 if(!configured())throw Error('未配置 DeepSeek')
 const request=batch.map(({code,name,sector,evidence,flow,change})=>({code,name,sector,涨跌幅百分数:change,主力净额占成交额的百分数:flow,evidence:evidence.map(({title,date,summary},id)=>({id,date,title,summary:summary?.slice(0,270)}))}))
 const payload={model:modelId,thinking:{type:'disabled'},response_format:{type:'json_object'},temperature:.1,max_tokens:2600,messages:[
 {role:'system',content:system+' 信号日为'+cut},
 {role:'user',content:JSON.stringify(request)}]}
 reserve()
 const r=await send('/chat/completions',payload)
 let parsed
 try{parsed=JSON.parse(r.choices[0].message.content)}catch{throw Error('DeepSeek 未返回可解析结果')}
 return validate(parsed,batch,cut,log)
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)try{
 const m=await send('/models')
 console.log('DeepSeek 认证成功',m.data.filter(x=>/^deepseek-[a-z0-9.-]+$/.test(x.id)).map(x=>x.id))
}catch(e){console.error(e.message);process.exitCode=1}

