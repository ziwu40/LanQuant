import {save} from './sources.mjs'
import {history} from './history.mjs'
import {pathToFileURL} from 'node:url'
export const labels=['日收益','近5日动量','近20日动量','近60日动量','日内收益','20日波动','成交额变化','换手率','日均成交额','距高点']
export function features(a,i=a.length-1){
 if(i<60||Date.parse(a[i][0])-Date.parse(a[i-60][0])>125*86400000)return
 let sum=0,sq=0,m=0,high=0
 for(let j=i-19;j<=i;j++){
 const r=a[j][4]/a[j-1][4]-1
 if(Math.abs(r)>.42||!(a[j][5]>0))return
 sum+=r;sq+=r*r;m+=a[j][5]/20;high=Math.max(high,a[j][4])
 }
 const [,o,c,,p,money,t]=a[i]
 if(!(t>=0&&t<150&&m>=1e7&&o>0&&c>0))return
 const x=[p/a[i-1][4]-1,p/a[i-5][4]-1,p/a[i-20][4]-1,p/a[i-60][4]-1,c/o-1,Math.sqrt(Math.max(0,sq/20-(sum/20)**2)),Math.log(money/m),Math.log(1+t),Math.log(m),p/high-1]
 if(x.every(Number.isFinite))return x
}
const sigmoid=x=>1/(1+Math.exp(-x)),norm=(x,m,k)=>Math.max(-4,Math.min(4,(x-m.mean[k])/m.sd[k]))
export function predict(x,m){
 const parts=x.map((v,k)=>({name:labels[k],v,impact:norm(v,m,k)*m.w[k]}))
 return {prob:sigmoid(parts.reduce((s,p)=>s+p.impact,m.bias)),parts:parts.sort((x,y)=>Math.abs(y.impact)-Math.abs(x.impact))}
}
function train(){
 const db=history(),dates=db.index.map(d=>d[0]),n=labels.length,sets=[[],[],[],[]],miss=[0,0,0,0],lost=[0,0,0,0]
 for(const s of Object.values(db.stocks)){
 const bars=Array.from({length:s.n},(_,i)=>s.at(i))
 for(let j=60;j+5<dates.length;j+=10){
 const d=dates[j],i=s.pos(d),end=dates[j+5],k=d<'2024'?0:d<'2025'?1:d<'2026'?2:3
 if(d.slice(0,4)!==end.slice(0,4)||i===undefined||bars[i][7]===1)continue
 const x=features(bars,i)
 if(!x)continue
 const entry=bars[i+1],z=bars[s.pos(end)]
 if(entry?.[0]!==dates[j+1]||(!z&&!(s.out&&s.out<=end))){miss[k]++;continue}
 if(!z)lost[k]++
 sets[k].push(...x,z&&z[4]>entry[3]?1:0)
 }
 }
 const [a,b,c,extra]=sets.map(x=>Float64Array.from(x)),N=a.length/(n+1),arr=()=>Array(n).fill(0),mean=arr(),sd=arr(),w=arr()
 let base=0
 for(let i=0;i<a.length;i+=n+1){
 base+=a[i+n]/N
 for(let k=0;k<n;k++){mean[k]+=a[i+k]/N;sd[k]+=a[i+k]**2/N}
 }
 for(let k=0;k<n;k++)sd[k]=Math.sqrt(sd[k]-mean[k]**2)
 const m={base,mean,sd,w,bias:Math.log(base/(1-base)),N,miss,lost}
 for(const x of [a,b,c,extra])for(let i=0;i<x.length;i+=n+1)for(let k=0;k<n;k++)x[i+k]=norm(x[i+k],m,k)
 const infer=(x,i)=>{let r=m.bias;for(let k=0;k<n;k++)r+=x[i+k]*w[k];return sigmoid(r)}
 for(let e=0;e<36;e++){
 let err=0,g=arr()
 for(let i=0;i<a.length;i+=n+1){
 const v=infer(a,i)-a[i+n];err+=v
 for(let k=0;k<n;k++)g[k]+=v*a[i+k]
 }
 for(let k=0;k<n;k++)w[k]-=.6*(g[k]/N+.01*w[k])
 m.bias-=.6*err/N
 }
 function evaluate(x){
 let pos=0,acc=0,brier=0,constant=0,bull=0,bear=0,up=0,down=0
 const size=x.length/(n+1)
 for(let i=0;i<x.length;i+=n+1){
 const p=infer(x,i),y=x[i+n]
 pos+=y;acc+=+(+(p>=.5)===y);brier+=(p-y)**2;constant+=(base-y)**2
 if(p>=.55){bull++;up+=y}
 if(p<=.45){bear++;down+=1-y}
 }
 return {size,rate:pos/size,acc:acc/size,brier:brier/size,constant:constant/size,naive:base>=.5?pos/size:1-pos/size,bull,bear,up:bull?up/bull:null,down:bear?down/bear:null}
 }
 m.valid=evaluate(b);m.test=evaluate(c);m.forward=evaluate(extra)
 save('model',m);console.log(m)
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)train()
