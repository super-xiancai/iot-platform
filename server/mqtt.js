import { isUtf8 } from 'node:buffer'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { Aedes } from 'aedes'

const serialPattern = /^[A-Za-z0-9_-]{1,64}$/
const commandTopic = serial => `iot/${serial}/command`

function readBody(payload) {
  if (payload.length > 16 * 1024 || !isUtf8(payload)) throw new Error('无效 MQTT 正文')
  const body = JSON.parse(payload.toString('utf8'))
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new Error('需要 JSON 对象')
  return body
}

function ingest(serial, packet, report, ack) {
  const body = readBody(packet.payload)
  if (packet.topic === `iot/${serial}/telemetry`) {
    const values = Object.values(body)
    if (!values.length || values.length > 32 ||
        values.some(value => typeof value !== 'boolean' && !Number.isFinite(value))) {
      throw new Error('遥测值无效')
    }
    // 字段标识及其类型由平台依据设备的物模型统一校验。
    report(serial, body)
    return
  }
  if (packet.topic === `iot/${serial}/ack`) {
    const { id, ok, message = '' } = body
    if (!Number.isSafeInteger(id) || id <= 0 || typeof ok !== 'boolean' ||
        typeof message !== 'string' || message.length > 200) throw new Error('回执无效')
    ack(serial, id, ok, message)
    return
  }
  throw new Error('该设备无权向此主题发布')
}

export async function startMqtt({ host = '127.0.0.1', port = 1883, verify, report, ack, pending }) {
  const connections = new Map()
  const active = client => client && !client.closed && !client.conn.destroyed && broker.clients[client.id] === client
  const broker = await Aedes.createBroker({
    connectTimeout: 10_000,
    drainTimeout: 15_000,
    maximumPacketSize: 20 * 1024,
    maxSubscriptions: 1,
    maxTopicLevels: 5,
    maxClientsIdLength: 64,
    preConnect(client, packet, done) {
      if (packet.protocolVersion !== 4 || !packet.clean || packet.will || !serialPattern.test(packet.clientId)) {
        return done(new Error('MQTT 连接参数无效'))
      }
      done(null, true)
    },
    authenticate(client, username, password, done) {
      let valid = false
      if (username === client.id && password?.length && password.length <= 512 && isUtf8(password)) {
        try {
          valid = verify(client.id, password.toString('utf8')) === true
        } catch {
          // 对外统一返回鉴权失败。
        }
      }
      done(null, valid)
    },
    authorizeSubscribe(client, sub, done) {
      const allowed = active(client) && sub.topic === commandTopic(client.id) && sub.qos <= 1
      done(null, allowed ? sub : null)
    },
    authorizeForward(client, packet) {
      return active(client) && packet.topic === commandTopic(client.id) ? packet : null
    },
    authorizePublish(client, packet, done) {
      if (!active(client) || packet.retain || packet.qos > 1) {
        return done(new Error('MQTT 发布参数无效'))
      }
      // 在返回 PUBACK 前同步入库。MQTT 3.1.1 无错误回执，失败时关闭连接。
      try {
        ingest(client.id, packet, report, ack)
      } catch {
        return done(new Error('MQTT 上报被拒绝'))
      }
      done(null)
    }
  })
  broker.on('error', () => console.error('MQTT 服务内部错误'))

  function push(serial, command) {
    const client = broker.clients[serial]
    const topic = commandTopic(serial)
    if (!active(client) || !client.subscriptions[topic]) return
    const { id, key, value, createdAt, expiresAt } = command
    if (!(expiresAt > Date.now())) return
    const payload = Buffer.from(JSON.stringify({ id, key, value, createdAt, expiresAt }))
    broker.publish({ topic, payload, qos: 1, retain: false }, err => {
      if (err) console.error('MQTT 指令投递失败，设备重新订阅后可重试')
    })
  }

  broker.on('subscribe', (subscriptions, client) => {
    if (!active(client) || !subscriptions.some(sub => sub.topic === commandTopic(client.id) && sub.qos <= 1)) return
    try {
      for (const command of pending(client.id)) push(client.id, command)
    } catch {
      client.conn.destroy()
    }
  })

  const server = createServer(socket => {
    connections.set(socket, broker.handle(socket))
    socket.once('close', () => connections.delete(socket))
  })
  server.maxConnections = 512
  const stopBroker = () => new Promise(resolve => broker.close(resolve))
  try {
    server.listen({ host, port })
    await once(server, 'listening')
  } catch (err) {
    await stopBroker()
    throw err
  }

  return {
    port: server.address().port,
    push,
    kick(serial) {
      // 同时断开已鉴权但尚未完成会话注册的连接。
      for (const [socket, client] of connections) {
        if (client.id === serial) socket.destroy()
      }
    },
    async close() {
      const drained = new Promise(resolve => server.close(resolve))
      for (const socket of connections.keys()) socket.destroy()
      await drained
      await stopBroker()
    }
  }
}
