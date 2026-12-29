// Deterministic, entirely artificial inputs. No network, private database or pre-trained weights.
import { gzipSync } from 'node:zlib'
import { readFileSync, writeFileSync, mkdtempSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const root=fileURLToPath(new URL('../',import.meta.url))
const dates=[]
for(let t=Date.UTC(2024,0,1);dates.length<240;t+=86400000) {
  const d=new Date(t)
  if(d.getUTCDay()%6!==0) dates.push(d.toISOString().slice(0,10))
}
// This is a weekday sequence, not an exchange calendar.
export function seed(dir){
  const n=dates.length,stocks={},chunks=[],hl=Buffer.alloc(12*n*8)
  let offset=0
  for(let k=0;k<12;k++){
    const code=String(990001+k),raw=Buffer.alloc(n*28)
    let prev=12+k
    for(let i=0;i<n;i++){
      const o=prev*(1+.002*Math.sin(i+k)),c=o*(1+.008*Math.cos(.37*i+k))
      const amount=65e6+2e6*k+3e6*Math.sin(i/3+k)
      raw.writeUInt16LE(i,i*28)
      for(const [j,v] of [o,c,1,amount,1+.05*k+.14*Math.sin(i+k),Math.round(amount/((o+c)/2))].entries())
        raw.writeFloatLE(v,i*28+4+j*4)
      hl.writeUInt32LE(Math.round(Math.max(c,o)*1010),(k*n+i)*8)
      hl.writeUInt32LE(Math.round(Math.min(c,o)*990),(k*n+i)*8+4)
      prev=c
    }
    const zip=gzipSync(raw)
    stocks[code]={code,name:'模拟公司'+(k+1),venue:'SH',sector:'示例行业'+(k%4),
      listed:'2020-01-01',first:dates[0],last:dates.at(-1),n,out:null,offset,bytes:zip.length,
      fin:[['2024-03-10','2023-12-31',.6+k*.04,4+k*.4,0,.8+k*.01]]}
    chunks.push(zip);offset+=zip.length
  }
  const db={stocks,rekey:{},summary:{bars:12*n},index:dates.map((d,i)=>[d,1000+i*.1,1000+(i+1)*.1])}
  mkdirSync(dir,{recursive:true})
  for(const [file,data] of [['universe.gz',gzipSync(JSON.stringify(db))],['history.bin',Buffer.concat(chunks)],['hl.bin',hl]])
    writeFileSync(join(dir,file),data,{flag:'wx'})
}

export async function demo(){
  const dir=mkdtempSync(join(tmpdir(),'lanquant-demo-'))
  try{
    const modules={'v2':['sources','engine','history'],'v3':['sources','model','history','signal'],
      'v4.0':['sources','model','history','signal','dailyModel'],'v4.1':['rank41'],
      'v4.2':['sources','history','model','signal','filters4','model42','sim42']}
    for(const [v,files] of Object.entries(modules)){
      mkdirSync(join(dir,v))
      for(const f of files) writeFileSync(join(dir,v,f+'.mjs'),readFileSync(join(root,v,f+'.mjs')))
      if(files.includes('history')) seed(join(dir,v,'data'))
    }
    const load=(v,f)=>import(pathToFileURL(join(dir,v,f+'.mjs')).href)
    const db2=(await load('v2','history')).history(), engine=await load('v2','engine')
    const params=engine.parameters({start:dates[125],end:dates.at(-1),count:6,cap:12})
    const result=engine.simulate(engine.prepare(db2,[],params),params)
    assert(result.trades.length>0 && Number.isFinite(result.stats.total))
    const s=(await load('v3','history')).history().stocks['990001']
    const features=(await load('v3','signal')).signal(s,dates.map((d,i)=>s.at(i)))
    assert.equal(features.length,29)
    const {point}=await load('v4.0','dailyModel'),{ranked}=await load('v4.1','rank41')
    const {fitForest}=await load('v4.2','model42'),{simulate}=await load('v4.2','sim42')
    const db=(await load('v4.2','history')).history(), stocks=Object.values(db.stocks)
    const x=(s,i)=>point(s,s.at(i),s.at(i)[4]/s.at(i-1)[4]-1)
    const X=Array.from({length:16},()=>[]),y=[]
    // Last training exit 145. First test signal 150. Only mature returns enter training.
    for(let j=65;j<=140;j+=5)for(const s of stocks){
      x(s,j).forEach((v,i)=>X[i].push(v));y.push(s.at(j+5)[4]/s.at(j+1)[3]-1)
    }
    const {trees}=fitForest({X,K:X.length,rows:y.map((_,i)=>i),residual:Float64Array.from(y),
      config:{bins:8,minLeaf:8,lambda:10,lr:.24},steps:8})
    const plans=new Map()
    for(let j=150;j+5<dates.length;j+=5){
      const list=stocks.map(s=>{
        const a=s.at(j),z=x(s,j)
        const score=trees.reduce((acc,t)=>{const b=z[t.k]<=t.cut?t.a:t.b;return acc+(z[b.k]<=b.cut?b.a:b.b)},0)
        assert(Number.isFinite(score))
        return {code:s.code,sector:s.sector,score,prob:score,amount:a[5],money:a[5],turn:a[6],price:a[2],close:a[4]}
      })
      plans.set(j,ranked(list))
    }
    const opts={n:6,hold:5,weight:.12,industry:2}
    const zero=simulate(db,plans,{...opts,costModel:{}}).stats
    const cost=simulate(db,plans,{...opts,costModel:{commission:.00025,minCommission:5,transfer:.00001,stamp:.0005,slippage:.001,impactCoef:15}}).stats
    assert(cost.closed>0&&cost.totalCost>0&&cost.remaining===0&&Number.isFinite(cost.total))
    return {synthetic:true,symbols:stocks.length,days:dates.length,v2Trades:result.trades.length,
      v3Features:features.length,v4Features:X.length,trees:trees.length,signals:plans.size,
      closed:cost.closed,zeroCostReturn:zero.total,netReturn:cost.total,cost:cost.totalCost}
  } finally {
    // Only remove the fresh temporary directory owned by this demo.
    rmSync(dir,{recursive:true,force:true})
  }
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  console.log('合成数据演示 | Synthetic data only | 不代表历史业绩')
  console.table(await demo())
}

