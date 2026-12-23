import React,{useEffect,useLayoutEffect,useRef,useState} from 'react'
import {Pencil,Save,Maximize,Minimize,Undo2,Redo2,Copy,Trash2,ArrowUpToLine,ArrowDownToLine,Check,Eye,Plus,Link2} from 'lucide-react'
import {api,Modal} from './ui.jsx'
import {kinds,metrics,fieldsFor,ordered,widget,template,Readout,uid,bound,palette} from './widgets.jsx'
import './boards.css'

const themes={ocean:'深海蓝',graphite:'石墨黑',light:'云雾白'}
const modes={overview:'生产运行总览',plant:'供水系统工艺监测',wall:'现场视频联动',empty:'空白画布'}
const clamp=(x,min,max)=>Math.min(max,Math.max(min,x))
const snap=x=>Math.round(x/10)*10
function fit(w){
  const width=clamp(Math.round(w.width),w.type==='pipe'?60:120,1440)
  const height=clamp(Math.round(w.height),w.type==='pipe'?20:60,810)
  return {...w,width,height,x:clamp(Math.round(w.x),0,1440-width),y:clamp(Math.round(w.y),0,810-height)}
}

function Inspector({selected:w,update,data,arrange,duplicate,remove}){
  if(!w)return <div className="be-options muted">从组件库添加组件，或点击画布上的组件进行设置。</div>
  const fields=fieldsFor(data,data.devices.find(d=>d.id===w.deviceId))
  const bind=bound.includes(w.type)||w.type==='pipe'
  const number=fields.find(f=>f.key===w.key)?.type==='number'
  const changeDevice=value=>{
    const d=data.devices.find(d=>d.id===Number(value))
    const fs=fieldsFor(data,d)
    const prefer=['pipe','motor'].includes(w.type)?'boolean':'number'
    update({deviceId:d?.id||null,key:(fs.find(f=>f.type===prefer)||fs[0])?.key||''})
  }
  return <div className="be-options">
    <div className="between"><b>{kinds[w.type][0]}设置</b><div className="row">
      <button title="复制组件" onClick={duplicate}><Copy size={15}/></button>
      <button title="删除组件" onClick={remove}><Trash2 size={15}/></button></div></div>
    {w.type==='text'?<label>文本内容<textarea maxLength={200} value={w.text} onChange={e=>update({text:e.target.value})}/></label>:
      !['clock','pipe'].includes(w.type)&&<label>组件标题<input value={w.title} maxLength={60} placeholder="自动显示" onChange={e=>update({title:e.target.value})}/></label>}
    {w.type==='kpi'&&<label>指标<select value={w.key} onChange={e=>update({key:e.target.value})}>
      {Object.entries(metrics).map(([k,[name]])=><option key={k} value={k}>{name}</option>)}</select></label>}
    {w.type==='video'&&<label>摄像头<select value={w.cameraId||''} onChange={e=>update({cameraId:Number(e.target.value)||null})}>
      <option value="">未绑定</option>{data.cameras.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select>
      {!data.cameras.length&&<small>请先在视频监控中添加摄像头</small>}</label>}
    {bind&&<>
      <label>绑定设备<select value={w.deviceId||''} onChange={e=>changeDevice(e.target.value)}>
        <option value="">未绑定</option>{ordered(data).map(d=><option key={d.id} value={d.id}>{d.name} · {d.serial}</option>)}
      </select></label>
      <label>数据属性<select value={w.key} onChange={e=>update({key:e.target.value})}>
        <option value="">未选择</option>{fields.map(f=><option key={f.key} value={f.key}>{f.name} · {f.key}</option>)}
      </select></label>
      {['pipe','motor'].includes(w.type)&&<small className="muted">设备在线且值为真或非零时运转</small>}
      {w.type==='bars'&&<small className="muted">对比同一产品下各设备的此项读数</small>}
    </>}
    {w.type==='pipe'&&<label>方向<select value={w.vertical?'v':'h'} onChange={e=>update({vertical:e.target.value==='v',width:w.height,height:w.width})}><option value="h">水平</option><option value="v">垂直</option></select></label>}
    {w.type==='trend'&&<label>时间范围<select value={w.hours} onChange={e=>update({hours:Number(e.target.value)})}>{[1,6,24,168].map(h=><option key={h} value={h}>最近 {h} 小时</option>)}</select></label>}
    {['tank','gauge'].includes(w.type)&&<div className="be-grid">{['min','max'].map(k=><label key={k}>{k==='min'?'量程下限':'量程上限'}<input type="number" step="any" value={w[k]} onChange={e=>update({[k]:Number(e.target.value)})}/></label>)}</div>}
    {number&&<><label>小数位数<select value={w.digits} onChange={e=>update({digits:Number(e.target.value)})}>{[0,1,2,3,4].map(i=><option key={i}>{i}</option>)}</select></label>
      <label>高亮阈值 ≥<input type="number" step="any" placeholder="选填，仅改变颜色" value={w.alarm??''} onChange={e=>update({alarm:e.target.value===''?null:Number(e.target.value)})}/></label></>}
    <div className="be-swatches">{palette.map(c=><button key={c} title={c} style={{background:c}} onClick={()=>update({color:c})}>{c===w.color&&<Check size={13}/>}</button>)}
      <input type="color" aria-label="自定义颜色" value={w.color} onChange={e=>update({color:e.target.value})}/></div>
    <div className="be-grid">{[['x','横坐标'],['y','纵坐标'],['width','宽度'],['height','高度']].map(([k,label])=>
      <label key={k}>{label}<input type="number" step={10} key={w.id+'_'+w[k]} defaultValue={w[k]}
        onBlur={e=>{const before=w[k];const next=fit({...w,[k]:Number(e.target.value)});e.target.value=next[k];if(before!==next[k])update(next)}}
        onKeyDown={e=>{if(e.key==='Enter')e.target.blur()}}/></label>)}</div>
    <div className="be-grid"><button className="btn small" onClick={()=>arrange(false)}><ArrowDownToLine size={14}/>置底</button>
      <button className="btn small" onClick={()=>arrange(true)}><ArrowUpToLine size={14}/>置顶</button></div>
  </div>
}

function Stage({board,data,editing,selected,select,commit,change,failed,notify}){
  const outer=useRef(),canvas=useRef(),drag=useRef()
  const [scale,setScale]=useState(.4),[full,setFull]=useState(false)
  useLayoutEffect(()=>{
    const resize=()=>{
      const rect=outer.current.getBoundingClientRect()
      setScale(Math.min(rect.width/1440,rect.height/810))
    }
    const fs=()=>setFull(document.fullscreenElement===outer.current)
    const obs=new ResizeObserver(resize)
    obs.observe(outer.current);resize()
    document.addEventListener('fullscreenchange',fs)
    return ()=>{obs.disconnect();document.removeEventListener('fullscreenchange',fs)}
  },[])
  const slow=board.widgets.filter(w=>w.type==='video'&&w.cameraId).length>4
  function start(e,w,size=false){
    if(!editing||e.button!==0)return
    e.preventDefault()
    e.stopPropagation()
    select(w.id)
    canvas.current.setPointerCapture(e.pointerId)
    drag.current={w,board,size,x:e.clientX,y:e.clientY}
  }
  function move(e){
    const g=drag.current
    if(!g)return
    const x=snap((e.clientX-g.x)/scale),y=snap((e.clientY-g.y)/scale)
    const delta=g.size?{width:g.w.width+x,height:g.w.height+y}:{x:g.w.x+x,y:g.w.y+y}
    const next={...g.board,widgets:g.board.widgets.map(w=>w.id===g.w.id?fit({...w,...delta}):w)}
    g.moved=true;change(next)
  }
  function end(){
    const g=drag.current
    if(g?.moved)commit(g.board)
    drag.current=null
  }
  async function expand(){
    try{if(full)await document.exitFullscreen();else await outer.current.requestFullscreen()}
    catch{notify('请在支持全屏的浏览器中打开')}
  }
  return <div className="be-frame" ref={outer}>
    <div className={'bi-board '+board.theme+(editing?' be-edit':'')} ref={canvas}
      style={{transform:'translate(-50%,-50%) scale('+scale+')'}}
      onPointerDown={()=>select(null)} onPointerMove={move} onPointerUp={end} onLostPointerCapture={end}>
      {board.widgets.map(w=><div key={w.id} className={'bi-tile'+(editing&&selected===w.id?' picked':'')}
        onPointerDown={e=>start(e,w)} style={{left:w.x,top:w.y,width:w.width,height:w.height,'--accent':w.color}}>
        <Readout w={w} data={data} slow={slow}/>
        {editing&&selected===w.id&&<div className="be-resize" title="拖动调整大小" onPointerDown={e=>start(e,w,true)}/>}
      </div>)}
      {!board.widgets.length&&<div className="bi-empty">空白画布 · 请选择组件</div>}
      {(failed||data.devices.some(d=>d.demo))&&<div className="be-warning">{failed?'服务离线 · 数据暂停更新':'含模拟数据'}</div>}
    </div>
    {!editing&&<button className="be-full" title={full?'退出全屏':'全屏展示'} onClick={expand}>{full?<Minimize size={18}/>:<Maximize size={18}/>}</button>}
  </div>
}

export default function Boards({data,mutate,viewer,notify,focus,failed}){
  const [board,setBoard]=useState(()=>template(data))
  const [mode,setMode]=useState('overview'),[edit,setEdit]=useState(false),[selected,setSelected]=useState(null)
  const [past,setPast]=useState([]),[future,setFuture]=useState([])
  const [busy,setBusy]=useState(false),[modal,setModal]=useState(null),[preview,setPreview]=useState(false)
  const [original,setOriginal]=useState(null)
  const lastRequest=useRef(0)
  const w=board.widgets.find(w=>w.id===selected)
  const editing=edit&&!preview
  const dirty=edit&&board!==original
  const entries=data.boards
  const liveRevision=entries.find(b=>b.id===board.id)?.revision
  function reset(next,nextMode='overview',editing=false){
    setBoard(next);setMode(nextMode);setEdit(editing);setSelected(null);setPast([]);setFuture([]);setPreview(false)
  }
  function route(value){
    history.replaceState(null,'','#boards/'+value)
  }
  async function open(value){
    const n=++lastRequest.current
    if(Object.hasOwn(modes,value)){reset(template(data,value),value);route(value);return}
    if(!Number.isSafeInteger(Number(value)))return
    try{
      const next=await api('/boards/'+Number(value))
      if(n===lastRequest.current){reset(next,String(next.id));route(next.id)}
    }catch(e){if(n===lastRequest.current)notify(e.message)}
  }
  useEffect(()=>{
    const hash=location.hash.split('/')[1]
    open(hash||entries[0]?.id||'overview')
    return ()=>{lastRequest.current++}
  },[focus])
  useEffect(()=>{
    if(edit||!board.id)return
    if(!liveRevision){open('overview');return}
    if(liveRevision!==board.revision)open(board.id)
  },[liveRevision,edit])
  useEffect(()=>{
    if(!edit&&!board.id&&Object.hasOwn(modes,mode))setBoard(template(data,mode))
  },[data.devices.map(d=>d.id).sort().join(),data.cameras.map(c=>c.id).join()])
  useEffect(()=>{
    const warn=e=>{e.preventDefault();e.returnValue=''}
    if(dirty)window.addEventListener('beforeunload',warn)
    return ()=>window.removeEventListener('beforeunload',warn)
  },[dirty])
  const commit=prev=>{setPast(list=>[...list.slice(-49),prev]);setFuture([])}
  function modify(next){commit(board);setBoard(next)}
  function update(patch){
    modify({...board,widgets:board.widgets.map(el=>el.id===selected?fit({...el,...patch}):el)})
  }
  function add(type,copy){
    if(board.widgets.length>=48)return notify('每屏最多 48 个组件')
    const step=board.widgets.length%11*20
    const next=copy?fit({...copy,id:uid(),x:copy.x+20,y:copy.y+20}):widget(type,data,{x:120+step,y:120+step})
    modify({...board,widgets:[...board.widgets,next]});setSelected(next.id)
  }
  function arrange(top){
    const rest=board.widgets.filter(el=>el!==w)
    modify({...board,widgets:top?[...rest,w]:[w,...rest]})
  }
  function remove(){
    modify({...board,widgets:board.widgets.filter(el=>el!==w)});setSelected(null)
  }
  function undo(){
    if(!past.length)return
    setFuture([board,...future]);setBoard(past.at(-1));setPast(past.slice(0,-1))
  }
  function redo(){
    if(!future.length)return
    setPast([...past,board]);setBoard(future[0]);setFuture(future.slice(1))
  }
  useEffect(()=>{
    if(!editing)return
    const key=e=>{
      if(e.target.closest('input,textarea,select,dialog')||busy)return
      if(e.ctrlKey&&e.key==='z'){e.preventDefault();undo()}
      if(e.ctrlKey&&e.key==='y'){e.preventDefault();redo()}
      if(!w)return
      if(e.key==='Delete')remove()
      const delta={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key]
      if(delta){e.preventDefault();const s=e.shiftKey?10:1;update({x:w.x+s*delta[0],y:w.y+s*delta[1]})}
    }
    window.addEventListener('keydown',key)
    return ()=>window.removeEventListener('keydown',key)
  })
  function begin(next=board){
    lastRequest.current++
    setOriginal(board);reset(next,mode,true)
  }
  async function save(copy=false){
    if(busy)return
    if(!board.name.trim())return notify('请输入大屏名称')
    if(board.widgets.some(w=>w.max<=w.min))return notify('请检查组件的量程上下限')
    setBusy(true)
    try{
      const existing=board.id&&!copy
      const body={...board,name:copy?(board.name.slice(0,54)+' 副本'):board.name}
      const result=await mutate(existing?'/boards/'+board.id:'/boards',body,existing?'PUT':'POST')
      const next={...body,...result}
      reset(next,String(next.id));route(next.id);notify('大屏已保存')
    }catch{}finally{setBusy(false)}
  }
  async function del(){
    if(!confirm('确认删除大屏「'+board.name+'」？设备、摄像头及历史数据将保留。'))return
    setBusy(true)
    try{await mutate('/boards/'+board.id,{revision:board.revision},'DELETE');open('overview');notify('大屏已删除')}
    catch{}finally{setBusy(false)}
  }
  function cancel(){
    if(dirty&&!confirm('放弃尚未保存的修改？'))return
    reset(original,mode)
  }
  return <section className="be-root stack" data-dirty={dirty?'yes':'no'}>
    <div className="panel be-controls between">
      {!edit?<><div className="row">
        <select aria-label="切换大屏" value={mode} onChange={e=>open(e.target.value)}>
          {!!entries.length&&<optgroup label="已保存">{entries.map(b=><option key={b.id} value={b.id}>{b.name} · #{b.id}</option>)}</optgroup>}
          <optgroup label="内置模板">{Object.keys(modes).slice(0,3).map(k=><option key={k} value={k}>{modes[k]}</option>)}</optgroup>
        </select>
        <span className="muted">{board.id?'版本 '+board.revision+' · '+(entries.find(b=>b.id===board.id)?.author||data.user.username):'内置模板'}</span>
      </div>
      <div className="row">
        <button title="复制大屏链接" className="icon" onClick={async()=>{try{await navigator.clipboard.writeText(location.href);notify('链接已复制，访问需要登录')}catch{notify('请复制当前浏览器地址')}}}><Link2 size={17}/></button>
        {!viewer&&<>{board.id&&<button className="icon" disabled={busy} title="删除大屏" onClick={del}><Trash2 size={16}/></button>}
          <button className="btn" disabled={busy} onClick={()=>begin()}><Pencil size={15}/>{board.id?'编辑大屏':'编辑模板'}</button>
          <button className="btn primary" onClick={()=>setModal('new')}><Plus size={16}/>新建大屏</button></>}
      </div></>:<>
        <div className="row">
          <input aria-label="大屏名称" value={board.name} maxLength={60} onChange={e=>modify({...board,name:e.target.value})}/>
          <select aria-label="主题" value={board.theme} onChange={e=>modify({...board,theme:e.target.value})}>{Object.entries(themes).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select>
          <button className="icon" title="撤销" onClick={undo} disabled={!past.length}><Undo2 size={17}/></button>
          <button className="icon" title="重做" onClick={redo} disabled={!future.length}><Redo2 size={17}/></button>
        </div>
        <div className="row">
          <button className="btn" disabled={busy} onClick={cancel}>取消</button>
          <button className="btn" onClick={()=>setPreview(!preview)}><Eye size={15}/>{preview?'返回编辑':'预览'}</button>
          {board.id&&<button className="btn" disabled={busy} onClick={()=>save(true)}>另存副本</button>}
          <button className="btn primary" disabled={busy} onClick={()=>save()}><Save size={15}/>保存大屏</button>
        </div></>}
    </div>
    {editing&&<div className="be-palette panel">{Object.entries(kinds).map(([type,[name,Icon]])=>
      <button key={type} onClick={()=>add(type)}><Icon size={16}/>{name}</button>)}</div>}
    <div className={editing?'be-work editing':'be-work'}>
      <div className="be-preview"><Stage {...{board,data,editing,selected,commit,failed,notify}} select={setSelected} change={setBoard}/>
        <div className="between be-hint"><span>1440 × 810　·　{board.widgets.length} 个组件</span><span>{editing?'拖动移动 · 右下角缩放 · 方向键微调 · Delete 删除':'每 6 秒更新数据 · 右上角可全屏展示'}</span></div>
      </div>
      {editing&&<div className="panel"><Inspector selected={w} {...{update,data,arrange,remove}} duplicate={()=>add(w.type,w)}/></div>}
    </div>
    {modal&&<Modal title="选择大屏模板" onClose={()=>setModal(null)}><div className="grid2 be-templates">
      {Object.entries(modes).map(([k,v],i)=><button key={k} onClick={()=>{setModal(null);begin(template(data,k))}}>
        <span>0{i+1}</span><b>{v}</b><small>{['在线率、趋势、仪表与告警','风机、管道、储罐和仪表','四路视频、设备及告警','从组件库自由搭建'][i]}</small></button>)}
    </div></Modal>}
  </section>
}
