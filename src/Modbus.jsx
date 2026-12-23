import React, { useEffect, useState } from 'react'
import { Activity, Cable, ChevronRight, Copy, Cpu, FlaskConical, Info, ListChecks, Monitor, Plus, Trash2 } from 'lucide-react'
import { api, Badge, fmt, Modal } from './ui.jsx'
import { DeviceLink, displayValue, matches, RecordTable, SearchBox, useTask } from './Rules.jsx'
import './modbus.css'

const functionNames = { 1: '01 线圈', 2: '02 离散输入', 3: '03 保持寄存器', 4: '04 输入寄存器' }
const codecNames = { bool: '布尔', int16: 'Int16', uint16: 'UInt16', int32: 'Int32', uint32: 'UInt32', float32: 'Float32' }
const orders = type => type.endsWith('32') ? ['ABCD', 'BADC', 'CDAB', 'DCBA'] : ['AB', 'BA']
const width = point => point.type.endsWith('32') ? 2 : 1
const canWrite = (point, field) => !!field?.writable && (point.fc === 1 || point.fc === 3 && width(point) === 1)
const baudRates = [1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200]
const parity = { none: '无校验', even: '偶校验', odd: '奇校验' }
const defaults = {
  mode: 'tcp', host: '', port: 502, serialPort: '', baudRate: 9600, parity: 'none', stopBits: 1,
  unitId: 1, interval: 10, timeout: 1500, enabled: false, allowWrite: false
}
const exampleFields = [
  { key: 'temperature', name: '温度', type: 'number', unit: '℃', writable: false },
  { key: 'fan', name: '风机', type: 'boolean', unit: '', writable: true },
  { key: 'humidity', name: '湿度', type: 'number', unit: '%', writable: false }
]
const exampleCommand = 'node .\\examples\\modbus-slave.js'
const sampleMatches = fields => exampleFields.filter(sample =>
  fields.some(f => sample.key === f.key && sample.type === f.type))

function exampleConfig(fields) {
  const points = sampleMatches(fields).map(f => {
    const point = makePoint(f)
    if (f.key === 'temperature') point.scale = 0.1
    if (f.key === 'humidity') Object.assign(point, { fc: 4, type: 'uint16' })
    return point
  })
  return { ...defaults, host: '127.0.0.1', port: 1502, points }
}

function makePoint(field, points = []) {
  const bit = field.type === 'boolean'
  const fc = bit ? 1 : 3
  const last = Math.max(0, ...points.filter(p => p.fc === fc).map(p => Number(p.address) + width(p)))
  return {
    key: field.key, fc, address: Math.min(last, 65535), type: bit ? 'bool' : 'int16',
    order: 'AB', scale: 1, offset: 0, writable: false
  }
}

// 仅提交配置字段，剔除实时通信状态和服务端计算的写入权限。
function payload(config, fields) {
  const body = { revision: config.revision }
  for (const [key, def] of Object.entries(defaults)) {
    const value = config[key] ?? def
    body[key] = typeof def === 'number' ? Number(value) : typeof def === 'string' ? value.trim() : value
  }
  body.points = config.points.map(p => {
    const field = fields.find(f => f.key === p.key)
    return {
      key: p.key, fc: p.fc, address: Number(p.address), type: p.type, order: p.order,
      scale: Number(p.scale ?? 1), offset: Number(p.offset ?? 0),
      writable: !!p.writable && canWrite(p, field)
    }
  })
  body.allowWrite = body.enabled && body.allowWrite && body.points.some(p => p.writable)
  return body
}

function validationMessage(config, fields) {
  const seen = new Map()
  for (const p of config.points) {
    const label = fields.find(f => f.key === p.key)?.name || p.key
    if (p.type !== 'bool' && (!Number.isFinite(p.scale) || p.scale === 0)) return label + ' 的系数必须是非零数值。'
    for (let i = p.address; i < p.address + width(p); i++) {
      const addr = p.fc + '/' + i
      if (seen.has(addr)) return label + ' 与 ' + seen.get(addr) + ' 的 ' + functionNames[p.fc] + ' 地址 ' + i + ' 重叠。'
      seen.set(addr, label)
    }
  }
  return ''
}

const stateInfo = {
  empty: ['待配置', 'gray'], idle: ['尚未采集', 'gray'], reading: ['读取中', 'blue'],
  writing: ['写入中', 'orange'], ok: ['采集成功', 'green'], error: ['通信异常', 'red']
}
function BusStatus({ cfg }) {
  const [label, tone] = stateInfo[cfg?.status || (cfg ? 'idle' : 'empty')]
  return <Badge tone={tone}>{label}</Badge>
}

function DemoGuide({ products, navigate, mutate, notify, close }) {
  const [busy, run] = useTask()
  const sample = products.find(p => !p.demo && sampleMatches(p.fields).length === 3)
  const title = 'Modbus 联调终端'
  function next() {
    if (sample) return navigate('devices', 'modbus-' + sample.id)
    run(async () => {
      let name = title, n = 2
      while (products.some(p => p.name === name)) name = title + ' ' + n++
      const { id } = await mutate('/products', { name, description: '用于本机 Modbus TCP 联调', fields: exampleFields })
      notify('已创建产品「' + name + '」')
      navigate('devices', 'modbus-' + id)
    })
  }
  async function copy() {
    try { await navigator.clipboard.writeText(exampleCommand); notify('已复制启动命令') }
    catch { notify('请手动选择并复制命令') }
  }
  return <Modal title="本机模拟从站联调" width={580} onClose={() => !busy && close()}>
    <div className="stack mb-info">
      <p>1. 双击项目目录下的「启动Modbus模拟从站.cmd」，或在该目录的 PowerShell 中运行以下命令。请保留模拟窗口。</p>
      <div className="mb-code between">
        <code>{exampleCommand}</code>
        <button className="btn small" onClick={copy}><Copy size={14}/>复制</button>
      </div>
      <p>2. {sample ? '已找到可复用的产品「' + sample.name + '」。' : '下方按钮会创建独立的联调产品。'}在设备表单中填写名称和唯一编号，协议保持 Modbus。</p>
      <p>3. 在采集配置中点击「填入联调参数」并保存。回到列表点击「采集一次」，在「点位」查看读数。</p>
      <div className="mb-sample">
        <b>TCP · 127.0.0.1:1502 · 站号 1</b>
        <div className="between">温度 · FC03 / 0<span>256 × 0.1 = 25.6 ℃</span></div>
        <div className="between">湿度 · FC04 / 0<span>53 %</span></div>
        <div className="between">风机 · FC01 / 0<span>初始值 false</span></div>
      </div>
      <div className="ops-note"><Info size={16}/>联调设备会写入平台历史，和自建设备一样需要手动删除。在命令窗口按 Ctrl+C 可停止模拟从站。</div>
      <div className="actions">
        <button disabled={busy} className="btn" onClick={close}>关闭</button>
        <button disabled={busy} className="btn primary" onClick={next}>
          {sample ? '新增联调设备' : '创建联调产品并新增设备'}<ChevronRight size={15}/>
        </button>
      </div>
    </div>
  </Modal>
}

function SerialFields({ form, change, notify }) {
  const [ports, setPorts] = useState(null)
  const [pending, setPending] = useState(false)
  async function query() {
    setPending(true)
    try { setPorts((await api('/modbus/ports')).ports) }
    catch (e) { notify(e.message) }
    finally { setPending(false) }
  }
  return <>
    <div className="mb-grid mb-serial">
      <label>串口 · 8 数据位
        <input value={form.serialPort || ''} required placeholder="COM3" pattern="COM[1-9][0-9]{0,2}"
          title="COM1 至 COM999" list="mb-ports" onChange={e => change({ serialPort: e.target.value.trim().toUpperCase() })}/>
        <datalist id="mb-ports">{ports?.map(port => <option key={port} value={port}/>)}</datalist>
      </label>
      <button className="btn" type="button" onClick={query} disabled={pending}>{pending ? '查询中' : '列出串口'}</button>
      <label>波特率<select value={form.baudRate} onChange={e => change({ baudRate: Number(e.target.value) })}>
        {baudRates.map(rate => <option key={rate}>{rate}</option>)}
      </select></label>
      <label>校验位<select value={form.parity} onChange={e => change({ parity: e.target.value })}>
        {Object.entries(parity).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label>停止位<select value={form.stopBits} onChange={e => change({ stopBits: Number(e.target.value) })}>
        <option>1</option><option>2</option>
      </select></label>
    </div>
    {ports && <div className="mb-ports row">{ports.length
      ? <>本机可用串口{ports.map(port => <button type="button" key={port} onClick={() => change({ serialPort: port })} className="link">{port}</button>)}</>
      : '未检测到串口，请检查平台主机的串口连接和驱动。'}</div>}
  </>
}

function PointRow({ p, fields, index, options, patch, remove, removable }) {
  const field = fields.find(f => f.key === p.key)
  const bit = p.type === 'bool'
  const writable = canWrite(p, field)
  const opts = orders(p.type)
  const title = !field?.writable ? '物模型中此属性为只读' : writable ? '授权此点位写入' : '仅线圈和单个保持寄存器支持写入'
  return <div className="mb-point">
    <label><span>物模型属性</span><select required value={p.key} onChange={e => patch(makePoint(fields.find(f => f.key === e.target.value)))}>
      {fields.filter(f => f === field || options.includes(f)).map(f =>
        <option key={f.key} value={f.key}>{f.name} · {f.key}</option>)}
    </select></label>
    <label><span>功能码</span><select value={p.fc} onChange={e => patch({ fc: Number(e.target.value), writable: false })}>
      {(bit ? [1, 2] : [3, 4]).map(fc => <option key={fc} value={fc}>{functionNames[fc]}</option>)}
    </select></label>
    <label><span>起始地址</span><input type="number" required min={0} max={65536 - width(p)} value={p.address}
      onChange={e => patch({ address: e.target.value })}/></label>
    <label><span>数据类型</span><select value={p.type} disabled={bit} onChange={e => {
      const type = e.target.value
      patch({ type, order: orders(type)[0], writable: false })
    }}>
      {Object.entries(codecNames).filter(([type]) => (type === 'bool') === bit).map(([type, label]) =>
        <option value={type} key={type}>{label}</option>)}
    </select></label>
    {bit ? <div className="mb-bit muted">布尔值无需换算</div> : <>
      <label><span>字节序</span><select value={p.order} onChange={e => patch({ order: e.target.value })}>
        {opts.map(order => <option key={order}>{order}</option>)}
      </select></label>
      <label><span>系数</span><input type="number" step="any" required value={p.scale} onChange={e => patch({ scale: e.target.value })}/></label>
      <label><span>偏移量</span><input type="number" step="any" required value={p.offset} onChange={e => patch({ offset: e.target.value })}/></label>
    </>}
    <label className="mb-check" title={title}>
      <input type="checkbox" checked={writable && p.writable} disabled={!writable}
        onChange={e => patch({ writable: e.target.checked })}/>可写
    </label>
    <button type="button" className="icon" disabled={!removable} onClick={remove}
      title="删除点位" aria-label={'删除第 ' + (index + 1) + ' 个点位'}><Trash2 size={16}/></button>
  </div>
}

function Editor({ cfg, device, product, close, mutate, notify, timeout, linked }) {
  const fields = product.fields
  const [form, setForm] = useState(() => ({ ...defaults, points: [makePoint(fields[0])], ...cfg }))
  const [busy, run] = useTask()
  const [error, setError] = useState('')
  const options = fields.filter(f => !form.points.some(p => p.key === f.key))
  const stale = form.revision !== cfg?.revision
  const path = '/modbus/' + device.id
  const anyWritable = form.points.some(p => p.writable && canWrite(p, fields.find(f => f.key === p.key)))

  function change(patch) {
    setError('')
    // 更改目标地址或点表后必须重新授权设备级写入。
    const keepWrite = Object.keys(patch).every(k => ['interval', 'timeout', 'allowWrite'].includes(k))
    setForm(prev => ({ ...prev, allowWrite: keepWrite && prev.allowWrite, ...patch }))
  }
  function updatePoint(index, patch) {
    const points = form.points.map((p, i) => i !== index ? p : { ...p, ...patch })
    change({ points })
  }
  function applyExample() {
    if (cfg && !confirm('使用本机联调参数覆盖当前表单？保存后将停止自动采集并关闭写入权限。')) return
    change(exampleConfig(fields))
  }
  function remove() {
    if (!confirm('确定清除「' + device.name + '」的采集配置？将停止轮询，保留设备及其历史记录。')) return
    run(async () => {
      await mutate(path, { revision: form.revision }, 'DELETE')
      notify('已清除采集配置')
      close()
    })
  }
  function save(e) {
    e.preventDefault()
    if (stale || busy) return
    const body = payload(form, fields)
    const warning = validationMessage(body, fields)
    if (warning) return setError(warning)
    if (body.allowWrite) {
      const dest = body.mode === 'tcp' ? body.host + ':' + body.port : body.serialPort
      const keys = body.points.filter(p => p.writable).map(p => p.key).join('、')
      if (!confirm('为「' + device.name + '」启用现场写入？\n' + dest + ' · 站号 ' + body.unitId + '\n可写属性 ' + keys + '\n保存配置不会写入，管理员后续可下发控制指令。')) return
    }
    run(async () => {
      await mutate(path, body, 'PUT')
      notify(body.enabled ? '已保存配置并启动自动采集' : '已保存配置，可在列表中采集一次')
      close()
    })
  }

  return <Modal title="Modbus 采集配置" width={1000} onClose={() => !busy && close()}>
    <form className="stack mb-editor" onSubmit={save}>
      {linked && <div className="ops-note">保存或清除配置会停用以此设备为来源、含控制指令的编排。请在「规则编排」复核后重新启用。</div>}
      <div className="between">
        <div className="row"><strong>{device.name}</strong><Badge tone="gray">{device.serial}</Badge><span className="muted">{product.name}</span></div>
        {sampleMatches(fields).length > 0 && <button type="button" className="link" onClick={applyExample}>
          <FlaskConical size={15}/>填入联调参数
        </button>}
      </div>
      <fieldset className="mb-group" disabled={busy || stale}>
        <div className="between">
          <h4>连接参数</h4>
          <div className="ops-tabs">
            {['tcp', 'rtu'].map(mode => <button type="button" key={mode} onClick={() => change({ mode })}
              aria-pressed={form.mode === mode}>{mode === 'tcp' ? 'TCP 网络' : 'RTU 串口'}</button>)}
          </div>
        </div>
        {form.mode === 'tcp' ? <div className="mb-grid mb-network">
          <label>内网 IPv4 或本机地址
            <input required type="text" maxLength={15} value={form.host} placeholder="例如 192.168.1.100"
              onChange={e => change({ host: e.target.value })}/>
          </label>
          <label>TCP 端口<input required type="number" min={1} max={65535} value={form.port}
            onChange={e => change({ port: e.target.value })}/></label>
        </div> : <SerialFields form={form} change={change} notify={notify}/>}
        <div className="mb-grid">
          <label>站号（1 至 247）<input required type="number" min={1} max={247} value={form.unitId}
            onChange={e => change({ unitId: e.target.value })}/></label>
          <label>采集周期（秒）<input required type="number" min={1} max={86400} value={form.interval}
            onChange={e => change({ interval: e.target.value })}/></label>
          <label>单次超时（毫秒）<input required type="number" min={200} max={10000} value={form.timeout}
            onChange={e => change({ timeout: e.target.value })}/></label>
        </div>
        {Number(form.interval) >= timeout && <div className="ops-note ops-caution">当前离线判定为 {timeout} 秒，建议将采集周期设置得更短。</div>}
      </fieldset>
      <fieldset className="mb-group" disabled={busy || stale}>
        <div className="between">
          <h4>点位映射 <span className="muted">{form.points.length} / {fields.length}</span></h4>
          <button type="button" className="btn small" disabled={!options.length}
            onClick={() => change({ points: [...form.points, makePoint(options[0], form.points)] })}>
            <Plus size={15}/>添加点位
          </button>
        </div>
        <div className="mb-help">起始地址从 0 开始，32 位数占用两个寄存器。工程值 = 原值 × 系数 + 偏移量。</div>
        <div className="mb-points">
          {form.points.map((point, i) => <PointRow key={point.key} p={point} index={i} fields={fields} options={options}
            removable={form.points.length > 1} patch={patch => updatePoint(i, patch)}
            remove={() => change({ points: form.points.filter((_, j) => j !== i) })}/>)}
        </div>
        <div className="mb-help">仅当物模型允许写入时，可授权单个线圈或 16 位保持寄存器。更改地址或点位后，请重新核对写入权限。</div>
      </fieldset>
      <div className="row mb-permissions">
        <label className="mb-check"><input type="checkbox" disabled={busy || stale} checked={form.enabled}
          onChange={e => change({ enabled: e.target.checked })}/>启用自动采集</label>
        <label className="mb-check"><input type="checkbox" disabled={!form.enabled || !anyWritable || busy || stale}
          checked={form.allowWrite && anyWritable} onChange={e => change({ allowWrite: e.target.checked })}/>允许指令写入</label>
        <span className="mb-help">{!form.enabled ? '关闭时可手动读取，不执行写入。' : !anyWritable ? '需先勾选可写点位。' : '采集成功且设备在线时才可写入。'}</span>
      </div>
      {stale && <div className="err">其他操作已更改配置，请关闭窗口后重新打开。</div>}
      {error && <div role="alert" className="err">{error}</div>}
      <div className="actions">
        {form.revision && <button type="button" className="btn danger" disabled={busy || stale} onClick={remove}>清除配置</button>}
        <button type="button" className="btn" disabled={busy} onClick={close}>取消</button>
        <button className="btn primary" disabled={busy || stale}>{busy ? '保存中…' : '保存配置'}</button>
      </div>
    </form>
  </Modal>
}

function Preview({ cfg, device, product, viewer, close, edit, navigate }) {
  const points = cfg?.points || []
  return <Modal title="采集点位" onClose={close} width={800}>
    <div className="mb-info stack">
      <div className="between">
        <div className="row"><strong>{device.name}</strong><Badge>{device.serial}</Badge></div>
        <BusStatus cfg={cfg}/>
      </div>
      {cfg ? <>
        <div className="mb-sample">
          <div className="between">
            <b>{cfg.mode.toUpperCase()} · 站号 {cfg.unitId}</b>
            <span>{cfg.enabled ? '每 ' + cfg.interval + ' 秒采集' : '手动采集'} · {cfg.timeout} 毫秒超时</span>
          </div>
          <div>最近尝试　{fmt(cfg.lastAttempt)}</div>
          <div>最近成功　{fmt(cfg.lastSuccess)}</div>
        </div>
        {cfg.error && <div className="err">{cfg.error}</div>}
        <div className="table-wrap">
          <table>
            <thead><tr><th>属性</th><th>功能码 / 地址</th><th>类型 / 字节序</th><th>换算</th><th>最近读数</th></tr></thead>
            <tbody>{points.map(p => {
              const field = product.fields.find(f => f.key === p.key)
              const value = Object.hasOwn(device.values, p.key) ? device.values[p.key] : null
              return <tr key={p.key}>
                <td>{field?.name || p.key}<span className="ops-sub">{p.key}</span></td>
                <td>{functionNames[p.fc]} / {p.address}</td>
                <td>{codecNames[p.type]}{p.type !== 'bool' && ' / ' + p.order}</td>
                <td>{p.type === 'bool' ? '—' : '× ' + p.scale + ' + ' + p.offset}</td>
                <td>{cfg.lastSuccess ? displayValue(value, field) : '—'}
                  {cfg.writableKeys?.includes(p.key) && <span className="ops-sub">可写</span>}</td>
              </tr>
            })}</tbody>
          </table>
        </div>
      </> : <div className="empty">尚未配置采集点位。</div>}
      <div className="actions">
        <button className="btn" onClick={() => navigate('devices', device.id)}>查看设备与历史</button>
        {!viewer && <button className="btn primary" onClick={edit}>采集配置</button>}
      </div>
    </div>
  </Modal>
}

function PollSwitch({ cfg, device, product, mutate, notify, linked }) {
  const [busy, run] = useTask()
  function toggle() {
    if (linked && !confirm('切换自动采集会停用该设备触发的控制编排，需在「规则编排」重新启用。确认切换？')) return
    const body = payload({ ...cfg, enabled: !cfg.enabled, allowWrite: false }, product.fields)
    run(async () => {
      await mutate('/modbus/' + device.id, body, 'PUT')
      notify(body.enabled ? '已启动自动采集，写入权限保持关闭' : '已停止自动采集并关闭写入权限')
    })
  }
  return <button type="button" className="ops-switch" role="switch" aria-label={device.name + '自动采集'}
    aria-checked={cfg.enabled} disabled={busy || cfg.status === 'writing'} onClick={toggle}>
    <span/>{cfg.enabled ? cfg.interval + ' 秒' : '关闭'}
  </button>
}

function ReadButton({ cfg, device, read }) {
  const [busy, run] = useTask()
  const waiting = busy || ['reading', 'writing'].includes(cfg.status)
  return <button className="link" disabled={waiting} onClick={() => run(() => read(device))}>
    {busy ? '采集中…' : '采集一次'}
  </button>
}

function GettingStarted({ hasProducts, add, guide }) {
  return <div className="mb-start">
    <div className="mb-flow">
      <div><Cpu/><span>现场设备</span></div>
      <i/><div><Cable/><span>TCP / RTU</span></div>
      <i/><div><Monitor/><span>平台采集</span></div>
    </div>
    <h3>接入第一台 Modbus 设备</h3>
    <p>先用产品物模型定义属性，再创建设备，配置站号和点位。<br/>没有现场设备时，可通过本机模拟从站完成联调。</p>
    <div className="row">
      <button className="btn" onClick={guide}><FlaskConical size={16}/>模拟联调</button>
      <button className="btn primary" onClick={add}><Plus size={16}/>{hasProducts ? '新增 Modbus 设备' : '先创建产品'}</button>
    </div>
  </div>
}

export default function Modbus({ data, viewer, navigate, mutate, notify, focus, clearFocus }) {
  const [dialog, setDialog] = useState(null)
  const [filter, setFilter] = useState('')
  const [query, setQuery] = useState('')
  const devices = data.devices.filter(d => d.protocol === 'Modbus').sort((a, b) => b.id - a.id)
  const configs = new Map((data.modbus || []).map(c => [c.deviceId, c]))
  const products = new Map(data.products.map(p => [p.id, p]))
  const selected = devices.find(d => d.id === dialog?.id)
  const linked = new Set(data.flows.filter(f => f.enabled && f.actions.some(a => a.type === 'command')).map(f => f.deviceId))
  const cfg = configs.get(selected?.id)
  const product = products.get(selected?.productId)
  useEffect(() => {
    if (!focus) return
    setDialog({ type: viewer ? 'preview' : 'edit', id: Number(focus) })
    clearFocus()
  }, [focus, clearFocus, viewer])
  const close = () => setDialog(null)
  const guide = () => setDialog({ type: 'guide' })
  const add = () => data.products.length ? navigate('devices', 'modbus') : navigate('products')
  const clear = () => { setQuery(''); setFilter('') }
  const rows = devices.filter(d => {
    const c = configs.get(d.id)
    return (!filter || filter === c?.mode || filter === 'missing' && !c || filter === 'error' && c?.status === 'error')
      && matches(query, d.name, d.serial, d.location, c?.host, c?.serialPort)
  })

  async function read(device) {
    const result = await mutate('/modbus/' + device.id + '/read', {})
    notify(device.name + ' 采集成功，共 ' + Object.keys(result.values).length + ' 个点位')
  }

  return <div className="stack mb-page">
    {devices.length > 0 && <div className="panel between mb-overview">
      <div className="row">
        <span className="mb-mark"><Activity size={20}/></span>
        <div><h3>采集通道</h3>
          <p className="ops-sub">共 {devices.length} 台设备，{configs.size} 台已配置</p>
        </div>
      </div>
      <div className="mb-values">
        <span><b>{[...configs.values()].reduce((sum, c) => sum + c.points.length, 0)}</b>映射点位</span>
        <span><b>{[...configs.values()].filter(c => c.enabled).length}</b>自动采集</span>
        <span><b>{[...configs.values()].filter(c => c.status === 'error').length}</b>通信异常</span>
      </div>
    </div>}
    <section className="panel ops">
      {!devices.length && !viewer
        ? <GettingStarted hasProducts={data.products.length > 0} add={add} guide={guide}/>
        : <>
          <div className="toolbar">
            <div className="row ops-filters">
              <SearchBox value={query} onChange={setQuery} placeholder="搜索设备、编号或位置"/>
              <select aria-label="筛选采集设备" value={filter} onChange={e => setFilter(e.target.value)}>
                <option value="">全部设备</option><option value="tcp">TCP 网络</option><option value="rtu">RTU 串口</option>
                <option value="missing">待配置</option><option value="error">通信异常</option>
              </select>
            </div>
            {!viewer && <div className="row">
              <button className="btn" onClick={guide}><FlaskConical size={16}/>模拟联调</button>
              <button className="btn primary" onClick={add}><Plus size={16}/>新增 Modbus 设备</button>
            </div>}
          </div>
          <RecordTable key={JSON.stringify([query, filter])}
            headers={['设备 / 编号', '连接', '点位', '自动采集', '通信状态', '最近成功', '操作']}
            rows={rows} reset={query || filter ? clear : null} empty="暂无 Modbus 设备"
            render={device => {
              const c = configs.get(device.id)
              const preview = () => setDialog({ type: 'preview', id: device.id })
              return [
                <DeviceLink device={device} navigate={navigate}/>,
                c ? <>{c.mode.toUpperCase()} · 站号 {c.unitId}
                  {!viewer && <span className="ops-sub">{c.mode === 'tcp' ? c.host + ':' + c.port : c.serialPort + ' · ' + c.baudRate}</span>}</> : '—',
                c ? <button className="link" onClick={preview}><ListChecks size={15}/>{c.points.length} 个</button> : '—',
                !c ? '—' : viewer ? (c.enabled ? c.interval + ' 秒' : '关闭')
                  : <PollSwitch linked={linked.has(device.id)} cfg={c} device={device} product={products.get(device.productId)} mutate={mutate} notify={notify}/>,
                <><BusStatus cfg={c}/>{c?.error && <span className="ops-sub ops-critical">{c.error}</span>}
                  {c?.enabled && c.allowWrite && <span className="ops-sub ops-warning">允许写入</span>}</>,
                <span className="ops-time" title={fmt(c?.lastSuccess)}>{c?.lastSuccess ? fmt(c.lastSuccess).slice(5) : '—'}</span>,
                <div className="row">
                  {c && <button className="link" onClick={preview}>点位</button>}
                  {!viewer && <button className="link" onClick={() => setDialog({ type: 'edit', id: device.id })}>配置</button>}
                  {!viewer && c && <ReadButton cfg={c} device={device} read={read}/>}
                  {viewer && !c && '—'}
                </div>
              ]
            }}/>
        </>}
      {!viewer && dialog?.type === 'guide' && <DemoGuide products={data.products} navigate={navigate} mutate={mutate} notify={notify} close={close}/>}
      {dialog && dialog.type !== 'guide' && !selected && <Modal title="无法查看点位" onClose={close}>设备已移除或未使用 Modbus 协议。</Modal>}
      {selected && !viewer && dialog.type === 'edit' && <Editor linked={linked.has(selected.id)} key={selected.id} device={selected} cfg={cfg} product={product}
        mutate={mutate} notify={notify} close={close} timeout={data.timeout}/>}
      {selected && dialog.type === 'preview' && <Preview cfg={cfg} device={selected} product={product} viewer={viewer} close={close}
        navigate={navigate} edit={() => setDialog({ type: 'edit', id: selected.id })}/>}
    </section>
  </div>
}
