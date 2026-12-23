import { Socket } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { check } from './store.js'

export function crc16(bytes) {
  let crc = 0xffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1
  }
  return crc
}

function expect(ok, message) {
  if (!ok) throw new Error(message)
}

function frame(config, id, pdu) {
  if (config.mode === 'tcp') {
    const header = Buffer.alloc(7)
    header.writeUInt16BE(id)
    header.writeUInt16BE(pdu.length + 1, 4)
    header[6] = config.unitId
    return Buffer.concat([header, pdu])
  }
  const result = Buffer.concat([Buffer.from([config.unitId]), pdu, Buffer.alloc(2)])
  result.writeUInt16LE(crc16(result.subarray(0, -2)), result.length - 2)
  return result
}

const exceptions = { 1: '功能码不支持', 2: '地址越界', 3: '数据值无效', 4: '从站故障', 5: '从站已受理，尚未完成', 6: '从站忙', 10: '网关路径不可用', 11: '网关目标无响应' }

// 按协议长度拼接分片。一次只允许一条未完成请求，不接受多余字节或其他站号的回复。
function unpack(config, id, fc, data) {
  let pdu
  if (config.mode === 'tcp') {
    if (data.length < 7) return
    expect(data.readUInt16BE() === id && data.readUInt16BE(2) === 0, 'TCP 事务号或协议号不符')
    const length = data.readUInt16BE(4) + 6
    expect(length >= 9 && length <= 260 && data.length <= length, 'TCP 帧长度异常')
    expect(data[6] === config.unitId, '返回的站号不符')
    if (data.length < length) return
    pdu = data.subarray(7)
  } else {
    if (data.length < 3) return
    expect(data[0] === config.unitId, '返回的站号不符')
    const length = data[1] & 0x80 ? 5 : fc <= 4 ? data[2] + 5 : 8
    expect(length <= 256 && data.length <= length, 'RTU 帧长度异常')
    if (data.length < length) return
    expect(data.readUInt16LE(length - 2) === crc16(data.subarray(0, -2)), 'RTU 校验码错误')
    pdu = data.subarray(1, -2)
  }
  if (pdu[0] === (fc | 0x80) && pdu.length === 2) {
    throw new Error('从站异常 ' + pdu[1] + '：' + (exceptions[pdu[1]] || '请查设备手册'))
  }
  expect(pdu[0] === fc, '响应功能码不符')
  return pdu
}

// 同一采集周期共用一个连接。串口在各站之间轮流使用，打开后和帧间留足静默时间。
export async function withBus(config, signal, task, Port) {
  const tcp = config.mode === 'tcp'
  if (!tcp && !Port) Port = (await import('serialport')).SerialPort
  signal.throwIfAborted()
  const stream = tcp ? new Socket() : new Port({
    path: config.serialPort, baudRate: config.baudRate, dataBits: 8, parity: config.parity,
    stopBits: config.stopBits, autoOpen: false
  })
  const gap = tcp ? 0 : Math.max(2, Math.ceil(42000 / config.baudRate))
  let fail, failure, receiver, transaction = 0
  function stop(error) {
    failure ??= error
    fail?.(failure)
  }
  const abort = () => stop(new Error('采集已取消'))
  signal.addEventListener('abort', abort, { once: true })
  stream.on('error', err => {
    const reason = ({ ECONNREFUSED: '连接被拒绝', ECONNRESET: '连接重置', ETIMEDOUT: '连接超时', ENETUNREACH: '目标网络不可达', EHOSTUNREACH: '目标主机不可达' })[err.code]
    stop(new Error(reason || (tcp ? 'TCP 连接异常' : '串口异常，请检查端口及占用情况')))
  })
  stream.on('close', () => stop(new Error('连接已关闭')))
  stream.on('data', chunk => {
    if (!receiver) return stop(new Error('收到非预期响应'))
    receiver(chunk)
  })
  async function wait(start) {
    if (failure) throw failure
    const timer = setTimeout(() => stop(new Error('连接或响应超时')), config.timeout)
    try {
      return await new Promise((resolve, reject) => {
        fail = reject
        start(resolve)
      })
    } finally {
      clearTimeout(timer)
      fail = undefined
      receiver = undefined
    }
  }
  async function request(pdu) {
    if (gap) await delay(gap, undefined, { signal })
    signal.throwIfAborted()
    const id = ++transaction
    return wait(resolve => {
      let data = Buffer.alloc(0)
      receiver = chunk => {
        try {
          expect(data.length + chunk.length <= 260, '响应超过协议长度')
          data = Buffer.concat([data, chunk])
          const result = unpack(config, id, pdu[0], data)
          if (result) resolve(result)
        } catch (err) { stop(err) }
      }
      stream.write(frame(config, id, pdu))
    })
  }
  try {
    await wait(resolve => {
      if (tcp) stream.setNoDelay(true).connect(config.port, config.host, resolve)
      else stream.open(err => {
        if (err) return stop(new Error('无法打开串口，请检查端口及占用情况'))
        if (failure) { stream.close(() => {}); return }
        resolve()
      })
    })
    return await task(request)
  } finally {
    signal.removeEventListener('abort', abort)
    if (tcp) stream.destroy()
    else if (stream.isOpen) await new Promise(resolve => stream.close(() => resolve()))
  }
}

const lengths = { bool: 1, int16: 1, uint16: 1, int32: 2, uint32: 2, float32: 2 }
export const width = point => lengths[point.type]
const decoders = { int16: 'readInt16BE', uint16: 'readUInt16BE', int32: 'readInt32BE', uint32: 'readUInt32BE', float32: 'readFloatBE' }
function reorder(bytes, order) {
  return Buffer.from(Array.from(order, letter => bytes[letter.charCodeAt(0) - 65]))
}
function decode(point, bytes) {
  const ordered = reorder(bytes, point.order)
  const raw = ordered[decoders[point.type]]()
  const scaled = raw * point.scale + point.offset
  expect(Number.isFinite(scaled), '点位 ' + point.key + ' 返回非有限数值')
  return Number(scaled.toPrecision(15))
}
function pdu(fc, address, countOrValue) {
  const data = Buffer.alloc(5)
  data[0] = fc
  data.writeUInt16BE(address, 1)
  data.writeUInt16BE(countOrValue, 3)
  return data
}

// 只合并相邻且同功能码的点；不读取未配置地址。
function blocks(points) {
  const groups = []
  for (const point of [...points].sort((a,b) => a.fc - b.fc || a.address - b.address)) {
    const prev = groups.at(-1)
    if (prev && prev.fc === point.fc && prev.address + prev.count === point.address) {
      prev.count += width(point)
      prev.points.push(point)
    } else groups.push({ fc: point.fc, address: point.address, count: width(point), points: [point] })
  }
  return groups
}

export async function readPoints(request, points) {
  const values = {}
  for (const group of blocks(points)) {
    const { fc, address, count } = group
    const response = await request(pdu(fc, address, count))
    const n = fc <= 2 ? Math.ceil(count / 8) : count * 2
    expect(response[1] === n && response.length === n + 2, '读取结果长度不符')
    const body = response.subarray(2)
    for (const point of group.points) {
      const i = point.address - address
      values[point.key] = fc <= 2
        ? Boolean(body[i >> 3] & (1 << (i % 8)))
        : decode(point, body.subarray(i * 2, (i + width(point)) * 2))
    }
  }
  return values
}

export function writeFrame(point, value) {
  check(point.writable === true, '未授权写入该点位')
  if (point.fc === 1) {
    check(typeof value === 'boolean', '线圈值必须是布尔值')
    return pdu(5, point.address, value ? 0xff00 : 0)
  }
  check(point.fc === 3 && width(point) === 1 && Number.isFinite(value), '仅支持写单个 16 位保持寄存器')
  const raw = (value - point.offset) / point.scale
  const integer = Math.round(raw)
  const signed = point.type === 'int16'
  check(Math.abs(raw - integer) <= 1e-8 && integer >= (signed ? -32768 : 0) && integer <= (signed ? 32767 : 65535),
    '指令值经缩放后超出寄存器范围或不是整数')
  const bytes = Buffer.alloc(2)
  bytes.writeUInt16BE(integer & 0xffff)
  const result = reorder(bytes, point.order)
  check(decode(point, result) === Number(value.toPrecision(15)), '缩放精度不足，无法写入该值')
  return pdu(6, point.address, result.readUInt16BE())
}


