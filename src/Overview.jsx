import React,{useState} from 'react'
import {ArrowUpRight,Box,Cpu,Activity,TriangleAlert,ChevronRight,Plus,Radio,AlarmClock,CheckCircle2} from 'lucide-react'
import {fmt,Badge} from './ui.jsx'

function Trend({trend,hours,setHours}){
  const [hover,setHover]=useState(null)
  const ceiling=Math.max(4,...trend.map(t=>t.count))
  const scale=10**Math.floor(Math.log10(ceiling/4))
  const max=Math.ceil(ceiling/4/scale)*scale*4
  const points=trend.map((v,i)=>[i*600/23,180-180*v.count/max])
  const line=points.map(([x,y],i)=>{
    if(!i)return 'M0 '+y
    const [px,py]=points[i-1]
    return 'C'+(px+10)+' '+py+' '+(x-10)+' '+y+' '+x+' '+y
  }).join(' ')
  const item=trend[hover]
  return <section className="panel pad trend">
    <div className="between"><h3>数据上报趋势</h3>
      <div className="seg">{[1,6,24].map(h=><button key={h} onClick={()=>setHours(h)} className={hours===h?'chosen':''}>{h} 小时</button>)}</div>
    </div>
    <div className="legend"><i/>上报量（条）</div>
    <div className="chart" onPointerMove={e=>{
      const r=e.currentTarget.getBoundingClientRect()
      setHover(Math.min(23,Math.max(0,Math.round((e.clientX-r.left)*23/r.width))))
    }} onPointerLeave={()=>setHover(null)}>
      {[0,1,2,3,4].map(i=><div className="gridLine" key={i} style={{top:i*25+'%'}}><span>{Math.round(max*(4-i)/4)}</span></div>)}
      <svg viewBox="0 0 600 180" width="100%" height="100%" preserveAspectRatio="none">
        <defs><linearGradient id="fog" x2="0" y2="1"><stop stopColor="#3879ff" stopOpacity=".25"/><stop offset="1" stopColor="#3879ff" stopOpacity=".01"/></linearGradient></defs>
        <path d={line+'L600 180H0Z'} fill="url(#fog)"/>
        <path d={line} stroke="#2563eb" strokeWidth={2.6} vectorEffect="non-scaling-stroke" fill="none"/>
      </svg>
      {[0,5,10,15,19,23].map(i=><span className="xtick" key={i} style={{left:i*100/23+'%'}}>{fmt(trend[i].ts).slice(11,16)}</span>)}
      {item&&<div className="axis" style={{left:hover*100/23+'%'}}>
        <i style={{top:points[hover][1]/1.8+'%'}}/>
        <div className="tip" style={hover>12?{right:8}:{left:8}}>
          {fmt(item.ts).slice(5,16)} 起<br/>{item.count} 条上报 · {item.devices} 台设备
        </div>
      </div>}
    </div>
  </section>
}
export default function Overview({data,navigate,hours,setHours,viewer}){
  const {devices,products,open,today,pendingAlerts,timeout}=data
  const count=devices.length,online=devices.filter(d=>d.online).length
  const inactive=devices.filter(d=>!d.lastSeen).length,offline=count-online-inactive
  const rate=count?Math.round(online/count*1000)/10:0
  const metrics=[
    ['设备总数',count,Cpu,'devices','blue',products.length+' 个产品'],
    ['在线设备',online,Radio,'devices','green','在线率 '+rate+'%'],
    ['今日上报',today,Activity,'devices','purple','今日 00:00 起'],
    ['待处理告警',open,TriangleAlert,'alerts','orange',(data.rules.filter(r=>r.enabled).length+data.flows.filter(f=>f.enabled).length)+' 条规则及编排运行中']
  ]
  return <div className="stack dash">
    {!count&&<div className="panel pad between"><div><h3>{products.length?'注册第一台设备':'从产品物模型开始'}</h3><p className="muted">{viewer?'等待管理员添加设备。':'先定义设备属性，再创建设备，获取密钥后即可接入。'}</p></div>
      {!viewer&&<div className="row"><button className="btn" onClick={()=>navigate('settings')}>模拟环境</button>
      <button className="btn primary" onClick={()=>products.length?navigate('devices','new'):navigate('products')}><Plus size={16}/>{products.length?'注册设备':'产品管理'}</button></div>}</div>}
    <div className="metrics">{metrics.map(([name,num,Icon,page,color,meta])=>
      <button key={name} className={'panel metric '+color} onClick={()=>navigate(page,page==='alerts'?'open':undefined)}>
        <div className="metricIcon"><Icon size={22}/></div><span>{name}</span><strong>{num.toLocaleString()}</strong>
        <small>{meta}</small>
      </button>)}</div>
    <div className="charts">
      <Trend trend={data.trend} hours={hours} setHours={setHours}/>
      <section className="panel pad status">
        <div className="between"><h3>设备状态</h3><button className="link" onClick={()=>navigate('devices')}>查看设备 <ArrowUpRight size={15}/></button></div>
        <div className="donutBox">
          <div className="donut" style={{background:count?'conic-gradient(#2868ef 0 '+rate+'%,#b7c8e8 '+rate+'% '+((online+offline)/count*100)+'%,#e7edf6 0)':'#e7edf6'}}>
            <div><strong>{rate}<small>%</small></strong><span>在线率</span></div>
          </div>
          <div className="ringRows">{[['在线',online,'#2868ef'],['离线',offline,'#b7c8e8'],['未激活',inactive,'#e7edf6']].map(([text,n,bg])=><div key={text}><i style={{background:bg}}/>{text}<b>{n}</b></div>)}</div>
        </div>
        <p className="muted row"><AlarmClock size={15}/>最近 {timeout} 秒内有数据上报视为在线</p>
      </section>
    </div>
    <div className="charts lower">
      <section className="panel">
        <div className="toolbar"><h3>最近上报</h3><button className="link" onClick={()=>navigate('devices')}>全部设备 <ChevronRight size={15}/></button></div>
        <div className="table-wrap"><table><thead><tr><th>设备名称</th><th>位置</th><th>最新读数</th><th>上报时间</th></tr></thead>
          <tbody>{devices.filter(d=>d.lastSeen).slice(0,5).map(d=>{
            const f=products.find(p=>p.id===d.productId)?.fields.find(f=>Object.hasOwn(d.values,f.key))
            return <tr key={d.id}><td><button className="deviceJump" onClick={()=>navigate('devices',d.id)}><i className={d.online?'live':''}/>{d.name}</button></td><td>{d.location||'—'}</td>
              <td>{f?f.name+' '+(f.type==='number'?d.values[f.key]+f.unit:d.values[f.key]?'开':'关'):'—'}</td><td className="muted">{fmt(d.lastSeen).slice(5)}</td></tr>
          })}</tbody></table></div>
        {!devices.some(d=>d.lastSeen)&&<div className="empty">暂无上报数据</div>}
      </section>
      <section className="panel">
        <div className="toolbar"><h3>待处理告警</h3><button className="link" onClick={()=>navigate('alerts','open')}>查看全部 <ChevronRight size={15}/></button></div>
        {pendingAlerts.slice(0,4).map(a=><button key={a.id} className="notice" onClick={()=>navigate('alerts','open')}>
          <Badge tone={a.level==='critical'?'red':'orange'}>{a.level==='critical'?'严重':'一般'}</Badge>
          <div><b>{a.name}</b><span>{devices.find(d=>d.id===a.deviceId)?.name}</span></div><time>{fmt(a.createdAt).slice(11)}</time>
        </button>)}
        {!open&&<div className="empty"><CheckCircle2 size={24}/><p>暂无待处理告警</p></div>}
      </section>
    </div>
  </div>
}
