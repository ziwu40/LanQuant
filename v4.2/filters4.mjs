import {accounts} from './signal.mjs'
export function guards(s,q,{amount=5e7,turn=15,change=7,age=90}={}){
 const f=accounts(s,q.date,q.close),reasons=[]
 if(!f.valid||f.eps<=0||f.book<=0)reasons.push('财报不足或盈利、净资产未同时为正')
 if(q.money<amount)reasons.push('当日成交额低于5000万元')
 if(q.turn>turn)reasons.push('换手超过15%')
 if(Math.abs(q.change)>=change)reasons.push('单日涨跌达到7%')
 if(q.st||!s.listed||Date.parse(q.date)-Date.parse(s.listed)<age*864e5)reasons.push('风险警示或上市不足90日')
 return {f,reasons}
}

