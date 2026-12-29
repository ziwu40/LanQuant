import {history} from './history.mjs'
import {analyze} from './ai.mjs'
import {feeds,read} from './sources.mjs'
import {examples} from './events.mjs'
const db=history()
const args=process.argv.slice(2)
if(args.includes('--news'))console.log(await feeds())
for(const code of args.filter(c=>c!=='--news')){
 try{
 const {name,date,price,prob,raw,flags,checked}=await analyze(db,{code,online:true},read('events',examples),read('inbox',[]))
 console.log({code,name,date,price,prob,raw,flags,checked})
 }catch(e){console.error(code,e.message)}
}
