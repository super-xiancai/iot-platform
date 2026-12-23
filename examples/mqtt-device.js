// 本机联调工具。仅改变内存中的模拟风机状态，不连接实际执行器。
import mqtt from 'mqtt'

const serial = process.env.IOT_SERIAL
const password = process.env.IOT_TOKEN
const port = Number(process.env.MQTT_PORT || 1883)
if (!/^[A-Za-z0-9_-]{1,64}$/.test(serial || '') || !password ||
    !Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('请按 docs/MQTT.md 设置 IOT_SERIAL、IOT_TOKEN 和可选的 MQTT_PORT。')
  process.exit(1)
}

const client = mqtt.connect(`mqtt://127.0.0.1:${port}`, {
  protocolVersion: 4, clientId: serial, username: serial, password,
  clean: true, keepalive: 30, connectTimeout: 5000, reconnectPeriod: 0
})
const prefix = `iot/${serial}/`
let fan = false
let timer
let stopping = false
let lastId = 0

function publish(suffix, values) {
  if (!client.connected || stopping) return
  client.publish(prefix + suffix, JSON.stringify(values), { qos: 1, retain: false }, err => {
    if (!err) console.log(new Date().toLocaleTimeString(), suffix, values)
  })
}

function sample() {
  const phase = Date.now() / 30000
  const temperature = Math.round((26 + 3 * Math.sin(phase) - (fan ? 3 : 0)) * 10) / 10
  const humidity = Math.round(53 + 6 * Math.cos(phase))
  publish('telemetry', { temperature, humidity, fan })
}

client.on('connect', () => {
  client.subscribe(prefix + 'command', { qos: 1 }, err => {
    if (err) {
      console.error('订阅指令失败，请检查设备协议。')
      client.end(true)
      return
    }
    console.log(`模拟设备 ${serial} 已连接，每 10 秒上报一次。按 Ctrl+C 停止。`)
    sample()
    timer = setInterval(sample, 10000)
  })
})

client.on('message', (topic, payload) => {
  if (topic !== prefix + 'command') return
  let cmd
  try { cmd = JSON.parse(payload.toString('utf8')) } catch { return }
  if (!Number.isSafeInteger(cmd?.id) || cmd.id <= lastId || !(cmd.expiresAt > Date.now())) return
  lastId = cmd.id
  if (cmd.key !== 'fan' || typeof cmd.value !== 'boolean') {
    publish('ack', { id: cmd.id, ok: false, message: '示例仅支持布尔属性 fan' })
    return
  }
  fan = cmd.value
  sample()
  publish('ack', { id: cmd.id, ok: true, message: fan ? '模拟风机已开启' : '模拟风机已关闭' })
})

client.on('error', err => console.error('MQTT 错误', err.message))
client.on('close', () => {
  clearInterval(timer)
  if (!stopping) {
    console.error('连接已断开，请检查平台状态、端口、设备密钥和物模型后重新运行。')
    process.exitCode = 1
  }
})
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    stopping = true
    clearInterval(timer)
    client.end(true)
  })
}
