"use strict";
const number = (v, digits = 2) => typeof v === "number" && Number.isFinite(v) ? v.toLocaleString("zh-CN", {maximumFractionDigits: digits}) : "—";
const percent = v => typeof v === "number" && Number.isFinite(v) ? number(v * 100, 2) + "%" : "—";
const finite = v => typeof v === "number" && Number.isFinite(v);
const iso = d => d.toISOString().slice(0, 10);
const utc = d => new Date(d + "T00:00:00Z");
function rangeFor(preset, end, dates) {
  const d = utc(end);
  if (preset === "all") return [dates[0] || end, end];
  if (preset === "5d") return [dates.filter(x => x <= end).slice(-5)[0] || end, end];
  if (preset === "1w") d.setUTCDate(d.getUTCDate() - 6);
  else {
    const day = d.getUTCDate();
    d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - parseInt(preset, 10));
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(day, last));
  }
  return [iso(d), end];
}
function directionStats(rows) {
  let receive = 0, pay = 0, unknown = 0, streak = 0, last = null;
  for (const r of rows) {
    const sign = r.long_cashflow_sign;
    if (sign === 1) receive++; else if (sign === -1) pay++; else unknown++;
    streak = sign === 1 || sign === -1 ? (sign === last ? streak + 1 : 1) : 0;
    last = sign === 1 || sign === -1 ? sign : null;
  }
  return {receive, pay, unknown, streak, last, valid: receive + pay};
}
function nearestRow(rows, timestamp) {
  if (!rows.length) return -1;
  let low=0,high=rows.length-1;
  while(low<high) { const middle=Math.floor((low+high)/2); if(utc(rows[middle].date).getTime()<timestamp) low=middle+1; else high=middle; }
  if(low>0 && timestamp-utc(rows[low-1].date).getTime()<=utc(rows[low].date).getTime()-timestamp) low--;
  return low;
}
function timelineGeometry(first, last, availableWidth=900) {
  const days=Math.round((utc(last)-utc(first))/86400000)+1;
  const width=Math.max(availableWidth,(days-1)*10+64);
  return {days,width,cellWidth:8,x:date=>days===1?width/2:32+(utc(date)-utc(first))/86400000/(days-1)*(width-64)};
}
function validate(p) {
  if (!p || p.schema_version !== 1 || !p.metadata || !p.series || !["daily_market", "deferred_delivery", "weekly_delivery_inventory", "gold_lease_rates"].every(k => Array.isArray(p.series[k]))) throw Error("国内数据格式不兼容");
  if (p.series.monthly_withdrawals !== undefined && !Array.isArray(p.series.monthly_withdrawals)) throw Error("月度出库数据格式不兼容");
  return p;
}
function monthlyRows(rows, metal, first, last) {
  return rows.filter(r=>r.metal===metal && r.period_start<=last && r.period_end>=first).map(r=>({...r,date:r.period_date})).sort((a,b)=>a.period_month.localeCompare(b.period_month));
}
if (typeof document !== "undefined") {
  const $ = id => document.getElementById(id);
  const NS = "http://www.w3.org/2000/svg";
  const colors = ["#b89247", "#8aabb8", "#5c8779"];
  const configs = {
    market: {title:"行情走势", series:"daily_market", date:"trade_date", key:"contract", label:"合约", choices:["Au(T+D)","mAu(T+D)","Au99.99","Ag(T+D)","Ag99.99"], note:"收盘价、成交量与持仓分别观察；图表空缺保留为缺失。"},
    deferred: {title:"递延费与支付方向", series:"deferred_delivery", date:"trade_date", key:"contract", label:"合约", choices:["Au(T+D)","mAu(T+D)","Ag(T+D)"], note:"以多头视角观察：绿色为多头收取，红色为多头支付。方向和天数不代表费率或收益。"},
    weekly: {title:"交割与库存", series:"weekly_delivery_inventory", date:"period_date", key:"metal", label:"品种", choices:["gold","silver"], note:"周度交割、库存与月度出库分别观察，不跨频率合计；当前来源不含黄金库存。"},
    lease: {title:"黄金拆借参考费率", series:"gold_lease_rates", date:"period_date", key:"tenor", label:"期限", choices:["6M","1Y"], note:"场内黄金同业拆借参考费率，与递延补偿费分开观察。"}
  };
  const labels = {gold:"黄金", silver:"白银", "6M":"6个月", "1Y":"1年"};
  let payload, active = "market", preset = "3m", selected = {}, start, end, loading = false;
  function el(tag, text, cls) { const n = document.createElement(tag); if (text != null) n.textContent = text; if (cls) n.className = cls; return n; }
  function svgEl(tag, attrs = {}, text) { const n = document.createElementNS(NS, tag); for (const [k,v] of Object.entries(attrs)) n.setAttribute(k, v); if (text != null) n.textContent = text; return n; }
  function svgPoint(svg,x,y,toLocal=false) {const matrix=svg.getScreenCTM();return new DOMPoint(x,y).matrixTransform(toLocal?matrix.inverse():matrix);}
  function metric(label, value, note, cls = "") { const card = el("article", null, "metric " + cls); card.append(el("p",label),el("strong",value),el("small",note)); $("metrics").append(card); }
  function chartBox(title, note, wide = false) { const box = el("article", null, "chart panel" + (wide ? " wide" : "")); box.append(el("h3",title),el("p",note,"chart-note")); $("charts").append(box); return box; }
  function frequencyHeading(title, note, cls="") {const heading=el("div",null,"frequency-heading "+cls);heading.append(el("h3",title),el("span",note));$("charts").append(heading);}
  const tooltip=el("div",null,"chart-tooltip");tooltip.id="chart-tooltip";tooltip.setAttribute("role","tooltip");tooltip.hidden=true;document.body.append(tooltip);
  function hideTooltip() {tooltip.hidden=true;}
  function showTooltip(date, lines, anchor) {
    tooltip.replaceChildren(el("strong",date,"tooltip-date"));
    for(const line of lines) {const row=el("div",null,"tooltip-row"),label=el("span",line.label),value=el("b",line.value);if(line.color)label.style.color=line.color;row.append(label,value);tooltip.append(row);}
    tooltip.hidden=false;
    const rect=tooltip.getBoundingClientRect();
    tooltip.style.left=Math.max(10,Math.min(document.documentElement.clientWidth-rect.width-10,anchor.x+16))+"px";
    tooltip.style.top=Math.max(10,Math.min(document.documentElement.clientHeight-rect.height-10,anchor.y-rect.height-14))+"px";
  }
  window.addEventListener("scroll",hideTooltip,{passive:true});window.addEventListener("resize",hideTooltip);
  let resizeTimer;
  window.addEventListener("resize",()=>{clearTimeout(resizeTimer);resizeTimer=setTimeout(()=>{if(payload&&!$("content").hidden)render();},120);});
  function plot(title, rows, fields, options = {}) {
    const box = chartBox(title, (options.monthly?"月度 · ":"")+(options.unit || "")+" · 点按图表查看数值"+(options.monthly?"；所选日期相交的统计月展示整月数值。":""), options.wide);
    const valid = rows.flatMap(r => fields.map(f => r[f.key])).filter(finite);
    if (!valid.length) { box.append(el("div","所选区间暂无有效数据","empty")); return; }
    const style=getComputedStyle(box),W=Math.max(258,Math.round(box.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight))),H=260,L=78,R=24,T=25,B=42,w=W-L-R,h=H-T-B;
    let min=options.bar ? Math.min(0,...valid) : Math.min(...valid), max=Math.max(...valid);
    const pad=(max-min || Math.abs(max)*0.02 || 1)*0.1;
    if (!options.bar) min-=pad; max+=pad;
    const plotStart=options.monthly?rows[0].date:start,plotEnd=options.monthly?rows.at(-1).date:end;
    const t0=utc(plotStart).getTime(), t1=utc(plotEnd).getTime(), span=t1-t0;
    const x=d=>span ? L+(utc(d).getTime()-t0)/span*w : L+w/2, y=v=>T+(max-v)/(max-min)*h;
    const svg=svgEl("svg",{viewBox:"0 0 "+W+" "+H,role:"img",tabindex:0,"aria-label":title+"，"+(options.monthly?plotStart.slice(0,7):start)+"至"+(options.monthly?plotEnd.slice(0,7):end)+"。左右方向键查看相邻观测，Home/End 查看首末期，Escape 关闭数值。"});
    for(let i=0;i<5;i++) { const v=min+(max-min)*i/4, yy=y(v); svg.append(svgEl("line",{x1:L,x2:W-R,y1:yy,y2:yy,class:"grid-line"}),svgEl("text",{x:L-10,y:yy+4,"text-anchor":"end",class:"axis"},number(v,options.digits ?? 2))); }
    if(!span) svg.append(svgEl("text",{x:L+w/2,y:H-10,"text-anchor":"middle",class:"axis"},options.monthly?plotStart.slice(0,7):start));
    else {const ticks=Math.max(2,Math.min(4,Math.floor(w/120)+1,options.monthly?rows.length:4));for(let i=0;i<ticks;i++) { const d=options.monthly?rows[Math.round((rows.length-1)*i/(ticks-1))].date:iso(new Date(t0+span*i/(ticks-1))); svg.append(svgEl("text",{x:options.monthly?x(d):L+w*i/(ticks-1),y:H-10,"text-anchor":i===0?"start":i===ticks-1?"end":"middle",class:"axis"},options.monthly?d.slice(0,7):d)); }}
    fields.forEach((f,fi)=>{
      const color=colors[fi], points=[];
      rows.forEach(r=>{
        const value=r[f.key];
        if(!finite(value)) { points.push(null); return; }
        const xx=x(r.date),yy=y(value);
        if(options.bar) { const width=Math.min(16,w/Math.max(rows.length,1)*0.65); svg.append(svgEl("rect",{x:xx-width/2,y:Math.min(yy,y(0)),width,height:Math.max(Math.abs(y(0)-yy),1),fill:color,opacity:0.65})); }
        else { points.push([xx,yy]); svg.append(svgEl("circle",{cx:xx,cy:yy,r:rows.length>100?1.7:2.6,fill:color,opacity:0.75})); }
      });
      if(!options.bar) { let d="",fresh=true; for(const p of points){ if(!p){fresh=true;continue;} d+=(fresh?"M":"L")+p[0]+","+p[1]+" ";fresh=false; } svg.prepend(svgEl("path",{d,fill:"none",stroke:color,"stroke-width":2.2,class:"data-line"})); }
    });
    const guide=svgEl("line",{y1:T,y2:T+h,class:"crosshair",visibility:"hidden"}),marks=svgEl("g",{"pointer-events":"none"});svg.append(guide,marks);
    let index=rows.length-1;
    function inspect(i,event) {
      index=i;const row=rows[i],xx=x(row.date);guide.setAttribute("x1",xx);guide.setAttribute("x2",xx);guide.setAttribute("visibility","visible");marks.replaceChildren();
      fields.forEach((field,fi)=>{if(finite(row[field.key]))marks.append(svgEl("circle",{cx:xx,cy:y(row[field.key]),r:5,fill:colors[fi],stroke:"#fff","stroke-width":1.5}));});
      const anchor=event?{x:event.clientX,y:event.clientY}:svgPoint(svg,xx,T+h/2);
      const lines=fields.map((field,fi)=>({label:field.label,value:finite(row[field.key])?number(row[field.key],4)+" "+(options.unit||""):"缺失",color:colors[fi]}));
      if(options.monthly)lines.push({label:"Wind 原统计日期",value:row.source_period_date},{label:"发布时间",value:"未知"});
      showTooltip(options.monthly?row.period_month+"（整月）":row.date,lines,anchor);svg.setAttribute("aria-describedby",tooltip.id);
    }
    function clear() {guide.setAttribute("visibility","hidden");marks.replaceChildren();hideTooltip();svg.removeAttribute("aria-describedby");}
    svg.addEventListener("pointermove",event=>{const xx=svgPoint(svg,event.clientX,event.clientY,true).x;if(xx<L||xx>W-R){clear();return;}inspect(nearestRow(rows,t0+(xx-L)/w*span),event);});
    svg.addEventListener("click",event=>{const xx=Math.max(L,Math.min(W-R,svgPoint(svg,event.clientX,event.clientY,true).x));inspect(nearestRow(rows,t0+(xx-L)/w*span),event);});
    svg.addEventListener("pointerleave",event=>{if(event.pointerType!=="touch" && document.activeElement!==svg)clear();});svg.addEventListener("focus",()=>inspect(index));svg.addEventListener("blur",clear);
    svg.addEventListener("keydown",event=>{if(!["ArrowLeft","ArrowRight","Home","End","Escape"].includes(event.key))return;event.preventDefault();if(event.key==="Escape"){clear();return;}inspect(event.key==="Home"?0:event.key==="End"?rows.length-1:Math.max(0,Math.min(rows.length-1,index+(event.key==="ArrowRight"?1:-1))));});
    box.append(svg);
    const legend=el("div",null,"legend"); fields.forEach((f,i)=>{const item=el("span",f.label);item.style.color=colors[i];legend.append(item);}); box.append(legend);
  }
  function directions(rows) {
    const stats=directionStats(rows);
    metric("多头收取",stats.receive+" 天", "空支付给多", "receive");
    metric("多头支付",stats.pay+" 天", "多支付给空", "pay");
    metric("多头收取占比",stats.valid ? percent(stats.receive/stats.valid) : "—","有效方向 "+stats.valid+" 天；缺失 "+stats.unknown+" 天");
    metric("区间末段连续方向",stats.last ? (stats.last===1?"收取 ":"支付 ")+stats.streak+" 天" : "—","仅计所选区间内连续交易日，缺失中断");
    const box=chartBox("支付方向时间轴","等宽色块代表交易日，按实际日期定位；休市留空。点按色块查看收付。",true);
    if(!rows.length) {box.append(el("div","所选区间没有交易日数据","empty"));return;}
    const style=getComputedStyle(box),available=Math.max(300,Math.floor(box.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight)-2));
    const geometry=timelineGeometry(start,end,available),scroll=el("div",null,"timeline-scroll"),svg=svgEl("svg",{viewBox:"0 0 "+geometry.width+" 142",width:geometry.width,height:142,role:"img",tabindex:0,"aria-label":"支付方向时间轴，"+start+"至"+end+"。等宽交易日色块，左右键逐日查看，Home/End 查看首末日。",class:"direction-timeline"});
    svg.append(svgEl("line",{x1:24,x2:geometry.width-24,y1:94,y2:94,class:"timeline-baseline"}));
    let lastMonthX=-Infinity,lastTickX=-Infinity;
    for(let day=utc(start);day<=utc(end);day.setUTCDate(day.getUTCDate()+1)) {
      const date=iso(day),xx=geometry.x(date),monthStart=day.getUTCDate()===1;
      if((monthStart || date===start)&&xx-lastMonthX>72){svg.append(svgEl("text",{x:xx,y:20,class:"timeline-month"},date.slice(0,7).replace("-",".")));lastMonthX=xx;}
      if(date===start || date===end || (day.getUTCDay()===1 && xx-lastTickX>54 && geometry.x(end)-xx>54)){svg.append(svgEl("line",{x1:xx,x2:xx,y1:30,y2:100,class:"grid-line"}),svgEl("text",{x:xx,y:119,"text-anchor":date===start?"start":date===end?"end":"middle",class:"axis"},date.slice(5)));lastTickX=xx;}
    }
    for(const row of rows)svg.append(svgEl("rect",{x:geometry.x(row.date)-geometry.cellWidth/2,y:47,width:geometry.cellWidth,height:35,rx:2,class:"direction-cell "+(row.long_cashflow_sign===1?"receive":row.long_cashflow_sign===-1?"pay":"missing")}));
    const outline=svgEl("rect",{y:44,width:geometry.cellWidth+6,height:41,rx:3,class:"timeline-selection",visibility:"hidden"});svg.append(outline);scroll.append(svg);box.append(scroll);
    const navigation=el("div",null,"timeline-navigation");navigation.append(el("span",start+" — "+end),el("span","单行时间轴 · 长区间可左右滑动"));box.append(navigation);
    let index=rows.length-1;
    function inspect(i,event) {
      index=i;const row=rows[i],xx=geometry.x(row.date),sign=row.long_cashflow_sign;outline.setAttribute("x",xx-geometry.cellWidth/2-3);outline.setAttribute("visibility","visible");
      if(!event)scroll.scrollLeft=Math.max(0,Math.min(scroll.scrollWidth-scroll.clientWidth,scroll.scrollLeft+svgPoint(svg,xx,65).x-scroll.getBoundingClientRect().left-scroll.clientWidth/2));
      const lines=[{label:"支付方向",value:sign===1?"空支付给多":sign===-1?"多支付给空":"缺失或未确认"},{label:"多头收付",value:sign===1?"收取":sign===-1?"支付":"缺失",color:sign===1?"#5c8779":sign===-1?"#b66f60":"#8d9bad"}];
      if(finite(row.delivery_lots))lines.push({label:"交收手数",value:number(row.delivery_lots,4)+" 手"});if(finite(row.delivery_kg))lines.push({label:"交收重量",value:number(row.delivery_kg,4)+" 千克"});
      showTooltip(row.date,lines,event?{x:event.clientX,y:event.clientY}:svgPoint(svg,xx,65));svg.setAttribute("aria-describedby",tooltip.id);
    }
    function clear(){outline.setAttribute("visibility","hidden");hideTooltip();svg.removeAttribute("aria-describedby");}
    function pointer(event){const xx=svgPoint(svg,event.clientX,event.clientY,true).x,i=nearestRow(rows,utc(start).getTime()+(xx-geometry.x(start))/(geometry.days===1?1:(geometry.width-64)/(geometry.days-1))*86400000);if(i>=0&&Math.abs(geometry.x(rows[i].date)-xx)<geometry.cellWidth/2+3)inspect(i,event);else clear();}
    svg.addEventListener("pointermove",pointer);svg.addEventListener("click",pointer);svg.addEventListener("pointerleave",event=>{if(event.pointerType!=="touch"&&document.activeElement!==svg)clear();});svg.addEventListener("focus",()=>{if(svg.matches(":focus-visible"))inspect(index);});svg.addEventListener("blur",clear);scroll.addEventListener("wheel",clear,{passive:true});
    svg.addEventListener("keydown",event=>{if(!["ArrowLeft","ArrowRight","Home","End","Escape"].includes(event.key))return;event.preventDefault();if(event.key==="Escape"){clear();return;}inspect(event.key==="Home"?0:event.key==="End"?rows.length-1:Math.max(0,Math.min(rows.length-1,index+(event.key==="ArrowRight"?1:-1))));});
    const legend=el("div",null,"legend");for(const [name,cls] of [["● 多头收取","receive"],["● 多头支付","pay"],["● 缺失","missing"]])legend.append(el("span",name,cls));box.append(legend);
    const shares=el("div",null,"shares"); for(const [count,cls] of [[stats.receive,"receive"],[stats.pay,"pay"],[stats.unknown,"missing"]])if(count){const seg=el("div",percent(count/rows.length),cls);seg.style.width=(count/rows.length*100)+"%";seg.title=count+" / "+rows.length+" 个交易日";shares.append(seg);}box.append(shares);
  }
  function setSelection() {
    const c=configs[active];$("selection-label").textContent=c.label;$("selection").replaceChildren();
    c.choices.forEach(v=>{const o=el("option",labels[v]||v);o.value=v;$("selection").append(o);});
    $("selection").value=selected[active] || c.choices[0];
  }
  function applyPreset() {
    const dates=[...new Set(payload.series.daily_market.map(r=>r.trade_date))].sort();
    [start,end]=rangeFor(preset,dates.at(-1),dates);$("start-date").value=start;$("end-date").value=end;
    document.querySelectorAll("[data-range]").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.range===preset)));
  }
  function render() {
    hideTooltip();
    const c=configs[active], choice=$("selection").value;
    let rows=payload.series[c.series].filter(r=>r[c.key]===choice && r[c.date]>=start && r[c.date]<=end).map(r=>({...r,date:r[c.date]})).sort((a,b)=>a.date.localeCompare(b.date));
    if(active==="market" || active==="deferred") {
      const dates=[...new Set(payload.series.daily_market.filter(r=>r.contract===choice && r.trade_date>=start && r.trade_date<=end).map(r=>r.trade_date))].sort();
      const byDate=new Map(rows.map(r=>[r.date,r]));rows=dates.map(date=>byDate.get(date)||{date,long_cashflow_sign:null});
    }
    $("panel-title").textContent=(labels[choice]||choice)+" · "+c.title;$("panel-note").textContent=c.note;$("breadcrumb-view").textContent=c.title;
    const latest=payload.series[c.series].filter(r=>r[c.key]===choice).map(r=>r[c.date]).sort().at(-1);
    $("latest-date").textContent="源最新日期 "+(latest||"—");
    $("range-info").textContent=start+" — "+end+" · "+rows.length+" "+(active==="market"||active==="deferred"?"个交易日":"条周频记录");
    $("metrics").replaceChildren();$("charts").replaceChildren();
    $("monthly-details").hidden=active!=="weekly";$("monthly-detail-body").replaceChildren();
    const first=rows[0]||{},last=rows.at(-1)||{};let headers,details;
    if(active==="market") {
      const unit=rows.find(r=>r.price_unit)?.price_unit||"";
      metric("区间末日收盘",number(last.close),last.date?last.date+" · "+unit:"无观测");
      metric("首末收盘变化",finite(first.close)&&finite(last.close)&&first.close!==0?percent(last.close/first.close-1):"—","区间首末收盘价比较，非策略收益");
      const volumes=rows.map(r=>r.volume_kg).filter(finite);metric("区间成交量",volumes.length?number(volumes.reduce((a,b)=>a+b,0)):"—","千克 · "+volumes.length+"/"+rows.length+" 日有值");
      metric("末日持仓重量",number(last.open_interest_kg),"千克 · 不适用或缺失显示 —");
      plot("收盘价走势",rows,[{key:"close",label:"收盘价"}],{unit,wide:true});
      plot("每日成交量",rows,[{key:"volume_kg",label:"成交量"}],{unit:"千克",bar:true});
      plot("持仓重量",rows,[{key:"open_interest_kg",label:"持仓重量"}],{unit:"千克"});
      headers=["交易日","收盘价 ("+unit+")","成交量 (千克)","持仓 (手)","持仓 (千克)"];
      details=rows.map(r=>[r.date,number(r.close),number(r.volume_kg),number(r.open_interest_lots),number(r.open_interest_kg)]);
    } else if(active==="deferred") {
      directions(rows);plot("递延交收重量",rows,[{key:"delivery_kg",label:"交收重量"}],{unit:"千克",bar:true,wide:true});
      headers=["交易日","支付方向","多头收付","交收 (手)","交收 (千克)"];
      details=rows.map(r=>[r.date,r.direction||"—",r.long_cashflow_sign===1?"收取":r.long_cashflow_sign===-1?"支付":"—",number(r.delivery_lots),number(r.delivery_kg)]);
    } else if(active==="weekly") {
      const monthly=monthlyRows(payload.series.monthly_withdrawals||[],choice,start,end),lastMonth=monthly.at(-1)||{};
      const latestMonth=(payload.series.monthly_withdrawals||[]).filter(r=>r.metal===choice).map(r=>r.period_month).sort().at(-1);
      $("latest-date").textContent="周度至 "+(latest||"—")+" · 月度至 "+(latestMonth||"—");
      $("range-info").textContent=start+" — "+end+" · "+rows.length+" 条周频 · "+monthly.length+" 个月度记录";
      metric("末期交割量",number(last.delivery_kg),"千克 · 周度 "+(last.date||"无观测"));metric("末期交割比",percent(last.delivery_ratio),"原周频观测");metric("末期库存",number(last.inventory_kg),choice==="gold"?"当前来源无黄金库存":"千克 · 周度 "+(last.date||"无观测"));metric("区间末月出库",number(lastMonth.withdrawal_kg),lastMonth.period_month?"千克 · "+lastMonth.period_month+" 整月":"所选月份无观测");
      frequencyHeading("周度交割与库存","保留原始周频观测日期");
      plot("周度交割量",rows,[{key:"delivery_kg",label:"交割量"}],{unit:"千克",bar:true,wide:true});
      plot("周度交割比",rows.map(r=>({...r,ratio_pct:finite(r.delivery_ratio)?r.delivery_ratio*100:null})),[{key:"ratio_pct",label:"交割比"}],{unit:"%"});
      plot("库存变化",rows,[{key:"inventory_kg",label:"库存"}],{unit:"千克"});
      frequencyHeading("月度出库量","最新统计月 "+(latestMonth||"—"),"monthly");
      plot((labels[choice]||choice)+"月度出库量",monthly,[{key:"withdrawal_kg",label:"出库量"}],{unit:"千克",bar:true,wide:true,monthly:true});
      monthly.slice().reverse().forEach(r=>{const tr=el("tr");[r.period_month,number(r.withdrawal_kg),r.source_period_date].forEach(value=>tr.append(el("td",value)));$("monthly-detail-body").append(tr);});
      $("monthly-row-count").textContent="（"+monthly.length+" 个月，统计月倒序）";
      headers=["统计日期","交割量 (千克)","交割比","库存 (千克)"];details=rows.map(r=>[r.date,number(r.delivery_kg),percent(r.delivery_ratio),number(r.inventory_kg)]);
    } else {
      metric("末期算术平均",percent(last.arithmetic_rate),last.date||"无观测");metric("末期加权平均",percent(last.weighted_rate),last.date||"无观测");metric("区间记录",String(rows.length),"周频观测");metric("费率用途","拆借参考","不可替代递延补偿费率");
      plot("黄金拆借参考费率走势",rows.map(r=>({...r,a:finite(r.arithmetic_rate)?r.arithmetic_rate*100:null,w:finite(r.weighted_rate)?r.weighted_rate*100:null})),[{key:"a",label:"算术平均"},{key:"w",label:"加权平均"}],{unit:"%",wide:true});
      headers=["统计日期","算术平均","加权平均"];details=rows.map(r=>[r.date,percent(r.arithmetic_rate),percent(r.weighted_rate)]);
    }
    const hr=el("tr");headers.forEach(h=>hr.append(el("th",h)));$("detail-head").replaceChildren(hr);$("detail-body").replaceChildren();
    details.slice().reverse().forEach(row=>{const tr=el("tr");row.forEach(v=>tr.append(el("td",v)));$("detail-body").append(tr);});$("row-count").textContent="（"+rows.length+" 条，日期倒序）";
  }
  function switchTab(key) {if(!payload)return;active=key;document.querySelectorAll("[data-tab]").forEach(b=>{const on=b.dataset.tab===key;b.setAttribute("aria-selected",String(on));b.tabIndex=on?0:-1;});$("analysis-panel").setAttribute("aria-labelledby","tab-"+key);setSelection();render();}
  document.querySelectorAll("[data-tab]").forEach(b=>{b.addEventListener("click",()=>switchTab(b.dataset.tab));b.addEventListener("keydown",e=>{if(!["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(e.key))return;e.preventDefault();const keys=Object.keys(configs),i=(keys.indexOf(active)+(["ArrowRight","ArrowDown"].includes(e.key)?1:3))%4;switchTab(keys[i]);$("tab-"+keys[i]).focus();});});
  document.querySelectorAll("[data-range]").forEach(b=>b.addEventListener("click",()=>{preset=b.dataset.range;applyPreset();$("range-error").hidden=true;render();}));
  $("selection").addEventListener("change",()=>{selected[active]=$("selection").value;render();});
  $("apply-range").addEventListener("click",()=>{const a=$("start-date").value,b=$("end-date").value;if(!a||!b||a>b){$("range-error").textContent="请选择完整日期，开始日期不能晚于结束日期；图表保持上次有效区间。";$("range-error").hidden=false;return;}start=a;end=b;preset=null;$("range-error").hidden=true;document.querySelectorAll("[data-range]").forEach(n=>n.setAttribute("aria-pressed","false"));render();});

  function unpack(snapshot) {
    const data = validate(snapshot);
    for (const [key, rows] of Object.entries(data.series)) {
      const cols = data.columns[key];
      data.series[key] = rows.map(row => Object.fromEntries(cols.map((field,i)=>[field, row[i]])));
    }
    return data;
  }
  async function load() {
    if (loading) return;
    loading = true;
    $("reload").disabled = true;
    $("reload").textContent = "读取中…";
    try {
      const response = await fetch("./snapshot.json",{cache:"no-store"});
      if (!response.ok) throw new Error("暂无可用数据");
      payload = unpack(await response.json());
      if (preset) applyPreset();
      setSelection();
      $("content").hidden = false;
      document.querySelectorAll("[data-tab]").forEach(b=>{b.disabled=false;});
      render();
      const m = payload.metadata, dates = m.latest_dates;
      const time = new Intl.DateTimeFormat("zh-CN", {timeZone:"Asia/Shanghai", year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hour12:false}).format(new Date(m.published_at));
      $("load-status").textContent = (dates.daily_market===dates.deferred_delivery
        ? "行情及递延交收至 "+dates.daily_market
        : "行情至 "+dates.daily_market+" · 递延交收至 "+dates.deferred_delivery);
      $("update-status").replaceChildren(...["周交割库存 "+dates.weekly_delivery_inventory,"月出库 "+dates.monthly_withdrawals.slice(0,7),"拆借费率 "+dates.gold_lease_rates].map(s=>el("span",s)));
      $("source-info").textContent = "来源为 Wind 保存的上金所数据。历史快照随本地校验结果同步，刷新页面只读取云端已有数据。";
      $("generation-info").textContent = "本地版本生成于 "+time+"（北京时间）。快捷范围以最新行情日为终点，近5日按交易日计算，1周按7个自然日计算。";
      $("schedule-status").textContent = "Wind 快照 · "+time+" 北京时间";
    } catch {
      $("load-status").textContent = payload ? "刷新失败，仍显示上次读取的版本。" : "暂时无法读取数据，请稍后再刷新。";
    } finally {
      loading=false;
      $("reload").disabled=false;
      $("reload").textContent="刷新";
    }
  }
  $("reload").addEventListener("click",load);
  document.querySelectorAll("[data-tab]").forEach(button=>button.addEventListener("click",()=>window.scrollTo(0,0)));
  load();
}

