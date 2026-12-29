import {read,folder} from './sources.mjs'
import fs from 'node:fs'
const db=read('universe'),early=read('early'),exits=read('exits')
const rows=exits.map(e=>{
 const hist=db.stocks[db.rekey[e.code]||e.code]
 const prior=(early[e.code]||[]).length
 const successor=e.rekey?db.stocks[e.rekey]:null
 return [e.code,e.name,e.listed,e.out,prior,e.count,hist?.first||'',hist?.last||'',e.rekey||'',successor?.first||'',!e.count?'缺原代码行情，禁止转板后行情回填':e.first>e.listed?'上市初期有缺口':'有日线，连续性仍需核实']
})
const last=read('preview41')
const status=new Set(last.rows.map(r=>r.code))
const missing=Object.values({...db.stocks,...read('listings4',{})}).filter(x=>!x.out&&!status.has(x.code)).map(x=>[x.code,x.name,last.stats.date,'未获有效评分，未推断停牌原因'])
function csv(name,rows){
 const c=s=>'"'+String(s).replace(/^([=+@-])/,"'$1").replaceAll('"','""')+'"'
 fs.writeFileSync(folder+'../'+name+'.csv','\ufeff'+rows.map(r=>r.map(c).join(',')).join('\r\n'))
}
csv('4.1退出样本核查',[['原代码','名称','上市日期','退出日期','早期行数','总日线数','研究库起','研究库止','转板后代码','后续代码首日','核查结果'],...rows])
csv('4.1未评分核查',[['代码','名称','快照日期','原因'],...missing])
console.log(rows.length,rows.filter(r=>!r[5]).length,missing.length)

