import React, { useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Info, Plus, Search } from 'lucide-react'
import { Badge, Modal } from './ui.jsx'
import './operations.css'

const PAGE_SIZE = 12
const operators = { '>': '>', '<': '<', '>=': '≥', '<=': '≤', '==': '=' }

export function displayValue(value, field) {
  if (value == null) return '—'
  if (typeof value === 'boolean') return value ? '真 (true)' : '假 (false)'
  return String(value) + (field?.unit ? ' ' + field.unit : '')
}

export function condition(record, field) {
  return [field?.name || record.key, operators[record.op], displayValue(record.threshold, field)].join(' ')
}

export function Level({ level }) {
  const critical = level === 'critical'
  return <Badge tone={critical ? 'red' : 'orange'}>{critical ? '严重' : '一般'}</Badge>
}

export function matches(query, ...parts) {
  const keyword = query.trim().toLowerCase()
  return !keyword || parts.some(value => String(value ?? '').toLowerCase().includes(keyword))
}

export function SearchBox({ value, onChange, placeholder }) {
  return <div className="ops-search">
    <Search size={16} aria-hidden="true" />
    <input type="search" aria-label={placeholder} value={value} placeholder={placeholder}
      onChange={e => onChange(e.target.value)} />
  </div>
}

export function DeviceLink({ device, navigate }) {
  if (!device) return <span className="muted">设备已删除</span>
  return <button className="link ops-device" onClick={() => navigate('devices', device.id)}>
    {device.name}<span className="muted">{device.serial}</span>
  </button>
}

// 各表共用分页和窄屏标签，分页只在变更筛选条件时重置。
export function RecordTable({ headers, rows, render, limited, empty, reset }) {
  const [page, setPage] = useState(1)
  const count = Math.ceil(rows.length / PAGE_SIZE)
  const current = Math.min(page, count)
  if (!rows.length) return <div className="empty ops-empty">
    {reset ? <>没有符合条件的记录 <button className="link" onClick={reset}>清空筛选</button></> : empty}
  </div>
  return <>
    <div className="table-wrap">
      <table className="ops-table">
        <thead><tr>{headers.map(h => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>{rows.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE).map(record =>
          <tr key={record.id}>{render(record).map((cell, i) =>
            <td key={headers[i]} data-label={headers[i]}><div>{cell}</div></td>)}</tr>
        )}</tbody>
      </table>
    </div>
    <div className="between ops-footer">
      <span className="muted">共 {rows.length} 条{limited && ' · 筛选范围为' + (limited === true ? '最近 500 条' : limited)}</span>
      {count > 1 && <div className="row">
        <button className="btn small" aria-label="上一页" disabled={current <= 1}
          onClick={() => setPage(current - 1)}><ChevronLeft size={15} /></button>
        {current} / {count}
        <button className="btn small" aria-label="下一页" disabled={current >= count}
          onClick={() => setPage(current + 1)}><ChevronRight size={15} /></button>
      </div>}
    </div>
  </>
}

// 变更失败时由外层 mutate 提示错误，保留表单以便更正。
export function useTask() {
  const locked = useRef(false)
  const [busy, setBusy] = useState(false)
  async function run(task) {
    if (locked.current) return
    locked.current = true
    setBusy(true)
    try { await task() }
    catch { /* mutate 已显示错误 */ }
    finally {
      locked.current = false
      setBusy(false)
    }
  }
  return [busy, run]
}

export function FieldInput({ field, value, onChange, label }) {
  const props = { value, required: true, onChange: e => onChange(e.target.value) }
  return <label>{label}{field?.unit ? ' (' + field.unit + ')' : ''}
    {field?.type === 'boolean'
      ? <select {...props}>
          <option value="">请选择布尔值</option>
          <option value="true">真 (true)</option>
          <option value="false">假 (false)</option>
        </select>
      : <input {...props} type="number" step="any" placeholder="请输入数值" />}
  </label>
}

export function parseValue(value, field) {
  if (!field || value === '') return null
  if (field.type === 'boolean') return ['true', 'false'].includes(value) ? value === 'true' : null
  return Number.isFinite(Number(value)) ? Number(value) : null
}

function RuleEditor({ rule, data, close, save, busy }) {
  const [name, setName] = useState(rule?.name || '')
  const [productId, setProductId] = useState(rule?.productId ?? data.products[0]?.id)
  const product = data.products.find(p => p.id === productId)
  const [key, setKey] = useState(rule?.key ?? product?.fields[0]?.key)
  const field = product?.fields.find(f => f.key === key)
  const [op, setOp] = useState(rule?.op || '>')
  const [value, setValue] = useState(String(rule?.threshold ?? ''))
  const [level, setLevel] = useState(rule?.level || 'warning')
  const [enabled, setEnabled] = useState(rule?.enabled ?? true)
  const booleanField = field?.type === 'boolean'
  const threshold = parseValue(value, field)
  const affected = data.devices.filter(device => device.productId === productId).length

  function changeField(nextKey) {
    setKey(nextKey)
    setValue('')
    setOp('>')
  }
  function submit(e) {
    e.preventDefault()
    if (!field || threshold == null || !name.trim()) return
    save({ name: name.trim(), productId, key, op: booleanField ? '==' : op, threshold, level, enabled })
  }

  return <Modal title={rule ? '编辑规则' : '新增规则'} onClose={close}>
    <form className="stack" onSubmit={submit}>
      <label>规则名称
        <input required maxLength={60} value={name} onChange={e => setName(e.target.value)}
          placeholder="例如，冷库温度上限" />
      </label>
      <div className="grid2">
        <label>适用产品
          <select value={productId} onChange={e => {
            const id = Number(e.target.value)
            setProductId(id)
            changeField(data.products.find(p => p.id === id)?.fields[0]?.key)
          }}>
            {!product && <option value={productId}>产品已删除，请重新选择</option>}
            {data.products.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <label>监测属性
          <select value={key} onChange={e => changeField(e.target.value)}>
            {!field && <option value={key}>属性不可用，请重新选择</option>}
            {product?.fields.map(f => <option key={f.key} value={f.key}>{f.name} ({f.key})</option>)}
          </select>
        </label>
        <label>比较条件
          <select disabled={booleanField} value={booleanField ? '==' : op} onChange={e => setOp(e.target.value)}>
            <option value=">">大于 (&gt;)</option><option value=">=">大于等于 (≥)</option>
            <option value="<">小于 (&lt;)</option><option value="<=">小于等于 (≤)</option>
            <option value="==">等于 (=)</option>
          </select>
        </label>
        <FieldInput field={field} label="阈值" value={value} onChange={setValue} />
        <label>告警级别
          <select value={level} onChange={e => setLevel(e.target.value)}>
            <option value="warning">一般</option><option value="critical">严重</option>
          </select>
        </label>
        <label>规则状态
          <select value={String(enabled)} onChange={e => setEnabled(e.target.value === 'true')}>
            <option value="true">启用</option><option value="false">停用</option>
          </select>
        </label>
      </div>
      <div className="ops-note"><Info size={16} />
        <span>适用于该产品下的所有设备（当前 {affected} 台）。每台设备首次满足条件时触发一次告警，恢复后再次满足才会重新触发。</span>
      </div>
      <div className="actions">
        <button type="button" className="btn" disabled={busy} onClick={close}>取消</button>
        <button className="btn primary" disabled={busy || threshold == null || !name.trim()}>保存规则</button>
      </div>
    </form>
  </Modal>
}

export default function Rules({ data, mutate, navigate, notify, viewer }) {
  const [query, setQuery] = useState('')
  const [productId, setProductId] = useState('')
  const [status, setStatus] = useState('')
  const [editor, setEditor] = useState(null)
  const [created, setCreated] = useState(0)
  const [deleting, setDeleting] = useState(null)
  const [busy, run] = useTask()
  const products = new Map(data.products.map(p => [p.id, p]))
  const productFilter = products.has(Number(productId)) ? productId : ''
  const filtered = data.rules.filter(r =>
    (!productFilter || r.productId === Number(productFilter)) &&
    (!status || status === String(r.enabled)) &&
    matches(query, r.name, r.key, products.get(r.productId)?.fields.find(f => f.key === r.key)?.name))
  const close = () => {
    if (!busy) { setEditor(null); setDeleting(null) }
  }
  const reset = () => { setQuery(''); setProductId(''); setStatus('') }
  const save = body => run(async () => {
    await mutate(editor.id ? '/rules/' + editor.id : '/rules', body, editor.id ? 'PUT' : 'POST')
    if (!editor.id) { reset(); setCreated(n => n + 1) }
    setEditor(null)
    notify('规则已保存')
  })
  const toggle = r => run(async () => {
    const { name, productId, key, op, threshold, level, enabled } = r
    await mutate('/rules/' + r.id, { name, productId, key, op, threshold, level, enabled: !enabled }, 'PUT')
    notify(enabled ? '规则已停用' : '规则已启用')
  })
  const remove = () => run(async () => {
    await mutate('/rules/' + deleting.id, {}, 'DELETE')
    setDeleting(null)
    notify('规则已删除')
  })
  const headers = ['规则名称', '适用产品', '触发条件', '告警级别', '状态']
  if (!viewer) headers.push('操作')

  return <div className="panel ops">
    <div className="toolbar">
      <div className="row ops-filters">
        <SearchBox placeholder="搜索规则或属性" value={query} onChange={setQuery} />
        <select aria-label="筛选产品" value={productFilter} onChange={e => setProductId(e.target.value)}>
          <option value="">全部产品</option>
          {data.products.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <select aria-label="筛选状态" value={status} onChange={e => setStatus(e.target.value)}>
          <option value="">全部状态</option><option value="true">已启用</option><option value="false">已停用</option>
        </select>
      </div>
      {!viewer && (data.products.length
        ? <button className="btn primary" onClick={() => setEditor({})}><Plus size={16} />新增规则</button>
        : <button className="btn primary" onClick={() => navigate('products')}>先创建产品</button>)}
    </div>
    <RecordTable headers={headers} rows={filtered} key={JSON.stringify([query, productFilter, status, created])}
      reset={query || productFilter || status ? reset : null}
      empty={viewer ? '暂无告警规则' : '暂无规则。为产品属性设置阈值后，设备上报数据时会自动检查。'}
      render={r => {
        const product = products.get(r.productId)
        const field = product?.fields.find(f => f.key === r.key)
        const cells = [
          <strong>{r.name}</strong>, product?.name ?? '—',
          <span className="ops-expression">{condition(r, field)}</span>,
          <Level level={r.level} />,
          viewer
            ? <Badge tone={r.enabled ? 'green' : 'gray'}>{r.enabled ? '已启用' : '已停用'}</Badge>
            : <button className="ops-switch" role="switch" aria-label={r.name + ' 启用状态'}
                aria-checked={r.enabled} disabled={busy} onClick={() => toggle(r)}>
                <span />{r.enabled ? '已启用' : '已停用'}
              </button>
        ]
        if (!viewer) cells.push(<div className="row">
          <button className="link" disabled={busy} onClick={() => setEditor(r)}>编辑</button>
          <button className="link ops-remove" disabled={busy} onClick={() => setDeleting(r)}>删除</button>
        </div>)
        return cells
      }} />
    {!viewer && editor && <RuleEditor rule={editor.id ? editor : null} data={data} close={close} save={save} busy={busy} />}
    {!viewer && deleting && <Modal title="删除规则" onClose={close} width={420}>
      <div className="stack">
        <div className="ops-prompt">确认删除“{deleting.name}”？删除后停止监测，历史告警仍会保留。</div>
        <div className="actions">
          <button className="btn" onClick={close} disabled={busy}>取消</button>
          <button className="btn danger" onClick={remove} disabled={busy}>确认删除</button>
        </div>
      </div>
    </Modal>}
  </div>
}



