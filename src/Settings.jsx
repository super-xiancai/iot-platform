import React,{useState} from 'react'
import {Badge,Modal,fmt} from './ui.jsx'
import {KeyRound,Plus,Trash2} from 'lucide-react'

export default function Settings({data,viewer,mutate,notify}){
  const [busy,setBusy]=useState(false),[dialog,setDialog]=useState('')
  const demo=data.products.some(p=>p.demo)
  async function run(path,body,method){
    if(busy)return
    setBusy(true)
    try{await mutate(path,body,method);setDialog('');notify('操作成功')}
    catch{}finally{setBusy(false)}
  }
  function submit(e){
    e.preventDefault()
    const b=Object.fromEntries(new FormData(e.currentTarget))
    if(b.password!==b.repeat)return notify('两次密码不一致')
    run(dialog==='新增账号'?'/users':'/password',b)
  }
  return <div className="stack settings">
    <section className="panel pad between">
      <div className="row"><h3>{data.user.username}</h3><Badge tone="blue">{viewer?'查看人员':'管理员'}</Badge></div>
      <button className="btn" onClick={()=>setDialog('修改密码')}><KeyRound size={16}/>修改密码</button>
    </section>
    <div className="grid2">
      <section className="panel pad stack"><h3>接入服务</h3>
        <div className="between">HTTP 服务 <b>{location.host}</b></div>
        <div className="between">MQTT 端口 <Badge tone={data.mqttPort?'green':'orange'}>{data.mqttPort||'未运行'}</Badge></div>
        <div className="between">Modbus 配置 <b>{data.modbus.filter(c=>c.enabled).length} 自动采集 / {data.modbus.length} 已配置</b></div>
        <div className="between">视频转换 <Badge tone={data.videoAvailable?'green':'orange'}>{data.videoAvailable?'FFmpeg 可用':'未安装'}</Badge></div>
        <div className="between">启用的编排 <b>{data.flows.filter(f=>f.enabled).length} / {data.flows.length}</b></div>
        <div className="between">录像文件 <b>{(data.recordingStorage.used/1048576).toFixed(1)} MiB / 2 GiB</b></div>
        <div className="between">固件存储 <b>{(data.ota.used/1048576).toFixed(1)} MiB / 256 MiB</b></div>
        <form className="row" onSubmit={e=>{e.preventDefault();run('/timeout',{timeout:Number(e.currentTarget.elements.timeout.value)},'PUT')}}>
          离线判定<input style={{width:105}} aria-label="离线时间" name="timeout" type="number" min={30} max={86400} defaultValue={data.timeout} disabled={viewer} required/>秒
          {!viewer&&<button className="btn small" disabled={busy}>保存</button>}
        </form>
        <p className="muted">按最后一次上报判定在线状态。上报历史保留 30 天。</p>
      </section>
      <section className="panel pad stack">
        <div className="between"><h3>模拟车间</h3><Badge tone={demo&&data.simulation?'green':'gray'}>{!demo?'未加载':data.simulation?'运行中':'已暂停'}</Badge></div>
        <p className="muted">模拟环境监测、配电和供水设备，包含两台离线设备。模拟数据参与总览统计，模拟指令仅在本机执行。</p>
        {!viewer&&<div className="row"><button className="btn" disabled={busy} onClick={()=>run('/demo',{mode:!demo?'create':data.simulation?'stop':'start'})}>{!demo?'加载模拟数据':data.simulation?'暂停模拟':'继续模拟'}</button>
          {demo&&<button className="btn danger" disabled={busy} onClick={()=>{if(confirm('将删除模拟设备及其历史、指令、告警，以模拟设备为触发源的编排，以及没有真实设备的模拟产品和关联规则。此操作不可撤销，确认清除？'))run('/demo',{mode:'remove'})}}>清除模拟数据</button>}</div>}
      </section>
    </div>
    {!viewer&&<>
      <section className="panel">
        <div className="toolbar"><h3>账号管理</h3><button className="btn primary" onClick={()=>setDialog('新增账号')}><Plus size={16}/>新增账号</button></div>
        <div className="table-wrap"><table><thead><tr><th>账号</th><th>角色</th><th>操作</th></tr></thead><tbody>
          {data.users.map(u=><tr key={u.id}><td>{u.username}</td><td>{u.role==='admin'?'管理员':'查看人员'}</td><td>{u.id===data.user.id?'当前账号':<button className="btn danger small" disabled={busy} onClick={()=>{if(confirm('确定删除账号「'+u.username+'」并注销其登录状态？'))run('/users/'+u.id,{},'DELETE')}}><Trash2 size={14}/>删除</button>}</td></tr>)}
        </tbody></table></div>
      </section>
      <section className="panel"><div className="toolbar"><h3>操作日志</h3><span className="muted">最近 100 条</span></div>
        <div className="table-wrap" style={{maxHeight:440}}><table><thead><tr><th>时间</th><th>操作人</th><th>操作</th><th>详情</th></tr></thead>
          <tbody>{data.logs.map(l=><tr key={l.id}><td>{fmt(l.ts)}</td><td>{l.username}</td><td>{l.action}</td><td>{l.detail||'—'}</td></tr>)}</tbody>
        </table></div>
      </section>
    </>}
    {dialog&&<Modal title={dialog} width={440} onClose={()=>setDialog('')}>
      <form className="stack" onSubmit={submit}>
        {dialog==='新增账号'?<>
          <label>账号<input required minLength={2} maxLength={32} name="username" autoComplete="off"/></label>
          <label>角色<select name="role"><option value="viewer">查看人员 · 只读</option><option value="admin">管理员 · 全部权限</option></select></label>
        </>:<label>原密码<input required name="current" type="password" autoComplete="current-password"/></label>}
        <label>新密码<input name="password" required type="password" autoComplete="new-password" minLength={10} maxLength={128} placeholder="至少 10 个字符"/></label>
        <label>确认密码<input name="repeat" required autoComplete="new-password" type="password"/></label>
        <div className="actions"><button type="button" className="btn" onClick={()=>setDialog('')}>取消</button><button className="btn primary" disabled={busy}>保存</button></div>
      </form>
    </Modal>}
  </div>
}
