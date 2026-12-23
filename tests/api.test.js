import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createApp } from '../server/app.js'
import { openStore } from '../server/store.js'

const adminLogin = { username: 'test-admin', password: 'admin-test-only' }
const model = {
  name: '联调终端', fields: [
    { name: '温度', key: 'temperature', type: 'number', unit: '℃' },
    { name: '风机', key: 'fan', type: 'boolean', writable: true }
  ]
}

async function fixture(t) {
  const store = openStore(':memory:')
  const server = createApp(store, null).listen(0, '127.0.0.1')
  t.after(async () => {
    await new Promise(resolve => server.close(resolve))
    store.db.close()
  })
  await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}/api`

  // 每个客户端独立持有 Cookie 或设备密钥，不复用管理员会话。
  function client(token) {
    let cookie
    async function request(method, path, body, status = 200, headers = {}) {
      const res = await fetch(base + path, {
        method,
        headers: {
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(cookie ? { Cookie: cookie } : {}),
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
          ...headers
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(5000)
      })
      const result = await res.json()
      assert.equal(res.status, status, `${method} ${path} → ${res.status} ${result.error || ''}`)
      if (status >= 400) assert.equal(typeof result.error, 'string')
      const setCookie = res.headers.get('set-cookie')
      if (setCookie) {
        if (path !== '/logout') {
          assert.match(setCookie, /HttpOnly/i)
          assert.match(setCookie, /SameSite=Strict/i)
        }
        cookie = setCookie.split(';')[0]
      }
      return result
    }
    return {
      get: (path, status) => request('GET', path, undefined, status),
      post: (path, body, status, headers) => request('POST', path, body, status, headers),
      put: (path, body, status) => request('PUT', path, body, status),
      del: (path, status, body={}) => request('DELETE', path, body, status)
    }
  }
  return { store, client, admin: client() }
}

async function register(admin, productId, serial = 'HTTP-1', protocol = 'HTTP') {
  const info = await admin.post('/devices', { productId, serial, protocol, name: serial })
  return { ...info, path: '/ingest/' + serial }
}

test('首次设置与登录会话、改密撤销旧会话、只读权限和账号删除', async t => {
  const { admin, client } = await fixture(t)
  assert.deepEqual(await admin.get('/session'), { initialized: false, user: null })
  await admin.get('/state', 401)
  await admin.post('/setup', { ...adminLogin, password: 'short' }, 400)
  await admin.post('/setup', adminLogin, 403, { Origin: 'https://other.invalid' })
  await admin.post('/setup', adminLogin, 415, { 'Content-Type': 'text/plain' })
  await admin.post('/setup', adminLogin)
  await admin.post('/setup', adminLogin, 409)
  const { user, initialized } = await admin.get('/session')
  assert.equal(initialized, true)
  assert.equal(user.role, 'admin')
  await admin.del('/users/' + user.id, 400)

  const viewerLogin = { username: '值班员', password: 'viewer-test-only' }
  const viewer = client()
  await admin.post('/users', { ...viewerLogin, role: 'viewer' })
  await viewer.post('/login', { ...viewerLogin, password: 'wrong-password' }, 401)
  await viewer.post('/login', viewerLogin)
  const state = await viewer.get('/state')
  assert.equal(state.user.role, 'viewer')
  assert.ok(!('users' in state) && !('logs' in state))
  for (const path of ['/users', '/products', '/commands', '/devices/1/reset', '/alerts/1/handle', '/demo']) {
    await viewer.post(path, {}, 403)
  }
  await viewer.put('/timeout', { timeout: 60 }, 403)
  await viewer.del('/users/' + user.id, 403)
  await admin.del('/users/' + state.user.id)
  await viewer.get('/state', 401)

  const other = client()
  await other.post('/login', adminLogin)
  const password = 'new-password-test'
  await admin.post('/password', { current: adminLogin.password, password })
  await other.get('/state', 401)
  await admin.post('/logout', {})
  await admin.get('/state', 401)
  await admin.post('/login', adminLogin, 401)
  await admin.post('/login', { ...adminLogin, password })
  assert.equal((await admin.get('/state')).users.length, 1)
})

test('设备身份与密钥轮换、协议隔离、物模型约束、删除后密钥失效', async t => {
  const { admin, client } = await fixture(t)
  await admin.post('/setup', adminLogin)
  await admin.post('/products', { ...model, fields: [model.fields[0], model.fields[0]] }, 400)
  const { id } = await admin.post('/products', model)
  const device = await register(admin, id)
  const mqtt = await register(admin, id, 'MQTT-2', 'MQTT')
  await admin.del('/products/' + id, 400)
  await admin.put('/products/' + id, { ...model, fields: [model.fields[0]] }, 400)
  await admin.post('/devices', { name: '重复', serial: 'HTTP-1', protocol: 'HTTP', productId: id }, 400)
  const telemetry = device.path + '/telemetry'
  const body = { temperature: 21.5, fan: false }
  await admin.post(telemetry, body, 401)
  await client(mqtt.token).post(mqtt.path + '/telemetry', body, 401)
  const old = client(device.token)
  await old.get('/state', 401)
  await old.post(telemetry, body)
  const { token } = await admin.post(`/devices/${device.id}/reset`, {})
  assert.notEqual(token, device.token)
  await old.post(telemetry, body, 401)
  await old.get(device.path + '/commands', 401)
  const next = client(token)
  await next.post(telemetry, { temperature: 22 })
  const state = await admin.get('/state')
  assert.ok(!JSON.stringify(state).includes(token) && !JSON.stringify(state).includes(device.token))
  assert.ok(state.devices.every(d => !('token' in d)))
  assert.deepEqual(state.devices.find(d => d.id === device.id).values, { temperature: 22, fan: false })
  await admin.del('/devices/' + device.id)
  await next.post(telemetry, body, 401)
  await admin.get(`/devices/${device.id}/history`, 404)
})

test('HTTP 上报校验、告警去重与恢复、历史时间范围和离线判断', async t => {
  const { admin, client, store } = await fixture(t)
  await admin.post('/setup', adminLogin)
  const { id: productId } = await admin.post('/products', model)
  const { id, token, path } = await register(admin, productId)
  const sensor = client(token)
  const history = `/devices/${id}/history`
  const report = (v, status) => sensor.post(path + '/telemetry', v, status)
  const rule = { name: '温度过高', productId, key: 'temperature', op: '>', threshold: 30, level: 'critical', enabled: true }
  await admin.post('/rules', { ...rule, key: 'fan', threshold: true }, 400)
  await admin.post('/rules', rule)
  for (const data of [{}, [], { temperature: '40' }, { temperature: 40, unknown: 3 }, { fan: 1 }]) {
    await report(data, 400)
  }
  assert.deepEqual((await admin.get(history)).rows, [])
  await report({ temperature: 30, fan: false })
  assert.equal((await admin.get('/state')).open, 0)
  await report({ temperature: 31 })
  await report({ fan: true })
  await report({ temperature: 32 })
  const state = await admin.get('/state')
  assert.equal(state.open, 1)
  assert.equal(state.alerts.length, 1)
  assert.equal(state.alerts[0].value, 31)
  assert.equal(state.devices[0].online, true)
  const handle = `/alerts/${state.alerts[0].id}/handle`
  await admin.post(handle, {})
  await admin.post(handle, {}, 409)
  await report({ temperature: 33 })
  assert.equal((await admin.get('/state')).open, 0)
  await report({ temperature: 29 })
  await report({ temperature: 34 })
  const updated = await admin.get('/state')
  assert.equal(updated.alerts.length, 2)
  assert.equal(updated.open, 1)
  assert.equal(updated.alerts[1].handledBy, adminLogin.username)
  await admin.get(history + '?hours=0', 400)
  await admin.get(history + '?hours=721', 400)
  const { rows } = await admin.get(history + '?hours=1')
  assert.deepEqual(rows.map(r => r.values.temperature), [30, 31, undefined, 32, 33, 29, 34])
  // 回拨测试数据时间，避免真实等待超时。
  store.run('UPDATE samples SET ts=ts-7200000 WHERE deviceId=?', id)
  store.run('UPDATE devices SET lastSeen=? WHERE id=?', Date.now() - 60000, id)
  assert.deepEqual((await admin.get(history + '?hours=1')).rows, [])
  assert.equal((await admin.get(history)).rows.length, 7)
  await admin.put('/timeout', { timeout: 29 }, 400)
  await admin.put('/timeout', { timeout: 30 })
  assert.equal((await admin.get('/state')).devices[0].online, false)
})

test('指令读写限制、跨设备隔离、回执幂等、失败及过期处理', async t => {
  const { admin, client, store } = await fixture(t)
  await admin.post('/setup', adminLogin)
  const { id: productId } = await admin.post('/products', model)
  const a = await register(admin, productId)
  const b = await register(admin, productId, 'HTTP-2')
  const first = client(a.token)
  const second = client(b.token)
  const command = { deviceId: a.id, key: 'fan', value: true }
  const fetchQueue = async () => (await first.get(a.path + '/commands')).commands
  const ack = (body, status) => first.post(a.path + '/ack', body, status)
  await admin.post('/commands', { ...command, key: 'temperature', value: 30 }, 400)
  await admin.post('/commands', { ...command, value: 'true' }, 400)
  const { id } = await admin.post('/commands', command)
  const queue = await fetchQueue()
  assert.equal(queue.length, 1)
  assert.equal(queue[0].id, id)
  assert.equal(queue[0].value, true)
  assert.equal(queue[0].expiresAt - queue[0].createdAt, 300000)
  await second.get(a.path + '/commands', 401)
  assert.deepEqual((await second.get(b.path + '/commands')).commands, [])
  await second.post(b.path + '/ack', { id, ok: true }, 409)
  await ack({ id, ok: 1 }, 400)
  await ack({ id, ok: true, message: '已开启' })
  await ack({ id, ok: true, message: '重复回执' })
  await ack({ id, ok: false }, 409)
  assert.deepEqual(await fetchQueue(), [])
  const failed = await admin.post('/commands', command)
  await ack({ id: failed.id, ok: false, message: '联锁保护' })
  const expired = await admin.post('/commands', command)
  store.run('UPDATE commands SET expiresAt=? WHERE id=?', Date.now() - 1, expired.id)
  assert.deepEqual(await fetchQueue(), [])
  await ack({ id: expired.id, ok: true }, 409)
  const state = await admin.get('/state')
  assert.deepEqual(state.commands.map(c => c.status), ['expired', 'failed', 'success'])
  assert.equal(state.commands[2].message, '已开启')
})

test('清除模拟数据只移除模拟设备，保留真实设备、关联产品和历史', async t => {
  const { admin, client } = await fixture(t)
  await admin.post('/setup', { ...adminLogin, demo: true })
  const active = await admin.get('/state')
  assert.ok(active.simulation && active.devices.some(d => d.demo))
  const demo = active.devices.find(d => d.demo)
  await admin.post(`/devices/${demo.id}/reset`, {}, 400)
  await admin.post('/demo', { mode: 'stop' })
  assert.equal((await admin.get('/state')).simulation, false)
  await admin.post('/demo', { mode: 'start' })
  const product = active.products.find(p => p.id === demo.productId)
  const retained = await register(admin, product.id)
  const data = { [product.fields.find(f => f.type === 'number').key]: 1 }
  await client(retained.token).post(retained.path + '/telemetry', data)
  await admin.post('/demo', { mode: 'remove' })
  const after = await admin.get('/state')
  assert.equal(after.simulation, false)
  assert.deepEqual(after.devices.map(d => d.id), [retained.id])
  assert.equal(after.products.length, 1)
  assert.equal(after.products[0].id, product.id)
  assert.equal(after.products[0].demo, false)
  assert.ok(after.alerts.every(a => a.deviceId === retained.id))
  assert.deepEqual((await admin.get(`/devices/${retained.id}/history`)).rows[0].values, data)
  await client(retained.token).post(retained.path + '/telemetry', data)
  await admin.post('/demo', { mode: 'create' })
  const reloaded = await admin.get('/state')
  assert.equal(reloaded.devices.filter(d=>d.demo).length, 12)
  assert.equal(reloaded.devices.filter(d=>!d.demo).length, 1)
  assert.equal(new Set(reloaded.products.map(p=>p.name)).size, 4)
})

test('组态大屏保存、只读发布、版本冲突和删除',async t=>{
  const {admin,client}=await fixture(t)
  await admin.post('/setup',adminLogin)
  const reader=client()
  const creds={username:'值班只读',password:'viewer-test-pass',role:'viewer'}
  await admin.post('/users',creds)
  const board={name:'一车间',theme:'ocean',widgets:[{type:'text',id:'label1',x:30,y:20,width:310,height:80,text:'车间运行状态'}]}
  const result=await admin.post('/boards',board)
  const path='/boards/'+result.id
  await reader.get(path,401)
  await reader.post('/login',creds)
  const copy=await reader.get(path)
  assert.equal(copy.widgets[0].text,'车间运行状态')
  assert.equal(copy.revision,1)
  assert.equal((await reader.get('/state')).boards[0].id,result.id)
  await reader.post('/boards',board,403)
  await reader.put(path,copy,403)
  await reader.del(path,403,copy)
  await admin.put(path,{...copy,name:'二车间'})
  await admin.put(path,copy,409)
  await admin.del(path,409,copy)
  const changed=await reader.get(path)
  assert.equal(changed.name,'二车间')
  assert.equal(changed.revision,2)
  await admin.del(path,200,changed)
  await reader.get(path,404)
})
test('大屏校验坐标、组件标识、类型、量程、主题和视频路数，过滤额外属性',async t=>{
  const {admin}=await fixture(t)
  await admin.post('/setup',adminLogin)
  const w={type:'gauge',id:'a1',x:10,y:10,width:300,height:200}
  const add=(widgets,status,theme='light')=>admin.post('/boards',{name:'验证',theme,widgets},status)
  for(const patch of [{x:-5},{y:800},{width:2000},{type:'unknown'},{min:2,max:1},{color:'url(a)'},{type:'kpi',key:'__proto__'}])await add([{...w,...patch}],400)
  await add([w,w],400)
  await add([w],400,'unknown')
  await add(Array.from({length:10},(_,i)=>({...w,type:'video',id:String(i)})),400)
  const board=await add([{...w,extra:'hidden',url:'ignore'}],200)
  const result=await admin.get('/boards/'+board.id)
  assert.ok(!('url' in result.widgets[0])&&!('extra' in result.widgets[0]))
})

async function setupFlows(t){
  const {admin,store,client}=await fixture(t)
  await admin.post('/setup',adminLogin)
  const product=await admin.post('/products',model)
  const src=await register(admin,product.id,'SOURCE')
  const dst=await register(admin,product.id,'TARGET')
  const post=(device,values)=>client(device.token).post(device.path+'/telemetry',values)
  const cfg={name:'超温联动',deviceId:src.id,mode:'all',cooldown:60,enabled:true,confirmControl:true,
    conditions:[{key:'temperature',op:'>=',threshold:30},{key:'fan',op:'==',threshold:false}],
    actions:[{type:'alert',name:'风机停机且超温',level:'critical'},{type:'command',deviceId:dst.id,key:'fan',value:true}]}
  return {admin,store,client,product,src,dst,post,cfg}
}
test('规则编排试算无副作用，完整上报触发一次告警和指令，连续上报与冷却期防重复',async t=>{
  const {admin,store,client,src,dst,post,cfg}=await setupFlows(t)
  const on={temperature:31,fan:false},off={temperature:29,fan:false}
  const preview=await admin.post('/flows/test',{...cfg,values:on})
  assert.deepEqual(preview.results,[true,true])
  assert.equal(preview.matched,true)
  assert.equal((await admin.post('/flows/test',{...cfg,mode:'any',values:off})).matched,true)
  const before=await admin.get('/state')
  assert.equal(before.commands.length+before.alerts.length+before.flows.length+before.flowLogs.length,0)
  const flow=await admin.post('/flows',cfg)
  await post(dst,{fan:false})
  await post(src,{temperature:31})
  await post(src,{fan:false})
  assert.equal((await admin.get('/state')).open,0)
  await post(src,on)
  await post(src,on)
  const state=await admin.get('/state')
  assert.equal(state.alerts.length,1)
  assert.equal(state.flowLogs[0].status,'success')
  assert.match(state.pendingAlerts[0].flow.summary,/temperature >= 30.*fan == false/)
  const queue=(await client(dst.token).get(dst.path+'/commands')).commands
  assert.equal(queue.length,1)
  assert.equal(queue[0].value,true)
  await client(dst.token).post(dst.path+'/ack',{id:queue[0].id,ok:true})
  await post(src,off);await post(src,on)
  assert.equal((await admin.get('/state')).flowLogs[0].status,'skipped')
  store.run('UPDATE flows SET lastRun=lastRun-61000 WHERE id=?',flow.id)
  await post(src,off);await post(src,on)
  assert.equal((await admin.get('/state')).commands.length,2)
  await admin.put('/flows/'+flow.id,{enabled:false,revision:flow.revision})
  await admin.put('/flows/'+flow.id,{...cfg,revision:flow.revision},409)
  await admin.del('/flows/'+flow.id,200,{revision:2})
  const after=await admin.get('/state')
  assert.equal(after.flows.length,0)
  assert.equal(after.alerts[0].flow.name,cfg.name)
})
test('编排拒绝未确认控制、只读写入、模拟跨界、Modbus 目标、循环链路和查看人员操作',async t=>{
  const {admin,client,src,dst,cfg,product,store}=await setupFlows(t)
  const controlsTo=id=>({...cfg,actions:[{...cfg.actions[1],deviceId:id}]})
  await admin.post('/flows',{...cfg,confirmControl:false},409)
  await admin.post('/flows',controlsTo(src.id),400)
  const mb=await register(admin,product.id,'TEST-MB','Modbus')
  await admin.post('/flows',controlsTo(mb.id),400)
  const simulated=store.addDevice({productId:product.id,name:'模拟设备',serial:'TEST-DEMO',protocol:'MQTT'},true)
  await admin.post('/flows',{...cfg,deviceId:simulated.id},400)
  await admin.post('/flows',{...cfg,actions:[{type:'command',deviceId:dst.id,key:'temperature',value:100}]},400)
  await admin.post('/flows',cfg)
  const rev={...controlsTo(src.id),deviceId:dst.id}
  await admin.post('/flows',rev,409)
  const user={username:'viewer',password:'viewerpassword',role:'viewer'}
  await admin.post('/users',user)
  const viewer=client()
  await viewer.post('/login',user)
  assert.equal((await viewer.get('/state')).flows.length,1)
  await viewer.post('/flows',cfg,403)
  await viewer.post('/flows/test',{...cfg,values:{}},403)
})
test('离线联动不排队，权限收回或删除目标自动停用，删除源设备清理编排',async t=>{
  const {admin,src,dst,cfg,product,post}=await setupFlows(t)
  await admin.post('/flows',cfg)
  await post(src,{temperature:31,fan:false})
  const state=await admin.get('/state')
  assert.equal(state.flowLogs[0].status,'partial')
  assert.equal(state.commands.length,0)
  await admin.put('/products/'+product.id,{...model,fields:model.fields.map(f=>({...f,writable:false}))})
  const disabled=(await admin.get('/state')).flows[0]
  assert.equal(disabled.enabled,false)
  await admin.put('/products/'+product.id,model)
  await admin.put('/flows/'+disabled.id,{...cfg,revision:disabled.revision})
  await admin.del('/devices/'+dst.id)
  assert.equal((await admin.get('/state')).flows[0].enabled,false)
  await admin.del('/devices/'+src.id)
  assert.equal((await admin.get('/state')).flows.length,0)
})

test('同一次上报触发多条编排，同值只发一次，冲突全部跳过，告警仍保留',async t=>{
  const {admin,src,dst,post,cfg,store}=await setupFlows(t)
  await post(dst,{fan:false})
  await admin.post('/flows',cfg)
  await admin.post('/flows',{...cfg,name:'同值风机控制',actions:cfg.actions.slice(1)})
  const on={temperature:31,fan:false}
  await post(src,on)
  const first=await admin.get('/state')
  assert.equal(first.commands.length,1)
  assert.equal(first.flowLogs.filter(log=>/合并至指令/.test(log.message)).length,1)
  await admin.post('/flows',{...cfg,name:'相反动作',actions:[{...cfg.actions[1],value:false}]})
  store.run('UPDATE flows SET lastRun=lastRun-61000')
  await post(src,{...on,temperature:22})
  await post(src,on)
  const next=await admin.get('/state')
  assert.equal(next.commands.length,1)
  assert.equal(next.alerts.length,2)
  assert.equal(next.flowLogs.filter(log=>/冲突/.test(log.message)).length,3)
})

test('本机 Modbus 联调不能控制真实目标，修改采集配置后停用控制编排，纯告警保留',async t=>{
  const {admin,product,cfg,dst,post,store}=await setupFlows(t)
  const mb=await register(admin,product.id,'SOURCE-MB','Modbus')
  const flow={...cfg,deviceId:mb.id}
  await admin.post('/flows',flow,400)
  const channel={mode:'tcp',host:'127.0.0.1',port:1502,unitId:1,timeout:500,interval:30,enabled:false,
    points:[{key:'temperature',fc:3,address:0,type:'uint16',order:'AB'},{key:'fan',fc:1,address:0,type:'bool'}]}
  const path='/modbus/'+mb.id
  await admin.put(path,channel)
  await admin.post('/flows',flow,400)
  await admin.post('/flows',{...flow,actions:[flow.actions[0]],name:'仅告警'})
  const revision=async()=> (await admin.get('/state')).modbus[0].revision
  // 只保存未开启轮询的配置，不调用现场读写。
  await admin.put(path,{...channel,host:'192.168.1.8',revision:await revision()})
  const active=await admin.post('/flows',flow)
  await admin.put(path,{...channel,revision:await revision()})
  const state=await admin.get('/state')
  const disabled=state.flows.find(f=>f.id===active.id)
  assert.equal(disabled.enabled,false)
  assert.equal(disabled.revision,active.revision+1)
  assert.equal(state.flows.find(f=>f.name==='仅告警').enabled,true)
  await post(dst,{fan:false})
  store.report('SOURCE-MB',{temperature:33,fan:false})
  const after=await admin.get('/state')
  assert.equal(after.commands.length,0)
  assert.equal(after.alerts.length,1)
  await admin.put('/flows/'+active.id,{...flow,revision:active.revision},409)
  await admin.put('/flows/'+active.id,{...flow,revision:disabled.revision},400)
})

