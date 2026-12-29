import {read,save} from './sources.mjs'
import {history} from './history.mjs'
import {live,nextDate} from './market4.mjs'
import {universe,finish,candidates} from './plan.mjs'
const raw=read('plan'),snap=read('close-'+raw.stats.date)
const rows=universe(live(history()),snap)
const picks=candidates(rows)
finish(rows,{})
const stats={date:snap.date,session:nextDate(snap.date),fifth:nextDate(snap.date,5),expected:snap.expected,covered:rows.length,deep:rows.filter(x=>x.aux!=null).length,flow:rows.filter(r=>r.net!=null).length,focus:picks.length,checked:0,ai:0,buys:0,sells:0,state:'离线回放'}
save('preview41',{stats,rows})
console.log(stats,rows.filter(x=>x.priority==='待核买入').map(r=>[r.code,r.shortlisted,r.money]))

