import { isIPv4 } from 'node:net'
import { randomUUID } from 'node:crypto'
import { check } from './store.js'
import { withBus, readPoints, writeFrame, width } from './modbus-wire.js'

const between = (n, lo, hi) => Number.isInteger(n) && lo <= n && n <= hi
const portPattern = /^COM[1-9]\d{0,2}$/
const busName = c => c.mode === 'rtu' ? c.serialPort : c.host + ':' + c.port

function normalize(input, deviceId, fields) {
  const { mode, unitId, interval, timeout, enabled = false, allowWrite = false, points } = input
  check(mode === 'tcp' || mode === 'rtu', '请选择 TCP 或串口 RTU')
  check(between(unitId, 1, 247), '从站地址应为 1 至 247，禁止广播')
  check(between(interval, 1, 86400) && between(timeout, 200, 10000), '请检查采集周期及超时时间')
  check(typeof enabled === 'boolean' && typeof allowWrite === 'boolean' && (!allowWrite || enabled),
    '写入许可只可在开启自动采集时启用')
  const config = { deviceId, revision: randomUUID(), mode, unitId, interval, timeout, enabled, allowWrite }
  if (mode === 'tcp') {
    const { host, port } = input
    check(typeof host === 'string' && isIPv4(host) && /^(127\.0\.0\.1$|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host),
      '请填写本机 127.0.0.1 或公司内网 IPv4 地址')
    check(between(port, 1, 65535), 'TCP 端口范围为 1 至 65535')
    Object.assign(config, { host, port })
  } else {
    const { baudRate, parity, stopBits } = input
    const serialPort = typeof input.serialPort === 'string' ? input.serialPort.toUpperCase() : ''
    check(portPattern.test(serialPort), '串口名称应为 COM1 至 COM999')
    check([1200,2400,4800,9600,19200,38400,57600,115200].includes(baudRate), '波特率不支持')
    check(['none','odd','even'].includes(parity) && [1,2].includes(stopBits), '请检查串口校验和停止位')
    Object.assign(config, { serialPort, baudRate, parity, stopBits })
  }

  check(Array.isArray(points) && between(points.length, 1, 32), '请设置 1 至 32 个点位')
  const keys = new Set()
  const addresses = new Set()
  config.points = points.map(p => {
    check(p && typeof p === 'object', '点位格式错误')
    const { key, fc, type, address, writable = false } = p
    const field = fields.find(f => f.key === key)
    check(field && !keys.has(key), '点位属性不存在或重复')
    keys.add(key)
    check(between(fc, 1, 4), '读取功能码只支持 01 至 04')
    const bit = fc <= 2
    check(bit ? field.type === 'boolean' && type === 'bool'
      : field.type === 'number' && ['int16','uint16','float32','int32','uint32'].includes(type),
      '点位 ' + key + ' 的功能码、数据类型与物模型不匹配')
    const size = width(p)
    check(between(address, 0, 65536 - size), '点位 ' + key + ' 的地址越界')
    for (let index = address; index < address + size; index++) {
      const slot = fc + ':' + index
      check(!addresses.has(slot), '同一功能码下的点位地址不可重叠')
      addresses.add(slot)
    }
    check(typeof writable === 'boolean' && (!writable || (field.writable && (fc === 1 || (fc === 3 && size === 1)))),
      '只有物模型授权的线圈或 16 位保持寄存器可写')
    const order = bit ? 'AB' : p.order
    const scale = bit ? 1 : p.scale ?? 1
    const offset = bit ? 0 : p.offset ?? 0
    check((size === 1 ? ['AB','BA'] : ['ABCD','BADC','CDAB','DCBA']).includes(order), '字节序与点位宽度不匹配')
    check(Number.isFinite(scale) && scale !== 0 && Number.isFinite(offset), '倍率必须为非零数值，偏移量必须为数值')
    return { key, fc, address, type, order, scale, offset, writable }
  })
  return config
}

function entry(config) {
  return { config, due: Date.now(), status: 'idle', lastAttempt: null, lastSuccess: null, error: '' }
}

export function createModbus(s, { Port } = {}) {
  s.db.exec(`CREATE TABLE IF NOT EXISTS modbus(
    deviceId INTEGER PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
    config TEXT NOT NULL
  )`)
  const records = new Map(s.all('SELECT * FROM modbus').map(row => [row.deviceId, entry(JSON.parse(row.config))]))
  const jobs = new Map()
  let timer, closed = false
  const fieldsOf = device => JSON.parse(s.find('products', device.productId).fields)
  function deviceFor(id) {
    const device = s.find('devices', id)
    check(!device.demo && device.protocol === 'Modbus', '请先注册使用 Modbus 协议的设备')
    return device
  }

  function remove(id) {
    id = Number(id)
    const record = records.get(id)
    if (!record) return
    check(record.status !== 'writing', '指令执行中，请稍后再操作', 409)
    record.controller?.abort()
    s.run('DELETE FROM modbus WHERE deviceId=?', id)
    records.delete(id)
  }
  function configure(device, body) {
    const current = records.get(device.id)
    check(body && typeof body === 'object' && !Array.isArray(body), '请提交配置对象')
    check((current?.config.revision ?? null) === (body.revision ?? null), '采集配置已变化，请刷新后重新编辑', 409)
    check(current?.status !== 'writing', '指令执行中，请稍后再修改', 409)
    const config = normalize(body, device.id, fieldsOf(device))
    s.run('INSERT OR REPLACE INTO modbus(deviceId,config) VALUES(?,?)', device.id, JSON.stringify(config))
    current?.controller?.abort()
    records.set(device.id, entry(config))
  }
  function online(r) {
    return Boolean(r.lastSuccess && r.status !== 'error' && Date.now() - r.lastSuccess <= s.setting('timeout') * 1000)
  }
  function writablePoints(device, r) {
    if (!r.config.enabled || !r.config.allowWrite || !online(r)) return []
    const keys = new Set(fieldsOf(device).filter(f => f.writable).map(f => f.key))
    return r.config.points.filter(p => p.writable && keys.has(p.key))
  }
  function state(isAdmin) {
    const modbus = []
    for (const [id, r] of records) {
      const device = s.get('SELECT * FROM devices WHERE id=?', id)
      if (!device) continue
      const config = { ...r.config }
      if (!isAdmin) {
        delete config.host
        delete config.port
        delete config.serialPort
      }
      modbus.push({ ...config, status: r.status, lastAttempt: r.lastAttempt, lastSuccess: r.lastSuccess,
        error: r.error, online: online(r), writableKeys: writablePoints(device, r).map(p => p.key) })
    }
    return { modbus }
  }

  function available(r) {
    check(!closed, '采集服务已停止', 503)
    check(r, '请先保存 Modbus 配置', 409)
    check(!jobs.has(busName(r.config)), '该通道正在通讯，请稍后再试', 409)
  }
  function checkCommand(device, key, value, revision) {
    const r = records.get(device.id)
    available(r)
    check(revision === r.config.revision, 'Modbus 配置已变化，请重新核对指令', 409)
    check(r.config.enabled && r.config.allowWrite && online(r), '写入未启用或设备通讯异常，请先采集并确认状态', 409)
    const point = writablePoints(device, r).find(p => p.key === key)
    check(point, '该点位未获写入许可', 403)
    writeFrame(point, value)
    return point
  }

  // 所有写操作直接执行，无重试队列。先在同一连接读取目标，再发一次写请求并回读核验。
  function run(device, r, cmd, point) {
    available(r)
    const config = r.config
    const bus = busName(config)
    const controller = new AbortController()
    const { signal } = controller
    r.controller = controller
    r.lastAttempt = Date.now()
    r.status = cmd ? 'writing' : 'reading'
    r.error = ''
    let attempted = false
    const deadline = setTimeout(() => controller.abort(), 60000)
    function active() {
      check(!closed && !signal.aborted && r === records.get(device.id), '采集已取消或超过单轮时限', 409)
    }
    const job = withBus(config, signal, async request => {
      active()
      if (cmd) {
        await readPoints(request, [point])
        active()
        check(cmd.expiresAt > Date.now() && writablePoints(device, r).includes(point), '设备离线、指令过期或写入许可已失效')
        const pdu = writeFrame(point, cmd.value)
        attempted = true
        const response = await request(pdu)
        check(response.equals(pdu), '从站写入应答不匹配')
      }
      const values = await readPoints(request, cmd ? [point] : config.points)
      active()
      s.report(device.serial, values)
      if (cmd) {
        const expected = typeof cmd.value === 'number' ? Number(cmd.value.toPrecision(15)) : cmd.value
        check(values[cmd.key] === expected, '回读值与指令不一致')
        s.ack(device.serial, cmd.id, true, 'Modbus 已回读核对')
      }
      r.status = 'ok'
      r.lastSuccess = Date.now()
      return { values }
    }, Port).catch(err => {
      r.status = 'error'
      r.error = signal.aborted ? '采集已取消或超过单轮时限'
        : (err.status || err.constructor === Error) ? String(err.message).slice(0, 120) : '设备通讯异常'
      if (cmd) {
        const prefix = attempted ? '执行结果未确认，请核实现场，勿直接重发。' : '未发送写操作。'
        s.ack(device.serial, cmd.id, false, prefix + r.error)
      }
      throw Object.assign(new Error(r.error), { status: 502 })
    }).finally(() => {
      clearTimeout(deadline)
      jobs.delete(bus)
      r.controller = null
      r.due = Date.now() + config.interval * 1000
    })
    jobs.set(bus, job)
    return job
  }

  function send(device, cmd) {
    const r = records.get(device.id)
    try {
      const point = checkCommand(device, cmd.key, cmd.value, r?.config.revision)
      return run(device, r, cmd, point).catch(() => {})
    } catch (error) {
      s.ack(device.serial, cmd.id, false, '未发送写操作。' + error.message)
    }
  }

  function poll() {
    const now = Date.now()
    const due = [...records.values()].filter(r => r.config.enabled && r.due <= now)
    for (const r of due.sort((a,b) => a.due - b.due)) {
      if (closed || jobs.size >= 12) return
      if (jobs.has(busName(r.config))) continue
      const d = s.get("SELECT * FROM devices WHERE id=? AND protocol='Modbus' AND demo=0", r.config.deviceId)
      if (!d) continue
      run(d, r).catch(() => {}) // 最近错误保存在 r.error，下一轮重试读取。
    }
  }

  function start() {
    if (timer || closed) return
    s.run(`UPDATE commands SET status='failed',finishedAt=?,message='上次服务中断，结果未知，请核实现场，未重发'
      WHERE status='pending' AND deviceId IN (SELECT id FROM devices WHERE protocol='Modbus')`, Date.now())
    timer = setInterval(poll, 200)
  }
  async function close() {
    closed = true
    clearInterval(timer)
    for (const r of records.values()) r.controller?.abort()
    await Promise.allSettled([...jobs.values()])
  }

  function mount(api) {
    api.use('/modbus', (req, res, next) => {
      check(req.user?.role === 'admin', '需要管理员权限', 403)
      next()
    })
    api.get('/modbus/ports', async (req, res) => {
      try {
        const Serial = Port ?? (await import('serialport')).SerialPort
        const ports = (await Serial.list()).map(p => p.path.toUpperCase()).filter(p => portPattern.test(p))
        res.json({ ports })
      } catch { check(false, '读取串口列表失败，请检查串口驱动和依赖', 503) }
    })
    api.put('/modbus/:id', (req, res) => {
      const device = deviceFor(req.params.id)
      configure(device, req.body)
      req.log('保存 Modbus 配置', device.serial + (req.body.allowWrite ? ' · 允许写入' : ' · 只读'))
      res.json({ ok: true })
    })
    api.delete('/modbus/:id', (req, res) => {
      const device = deviceFor(req.params.id)
      const current = records.get(device.id)
      check(current && req.body?.revision === current.config.revision, '采集配置已变化，请刷新后重试', 409)
      remove(device.id)
      req.log('清除 Modbus 配置', device.serial)
      res.json({ ok: true })
    })
    api.post('/modbus/:id/read', async (req, res) => {
      const device = deviceFor(req.params.id)
      req.log('手动读取 Modbus', device.serial)
      const result = await run(device, records.get(device.id))
      res.json(result)
    })
  }
  return { mount, state, start, close, checkCommand, send, remove }
}


