import React,{useRef,useState} from 'react'
import {ArrowRight,CheckCircle2,CloudUpload,FileUp,HardDrive,Info,Package,Send,ShieldCheck} from 'lucide-react'
import {Badge,fmt,Modal} from './ui.jsx'
import {DeviceLink,matches,RecordTable,SearchBox,useTask} from './Rules.jsx'
import './ota.css'

const labels={
  pending:['待领取','gray'],downloading:['传输中','blue'],verified:['已验包','blue'],
  success:['设备确认成功','green'],failed:['升级失败','red'],cancelled:['已撤销','gray'],expired:['已过期','orange']
}
const active=j=>['pending','downloading','verified'].includes(j.status)
const size=n=>n<1024?n+' B':n<1048576?(n/1024).toFixed(1)+' KiB':+(n/1048576).toFixed(2)+' MiB'
const eligible=(d,f)=>!d.demo&&d.protocol==='HTTP'&&d.productId===f?.productId
const short=d=>d.slice(0,10)+'…'+d.slice(-6)

function Status({job}){
  const [label,tone]=labels[job.status]
  return <Badge tone={tone}>{label}</Badge>
}

function UploadForm({products,limits,close,refresh,notify,saved}){
  const [busy,setBusy]=useState(false)
  const [file,setFile]=useState(null)
  const [digest,setDigest]=useState('')
  const [error,setError]=useState('')
  const seq=useRef(0)
  async function choose(f){
    const turn=++seq.current
    setError('');setDigest('');setFile(null)
    if(!f)return
    if(!f.size||f.size>limits.maxFile)return setError('文件大小应为 1 字节至 '+size(limits.maxFile))
    if(f.name.length>120)return setError('文件名不能超过 120 个字符')
    if(limits.used+f.size>limits.maxBytes)return setError('固件库空间不足，请清理闲置版本')
    if(!window.crypto?.subtle)return setError('请使用 HTTPS 或在本机 127.0.0.1 上计算校验值')
    setFile(f)
    try{
      const buf=await crypto.subtle.digest('SHA-256',await f.arrayBuffer())
      if(turn===seq.current)setDigest(Array.from(new Uint8Array(buf),n=>n.toString(16).padStart(2,'0')).join(''))
    }catch{if(turn===seq.current)setError('文件读取失败，请重新选择')}
  }
  async function upload(e){
    e.preventDefault()
    if(busy||!file||!digest)return
    const form=new FormData(e.currentTarget)
    const query=new URLSearchParams({productId:form.get('productId'),version:form.get('version').trim(),name:file.name,sha256:digest})
    setBusy(true)
    setError('')
    try{
      const r=await fetch('/api/ota/firmware?'+query,{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:file})
      const result=await r.json()
      if(!r.ok)throw Error(result.error||'上传失败')
      await refresh()
      saved()
      notify('固件已入库，尚未发布')
    }catch(e){setError(e.message||'上传失败，请重试')}
    finally{setBusy(false)}
  }
  return <Modal title="上传固件" width={560} onClose={()=>!busy&&close()}>
    <form className="stack" onSubmit={upload}>
      <div className="grid2">
        <label>所属产品<select name="productId" required disabled={busy}>
          <option value="">请选择实际产品</option>
          {products.map(p=><option value={p.id} key={p.id}>{p.name}</option>)}
        </select></label>
        <label>固件版本<input name="version" required maxLength={48} disabled={busy} placeholder="如 1.2.0"
          pattern="[A-Za-z0-9][A-Za-z0-9._+\-]{0,47}" title="字母或数字开头，可含点、下划线、加号和短横线"/></label>
      </div>
      <label className="ota-file"><FileUp size={24}/><strong>选择固件包</strong>
        <input type="file" aria-label="固件文件" required onChange={e=>choose(e.target.files?.[0])} disabled={busy}/>
        <span>{file?size(file.size):'单包最多 '+size(limits.maxFile)+'，文件名最多 120 个字符'}</span>
      </label>
      {file&&<div className="ota-digest"><b>SHA-256</b><code>{digest||'正在校验…'}</code></div>}
      <div className="ops-note"><ShieldCheck size={16}/>上传后服务端将再次校验摘要。固件需来自可信来源，设备需独立验证固件签名。</div>
      {error&&<div role="alert" className="err">{error}</div>}
      <div className="actions">
        <button type="button" className="btn" onClick={close} disabled={busy}>取消</button>
        <button className="btn primary" disabled={busy||!digest}>{busy?'正在上传…':'校验并入库'}</button>
      </div>
    </form>
  </Modal>
}

function Publish({firmware:f,data,mutate,close,done}){
  const [query,setQuery]=useState('')
  const [selected,setSelected]=useState([])
  const [hours,setHours]=useState(24)
  const [review,setReview]=useState(false)
  const [confirmed,setConfirmed]=useState(false)
  const [busy,run]=useTask()
  const targets=data.devices.filter(d=>eligible(d,f)).sort((a,b)=>a.id-b.id)
  const blocked=new Set(data.ota.jobs.filter(active).map(j=>j.deviceId))
  const chosen=targets.filter(d=>selected.includes(d.id))
  const stale=!data.ota.versions.some(v=>v.id===f.id&&v.productId===f.productId)||
    chosen.length!==selected.length||selected.some(id=>blocked.has(id))
  function toggle(id){
    setSelected(prev=>prev.includes(id)?prev.filter(v=>v!==id):[...prev,id])
  }
  async function submit(){
    if(stale||!confirmed||!review||!selected.length||busy)return
    await run(async()=>{
      const result=await mutate('/ota/jobs',{firmwareId:f.id,deviceIds:selected,hours,confirmed,sha256:f.sha256})
      done(result.ids.length)
    })
  }
  return <Modal title={review?'确认发布范围':'发布升级任务'} width={610} onClose={()=>!busy&&close()}>
    <div className="stack">
      <dl className="ops-details">
        <dt>产品</dt><dd>{data.products.find(p=>p.id===f.productId)?.name||f.productName}</dd>
        <dt>目标版本</dt><dd><strong>{f.version}</strong> · {size(f.bytes)} · {f.name}</dd>
        {review&&<><dt>文件摘要</dt><dd className="ota-digest"><code>{f.sha256}</code></dd>
          <dt>任务期限</dt><dd>发布后 {hours} 小时有效</dd></>}
      </dl>
      {review?<div className="ota-review">
        <strong>发布给 {chosen.length} 台设备</strong>
        <div className="ota-targets">{chosen.map(d=><div className="between" key={d.id}>
          <span>{d.name} · {d.serial}</span><Badge tone={d.online?'green':'gray'}>{d.online?'在线':'离线'}</Badge>
        </div>)}</div>
      </div>:<>
        <div className="between"><strong>选择 HTTP 设备 · 已选 {selected.length} / 50</strong>
          <SearchBox value={query} onChange={setQuery} placeholder="设备名或编号"/></div>
        <div className="ota-targets">
          {targets.filter(d=>matches(query,d.name,d.serial,d.location)).map(d=>{
            const checked=selected.includes(d.id)
            return <label key={d.id}><input type="checkbox" checked={checked}
              disabled={!checked&&(blocked.has(d.id)||selected.length>=50)}
              onChange={()=>toggle(d.id)}/><span>{d.name} · {d.serial}</span>
              <Badge tone={blocked.has(d.id)?'orange':d.online?'green':'gray'}>{blocked.has(d.id)?'已有任务':d.online?'在线':'离线'}</Badge>
            </label>
          })}
          {!targets.length?<p>请先为此产品注册非模拟 HTTP 设备。</p>:
            !targets.some(d=>matches(query,d.name,d.serial,d.location))&&<p>没有匹配的设备</p>}
        </div>
        <label>有效期<select value={hours} onChange={e=>setHours(Number(e.target.value))}>
          {[1,6,12,24,48,72,168].map(n=><option value={n} key={n}>{n} 小时</option>)}
        </select></label>
      </>}
      {stale&&<div className="err">固件或设备状态已变化，请重新选择目标。</div>}
      <div className="ops-note ops-caution"><Info size={16}/>
        <span>设备需实现 OTA 拉取与回执协议。离线设备上线后可在有效期内领取任务。撤销不能收回已下载的数据或回滚已执行的操作。</span>
      </div>
      {review&&<label className="ota-confirm"><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/>
        已核对设备范围、硬件兼容性、固件签名验证及升级时机</label>}
      <div className="actions"><button className="btn" disabled={busy} onClick={()=>{if(review){setReview(false);setConfirmed(false)}else close()}}>
        {review?'返回修改':'取消'}</button>
        {review?<button className="btn primary" onClick={submit} disabled={!confirmed||stale||busy}><Send size={15}/>确认发布</button>:
          <button className="btn primary" disabled={!selected.length||stale} onClick={()=>setReview(true)}>核对发布<ArrowRight size={15}/></button>}
      </div>
    </div>
  </Modal>
}

function Detail({entry,job,close}){
  return <Modal title={job?'升级任务 #'+entry.id:'固件详情'} onClose={close} width={520}>
    <dl className="ops-details">
      {job&&<><dt>设备</dt><dd>{entry.deviceName} · {entry.serial}</dd><dt>任务状态</dt><dd><Status job={entry}/></dd></>}
      <dt>产品</dt><dd>{entry.productName}</dd>
      <dt>固件版本</dt><dd>{entry.version} · {size(entry.bytes)}</dd>
      {!job&&<><dt>文件名</dt><dd>{entry.name}</dd></>}
      <dt>SHA-256</dt><dd className="ota-digest"><code>{entry.sha256}</code></dd>
      {entry.username&&<><dt>操作人</dt><dd>{entry.username}</dd></>}
      <dt>{job?'发布':'上传'}时间</dt><dd>{fmt(entry.createdAt)}</dd>
      {job&&<>
        <dt>更新时间</dt><dd>{fmt(entry.updatedAt)}</dd>
        <dt>有效期至</dt><dd>{fmt(entry.expiresAt)}</dd>
        <dt>下载进度</dt><dd>{entry.progress}%</dd>
        <dt>说明</dt><dd>{entry.message||'暂无附加说明'}</dd>
      </>}
    </dl>
    <div className="actions"><button className="btn" onClick={close}>关闭</button></div>
  </Modal>
}

export default function Ota({data,mutate,navigate,viewer,notify,refresh}){
  const {versions,jobs,activeCount,used,maxBytes,maxFile,maxVersions}=data.ota
  const [tab,setTab]=useState('files')
  const [filter,setFilter]=useState('')
  const [query,setQuery]=useState('')
  const [dialog,setDialog]=useState(null)
  const [busy,run]=useTask()
  const files=tab==='files'
  const products=data.products.filter(p=>!p.demo)
  const devices=new Map(data.devices.map(d=>[d.id,d]))
  const productName=f=>products.find(p=>p.id===f.productId)?.name||f.productName
  const rows=files?versions.filter(f=>matches(query,f.name,productName(f),f.version,f.sha256)):
    jobs.filter(j=>(filter==='active'?active(j):!filter||j.status===filter)&&matches(query,j.serial,j.deviceName,j.productName,j.version))
  const close=()=>setDialog(null)
  function selectTab(t){setTab(t);setQuery('');setFilter('')}
  function remove(f){
    if(!confirm('删除固件「'+productName(f)+' · '+f.version+'」？历史任务将保留，文件删除后不可恢复。'))return
    run(async()=>{await mutate('/ota/firmware/'+f.id,{},'DELETE');notify('固件已删除')})
  }
  function cancel(j){
    if(!confirm('撤销 '+j.serial+' 的 '+j.version+' 任务？设备已下载的数据无法收回，正在执行的操作也不会回滚。'))return
    run(async()=>{await mutate('/ota/jobs/'+j.id+'/cancel',{});notify('已撤销任务')})
  }
  return <div className="stack ota">
    <section className="panel ota-summary">
      <div><span className="ota-icon"><Package/></span><div><span>固件版本</span><strong>{versions.length}</strong><small> / {maxVersions}</small></div></div>
      <div><span className="ota-icon"><CheckCircle2/></span><div><span>进行中任务</span><strong>{activeCount}</strong></div></div>
      <div><span className="ota-icon"><HardDrive/></span><div><span>已用容量</span><strong>{size(used)}</strong><small> / {size(maxBytes)}</small>
        <progress max={maxBytes} value={used}/></div></div>
    </section>
    <section className="panel ops">
      <div className="toolbar">
        <div className="ops-tabs">
          <button aria-pressed={files} onClick={()=>selectTab('files')}>固件库</button>
          <button aria-pressed={!files} onClick={()=>selectTab('jobs')}>升级任务</button>
        </div>
        <div className="row ops-filters">
          <SearchBox value={query} onChange={setQuery} placeholder={files?'搜索产品、版本或文件':'搜索设备、产品或版本'}/>
          {!files&&<select aria-label="任务状态" value={filter} onChange={e=>setFilter(e.target.value)}>
            <option value="">全部状态</option><option value="active">进行中</option>
            {Object.entries(labels).map(([k,v])=><option key={k} value={k}>{v[0]}</option>)}
          </select>}
          {files&&!viewer&&(products.length?<button className="btn primary" onClick={()=>setDialog({type:'upload'})}>
            <CloudUpload size={17}/>上传固件</button>:<button className="btn primary" onClick={()=>navigate('products')}>先创建产品</button>)}
        </div>
      </div>
      {files?<RecordTable key={'files'+query} headers={['产品 / 版本','文件','SHA-256','入库时间','操作']} rows={rows}
        empty={viewer?'暂无固件':products.length?'上传对应产品的固件包后，即可选择设备发布任务。':'请先创建非模拟产品，并为其注册 HTTP 设备。'}
        reset={query?()=>setQuery(''):null} render={f=>[
          <><strong>{productName(f)}</strong><div className="ops-sub">{f.version} {!f.productId&&' · 产品已删除'}</div></>,
          <>{f.name}<div className="ops-sub">{size(f.bytes)}</div></>,
          <code title={f.sha256}>{short(f.sha256)}</code>,<span className="ops-time">{fmt(f.createdAt)}</span>,
          <div className="row"><button className="link" onClick={()=>setDialog({type:'detail',entry:f})}>详情</button>
            {!viewer&&<><button className="link" disabled={!f.productId} onClick={()=>setDialog({type:'publish',entry:f})}>发布任务</button>
              <button className="link ops-remove" disabled={busy} onClick={()=>remove(f)}>删除</button></>}</div>
        ]}/>:<RecordTable key={'jobs'+query+filter} headers={['设备','产品 / 版本','状态','下载进度','更新时间','操作']} rows={rows}
          reset={query||filter?()=>selectTab('jobs'):null} empty="暂无升级任务" limited={jobs.length-activeCount>=500&&'所有进行中任务和最近 500 条已结束任务'}
          render={j=>[
            devices.has(j.deviceId)?<DeviceLink device={devices.get(j.deviceId)} navigate={navigate}/>:<>{j.serial} · 已删除</>,
            <>{j.productName}<div className="ops-sub">{j.version}</div></>,
            <Status job={j}/>,<div className="row"><progress max="100" value={j.progress}/>{j.progress}%</div>,
            <span className="ops-time">{fmt(j.updatedAt)}</span>,
            <div className="row"><button className="link" onClick={()=>setDialog({type:'job',entry:j})}>详情</button>
              {!viewer&&active(j)&&<button className="link ops-remove" disabled={busy} onClick={()=>cancel(j)}>撤销</button>}</div>
          ]}/>}
    </section>
    <div className="ops-note"><Info size={16}/>{files?
      '仅支持实现拉取协议的 HTTP 设备。单个文件上限 '+size(maxFile)+'。上传与发布分开操作，平台不执行固件。':
      '下载进度和最终结果来自设备回执。已验包表示设备确认文件校验通过，只有上报目标版本后才显示成功。'}</div>
    {dialog?.type==='upload'&&<UploadForm products={products} limits={data.ota} close={close} refresh={refresh} notify={notify}
      saved={()=>{selectTab('files');close()}}/>}
    {dialog?.type==='publish'&&<Publish firmware={dialog.entry} data={data} mutate={mutate} close={close}
      done={n=>{close();selectTab('jobs');notify('已发布 '+n+' 条升级任务')}}/>}
    {['detail','job'].includes(dialog?.type)&&<Detail job={dialog.type==='job'} close={close}
      entry={dialog.type==='job'?jobs.find(j=>j.id===dialog.entry.id)||dialog.entry:dialog.entry}/>}
  </div>
}
