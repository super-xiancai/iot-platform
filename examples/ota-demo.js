// 仅在本机测试设备上联调。流式计算摘要，不保存、解包、安装或执行文件。
import { createHash } from 'node:crypto'

const serial = process.env.IOT_SERIAL
const token = process.env.IOT_TOKEN
const port = Number(process.env.PORT || 8787)
if (!/^[A-Za-z0-9_-]{1,64}$/.test(serial || '') || !token ||
    !Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('请按 docs/OTA.md 设置 IOT_SERIAL、IOT_TOKEN 和可选的 PORT。')
  process.exit(1)
}

const root = '/api/ingest/' + serial + '/ota'
async function request(path, body) {
  const response = await fetch('http://127.0.0.1:' + port + root + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: 'Bearer ' + token,
      ...(body && { 'Content-Type': 'application/json' })
    },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(30000)
  })
  if (!response.ok) throw Error('请求失败 ' + path + ' HTTP ' + response.status)
  return response
}

async function verify() {
  const { job } = await (await request('/task')).json()
  if (job === null) return console.log('没有可领取的任务。')
  if (!Number.isSafeInteger(job.id) || job.id < 1 ||
      !Number.isInteger(job.bytes) || job.bytes < 1 || job.bytes > 16 * 1024 * 1024 ||
      !/^[0-9a-f]{64}$/.test(job.sha256) || !Number.isSafeInteger(job.expiresAt) ||
      !['pending', 'downloading', 'verified'].includes(job.status)) {
    throw Error('任务信息无效。')
  }
  if (job.status === 'verified') return console.log('任务已验包，无需重复下载。')
  if (job.expiresAt <= Date.now()) throw Error('任务已过期。')

  const path = '/' + job.id
  const response = await request(path + '/download')
  const hash = createHash('sha256')
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.byteLength
    if (bytes > job.bytes) throw Error('下载内容超过预期长度。')
    hash.update(chunk)
  }
  const sha256 = hash.digest('hex')
  if (bytes !== job.bytes || sha256 !== job.sha256) throw Error('文件长度或摘要不匹配。')
  if (job.expiresAt <= Date.now()) throw Error('任务已过期。')
  const receipt = await request(path + '/report', {
    status: 'verified', sha256, message: '本机模拟客户端仅核对长度和 SHA-256，未安装。'
  })
  if ((await receipt.json()).ok !== true) throw Error('服务器没有确认回执。')
  console.log('任务 #' + job.id + ' 已验包，未安装。SHA-256 ' + sha256)
}

verify().catch(error => {
  console.error('验包未完成，请查看平台任务状态。', error.message)
  process.exitCode = 1
})
