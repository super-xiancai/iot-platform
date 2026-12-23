import {coversAlert} from './Recordings.jsx'
import {DeviceCameras} from './Cameras.jsx'
import React, { useEffect, useState } from 'react'
import { Check, Info, Film } from 'lucide-react'
import { Badge, fmt, Modal } from './ui.jsx'
import { condition, DeviceLink, displayValue, Level, matches, RecordTable, SearchBox, useTask } from './Rules.jsx'

export default function Alerts({ data, mutate, notify, viewer, navigate, focus, clearFocus }) {
  const [status, setStatus] = useState(focus === 'open' ? 'open' : 'all')
  const [query, setQuery] = useState('')
  const [level, setLevel] = useState('')
  const [selectedId, setSelectedId] = useState(null)
  const [busy, run] = useTask()
  const products = new Map(data.products.map(p => [p.id, p]))
  const devices = new Map(data.devices.map(d => [d.id, d]))
  const clips = data.recordings.filter(row => row.status === 'ready')
  const fieldOf = a => products.get(devices.get(a.deviceId)?.productId)?.fields.find(f => f.key === a.key)
  const pending = data.pendingAlerts ?? data.alerts.filter(a => !a.handledAt)
  const records = status === 'open' ? pending : data.alerts
  const selected = data.alerts.find(a => a.id === selectedId) ?? pending.find(a => a.id === selectedId)
  const handled = data.alerts.filter(a => a.handledAt).length
  const tabs = [
    ['all', data.alerts.length >= 500 ? '最近' : '全部', data.alerts.length],
    ['open', '待处理', data.open ?? pending.length],
    ['done', '已处理', handled],
  ]
  const reset = () => { setStatus('all'); setQuery(''); setLevel('') }

  useEffect(() => {
    if (focus === 'open') {
      setStatus('open')
      setQuery('')
      setLevel('')
      clearFocus()
    }
  }, [focus, clearFocus])

  const filtered = records.filter(a => {
    const device = devices.get(a.deviceId)
    return (status === 'all' || status === (a.handledAt ? 'done' : 'open')) &&
      (!level || level === a.level) &&
      matches(query, a.name, a.flow?.name, a.key, fieldOf(a)?.name, device?.name, device?.serial, a.handledBy)
  })

  const close = () => { if (!busy) setSelectedId(null) }
  const handle = () => run(async () => {
    await mutate('/alerts/' + selected.id + '/handle', {})
    setSelectedId(null)
    notify('告警已标记为已处理')
  })

  return <div className="panel ops">
    <div className="toolbar">
      <div className="ops-tabs" role="group" aria-label="处理状态">
        {tabs.map(([value, label, count]) =>
          <button key={value} aria-pressed={status === value} onClick={() => setStatus(value)}>
            {label} <span>{count}</span>
          </button>)}
      </div>
      <div className="row ops-filters">
        <SearchBox placeholder="搜索设备、规则或处理人" value={query} onChange={setQuery} />
        <select aria-label="筛选告警级别" value={level} onChange={e => setLevel(e.target.value)}>
          <option value="">全部级别</option><option value="critical">严重</option><option value="warning">一般</option>
        </select>
      </div>
    </div>
    <RecordTable key={JSON.stringify([query, level, status])}
      headers={['告警规则', '级别', '设备', '触发值', '触发时间', '处理状态']}
      rows={filtered} limited={records.length >= 500 && (status === 'open' ? '最近 500 条待处理告警' : '最近 500 条告警')}
      reset={query || level || status !== 'all' ? reset : null}
      empty="暂无告警记录"
      render={a => {
        const field = fieldOf(a)
        const hasClip = clips.some(row => coversAlert(row, a))
        return [
          <><strong>{a.name}</strong><div className="ops-sub">{a.flow?'编排 · '+a.flow.name:condition(a, field)}</div></>,
          <Level level={a.level} />,
          <DeviceLink device={devices.get(a.deviceId)} navigate={navigate} />,
          <span className={a.level === 'critical' ? 'ops-critical' : 'ops-warning'}>{displayValue(a.value, field)}</span>,
          <><span className="ops-time">{fmt(a.createdAt)}</span>
            {hasClip && <div><button className="link" onClick={() => navigate('recordings', 'alert-' + a.id)}>
              <Film size={14}/>查看录像
            </button></div>}</>,
          a.handledAt
            ? <><div className="row"><Badge tone="green">已处理</Badge>{a.handledBy}</div>
                <div className="ops-sub ops-time">{fmt(a.handledAt)}</div></>
            : <div className="row">
                <Badge tone="orange">待处理</Badge>
                {!viewer && <button className="link" onClick={() => setSelectedId(a.id)}>处理</button>}
              </div>
        ]
      }} />
    {!viewer && selected && <Modal title="处理告警" onClose={close} width={470}>
      <div className="stack">
        <div className="ops-prompt"><Level level={selected.level} /> <strong>{selected.name}</strong></div>
        <dl className="ops-details">
          <dt>设备</dt><dd>{devices.get(selected.deviceId)?.name} · {devices.get(selected.deviceId)?.serial}</dd>
          <dt>触发时间</dt><dd>{fmt(selected.createdAt)}</dd>
          <dt>触发条件</dt><dd>{selected.flow?.summary||condition(selected, fieldOf(selected))}</dd>
          <dt>触发值</dt><dd>{displayValue(selected.value, fieldOf(selected))}</dd>
        </dl>
        <DeviceCameras alertId={selected.id} cameras={data.cameras} deviceId={selected.deviceId} navigate={navigate}/>
        <div className="ops-note"><Info size={16} />
          <span>{selected.handledAt
            ? '该告警已由 ' + selected.handledBy + ' 处理。'
            : '请先核实现场情况。确认后将记录当前账号和处理时间，设备状态不会因本次操作而改变。'}</span>
        </div>
        <div className="actions">
          <button className="btn" disabled={busy} onClick={close}>{selected.handledAt ? '关闭' : '取消'}</button>
          {!selected.handledAt && <button className="btn primary" disabled={busy} onClick={handle}>
            <Check size={16} />标记为已处理
          </button>}
        </div>
      </div>
    </Modal>}
  </div>
}


