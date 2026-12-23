// 只监听本机。所有写入仅改变内存中的值，退出后重置。
import { createServer } from 'node:net'
import { once } from 'node:events'
import { pathToFileURL } from 'node:url'

export function simulatedUnit() {
  const areas = { 1: [false, true], 2: [true, false], 3: [256, 0xfffe], 4: [53, 0, 0x41cc, 0xcccd] }
  function reply(pdu) {
    const fc = pdu[0]
    const exception = code => Buffer.from([fc | 0x80, code])
    if (pdu.length !== 5) return exception(3)
    const start = pdu.readUInt16BE(1)
    const arg = pdu.readUInt16BE(3)
    if (fc === 5 || fc === 6) {
      const points = fc === 5 ? areas[1] : areas[3]
      if (start >= points.length) return exception(2)
      if (fc === 5 && arg !== 0 && arg !== 0xff00) return exception(3)
      points[start] = fc === 5 ? Boolean(arg) : arg
      return pdu
    }
    if (!areas[fc]) return exception(1)
    if (!arg) return exception(3)
    if (start + arg > areas[fc].length) return exception(2)
    const bytes = fc <= 2 ? Math.ceil(arg / 8) : arg * 2
    const result = Buffer.alloc(bytes + 2)
    result[0] = fc
    result[1] = bytes
    for (let i = 0; i < arg; i++) {
      const value = areas[fc][i + start]
      if (fc <= 2) result[2 + (i >> 3)] |= Number(value) << (i % 8)
      else result.writeUInt16BE(value, 2 + i * 2)
    }
    return result
  }
  return { reply, areas }
}

export async function startSlave({ port = 1502, unit = simulatedUnit() } = {}) {
  const sockets = new Set()
  const server = createServer(socket => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
    socket.on('error', () => socket.destroy())
    socket.setTimeout(15000, () => socket.destroy())
    let pending = Buffer.alloc(0)
    socket.on('data', chunk => {
      pending = Buffer.concat([pending, chunk])
      while (pending.length >= 7) {
        const n = pending.readUInt16BE(4) + 6
        if (n < 8 || n > 260 || pending.readUInt16BE(2) !== 0) return socket.destroy()
        if (pending.length < n) return
        const header = Buffer.from(pending.subarray(0, 7))
        const pdu = pending.subarray(7, n)
        pending = pending.subarray(n)
        if (header[6] !== 1) continue
        const data = unit.reply(pdu)
        if (!data) continue
        header.writeUInt16BE(data.length + 1, 4)
        socket.write(Buffer.concat([header, data]))
      }
    })
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  return {
    unit, port: server.address().port,
    close() {
      for (const socket of sockets) socket.destroy()
      return new Promise(resolve => server.close(resolve))
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const slave = await startSlave({ port: Number(process.env.MODBUS_TEST_PORT || 1502) })
  console.log('本机 Modbus TCP 模拟从站已启动  127.0.0.1:' + slave.port + '  站号 1')
  console.log('03 地址 0 温度 256（倍率 0.1）  04 地址 0 湿度 53  01 地址 0 风机 false')
  console.log('按 Ctrl+C 关闭，所有写操作仅修改模拟值。')
  process.once('SIGINT', () => slave.close())
}

