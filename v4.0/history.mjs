
import {read,folder} from './sources.mjs'
import {readFileSync} from 'node:fs'
import {gunzipSync} from 'node:zlib'
export function history(){
 const db=read('universe')
 if(!db)throw Error('缺少历史股票池文件')
 const packed=readFileSync(folder+'history.bin')
 const hl=readFileSync(folder+'hl.bin')
 if(hl.length!==db.summary.bars*8)throw Error('高低价文件损坏')
 let offset=0
 const dates=db.index.map(x=>x[0])
 const dict=new Map(dates.map((d,i)=>[d,i]))
 for(const s of Object.values(db.stocks)){
 const start=offset;offset+=s.n*8
 let raw,lookup,flt
 function init(){
 if(raw)return
 raw=gunzipSync(packed.subarray(s.offset,s.offset+s.bytes))
 if(raw.length!==28*s.n)throw Error('分区损坏 '+s.code)
 flt=new Float32Array(raw.buffer,raw.byteOffset,s.n*7)
 lookup=new Int16Array(dates.length).fill(-1)
 for(let i=0;i<s.n;i++)lookup[raw.readUInt16LE(i*28)]=i
 }
 const at=i=>{
 if(i<0)i+=s.n
 if(!Number.isInteger(i)||i<0||i>=s.n)return
 init()
 const j=i*7,d=dates[raw.readUInt16LE(i*28)],o=flt[j+1],c=flt[j+2],k=flt[j+3]
 return [d,o,c,o*k,c*k,flt[j+4],flt[j+5],raw.readInt8(i*28+2),flt[j+6],hl.readUInt32LE(start+i*8)/1000,hl.readUInt32LE(start+i*8+4)/1000]
 }
 const pos=d=>{init();let i=lookup[dict.get(d)];return i>=0?i:undefined}
 s.pos=pos
 s.at=at
 s.signal=(d,minimum)=>{
 const i=pos(d)
 if(!(i>=120)||d<s.listed||s.out&&d>=s.out||raw.readInt8(i*28+2)===1)return
 if(Date.parse(d)-Date.parse(dates[raw.readUInt16LE((i-120)*28)])>240*864e5)return
 let money=0,turn=0,n=0
 for(let j=i*7;j>(i-20)*7;j-=7){
 money+=flt[j+4]
 if(flt[j+5]>=0){turn+=flt[j+5];n++}
 }
 if(money<minimum*20||n<15)return
 let sum=0,sum2=0,last=flt[(i-120)*7+2]*flt[(i-120)*7+3]
 for(let j=(i-119)*7;j<=i*7;j+=7){
 const value=flt[j+2]*flt[j+3],x=value/last-1
 last=value;sum+=x;sum2+=x*x
 }
 return {money:money/20,turn:turn/n,price:Math.round(flt[i*7+2]*1000)/1000,risk:Math.sqrt(Math.max(0,(sum2-sum*sum/120)/119)*242)}
 }
 }
 return db
}
export function windowBars(s,date,n=250){
 const list=[]
 for(let i=s.n-1;i>=0&&list.length<n;i--){const b=s.at(i);if(b[0]<=date)list.push(b)}
 return list.reverse()
}


