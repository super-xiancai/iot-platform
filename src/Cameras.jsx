import {RecordingDialog,StopRecording} from './Recordings.jsx'
import {readFrames} from './frames.js'
import React,{useState,useEffect,useRef} from 'react'
import {Camera,Cctv,Maximize,Minimize,Grid2X2,Grid3X3,Square,Plus,Pencil,Trash2,Play,Pause,ChevronLeft,ChevronRight,RotateCw,VideoOff,MonitorPlay,FlaskConical} from 'lucide-react'
import {Modal,Badge,fmt} from './ui.jsx'
import './cameras.css'

const types={rtsp:'RTSP',mjpeg:'HTTP MJPEG',snapshot:'HTTP 快照',test:'本机测试图'}
const statuses={idle:['待播放','gray'],live:['播放中','green'],connecting:['连接中','blue'],error:['连接异常','red']}

export function CameraFeed({camera,slow=false,paused=false}){
  const [active,setActive]=useState(!document.hidden)
  const [loaded,setLoaded]=useState(false)
  const [error,setError]=useState(false)
  const [retry,setRetry]=useState(0)
  const image=useRef()
  const id=camera?.id
  useEffect(()=>{
    const change=()=>setActive(!document.hidden)
    document.addEventListener('visibilitychange',change)
    return ()=>document.removeEventListener('visibilitychange',change)
  },[])
  useEffect(()=>{
    const img=image.current
    if(!img||!id||!active||paused)return
    let timer,watchdog,alive=true,href
    const ctl=new AbortController()
    setLoaded(false);setError(false)
    function fail(){
      if(!alive||ctl.signal.aborted)return
      ctl.abort()
      setError(true)
      clearTimeout(timer)
      clearTimeout(watchdog)
      timer=setTimeout(()=>setRetry(v=>v+1),6000)
    }
    function show(blob){
      if(!alive||ctl.signal.aborted)return
      clearTimeout(watchdog)
      watchdog=setTimeout(fail,15000)
      const prev=href
      href=URL.createObjectURL(blob)
      img.src=href
      if(prev)URL.revokeObjectURL(prev)
    }
    async function load(){
      try{
        const endpoint='/api/cameras/'+id+(slow?'/snapshot':'/stream')
        const r=await fetch(endpoint,{signal:ctl.signal,cache:'no-store'})
        if(!r.ok)return fail()
        if(slow){
          show(await r.blob())
          if(alive)timer=setTimeout(load,1500)
        }else await readFrames(r,show)
      }catch{fail()}
    }
    img.onerror=fail
    img.onload=()=>{if(alive)setLoaded(true)}
    watchdog=setTimeout(fail,15000)
    load()
    return ()=>{
      alive=false;ctl.abort()
      clearTimeout(timer);clearTimeout(watchdog)
      img.onload=null;img.onerror=null;img.removeAttribute('src')
      if(href)URL.revokeObjectURL(href)
    }
  },[active,id,paused,slow,retry,camera?.revision,camera?.type])
  if(!camera)return <div className="cam-placeholder"><Cctv/>未绑定摄像头</div>
  const bad=error||(!loaded&&camera.status==='error')
  return <div className="cam-feed">
    <img key={[id,slow,retry,camera.revision,active,paused].join('-')} ref={image} alt={camera.name} style={{visibility:loaded&&!paused&&active&&!bad?'visible':'hidden'}}/>
    {(!loaded||bad||paused||!active)&&<div className="cam-placeholder">
      {bad?<VideoOff/>:<MonitorPlay/>}
      {paused||!active?'已暂停':bad?camera.error||'画面中断，正在重试':'正在连接…'}
      {bad&&!paused&&<button onClick={()=>setRetry(r=>r+1)}><RotateCw size={14}/> 重试</button>}
    </div>}
  </div>
}

export function DeviceCameras({cameras,deviceId,navigate,alertId}){
  const [choice,setChoice]=useState(null)
  const list=cameras.filter(c=>c.deviceId===deviceId)
  const camera=list.find(c=>c.id===choice)
  if(!list.length)return null
  return <div>
    <div className="between">
      <button type="button" className="link" onClick={()=>setChoice(camera?null:list[0].id)}>
        <Cctv size={16}/>{camera?'收起实时画面':'查看实时画面'} · {list.length} 路
      </button>
      <div className="row">
        <button type="button" className="link" onClick={()=>navigate('recordings',alertId?'alert-'+alertId:'device-'+deviceId)}>{alertId?'告警时段录像':'设备录像'}</button>
        {camera&&<button type="button" className="link" onClick={()=>navigate('cameras',camera.id)}>进入监控</button>}
      </div>
    </div>
    {camera&&<>
      <select style={{marginBlock:8}} aria-label="现场摄像头" value={camera.id} onChange={e=>setChoice(Number(e.target.value))}>
        {list.map(c=><option key={c.id} value={c.id}>{c.name}{c.type==='test'?' · 测试图':''}</option>)}
      </select>
      <div style={{position:'relative',aspectRatio:'16/9',overflow:'hidden',borderRadius:8,maxHeight:340,margin:'auto'}}><CameraFeed camera={camera}/></div>
      <small className="muted">当前为实时画面。历史录像需在录制完成后查看。</small>
    </>}
  </div>
}

function EditCamera({source,data,close,save,mutate,test=false}){
  const [type,setType]=useState(source?.type||(test?'test':'rtsp'))
  const [busy,setBusy]=useState(false)
  async function submit(e){
    e.preventDefault()
    if(busy)return
    const body=Object.fromEntries(new FormData(e.currentTarget))
    body.deviceId=Number(body.deviceId)||null
    if(!body.url?.trim())delete body.url
    setBusy(true)
    try{
      const result=await mutate(source?'/cameras/'+source.id:'/cameras',body,source?'PUT':'POST')
      save(result.id)
    }catch{}finally{setBusy(false)}
  }
  return <Modal title={source?'编辑摄像头':'添加摄像头'} onClose={()=>!busy&&close()}>
    <form className="stack" onSubmit={submit}>
      <div className="grid2">
        <label>名称<input name="name" maxLength={60} required defaultValue={source?.name||(test?'视频测试通道':'')} placeholder="一号车间入口"/></label>
        <label>接入方式<select name="type" value={type} onChange={e=>setType(e.target.value)}>{Object.entries(types).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
      </div>
      {type==='test'?<div className="ops-note">使用本机 FFmpeg 动态测试图，可验证解码、预览和抓拍，不访问外部摄像头。</div>:
        <label>视频地址<input type="password" name="url" key={type} required={!source||source.type!==type} autoComplete="new-password" spellCheck={false}
          placeholder={source?.type===type?'留空保留原地址及凭据':type==='rtsp'?'rtsp://用户名:密码@192.168.1.20:554/live':'http://192.168.1.20/'+(type==='mjpeg'?'stream':'snapshot.jpg')}/>
          <small className="muted">仅支持私有内网 IPv4。地址中的用户名和密码需按 URL 规则编码。保存后不再显示地址。</small>
        </label>}
      <label>安装位置（选填）<input name="location" maxLength={100} defaultValue={source?.location} placeholder="A 栋东侧"/></label>
      <label>关联设备（选填）<select name="deviceId" defaultValue={source?.deviceId||''}>
        <option value="">不关联</option>
        {[...data.devices].sort((a,b)=>a.id-b.id).map(d=><option key={d.id} value={d.id}>{d.name} · {d.serial}</option>)}
      </select></label>
      <div className="actions"><button className="btn" type="button" onClick={close} disabled={busy}>取消</button><button className="btn primary" disabled={busy}>保存并预览</button></div>
    </form>
  </Modal>
}

export default function Cameras({data,viewer,notify,mutate,navigate,focus,clearFocus}){
  const [layout,setLayout]=useState(1),[page,setPage]=useState(0)
  const [edit,setEdit]=useState(null),[paused,setPaused]=useState(false),[rotate,setRotate]=useState(false)
  const [full,setFull]=useState(false),[zoom,setZoom]=useState(null)
  const wall=useRef()
  const [recordTarget,setRecordTarget]=useState(null)
  const captures=new Map((data.recordings||[]).filter(r=>['recording','finalizing'].includes(r.status)).map(r=>[r.cameraId,r]))
  const cameras=[...data.cameras].sort((a,b)=>a.id-b.id)
  const pages=Math.max(1,Math.ceil(cameras.length/layout))
  const p=Math.min(page,pages-1)
  const enlarged=cameras.find(c=>c.id===zoom)
  const size=enlarged?1:layout
  function show(id){
    setLayout(1);setZoom(null);setPaused(false);setRotate(false)
    setPage(Math.max(0,cameras.filter(c=>c.id<Number(id)).length))
  }
  useEffect(()=>{
    if(focus){show(focus);clearFocus()}
  },[focus])
  useEffect(()=>{
    if(!rotate||paused||pages<=1||enlarged)return
    const t=setInterval(()=>setPage(i=>(i+1)%pages),15000)
    return ()=>clearInterval(t)
  },[pages,rotate,paused,!!enlarged])
  useEffect(()=>{
    const change=()=>setFull(document.fullscreenElement===wall.current)
    document.addEventListener('fullscreenchange',change)
    return ()=>document.removeEventListener('fullscreenchange',change)
  },[])
  async function toggleFull(){
    try{if(full)await document.exitFullscreen();else await wall.current.requestFullscreen()}
    catch{notify('请允许浏览器进入全屏')}
  }
  async function remove(c){
    if(!confirm('确定移除摄像头「'+c.name+'」？关联大屏将失去此画面。'))return
    try{await mutate('/cameras/'+c.id,{},'DELETE');notify('摄像头已移除')}catch{}
  }
  async function shot(c){
    try{
      const res=await fetch('/api/cameras/'+c.id+'/snapshot')
      if(!res.ok)throw Error('当前没有可抓拍的画面')
      const url=URL.createObjectURL(await res.blob())
      const link=document.createElement('a')
      link.href=url;link.download='CAM-'+c.id+'-'+Date.now()+'.jpg';link.click()
      setTimeout(()=>URL.revokeObjectURL(url),5000)
    }catch(e){notify(e.message)}
  }
  return <div className="stack">
    {!data.videoAvailable&&<div className="err">FFmpeg 不可用，请检查服务端的视频组件。</div>}
    {!!cameras.length&&<section ref={wall} className="cam-wall">
      <div className="between cam-head">
        <div className="row">
          <span className="cam-label">实时预览</span>
          {[[1,Square],[4,Grid2X2],[9,Grid3X3]].map(([n,Icon])=><button key={n} className={size===n?'sel':''} title={n+' 画面'} onClick={()=>{setZoom(null);setPage(0);setLayout(n)}}><Icon size={17}/>{n}</button>)}
          {size===9&&<small>轮询快照 · 约 1.5 秒</small>}
        </div>
        <div className="row">
          {enlarged?<button onClick={()=>setZoom(null)}>返回多画面</button>:pages>1&&<>
            <button title="上一组" onClick={()=>setPage((p+pages-1)%pages)}><ChevronLeft size={15}/></button>{p+1} / {pages}
            <button title="下一组" onClick={()=>setPage((p+1)%pages)}><ChevronRight size={15}/></button>
            <button className={rotate?'sel':''} onClick={()=>setRotate(!rotate)}>轮巡 15 秒</button>
          </>}
          <button title={paused?'继续播放':'暂停播放'} onClick={()=>setPaused(!paused)}>{paused?<Play size={16}/>:<Pause size={16}/>}</button>
          <button title="视频全屏" onClick={toggleFull}>{full?<Minimize size={16}/>:<Maximize size={16}/>}</button>
        </div>
      </div>
      <div className="cam-grid" style={{'--cols':Math.sqrt(size)}}>
        {Array.from({length:size},(_,i)=>{
          const c=enlarged||cameras[p*layout+i]
          if(!c)return <div className="cam-empty" key={'empty'+i}><Cctv size={25}/></div>
          const device=data.devices.find(d=>d.id===c.deviceId)
          return <div className="cam-tile" key={c.id} onDoubleClick={()=>layout>1?setZoom(enlarged?null:c.id):toggleFull()}>
            <CameraFeed camera={c} paused={paused} slow={size===9}/>
            <div className="cam-caption"><span>CH {String(c.id).padStart(2,'0')}</span>{c.name}
              {c.type==='test'&&<small>测试图</small>}{captures.has(c.id)&&<small className="rc-indicator">● 录制中</small>}</div>
            <div className="cam-bottom between">
              <span>{device?device.name+(device.online?' · 在线':' · 离线'):c.location}</span>
              <div className="row"><button title="抓拍" disabled={paused} onClick={()=>shot(c)}><Camera size={16}/></button>
                {layout>1&&<button title="切换单画面" onClick={()=>setZoom(enlarged?null:c.id)}><Maximize size={15}/></button>}
              </div>
            </div>
          </div>
        })}
      </div>
    </section>}
    <section className="panel">
      <div className="toolbar"><h3>摄像头管理 · {cameras.length}</h3>
        <div className="row">
          <button className="btn" onClick={()=>navigate('recordings')}><MonitorPlay size={16}/>录像回放</button>
          {!viewer&&<><button className="btn" onClick={()=>setEdit({test:true})}><FlaskConical size={16}/>本机测试</button><button className="btn primary" onClick={()=>setEdit({})}><Plus size={16}/>添加摄像头</button></>}
        </div>
      </div>
      {!cameras.length?<div className="empty cam-welcome"><Cctv size={40}/><h3>尚未接入监控画面</h3>
        <p>支持 RTSP、HTTP MJPEG 和 HTTP 快照。{!viewer&&'没有摄像头时，可先添加本机测试图。'}</p></div>:
        <div className="table-wrap"><table><thead><tr><th>名称 / 位置</th><th>来源</th><th>关联设备</th><th>视频状态</th><th>最近画面</th><th>操作</th></tr></thead>
          <tbody>{cameras.map(c=>{
            const d=data.devices.find(d=>d.id===c.deviceId)
            const [label,tone]=statuses[c.status]||statuses.idle
            return <tr key={c.id}><td>{c.name}<div className="muted">{c.location}</div></td><td>{types[c.type]}</td>
              <td>{d?<button className="link" onClick={()=>navigate('devices',d.id)}>{d.name}</button>:'—'}</td>
              <td title={c.error}><Badge tone={tone}>{label}</Badge></td><td>{fmt(c.lastFrameAt)}</td>
              <td><div className="row"><button className="link" onClick={()=>show(c.id)}>预览</button>
                <button className="link" onClick={()=>navigate('recordings','camera-'+c.id)}>回放</button>
                {!viewer&&captures.has(c.id)&&<StopRecording row={captures.get(c.id)} mutate={mutate} notify={notify}/>}
                {!viewer&&!captures.has(c.id)&&<><button className="link" onClick={()=>setRecordTarget(c)} disabled={!data.videoAvailable}>录像</button>
                  <button className="link" onClick={()=>setEdit({source:c})}><Pencil size={13}/>编辑</button>
                  <button className="icon" aria-label="删除摄像头" onClick={()=>remove(c)}><Trash2 size={15}/></button></>}</div></td></tr>
          })}</tbody></table></div>}
    </section>
    {recordTarget&&<RecordingDialog camera={recordTarget} cameras={[recordTarget]} mutate={mutate} notify={notify} close={()=>setRecordTarget(null)}/>}
    {edit&&<EditCamera {...edit} data={data} mutate={mutate} close={()=>setEdit(null)} save={id=>{setEdit(null);show(id);notify('摄像头已保存')}}/>}
  </div>
}

