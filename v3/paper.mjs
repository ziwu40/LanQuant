import {accounts} from './signal.mjs'
export function filters(s,a,i,prob){
 const [d,,p,,,,,,v]=a[i],f=accounts(s,d,p)
 const flags=[]
 let amount=0,volume=0
 for(let j=i-19;j<=i;j++){amount+=a[j][5]/20;volume+=a[j][8]/20}
 if(!f.valid||f.eps<=0||f.book<=0)flags.push('财报缺失、过旧或盈利与净资产未同时为正')
 if(amount<5e7)flags.push('20 日均成交额低于 5000 万元')
 if(v<.6*volume)flags.push('成交量低于 20 日均量的六成')
 return {flags,amount,finance:f,volumeRatio:v/volume,raw:prob>=.51?'模拟买入候选':prob<=.49?'模拟卖出候选':'持有或观望'}
}
export const gapLimit=.02
export function decision(prob,flags,warning){
 if(flags.some(x=>/过期|并非当日|未经复核|未核对|更新失败|历史|旧缓存/.test(x)))return '仅供复盘，暂停新指令'
 if(prob<=.49)return '已有仓位模拟卖出，空仓不买入'
 if(warning)return '暂停买入，持仓复核风险'
 if(prob>=.51&&!flags.length)return '次日开盘模拟买入候选'
 return '空仓观望，已有仓位按原计划退出'
}

