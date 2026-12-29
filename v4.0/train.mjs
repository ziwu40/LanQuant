import {history} from './history.mjs'
import {read,save,folder} from './sources.mjs'
import {signal,infer,names,clamp} from './signal.mjs'
import {features,predict} from './model.mjs'
import {writeFileSync} from 'node:fs'
const db=history(),dates=db.index.map(x=>x[0]),ss=Object.values(db.stocks),m2=read('model')
const K=names.length,N=Math.ceil(dates.length/5)*ss.length
const X=Array.from({length:K},()=>new Float32Array(N)),y=new Int8Array(N),ids=new Uint16Array(N),old=new Float32Array(N),groups=[]
const counts=new Set(),venues=new Set()
let n=0,missing=0,skipped=0,retired=0
// Rows without a valid label remain in the investable cross section.
for(let j=60;j+5<dates.length;j+=5)if(dates[j].slice(0,4)===dates[j+5].slice(0,4))groups.push({j,d:dates[j],rows:[],n:0,up:0})
console.time('panel')
for(let t=0;t<ss.length;t++){
 const s=ss[t],bars=Array.from({length:s.n},(_,i)=>s.at(i))
 for(const g of groups){
 const {d,j}=g,i=s.pos(d)
 if(i===undefined||bars[i][7]===1)continue
 const b=features(bars,i)
 if(!b)continue
 const x=signal(s,bars,i,b)
 if(!x){skipped++;continue}
 for(let k=0;k<K;k++)X[k][n]=x[k]
 ids[n]=t;g.rows.push(n);old[n]=predict(b,m2).prob
 counts.add(t);venues.add(s.venue)
 const z=bars[s.pos(dates[j+5])],entry=bars[i+1]
 if(entry?.[0]!==dates[j+1]||(!z&&!(s.out&&s.out<=dates[j+5]))){y[n]=-1;missing++}
 else {y[n]=+(!!z&&z[4]>entry[3]);g.n++;g.up+=y[n];if(!z)retired++}
 n++
 }
}
console.timeEnd('panel')
const year=g=>+g.d.slice(0,4)
const train=groups.filter(g=>year(g)<2024),val=groups.filter(g=>year(g)===2024)
const rows=Uint32Array.from(train.flatMap(g=>g.rows.filter(i=>y[i]>=0))),res=new Float64Array(n)
let base=0
for(const g of train)for(const i of g.rows)if(y[i]>=0){res[i]=y[i]-g.up/g.n;base+=y[i]/rows.length}
const B=32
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
const minLeaf=2000,lambda=1800,lr=.24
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
const trees=[],path=[],fit=new Float64Array(n)
const side=(i,t)=>X[t.k][i]<=t.cut
const move=(i,t)=>{const z=side(i,t)?t.a:t.b;return side(i,z)?z.a:z.b}
console.time('fit')
for(let t=1;t<=40;t++){
 const root=split(rows),a=rows.filter(i=>side(i,root)),b=rows.filter(i=>!side(i,root))
 const tree={k:root.k,cut:root.cut,a:split(a),b:split(b)}
 trees.push(tree)
 for(const i of rows)res[i]-=move(i,tree)
 for(const g of val)for(const i of g.rows)fit[i]+=move(i,tree)
 if([8,20,40].includes(t)){
 for(const prior of [base,(base+.5)/2,.5])for(const scale of [.5,1,1.5]){
 let loss=0,count=0
 for(const g of val)for(const i of g.rows)if(y[i]>=0){loss+=(clamp(prior+scale*fit[i],.12,.88)-y[i])**2;count++}
 path.push({t,prior,scale,brier:loss/count})
 }
 }
}
console.timeEnd('fit')
path.sort((a,b)=>a.brier-b.brier)
const best=path.find(z=>z.prior===.5),model={...best,initial:path[0],trees:trees.slice(0,best.t),base,train:rows.length,n,skipped,missing,retired,stocks:counts.size,venues:[...venues],path}
const pred=new Float64Array(n)
for(const g of groups)if(year(g)>=2024)for(const i of g.rows){
 let u=0
 for(const t of model.trees)u+=move(i,t)
 pred[i]=clamp(model.prior+u*model.scale,.12,.88)
 if(i%1000===0&&Math.abs(pred[i]-infer(X.map(v=>v[i]),model))>1e-8)throw Error('训练与部署不一致')
}
function evaluate(gs){
 let size=0,r=0,acc=0,brier=0,prev=0,prevErr=0,constant=0,top=0,bottom=0,high=0,hit=0,low=0,correct=0
 const days=[],stocks=new Set()
 for(const g of gs){
 const sorted=g.rows.filter(i=>y[i]>=0).sort((a,b)=>pred[b]-pred[a])
 let delta=0
 const q=Math.floor(sorted.length/10)
 for(const [j,i] of sorted.entries()){
 const p=pred[i],z=y[i],a=+(+(p>=.5)===z),b=+(+(old[i]>=.5)===z)
 stocks.add(ids[i]);size++;r+=z;acc+=a;prev+=b;delta+=a-b
 brier+=(p-z)**2;prevErr+=(old[i]-z)**2;constant+=(m2.base-z)**2
 if(j<q)top+=z/q
 if(j>=sorted.length-q)bottom+=z/q
 if(p>=.51){high++;hit+=z}
 if(p<=.49){low++;correct+=1-z}
 }
 days.push(delta/sorted.length)
 }
 const mean=days.reduce((a,b)=>a+b,0)/days.length
 const se=Math.sqrt(days.reduce((a,b)=>a+(b-mean)**2,0)/(days.length-1)/days.length)
 return {size,stocks:stocks.size,dates:days.length,rate:r/size,acc:acc/size,prev:prev/size,brier:brier/size,prevErr:prevErr/size,constant:constant/size,top:top/days.length,bottom:bottom/days.length,high,hit:hit/high,low,correct:correct/low,mean,se}
}
model.metrics={}
for(const period of [2024,2025,2026,'all']){
 const gs=groups.filter(g=>period==='all'?year(g)>=2025:year(g)===period)
 model.metrics[period]=evaluate(gs)
 model.metrics[period+'old']=evaluate(gs.filter(g=>g.j%10===0))
}
console.log({n,missing,skipped,retired,train:rows.length,best,all:model.metrics.all})
for(const k of ['2025old','2026old','2025','2026']){const z=model.metrics[k];console.log(k,z.size,z.prev,z.acc,z.brier,z.prevErr)}
save('ensemble',model)
const out=groups.filter(g=>year(g)>=2025).map(g=>[g.j,g.rows.map(i=>[ss[ids[i]].code,pred[i],old[i]])])
save('scores',out)
writeFileSync(folder+'../方向验证.csv','\ufeff时段,股票数,信号日数,样本量,上涨占比,原版准确率,新版准确率,原版Brier,新版Brier,固定概率Brier,前十分位上涨率,后十分位上涨率\r\n'+Object.entries(model.metrics).map(([k,v])=>[k.replace('old','原版日期'),v.stocks,v.dates,v.size,v.rate,v.prev,v.acc,v.prevErr,v.brier,v.constant,v.top,v.bottom].join(',')).join('\r\n'))


