import React,{useEffect,useState,useId} from 'react'
import {Activity,Radio,Database,TriangleAlert,Gauge,Waves,Fan,Video,ChartNoAxesCombined,Type,List,Clock3,BarChart3,PanelsTopLeft,Waypoints} from 'lucide-react'
import {api,fmt} from './ui.jsx'
import {CameraFeed} from './Cameras.jsx'

export const kinds={
  metric:['实时数值',Activity,300,160],gauge:['仪表盘',Gauge,320,290],trend:['历史曲线',ChartNoAxesCombined,560,280],
  bars:['设备对比',BarChart3,420,260],tank:['液位罐',Waves,230,300],motor:['风机',Fan,220,220],pipe:['管道',Waypoints,300,40],
  list:['设备状态',List,420,300],alerts:['实时告警',TriangleAlert,460,280],video:['监控画面',Video,440,280],
  kpi:['全局指标',PanelsTopLeft,300,140],text:['文本',Type,400,80],clock:['时钟',Clock3,300,70]
}
export const metrics={online:['在线设备',Radio,'台'],all:['设备总数',PanelsTopLeft,'台'],rate:['在线率',Activity,'%'],today:['今日上报',Database,'条'],alerts:['待处理告警',TriangleAlert,'条']}
export const bound=['metric','gauge','trend','tank','motor','bars']
export const palette=['#43decb','#579ffe','#ffb85c','#ff7584','#ad93ff','#6bd77d']
export const uid=()=>Math.random().toString(36).slice(2,12)
export const fieldsFor=(data,device)=>data.products.find(p=>p.id===device?.productId)?.fields||[]
export const ordered=data=>[...data.devices].sort((a,b)=>a.id-b.id)

function candidates(data,type){
  const items=[]
  for(const d of ordered(data))for(const f of fieldsFor(data,d))if(f.type===(type==='motor'?'boolean':'number'))items.push({d,f})
  return items
}
export function widget(type,data,values={}){
  const [title,,width,height]=kinds[type]
  const first=candidates(data,type)[0]
  return {type,id:uid(),x:30,y:30,width,height,title:bound.includes(type)?'':title,color:palette[0],
    deviceId:bound.includes(type)?first?.d.id??null:null,key:type==='kpi'?'online':bound.includes(type)?first?.f.key||'':'',
    cameraId:type==='video'?data.cameras[0]?.id??null:null,min:0,max:100,alarm:null,digits:1,hours:24,
    text:type==='text'?'生产运行监测':'',vertical:false,...values}
}
export function template(data,mode='overview'){
  const widgets=[]
  const add=(type,x,y,width,height,extra={})=>widgets.push(widget(type,data,{x,y,width,height,...extra}))
  const header=mode==='plant'?'供水系统工艺监测':mode==='wall'?'现场视频联动':'生产运行总览'
  if(mode==='empty')return {name:'新建大屏',widgets,theme:'ocean'}
  add('text',30,10,960,80,{text:header,title:'运营中心'})
  add('clock',1000,10,410,80)
  const colors=[palette[0],palette[1],palette[4],palette[2]]
  if(mode==='overview'){
    const n=candidates(data,'metric')
    const f=n[0],second=n.find(p=>p.f.key!==f?.f.key)||f
    ;['online','rate','today','alerts'].forEach((key,i)=>add('kpi',30+i*350,100,330,120,{key,title:'',color:colors[i]}))
    add('gauge',30,240,330,290,{title:f?.f.name||'实时仪表',max:Math.max(100,Math.ceil((f?.d.values[f.f.key]||0)*1.25))})
    add('trend',380,240,680,290,{title:f?f.f.name+'趋势':'历史曲线',color:palette[1]})
    add('tank',1080,240,330,290,{title:second?.f.name||'液位',key:second?.f.key||'',deviceId:second?.d.id??null,color:palette[0],max:Math.max(100,Math.ceil((second?.d.values[second.f.key]||0)*1.25))})
    add('list',30,550,490,230)
    add('bars',540,550,520,230,{title:f?f.f.name+'对比':'设备对比',color:palette[4]})
    add('alerts',1080,550,330,230,{color:palette[2]})
  }else if(mode==='plant'){
    const target=candidates(data,'gauge').find(v=>v.f.key==='pressure')||candidates(data,'gauge')[0]
    const actuator=candidates(data,'motor').find(v=>v.d.id===target?.d.id)||candidates(data,'motor')[0]
    const sensor=target?{key:target.f.key,deviceId:target.d.id,max:400}:{}
    const motor=actuator?{key:actuator.f.key,deviceId:actuator.d.id}:{}
    add('pipe',290,270,190,40,motor)
    add('pipe',750,270,190,40,motor)
    add('tank',30,110,270,360,{...sensor,title:target?.f.name||'储罐液位'})
    add('motor',470,140,290,300,{...motor,title:actuator?.f.name||'送水泵'})
    add('gauge',930,110,480,360,{...sensor,title:'出口仪表',color:palette[1]})
    add('trend',30,490,810,290,{...sensor,title:'运行趋势'})
    add('alerts',860,490,550,290,{color:palette[2]})
  }else{
    for(let i=0;i<4;i++){
      const c=data.cameras[i]
      add('video',30+i%2*480,100+Math.floor(i/2)*350,460,330,{cameraId:c?.id??null,title:c?.name||'监控通道 '+(i+1)})
    }
    add('list',990,100,420,330)
    add('alerts',990,450,420,330,{color:palette[2]})
  }
  return {name:header,theme:'ocean',widgets}
}

function Clock(){
  const [now,set]=useState(Date.now())
  useEffect(()=>{const timer=setInterval(()=>set(Date.now()),1000);return ()=>clearInterval(timer)},[])
  return <div className="bi-clock"><span>{fmt(now).slice(0,10)}</span> {fmt(now).slice(11)}</div>
}

function Line({w,d,f}){
  const [rows,setRows]=useState([])
  const [error,setError]=useState(false)
  const uid=useId().replaceAll(':','')
  useEffect(()=>{
    let active=true
    api('/devices/'+d.id+'/history?hours='+w.hours).then(r=>{
      if(active){setRows(r.rows);setError(false)}
    }).catch(()=>{if(active)setError(true)})
    return ()=>{active=false}
  },[d.id,d.lastSeen,w.hours])
  const series=rows.filter(r=>Object.hasOwn(r.values,w.key))
  if(error||!series.length)return <div className="bi-empty">{error?'历史读取失败':'此时间段无读数'}</div>
  const values=series.map(r=>Number(r.values[w.key]))
  const first=series[0].ts,last=series.at(-1).ts
  const min=Math.min(...values),max=Math.max(...values)
  const points=series.map((s,i)=>[(s.ts-first)/(last-first||1)*600, max===min?80:150-(values[i]-min)/(max-min)*140])
  const line='M'+points.join(' L')
  return <div className="bi-line">
    <div className="bi-range"><span>{d.name}</span><b>{values.at(-1).toFixed(w.digits)} {f.unit}</b></div>
    <div className="bi-graph">
      <div><span>{Number(max.toFixed(w.digits))}</span><span>{Number(min.toFixed(w.digits))}</span></div>
      <svg viewBox="0 0 600 160" preserveAspectRatio="none">
        <defs><linearGradient id={'area'+uid} x2="0" y2="1"><stop stopColor="currentColor" stopOpacity=".38"/><stop offset="1" stopColor="currentColor" stopOpacity=".02"/></linearGradient></defs>
        <path d={line+' L'+points.at(-1)[0]+' 160 L0 160Z'} fill={'url(#area'+uid+')'}/>
        <path d={line} stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" fill="none"/>
        {series.length===1&&<circle cx="0" cy="80" r="5" fill="currentColor"/>}
      </svg>
    </div>
    <div className="bi-range"><span>{fmt(first).slice(5,16)}</span><span>{fmt(last).slice(5,16)}</span></div>
  </div>
}
function Dial({v,w,display}){
  const frac=Math.max(0,Math.min(1,(Number(v)-w.min)/(w.max-w.min)))
  return <div className="bi-dial">
    <svg viewBox="0 -16 260 190" fill="none">
      <path d="M42 144A100 100 0 1 1 218 144" stroke="var(--track)" strokeWidth="14" strokeLinecap="round"/>
      <path d="M42 144A100 100 0 1 1 218 144" stroke="currentColor" strokeWidth="14" pathLength="100" strokeDasharray={frac*100+' 100'} strokeLinecap="round"/>
      <path d="M57 136A83 83 0 1 1 203 136" stroke="var(--dim)" strokeWidth="5" strokeDasharray="1.4 9"/>
      <text x="130" y="114" textAnchor="middle" fontSize={display.length>10?18:27} fontWeight="650" fill="var(--fg)">{display}</text>
      <g fill="var(--dim)" fontSize="14" textAnchor="middle"><text x="42" y="168">{w.min}</text><text x="218" y="168">{w.max}</text></g>
    </svg>
  </div>
}
function Body({w,d,f,v,data,display,slow}){
  if(w.type==='video')return <CameraFeed camera={data.cameras.find(c=>c.id===w.cameraId)} slow={slow}/>
  if(w.type==='alerts')return <div className="bi-rows">{data.pendingAlerts.length?data.pendingAlerts.slice(0,10).map(a=>
    <div key={a.id}><i style={{background:a.level==='critical'?'#ff7584':'#ffb85c'}}/><span title={a.name}>{a.name} · {data.devices.find(d=>d.id===a.deviceId)?.serial}</span><time>{fmt(a.createdAt).slice(11)}</time></div>
  ):<div className="bi-empty">暂无待处理告警</div>}</div>
  if(w.type==='list')return <div className="bi-rows">{data.devices.length?data.devices.slice(0,12).map(dev=>
    <div key={dev.id}><i style={{background:dev.online?'#43decb':'#8296ae'}}/><span>{dev.name}</span><small>{dev.location}</small><b style={{color:dev.online?'var(--accent)':'var(--dim)'}}>{dev.online?'在线':'离线'}</b></div>
  ):<div className="bi-empty">暂无设备</div>}</div>
  if(w.type==='kpi'){
    const count=data.devices.length,online=data.devices.filter(d=>d.online).length
    const val={online,all:count,rate:count?+(100*online/count).toFixed(1):0,today:data.today,alerts:data.open}[w.key]||0
    const [label,Icon,unit]=Object.hasOwn(metrics,w.key)?metrics[w.key]:metrics.online
    return <div className="bi-kpi"><div><span>{w.title||label}</span><strong>{val.toLocaleString()} <small>{unit}</small></strong></div><Icon strokeWidth={1.6}/></div>
  }
  if(!d||!f)return <div className="bi-empty">{w.deviceId?'绑定已失效':'请选择设备与属性'}</div>
  if(w.type==='trend')return <Line key={d.id+'-'+f.key+'-'+w.hours} w={w} d={d} f={f}/>
  if(w.type==='bars'){
    const group=ordered(data).filter(device=>device.productId===d.productId&&device.values[w.key]!=null)
    const max=Math.max(1,...group.map(device=>Math.abs(device.values[w.key])))
    return <div className="bi-rows">{group.length?group.slice(0,12).map(device=><div key={device.id}><span>{device.name}</span>
      <div className="bi-bar"><div style={{width:Math.abs(device.values[w.key])/max*100+'%'}}/></div>
      <b>{Number(device.values[w.key]).toFixed(w.digits)} {f.unit}</b></div>):<div className="bi-empty">暂无读数</div>}</div>
  }
  if(v==null)return <div className="bi-empty">等待设备上报</div>
  if(w.type==='gauge')return <Dial {...{v,w,display}}/>
  if(w.type==='tank')return <div className="bi-tank"><div className="bi-vessel"><div style={{height:Math.max(0,Math.min(100,(Number(v)-w.min)/(w.max-w.min)*100))+'%'}}/></div>
    <div><strong>{display}</strong><small>{w.min} – {w.max} {f.unit}</small></div></div>
  if(w.type==='motor')return <div className="bi-motor"><Fan className={v&&d.online?'spinning':''} strokeWidth={1.3}/><b>{!d.online?'离线':v?'运行中':'已停机'}</b></div>
  return <div className="bi-value">{display}</div>
}
export function Readout({w,data,slow}){
  const d=data.devices.find(d=>d.id===w.deviceId)
  const f=fieldsFor(data,d).find(f=>f.key===w.key)
  const v=f&&Object.hasOwn(d.values,w.key)?d.values[w.key]:null
  const alarm=w.alarm!=null&&typeof v==='number'&&v>=w.alarm
  const display=typeof v==='boolean'?(v?'开启':'关闭'):typeof v==='number'?v.toFixed(w.digits)+(f?.unit?' '+f.unit:''):'—'
  if(w.type==='text')return <div className="bi-text">{w.text}</div>
  if(w.type==='clock')return <Clock/>
  if(w.type==='pipe')return <div className={'bi-pipe'+(w.vertical?' vert':'')+(d?.online&&v?' run':'')}/>
  const single=['metric','gauge','motor','tank'].includes(w.type)
  return <div className={'bi-card bi-'+w.type+(alarm?' bi-alarm':'')}>
    {w.type!=='kpi'&&<div className="bi-title"><span>{w.title||f?.name||kinds[w.type][0]}</span>
      {w.type==='alerts'?<b>{data.open}</b>:w.type==='trend'?<small>近 {w.hours} 小时</small>:single&&d&&<i className={d.online?'on':''}/>}
    </div>}
    <div className="bi-body"><Body {...{w,d,f,v,data,display,slow}}/></div>
    {single&&d&&<div className="bi-foot">{d.name} · {d.online?fmt(d.lastSeen).slice(11):'离线 · 最近值'}</div>}
  </div>
}
