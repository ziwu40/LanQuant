import {features,labels} from './model.mjs'
export const names=[...labels,'振幅','收盘位置','上影线','下影线','隔夜跳空','量比','5日量能','20日量价资金流','5日量价资金流','5日偏离均线','20日偏离均线','日内反转','近20日最大涨幅','近20日最大跌幅','盈利收益率','账面市值比','净资产收益率近似','经营现金流收益率','财报可用性']
export const clamp=(v,l,h)=>Math.min(h,Math.max(l,v))
export function accounts(s,d,p){
 let a=null
 for(let j=s.fin.length-1;j>=0;j--){
 const f=s.fin[j]
 if(f[0]<d&&(!a||f[1]>a[1]))a=f
 }
 const missing={values:[0,0,0,0,0],notice:a?.[0],period:a?.[1],valid:false}
 if(!a||Date.parse(d)-Date.parse(a[0])>240*864e5)return missing
 const y=+a[1].slice(0,4)-1,part=a[1].slice(4)
 const find=period=>s.fin.findLast(r=>r[0]<d&&r[1]===period)
 const full=find(y+'-12-31'),old=find(y+part)
 const ttm=k=>part==='-12-31'?a[k]:[a[k],full?.[k],old?.[k]].every(Number.isFinite)?a[k]+full[k]-old[k]:null
 const eps=ttm(2),cf=ttm(5),book=a[3]
 if(!Number.isFinite(eps)||!Number.isFinite(book))return missing
 return {notice:a[0],period:a[1],valid:true,eps,book,cf,values:[eps/p,book/p,book>0?eps/book:0,cf==null?0:cf/p,cf==null?.5:1]}
}
export function signal(s,a,i=a.length-1,base=features(a,i)){
 if(!base)return
 const [d,o,c,,p,,,,v,h,l]=a[i]
 if(!(v>0&&h>=Math.max(c,o)-.002&&l<=Math.min(o,c)+.002&&l>0))return
 let m=0,r=0,m5=0,r5=0,v20=0,v5=0,ma=0,ma5=0,up=-1,down=1
 for(let j=i-19;j<=i;j++){
 const [,,z,,q,amt,,,vol,high,low]=a[j]
 if(!(vol>0&&low>0&&high>=low))return
 const clv=high-low>.0001?clamp((2*z-high-low)/(high-low),-1,1):0
 const ret=q/a[j-1][4]-1
 up=Math.max(up,ret);down=Math.min(down,ret)
 m+=amt;r+=amt*clv;v20+=vol;ma+=q
 if(j>i-5){m5+=amt;r5+=amt*clv;v5+=vol;ma5+=q}
 }
 const f=accounts(s,d,c)
 const out=[...base,(h-l)/c,h>l?clamp((c-l)/(h-l),0,1):.5,Math.max(0,h-Math.max(c,o))/c,Math.max(0,Math.min(c,o)-l)/c,a[i][3]/a[i-1][4]-1,v/(v20/20),v5*4/v20,r/m,r5/m5,5*p/ma5-1,20*p/ma-1,base[4]-base[0],up,down,...f.values]
 return out.every(Number.isFinite)?out:undefined
}
export function infer(x,model,details=false){
 let sum=0
 const weights=details?new Float64Array(x.length):null
 for(const t of model.trees){
 const b=x[t.k]<=t.cut?t.a:t.b
 const value=x[b.k]<=b.cut?b.a:b.b
 sum+=value
 if(details){weights[t.k]+=value*.5;weights[b.k]+=value*.5}
 }
 const prob=clamp(model.prior+sum*model.scale,.12,.88)
 if(!details)return prob
 const parts=Array.from(weights,(w,k)=>({index:k,name:names[k],impact:w*model.scale,v:x[k]})).sort((a,b)=>Math.abs(b.impact)-Math.abs(a.impact))
 return {prob,parts}
}

