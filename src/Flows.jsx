import React, { useState } from 'react'
import {
  ArrowRight, Bell, Check, ChevronsRight, Cpu, FlaskConical, GitBranch, Info,
  Plus, Radio, Send, Trash2, TriangleAlert, Workflow
} from 'lucide-react'
import { api, Badge, fmt, Modal } from './ui.jsx'
import { condition, displayValue, FieldInput, matches, parseValue, RecordTable, SearchBox, useTask } from './Rules.jsx'
import './flows.css'

const states = {
  success: ['成功', 'green'], partial: ['部分成功', 'orange'],
  skipped: ['已跳过', 'gray'], failed: ['失败', 'red']
}
const modes = { all: '全部满足', any: '任一满足' }
const tests = [['>', '大于'], ['>=', '大于等于'], ['<', '小于'], ['<=', '小于等于'], ['==', '等于']]
const emptyCommand = { type: 'command', deviceId: '', key: '', value: '' }
const newCondition = field => ({ key: field?.key || '', op: field?.type === 'boolean' ? '==' : '>', threshold: '' })
const alertAction = (name = '') => ({ type: 'alert', name, level: 'warning' })
const summary = actions => {
  const count = actions.filter(a => a.type === 'command').length
  return [actions.some(a => a.type === 'alert') && '站内告警', count && count + ' 条指令'].filter(Boolean).join(' · ')
}
const deviceLabel = d => (d.demo ? '模拟 · ' : '') + d.name + ' · ' + d.serial
const optionLabel = f => f.name + ' (' + f.key + ')'
const replaceAt = (list, i, value) => list.map((item, n) => i === n ? value : item)

function catalog(data) {
  const devices = new Map([...data.devices].sort((a, b) => a.id - b.id).map(d => [d.id, d]))
  const fields = new Map(data.products.map(p => [p.id, p.fields]))
  const forDevice = id => fields.get(devices.get(id)?.productId) || []
  const field = (id, key) => forDevice(id).find(f => f.key === key)
  const writes = id => forDevice(id).filter(f => f.writable)
  const fieldSources = new Set(data.modbus.filter(c =>
    c.mode === 'rtu' || (c.mode === 'tcp' && c.host && c.host !== '127.0.0.1')
  ).map(c => c.deviceId))
  const targets = source => [...devices.values()].filter(d =>
    source && d.id !== source.id && ['HTTP', 'MQTT'].includes(d.protocol) &&
    (d.demo || (!source.demo && (source.protocol !== 'Modbus' || fieldSources.has(source.id)))) &&
    writes(d.id).length > 0)
  return { devices, forDevice, field, writes, targets }
}

function example(flowData) {
  const demos = [...flowData.devices.values()].filter(d => d.demo && flowData.field(d.id, 'temperature') &&
    flowData.field(d.id, 'humidity'))
  const first = demos[0]
  if (!first) return null
  const target = flowData.targets(first).find(d => d.online && flowData.writes(d.id).some(f => f.key === 'fan'))
  const actions = [alertAction('模拟车间温湿度偏高')]
  if (target) actions.push({ type: 'command', deviceId: target.id, key: 'fan', value: true })
  return {
    name: '温湿度联动示例', deviceId: first.id, mode: 'all', cooldown: 60, enabled: false,
    conditions: [{ key: 'temperature', op: '>', threshold: 28 }, { key: 'humidity', op: '>=', threshold: 50 }],
    actions
  }
}

// 表单中的空值必须保留，不能将未填写的数值悄悄转换为 0。
function initDraft(flow, copy) {
  if (!flow) return { name: '', deviceId: '', cooldown: 60, mode: 'all', conditions: [], actions: [alertAction()] }
  return {
    name: copy ? flow.name.slice(0, 56) + ' 副本' : flow.name,
    deviceId: flow.deviceId, mode: flow.mode, cooldown: flow.cooldown,
    conditions: flow.conditions.map(c => ({ ...c, threshold: String(c.threshold) })),
    actions: flow.actions.map(a => a.type === 'command' ? { ...a, value: String(a.value) } : { ...a })
  }
}

function requestBody(draft, ctx) {
  return {
    name: draft.name.trim(), deviceId: draft.deviceId, cooldown: Number(draft.cooldown),
    mode: draft.mode, enabled: false,
    conditions: draft.conditions.map(c => ({
      key: c.key, op: c.op, threshold: parseValue(c.threshold, ctx.field(draft.deviceId, c.key))
    })),
    actions: draft.actions.map(a => a.type === 'alert'
      ? { ...a, name: a.name.trim() }
      : { ...a, value: parseValue(a.value, ctx.field(a.deviceId, a.key)) })
  }
}

function problems(flow, ctx) {
  const { name, cooldown, conditions, actions, deviceId } = flow
  const source = ctx.devices.get(deviceId)
  const allowed = ctx.targets(source)
  const issues = []
  if (!name.trim()) issues[0] = '请填写编排名称'
  else if (!source) issues[0] = '请选择上报设备'
  else if (!(Number.isInteger(cooldown) && cooldown >= 10 && cooldown <= 86400)) issues[0] = '冷却时间应为 10 至 86400 秒的整数'
  if (!conditions.length || conditions.some(c => !ctx.field(deviceId, c.key) || c.threshold == null)) issues[1] = '请填写每个条件的属性和阈值'
  const seen = new Set()
  for (const a of actions) {
    if (a.type === 'alert') {
      if (!a.name.trim()) issues[2] = '请填写告警名称'
    } else if (!allowed.some(d => d.id === a.deviceId) || !ctx.field(a.deviceId, a.key)?.writable || a.value == null) {
      issues[2] = '请检查目标设备、可写属性和下发值'
    } else if (seen.has(a.deviceId + '/' + a.key)) {
      issues[2] = '同一设备的一项属性只能下发一次'
    } else seen.add(a.deviceId + '/' + a.key)
  }
  if (!actions.length) issues[2] = '请添加至少一个动作'
  return issues
}

function Topology({ flow, ctx, step, choose }) {
  const source = ctx.devices.get(flow.deviceId)
  const nodes = [
    [Radio, '设备上报', source?.name || '选择触发设备', source ? source.serial : '接收物模型数据'],
    [GitBranch, '条件判断', modes[flow.mode], flow.conditions.length + ' 条条件'],
    [Workflow, '执行动作', summary(flow.actions) || '添加动作', '冷却 ' + (flow.cooldown || '—') + ' 秒']
  ]
  return <div className="fl-map">
    {nodes.map(([Icon, label, title, sub], i) => <React.Fragment key={label}>
      {i > 0 && <span className="fl-wire"><ChevronsRight size={18} /></span>}
      <button className="fl-node" type="button" onClick={() => choose(i)} disabled={i > 0 && !source}
        aria-pressed={step === i} aria-label={label}>
        <span className="fl-glyph"><Icon size={21}/></span>
        <span><small>0{i+1}　{label}</small><strong>{title}</strong><small>{sub}</small></span>
      </button>
    </React.Fragment>)}
  </div>
}

function Trigger({ draft, ctx, update }) {
  const source = ctx.devices.get(draft.deviceId)
  function choose(id) {
    if (id === draft.deviceId) return
    if (draft.deviceId && !confirm('切换上报设备后，将重新设置条件，并移除已有的下发指令。确认切换？')) return
    update({ deviceId: id, conditions: [newCondition(ctx.forDevice(id)[0])],
      actions: draft.actions.filter(a => a.type !== 'command') })
  }
  return <div className="stack">
    <div className="fl-trigger">
      <label>编排名称<input maxLength={60} value={draft.name} placeholder="例如，仓库超温联动"
        onChange={e => update({ name: e.target.value })}/></label>
      <label>上报设备<select value={draft.deviceId} onChange={e => choose(Number(e.target.value))}>
        {!source && <option disabled value={draft.deviceId}>{draft.deviceId ? '设备已删除，请重新选择' : '请选择设备'}</option>}
        {[...ctx.devices.values()].map(d => <option key={d.id} value={d.id}>{deviceLabel(d)}</option>)}
      </select></label>
      <label>冷却时间（秒）<input type="number" min={10} max={86400} value={draft.cooldown}
        onChange={e => update({ cooldown: e.target.value })}/></label>
    </div>
    {source && <div className="row"><Badge tone={source.online ? 'green' : 'gray'}>{source.online ? '在线' : '离线'}</Badge>
      <b>{source.protocol}</b><span className="muted">{source.location || '未设置位置'} · 最近上报 {fmt(source.lastSeen)}</span></div>}
    <div className="ops-note"><Info size={16}/><span>仅在一次上报包含全部条件属性时计算。首次满足或恢复后再次满足才触发。冷却期间的新触发会跳过，冷却结束后不会补执行。</span></div>
  </div>
}

function Conditions({ draft, ctx, update }) {
  const fields = ctx.forDevice(draft.deviceId)
  const list = draft.conditions
  const add = () => {
    const field = fields.find(f => !list.some(c => c.key === f.key)) || fields[0]
    update({ conditions: [...list, newCondition(field)] })
  }
  return <div className="stack">
    <div className="between">
      <div className="ops-tabs" role="group" aria-label="满足方式">
        {Object.entries(modes).map(([mode, label]) => <button key={mode} aria-pressed={mode === draft.mode}
          onClick={() => update({ mode })}>{label}</button>)}
      </div>
      <button className="btn small" disabled={list.length >= 8} onClick={add}><Plus size={14}/>添加条件</button>
    </div>
    {list.map((c, i) => {
      const field = ctx.field(draft.deviceId, c.key)
      const change = next => update({ conditions: replaceAt(list, i, next) })
      return <div className="fl-condition" key={i}>
        <span className="fl-join">{i ? draft.mode === 'all' ? '且' : '或' : '当'}</span>
        <label>设备属性<select value={c.key} onChange={e => change(newCondition(ctx.field(draft.deviceId, e.target.value)))}>
          {!field && <option value={c.key}>请选择属性</option>}
          {fields.map(f => <option key={f.key} value={f.key}>{optionLabel(f)}</option>)}
        </select></label>
        <label>比较条件<select value={c.op} onChange={e => change({ ...c, op: e.target.value })} disabled={field?.type === 'boolean'}>
          {tests.map(([op, label]) => <option key={op} value={op}>{label} ({op})</option>)}
        </select></label>
        <FieldInput field={field} label="阈值" value={c.threshold} onChange={threshold => change({ ...c, threshold })}/>
        <button className="icon" title={'删除条件 ' + (i+1)} disabled={list.length === 1}
          onClick={() => update({ conditions: list.filter((_, n) => i !== n) })}><Trash2 size={16}/></button>
      </div>
    })}
    <small className="muted">最多 8 条。选择“任一满足”时也需在同一条上报中包含所有条件属性。</small>
  </div>
}

function Actions({ draft, ctx, update }) {
  const list = draft.actions
  const source = ctx.devices.get(draft.deviceId)
  const targets = ctx.targets(source)
  const add = a => update({ actions: [...list, a] })
  return <div className="stack">
    <div className="between">
      <b>满足后执行 · {list.length} / 5</b>
      <div className="row">
        <button className="btn small" disabled={list.length >= 5 || list.some(a => a.type === 'alert')}
          onClick={() => add(alertAction(draft.name))}><Plus size={14}/>添加告警</button>
        <button className="btn small" disabled={list.length >= 5 || !targets.length}
          onClick={() => add(emptyCommand)}><Plus size={14}/>添加指令</button>
      </div>
    </div>
    {list.map((a,i) => {
      const isAlert = a.type === 'alert'
      const change = patch => update({ actions: replaceAt(list, i, { ...a, ...patch }) })
      const target = targets.find(d => d.id === a.deviceId)
      const fields = ctx.writes(target?.id)
      const field = fields.find(f => f.key === a.key)
      return <div key={i} className="fl-action">
        <div className="between">
          <b className="row">{isAlert ? <Bell size={17}/> : <Send size={17}/>} {i+1} · {isAlert ? '站内告警' : '下发指令'}</b>
          <button className="icon" title={'删除动作 ' + (i+1)} onClick={() => update({ actions: list.filter((_, n) => i !== n) })}><Trash2 size={16}/></button>
        </div>
        {isAlert ? <div className="grid2">
          <label>告警名称<input maxLength={60} value={a.name} placeholder="将在告警中心显示" onChange={e => change({ name: e.target.value })}/></label>
          <label>告警级别<select value={a.level} onChange={e => change({ level: e.target.value })}>
            <option value="warning">一般</option><option value="critical">严重</option>
          </select></label>
        </div> : <>
          <div className="fl-command">
            <label>目标设备<select value={a.deviceId} onChange={e => {
              const id = Number(e.target.value)
              change({ deviceId: id, key: ctx.writes(id)[0]?.key || '', value: '' })
            }}>
              {!target && <option value={a.deviceId} disabled>{a.deviceId ? '设备不可用，请重新选择' : '请选择设备'}</option>}
              {targets.map(d => <option key={d.id} value={d.id}>{deviceLabel(d)} · {d.online ? '在线' : '离线'}</option>)}
            </select></label>
            <label>可写属性<select value={a.key} disabled={!target} onChange={e => change({ key: e.target.value, value: '' })}>
              {!field && <option value={a.key}>请选择属性</option>}
              {fields.map(f => <option key={f.key} value={f.key}>{optionLabel(f)}</option>)}
            </select></label>
            {field && <FieldInput field={field} label="下发值" value={a.value} onChange={value => change({ value })}/>}
          </div>
          {target && <span className="muted">{target.protocol} · {target.location || '未设置位置'} · {target.demo ? '模拟设备' : '真实设备'}</span>}
        </>}
      </div>
    })}
    <div className="ops-note"><Info size={16}/><span>
      {!targets.length && '当前没有可联动的目标设备。'}支持 1 条站内告警和其他设备的可写属性。源设备不可作为目标，禁止循环和 Modbus 自动写入。模拟设备及未配置或本机联调的 Modbus 源只能联动模拟设备。目标离线时跳过指令。
    </span></div>
  </div>
}

function Trial({ flow, ctx, notify, close, back }) {
  const source = ctx.devices.get(flow.deviceId)
  const keys = [...new Set(flow.conditions.map(c => c.key))]
  const current = () => Object.fromEntries(keys.map(k => [k, String(source?.values?.[k] ?? '')]))
  const [sample, setSample] = useState(current)
  const [result, setResult] = useState(null)
  const [busy, run] = useTask()
  const values = Object.fromEntries(keys.map(k => [k, parseValue(sample[k], ctx.field(source?.id, k))]))
  const problem = problems(flow, ctx).find(Boolean)
  const invalid = problem || Object.values(values).includes(null)
  const test = () => run(async () => {
    if (invalid) return
    setResult(null)
    try { setResult(await api('/flows/test', { ...flow, values })) }
    catch (e) { notify(e.message) }
  })
  return <div className="stack">
    <div className="ops-note"><FlaskConical size={16}/>
      <span>仅用本次输入判断条件，不写入上报记录，不生成告警或下发指令。试算不考虑上次触发和冷却时间。</span>
    </div>
    <div className="between">
      <b>{source ? deviceLabel(source) : '上报设备已删除'}</b>
      <button className="link" disabled={busy || !source} onClick={() => { setSample(current()); setResult(null) }}>使用最新读数</button>
    </div>
    <fieldset className="fl-samples" disabled={busy}>
      {keys.map(k => <FieldInput key={k} field={ctx.field(flow.deviceId, k)} label={ctx.field(flow.deviceId, k)?.name || k}
        value={sample[k]} onChange={value => { setSample({ ...sample, [k]: value }); setResult(null) }}/>)}
    </fieldset>
    {problem && <div className="err">{problem}</div>}
    <div className="fl-results" aria-live="polite">
      <div className="between"><b>{modes[flow.mode]}</b>
        {result && <Badge tone={result.matched ? 'green' : 'orange'}>{result.matched ? '满足触发条件' : '未满足触发条件'}</Badge>}
      </div>
      {flow.conditions.map((c, i) => <div key={i} className="between">
        <span>{condition(c, ctx.field(flow.deviceId, c.key))}</span>
        {result && <span className={result.results[i] ? 'fl-hit' : 'muted'}>{result.results[i] ? '满足' : '不满足'}</span>}
      </div>)}
      {result && <div className="fl-preview"><b>动作预览</b>{result.messages.map((m, i) => <div key={i}>{i+1}. {m}</div>)}</div>}
    </div>
    <div className="actions">
      <button className="btn" disabled={busy} onClick={back || close}>{back ? '返回编辑' : '关闭'}</button>
      <button className="btn primary" disabled={busy || !!invalid} onClick={test}><FlaskConical size={15}/>{busy ? '试算中…' : '开始试算'}</button>
    </div>
  </div>
}

function FlowEditor({ ctx, dialog, close, save, busy, flows, notify }) {
  const { kind, flow } = dialog
  const editing = kind === 'edit'
  const [draft, setDraft] = useState(() => initDraft(flow, kind === 'copy'))
  const [step, setStep] = useState(0)
  const [dirty, setDirty] = useState(false)
  const [trial, setTrial] = useState(false)
  const request = requestBody(draft, ctx)
  const issues = problems(request, ctx)
  const problem = issues.findIndex(Boolean)
  const stale = editing && flows.find(f => f.id === flow.id)?.revision !== flow.revision
  const titles = ['选择上报设备', '配置触发条件', '配置执行动作']
  function update(patch) {
    setDirty(true)
    setDraft({ ...draft, ...patch })
  }
  function cancel() {
    if (busy) return
    if (trial) return setTrial(false)
    if (!dirty || confirm('要放弃尚未保存的编排修改吗？')) close()
  }
  const Editor = [Trigger, Conditions, Actions][step]
  const title = trial ? '离线试算' : editing ? '编辑编排' : kind === 'copy' ? '复制编排' : '新建编排'
  return <Modal title={title} width={trial ? 590 : 940} onClose={cancel}>
    {trial ? <Trial flow={request} ctx={ctx} notify={notify} back={() => setTrial(false)} /> :
      <div className="stack fl-editor">
        <Topology flow={draft} step={step} ctx={ctx} choose={setStep}/>
        <fieldset className="fl-fields stack" disabled={busy}>
          <div className="between"><h3>{titles[step]}</h3>
            <span className="muted">第 {step+1} 步，共 3 步</span>
          </div>
          <Editor draft={draft} ctx={ctx} update={update}/>
        </fieldset>
        {stale ? <div className="err">编排已被修改或删除。请关闭后重新打开。</div> :
          <div className="fl-footnote">
            {problem >= 0 && <button className="link" onClick={() => setStep(problem)} disabled={problem && !ctx.devices.has(draft.deviceId)}>{issues[problem]}</button>}
            <span>{editing && flow.enabled ? '保存会停用正在运行的编排，核对后需重新启用。' : '保存后默认停用，请在列表中确认启用。'}</span>
          </div>}
        <div className="between fl-end">
          <button className="btn" disabled={busy} onClick={cancel}>取消</button>
          <div className="row">
            {step > 0 && <button className="btn" disabled={busy} onClick={() => setStep(step-1)}>上一步</button>}
            <button className="btn" disabled={busy || problem >= 0} onClick={() => setTrial(true)}><FlaskConical size={15}/>试算</button>
            {step < 2 && <button className={'btn' + (problem >= 0 ? ' primary' : '')} disabled={busy || !!issues[step]}
              onClick={() => setStep(step+1)}>下一步<ArrowRight size={15}/></button>}
            {(step === 2 || problem < 0) && <button className="btn primary" disabled={stale || busy || problem >= 0}
              onClick={() => save(editing ? flow : null, request)}>{busy ? '保存中…' : '保存编排'}</button>}
          </div>
        </div>
      </div>}
  </Modal>
}

function FlowReview({ ctx, flow, kind, close, submit, busy, stale }) {
  const [checked, setChecked] = useState(false)
  const source = ctx.devices.get(flow.deviceId)
  const enable = kind === 'enable'
  const real = flow.actions.some(a => a.type === 'command' && !ctx.devices.get(a.deviceId)?.demo)
  const issue = problems(flow, ctx).find(Boolean)
  return <Modal title={enable ? '启用编排' : '编排详情'} onClose={close} width={620}>
    <div className="stack">
      <div className="between"><h3>{flow.name}</h3><Badge tone={flow.enabled ? 'green' : 'gray'}>{flow.enabled ? '已启用' : '已停用'}</Badge></div>
      <dl className="ops-details">
        <dt>上报设备</dt><dd>{source ? deviceLabel(source) : '设备已删除'}</dd>
        <dt>触发条件</dt><dd>{modes[flow.mode]} · 需在同一条上报中
          {flow.conditions.map((c,i) => <div key={i}>{condition(c, ctx.field(flow.deviceId, c.key))}</div>)}
        </dd>
        <dt>冷却时间</dt><dd>{flow.cooldown} 秒</dd>
        <dt>上次执行</dt><dd>{fmt(flow.lastRun)}</dd>
      </dl>
      {flow.actions.map((a,i) => {
        const d = ctx.devices.get(a.deviceId)
        const field = ctx.field(a.deviceId, a.key)
        return <div key={i} className="fl-review">
          {a.type === 'alert'
            ? <><b className="row"><Bell size={16}/>站内告警 · {a.level === 'critical' ? '严重' : '一般'}</b><span>{a.name}</span></>
            : <>
                <b className="row"><Send size={16}/>下发指令 · {d ? d.protocol : '设备已删除'}
                  {d && <Badge tone={d.demo ? 'blue' : 'orange'}>{d.demo ? '模拟设备' : '真实设备'}</Badge>}</b>
                {d && <span>{deviceLabel(d)} · {d.location || '未设置位置'} · {d.online ? '在线' : '离线'}</span>}
                <strong>{field ? optionLabel(field) : a.key} → {displayValue(a.value, field)}</strong>
              </>}
        </div>
      })}
      {stale ? <div className="err">编排已变化，请关闭后重新核对。</div> :
        issue ? <div className="err">{issue}，请先编辑编排。</div> : enable && <div className="stack">
          <div className={'ops-note' + (real ? ' ops-caution' : '')}>
            {real ? <TriangleAlert size={17}/> : <Info size={17}/>}
            <span>启用后将在上报满足条件时自动执行，冷却期内跳过。{real && '这会控制现场设备，无需逐次人工确认。请确认目标编号、下发值、现场联锁和操作授权。'}</span>
          </div>
          {real && <label className="fl-ack"><input type="checkbox" checked={checked} onChange={e => setChecked(e.target.checked)}/>我已核对上述真实设备及指令，确认允许自动控制</label>}
        </div>}
      <div className="actions"><button className="btn" disabled={busy} onClick={close}>{enable ? '取消' : '关闭'}</button>
        {enable && <button className="btn primary" disabled={stale || !!issue || busy || real && !checked} onClick={() => submit(real)}>
          <Check size={16}/>确认启用
        </button>}
      </div>
    </div>
  </Modal>
}

function Logs({ data, filter, setFilter, navigate }) {
  const [query, setQuery] = useState('')
  const [state, setState] = useState('')
  const logs = data.flowLogs
  const options = new Map(logs.map(l => [l.flowId, l.name]))
  data.flows.forEach(f => options.set(f.id, f.name))
  const filtered = logs.filter(log => (!filter || log.flowId === Number(filter)) && (!state || state === log.status) &&
    matches(query, log.name, log.message))
  const reset = () => { setState(''); setFilter(''); setQuery('') }
  return <>
    <div className="toolbar">
      <div className="row ops-filters">
        <SearchBox placeholder="搜索编排或执行结果" value={query} onChange={setQuery}/>
        <select value={filter} aria-label="按编排筛选" onChange={e => setFilter(e.target.value)}>
          <option value="">全部编排</option>
          {[...options].map(([id, name]) => <option value={id} key={id}>{name} · #{id}</option>)}
        </select>
        <select value={state} aria-label="按执行状态筛选" onChange={e => setState(e.target.value)}>
          <option value="">全部结果</option>
          {Object.entries(states).map(([k, [label]]) => <option value={k} key={k}>{label}</option>)}
        </select>
      </div>
      <button className="link" onClick={() => navigate('commands')}>查看指令回执 <ArrowRight size={14}/></button>
    </div>
    <p className="fl-log-note">仅显示最近 100 条。指令发送成功后，设备执行结果以回执为准。</p>
    <RecordTable key={JSON.stringify([filter, state, query])} headers={['触发时间', '编排名称', '结果', '执行详情']}
      empty="还没有执行记录" rows={filtered} reset={filter || state || query ? reset : null}
      render={l => {
        const [label,tone] = states[l.status] || [l.status,'gray']
        return [<span className="ops-time">{fmt(l.ts)}</span>, <>{l.name}<span className="ops-sub">#{l.flowId}</span></>,
          <Badge tone={tone}>{label}</Badge>, l.message]
      }}/>
  </>
}

export default function Flows({ data, viewer, notify, mutate, navigate }) {
  const ctx = catalog(data)
  const sample = example(ctx)
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('')
  const [dialog, setDialog] = useState(null)
  const [logs, setLogs] = useState(false)
  const [filter, setFilter] = useState('')
  const [created, setCreated] = useState(0)
  const [busy, run] = useTask()
  const { flows } = data
  const active = flows.filter(f => f.enabled).length
  const rows = flows.filter(f => {
    const source = ctx.devices.get(f.deviceId)
    return (!status || String(f.enabled) === status) && matches(query, f.name, source?.name, source?.serial)
  })
  const show = (kind, flow) => setDialog({ kind, flow })
  const openLogs = (id = '') => { setFilter(String(id)); setLogs(true) }
  const close = () => { if (!busy) setDialog(null) }
  const reset = () => { setQuery(''); setStatus('') }
  const save = (old, body) => run(async () => {
    if (old) await mutate('/flows/' + old.id, { ...body, revision: old.revision }, 'PUT')
    else await mutate('/flows', body)
    setDialog(null); reset(); setCreated(n => n + 1)
    notify('编排已保存，当前为停用状态')
  })
  const toggle = (flow, confirmControl = false) => run(async () => {
    const { name, deviceId, mode, cooldown, conditions, actions, revision } = flow
    await mutate('/flows/' + flow.id, flow.enabled ? { enabled: false, revision } : {
      name, deviceId, mode, cooldown, conditions, actions, revision, enabled: true, confirmControl
    }, 'PUT')
    setDialog(null)
    notify(flow.enabled ? '编排已停用' : '编排已启用')
  })
  const remove = flow => run(async () => {
    await mutate('/flows/' + flow.id, { revision: flow.revision }, 'DELETE')
    setDialog(null); notify('编排已删除')
  })
  const { kind, flow } = dialog || {}
  const stale = flow?.id && flow.revision !== flows.find(f => f.id === flow.id)?.revision
  const canCreate = data.devices.length > 0
  const labels = ['编排名称', '上报设备', '条件与动作', '上次执行', '状态', '操作']

  return <section className={'panel ops fl-root' + (logs ? ' fl-logs' : '')}>
    <div className="toolbar fl-top">
      <div className="ops-tabs">
        <button aria-pressed={!logs} onClick={() => setLogs(false)}>编排列表 <span>{flows.length}</span></button>
        <button aria-pressed={logs} onClick={() => openLogs()}>执行日志</button>
      </div>
      {!logs && !viewer && <div className="row">
        {sample && <button className="btn" onClick={() => show('example',sample)}><FlaskConical size={16}/>载入模拟示例</button>}
        <button className="btn primary" onClick={() => canCreate ? show('create') : navigate(data.products.length ? 'devices' : 'products')}>
          <Plus size={16}/>{canCreate ? '新建编排' : data.products.length ? '先添加设备' : '先创建产品'}
        </button>
      </div>}
    </div>
    {logs ? <Logs data={data} navigate={navigate} filter={filter} setFilter={setFilter}/> : <>
      {!!flows.length && <div className="toolbar">
        <div className="row ops-filters">
          <SearchBox value={query} onChange={setQuery} placeholder="搜索编排、设备名称或编号"/>
          <select value={status} onChange={e => setStatus(e.target.value)} aria-label="按启用状态筛选">
            <option value="">全部状态</option><option value="true">已启用</option><option value="false">已停用</option>
          </select>
        </div>
        <span className="muted">已启用 {active} 条 · 已停用 {flows.length - active} 条</span>
      </div>}
      {!flows.length ? <div className="fl-empty">
        <div className="fl-guide">
          <span><Cpu/>设备上报</span><ArrowRight/><span><GitBranch/>判断条件</span><ArrowRight/><span><Bell/>告警或联动</span>
        </div>
        <h3>{viewer ? '还没有规则编排' : '将设备上报与告警、指令关联起来'}</h3>
        <p>{viewer ? '管理员保存编排后，可在这里查看条件和执行日志。' : '选择一台设备，设置多项属性条件，先试算效果再启用。'}</p>
      </div> : <RecordTable key={JSON.stringify([query,status,created])} headers={labels} rows={rows}
        reset={query || status ? reset : null} empty="没有匹配的编排"
        render={f => {
          const d = ctx.devices.get(f.deviceId)
          return [
            <><button className="fl-link" onClick={() => show('view', f)}>{f.name}</button><span className="ops-sub">#{f.id} · 冷却 {f.cooldown} 秒</span></>,
            d ? <><span>{d.name}</span><span className="ops-sub">{d.demo ? '模拟 · ' : ''}{d.serial}</span></> : '设备已删除',
            <>{f.conditions.length} 条 · {modes[f.mode]}<span className="ops-sub">{summary(f.actions)}</span></>,
            <span className="ops-time">{fmt(f.lastRun)}</span>,
            viewer ? <Badge tone={f.enabled ? 'green' : 'gray'}>{f.enabled ? '已启用' : '已停用'}</Badge>
              : <button className="ops-switch" role="switch" aria-label={f.name + ' 启用状态'} aria-checked={f.enabled}
                  disabled={busy} onClick={() => f.enabled ? toggle(f) : show('enable', f)}>
                  <span/>{f.enabled ? '已启用' : '已停用'}
                </button>,
            <div className="row">
              <button className="link" onClick={() => openLogs(f.id)}>日志</button>
              {!viewer && <>
                <button className="link" onClick={() => show('trial', f)}>试算</button>
                <button className="link" onClick={() => show('edit', f)}>编辑</button>
                <button className="link" onClick={() => show('copy', f)}>复制</button>
                <button className="link ops-remove" onClick={() => show('remove', f)}>删除</button>
              </>}
            </div>
          ]
        }}/>
      }
    </>}
    {dialog && !viewer && ['edit', 'create', 'copy', 'example'].includes(kind) &&
      <FlowEditor {...{ctx, dialog, close, save, busy, flows, notify}}/>}
    {(kind === 'view' || kind === 'enable' && !viewer) &&
      <FlowReview {...{ctx,flow,kind,close,busy,stale}} submit={real => toggle(flow,real)}/>}
    {!viewer && kind === 'trial' && <Modal title={'离线试算 · ' + flow.name} onClose={close} width={590}>
      <Trial {...{flow,ctx,notify,close}}/>
    </Modal>}
    {!viewer && kind === 'remove' && <Modal title="删除编排" onClose={close} width={440}>
      <div className="stack">
        <p className="ops-prompt">确定要删除「{flow.name}」吗？删除后停止监测，历史告警、指令和执行记录仍会保留。</p>
        <div className="actions"><button className="btn" disabled={busy} onClick={close}>取消</button>
          <button className="btn danger" disabled={busy} onClick={() => remove(flow)}>确认删除</button></div>
      </div>
    </Modal>}
  </section>
}
