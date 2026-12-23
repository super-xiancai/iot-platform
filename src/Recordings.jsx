import React,{useState,useRef,useEffect} from 'react'
import {CircleDot,Film,Download,Play,HardDrive,Trash2,Video,Clock3,Square,TriangleAlert,CalendarDays} from 'lucide-react'
import {Badge,fmt,Modal} from './ui.jsx'
import {RecordTable,SearchBox,matches,useTask} from './Rules.jsx'
import './recordings.css'

const states={recording:['录制中','red'],finalizing:['保存中','blue'],ready:['可回放','green'],failed:['未完成','gray']}
const size=bytes=>bytes>=2**30?(bytes/2**30).toFixed(2)+' GiB':bytes>=2**20?(bytes/2**20).toFixed(1)+' MiB':Math.round(bytes/1024)+' KiB'
const duration=seconds=>Math.floor(seconds/60)+':'+String(Math.floor(seconds%60)).padStart(2,'0')
const active=row=>['recording','finalizing'].includes(row.status)
export const coversAlert=(row,alert)=>alert&&row.deviceId===alert.deviceId&&row.startedAt<=alert.createdAt&&alert.createdAt<=(row.endedAt??Date.now())
const media=row=>'/api/recordings/'+row.id+'/media'

export function RecordingDialog({camera,cameras,mutate,notify,close,open}){
  const [seconds,setSeconds]=useState('60')
  const [id,setId]=useState(camera?.id??cameras[0]?.id)
  const [busy,run]=useTask()
  const target=cameras.find(c=>c.id===id)
  function submit(e){
    e.preventDefault()
    if(!target)return
    run(async()=>{
      await mutate('/recordings',{cameraId:id,seconds:Number(seconds),revision:target.revision})
      close()
      open?.(id)
      notify('录像任务已启动，可在录像回放页查看进度')
    })
  }
  return <Modal title="启动录像" width={480} onClose={()=>!busy&&close()}>
    <form onSubmit={submit} className="stack">
      <label>摄像头<select name="camera" disabled={!!camera} value={target?.id||''} onChange={e=>setId(Number(e.target.value))}>
        {!target&&<option value="">请选择可录制的摄像头</option>}
        {cameras.map(c=><option key={c.id} value={c.id}>CH {String(c.id).padStart(2,'0')} · {c.name}{c.type==='test'?'（测试图）':''}</option>)}
      </select></label>
      <label>录制时长（秒）<input required type="number" min="5" max="900" step="1" value={seconds} onChange={e=>setSeconds(e.target.value)}/></label>
      <div className="row rc-presets">{[[15,'15 秒'],[60,'1 分钟'],[300,'5 分钟'],[900,'15 分钟']].map(([n,label])=>
        <button type="button" key={n} className="btn small" aria-pressed={Number(seconds)===n} onClick={()=>setSeconds(String(n))}>{label}</button>)}</div>
      <div className="ops-note"><Film size={16}/><span>将录制无声 WebM 视频，保存在服务端。关闭页面后仍会录至时限。所有登录账号均可回放和下载。</span></div>
      {target?.type!=='test'&&<span className="muted">请确认你有权录制此区域，并遵守公司的录像管理规定。</span>}
      <div className="actions"><button type="button" className="btn" disabled={busy} onClick={close}>取消</button>
        <button className="btn primary" disabled={busy||!target}><CircleDot size={16}/>开始录像</button></div>
    </form>
  </Modal>
}

export function StopRecording({row,mutate,notify}){
  const [busy,run]=useTask()
  return <button type="button" className="link rc-stop" disabled={busy||row.status==='finalizing'}
    onClick={()=>run(async()=>{
      const result=await mutate('/recordings/'+row.id+'/stop',{})
      notify(result.status==='ready'?'录像已保存':result.message||'未能保存录像')
    })}><Square size={13}/>{busy||row.status==='finalizing'?'保存中':'停止录像'}</button>
}

function DownloadClip({row}){
  return <a className="link rc-download" href={media(row)+'?download=1'} download><Download size={14}/>下载</a>
}

function Playback({row,alerts,close,initial}){
  const ref=useRef(null)
  const [error,setError]=useState(false)
  const events=alerts.filter(a=>coversAlert(row,a)).sort((a,b)=>a.createdAt-b.createdAt)
  function seek(a){
    const video=ref.current
    if(!video||!a||!Number.isFinite(video.duration))return
    video.currentTime=Math.max(0,Math.min((a.createdAt-row.startedAt)/1000,video.duration-.1))
    video.play().catch(()=>{})
  }
  return <Modal width={860} title={'录像回放 · '+row.cameraName} onClose={close}>
    <div className="stack rc-player">
      <div className="between">
        <span>{fmt(row.startedAt)} 至 {fmt(row.endedAt)}</span>
        <Badge tone="blue">{row.source==='test'?'本机测试图':row.source.toUpperCase()}</Badge>
      </div>
      <video ref={ref} controls autoPlay muted playsInline preload="metadata" onError={()=>setError(true)}
        src={media(row)} onLoadedMetadata={()=>seek(initial)}/>
      {error&&<div role="alert" className="err">无法播放，请检查登录状态、浏览器 WebM 支持与服务器上的录像文件。</div>}
      <div className="between">
        <span className="muted">{row.deviceName||'未关联设备'}　{size(row.bytes)}　录制人 {row.username}</span>
        {!error&&<DownloadClip row={row}/>}
      </div>
      {!!events.length&&<div className="rc-events">
        <b>录制期间的设备告警 · {events.length}</b>
        {events.map(a=><button key={a.id} className="row" disabled={error} onClick={()=>seek(a)}>
          <TriangleAlert size={15}/><span>{fmt(a.createdAt).slice(11)}</span>{a.name}<Play size={13}/></button>)}
        <small className="muted">按服务端触发时间近似定位，网络与相机延迟可能影响同步。</small>
      </div>}
    </div>
  </Modal>
}

function Elapsed({row}){
  const [now,setNow]=useState(Date.now())
  useEffect(()=>{
    if(!active(row))return
    const t=setInterval(()=>setNow(Date.now()),1000)
    return ()=>clearInterval(t)
  },[row.status])
  if(row.status==='failed')return '—'
  if(row.status==='ready')return duration(Math.max(1,Math.round(row.frames/8)))
  return <span>{duration(Math.min(Math.max(0,(now-row.startedAt)/1000),row.seconds))} / {duration(row.seconds)}</span>
}

export default function Recordings({data,viewer,mutate,notify,navigate,focus,clearFocus}){
  const {recordings:rows,recordingStorage:storage}=data
  const [query,setQuery]=useState(''),[camera,setCamera]=useState(''),[device,setDevice]=useState('')
  const [status,setStatus]=useState(''),[day,setDay]=useState(''),[event,setEvent]=useState('')
  const [dialog,setDialog]=useState(null),[playing,setPlaying]=useState(null)
  const [busy,run]=useTask()
  const current=rows.find(r=>r.id===playing)
  const recording=rows.filter(active)
  const choices=data.cameras.filter(c=>!recording.some(r=>r.cameraId===c.id))
  const cameras=new Map(rows.map(r=>[r.cameraId,r.cameraName]))
  const devices=new Map(rows.filter(r=>r.deviceId).map(r=>[r.deviceId,r.deviceName]))
  for(const d of data.devices)devices.set(d.id,d.name)
  for(const c of data.cameras)cameras.set(c.id,c.name)
  const alerts=[...new Map([...data.alerts,...data.pendingAlerts].map(a=>[a.id,a])).values()]
  const target=alerts.find(a=>String(a.id)===event)
  function reset(){
    setQuery('');setCamera('');setDevice('');setStatus('');setDay('');setEvent('')
  }
  useEffect(()=>{
    if(!focus)return
    reset()
    const [type,id]=String(focus).split('-')
    if(type==='alert')setEvent(id)
    if(type==='device')setDevice(id)
    if(type==='camera')setCamera(id)
    clearFocus()
  },[focus,clearFocus])
  const filtered=rows.filter(r=>(!camera||r.cameraId===Number(camera))&&(!device||r.deviceId===Number(device))
    &&(!status||r.status===status)&&(!day||(fmt(r.startedAt).slice(0,10)<=day&&fmt(r.endedAt||r.startedAt).slice(0,10)>=day))
    &&(!event||coversAlert(r,target))&&matches(query,r.cameraName,r.deviceName,r.location,r.username))
  const filters=!!(camera||device||query||day||status||event)
  const actions=recording.length<storage.channels&&choices.length>0&&data.videoAvailable
  function remove(row){
    if(!confirm('确认永久删除「'+row.cameraName+'」于 '+fmt(row.startedAt)+' 的录像记录及文件？'))return
    run(async()=>{await mutate('/recordings/'+row.id,{},'DELETE');notify('已删除录像')})
  }
  return <div className="rc-page stack">
    <section className="panel toolbar">
      <div className="row rc-summary">
        <div><CircleDot size={17}/><strong>{recording.length}</strong><span>正在录制</span></div>
        <div><Film size={17}/><strong>{rows.filter(r=>r.status==='ready').length}</strong><span>可回放</span></div>
        <div><HardDrive size={17}/><strong>{size(storage.used)}</strong><span>/ {size(storage.quota)}</span></div>
      </div>
      <div className="row">
        <button className="btn" onClick={()=>navigate('cameras')}><Video size={16}/>实时监控</button>
        {!viewer&&<button className="btn primary" disabled={!actions} onClick={()=>setDialog('add')}><CircleDot size={16}/>启动录像</button>}
      </div>
    </section>
    {!viewer&&!actions&&<div className="ops-note"><Clock3 size={16}/>{!data.videoAvailable?'服务端未检测到 FFmpeg。':!data.cameras.length?'请先在视频监控中添加摄像头，或添加本机测试图。':'当前通道正在录制或并发已满，待保存后可启动新任务。'}</div>}
    {event&&<div className="panel toolbar">
      <div className="row"><TriangleAlert size={17}/>{target?target.name+' · '+fmt(target.createdAt)+' · 仅显示覆盖告警时刻的录像':'当前告警已不在最近记录中'}</div>
      <button className="link" onClick={reset}>查看全部录像</button>
    </div>}
    <section className="panel ops">
      <div className="toolbar">
        <div className="row ops-filters">
          <SearchBox value={query} onChange={setQuery} placeholder="搜索通道、设备、位置或录制人"/>
          <select aria-label="筛选摄像头" value={camera} onChange={e=>setCamera(e.target.value)}>
            <option value="">全部摄像头</option>{[...cameras].map(([id,name])=><option key={id} value={id}>{name} · #{id}</option>)}
          </select>
          <select aria-label="筛选关联设备" value={device} onChange={e=>setDevice(e.target.value)}>
            <option value="">全部关联设备</option>{[...devices].map(([id,name])=><option key={id} value={id}>{name}</option>)}
          </select>
          <select aria-label="筛选录像状态" value={status} onChange={e=>setStatus(e.target.value)}>
            <option value="">全部状态</option>{Object.entries(states).map(([id,[name]])=><option key={id} value={id}>{name}</option>)}
          </select>
          <input type="date" aria-label="录像日期" value={day} onChange={e=>setDay(e.target.value)}/>
          {filters&&<button className="link" onClick={reset}>重置</button>}
        </div>
      </div>
      <RecordTable key={JSON.stringify([camera,device,query,day,status,event])}
        headers={['通道 / 位置','关联设备','开始时间 / 录制人','时长 / 大小','状态','操作']}
        rows={filtered} empty={event?'未找到覆盖该告警时刻的录像。请检查通道绑定和录制时段。':viewer?'暂无录像':'暂无录像。点击「启动录像」手动录制，结束后可回放和下载。'}
        reset={filters?reset:null} render={r=>{
          const [label,tone]=states[r.status]
          const count=alerts.filter(a=>coversAlert(r,a)).length
          return [
            <><strong>{r.cameraName}</strong><div className="ops-sub">CH {r.cameraId} · {r.source==='test'?'测试图':r.location||r.source.toUpperCase()}</div></>,
            <>{data.devices.some(d=>d.id===r.deviceId)?<button className="link" onClick={()=>navigate('devices',r.deviceId)}>{r.deviceName}</button>:r.deviceName||'—'}
              {!!count&&<div className="ops-sub ops-warning">{count} 条同期告警</div>}</>,
            <><span className="ops-time">{fmt(r.startedAt)}</span><div className="ops-sub">{r.username}</div></>,
            <><Elapsed row={r}/>{r.bytes>0&&<div className="ops-sub">{size(r.bytes)}</div>}</>,
            <><Badge tone={tone}>{label}</Badge>{r.message&&<div className="ops-sub">{r.message}</div>}</>,
            <div className="row">
              {r.status==='ready'&&<><button className="link" onClick={()=>setPlaying(r.id)}><Play size={14}/>回放</button><DownloadClip row={r}/></>}
              {active(r)&&!viewer&&<StopRecording row={r} mutate={mutate} notify={notify}/>}
              {active(r)&&viewer&&<button className="link" onClick={()=>navigate('cameras',r.cameraId)}>实时画面</button>}
              {!active(r)&&!viewer&&<button title="删除录像" className="icon" disabled={busy} onClick={()=>remove(r)}><Trash2 size={15}/></button>}
              {r.status==='failed'&&viewer&&'—'}
            </div>
          ]
        }}/>
    </section>
    <div className="row rc-hint"><CalendarDays size={14}/>手动录制 · 最多同时 {storage.channels} 路 · 每段上限 {size(storage.clip)} · 共 {rows.length} / {storage.rows} 条记录 · 不自动覆盖</div>
    {dialog&&<RecordingDialog cameras={choices} mutate={mutate} notify={notify} close={()=>setDialog(null)} open={reset}/>}
    {current&&<Playback row={current} alerts={alerts} initial={target} close={()=>setPlaying(null)}/>}
  </div>
}
