import {fields as names,point} from './dailyModel.mjs'
import {history} from './history.mjs'
import {read,save,folder} from './sources.mjs'
import {writeFileSync} from 'node:fs'
const db=history(),dates=db.index.map(x=>x[0]),ss=Object.values(db.stocks)
const K=names.length,N=Math.ceil(dates.length/5)*ss.length
const X=Array.from({length:K},()=>new Float32Array(N)),y=new Int8Array(N),ids=new Uint16Array(N),groups=[]
const counts=new Set(),venues=new Set()
let n=0,missing=0,skipped=0,retired=0
// Rows without a valid label remain in the investable cross section.
for(let j=60;j+5<dates.length;j+=5)if(dates[j].slice(0,4)===dates[j+5].slice(0,4))groups.push({j,d:dates[j],rows:[],n:0,up:0})
console.time('panel')
for(let t=0;t<ss.length;t++){
 const s=ss[t],bars=Array.from({length:s.n},(_,i)=>s.at(i))
 for(const g of groups){
 const {d,j}=g,i=s.pos(d)
 if(!(i>=1))continue
 const x=point(s,bars[i],Math.round((bars[i][4]/bars[i-1][4]-1)*10000)/10000)
 if(!x){skipped++;continue}
 for(let k=0;k<K;k++)X[k][n]=x[k]
 ids[n]=t;g.rows.push(n)
 counts.add(t);venues.add(s.venue)
 const z=bars[s.pos(dates[j+5])],entry=bars[i+1]
 if(entry?.[0]!==dates[j+1]||(!z&&!(s.out&&s.out<=dates[j+5]))){y[n]=-1;missing++}
 else {y[n]=+(!!z&&z[4]>entry[3]);g.n++;g.up+=y[n];if(!z)retired++}
 n++
 }
}
console.timeEnd('panel')
const year=g=>+g.d.slice(0,4)

function auc(hist){
 let below=0,win=0,positive=0
 for(const [score,[total,pos]] of [...hist].sort((a,b)=>a[0]-b[0])){
   const neg=total-pos
   win+=pos*(below+neg/2);positive+=pos;below+=neg
 }
 return positive&&below?win/positive/below:null
}
function add(hist,p,v){
 if(!hist.has(p))hist.set(p,[0,0])
 const t=hist.get(p);t[0]++;t[1]+=v
}
function evaluate(set,fit){
 let size=0,up=0,correct=0,loss=0,high=0,wins=0
 const hist=new Map(),byDate=[]
 for(const g of set){
  const one=new Map()
  for(const i of g.rows)if(y[i]>=0){
   const p=score(fit[i]),v=y[i]
   size++;up+=v;loss+=(p-v)**2;correct+=+(Number(p>=.5)===v)
   if(p>=.51){high++;wins+=v}
   add(one,p,v);add(hist,p,v)
  }
  const a=auc(one);if(a!==null)byDate.push([g.d,a])
 }
 const rate=up/size
 return {size,rate,majority:Math.max(rate,1-rate),accuracy:correct/size,brier:loss/size,auc:auc(hist),daily:byDate.reduce((s,v)=>s+v[1],0)/byDate.length,high,hit:high?wins/high:null,tie:Array.from(hist.values()).reduce((m,a)=>Math.max(m,a[0]),0),byDate}
}
const score=x=>Math.min(.88,Math.max(.12,.5+x))
const configs=[{bins:32,minLeaf:2000,lambda:1800}]
if(process.argv.includes('--grid'))for(const [bins,minLeaf,lambda] of [[32,500,1800],[32,1000,1800],[32,2000,5000],[32,2000,10000],[64,2000,1800]])configs.push({bins,minLeaf,lambda})
function fitFold(train,val,config){
 const checks=[]

const rows=Uint32Array.from(train.flatMap(g=>g.rows.filter(i=>y[i]>=0))),res=new Float64Array(n)
let base=0
for(const g of train)for(const i of g.rows)if(y[i]>=0){res[i]=y[i]-g.up/g.n;base+=y[i]/rows.length}
const B=config.bins
// Quantile boundaries are fitted once, only on training observations.
const cuts=X.map(v=>{
 const sample=[]
 for(let j=0;j<rows.length;j+=13)sample.push(v[rows[j]])
 sample.sort((a,b)=>a-b)
 return Array.from({length:B-1},(_,k)=>sample[Math.floor(sample.length*(k+1)/B)])
})
const bins=X.map((v,k)=>{
 const out=new Uint8Array(n),c=cuts[k]
 for(const i of rows){
 let l=0,r=B-1
 while(l<r){const j=(l+r)>>1;if(v[i]<=c[j])r=j;else l=j+1}
 out[i]=l
 }
 return out
})
const {minLeaf,lambda}=config,lr=.24
function split(idx){
 let total=0
 for(const i of idx)total+=res[i]
 let best={gain:-Infinity,k:0,cut:cuts[0][15],a:lr*total/(idx.length+lambda),b:lr*total/(idx.length+lambda)}
 for(let k=0;k<K;k++){
 const f=bins[k],count=new Int32Array(B),sums=new Float64Array(B)
 for(let z=0;z<idx.length;z++){const i=idx[z],h=f[i];count[h]++;sums[h]+=res[i]}
 let a=0,left=0
 for(let h=0;h<B-1;h++){
 a+=count[h];left+=sums[h]
 const b=idx.length-a
 if(a<minLeaf||b<minLeaf)continue
 const right=total-left,gain=left**2/(a+lambda)+right**2/(b+lambda)
 if(gain>best.gain)best={gain,k,cut:cuts[k][h],a:lr*left/(a+lambda),b:lr*right/(b+lambda)}
 }
 }
 return best
}
const trees=[],fit=new Float64Array(n)
const side=(i,t)=>X[t.k][i]<=t.cut
const move=(i,t)=>{const z=side(i,t)?t.a:t.b;return side(i,z)?z.a:z.b}
console.time('fit')
for(let t=1;t<=40;t++){
 const root=split(rows),a=rows.filter(i=>side(i,root)),b=rows.filter(i=>!side(i,root))
 const tree={k:root.k,cut:root.cut,a:split(a),b:split(b)}
 trees.push(tree)
 for(const i of rows)res[i]-=move(i,tree)

 for(const g of val)for(const i of g.rows)fit[i]+=move(i,tree)
 if([8,20,40].includes(t))checks.push({t,...config,val:evaluate(val,fit)})
}
console.timeEnd('fit')
return {checks,trees,train:rows.length}
}
if(process.argv.includes('--fixed')){
 const train=groups.filter(g=>year(g)<=2023),test=groups.filter(g=>year(g)>=2024)
 const {trees}=fitFold(train,test,configs[0])
 if(JSON.stringify(trees.slice(0,8))!==JSON.stringify(read('dailyModel').trees))throw Error('8 棵树未复现')
 save('challengers41',{trees,prior:.5,scale:1})
 const logs=[],fit=new Float64Array(n)
 for(let t=0;t<40;t++){
  const tree=trees[t]
  for(const g of test)for(const i of g.rows){
   const b=X[tree.k][i]<=tree.cut?tree.a:tree.b
   fit[i]+=X[b.k][i]<=b.cut?b.a:b.b
  }
  if(![8,20,40].includes(t+1))continue
  for(const yr of [2024,2025,2026,0])logs.push({year:yr,t:t+1,...evaluate(test.filter(g=>yr?year(g)===yr:year(g)>2024),fit)})
  if(t+1>8)save('fixed'+(t+1),test.filter(g=>year(g)>=2025).map(g=>[g.j,g.rows.map(i=>[ss[ids[i]].code,score(fit[i])])]))
 }
 save('fixed41',logs)
 const daily=[['树数','信号日','AUC']]
 for(const a of logs)if(a.year)for(const [d,v] of a.byDate)daily.push([a.t,d,v])
 writeFileSync(folder+'../逐日排序能力.csv','﻿'+daily.map(a=>a.join(',')).join(String.fromCharCode(10)))
 process.exit(0)
}
const results=[],scores=[]
for(const yr of [2024,2025,2026]){
 const cut=y=>dates.findIndex(d=>d.slice(0,4)===String(y))
 // Require five unused trading sessions between the last label and the next block.
 const train=groups.filter(g=>g.j+5<cut(yr-1)-5)
 const val=groups.filter(g=>year(g)===yr-1&&g.j+5<cut(yr)-5)
 const test=groups.filter(g=>year(g)===yr)
 const candidates=[]
 let active
 for(const config of configs){
  const r=fitFold(train,val,config)
  for(const check of r.checks){
   candidates.push(check)
   if(!active||check.val.daily>active.check.val.daily)active={check,trees:r.trees.slice(0,check.t),size:r.train}
  }
 }
 const fit=new Float64Array(n)
 for(const g of test){
  const rows=[]
  for(const i of g.rows){
   for(const tree of active.trees){
    const branch=X[tree.k][i]<=tree.cut?tree.a:tree.b
    fit[i]+=X[branch.k][i]<=branch.cut?branch.a:branch.b
   }
   rows.push([ss[ids[i]].code,score(fit[i])])
  }
  scores.push([g.j,rows])
 }
 const stats=evaluate(test,fit)
 if(!(stats.accuracy>.1&&stats.accuracy<.9))throw Error("标签与输出需复核")
 const row={year:yr,trainSize:active.size,trainEnd:dates[train.at(-1).j+5],valStart:val[0].d,valEnd:dates[val.at(-1).j+5],testStart:test[0].d,testEnd:dates[test.at(-1).j+5],selected:active.check,candidates,stats}
 console.log(yr,active.check.t,stats.size,stats.daily,stats.accuracy)
 results.push(row)
}
const key=process.argv.includes('--grid')?'grid':'walk'
save(key+'Scores41',scores)
save(key+'41',results)
const csv=[['测试年','训练标签截止','验证首日','验证标签截止','测试首日','测试末标签','树数','最小叶','L2','分箱','验证日均AUC','测试样本','上涨率','多数类基线','准确率','Brier','合并AUC','日均AUC','高分组上涨率']]
for(const r of results){
 const z=r.stats,c=r.selected
 csv.push([r.year,r.trainEnd,r.valStart,r.valEnd,r.testStart,r.testEnd,c.t,c.minLeaf,c.lambda,c.bins,c.val.daily,z.size,z.rate,z.majority,z.accuracy,z.brier,z.auc,z.daily,z.hit])
}
writeFileSync(folder+'../滚动验证-'+key+'.csv','\ufeff'+csv.map(a=>a.join(',')).join('\r\n'))



