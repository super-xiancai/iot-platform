import React,{useState,useEffect,useRef,useCallback} from 'react'
import {createRoot} from 'react-dom/client'
import {GitBranch,Film,PackageOpen,Cable,Video,MonitorPlay,Settings2,Boxes,Cpu,LayoutDashboard,Bell,Workflow,Send,LogOut,Menu,RefreshCw,ChevronRight,Plus,PanelLeft,RadioTower,UserRound,FlaskConical} from 'lucide-react'
import './style.css'
import {api,fmt} from './ui.jsx'
import Auth,{Brand} from './Auth.jsx'
import Overview from './Overview.jsx'
import Products from './Products.jsx'
import Devices from './Devices.jsx'
import Rules from './Rules.jsx'
import Alerts from './Alerts.jsx'
import Commands from './Commands.jsx'
import Settings from './Settings.jsx'
import Boards from './Boards.jsx'
import Cameras from './Cameras.jsx'
import Modbus from './Modbus.jsx'
import Flows from './Flows.jsx'
import Recordings from './Recordings.jsx'
import Ota from './Ota.jsx'

const pages={
  overview:['平台总览',LayoutDashboard,Overview,'工作台'],
  boards:['组态大屏',MonitorPlay,Boards,'工作台'],
  products:['产品管理',Boxes,Products,'设备接入'],
  devices:['设备管理',Cpu,Devices,'设备接入'],
  modbus:['Modbus 采集',Cable,Modbus,'设备接入'],
  ota:['固件升级',PackageOpen,Ota,'设备接入'],
  cameras:['视频监控',Video,Cameras,'视频管理'],
  recordings:['录像回放',Film,Recordings,'视频管理'],
  rules:['规则管理',Workflow,Rules,'监测与控制'],
  flows:['规则编排',GitBranch,Flows,'监测与控制'],
  alerts:['告警中心',Bell,Alerts,'监测与控制'],
  commands:['指令下发',Send,Commands,'监测与控制'],
  settings:['系统设置',Settings2,Settings,'平台管理']
}
function fromHash(){
  const [page,focus]=location.hash.slice(1).split('/')
  return {page:Object.hasOwn(pages,page)?page:'overview',focus}
}
function App(){
  const [mode,setMode]=useState('loading'),[data,setData]=useState(null)
  const [{page,focus},setRoute]=useState(fromHash)
  const [hours,setHours]=useState(24),[failed,setFailed]=useState(false),[menu,setMenu]=useState(false),[fold,setFold]=useState(false)
  const timer=useRef(),seq=useRef(0),period=useRef(hours)
  const notify=useCallback(text=>{
    const toast=document.getElementById('toast')
    clearTimeout(timer.current)
    toast.textContent=text
    if(toast.matches(':popover-open'))toast.hidePopover()
    toast.showPopover()
    timer.current=setTimeout(()=>toast.hidePopover(),3200)
  },[])
  const refresh=useCallback(async()=>{
    const n=++seq.current
    try{
      const result=await api('/state?hours='+period.current)
      if(n!==seq.current)return
      setData(result);setMode('ready');setFailed(false)
    }catch(e){
      if(n!==seq.current)return
      if(e.status===401){setData(null);setMode('login')}
      else setFailed(true)
    }
  },[])
  async function init(){
    try{
      setFailed(false)
      const session=await api('/session')
      if(!session.user)setMode(session.initialized?'login':'setup')
      else{setMode('loading');await refresh()}
    }catch{setFailed(true)}
  }
  useEffect(()=>{
    init()
    const change=e=>{
      if(document.querySelector('.be-root[data-dirty="yes"]')&&!confirm('当前大屏还未保存，确定离开吗？')){
        history.replaceState(null,'',e.oldURL)
        return
      }
      setRoute(fromHash());setMenu(false);window.scrollTo(0,0)
    }
    window.addEventListener('hashchange',change)
    return ()=>window.removeEventListener('hashchange',change)
  },[])
  useEffect(()=>{
    period.current=hours
    if(mode!=='ready')return
    refresh()
    const t=setInterval(()=>{if(!document.hidden)refresh()},6000)
    document.addEventListener('visibilitychange',refresh)
    return ()=>{clearInterval(t);document.removeEventListener('visibilitychange',refresh)}
  },[mode,hours])
  const navigate=useCallback((page,focus)=>{
    location.hash=page+(focus?'/'+focus:'')
    setMenu(false)
  },[])
  const clearFocus=useCallback(()=>{
    history.replaceState(null,'','#'+page)
    setRoute({page})
  },[page])
  const mutate=useCallback(async(path,body,method)=>{
    try{
      const result=await api(path,body,method)
      await refresh()
      return result
    }catch(e){notify(e.message);if(e.status===401)refresh();throw e}
  },[])
  async function logout(){
    if(document.querySelector('.be-root[data-dirty="yes"]')&&!confirm('大屏修改还未保存，确认退出？'))return
    try{
      await api('/logout',{})
      seq.current++
      setData(null);setMode('login');navigate('overview')
    }catch(e){notify(e.message)}
  }
  if(mode==='loading')return <div className="empty">{failed?<button className="btn" onClick={init}>连接失败，点击重试</button>:'正在连接平台…'}</div>
  if(mode!=='ready')return <Auth setup={mode==='setup'} onSuccess={init}/>
  const viewer=data.user.role==='viewer'
  const [title,,Page,group]=pages[page]
  const demo=data.devices.some(d=>d.demo)
  return <div className={'shell'+(fold?' fold':'')+(menu?' menuOpen':'')}>
    {menu&&<button className="veil" onClick={()=>setMenu(false)} aria-label="关闭菜单"/>}
    <aside>
      <Brand/>
      <nav>{Object.entries(pages).map(([key,[name,Icon,,section]],i)=><React.Fragment key={key}>
        {Object.values(pages)[i-1]?.[3]!==section&&<div className="sectionTitle">{section}</div>}
        <button onClick={()=>navigate(key)} title={name} className={page===key?'current':''}><Icon size={19}/><span>{name}</span>
          {key==='alerts'&&data.open>0&&<b>{data.open}</b>}
        </button>
      </React.Fragment>)}</nav>
      <div className="sideFoot"><RadioTower size={18}/><span>{failed?'数据连接异常':'数据服务已连接'}</span></div>
    </aside>
    <div className="work">
      <header>
        <div className="row">
          <button className="icon desktop" aria-label="折叠菜单" onClick={()=>setFold(!fold)}><PanelLeft size={18}/></button>
          <button className="icon mobile" aria-label="展开菜单" onClick={()=>setMenu(true)}><Menu size={20}/></button>
          <span className="crumb">{group} <ChevronRight size={13}/></span>{title}
        </div>
        <div className="row headRight">
          {demo&&<button className="demoTag" onClick={()=>navigate('settings')}><FlaskConical size={14}/>{data.simulation?'含模拟数据':'模拟已暂停'}</button>}
          <button className="icon bell" title="待处理告警" onClick={()=>navigate('alerts','open')}><Bell size={19}/>{data.open>0&&<i/>}</button>
          <button className="row identity" onClick={()=>navigate('settings')}><span><UserRound size={17}/></span><div>{data.user.username}<small>{viewer?'查看人员':'管理员'}</small></div></button>
          <button className="icon" title="退出登录" aria-label="退出登录" onClick={logout}><LogOut size={17}/></button>
        </div>
      </header>
      <main className="content">
        {failed&&<div className="err">与服务断开连接，当前显示上次获取的数据。正在重试…</div>}
        {!data.mqttPort&&<div className="err">MQTT 服务未运行，请检查端口配置。HTTP 接入仍可使用。</div>}
        <div className="between titleBar">
          <h2>{title}</h2>
          <div className="row">
            <button className="sync" title="刷新数据" onClick={refresh}><RefreshCw size={14}/> 更新于 {fmt(data.now).slice(11)}</button>
            {page==='overview'&&!viewer&&<button className="btn primary" onClick={()=>data.products.length?navigate('devices','new'):navigate('products')}><Plus size={17}/>{data.products.length?'新增设备':'管理产品'}</button>}
          </div>
        </div>
        <Page {...{data,viewer,focus,clearFocus,navigate,mutate,notify,refresh,hours,setHours,failed}}/>
      </main>
    </div>
  </div>
}
const toast=document.createElement('div')
toast.id='toast';toast.popover='manual';toast.setAttribute('role','status')
document.body.appendChild(toast)
createRoot(document.getElementById('root')).render(<App/>)
