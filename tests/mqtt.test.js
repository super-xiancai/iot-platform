import assert from 'node:assert/strict'
import { once } from 'node:events'
import { connect as openSocket } from 'node:net'
import test from 'node:test'
import mqtt from 'mqtt'
import { startMqtt } from '../server/mqtt.js'

const host = '127.0.0.1'
const serial = 'TEMP-01'
const topic = `iot/${serial}`
const deadlines = { timeout: 8000 }

async function setup(t, overrides = {}) {
  const clients = []
  const reports = []
  const receipts = []
  const service = await startMqtt({
    host, port: 0,
    verify: (id, token) => [serial, 'TEMP-02'].includes(id) && token === 'test-key',
    report: (...args) => reports.push(args),
    ack: (...args) => receipts.push(args),
    pending: () => [],
    ...overrides
  })
  t.after(async () => {
    for (const client of clients) client.end(true)
    await service.close()
  })

  function connect(options = {}) {
    const client = mqtt.connect(`mqtt://${host}:${service.port}`, {
      clientId: serial, username: serial, password: 'test-key',
      protocolVersion: 4, clean: true, connectTimeout: 2000, reconnectPeriod: 0,
      ...options
    })
    clients.push(client)
    return client
  }
  return { service, connect, reports, receipts }
}

test('MQTT 上报、订阅补发、实时下发和回执', deadlines, async t => {
  const createdAt = Date.now()
  const command = { id: 8, key: 'fan', value: true, createdAt, expiresAt: createdAt + 300000 }
  const old = { ...command, id: 7, expiresAt: createdAt - 1 }
  const fetched = []
  const { service, connect, reports, receipts } = await setup(t, {
    pending: id => { fetched.push(id); return [old, { ...command, username: 'private' }] }
  })
  const client = connect()
  await once(client, 'connect')
  const values = { temperature: 26.5, fan: false }
  await client.publishAsync(`${topic}/telemetry`, JSON.stringify(values), { qos: 1 })
  assert.deepEqual(reports, [[serial, values]])
  assert.deepEqual(fetched, [])
  const replay = once(client, 'message')
  await client.subscribeAsync(`${topic}/command`, { qos: 1 })
  const [name, bytes] = await replay
  assert.equal(name, `${topic}/command`)
  assert.deepEqual(JSON.parse(bytes), command)
  assert.deepEqual(fetched, [serial])

  const delivery = once(client, 'message')
  const next = { ...command, id: 9, value: false }
  service.push(serial, old)
  service.push('TEMP-02', next)
  service.push(serial, next)
  assert.deepEqual(JSON.parse((await delivery)[1]), next)
  await client.publishAsync(`${topic}/ack`, JSON.stringify({ id: 9, ok: true, message: '已关闭' }), { qos: 1 })
  assert.deepEqual(receipts, [[serial, 9, true, '已关闭']])
  const closed = once(client, 'close')
  service.kick(serial)
  await closed
})

test('MQTT 连接要求身份一致、正确令牌、3.1.1、清理会话、无遗嘱', deadlines, async t => {
  const { connect } = await setup(t)
  for (const options of [
    { password: 'incorrect' }, { username: 'TEMP-02' }, { clientId: 'TEMP-03', username: 'TEMP-03' },
    { protocolVersion: 5 }, { clean: false }, { will: { topic: `${topic}/telemetry`, payload: '{}' } }
  ]) {
    const client = connect(options)
    client.on('error', () => {})
    const outcome = await new Promise(resolve => {
      client.once('connect', () => resolve('accepted'))
      client.once('close', () => resolve('denied'))
    })
    assert.equal(outcome, 'denied')
  }
})

test('MQTT 仅允许精确订阅本机指令，拒绝跨设备、保留消息、无效和超限上报', deadlines, async t => {
  let fetched = 0
  const { connect, reports, receipts } = await setup(t, { pending: () => { fetched++; return [] } })
  const client = connect()
  await once(client, 'connect')
  for (const name of ['#', 'iot/+/command', 'iot/TEMP-02/command', `${topic}/telemetry`]) {
    await assert.rejects(client.subscribeAsync(name), err => err.packet?.granted?.[0] === 128)
  }
  assert.equal(fetched, 0)
  await client.endAsync()

  const valid = '{"fan":true}'
  for (const [name, body, options] of [
    ['iot/TEMP-02/telemetry', valid], [`${topic}/command`, valid],
    [`${topic}/telemetry`, valid, { retain: true }], [`${topic}/telemetry`, '{'],
    [`${topic}/telemetry`, '{"temperature":"23"}'], [`${topic}/telemetry`, ' '.repeat(16384) + valid],
    [`${topic}/telemetry`, ' '.repeat(20480) + valid], [`${topic}/ack`, '{"id":1,"ok":"true"}']
  ]) {
    const device = connect()
    await once(device, 'connect')
    const closed = once(device, 'close')
    device.publish(name, body, options)
    await closed
  }
  assert.deepEqual(reports, [])
  assert.deepEqual(receipts, [])
})

test('MQTT 业务异常不影响其他连接，端口冲突和未认证连接可清理', deadlines, async t => {
  const { connect, service } = await setup(t, {
    report: () => { throw new Error('不符合物模型') },
    ack: () => { throw new Error('指令无效') }
  })
  await assert.rejects(startMqtt({ host, port: service.port }), { code: 'EADDRINUSE' })
  for (const [target, payload] of [['telemetry', '{"x":1}'], ['ack', '{"id":42,"ok":true}']]) {
    const device = connect()
    await once(device, 'connect')
    const closed = once(device, 'close')
    device.publish(`${topic}/${target}`, payload)
    await closed
  }
  const socket = openSocket(service.port, host)
  await once(socket, 'connect')
  await service.close()
  socket.destroy()
})


test('示例设备连接内存数据库，离线指令执行后更新状态并触发告警', deadlines, async t => {
  const { openStore } = await import('../server/store.js')
  const { spawn } = await import('node:child_process')
  const { fileURLToPath } = await import('node:url')
  const store = openStore(':memory:')
  const { id: productId } = store.saveProduct({
    name: '环境控制器', fields: [
      { key: 'temperature', name: '温度', type: 'number' },
      { key: 'humidity', name: '湿度', type: 'number' },
      { key: 'fan', name: '风机', type: 'boolean', writable: true }
    ]
  })
  const { id: deviceId, token } = store.addDevice({ name: '模拟设备', serial, protocol: 'MQTT', productId })
  const { cmd } = store.enqueue({ deviceId, key: 'fan', value: true }, 'test')
  store.saveRule({ name: '通风开启', productId, key: 'fan', op: '==', threshold: true, level: 'warning', enabled: true })
  const receipt = Promise.withResolvers()
  const service = await startMqtt({
    host, port: 0, verify: (id, key) => store.verify('MQTT', id, key),
    pending: store.pending, report: store.report,
    ack: (...args) => { store.ack(...args); receipt.resolve() }
  })
  const child = spawn(process.execPath, [fileURLToPath(new URL('../examples/mqtt-device.js', import.meta.url))], {
    windowsHide: true, env: { IOT_SERIAL: serial, IOT_TOKEN: token, MQTT_PORT: String(service.port) }
  })
  let errors = ''
  child.stderr.on('data', text => { errors += text })
  child.once('error', receipt.reject)
  child.once('exit', () => receipt.reject(new Error(errors || '示例设备提前退出')))
  t.after(async () => {
    child.kill()
    await service.close()
    store.db.close()
  })
  await receipt.promise
  const result = store.state()
  assert.equal(result.devices[0].values.fan, true)
  assert.equal(result.alerts.length, 1)
  assert.equal(result.commands[0].id, cmd.id)
  assert.equal(result.commands[0].status, 'success')
  assert.deepEqual(store.pending(serial), [])
})

test('MQTT 联动在事务提交后推送，重复动作合并，目标设备接收后回执', deadlines, async t => {
  const {openStore}=await import('../server/store.js')
  const {createApp}=await import('../server/app.js')
  const s=openStore(':memory:')
  const {id:productId}=s.saveProduct({name:'联动测试',fields:[
    {key:'temperature',name:'温度',type:'number'},
    {key:'fan',name:'风机',type:'boolean',writable:true}
  ]})
  const src=s.addDevice({name:'传感器',serial:'FLOW-IN',protocol:'MQTT',productId})
  const dst=s.addDevice({name:'风机',serial:'FLOW-OUT',protocol:'MQTT',productId})
  const clients=[],pushes=[]
  const broker=await startMqtt({host,port:0,verify:(id,key)=>s.verify('MQTT',id,key),
    report:s.report,ack:s.ack,pending:s.pending})
  t.after(async()=>{
    for(const client of clients)client.end(true)
    await broker.close()
    s.db.close()
  })
  createApp(s,{push(id,cmd){
    pushes.push({id,cmd,committed:!s.db.isTransaction})
    broker.push(id,cmd)
  }})
  const rule=JSON.stringify([{key:'temperature',op:'>',threshold:30}])
  const actions=JSON.stringify([{type:'command',deviceId:dst.id,key:'fan',value:true}])
  for(const name of ['温度高','温度高副本']){
    s.run(`INSERT INTO flows(name,deviceId,mode,conditions,actions,cooldown,enabled)
           VALUES(?,?,'all',?,?,60,1)`,name,src.id,rule,actions)
  }
  async function connect(id,password){
    const client=mqtt.connect('mqtt://'+host+':'+broker.port,{
      clientId:id,username:id,password,protocolVersion:4,clean:true,connectTimeout:2000,reconnectPeriod:0
    })
    clients.push(client)
    await once(client,'connect')
    return client
  }
  const out=await connect('FLOW-OUT',dst.token)
  const input=await connect('FLOW-IN',src.token)
  await out.subscribeAsync('iot/FLOW-OUT/command',{qos:1})
  await out.publishAsync('iot/FLOW-OUT/telemetry','{"fan":false}',{qos:1})
  const received=once(out,'message')
  await input.publishAsync('iot/FLOW-IN/telemetry','{"temperature":34}',{qos:1})
  const [topicName,data]=await received
  const cmd=JSON.parse(data)
  assert.equal(topicName,'iot/FLOW-OUT/command')
  assert.deepEqual(pushes,[{id:'FLOW-OUT',cmd,committed:true}])
  assert.equal(cmd.key,'fan')
  assert.equal(cmd.value,true)
  await out.publishAsync('iot/FLOW-OUT/ack',JSON.stringify({id:cmd.id,ok:true}),{qos:1})
  assert.equal(s.state().commands[0].status,'success')
  assert.deepEqual(s.pending('FLOW-OUT'),[])
})
