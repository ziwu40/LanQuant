import { test } from 'node:test'
import assert from 'node:assert/strict'
import { demo } from '../examples/demo.mjs'
import { ranked } from '../v4.1/rank41.mjs'
import { costCharge } from '../v4.2/sim42.mjs'
import { fundamental } from '../v2/engine.mjs'

test('离线合成数据贯通五个源码目录，重复运行结果一致',async()=>{
  const old=globalThis.fetch
  globalThis.fetch=()=>{throw Error('Offline demo attempted a request')}
  try{
    const r=await demo()
    assert.deepEqual(r,await demo())
    assert.equal(r.v3Features,29)
    assert.equal(r.v4Features,16)
    assert.equal(r.trees,8)
    assert.equal(r.closed,102)
    assert.ok(r.netReturn<r.zeroCostReturn)
  }finally{globalThis.fetch=old}
})
test('公告当日的财务数据不提前进入信号',()=>{
  const s={sector:'示例',fin:[['2024-03-10','2023-12-31',1,5,0,1]]}
  assert.equal(fundamental(s,'2024-03-10'),undefined)
  assert.equal(fundamental(s,'2024-03-11').eps,1)
})
test('同分时使用成交额，保留并列名次',()=>{
  const a=ranked([{prob:.5,money:1},{prob:.5,money:2}])
  assert.equal(a[0].money,2)
  assert.equal(a[1].rank,1)
  assert.equal(a[0].ties,2)
})
test('成本拆分、最低佣金与卖方税费',()=>{
  const cfg={commission:.00025,minCommission:5,transfer:.00001,stamp:.0005,slippage:.001,impactCoef:15}
  const b=costCharge(10000,'buy',1e8,cfg),s=costCharge(10000,'sell',1e8,cfg)
  assert.equal(b.commission,5)
  assert.equal(b.stamp,0)
  assert.ok(Math.abs(s.total-b.total-5)<1e-9)
  assert.ok(Math.abs(s.impactCharge-.15)<1e-9)
})
