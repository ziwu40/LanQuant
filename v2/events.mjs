import {dateOK} from './engine.mjs'
import {day} from './sources.mjs'
export const examples=[
 ['2023-08-27','财政部','证券交易印花税减半','全市场',1,30,'https://www.mof.gov.cn/jrttts/202308/t20230828_3904235.htm'],
 ['2024-04-12','国务院','资本市场监管与高质量发展意见','证券Ⅱ',1,45,'https://www.csrc.gov.cn/csrc/c100028/c7473562/content.shtml'],
 ['2024-09-24','国新办','金融支持经济高质量发展发布会','全市场',2,35,'https://www.csrc.gov.cn/csrc/c106311/c7508374/content.shtml'],
 ['2025-02-22','湖北省政府转载','消费品以旧换新扩围报道','白色家电',2,30,'https://www.hubei.gov.cn/szyw/202502/t20250222_5551003.shtml'],
 ['2025-04-04','新华社','中美关税调整报道','全市场',-2,25,'https://www.news.cn/20250404/307b9fbf7350497d88cfaba1b54f71b6/c.html']
].map(([date,source,title,scope,score,days,url],i)=>({id:'demo'+i,date,source,title,scope,score,days,url,enabled:true,example:true}))
export function event(input,old,stocks){
 const {date,score,days,scope}=input
 if(!dateOK(date)||date>day()||date<'1990-01-01')throw Error('无效公开日期')
 if(!Number.isInteger(score)||Math.abs(score)>2||!Number.isInteger(days)||days<1||days>365)throw Error('影响值或有效天数有误')
 if(!(scope==='全市场'||Object.values(stocks).some(s=>s.code===scope||s.sector===scope)))throw Error('请选择股票或行业范围')
 const title=String(input.title||'').trim().slice(0,200),source=String(input.source||'手动录入').slice(0,48)
 if(!title)throw Error('请填写事件名称')
 const url=String(input.url||'').trim()
 if(url&&(!/^https?:\/\//i.test(url)||!URL.canParse(url)||url.length>1500))throw Error('只接受 http 或 https 来源链接')
 if(old.some(e=>e.id!==input.id&&e.scope===scope&&((e.title===title&&e.date===date)||(url&&e.url===url))))throw Error('该范围已有相同事件，请编辑已有记录')
 const prior=old.find(e=>e.id===input.id)
 return {id:prior?.id||crypto.randomUUID(),date,score,days,scope,title,source,url,enabled:!!input.enabled,example:prior?.example||false,reviewed:day(),note:String(input.note||'').slice(0,2000)}
}
