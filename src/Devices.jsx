import {DeviceCameras} from './Cameras.jsx'
import React, { useEffect, useMemo, useState } from 'react'
import { Cable, ChevronLeft, ChevronRight, Copy, Cpu, Download, KeyRound, Plus, Send } from 'lucide-react'
import { api, fmt, Modal, Badge } from './ui.jsx'
import { displayValue, matches, RecordTable, SearchBox } from './Rules.jsx'
import { DeliveryForm, writableFields } from './Commands.jsx'
import './device.css'

const statusOf = device => device.online ? 'online' : device.lastSeen ? 'offline' : 'inactive'
const statusNames = { online: '在线', offline: '离线', inactive: '未激活' }
const pickId = value => Number(value) || undefined

function DeviceStatus({ device }) {
  const status = statusOf(device)
  return <Badge tone={status === 'online' ? 'green' : 'gray'}>{statusNames[status]}</Badge>
}

export default function Devices({ data, viewer, navigate, mutate, notify, focus, clearFocus }) {
  const [search, setSearch] = useState('')
  const [productId, setProductId] = useState()
  const [status, setStatus] = useState('')
  const [revision, setRevision] = useState(0)
  const [dialog, setDialog] = useState(null)
  const products = new Map(data.products.map(p => [p.id, p]))
  const effectiveProduct = products.has(productId) ? productId : undefined
  const device = data.devices.find(d => d.id === dialog?.id)
  const product = products.get(device?.productId)
  // 保持行位置稳定，避免自动刷新时误点相邻设备。
  const rows = data.devices.filter(d =>
    (!effectiveProduct || effectiveProduct === d.productId)
    && (!status || statusOf(d) === status)
    && matches(search, d.name, d.serial, d.location))
    .sort((a, b) => Number(a.demo) - Number(b.demo) || (a.demo ? a.id - b.id : b.id - a.id))

  function reset() {
    setSearch(''); setStatus(''); setProductId()
  }

  useEffect(() => {
    if (!focus) return
    if (focus === 'new' && !viewer) setDialog({ type: 'add' })
    else if (/^modbus(?:-\d+)?$/.test(focus) && !viewer) {
      setDialog({ type: 'add', protocol: 'Modbus', initialProduct: pickId(focus.split('-')[1]) })
    }
    else if (String(focus).startsWith('product-')) {
      setProductId(pickId(focus.slice(8)))
      setSearch(''); setStatus('')
    } else if (pickId(focus)) setDialog({ type: 'detail', id: pickId(focus) })
    clearFocus()
  }, [focus, clearFocus, viewer])

  function close() {
    setDialog(dialog?.back ? { type: 'detail', id: dialog.id } : null)
  }
  function created({ id, token }) {
    reset()
    setRevision(old => old + 1)
    setDialog({ type: 'access', id, token })
  }

  return <section className="panel ops dv-list">
    <div className="toolbar">
      <div className="row ops-filters">
        <SearchBox placeholder="搜索设备、编号或位置" value={search} onChange={setSearch} />
        <select aria-label="按产品筛选" value={effectiveProduct || ''}
          onChange={event => setProductId(pickId(event.target.value))}>
          <option value="">全部产品</option>
          {data.products.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <select aria-label="按状态筛选" value={status} onChange={event => setStatus(event.target.value)}>
          <option value="">全部状态</option>
          {Object.entries(statusNames).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </div>
      {!viewer && <button className="btn primary" onClick={() => setDialog({ type: 'add' })}>
        <Plus size={17} />新增设备
      </button>}
    </div>
    <RecordTable key={JSON.stringify([search, status, effectiveProduct, revision])}
      headers={['设备名称 / 编号', '所属产品', '协议', '状态', '安装位置', '最近上报', '操作']}
      rows={rows} reset={search || status || effectiveProduct ? reset : null}
      empty={viewer ? '还没有设备' : '新增设备后，可使用 MQTT、HTTP 接入，或配置 Modbus 采集点位。'}
      render={d => {
        const open = type => setDialog({ type, id: d.id })
        return [
          <div className="dv-name">
            <span className="dv-icon"><Cpu size={19} /></span>
            <div>
              <div className="dv-tags">
                <button className="dv-title" onClick={() => open('detail')}>{d.name}</button>
                {d.demo && <Badge tone="blue">模拟</Badge>}
              </div>
              <div className="dv-serial" title={d.serial}>{d.serial}</div>
            </div>
          </div>,
          <div className="dv-clip" title={products.get(d.productId)?.name}>{products.get(d.productId)?.name}</div>,
          d.protocol,
          <DeviceStatus device={d} />,
          <div className="dv-clip" title={d.location}>{d.location || '—'}</div>,
          <span className="dv-time">{d.lastSeen ? fmt(d.lastSeen) : '—'}</span>,
          <div className="row">
            <button className="link" onClick={() => open('detail')}>详情</button>
            {d.protocol === 'Modbus'
              ? <button className="link" onClick={() => navigate('modbus', d.id)}>点位</button>
              : !viewer && !d.demo && <button className="link" onClick={() => open('access')}>接入</button>}
            {!viewer && <button className="link" onClick={() => open('edit')}>编辑</button>}
          </div>
        ]
      }} />
    {dialog && dialog.id && !device && <Modal title="设备不可用" onClose={() => setDialog(null)}>
      此设备已移除或不可访问。
    </Modal>}
    {!viewer && (dialog?.type === 'add' || dialog?.type === 'edit' && device) &&
      <DeviceEditor device={device} products={data.products} initialProduct={dialog.initialProduct || effectiveProduct}
        initialProtocol={dialog.protocol} mutate={mutate}
        onClose={close} created={created} notify={notify} navigate={navigate} />}
    {device && dialog.type === 'detail' &&
      <Detail device={device} cameras={data.cameras} product={product} viewer={viewer} timeout={data.timeout} navigate={navigate}
        writable={writableFields(device, products, data.modbus).length > 0}
        onClose={close} open={type => setDialog({ type, id: device.id, back: true })} />}
    {device && !viewer && dialog.type === 'access' &&
      <Access device={device} product={product} token={dialog.token} mqttPort={data.mqttPort}
        mutate={mutate} notify={notify} onClose={close} />}
    {device && !viewer && dialog.type === 'command' &&
      <DeliveryForm initialDevice={device} targets={[device]} products={products} modbus={data.modbus} mutate={mutate} close={close}
        done={() => { close(); notify('指令已提交，请查看设备回执') }} />}
  </section>
}

function DeviceEditor({ device, products, initialProduct, initialProtocol, onClose, created, notify, mutate, navigate }) {
  const [name, setName] = useState(device?.name || '')
  const [location, setLocation] = useState(device?.location || '')
  const [serial, setSerial] = useState('')
  const [protocol, setProtocol] = useState(initialProtocol || 'MQTT')
  const [productId, setProductId] = useState(products.find(p => p.id === initialProduct)?.id || products[0]?.id || '')
  const [deleting, setDeleting] = useState(false)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState('')
  const title = deleting ? '删除设备' : device ? '编辑设备' : '新增设备'
  if (!device && !products.length) return <Modal title={title} onClose={onClose}>
    <p>请先创建产品，定义设备可以上报和接收的属性。</p>
    <div className="actions">
      <button className="btn" onClick={onClose}>取消</button>
      <button className="btn primary" onClick={() => navigate('products')}>前往产品管理</button>
    </div>
  </Modal>

  async function save(event) {
    event.preventDefault()
    if (busy || (deleting ? confirm !== device.serial : !name.trim())) return
    setBusy(true)
    const body = { name: name.trim(), location: location.trim() }
    try {
      if (device) {
        await mutate('/devices/' + device.id, deleting ? {} : body, deleting ? 'DELETE' : 'PUT')
        notify(deleting ? '设备及相关记录已删除' : '设备已更新')
        onClose()
      } else {
        const result = await mutate('/devices', { ...body, serial, productId, protocol })
        if (protocol === 'Modbus') {
          notify('设备已创建，请配置连接和采集点位')
          navigate('modbus', result.id)
        } else created(result)
      }
    } catch { setBusy(false) }
  }
  return <Modal title={title} onClose={() => !busy && onClose()}>
    <form className="stack dv-wrap" onSubmit={save}>
      {deleting ? <>
        <div className="dv-warn">此操作将永久删除「{device.name}」及其上报历史、告警、指令和以它为触发源的编排。相关升级任务将撤销，控制该设备的编排将停用。</div>
        <label>请输入设备编号 {device.serial} 确认删除
          <input required value={confirm} onChange={e => setConfirm(e.target.value)} />
        </label>
      </> : <>
        <label>设备名称
          <input required maxLength={60} placeholder="例如，冷库 1 号探头" value={name} onChange={e => setName(e.target.value)} />
        </label>
        {device ? <div className="dv-note">设备编号 {device.serial} · {device.protocol} · {products.find(p => p.id === device.productId)?.name}</div>
          : <>
            <div className="grid2">
              <label>所属产品
                <select required value={productId} onChange={e => setProductId(Number(e.target.value))}>
                  {products.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </label>
              <label>接入协议
                <select value={protocol} onChange={e => setProtocol(e.target.value)}>
                  <option>MQTT</option><option>HTTP</option><option>Modbus</option>
                </select>
              </label>
            </div>
            {protocol === 'Modbus' && <div className="ops-note">设备创建后可配置 TCP 或 RTU 与采集点位。平台主动读取，无需设备密钥。</div>}
            <div>
              <label>设备编号
                <input required maxLength={64} placeholder="例如，SENSOR-001" value={serial} pattern="^[A-Za-z0-9_\-]{1,64}$"
                  title="仅限英文字母、数字、下划线和短横线" onChange={e => setSerial(e.target.value)} />
              </label>
              <div className="dv-note">使用唯一编号，仅限字母、数字、下划线和短横线。编号、产品和协议创建后不可更改。</div>
            </div>
          </>}
        <label>安装位置（选填）
          <input maxLength={100} placeholder="例如，A 栋一层" value={location} onChange={e => setLocation(e.target.value)} />
        </label>
      </>}
      <div className="actions">
        {!!device && !deleting && <button type="button" className="btn danger dv-left" disabled={busy}
          onClick={() => { setDeleting(true); setConfirm('') }}>删除设备</button>}
        <button type="button" className="btn" disabled={busy} onClick={() => deleting ? setDeleting(false) : onClose()}>
          {deleting ? '返回' : '取消'}
        </button>
        <button type="submit" className={'btn ' + (deleting ? 'danger' : 'primary')}
          disabled={busy || (deleting ? confirm !== device.serial : !name.trim())}>
          {busy ? '提交中…' : deleting ? '确认删除' : device ? '保存修改' : '创建设备'}
        </button>
      </div>
    </form>
  </Modal>
}

function CopyBlock({ text, notify, label }) {
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      notify('已复制' + label)
    } catch {
      notify('无法访问剪贴板，请手动选择并复制')
    }
  }
  return <div className="dv-copy">
    <code>{text}</code>
    <button className="btn small" aria-label={'复制' + label} onClick={copy}><Copy size={14} />复制</button>
  </div>
}

function Access({ device, product, token, mqttPort, notify, mutate, onClose }) {
  const [secret, setSecret] = useState(token)
  const [reset, setReset] = useState(false)
  const [busy, setBusy] = useState(false)
  const mqtt = device.protocol === 'MQTT'
  const { serial } = device
  const base = mqtt ? 'iot/' + serial : window.location.origin + '/api/ingest/' + serial
  const payload = Object.fromEntries(product.fields.map(f => [f.key, f.type === 'boolean' ? false : 0]))

  async function renew() {
    if (busy) return
    setBusy(true)
    try {
      const next = await mutate('/devices/' + device.id + '/reset', {})
      setSecret(next.token)
      setReset(false)
    } catch { /* 请求失败时保留确认界面，允许重试 */ }
    finally { setBusy(false) }
  }

  return <Modal title={reset ? '重置设备密钥' : token ? '设备已创建 · 接入信息' : '设备接入'} width={640}
    onClose={() => !busy && onClose()}>
    {reset ? <div className="stack dv-wrap">
      <div className="dv-warn">重置后「{device.name}」的原密钥将立即失效，需要重新配置设备连接。确定继续吗？</div>
      <div className="actions">
        <button className="btn" disabled={busy} onClick={() => setReset(false)}>取消</button>
        <button className="btn danger" disabled={busy} onClick={renew}>确认重置</button>
      </div>
    </div> : <div className="stack dv-wrap">
      <div className="row"><strong>{device.name}</strong><Badge tone="blue">{device.protocol}</Badge></div>
      {secret ? <div className="dv-warn">
        <strong>设备密钥仅显示一次，请复制并妥善保管。</strong>
        <CopyBlock text={secret} notify={notify} label="设备密钥" />
      </div> : <div className="between">
        <span className="muted">已生成密钥，遗失后可重置。</span>
        <button className="btn small" onClick={() => setReset(true)}><KeyRound size={15} />重置密钥</button>
      </div>}
      {mqtt ? <>
        {mqttPort ? <div>MQTT 3.1.1 · <code>{window.location.hostname}:{mqttPort}</code></div>
          : <div className="dv-warn">MQTT 服务当前不可用，请检查服务进程和端口。</div>}
        <div>客户端 ID 和用户名均填 <code>{serial}</code>，密码填设备密钥。启用清理会话，关闭保留消息和遗嘱。</div>
      </> : <div>
        请求头 <code>Authorization: Bearer &lt;设备密钥&gt;</code>。POST 请求使用 <code>application/json</code>。
      </div>}
      <div>
        <strong>{mqtt ? '发布属性' : '上报属性 · POST'}</strong>
        <CopyBlock text={base + '/telemetry'} label="上报地址" notify={notify} />
        <div className="dv-note">数据格式示例，请替换为实际读数</div>
        <CopyBlock text={JSON.stringify(payload)} label="示例" notify={notify} />
      </div>
      {product.fields.some(f => f.writable) && <>
        <div>
          <strong>{mqtt ? '订阅指令' : '获取待执行指令 · GET'}</strong>
          <CopyBlock text={base + (mqtt ? '/command' : '/commands')} label="指令地址" notify={notify} />
          <div className="dv-note">按 id 去重，只执行有效期内的指令。回执 id 要与收到的指令一致。</div>
        </div>
        <div>
          <strong>{mqtt ? '发布回执' : '提交回执 · POST'}</strong>
          <CopyBlock text={base + '/ack'} label="回执地址" notify={notify} />
          <div className="dv-note">示例 <code>{'{"id":1,"ok":true,"message":"执行成功"}'}</code></div>
        </div>
      </>}
      <div className="actions"><button className="btn primary" onClick={onClose}>
        {secret ? '已保存密钥，完成' : '完成'}
      </button></div>
    </div>}
  </Modal>
}

const read = (values, field) => values && Object.hasOwn(values, field.key) ? values[field.key] : null

function Detail({ device, cameras, product, viewer, timeout, onClose, open, navigate, writable }) {
  const [hours, setHours] = useState(24)
  const [key, setKey] = useState(product.fields[0].key)
  const field = product.fields.find(f => f.key === key) || product.fields[0]
  const modbus = device.protocol === 'Modbus'
  return <Modal title="设备详情" onClose={onClose} width={850}>
    <div className="stack dv-wrap">
      <div className="between">
        <div>
          <div className="row">
            <strong>{device.name}</strong>
            <DeviceStatus device={device} />
            {device.demo && <Badge tone="blue">模拟</Badge>}
          </div>
          <div className="dv-note">{device.serial} · {device.protocol} · {product.name}{device.location ? ' · ' + device.location : ''}</div>
        </div>
        {(!viewer || modbus) && <div className="row">
          {modbus
            ? <button className="btn" onClick={() => navigate('modbus', device.id)}><Cable size={15} />采集点位</button>
            : !device.demo && <button className="btn" onClick={() => open('access')}><KeyRound size={15} />设备接入</button>}
          {!viewer && writable && <button className="btn primary" onClick={() => open('command')}><Send size={15} />下发指令</button>}
        </div>}
      </div>
      <DeviceCameras cameras={cameras} deviceId={device.id} navigate={navigate}/>
      <div>
        <div className="between">
          <strong>最新读数</strong>
          <span className="dv-note">{device.lastSeen ? '最近上报 ' + fmt(device.lastSeen) : '尚未上报'} · {timeout} 秒未上报视为离线</span>
        </div>
        <div className="dv-metrics">{product.fields.map(f =>
          <button key={f.key} onClick={() => setKey(f.key)} aria-pressed={field.key === f.key}>
            <span>{f.name}</span>
            <strong>{displayValue(read(device.values, f), f)}</strong>
          </button>
        )}</div>
      </div>
      <div className="between">
        <strong>历史数据</strong>
        <div className="row dv-filter">
          <select aria-label="图表属性" value={field.key} onChange={event => setKey(event.target.value)}>
            {product.fields.map(f => <option key={f.key} value={f.key}>{f.name} · {f.key}</option>)}
          </select>
          <select aria-label="历史时间范围" value={hours} onChange={e => setHours(Number(e.target.value))}>
            <option value={1}>近 1 小时</option><option value={24}>近 24 小时</option>
            <option value={168}>近 7 天</option><option value={720}>近 30 天</option>
          </select>
        </div>
      </div>
      <History key={hours} hours={hours} device={device} field={field} fields={product.fields} />
    </div>
  </Modal>
}

function exportCsv(rows, fields, serial) {
  // 标识符已限制为字母开头，值仅有数字和布尔类型，不把用户自定义文本写入表格。
  const columns = ['time', ...fields.map(f => f.key)]
  const body = rows.map(r => [fmt(r.ts), ...fields.map(f => read(r.values, f))].join(','))
  const csv = '\uFEFF' + [columns.join(','), ...body].join('\r\n')
  const href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = href
  a.download = serial + '-' + Date.now() + '.csv'
  a.click()
  setTimeout(() => URL.revokeObjectURL(href), 1000)
}

function History({ hours, device, field, fields }) {
  const [rows, setRows] = useState(null)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [num, setNum] = useState(1)
  const size = 6
  useEffect(() => {
    let active = true
    api('/devices/' + device.id + '/history?hours=' + hours)
      .then(data => { if (active) { setRows(data.rows); setError('') } })
      .catch(err => { if (active) setError(err.message || '获取数据失败') })
    return () => { active = false }
  }, [hours, device.id, device.lastSeen, retry])

  if (error) return <div className="empty">{error}　<button className="link"
    onClick={() => { setRetry(retry + 1); setError('') }}>重试</button></div>
  if (!rows) return <div className="empty">正在加载历史数据…</div>
  if (!rows.length) return <div className="empty">此时间范围内没有上报记录。</div>

  const page = Math.min(num, Math.ceil(rows.length / size))
  const end = rows.length - (page - 1) * size
  const part = rows.slice(Math.max(0, end - size), end).reverse()
  return <>
    <Trend rows={rows} field={field} />
    <div>
      <div className="between dv-history">
        <span className="dv-note">共 {rows.length} 条 · 最多显示和导出最近 2,000 条上报</span>
        <button className="btn small" onClick={() => exportCsv(rows, fields, device.serial)}>
          <Download size={15} />导出 CSV
        </button>
      </div>
      <div className="table-wrap">
        <table>
          <thead><tr><th>上报时间</th>{fields.map(f => <th key={f.key}>{f.name}{f.unit ? ' (' + f.unit + ')' : ''}</th>)}</tr></thead>
          <tbody>{part.map((record, i) => <tr key={i}>
            <td className="dv-time">{fmt(record.ts)}</td>{fields.map(f =>
              <td key={f.key}>{displayValue(read(record.values, f))}</td>)}
          </tr>)}</tbody>
        </table>
      </div>
      {rows.length > size && <div className="row dv-page">
        <button className="btn small" disabled={page <= 1} onClick={() => setNum(page - 1)}
          aria-label="上一页"><ChevronLeft size={15} /></button>
        {page} / {Math.ceil(rows.length / size)}
        <button className="btn small" disabled={page * size >= rows.length} onClick={() => setNum(page + 1)}
          aria-label="下一页"><ChevronRight size={15} /></button>
      </div>}
    </div>
  </>
}

function Trend({ rows, field }) {
  const [hover, setHover] = useState(null)
  const series = useMemo(() => {
    const samples = rows.filter(r => Object.hasOwn(r.values, field.key))
    if (!samples.length) return null
    const first = samples[0].ts
    const duration = samples.at(-1).ts - first
    const numbers = samples.map(r => Number(r.values[field.key]))
    const binary = field.type === 'boolean'
    const min = binary ? 0 : Math.min(...numbers)
    const max = binary ? 1 : Math.max(...numbers)
    const points = samples.map((r, i) => ({
      x: duration ? (r.ts - first) / duration : samples.length > 1 ? i / (samples.length - 1) : .5,
      y: max === min ? .5 : (max - numbers[i]) / (max - min),
      ts: r.ts, value: r.values[field.key]
    }))
    const path = points.map(({ x, y }, i) => !i ? 'M' + x + ' ' + y :
      binary ? 'H' + x + 'V' + y : 'L' + x + ' ' + y).join('')
    const label = n => binary ? (n ? '真' : '假') : String(+n.toPrecision(6))
    return { points, path, high: label(max), low: label(min) }
  }, [rows, field.key, field.type])

  if (!series) return <div className="empty">此时间范围内未上报「{field.name}」。</div>
  const { points, path, high, low } = series
  const selected = hover == null ? points.at(-1) : points.reduce((nearest, next) =>
    Math.abs(next.x - hover) < Math.abs(nearest.x - hover) ? next : nearest)
  function inspect(event) {
    const rect = event.currentTarget.getBoundingClientRect()
    setHover((event.clientX - rect.left) / rect.width)
  }
  return <div className="dv-trend">
    <div className="between">
      <span><strong>{field.name}　{displayValue(selected.value, field)}</strong></span>
      <span>{fmt(selected.ts)}</span>
    </div>
    <div className="dv-plot">
      <div className={'dv-axis' + (high === low ? ' dv-flat' : '')}>
        <span>{high}</span>
        {high !== low && <span>{low}</span>}
      </div>
      <div>
        <div className="dv-line" onPointerMove={inspect} onPointerLeave={() => setHover(null)}>
          <svg viewBox="0 0 1 1" preserveAspectRatio="none" role="img" aria-label={field.name + '历史趋势'}>
            <path d={path} fill="none" stroke="var(--blue)" strokeWidth="2" vectorEffect="non-scaling-stroke" />
          </svg>
          <span style={{ left: selected.x * 100 + '%', top: selected.y * 100 + '%' }} />
        </div>
        <div className="dv-ticks">
          <span>{fmt(points[0].ts).slice(5)}</span>
          {points.length > 1 && <span>{fmt(points.at(-1).ts).slice(5)}</span>}
        </div>
      </div>
    </div>
  </div>
}
