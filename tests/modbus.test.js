import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import express from 'express'
import { SerialPortMock } from 'serialport'
import { openStore } from '../server/store.js'
import { createModbus } from '../server/modbus.js'
import { crc16, readPoints, writeFrame } from '../server/modbus-wire.js'
import { startSlave, simulatedUnit } from '../examples/modbus-slave.js'

const points = [
  { key: 'fan', fc: 1, address: 0, type: 'bool', writable: true },
  { key: 'fault', fc: 2, address: 0, type: 'bool' },
  { key: 'temperature', fc: 3, address: 0, type: 'int16', order: 'AB', scale: 0.1, writable: true },
  { key: 'adjust', fc: 3, address: 1, type: 'int16', order: 'AB' },
  { key: 'humidity', fc: 4, address: 0, type: 'uint16', order: 'AB' }
]
const settings = {
  mode: 'tcp', host: '127.0.0.1', interval: 10, timeout: 600, unitId: 1,
  allowWrite: false, enabled: false, points
}

async function fixture(t, { Port, unit } = {}) {
  const s = openStore(':memory:')
  const { id: productId } = s.saveProduct({ name: '测试', fields: points.map(p => ({
    name: p.key, key: p.key, type: p.type === 'bool' ? 'boolean' : 'number', writable: p.writable
  })) })
  const { id } = s.addDevice({ name: '测试设备', productId, serial: 'test1', protocol: 'Modbus' })
  s.saveRule({ productId, name: '温度高', key: 'temperature', op: '>', threshold: 25, enabled: true, level: 'warning' })
  const service = createModbus(s, { Port })
  const app = express()
  app.use(express.json(), (req, res, next) => {
    req.user = { role: req.get('x-test-role') }
    req.log = () => {}
    next()
  })
  service.mount(app)
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }))
  const server = app.listen(0,'127.0.0.1')
  await once(server, 'listening')
  const slave = Port ? null : await startSlave({ port: 0, unit })
  t.after(async () => {
    await service.close()
    await slave?.close()
    await new Promise(resolve => server.close(resolve))
    s.db.close()
  })
  const call = async (method, path, body, status = 200, role = 'admin') => {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/modbus/' + path, {
      method, headers: { 'X-Test-Role': role, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(3500)
    })
    const data = await response.json()
    assert.equal(response.status, status, JSON.stringify(data))
    return data
  }
  const state = () => service.state(true).modbus[0]
  const save = (extra = {}, status, role) => call('PUT', id, {
    ...settings, port: slave?.port, revision: state()?.revision, ...extra
  }, status, role)
  const read = (status, role) => call('POST', id + '/read', {}, status, role)
  function command(key, value, revision = state()?.revision) {
    const device = s.find('devices', id)
    service.checkCommand(device, key, value, revision)
    const {d, cmd} = s.enqueue({deviceId: id, key, value}, '测试人员')
    return service.send(d, cmd)
  }
  return { s, slave, state, service, save, read, command, call, id }
}

test('Modbus TCP 手动采集四个区，按模型写入历史、告警并屏蔽查看人员的通道地址', async t => {
  const { s, save, state, read, service, call, id, command } = await fixture(t)
  await save({}, 403, 'viewer')
  await save({host:'192.0.2.1'}, 400)
  await save({unitId:0}, 400)
  await save({points:[{...points[0], fc:2}]}, 400)
  await save({points:[{...points[2], type:'int32', order:'ABCD', writable:false}, points[3]]}, 400)
  await save({allowWrite:true}, 400)
  await save()
  await read(403, 'viewer')
  await call('GET', 'ports', undefined, 403, 'viewer')
  assert.deepEqual((await read()).values, {fan:false, fault:true, temperature:25.6, adjust:-2, humidity:53})
  assert.equal(s.state().open, 1)
  assert.equal(s.state().today, 1)
  assert.equal(state().status, 'ok')
  assert.equal(service.state(false).modbus[0].host, undefined)
  assert.throws(() => command('fan',true), /未启用/)
  const revision = state().revision
  await save({enabled:true})
  await save({revision}, 409)
  await call('DELETE', id, {revision}, 409)
  await call('DELETE', id, {revision:state().revision})
  assert.equal(state(), undefined)
  await save({revision}, 409)
  await read(409)
})

test('Modbus 轮询、写入授权、版本核对、单线圈/寄存器写入及回读', async t => {
  const { s, save, state, service, command, slave, read } = await fixture(t)
  await save({enabled:true, allowWrite:true})
  assert.throws(() => command('fan',true), /通讯异常/)
  service.start()
  for (let i = 0; i < 40 && !state().online; i++) await wait(50)
  assert.equal(state().online, true)
  assert.throws(() => command('fan', true, 'old'), /配置已变化/)
  assert.throws(() => command('fault', false), /未获写入/)
  assert.throws(() => command('temperature', 1.333), /寄存器范围/)
  assert.throws(() => command('temperature', 9000), /寄存器范围/)
  const sent = command('fan',true)
  assert.throws(() => command('fan',false), /正在通讯/)
  await sent
  assert.equal(slave.unit.areas[1][0], true)
  assert.equal(s.state().commands[0].status, 'success')
  await command('temperature', -7.5)
  assert.equal(slave.unit.areas[3][0], 65536 - 75)
  assert.equal(s.state().devices[0].values.temperature, -7.5)
  await command('temperature', 28.1)
  assert.equal(s.state().open, 2)
  await save({enabled:true, allowWrite:false})
  await read()
  assert.throws(() => command('fan',false), /未启用/)
  assert.equal(s.pending('test1').length, 0)
})

test('Modbus 写入丢应答时仅发送一次并冻结写入，读取异常不提交残缺数据', async t => {
  const unit = simulatedUnit()
  const answer = unit.reply
  let writes = 0
  unit.reply = pdu => {
    const reply = answer(pdu)
    if (pdu[0] === 5) { writes++; return null }
    return reply
  }
  const { s, save, state, command, read } = await fixture(t, { unit })
  await save({enabled:true, allowWrite:true, timeout:200})
  await read()
  await command('fan',true)
  assert.equal(unit.areas[1][0], true)
  assert.equal(writes, 1)
  assert.equal(s.state().commands[0].status, 'failed')
  assert.match(s.state().commands[0].message, /执行结果未确认/)
  assert.throws(() => command('fan',false), /通讯异常/)
  await save({points:[points[0], {...points[2], address:1000}]})
  await read(502)
  assert.match(state().error, /地址越界/)
  assert.equal(s.state().today, 1)
  assert.equal(s.state().devices[0].values.fan, false)
})

test('RTU 串口模拟绑定收发分片，CRC 校验和写入回读，不连接物理串口', async t => {
  const unit = simulatedUnit()
  let corrupt = false
  assert.equal(crc16(Buffer.from('01030000000a','hex')), 0xcdc5)
  SerialPortMock.binding.reset()
  SerialPortMock.binding.createPort('COM35', { maxReadSize: 2 })
  class Port extends SerialPortMock {
    write(frame) {
      assert.equal(frame.readUInt16LE(6), crc16(frame.subarray(0, 6)))
      const data = Buffer.concat([frame.subarray(0, 1), unit.reply(frame.subarray(1, -2)), Buffer.alloc(2)])
      data.writeUInt16LE(crc16(data.subarray(0,-2)) ^ Number(corrupt), data.length - 2)
      this.port.emitData(data)
      return true
    }
  }
  const { save, state, read, command, call, s } = await fixture(t, {Port})
  await save({mode:'rtu', serialPort:'COM35', baudRate:9600, parity:'even', stopBits:1, enabled:true, allowWrite:true})
  assert.deepEqual(await call('GET','ports'), { ports: ['COM35'] })
  assert.equal((await read()).values.adjust, -2)
  await command('temperature', 31)
  assert.equal(s.state().commands[0].status, 'success')
  assert.equal(unit.areas[3][0], 310)
  corrupt = true
  await read(502)
  assert.match(state().error, /校验码/)
})

test('字节序、32 位浮点/带符号数、偏移和非有限读数校验', async () => {
  const sample = (hex, type, order, scale = 1, offset = 0) => readPoints(
    async () => Buffer.from('0304' + hex, 'hex'),
    [{key:'x', type, fc:3, address:0, order, scale, offset}]
  )
  assert.equal((await sample('00004148','float32','CDAB',2,3)).x, 28)
  assert.equal((await sample('feffffff','int32','DCBA')).x, -2)
  assert.equal((await sample('34127856','uint32','BADC')).x, 0x12345678)
  await assert.rejects(sample('7f800000','float32','ABCD'), /非有限/)
  const command = writeFrame({...points[2], order:'BA', offset:1}, 25.6)
  assert.equal(command.toString('hex'), '060000f600')
})

test('关闭服务会中断无响应采集并释放套接字', async t => {
  const { save, service, state, read, s } = await fixture(t, {unit:{reply:()=>null}})
  await save({timeout:10000})
  const pending = read(502)
  for (let i = 0; i < 40 && state().status !== 'reading'; i++) await wait(10)
  await service.close()
  await pending
  assert.equal(s.state().today, 0)
  assert.match(state().error, /已取消/)
})


 
test('真实管理 API 校验配置版本并通过 Modbus 回读更新指令和设备，删除时同步清除配置', async t => {
  const { createApp } = await import('../server/app.js')
  const s = openStore(':memory:')
  const app = createApp(s, null)
  const { modbus, video } = app.locals.integrations
  const slave = await startSlave({port:0})
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await Promise.all([modbus.close(), video.close(), slave.close()])
    await new Promise(resolve => server.close(resolve))
    s.db.close()
  })
  let cookie
  async function api(path, body, method = 'POST', status = 200) {
    const r = await fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, {
      method, body: JSON.stringify(body),
      headers: { 'Content-Type':'application/json', ...(cookie ? {Cookie:cookie} : {}) }
    })
    cookie ??= r.headers.get('set-cookie')?.split(';')[0]
    const result = await r.json()
    assert.equal(r.status, status, JSON.stringify(result))
    return result
  }
  await api('setup', {username:'operator',password:'test-only-2026'})
  const fields = [{name:'风机', key:'fan', type:'boolean', writable:true}]
  const {id:productId} = await api('products', {name:'测试风机', fields})
  const device = await api('devices', {name:'风机',serial:'MB-1',productId,protocol:'Modbus'})
  assert.equal('token' in device,false)
  const path = 'modbus/' + device.id
  const config = {...settings, port:slave.port, points:[points[0]], enabled:true, allowWrite:true}
  await api(path, config, 'PUT')
  await api(path + '/read',{})
  const state = () => api('state', undefined,'GET')
  const cmd = {deviceId:device.id,key:'fan',value:true}
  await api('commands', cmd, 'POST',409)
  cmd.modbusRevision = (await state()).modbus[0].revision
  await api('commands', cmd)
  for (let i=0; i<30 && s.pending('MB-1').length; i++) await wait(20)
  const snapshot = await state()
  assert.equal(snapshot.commands[0].status,'success')
  assert.equal(snapshot.devices[0].values.fan,true)
  await api('devices/' + device.id + '/reset', {}, 'POST',400)
  await api('devices/' + device.id, {}, 'DELETE')
  assert.equal((await state()).modbus.length,0)
})

test('服务重启后只恢复采集配置，未核实的旧指令不重放', async t => {
  const {s, save, service, id, slave, state} = await fixture(t)
  await save({enabled:true, allowWrite:true})
  await service.close()
  s.enqueue({deviceId:id, key:'fan', value:true}, 'test')
  const resumed = createModbus(s)
  try {
    assert.equal(resumed.state(true).modbus[0].revision, state().revision)
    resumed.start()
    assert.equal(s.pending('test1').length,0)
    assert.equal(s.state().commands[0].status,'failed')
    for (let i=0; i<40 && !resumed.state(true).modbus[0].online; i++) await wait(50)
    assert.equal(resumed.state(true).modbus[0].online,true)
    assert.equal(slave.unit.areas[1][0],false)
  } finally {
    await resumed.close()
  }
})
