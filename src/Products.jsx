import React, { useState } from 'react'
import { ArrowLeft, Box, Plus, Trash2 } from 'lucide-react'
import { Modal, Badge } from './ui.jsx'
import { matches, RecordTable, SearchBox } from './Rules.jsx'
import './device.css'

const newField = () => ({ name: '', key: '', type: 'number', unit: '', writable: false })
const keyPattern = '^[A-Za-z][A-Za-z0-9_]{0,39}$'

export default function Products({ data, mutate, notify, viewer, navigate }) {
  const [search, setSearch] = useState('')
  const [revision, setRevision] = useState(0)
  const [dialog, setDialog] = useState(null)
  const counts = new Map()
  for (const device of data.devices) counts.set(device.productId, (counts.get(device.productId) || 0) + 1)
  const visible = data.products.filter(p =>
    matches(search, p.name, p.description, ...p.fields.flatMap(f => [f.key, f.name])))

  function done(text) {
    if (!dialog.product) { setSearch(''); setRevision(old => old + 1) }
    notify(text)
    setDialog(null)
  }
  return <section className="panel ops dv-list">
    <div className="toolbar">
      <SearchBox placeholder="搜索产品或属性" value={search} onChange={setSearch} />
      {!viewer && <button className="btn primary" onClick={() => setDialog({ edit: true })}>
        <Plus size={17} />新增产品
      </button>}
    </div>
    <RecordTable key={JSON.stringify([search, revision])}
      headers={['产品名称', '物模型属性', '可写属性', '设备数', '操作']} rows={visible}
      empty={viewer ? '还没有产品' : '先新增产品，定义同类设备要上报的属性，再添加设备。'}
      reset={search ? () => setSearch('') : null}
      render={product => {
        const { id, name, description, fields } = product
        const inspect = () => setDialog({ product })
        return [
          <div className="dv-name">
            <span className="dv-icon"><Box size={19} /></span>
            <div>
              <button className="dv-title" onClick={inspect}>{name}</button>
              {description && <div className="dv-serial" title={description}>{description}</div>}
            </div>
          </div>,
          <div className="dv-tags">
            {fields.slice(0, 3).map(f => <Badge key={f.key} tone="gray">{f.name}</Badge>)}
            {fields.length > 3 && <span className="muted">+{fields.length - 3}</span>}
          </div>,
          fields.filter(f => f.writable).length + ' 项',
          (counts.get(id) || 0) + ' 台',
          <div className="row">
            <button className="link" onClick={inspect}>物模型</button>
            {!viewer && <button className="link" onClick={() => setDialog({ product, edit: true })}>编辑</button>}
          </div>
        ]
      }} />
    {dialog && (dialog.edit
      ? <Editor product={dialog.product} data={data} mutate={mutate} done={done} onClose={() => setDialog(null)} />
      : <Model product={dialog.product} onClose={() => setDialog(null)}
          onEdit={viewer ? null : () => setDialog({ ...dialog, edit: true })}
          onDevices={() => navigate('devices', 'product-' + dialog.product.id)} />)}
  </section>
}

function Model({ product, onClose, onEdit, onDevices }) {
  return <Modal width={740} title="产品物模型" onClose={onClose}>
    <div className="stack dv-wrap">
      <div>
        <strong>{product.name}</strong>
        {product.description && <div className="dv-note">{product.description}</div>}
      </div>
      <div className="table-wrap">
        <table>
          <thead><tr><th>属性名称</th><th>标识符</th><th>类型</th><th>单位</th><th>权限</th></tr></thead>
          <tbody>{product.fields.map(field => <tr key={field.key}>
            <td>{field.name}</td><td><code>{field.key}</code></td>
            <td>{field.type === 'number' ? '数值' : '布尔'}</td><td>{field.unit || '—'}</td>
            <td><Badge tone={field.writable ? 'blue' : 'gray'}>{field.writable ? '读写' : '只读'}</Badge></td>
          </tr>)}</tbody>
        </table>
      </div>
      <div className="actions">
        <button className="btn" onClick={onDevices}>关联设备</button>
        {onEdit && <button className="btn primary" onClick={onEdit}>编辑产品</button>}
      </div>
    </div>
  </Modal>
}

function Editor({ product, data, mutate, done, onClose }) {
  const [name, setName] = useState(product?.name || '')
  const [description, setDescription] = useState(product?.description || '')
  const [fields, setFields] = useState(() => product?.fields.map(f => ({ ...f, oldKey: f.key })) || [newField()])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const assigned = !!product && data.devices.some(d => d.productId === product.id)
  const rules = product ? data.rules.filter(r => r.productId === product.id) : []
  const fixed = !!product?.demo
  const keyLocked = field => fixed || !!field.oldKey && (assigned || rules.some(rule => rule.key === field.oldKey))
  function update(index, changes) {
    setFields(old => old.map((f, i) => i === index ? { ...f, ...changes } : f))
    setError('')
  }

  async function submit(event) {
    event.preventDefault()
    if (busy) return
    if (!deleting) {
      if (!name.trim() || fields.some(f => !f.name.trim())) return setError('请填写产品名称和每个属性的名称。')
      const keys = new Set()
      for (const field of fields) {
        if (['constructor', 'prototype', '__proto__'].includes(field.key)) return setError('请勿使用保留标识符 ' + field.key)
        if (keys.has(field.key)) return setError('标识符不能重复，请检查 ' + field.key)
        keys.add(field.key)
      }
    }
    setBusy(true)
    try {
      const path = product ? '/products/' + product.id : '/products'
      if (deleting) await mutate(path, {}, 'DELETE')
      else await mutate(path, {
        name: name.trim(), description: description.trim(),
        fields: fields.map(({ key, name, type, unit, writable }) => ({ key, name: name.trim(), type, unit: unit.trim(), writable }))
      }, product ? 'PUT' : 'POST')
      done(deleting ? '已删除产品' : product ? '已保存物模型' : '产品已创建，可前往设备管理添加设备')
    } catch { setBusy(false) }
  }

  return <Modal title={deleting ? '删除产品' : product ? '编辑产品' : '新增产品'}
    width={deleting ? 440 : 850} onClose={() => !busy && onClose()}>
    <form className="stack dv-wrap" onSubmit={submit}>
      {deleting ? <div>确定删除产品「{product.name}」及其物模型？此操作无法撤销。</div> : <>
        <label>产品名称
          <input required value={name} maxLength={60} placeholder="例如，仓库温湿度计" onChange={event => setName(event.target.value)} />
        </label>
        <label>描述（选填）
          <textarea rows={2} maxLength={300} placeholder="产品用途或安装场景" value={description}
            onChange={event => setDescription(event.target.value)} />
        </label>
        <div>
          <strong>物模型属性 · {fields.length} / 32</strong>
          <div className="dv-note">标识符对应上报数据中的键名，以字母开头，可含数字和下划线。勾选「可写」后可向设备下发该属性。</div>
          {fixed ? <div className="dv-note">模拟产品的物模型固定，可编辑产品名称和描述。</div>
            : (assigned || rules.length > 0) && <div className="dv-note">已被设备或规则使用的属性不能删除、更换标识符或类型。</div>}
        </div>
        <div className="dv-fields">{fields.map((field, index) => {
          const locked = keyLocked(field)
          return <div className="dv-field" key={index}>
            <label><span>名称</span>
              <input required disabled={fixed} maxLength={60} value={field.name} placeholder="温度"
                onChange={event => update(index, { name: event.target.value })} />
            </label>
            <label><span>标识符</span>
              <input required maxLength={40} value={field.key} placeholder="temperature"
                pattern={keyPattern} title="字母开头，仅可使用英文字母、数字和下划线" disabled={locked}
                onChange={event => update(index, { key: event.target.value })} />
            </label>
            <label><span>类型</span>
              <select disabled={locked} value={field.type}
                onChange={event => update(index, { type: event.target.value, unit: '' })}>
                <option value="number">数值</option><option value="boolean">布尔</option>
              </select>
            </label>
            <label><span>单位</span>
              <input maxLength={16} disabled={fixed || field.type === 'boolean'} placeholder={field.type === 'number' ? '℃' : '—'}
                value={field.unit} onChange={event => update(index, { unit: event.target.value })} />
            </label>
            <label className="dv-check">
              <input type="checkbox" disabled={fixed} checked={field.writable}
                onChange={event => update(index, { writable: event.target.checked })} />可写
            </label>
            <button type="button" className="dv-trash" title="删除属性" aria-label={'删除属性 ' + (field.name || index + 1)}
              disabled={fields.length === 1 || locked}
              onClick={() => { setFields(fields.filter((_, i) => i !== index)); setError('') }}>
              <Trash2 size={16} />
            </button>
          </div>
        })}</div>
        <div>
          <button type="button" className="btn small" disabled={fixed || fields.length >= 32}
            onClick={() => setFields(fields.concat(newField()))}><Plus size={15} />添加属性</button>
        </div>
        {error && <div className="dv-error" role="alert">{error}</div>}
      </>}
      <div className="actions">
        {product && !deleting && <button className="btn danger dv-left" type="button"
          disabled={busy || assigned || !!rules.length} title={assigned || rules.length ? '请先移除关联的设备和规则' : ''}
          onClick={() => setDeleting(true)}>删除产品</button>}
        <button className="btn" type="button" disabled={busy} onClick={() => deleting ? setDeleting(false) : onClose()}>
          {deleting && <ArrowLeft size={15} />}{deleting ? '返回' : '取消'}
        </button>
        <button type="submit" className={'btn ' + (deleting ? 'danger' : 'primary')} disabled={busy}>
          {busy ? '提交中…' : deleting ? '确认删除' : product ? '保存修改' : '创建产品'}
        </button>
      </div>
    </form>
  </Modal>
}
