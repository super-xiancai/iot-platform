import React, { useState } from 'react'
import { Info, Send } from 'lucide-react'
import { Badge, fmt, Modal } from './ui.jsx'
import { DeviceLink, displayValue, FieldInput, matches, parseValue, RecordTable, SearchBox, useTask } from './Rules.jsx'

const statuses = {
  pending: ['等待回执', 'blue'],
  success: ['执行成功', 'green'],
  failed: ['执行失败', 'red'],
  expired: ['已过期', 'gray'],
}

function configuration(device, modbus) {
  return device?.protocol === 'Modbus' ? modbus?.find(c => c.deviceId === device.id) : null
}

export function writableFields(device, products, modbus) {
  const fields = products.get(device?.productId)?.fields.filter(f => f.writable) || []
  if (device?.protocol !== 'Modbus') return fields
  const cfg = configuration(device, modbus)
  if (!device.online || !cfg?.online || !cfg.enabled || !cfg.allowWrite) return []
  return fields.filter(f => cfg.writableKeys?.includes(f.key))
}

function addressText(cfg, point) {
  const link = cfg.mode === 'tcp' ? cfg.host + ':' + cfg.port : cfg.serialPort
  return link + ' · 站号 ' + cfg.unitId + ' · ' + (point.fc === 1 ? '线圈 ' : '保持寄存器 ') + point.address
}

export function DeliveryForm({ targets, products, modbus, close, mutate, done, initialDevice }) {
  const [busy, run] = useTask()
  const [targetId, setTargetId] = useState(initialDevice ? String(initialDevice.id) : '')
  const [key, setKey] = useState(() =>
    writableFields(initialDevice, products, modbus)[0]?.key || '')
  const [raw, setRaw] = useState('')
  const [review, setReview] = useState(null)
  const device = targets.find(d => d.id === Number(targetId))
  const fields = writableFields(device, products, modbus)
  const field = fields.find(f => f.key === key)
  const cfg = configuration(device, modbus)
  const point = cfg?.points.find(p => p.key === key)
  const destination = point ? addressText(cfg, point) : ''
  const signature = JSON.stringify([targetId, key, destination, point, cfg?.revision])
  const blocked = !!cfg && (!point || cfg.status !== 'ok')
  const value = parseValue(raw, field)
  const latest = device && Object.hasOwn(device.values, key) ? device.values[key] : null

  const cancel = () => { if (!busy) close() }
  const send = body => run(async () => {
    await mutate('/commands', body)
    done()
  })

  function chooseTarget(id) {
    const chosen = targets.find(d => d.id === Number(id))
    const first = writableFields(chosen, products, modbus)[0]
    setTargetId(id)
    setKey(first?.key || '')
    setRaw('')
  }

  if (review === signature && device && field) {
    return <Modal title="确认下发" onClose={cancel} width={480}>
      <div className="stack">
        <dl className="ops-details">
          <dt>目标设备</dt><dd>{device.name} · {device.serial}</dd>
          <dt>安装位置</dt><dd>{device.location || '—'}</dd>
          <dt>控制属性</dt><dd>{field.name} ({field.key})</dd>
          {point && <><dt>写入位置</dt><dd>{destination}</dd>
            {point.fc === 3 && <><dt>换算关系</dt><dd>工程值 = 原值 × {point.scale} + {point.offset}</dd></>}</>}
          <dt>最近上报值</dt><dd>{displayValue(latest, field)}</dd>
          <dt>下发值</dt><dd><strong>{displayValue(value, field)}</strong></dd>
        </dl>
        <div className={'ops-note' + (device.online && !cfg ? '' : ' ops-caution')}><Info size={16} />
          {cfg ? <span>{blocked ? '通信繁忙，请等待下一次采集成功。'
            : '确认后会立即写入现场设备，并回读核对。请复核地址、下发值与设备安全状态。断线时不排队。'}</span>
            : <span>{device.online ? '设备在线。' : '设备当前离线，指令将排队。'}
                指令在下发后 5 分钟内有效，请确认现场允许执行此操作。</span>}
        </div>
        <div className="actions">
          <button className="btn" disabled={busy} onClick={() => setReview(false)}>返回修改</button>
          <button className="btn primary" disabled={busy || value === null || blocked}
            onClick={() => send({ deviceId: device.id, key, value, modbusRevision: cfg?.revision })}>
            <Send size={15} />确认下发
          </button>
        </div>
      </div>
    </Modal>
  }

  return <Modal title="下发指令" onClose={cancel} width={480}>
    <form className="stack" onSubmit={e => { e.preventDefault(); if (value !== null && !blocked) setReview(signature) }}>
      <label>目标设备
        <select required disabled={!!initialDevice} value={device ? targetId : ''} onChange={e => chooseTarget(e.target.value)}>
          <option value="">请选择设备</option>
          {targets.map(d => <option key={d.id} value={d.id}>
            {d.name} · {d.serial}（{d.demo ? '模拟 · ' : ''}{d.online ? '在线' : '离线'}）
          </option>)}
        </select>
      </label>
      {device && <>
        <label>控制属性
          <select required value={field ? key : ''} onChange={e => { setKey(e.target.value); setRaw('') }}>
            {!field && <option value="">请选择属性</option>}
            {fields.map(f => <option key={f.key} value={f.key}>{f.name} ({f.key})</option>)}
          </select>
        </label>
        {field && <FieldInput label="下发值" field={field} value={raw} onChange={setRaw} />}
      </>}
      <div className="ops-note"><Info size={16} />
        <span>{!device || !field ? '仅显示可下发指令的设备。Modbus 需已启用写入、有可写点位且通信正常。'
          : blocked ? '通信忙或采集未成功，暂时不能写入。'
          : point ? destination + '。下发时使用物模型工程值。'
          : '最近上报值为 ' + displayValue(latest, field) + '。' +
            (device.demo ? '模拟设备仅用于验证控制流程。' : '设备收到指令后需回传执行结果。')}</span>
      </div>
      <div className="actions">
        <button type="button" className="btn" disabled={busy} onClick={cancel}>取消</button>
        <button className="btn primary" disabled={busy || value === null || blocked}>核对指令</button>
      </div>
    </form>
  </Modal>
}

export default function Commands({ data, mutate, notify, viewer, navigate }) {
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('')
  const [creating, setCreating] = useState(false)
  const [revision, setRevision] = useState(0)
  const devices = new Map(data.devices.map(d => [d.id, d]))
  const products = new Map(data.products.map(p => [p.id, p]))
  const hasModbus = data.devices.some(d => d.protocol === 'Modbus')
  const targets = data.devices.filter(d => writableFields(d, products, data.modbus).length)
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN') || a.id - b.id)
  const fieldOf = c => products.get(devices.get(c.deviceId)?.productId)?.fields.find(f => f.key === c.key)
  const filtered = data.commands.filter(c => {
    const device = devices.get(c.deviceId)
    return (!status || c.status === status) &&
      matches(query, device?.serial, device?.name, c.id, c.key, fieldOf(c)?.name, c.username)
  })
  const reset = () => { setQuery(''); setStatus('') }
  const done = () => {
    setCreating(false)
    reset()
    setRevision(n => n + 1)
    notify('指令已提交，请查看设备回执')
  }

  return <div className="panel ops">
    <div className="toolbar">
      <div className="row ops-filters">
        <SearchBox value={query} onChange={setQuery} placeholder="搜索设备、属性或下发人" />
        <select aria-label="筛选执行状态" value={status} onChange={e => setStatus(e.target.value)}>
          <option value="">全部状态</option>
          {Object.entries(statuses).map(([key, [label]]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </div>
      {!viewer && (targets.length
        ? <button className="btn primary" onClick={() => setCreating(true)}><Send size={16} />下发指令</button>
        : <button className="btn" onClick={() => navigate(hasModbus ? 'modbus' : data.devices.length ? 'products' : 'devices')}>
            {hasModbus ? '检查 Modbus 点位' : data.devices.length ? '设置可写属性' : '添加设备'}
          </button>)}
    </div>
    <RecordTable key={JSON.stringify([query, status, revision])}
      headers={['设备', '指令内容', '下发人', '下发时间', '执行状态', '回执信息']}
      rows={filtered} limited={data.commands.length >= 500}
      reset={query || status ? reset : null}
      empty={viewer || targets.length ? '暂无指令记录' : hasModbus
        ? '暂无可下发的设备。请检查物模型、Modbus 点位写入权限与通信状态。'
        : '请先添加具有可写属性的设备，再下发指令。'}
      render={c => {
        const field = fieldOf(c)
        const [label, tone] = statuses[c.status]
        const pending = c.status === 'pending'
        const expired = c.status === 'expired'
        return [
          <DeviceLink device={devices.get(c.deviceId)} navigate={navigate} />,
          <><strong>{field?.name || c.key} = {displayValue(c.value, field)}</strong>
            <div className="ops-sub">#{c.id} · {c.key}</div></>,
          c.username,
          <span className="ops-time">{fmt(c.createdAt)}</span>,
          <Badge tone={tone}>{label}</Badge>,
          <>{pending ? '等待设备回复' : expired ? '有效期内未收到回执' : c.message || '—'}
            <div className="ops-sub ops-time">
              {pending || expired ? fmt(c.expiresAt) + ' 到期' : c.finishedAt ? fmt(c.finishedAt) : ''}
            </div></>
        ]
      }} />
    {!viewer && creating && <DeliveryForm targets={targets} products={products} modbus={data.modbus}
      close={() => setCreating(false)} mutate={mutate} done={done} />}
  </div>
}

