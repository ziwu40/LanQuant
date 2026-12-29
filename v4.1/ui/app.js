
const $=id=>document.getElementById(id)
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const pct=n=>(100*n).toFixed(2)+'%',num=n=>n.toLocaleString('zh-CN',{maximumFractionDigits:0})
const diff=n=>(n>0?'+':'')+(100*n).toFixed(2)+' 个百分点'
const col=(v,s=pct(v))=>`<b class="${v>=0?'pos':'neg'}">${s}</b>`
const tag=(s,w=false)=>`<span class="${w?'badge warn':'badge'}">${esc(s)}</span>`
const btn=(s,action,i='',cl='slim')=>`<button class="${cl}" data-do="${action}" data-i="${esc(i)}">${s}</button>`
const bar=(title,right='')=>`<div class="bar"><h2>${title}</h2><div class="row">${right}</div></div>`
const sub=s=>`<p class="sub">${s}</p>`
const metric=(k,v)=>`<div class="metric"><span>${k}</span><strong>${v}</strong></div>`
const cards=rows=>`<div class="cards">${rows.map(([k,v,s])=>`<div><small>${k}</small><div class="big">${v}</div><small>${s||''}</small></div>`).join('')}</div>`
const note=(s,w=false)=>`<div class="note ${w?'warn':''}">${s}</div>`
const table=(head,rows,wrap=-1)=>rows.length?`<div class="scroll"><table><thead><tr>${head.map(x=>'<th>'+x+'</th>').join('')}</tr></thead><tbody>${rows.map(r=>'<tr>'+r.map((x,i)=>`<td class="${wrap===i?'wrap':''}">${x}</td>`).join('')+'</tr>').join('')}</tbody></table></div>`:'<div class="empty">当前没有记录</div>'
const link=e=>e.url?`<a href="${esc(e.url)}" target="_blank" rel="noopener noreferrer">${esc(e.title)} ↗</a>`:esc(e.title)
const input=(id,label,value,type='number',attr='')=>`<label>${label}<input id="${id}" type="${type}" value="${esc(value)}" ${attr}></label>`
let info,p,r,rank,opt,page=10,at,editing,jobTimer,toastTimer,version=0
const names=['研究总览','多因子选股','策略回测','参数优化','风险控制','政策与新闻','数据中心','AI 涨跌研判','收盘观察池','4.1 回测验证','盘后排序与计划']
const icons=['M3 3h7v8H3zM14 3h7v5h-7zM3 15h7v6H3zM14 12h7v9h-7z','M3 5h18l-7 8v6l-4 2v-8z','M3 3v18h18M6 15l4-5 4 3 7-9','M4 7h6m4 0h6M4 17h10m4 0h2M10 4v6m6 4v6','M12 2l8 3v7q0 6-8 10-8-4-8-10V5zM8 12l3 3 5-6','M4 3h16v18H4zM8 8h8M8 12h8M8 16h5','M3 6q9-7 18 0v12q-9 7-18 0zM3 6q9 7 18 0M3 12q9 7 18 0']
icons.push('M3 18l6-7 4 4 8-10M14 5h7v7M3 21h18')
icons.push('M2 12Q12 -2 22 12Q12 26 2 12zM15 12a3 3 0 1 1-6 0a3 3 0 1 1 6 0','M3 4v17h18M7 16v-4m5 4V6m5 10V9')
icons.push('M3 5h18v16H3zM7 2v6M17 2v6M3 10h18M7 15l3 3 6-6')
function flash(s){clearTimeout(toastTimer);$('toast').textContent=s;$('toast').className='show';toastTimer=setTimeout(()=>$('toast').className='',3800)}
function error(e){const s=esc(e.message||e);if($('dialog').open){$('err').innerHTML=s;$('err').scrollIntoView()}else $('notice').innerHTML=note(s,true)}
async function api(path,body={}){
 const response=await fetch('/api/'+path,{method:'POST',headers:{'Content-Type':'application/json','X-Local-App':'lan'},body:JSON.stringify(body)})
 const x=await response.json();if(!response.ok)throw Error(x.error);return x
}
function modal(title,body){
 $('body').innerHTML=bar(title,btn('关闭','close'))+'<div class="stack">'+body+'<div id="err" class="error"></div></div>'
 $('dialog').showModal()
}
function title(){
 $('nav').innerHTML=[10,0,1,2,3,4,5,6,7,8,9].map(i=>{const name=names[i];return btn(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path d="${icons[i]}"/></svg>${name}`,'page',i,i===page?'active':'')}).join('')
 $('title').textContent=names[page];$('chapter').textContent='A 股研究室　 /　'+String(page+1).padStart(2,'0')+'　·　'+(p.codes.length||info.stocks.length)+' 只研究证券'
 $('sync').textContent=info.job.busy?'正在采集 '+info.job.done+'/'+info.job.total:'研究库截至 '+(info.last||'暂无')
}
async function load(force=false){
 const v=++version;title();$('notice').innerHTML=''
 if(!info.stocks.length&&page<5){page=6;title()}
 $('view').innerHTML='<section>正在计算…</section>'
 if(force){opt=null;r=null;rank=null}
 if([0,2,4].includes(page)&&!r){const data=await api('run',{p});if(version!==v)return;r=data}
 if(page===1&&!rank){const data=await api('rank',{p,date:at});if(version!==v)return;rank=data}
 if(v!==version)return
 if(page===10){plan4=await api("desk");if(v!==version)return}
 if(page===8){[scans,tape]=await Promise.all([api('scan'),api('snapshot')]);if(v!==version)return}
 $('view').innerHTML=[overview,picker,backtest,optimizer,risk,events,dataPage,aiPage,watchPage,()=>lab41()+verification4()+validationPage(),desk][page]()
 if(page===10&&plan4?.stats)filter4()
 if(page===8)watchRows()
 if(page===7)bindAI()
 if(page===6)directory()
 if($('plot'))chart()
 if($('filt'))filterRows()
 if($('inbox'))showInbox()
 if(r?.omitted?.length&&[0,2,4].includes(page))$('notice').innerHTML=note('数据未更新，已排除 '+r.omitted.join('、'),true)
}
function chart(){
 const series=r.curve,wrap=$('plot'),w=Math.max(345,wrap.clientWidth),h=270
 const high=Math.max(...series.map(x=>Math.max(x.nav,x.bench)),1.01),low=Math.min(...series.map(x=>Math.min(x.nav,x.bench)),.99)
 const x=i=>48+(w-64)*i/(series.length-1),y=v=>12+220*(high-v)/(high-low)
 const points=k=>series.map((s,i)=>x(i).toFixed(1)+','+y(s[k]).toFixed(1)).join(' ')
 let svg=`<svg viewBox="0 0 ${w} ${h}"><defs><linearGradient id="fill" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#0fa993" stop-opacity=".18"/><stop offset="1" stop-color="#0fa993" stop-opacity="0"/></linearGradient></defs>`
 for(let i=0;i<5;i++){const v=low+(high-low)*i/4;svg+=`<path d="M48 ${y(v)}H${w-16}" stroke="#e6edf1"/><text x="4" y="${y(v)+4}">${v.toFixed(2)}</text>`}
 const nt=w<470?3:6
 for(let i=0;i<nt;i++){const j=Math.round(i*(series.length-1)/(nt-1));svg+=`<text text-anchor="middle" x="${Math.min(w-30,x(j))}" y="257">${series[j].date.slice(0,7)}</text>`}
 wrap.innerHTML=svg+`<polygon fill="url(#fill)" points="48,232 ${points('nav')} ${w-16},232"/><polyline fill="none" stroke="#8b9ebd" stroke-width="1.5" points="${points('bench')}"/><polyline fill="none" stroke="#038876" stroke-width="2" points="${points('nav')}"/><path id="cross" stroke="#8097ab" stroke-dasharray="3 3"/></svg><div class="graphhint" hidden id="hint"></div>`
 wrap.onpointermove=e=>{const t=(e.clientX-wrap.getBoundingClientRect().left)*w/wrap.clientWidth,j=Math.max(0,Math.min(series.length-1,Math.round((t-48)/(w-64)*(series.length-1)))),s=series[j]
 $('cross').setAttribute('d',`M${x(j)} 10V232`);$('hint').hidden=false;$('hint').style.left=Math.min(w-155,Math.max(0,x(j)-68))+'px';$('hint').innerHTML=`${s.date}<br>策略　${s.nav.toFixed(4)}<br>基准　${s.bench.toFixed(4)}<br>回撤　${pct(s.draw)}<br>仓位　${pct(s.exposure)}`}
 wrap.onpointerleave=()=>{$('hint').hidden=true;$('cross').setAttribute('d','')}
}
window.onresize=()=>{if($('plot'))chart()}
const plot=()=>`<section>${bar('组合净值',btn('导出净值','curve'))}<div class="legend"><i style="background:#038876"></i>模拟组合<i style="background:#8b9ebd"></i>中证 800 价格指数<span>　${r.stats.start} 至 ${r.stats.end}</span></div><div class="chart" id="plot"></div></section>`
function metrics(){
 const s=r.stats
 return cards([['累计收益',col(s.total),'基准 '+pct(s.benchmark)],['年化收益',pct(s.cagr),'按 242 个交易日'],['最大回撤',col(s.dd),'按每日收盘净值'],['夏普比率',s.sharpe.toFixed(2),'无风险利率设为 0'],['年化波动',pct(s.vol),'观察 '+s.days+' 日']])
}
const compareTable=()=>table(['实验','年化收益','回撤','夏普','成本 / 元'],[[p.event?'含事件':'无事件',r.stats],[p.event?'无事件':'含事件',r.other],['关闭回撤保护',r.free]].map(([n,x])=>[n,col(x.cagr),pct(x.dd),x.sharpe.toFixed(2),num(x.fees)]))
function landing(){
 const z=info.model.metrics.all
 return `<section class="intro"><div><small>3.0 对照　/　独立模拟研究</small><h2>收盘研判与五日方向</h2><span>同样本命中率 ${pct(z.prev)} → ${pct(z.acc)}　·　2026 年单独比较落后于旧版</span></div><div class="row">${btn('收盘观察池','page',8,'primary')}${btn('AI 回测验证','page',9)}</div></section><h2>多因子组合 · 月度调仓</h2>`
}
function overview(){
 const s=r.stats,last=r.curve.at(-1)
 return landing()+metrics()+`<div class="grid">${plot()}<section>${bar('期末仓位',tag(last.n+' 只持仓'))}<div class="ring" style="background:conic-gradient(#099c87 0 ${pct(last.exposure)},#eaf0f4 0)"><div><b class="big">${pct(last.exposure)}</b><small>股票占比</small></div></div>${metric('期末权益','¥ '+num(p.capital*last.nav))}${metric('回撤保护',s.stops+' 次触发') }${metric('交易受阻',s.blocks+' 笔次')}</section></div>
 <div class="grid"><section>${bar('策略对照',btn('查看风险记录','page',4))}${sub('同一区间独立模拟，每次仅切换一个条件。') }${compareTable()}${sub('事件开关使年化收益变化 '+diff((s.cagr-r.other.cagr)*(p.event?1:-1))+'。事后标注仅供情景分析。')}</section>
 <section>${bar('研究设定',btn('调整','settings'))}${metric('价值 / 质量 / 低波 / 低换手',p.weights.join(' / '))}${metric('目标持股数',p.count+' 只') }${metric('目标股票仓位',p.invest+'%') }${metric('政策与新闻',p.event?'开启 · 区间重叠 '+r.eventsUsed+' 条':'已关闭') }${metric('调仓频率','每月首个交易日')}</section></div>
 ${note('按历史上市与退出日期选股。默认关闭事后标注的事件情景。 '+btn('查看方法','help'))}`+audit()
}
function picker(){
 return `<section>${bar('截面评分',input('at','信号日期',at,'date','max="'+info.last+'"')+btn('重新选股','pick','','primary')+btn('导出','rankCSV'))}
 ${sub('使用 '+rank.date+' 收盘及此前已公告的财务指标。行业限额 '+p.perSector+' 只，按综合分依次入选。市场事件调整总仓位，不直接加分。')}
 <div class="row"><input id="filt" placeholder="搜索股票、行业或代码"><label class="check"><input type="checkbox" id="chosen">仅看入选</label>${tag(rank.rows.filter(x=>x.reason==='入选').length+' 只入选 / '+rank.rows.length+' 只通过过滤') }${tag('事件 '+(p.event?'开启':'关闭'))}</div><div id="rankTable"></div></section>
 ${note('当日有效事件 · '+esc(rank.active.join('、')||'无')+(rank.omitted.length?'　过期代码 '+rank.omitted.join('、'):''))}
 <section>${bar('因子口径') }${sub('价值取近四季每股收益 / 股价和每股净资产 / 股价。质量取盈利能力与现金流。低波动按 120 日收益标准差，低换手按近 20 日平均换手率。只显示前 150 条匹配结果，可搜索或导出完整截面。')}</section>`
}
function filterRows(){
 const s=$('filt').value.trim()
 $('rankTable').innerHTML=table(['排名','名称','代码','行业','价值','质量','低波','低换手','事件','综合分','状态',''],rank.rows.flatMap((x,i)=>(!$('chosen').checked||x.reason==='入选')&&(x.name+x.code+x.sector).includes(s)?[[i+1,esc(x.name),x.code,esc(x.sector),...[x.v,x.q,x.l,x.t,x.event].map(n=>n.toFixed(1)),'<b>'+x.score.toFixed(2)+'</b>',x.reason==='入选'?tag(x.reason):esc(x.reason),btn('明细','details',i)]]:[]).slice(0,150))
}
function backtest(){
 const s=r.stats
 return metrics()+plot()+`<section>${bar('成交与受阻明细',btn('导出交易记录','transactions'))}${sub('资金 '+num(p.capital)+' 元 · 累计费用 '+num(s.fees)+' 元 · 双边累计成交额 / 交易前净值之和 '+s.turnover.toFixed(2)+' 倍 · 最新记录在前')}
 ${table(['交易日','代码','证券','方向','金额 / 元','估计费用','原因'],r.trades.slice().reverse().map(x=>[x.d,x.c,esc(x.name),x.side,num(x.amount),x.fee.toFixed(2),x.amount?x.why:tag(x.why,true)]))}</section>`
}
function risk(){
 const s=r.stats
 return cards([['最大回撤',pct(s.dd),'保护阈值 '+p.trigger+'%'],['保护触发',s.stops+' 次','降至目标的一半'],['冷静期',p.cool+' 天','按交易日计'],['卖出受阻',s.locked+' 次','下一交易日重试']])+`<div class="pair"><section>${bar('期末持仓',btn('修改限制','settings'))}${sub('单股目标上限 '+p.cap+'%，行业最多 '+p.perSector+' 只。价格波动和成交约束可能造成实际超限。')}
 ${r.holdings.sort((a,b)=>b.weight-a.weight).map(x=>`<div class="metric"><span>${esc(x.name)}　${esc(x.sector)}</span>${tag(pct(x.weight),x.weight>p.cap/100)}</div><div class="meter"><i style="width:${Math.min(100,x.weight*10000/p.cap)}%"></i></div>`).join('')||'全现金'}</section>
 <section>${bar('仓位规则记录') }${sub('按交易日收盘计算，保护触发后下一交易日生效。仓位为组合目标，实际成交见回测页。')}${table(['日期','原因','目标'],r.riskLog.slice().reverse().map(x=>[x.date,x.type,pct(x.level)]))}
 ${sub('缺报价沿用最近持仓估值，共 '+s.missing+' 股日。涨跌停判定为近似值，连续停牌可能使保护失效。')}</section></div><section>${bar('风险与事件对照') }${compareTable()}</section>`
}


function optimizer(){
 let a=`<section>${bar('按时间顺序搜索',btn('开始优化','opt','','primary'))}${sub('在原设置与四组因子权重、三档持股数之间搜索。前 60% 训练，随后 20% 取前五名做验证，末 20% 只评估验证优胜方案与原方案。至少 360 个交易日。')}
 ${note('评价分 = 夏普比率 + 0.5 × 年化收益 − 0.8 × 最大回撤幅度。反复观察测试段再调参会使它失去独立性。各阶段独立建仓。')}</section>`
 if(!opt)return a
 const {best,base,test,splits}=opt
 return a+`<section>${bar('最终测试 · '+splits[2].join(' 至 '),btn('将优胜参数填入设置','adopt'))}
 ${table(['参数','权重','只数','年化收益','最大回撤','夏普','年化波动'],[['原参数',p,base],['验证优胜',best,test]].map(([name,o,s])=>[name,o.weights.join(' / '),o.count,col(s.cagr),pct(s.dd),s.sharpe.toFixed(2),pct(s.vol)]))}
 ${note('优胜方案在测试段的年化收益差为 '+diff(test.cagr-base.cagr)+'。未自动覆盖原设置。',test.cagr<base.cagr)}</section>
 <section>${bar('候选排名',tag(opt.results.length+' 组模拟'))}${sub('训练 '+splits[0].join(' 至 ')+'　验证 '+splits[1].join(' 至 ')+'　按训练得分排列')}
 ${table(['价值 / 质量 / 低波 / 低换手','只数','训练年化','训练得分','验证年化','验证得分','结果'],opt.results.map(x=>[x.weights.join(' / '),x.count,pct(x.train.cagr),x.merit.toFixed(3),x.val?pct(x.val.cagr):'—',x.val?x.quality.toFixed(3):'—',x.count===best.count&&String(x.weights)===String(best.weights)?tag('验证优胜'):x.val?'入围':'—']))}</section>`
}
function events(){
 return `<section>${bar('事件情景库',btn('导入 JSON','import')+btn('导出','outEvents')+btn('新增事件','add','','primary'))}
 ${sub('事件开关 '+(p.event?'已开启':'已关闭')+' · 公开日之后的首个收盘才计入。行业和个股在调仓日改变评分，全市场事件按天调整仓位。方向是研究假设，历史回填存在事后偏差。')}
 ${table(['公开日','事件及来源','范围','强度','自然日','状态',''],info.events.map((e,i)=>[e.date,link(e)+'<br><small>'+esc(e.source)+(e.example?' · 事后示例':' · 本地审阅 '+esc(e.reviewed))+'</small>',esc(e.scope),e.score,e.days,e.enabled?tag('参加情景'):tag('观察',true),btn('事件表现','study',i)+' '+btn('编辑','edit',i)+' '+btn('移除','delete',i)]),1)}</section>
 <section>${bar('政策与财经资讯',btn('获取最新标题','feeds'))}
 ${sub('中国政府网 · 证监会 · 新浪财经。只保存公开标题和来源，关键词提示未做事实判断。打开原文核实后，点击研判加入情景。')}
 <div class="row"><input id="newsSearch" placeholder="按标题、代码搜索"><select id="channel"><option value="">全部来源</option><option>中国政府网</option><option>证监会</option><option>新浪财经</option></select><label class="check"><input id="hasHint" type="checkbox">仅看关键词命中</label></div><div id="inbox"></div></section>`
}
function showInbox(){
 const q=$('newsSearch').value.trim(),src=$('channel').value
 const matches=info.inbox.flatMap((e,i)=>(!src||src===e.source)&&e.title.includes(q)&&(!$('hasHint').checked||e.hint)?[[e.date,esc(e.source),link(e),e.hint?tag(e.hint>0?'支持类词':'风险类词',e.hint<0):'—',btn('研判','review',i)]]:[])
 $('inbox').innerHTML=sub(matches.length+' 条记录')+table(['公开日','来源','点击查看原文','提示',''],matches,2)
}
function eventEditor(e={}){
 editing=e
 const groups=[...new Set(info.stocks.map(s=>s.sector))].sort()
 const choices=[['全市场','全市场'],...groups.map(s=>[s,s]),...info.stocks.map(x=>[x.code,x.code+' '+x.name])]
 modal('政策与新闻研判',input('et','事件标题',e.title||'','text')+`<div class="fields">${input('ed','公开日期（北京时间）',e.date||info.today,'date')}${input('es','来源',e.source||'手动录入','text')}
 <label>影响范围<select id="scope">${choices.map(([c,s])=>`<option value="${esc(c)}" ${e.scope===c?'selected':''}>${esc(s)}</option>`).join('')}</select></label>
 <label>假设强度<select id="score">${[-2,-1,0,1,2].map(k=>`<option value="${k}" ${(e.score??0)===k?'selected':''}>${k}　${['强负面','负面','中性','正面','强正面'][k+2]}</option>`).join('')}</select></label>
 ${input('days','持续自然日（1–365）',e.days||20)}<label class="check"><input type="checkbox" id="enable" ${e.enabled?'checked':''}>加入历史情景计算</label></div>
 ${input('url','来源网址（可选）',e.url||'','url')}
 <label>可选 · 从本地政策文件提取线索（UTF-8 格式，仅在浏览器读取）<input type="file" id="doc" accept=".txt,.md"></label><div id="found"></div><label>摘要与判断依据<textarea id="reason" rows="3" maxlength="2000">${esc(e.note)}</textarea></label>
 ${note('全市场每单位约调整 5 个百分点，行业与个股每单位约调整 5 分，随时间衰减。今日采集的旧标题如按公开日回填，属于事后情景。')}
 ${btn('保存研判','saveEvent','','primary')}`)
}
function dataPage(){
 const exits=info.exits
 const x=info.summary
 return cards([['沪深北证券',num(x.loaded),'含北交所 '+x.bj+' 只'],['历史日线',num(x.bars),info.first+' 至 '+info.last],['财报',num(x.fin),'按公告日后可用'],['退出证券补录',num(x.patched),'沪深日线条数'],['资讯',num(info.inbox.length),'本地标题缓存']])+`<section>${bar('更新个股近期行情',btn('前往 AI 研判','page',7))}
 ${sub('用空格分隔 1–100 个库内代码。搜狐日线与腾讯收盘价用于 AI 研判。历史研究库单独保存，批量更新不会改写回测。')}
 <textarea id="codes" rows="2" style="width:100%">600519 000001 300750</textarea>
 <div class="row spread">${btn('采集所列代码','collect','','primary')}${btn('停止后续请求','stop')}${btn('用这些代码研究','usePool')}${btn('导出完整目录','catalog')}</div><div id="job">${progress()}</div></section>
 <section>${bar('退市、合并与转板名录',btn('导出名录','allExit'))}
 ${sub('共 '+exits.length+' 条退出记录，其中 '+exits.filter(e=>e.count).length+' 条有行情，'+exits.filter(e=>e.rekey).length+' 条列有承接代码。2019 年前收集 '+num(exits.reduce((n,e)=>n+e.early,0))+' 条，单独存档，仅供查阅。')}
 <div class="row"><input id="exitSearch" placeholder="按名称或代码搜索"><label class="check"><input type="checkbox" id="noPrice">仅缺日线</label></div><div id="exitTable"></div></section>
 <section>${bar('历史证券目录',tag('名录 '+x.master+' 条'))}
 <div class="row"><input id="dbFind" placeholder="代码、旧代码、名称或行业"><label class="check"><input type="checkbox" id="ended">仅看退出记录</label></div>
 <div id="directory"></div></section>
 ${note('退市行情补档仍有边界。2019 年起无区间日线的旧代码为 '+x.missing.join('、')+'，其中后三个为北交所转板旧码。另有 '+num(x.unknownST)+' 条风险警示状态未知，按普通证券模拟。行业和名称按静态映射显示。',true)}`
}
function directory(){
 const search=$('exitSearch').value.trim()
 $('exitTable').innerHTML=table(['代码','名称','退出','行情首日','末日','日线条数','承接',''],info.exits.filter(e=>(!$('noPrice').checked||!e.count)&&(e.code+e.name+e.rekey).includes(search)).map(e=>[e.code,esc(e.name),e.out,e.first||'—',e.last||'—',num(e.count),e.rekey||'—',e.count?btn('导出日线','exitBars',e.code):tag('无日线',true)]))

 const q=$('dbFind').value.trim(),xs=info.stocks.filter(x=>(!$('ended').checked||x.out)&&(x.code+x.old+x.name+x.sector+x.venue).includes(q))
 $('directory').innerHTML=sub('共 '+xs.length+' 条，展示前 100 条。历史名称、换码及暂停上市情况请核对交易所公告。')+table(['代码','名称','市场','行业','上市','退出','首日线','末日线','日线','财报'],xs.slice(0,100).map(x=>[x.code+(x.old?' / '+esc(x.old):''),esc(x.name),x.venue,esc(x.sector),x.listed,x.out||'—',x.start,x.end,x.n,x.reports]))
}
function audit(){
 const t=info.audit
 return `<section>${bar('幸存者偏差对照 · 固定复现实验',btn('AI 涨跌研判','page',7,'primary'))}
 ${sub('2021–2025 年默认参数。存续期与区间相交 '+t.coverage+' 只，其中 '+t.windowExits+' 只在区间内退出。共有 '+t.ever+' 只至少通过一次筛选，包括 '+t.exited+' 只后来退出的股票和 '+t.bj+' 只北交所股票。')}
 ${table(['股票池','年化收益','累计收益','最大回撤'],[['按当时存续状态',info.base],['事先删除区间退出证券（有偏）',t.biased]].map(([n,x])=>[n,pct(x.cagr),pct(x.total),pct(x.dd)]))}
 ${sub('事先删除使年化收益变化 '+diff(t.biased.cagr-info.base.cagr)+'。此表独立于当前参数。股票采用复权收益，基准不含分红，行业为静态分类。')}</section>`
}
function aiPage(){
 const m=info.model
 return `<section>${bar('3.0 连续模型 · 单股五日研判',btn('查看 4.1 全市场排序','page',10))}
 <div class="row">${input('ticker','证券代码',focusCode,'text','maxlength="6" inputmode="numeric"')}<button id="online" class="primary">同步行情并研判</button><button id="offline">用本地数据研判</button></div>
 ${sub('本页使用 3.0 连续模型（61 日行情、29 项特征、40 棵树）。4.1 首页使用 8 棵树的单日模型。分数未经概率校准，两个页面的筛选规则不同。')}
 <div class="fields"><label>相关新闻或公告<textarea rows="3" id="newstext" maxlength="12000" placeholder="粘贴截至研判日已公开的内容"></textarea></label><label>政策摘要<textarea rows="3" id="policytext" maxlength="12000" placeholder="粘贴条款，或在政策与新闻页导入文件并标注范围"></textarea></label></div>
 <details><summary>添加同花顺等行情截图或手工收盘数据</summary>
 <div class="fields"><label>已裁剪的日 K 线图（小于 8 MB）<input type="file" id="pic" accept="image/png,image/jpeg,image/webp"></label><label>上涨色<select id="up"><option value="red">红涨绿跌</option><option value="green">绿涨红跌</option></select></label></div>
 ${sub('仅估计右侧三分之一红绿像素占比，受图例、均线与主题影响。请裁去非 K 线区域，图片不用于读取价格或替代日线。')}
 <label class="check"><input type="checkbox" id="useBar">补录或更正末日（未除权的连续交易日，仅本次）</label>
 <div class="fields">${input('todayBar','日期',info.today,'date')}${input('barOpen','开盘价 / 元','')}${input('barClose','收盘价 / 元','')}${input('barMoney','成交额 / 万元','')}${input('barTurn','换手率 / %','')+input('barHigh','最高价','')+input('barLow','最低价','')+input('barVolume','成交量 / 股','')}</div></details></section>
 <div id="answer" class="stack"></div>
 <section>${bar('模型与交易验证',btn('收盘观察池','page',8)+btn('查看 AI 回测','page',9))}${sub('3.0 研究区间为次交易日开盘至第 5 个交易日收盘。主力资金、新闻、政策和图片用于风险判断，不改写排序分。')} </section>`
}
async function photo(){
 const f=$('pic').files[0]
 if(!f)return null
 if(f.size>=8388608||!['image/png','image/webp','image/jpeg'].includes(f.type))throw Error('请使用小于 8 MB 的 PNG、JPG 或 WebP')
 const bmp=await createImageBitmap(f,{resizeWidth:840,resizeHeight:450})
 const canvas=document.createElement('canvas');canvas.width=840;canvas.height=450
 const g=canvas.getContext('2d');g.drawImage(bmp,0,0,840,450);bmp.close()
 const a=g.getImageData(560,0,280,450).data
 let red=0,green=0
 for(let i=0;i<a.length;i+=4){
 if(a[i+3]<150)continue
 if(a[i]>115&&a[i]-Math.max(a[i+1],a[i+2])>45)red++
 if(a[i+1]>85&&a[i+1]-a[i]>38&&a[i+1]>a[i+2]-15)green++
 }
 if(red+green<100)throw Error('可辨认的红绿像素不足，请更换图表或移除图片')
 return ($('up').value==='red'?red:green)/(red+green)
}
function detailsChart(x){
 const a=x.chart,low=Math.min(...a.map(r=>r[4])),high=Math.max(...a.map(r=>r[3])),max=Math.max(...a.map(r=>r[5]))
 const y=p=>16+161*(high-p)/(high-low||1),last=a.at(-1)
 return `<svg viewBox="0 0 690 271" class="candles" role="img" aria-label="近 61 日 K 线与成交量">
 ${[0,.5,1].map(t=>`<path d="M0 ${16+t*161}h611" stroke="#dee6ef"/><text x="617" y="${20+t*161}">${(high-(high-low)*t).toFixed(2)}</text>`).join('')}
 ${a.map(([d,o,c,h,l,v],i)=>{
 const px=i*10+4,bull=c>=o,col=bull?'#db4d48':'#008d7a',vol=48*v/max
 return `<g><title>${d}　开 ${o.toFixed(2)}　高 ${h.toFixed(2)}　低 ${l.toFixed(2)}　收 ${c.toFixed(2)}　${num(v)} 股</title><path d="M${px} ${y(h)}V${y(l)}" stroke="${col}"/><rect x="${px-3.2}" y="${y(Math.max(o,c))}" width="6.4" height="${Math.max(1,Math.abs(y(c)-y(o)))}" fill="${bull?'white':col}" stroke="${col}"/><rect x="${px-3.5}" y="${240-vol}" width="7" height="${vol}" fill="${col}" opacity=".7"/></g>`
 }).join('')}
 <text x="0" y="263">${a[0][0]}</text><text x="610" y="263" text-anchor="end">${last[0]}</text><text x="617" y="217">成交量</text></svg>`
}
function aiResult(x){
 const t=x.chart.at(-1),f=x.finance
 return `<div class="pair"><section>${bar(esc(x.name)+' · '+x.code,tag(x.date))}
 ${sub('开 '+t[1].toFixed(2)+'　高 '+t[3].toFixed(2)+'　低 '+t[4].toFixed(2)+'　收 '+x.price.toFixed(2)+' 元')}
 ${detailsChart(x)}
 ${sub('未复权 K 线，悬停查看开高低收和成交股数。'+(x.checked?'已用第二行情源交叉核对。':x.manual?'手工录入。':'单源或待核对。'))}
 ${metric('成交量 / 量比（对 20 日均量）',num(t[5])+' 股 / '+x.volumeRatio.toFixed(2))}
 ${metric('成交额 / 换手率',(x.money/1e8).toFixed(2)+' 亿 / '+x.turn.toFixed(2)+'%')}</section>
 <section>${bar('3.0 连续模型',tag(x.raw))}<div class="big">${x.prob.toFixed(4)} <small>五日排序分</small></div>
 ${metric('2.0 逻辑回归参考分',x.baseline.toFixed(4))}
 ${sub('两种模型分数均未经概率校准，不能解读为上涨概率或直接比较高低。')}
 <h2>3.0 模拟判断　${esc(x.action)}</h2>
 ${sub(x.action.includes('模拟买入')?'模拟入场仅限下一交易日开盘 '+x.lo.toFixed(2)+'–'+x.hi.toFixed(2)+' 元，区间外放弃。单股模拟仓位上限 8%，第 5 个交易日收盘退出。':x.action.includes('模拟卖出')?'下一可交易日开盘模拟退出，不做空，停牌或跌停顺延。提前退出模拟见 AI 回测验证。':'没有新开仓指令。原模拟持仓按第 5 个交易日收盘退出，若无法卖出则顺延。')}
 ${note(x.flags.map(esc).join('<br>')||'仅供模拟。组合上限和入选情况见收盘观察池。',!!x.flags.length)}
 ${sub('3.0 模拟筛选线为 0.51 和 0.49。4.1 盘后计划请在首页查看。')}</section></div>
 <div class="pair"><section>${bar('资金与财报',tag(esc(x.sector)))}
 ${metric('主力净流入 / 成交额占比',x.flow?(x.flow.net/1e4).toFixed(1)+' 万元 / '+x.flow.ratio.toFixed(2)+'%':'当日不可用')}
 ${metric('近 5 个有记录日主力净额',x.flow?.net5==null?'—':(x.flow.net5/1e4).toFixed(1)+' 万元')}
 ${metric('20 日量价资金流',x.proxy.toFixed(3))}${sub('量价指标按收盘在日内区间的位置和成交额估算。主力净额来自东方财富，单独用于当天风险过滤。')}
 ${metric('财报截止日 / 公告日',(f.period||'—')+' / '+(f.notice||'—'))}
 ${metric('滚动每股收益 / 每股净资产',f.valid?f.eps.toFixed(2)+' / '+f.book.toFixed(2)+' 元':'未取得有效数据')}
 ${metric('滚动每股经营现金流',f.cf==null?'—':f.cf.toFixed(2)+' 元')}</section>
 <section>${bar('模型解释',tag('树路径分摊'))}
 ${table(['影响较大的指标','排序分贡献'],x.parts.slice(0,6).map(y=>[y.name,(y.impact>0?'+':'')+y.impact.toFixed(5)]))}
 ${sub('把每棵树的输出平分给两层路径特征，展示绝对值最大的六项。仅反映关联。')}</section></div>
 <section>${bar('新闻、政策与公告',tag('已标注事件 '+x.matched+' 条'))}
 ${sub('只用标题、已标注事件和用户输入核对风险词，行业与全市场政策按关键词关联。未命中不代表没有事件。'+(x.image==null?'':'截图上涨色占比 '+pct(x.image)+'。'))}
 ${x.evidence.map(y=>sub((y.score<0?'风险线索':'支持线索')+' · '+esc(y.title))).join('')||sub('未发现明确风险词或支持词。')}
 ${table(['日期','类型','原文'],[...x.hits.map(y=>[y.date,'新闻',link(y)]),...x.policy.map(y=>[y.date,'政策',link(y)]),...x.ann.slice(0,6).map(y=>[y.date,'公告',link(y)])],2)}
 </section>`
}
function validationPage(){
 const m=info.model,z=m.metrics.all,a=info.portfolio,g=a.gate,l=info.follow
 return cards([['3.0 方向准确率',pct(z.acc),'2.0 同样本 '+pct(z.prev)],['验证观察数',num(z.size),z.stocks+' 只 / '+z.dates+' 个信号日'],['模拟累计收益',col(g.total),'中证 800 '+pct(g.benchmark)],['最大回撤',col(g.dd),'平仓胜率 '+pct(g.win)]])+
 `<section>${bar('五日方向 · 同样本检验',tag('历史研究'))}
 ${sub('2019–2023 年训练 '+num(m.train)+' 条，2024 年选择树数和缩放。2025–2026 年每 5 个交易日抽样，旧日期复核每 10 日抽样。Brier 概率误差越小越好。')}
 ${table(['时期','样本','上涨率','2.0 命中','3.0 命中','2.0 Brier','3.0 Brier','固定概率误差'],[['2024 验证',2024],['2025',2025],['2026 至 12/10',2026],['两期合并','all'],['旧日期 · 2025','2025old'],['旧日期 · 2026','2026old']].map(([title,k])=>{const t=m.metrics[k];return [title,num(t.size),pct(t.rate),pct(t.prev),pct(t.acc),t.prevErr.toFixed(5),t.brier.toFixed(5),t.constant.toFixed(5)]}))}
 ${note('初版输出几乎全为不涨。检查测试期后改用 50% 中性起点，以上属于回顾性评估。2026 年 3.0 准确率低于 2.0。按信号日配对的平均差约 '+diff(z.mean)+'，粗略标准误 '+(z.se*100).toFixed(2)+' 个百分点。尚不能证明稳定有效。',true)}
 ${l?sub('补充核验 · 12 月 10 日和 17 日两期，观察池 '+l.n+' 个样本，2.0 命中 '+pct(l.old)+'，3.0 命中 '+pct(l.new)+'。天数少且选样有偏。'):''}</section>
 <section>${bar('独立模拟组合',tag(g.start+' 至 '+g.end))}
 ${table(['规则','2025 段','2026 段','累计收益','最大回撤','平仓笔数','胜率','费用 / 元'],[['2.0 排名','v2'],['3.0 排名','v3'],['3.0 ≥ 0.51','gate'],['单边 20 基点','stress'],['加提前退出','exit']].map(([n,k])=>{const x=a[k];return [n,col(x.first),col(x.second),col(x.total),pct(x.dd),x.closed,pct(x.win),num(x.fees)]}))}
 ${sub('以 100 万元独立模拟。每 5 个交易日选 10 只，每行业最多 2 只，每只上限 8%，次日开盘偏离超过 2% 不买，第 5 日收盘卖出。单边 7 基点，卖出另计 5 基点。基准不含分红。')}
 ${note('回测使用 K 线、成交量、量价资金流和财报。实际主力净额、新闻、政策、截图用于当日辅助判断，未纳入这组历史收益。提前退出对照在持仓期 3.0 排序分降至 0.49 及以下时于下一可交易日开盘卖出。策略参数页控制原多因子组合。')}</section>`
}
let scans=null,tape=null,focusCode='600519'
function watchPage(){
 return `<section>${bar('连续模型观察池 · 3.0 对照',btn('重新分析缓存','watch')+btn('导出研判','watchCSV')+btn('输入个股','page',7,'primary'))}
 ${sub('仅分析本地已同步多日日线的证券。点击代码打开详细研判。开盘价须在区间内才触发模拟买入，持有 5 个交易日。')}
 <div class="row"><input id="lookup" placeholder="代码、名称、行业"><select id="watchFilter"><option value="">所有信号</option><option value="模拟买入">模拟买入</option><option value="模拟卖出">模拟卖出</option><option value="观望">观望</option></select></div><div id="watchRows"></div></section>
 <section>${bar('全市场单日快照',btn('同步当日快照','quoteAll')+btn('导出快照','snapCSV'))}
 ${sub('东方财富收盘后批量查询，按主力净额排序。单日快照不能替代 61 日历史，未同步多日日线的股票可点击研判再在线更新。')}
 <div class="row"><input id="snapFind" placeholder="代码或股票名称"></div><div id="job">${progress()}</div><div id="snapRows"></div></section>`
}
function watchRows(){
 const q=val('lookup'),side=$('watchFilter').value||'',rs=scans.rows.filter(x=>(x.name+x.code+x.sector).includes(q)&&x.action.includes(side))
 $('watchRows').innerHTML=sub('缓存 '+scans.rows.length+' 只 · 已核对 '+scans.rows.filter(x=>x.checked&&x.date===info.today).length+' 只 · 分析失败 '+scans.failures.length+' 只 · 匹配 '+rs.length+' 只')+table(['代码','股票','收盘日','价格','3.0 排序分','主力占比','模拟判断','限制或区间'],rs.map(x=>[btn(x.code,'inspect',x.code),esc(x.name),x.date,x.price.toFixed(2),x.prob.toFixed(4),x.flow==null?'—':x.flow.toFixed(2)+'%',esc(x.action),x.action.includes('模拟买入')?x.lo+' – '+x.hi:esc(x.why||'—')]),7)
 const key=val('snapFind'),filtered=tape.rows.filter(x=>(x.code+x.name).includes(key)).sort((a,b)=>(b.net??-Infinity)-(a.net??-Infinity))
 $('snapRows').innerHTML=sub((tape.date||'尚未采集')+' · 当日可用 '+tape.rows.length+' / '+(tape.expected||'—')+' 只 · 匹配 '+filtered.length+' 只，显示前 100 条')+table(['代码','证券','收盘','涨幅','换手率','主力净额 / 万元','主力占比'],filtered.slice(0,100).map(x=>[btn(x.code,'inspect',x.code),esc(x.name),x.close.toFixed(2),col(x.change/100),x.turn+'%',x.net==null?'—':num(x.net/1e4),x.ratio==null?'—':x.ratio+'%']))
}


function bindAI(){
 for(const id of ['online','offline'])$(id).onclick=async()=>{
 const box=$('answer'),buttons=[$('online'),$('offline')]
 buttons.forEach(b=>b.disabled=true)
 box.innerHTML=note('正在检查行情并计算…')
 try{
 focusCode=val('ticker');const body={code:val('ticker'),online:id==='online',news:val('newstext'),policy:val('policytext')}
 if($('useBar').checked){
 const nums=['barOpen','barClose','barMoney','barTurn','barHigh','barLow','barVolume'].map(k=>val(k)===''?NaN:+val(k))
 if(!nums.every(Number.isFinite))throw Error('请完整填写当日数据')
 const [open,close,money,turn,high,low,volume]=nums
 body.manual={date:val('todayBar'),open,close,money,turn,high,low,volume}
 }
 body.image=await photo()
 box.innerHTML=aiResult(await api('ai',body))
 }catch(e){box.innerHTML=note(esc(e.message),true)}
 finally{buttons.forEach(b=>b.disabled=false)}
 }
}

function progress(){
 const j=info.job
 return j.total?`<progress max="${j.total}" value="${j.done}"></progress>${sub((j.busy?'采集中':'任务结束')+' '+j.done+'/'+j.total+'　'+esc(j.current)+(j.updated?' · 成功 '+j.updated+' 只':''))}${j.error||j.failures.length?note(esc([j.error,...j.failures].filter(Boolean).join(' / ')),true):''}`:''
}
function settings(o=p){
 const specs=[['start','回测开始','date'],['end','回测结束','date'],['capital','初始本金（元）'],['count','持股数（2–100）'],['invest','基础股票仓位 %'],['cap','单股目标上限 %'],['perSector','同行业最多持股数'],['liquid','20 日日均成交下限（百万元）'],['trigger','回撤触发 %（100 关闭）'],['cool','降仓持续交易日'],['cost','单边费率和滑点（基点，另算卖出印花税）']]
 modal('策略参数',`<div class="fields">${specs.map(([k,label,t])=>input(k,label,o[k],t)).join('')}<label class="check"><input id="event" type="checkbox" ${o.event?'checked':''}>纳入已启用的政策与新闻</label></div>
 <h3>因子权重 · 按合计自动归一化</h3><div class="fields">${['价值','质量','低波动','低换手'].map((s,i)=>input('w'+i,s,o.weights[i])).join('')}</div>
 <label>研究代码（留空使用全部本地股票）<textarea id="universe" rows="2">${o.codes.join(' ')}</textarea></label>
 <div class="row">${btn('保存并运行','save','','primary') }${btn('填入初始值','reset') }</div>`)
 $('dialog').scrollTop=0
}
function help(){modal('方法与数据说明',`<div class="instructions">
 <p><b>范围</b>　按上市和退出日期动态选股，退出前保留记录。风险警示依据历史字段，缺失时按普通证券处理。静态行业、公告修订、停牌和不完整档案仍可能导致偏差。退出时持仓按零回收。</p>
 <p><b>打分</b>　截面百分位按并列均分。价值为 70% EP 加 30% BP。质量为 70% 近四季 EPS / 每股净资产，加 30% 每股经营现金流 / EPS；金融及缺失现金流时仅用前项。每股指标由累计值近似拼接，股本变化可能影响可比性。低波与低换手分别反向排名 120 日波动和 20 日换手。</p>
 <p><b>执行</b>　月初首个交易日开盘使用上一交易日收盘分数；公告日当天财报与新闻不用。等权受持股数、单股目标上限与行业名额限制，不足部分留现金。后复权估值、原始价折算交易手数，科创板按 200 股步长保守简化，其余 100 股。单次成交上限为过去 20 个有效日平均成交额的 1%。</p>
 <p><b>摩擦</b>　单边成本包含估计佣金与滑点，另加卖出印花税，2023-08-28 前按千分之一，此后减半。不模拟最低佣金、红利税、退市清算或逐笔盘口。按后复权开盘涨幅近似板块涨跌停，买不到跳过，卖不出重试。基准按中证 800 价格指数开盘起算，现金与无风险利率均为 0。</p>
 <p><b>风险</b>　从阶段峰值回撤达到阈值后，次日将目标减半，冷静期末重设风控峰值，绩效最大回撤保持全期口径。仓位随价格漂移，风控不能保证止损价。</p>
 <p><b>事件</b>　仅已启用的假设生效。公开次日至有效期末线性衰减。市场影响合计四舍五入到整数并限制在 ±2，调整仓位最多 10 个百分点。个股和行业最多加减 10 分。标题只作线索，事后标注不可视为实时预测。</p>
 <p><b>来源</b>　沪深历史数据集 ashare-market-base、搜狐、腾讯、东方财富、中证 800 价格指数、中国政府网、证监会、新浪财经。五条示例可在政策页打开原文。数据仅供本地研究。</p></div>`)}


function download(name,body){
 const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([body],{type:'application/octet-stream'}));a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000)
}
function csv(name,rows){
 if(!rows.length)throw Error('没有可导出的数据')
 const keys=Object.keys(rows[0])
 const cell=v=>'"'+(typeof v==='string'&&/^[=+@\-\t\r]/.test(v)?"'":'')+String(v??'').replaceAll('"','""')+'"'
 download(name+'.csv','\ufeff'+[keys,...rows.map(x=>keys.map(k=>x[k]))].map(row=>row.map(cell).join(',')).join('\r\n'))
}
const codes=v=>[...new Set(v.trim().split(/[,\s，;；]+/).filter(Boolean))]
async function poll(){
 clearTimeout(jobTimer)
 try{
 info.job=await api('job')
 if($('job'))$('job').innerHTML=progress()
 title()
 if(info.job.busy){jobTimer=setTimeout(poll,1400);return}
 info=await api('info');at=info.last;opt=rank=r=null
 flash(info.job.error||'采集结束，详见数据中心')
 if(page===6||page===8)await load()
 else $('notice').innerHTML=note('近期行情更新结束，可在 AI 涨跌研判页查看。')
 }catch(e){error(e)}
}
async function saveParams(o){
 const missing=o.codes.filter(c=>!info.stocks.some(x=>x.code===c))
 if(missing.length)throw Error('研究库未收录，请核对代码 '+missing.join(' '))
 if(o.end>info.last)throw Error('结束日超过最新行情 '+info.last)
 const trial=await api('run',{p:o})
 p=await api('save',o);r=trial;rank=opt=null;page=0;$('dialog').close();await load();flash('策略参数已保存')
}
const val=k=>$(k).value.trim()
async function action(key,i){
 switch(key){
 case 'read4':return read4(i)
 case 'daily':if(!confirm('将同步收盘行情、新闻和财报，并对新资料调用 DeepSeek，可能产生 API 费用。只想看已生成结果时请点取消并重新读取。继续吗？'))return;last4=(await api('night')).previous;flash('盘后更新已提交');return poll4()
 case 'labcsv':return csv('4.1参数对照',info.v4.lab.output)
 case 'all4':return csv('4.1收盘排序-'+plan4.stats.date,plan4.rows.map(x=>({代码:x.code,名称:x.name,行业:x.sector,收盘:x.price,信号日:x.date,适用日:plan4.stats.session,发布状态:plan4.why||plan4.stats.state,排序分:x.prob.toFixed(4),并列名次:x.rank,同分数:x.ties,百分位:x.percentile.toFixed(2),主力净额:x.net,状态:x.action,复核名单:x.shortlisted?'是':'否',原因:x.reason})))
 case 'watch':return load()
 case 'quoteAll':info.job=await api('quoteAll');return poll()
 case 'watchCSV':return csv('3.0连续模型观察池',scans.rows.map(({prob,...r})=>({...r,'3.0未校准排序分':prob.toFixed(4)})))
 case 'snapCSV':return csv('市场单日快照',tape.rows)
 case 'inspect':focusCode=i;page=7;await load();if(scans.rows.some(x=>x.code===i))await $('offline').onclick();window.scrollTo(0,0);return
 case 'page':page=+i;window.scrollTo(0,0);return load()
 case 'close':return $('dialog').close()
 case 'help':return help()
 case 'settings':return settings()
 case 'reset':return settings(await api('reset'))
 case 'run':page=2;return load(true)
 case 'save':{
 const o={start:val('start'),end:val('end'),weights:[0,1,2,3].map(i=>+val('w'+i)),event:$('event').checked,codes:codes(val('universe'))}
 for(const k of ['capital','count','perSector','cap','invest','trigger','cool','liquid','cost'])o[k]=+val(k)
 return saveParams(o)}
 case 'pick':at=val('at');rank=null;return load()
 case 'details':{
 const x=rank.rows[i];modal(esc(x.name)+' · '+x.code,`<div>${metric('收盘价',x.price.toFixed(2))}${metric('盈利收益率',pct(x.ep))}${metric('账面市值比',x.bp.toFixed(3))}${metric('每股收益 / 每股净资产',pct(x.roe))}${metric('经营现金流 / 收益',x.cf==null?'未使用':x.cf.toFixed(2))}${metric('120 日年化波动',pct(x.risk))}${metric('20 日均换手',x.turn.toFixed(2)+'%') }${metric('日均成交额',num(x.money)+' 元') }${metric('财报截止日',x.period)}${metric('公告日',x.notice)}${metric('事件加分',x.event.toFixed(2))}</div>`);return}
 case 'opt':opt=await api('optimize',{p});return load()
 case 'adopt':return settings({...p,count:opt.best.count,weights:opt.best.weights})
 case 'curve':return csv('组合净值',r.curve)
 case 'transactions':return csv('交易明细',r.trades)
 case 'rankCSV':return csv('截面评分-'+rank.date,rank.rows)
 case 'exitBars':return csv('退出行情-'+i,await api('exit',{code:i}))
 case 'allExit':return csv('退出名录',info.exits)
 case 'catalog':return csv('行情目录',info.stocks)
 case 'outEvents':return download('事件库.json',JSON.stringify(info.events,null,2))
 case 'import':return modal('批量导入情景',`<input type="file" id="file" accept=".json">${sub('使用导出 JSON 的数组格式，必填 date、scope、title、score、days、enabled。每次最多 500 条，重复或格式错误则整批取消。') }${btn('确认导入','doImport','','primary')}`)
 case 'doImport':{
 const f=$('file').files[0];if(!f||f.size>1800000)throw Error('请选择不超过 1.8 MB 的 JSON 文件')
 info.events=await api('events-file',{rows:JSON.parse(await f.text())});$('dialog').close();return load(true)}
 case 'study':{
 const a=await api('study',{id:info.events[i].id})
 modal('公开后的价格变化',bar(esc(info.events[i].title))+sub('从公开日之后首个交易日的开盘起算。范围为 '+esc(info.events[i].scope)+' 内有首尾报价的本地股票，按等权估计。')+table(['天数','截止日','股票数','等权变化','基准','差值'],a.map(x=>[x.n,x.last,x.size,x.change===null?'—':col(x.change),pct(x.benchmark),x.change===null?'—':diff(x.change-x.benchmark)]))+note('仅用于事后观察，不参与信号和参数搜索。未控制其他同期事件，不能解释为政策造成的收益。'))
 return}
 case 'add':return eventEditor()
 case 'edit':return eventEditor(info.events[i])
 case 'review':return eventEditor(info.inbox[i])
 case 'delete':if(confirm('从本地移除此条事件？')){info.events=await api('remove',{id:info.events[i].id});return load(true)}return
 case 'saveEvent':info.events=await api('event',{id:editing.id,title:val('et'),date:val('ed'),source:val('es'),scope:val('scope'),score:+val('score'),days:+val('days'),url:val('url'),note:val('reason'),enabled:$('enable').checked});$('dialog').close();return load(true)
 case 'feeds':{
 const res=await api('feeds');info=await api('info');await load();$('notice').innerHTML=note('本次读取 '+res.received+' 条，去重缓存 '+res.total+' 条。'+esc(res.errors.join(' / ')),!!res.errors.length);return}
 case 'usePool':return settings({...p,codes:codes(val('codes'))})
 case 'collect':info.job=await api('collect',{codes:codes(val('codes'))});return poll()
 case 'stop':await api('stop');flash('将在当前请求完成后停止');return
 }
}
document.addEventListener('input',e=>{
 if(['find4','filter4'].includes(e.target.id))filter4()
 if(['snapFind','watchFilter','lookup'].includes(e.target.id))watchRows()
 if(['dbFind','ended','exitSearch','noPrice'].includes(e.target.id))directory()
 if(['filt','chosen'].includes(e.target.id))filterRows()
 if(['newsSearch','channel','hasHint'].includes(e.target.id))showInbox()
})
document.addEventListener('click',async e=>{
 const b=e.target.closest('button[data-do]');if(!b)return
 b.disabled=true;if($('err'))$('err').textContent=''
 try{await action(b.dataset.do,b.dataset.i)}catch(e){error(e)}finally{b.disabled=false}
})
let plan4=null,side4='',last4=''
const money4=v=>Number.isFinite(v)?(v/1e4).toFixed(1)+' 万':'—'
const sideTag=x=>tag(x.action,x.action.includes('退出'))
const trade4=x=>x.action==='模拟买入'?x.buyLow.toFixed(2)+' – '+x.buyHigh.toFixed(2):x.action.includes('退出')?'卖出限价 '+x.exit.toFixed(2):'—'
function desk(){
 if(!plan4?.stats)return note('尚无收盘记录。'+esc(plan4?.progress?.error),true)+btn('运行盘后更新','daily')
 const z=plan4.stats,paused=plan4.blocked,pr=plan4.progress
 const track=plan4.tracking
 const p=paused?[]:plan4.rows.filter(x=>['模拟买入','持仓风险提醒'].includes(x.action))
 const brief=x=>`<div class="pick4"><div class="row">${btn(esc(x.name)+'　'+x.code,'read4',x.code)}${sideTag(x)}</div><strong>${x.action==='模拟买入'?trade4(x)+' 元':'仅供已有仓位研究'}</strong>${sub('排序分 '+x.prob.toFixed(4)+'　同分 '+x.ties+' 只')}<p>${esc(x.review?.ai?.reason||x.reason)}</p></div>`
 const date=s=>s?new Date(s).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}):'尚未发布'
 return `<section class="intro"><div><small>LANQUANT 4.1　 /　${z.date} 收盘</small><h2>${paused?'历史排序回放':z.session+'　次日模拟计划'}</h2><span>${esc(plan4.why||z.state)}　·　候选复核 ${z.ai} / ${z.focus}</span></div><div class="row">${btn('重新读取','page',10)}${btn('盘后更新','daily','','primary')}</div></section>
 <div class="note">前瞻记录　${track?.count||0} / 60 个交易日　·　已到期 ${track?.evaluated?.length||0} 期　·　${esc(track?.stage||"等待首个收盘")}　${esc(track?.date||"")}</div>
 <div id="job4">${sub('上次成功发布 '+date(plan4.lastSuccess)+'　'+esc(pr?.stage||'')+'　'+esc(pr?.error||''))}</div>
 ${cards([['排序覆盖',num(z.covered),z.expected+' 只在库在市证券'],['真实资金流',num(z.flow),'东方财富主力净额'],['连续模型参考',num(z.deep),'需连续行情'],['模拟买入 / 风险提醒',paused?'—':z.buys+' / '+z.sells,paused?'暂停信号':'不连接交易账户']])}
 ${paused?note('本页仅展示历史截面和复核候选。没有有效新计划，不能据此判断应当空仓。',true):note('仅限 '+z.session+' 模拟。开盘超出区间、除权或停牌时取消。0.49 仅作持仓风险提醒，未纳入到期退出回测。')}
 ${paused?'':'<div class="pair"><section>'+bar('模拟买入')+(p.filter(x=>x.action==='模拟买入').map(brief).join('')||'已完成筛选，无买入信号')+'</section><section>'+bar('持仓风险提醒')+(p.filter(x=>x.action==='持仓风险提醒').reverse().map(brief).join('')||'暂无提醒')+'</section></div>'}
 <section>${bar('全市场排序',btn('导出全部','all4')+btn('参数与回测','page',9))}${sub('4.1 单日模型（16 项特征、8 棵树）。五日排序分未经概率校准。同分先按成交额降序，再按换手率、收盘价升序。此规则用于研究，尚无稳定增益证据。')}
 <div class="row"><input id="find4" placeholder="代码、股票或行业"><select id="filter4"><option value="">全部状态</option><option>已入复核名单</option><option>待核买入</option><option>待核卖出</option><option>模拟买入</option><option>持仓风险提醒</option><option>风控观察</option><option>观望</option></select></div><div id="list4"></div></section>
 ${note('历史验证不含真实资金流、资讯复核及每日展示上限。'+(z.id?'批次 '+esc(z.id):'当前为本地回放。'))}`
}
function filter4(){
 if(!$('list4'))return
 const q=val('find4'),k=$('filter4').value
 const list=plan4.rows.filter(r=>(!k||r.action===k||r.priority===k||k==='已入复核名单'&&r.shortlisted)&&(r.name+r.code+r.sector).includes(q))
 $('list4').innerHTML=sub('匹配 '+list.length+' 条，展示前 120 条。点击代码查看筛选依据。')+table(['证券','名称','行业','排序分','百分位','同分数','主力净额','复核','状态'],list.slice(0,120).map(x=>[btn(x.code,'read4',x.code),esc(x.name),esc(x.sector),x.prob.toFixed(4),x.percentile.toFixed(1),x.ties,money4(x.net),x.shortlisted?'入选':'—',sideTag(x)]))
}

function read4(c){
 const x=plan4.rows.find(r=>r.code===c)
 if(!x)return
 const a=x.review?.ai
 const text=x.action==='模拟买入'?'开盘区间 '+trade4(x)+' 元。止盈观察 '+x.take.toFixed(2)+' 元，止损观察 '+x.stop.toFixed(2)+' 元。':x.action==='持仓风险提醒'?'仅限持仓研究，未验证提前退出收益。':'无当前交易指令。'
 modal(esc(x.name)+'　'+x.code,`${bar(x.action,tag(plan4.stats.session))}${note(text)}${sub(esc(x.reason))}
 ${metric('排序分 / 并列名次 / 同分数',x.prob.toFixed(4)+' / '+x.rank+' / '+x.ties)}
 ${metric('开盘 / 最高 / 最低 / 收盘',[x.open,x.high,x.low,x.price].map(v=>v.toFixed(2)).join(' / '))}
 ${metric('成交额 / 换手率',money4(x.money)+' / '+x.turn.toFixed(2)+'%')}
 ${metric('真实主力净额 / 占成交额',money4(x.net)+' / '+(x.ratio==null?'—':x.ratio.toFixed(2)+'%'))}
 ${metric('连续模型参考',x.aux==null?'连续行情不足或不符合旧模型条件':x.aux.toFixed(4))}
 ${metric('财报公告日',x.finance.notice||'未取得')}
 ${sub('影响特征 · '+x.parts.filter(r=>r.impact!==0).map(r=>esc(r.name)+(r.impact>0?' ↑':' ↓')).join('　'))}
 ${a?bar('DeepSeek 证据解读',tag(a.direction))+sub(esc(a.reason))+note('反向风险 · '+esc(a.risk),true)+table(['日期','模型引用的公开资料'],a.evidence.map(r=>[r.date,link(r)]),1):sub('未进行大模型复核，当前结论只有本地模型与规则。')}
 ${sub('止盈止损观察价相对信号收盘上下 4%，为情景提醒，不保证成交。')}`)
}
function lab41(){
 const {lab,walk,grid,fixed,matched}=info.v4
 if(!lab||!walk||!grid||!fixed)return note('请先完成 4.1 本地研究计算。')
 const q=lab.distribution
 const metricRows=arr=>arr.map(x=>[x.year||'两年',x.t,num(x.size),pct(x.accuracy),pct(x.majority),x.auc.toFixed(4),x.daily.toFixed(4),x.brier.toFixed(6),x.hit==null?'—':pct(x.hit)])
 const head=['年度','树数','样本','命中率','多数类','AUC','日均 AUC','Brier','高分组上涨']
 return `<section class="intro"><div><small>LANQUANT 4.1　/　2025.01.09 – 2026.12.10</small><h2>模型与交易规则对照</h2><span>92 个信号日　·　两档成本　·　历史诊断，未通过前瞻验收</span></div>${btn('导出参数对照','labcsv')}</section>
 <section>${bar('同分排序有多敏感',tag('200 次打乱'))}
 ${cards([['名单重合率',pct(lab.updatedOverlap),'成交额序与原代码序'],['2026 段中位数',col(q.second[2]),'随机排列同分股票'],['原规则百分位',(lab.share*100).toFixed(0),'2026 段，越高越靠前'],['累计收益中位数',col(q.total[2]),'同一历史区间']])}
 ${table(['指标','P5','P25','P50','P75','P95'],[['累计收益','total'],['2026 段','second'],['最大回撤','dd'],['重合率','overlap']].map(([l,k])=>[l,...q[k].map(pct)]))}
 ${sub('同分顺序会改变盈亏。以上百分位描述同一段历史的敏感性，不能预测未来收益。')}</section>
 <section>${bar('同规则比较树数',tag('2024 用于选参'))}${table(head,metricRows(fixed.filter(x=>x.t===8)))}
 <details><summary>展开 20 / 40 棵分年指标</summary>${table(head,metricRows(fixed.filter(x=>x.t!==8)))}</details>
 ${sub('多数类按事后占比计算。高分组为过滤前分数至少 0.51 的样本。AUC 衡量排序能力，日均值对信号日等权。')}</section>
 <section>${bar('逐年滚动验证',tag('5 日隔离'))}
 ${sub('用测试年前一年选参，更早年份训练。按验证期逐日平均 AUC 选择。只比较树数的结果如下。')}
 ${table(head,metricRows(walk.map(r=>({...r.stats,year:r.year,t:r.selected.t}))))}
 ${bar('扩展参数试验')}${table(['测试年','训练截止','验证截止','树数','最小叶','L2','分箱','日均 AUC','命中率'],grid.map(r=>[r.year,r.trainEnd,r.valEnd,r.selected.t,r.selected.minLeaf,r.selected.lambda,r.selected.bins,r.stats.daily.toFixed(4),pct(r.stats.accuracy)]))}
 ${note('2024—2026 年已经用于研究。新模型仅参与对照，暂时保留 8 棵模型。',true)}</section>
 <section>${bar('同行业等金额对照',tag('200 次随机配对'))}
 ${table(['年度','实际买入','配对中位数','差值 P5','差值 P50','差值 P95'],Object.entries(matched||{}).map(([year,v])=>[year,v.total,v.count[1],...v.diff.map(diff)]))}
 ${sub('对照 4.1 成交额排序。按同日、行业和相近成交额，使用相同投入金额比较五日毛收益。未配对或未按时退出者剔除。分位数仅反映对照抽样差异，不是净值或置信区间。')}</section>
 <section>${bar('组合与换手',tag('单边成本另加卖出 5bp'))}
 ${sub('续持与全换在同一个次日开盘比较，避免使用收盘后获知的排名在该收盘成交。单股上限按建仓时计算。')}
 ${table(['规则','基点','累计','2025','2026 段','回撤','平均仓位','费用 / 万','续持次数'],lab.output.filter(x=>!x.name.includes('=')).map(x=>[esc(x.name),x.bp,col(x.total),col(x.first),col(x.second),pct(x.dd),pct(x.exposure),(x.fees/1e4).toFixed(2),x.retained]))}
 <details><summary>过滤门槛及持仓参数敏感性</summary>${table(['变更项','基点','累计','2026 段','回撤','平仓','平均仓位'],lab.output.filter(x=>x.name.includes('=')).map(x=>[esc(x.name),x.bp,col(x.total),col(x.second),pct(x.dd),x.closed,pct(x.exposure)]))}</details></section>`
}


function verification4(){
 const a=info.v4,m=a.model.metrics,t=a.trades,f=a.flow
 return `<section>${bar('4.0　全市场覆盖与复核',tag('5 日方向'))}
 ${table(['范围','样本','方向准确率','Brier 误差'],m.map(x=>[x.year||'合计',num(x.all.size),pct(x.all.acc),x.all.brier.toFixed(5)]))}
 ${sub('单日模型采用收盘价量、涨跌、K 线和已公告财报，训练 '+num(a.model.train)+' 条。原 61 日模型仅作参考。相同样本对比，3.0 为 '+pct(m[2].paired.prev)+'，两模型平均为 '+pct(m[2].paired.acc)+'。')}
 ${table(['策略','累计收益','2026 段','最大回撤','成交胜率'],[['4.0 单日规则',t.gate],['成本压力',t.stress]].map(([title,z])=>[title,col(z.total),col(z.second),pct(z.dd),pct(z.win)]))}
 ${note('真实资金流试验覆盖 '+f.stocks+' 只，测试 '+f.test+' 条。原始 '+pct(f.base.acc)+'，加入资金修正后 '+pct(f.adjusted.acc)+'。该调整未启用。实际净流入、新闻与政策影响候选名单，未回填历史。',true)}
 ${sub('以下保留 3.0 实验作为对照，不能视作 4.0 推荐组合的收益。')}</section>`
}
async function poll4(){
 if(page!==10)return
 const st=await api('progress4')
 if($('job4'))$('job4').innerHTML=note(esc(st?.stage||'等待运行')+' '+esc(st?.error||''))
 if(!st.running||st?.time!==last4&&['已发布','未发布','非交易日或尚未收盘'].includes(st?.stage)){await load();return}
 if(page===10)setTimeout(()=>poll4().catch(error),6000)
}

setInterval(()=>{if(page===10&&plan4?.stats&&!plan4.blocked){const t=new Date(Date.now()+28800000).toISOString();if(t>=plan4.stats.session+'T15:00:00')load().catch(error)}},30000)
async function main(){info=await api('info');p=info.params;at=info.last;await load();if(info.job.busy)poll()}
main().catch(e=>{$('view').innerHTML=note('无法载入当前研究，请检查策略参数或数据目录。',true);error(e)})



document.addEventListener('change',async e=>{
 if(e.target.id!=='doc')return
 try{
 const f=e.target.files[0];if(!f)return
 if(f.size>2000000)throw Error('文件超过 2 MB，请截取相关章节')
 const text=new TextDecoder('utf-8',{fatal:true}).decode(await f.arrayBuffer())
 const lines=text.split(/[。；\n]/).map(t=>t.trim()).filter(Boolean)
 const keys=/提高|限制|取消|暂停|鼓励|支持|补贴|减免|免征|降准|降息|处罚|加征|风险|下调|上调|监管|增持|回购|减持|禁止|扩大|严禁/
 const evidence=lines.filter(l=>keys.test(l)).slice(0,5).map(l=>l.slice(0,140))
 const terms=[['汽车','乘用车'],['新能源车','乘用车'],['家电','白色家电'],['化工','化学制品'],['光伏','光伏设备'],['银行','银行Ⅱ'],['保险','保险Ⅱ'],['证券','证券Ⅱ'],['煤炭','煤炭开采'],['电网','电网设备'],['半导体','半导体'],['医药','化学制药'],['航空','航空机场']]
 const scopes=[...new Set([...terms.filter(([w])=>text.includes(w)).map(x=>x[1]),...info.stocks.filter(s=>text.includes(s.code)||text.includes(s.name)).map(s=>s.name)])]
 if(!val('et'))$('et').value=f.name.replace(/\.(txt|md)$/i,'').slice(0,100)
 $('found').innerHTML=note('可能相关 · '+esc(scopes.join('、')||'无明确行业')+'<br>'+esc(evidence.join('。')||'未发现关键句')+'<br>请核定原始公开日、来源、作用方向和范围。未自动改动强度。')
 }catch(e){error(e)}
})


