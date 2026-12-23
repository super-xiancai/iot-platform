import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { createApp } from '../server/app.js'
import { openStore } from '../server/store.js'

const payload = Buffer.from([0, 1, 128, 255, 0, 13, 10])
const sha256 = createHash('sha256').update(payload).digest('hex')
const version = '1.0.0+lab'
const model = { name: '联调终端', fields: [{ name: '温度', key: 'temp', type: 'number' }] }
const demo = fileURLToPath(new URL('../examples/ota-demo.js', import.meta.url))

function runDemo(port, serial, token) {
  return promisify(execFile)(process.execPath, [demo], {
    windowsHide: true, timeout: 10000,
    env: { ...process.env, PORT: String(port), IOT_SERIAL: serial, IOT_TOKEN: token }
  })
}

async function fixture(t) {
  const store = openStore(':memory:')
  const server = createApp(store, null).listen(0, '127.0.0.1')
  t.after(async () => {
    await new Promise(resolve => server.close(resolve))
    store.db.close()
  })
  await once(server, 'listening')
  const port = server.address().port
  const base = 'http://127.0.0.1:' + port + '/api'

  function client(token) {
    const headers = token ? { Authorization: 'Bearer ' + token } : {}
    async function request(method, path, body, status = 200) {
      const binary = Buffer.isBuffer(body)
      const res = await fetch(base + path, {
        method, redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: {
          ...headers,
          ...(body !== undefined && { 'Content-Type': binary ? 'application/octet-stream' : 'application/json' })
        },
        body: binary ? body : JSON.stringify(body)
      })
      const cookie = res.headers.get('set-cookie')
      if (cookie) headers.Cookie = cookie.split(';')[0]
      if (res.headers.get('content-type') === 'application/octet-stream') {
        assert.equal(res.status, status)
        assert.match(res.headers.get('cache-control'), /no-store/)
        return Buffer.from(await res.arrayBuffer())
      }
      const result = await res.json()
      assert.equal(res.status, status, method + ' ' + path + ' ' + (result.error || res.status))
      if (status >= 400) assert.equal(typeof result.error, 'string')
      return result
    }
    return {
      get: (path, status) => request('GET', path, undefined, status),
      post: (path, body, status) => request('POST', path, body, status),
      del: (path, status) => request('DELETE', path, {}, status)
    }
  }

  const admin = client()
  await admin.post('/setup', { username: 'ota-admin', password: 'admin-test-only' })
  const { id: productId } = await admin.post('/products', model)
  async function register(serial, product = productId, protocol = 'HTTP') {
    const device = await admin.post('/devices', { name: serial, serial, productId: product, protocol })
    const api = client(device.token)
    const root = '/ingest/' + serial + '/ota'
    return {
      ...device, root,
      task: async () => (await api.get(root + '/task')).job,
      download: (id, status) => api.get(root + '/' + id + '/download', status),
      report: (id, body, status) => api.post(root + '/' + id + '/report', body, status),
      runDemo: () => runDemo(port, serial, device.token)
    }
  }
  const upload = (options = {}) => '/ota/firmware?' +
    new URLSearchParams({ productId, version, name: '样本.bin', sha256, ...options })
  const state = async () => (await admin.get('/state')).ota
  const publish = (firmwareId, deviceIds, status = 200, options = {}) =>
    admin.post('/ota/jobs', { firmwareId, deviceIds, hours: 1, confirmed: true, sha256, ...options }, status)
  return { store, client, admin, state, register, upload, publish }
}

test('OTA 固件校验、只读权限、发布确认及批次原子性', async t => {
  const { admin, client, state, register, upload, publish } = await fixture(t)
  const viewer = client()
  const login = { username: 'ota-viewer', password: 'viewer-test-only' }
  await admin.post('/users', { ...login, role: 'viewer' })
  await viewer.post('/login', login)
  await client().post(upload(), payload, 401)
  await viewer.post(upload(), payload, 403)
  await admin.post(upload({ sha256: '0'.repeat(64) }), payload, 400)
  await admin.post(upload({ name: '../bad.bin' }), payload, 400)
  await admin.post(upload({ version: 'bad version' }), payload, 400)
  await admin.post(upload(), Buffer.alloc(0), 400)
  assert.equal((await state()).used, 0)
  const fw = await admin.post(upload(), payload)
  assert.equal(fw.sha256, sha256)
  await admin.post(upload(), payload, 409)
  assert.equal((await state()).used, payload.length)
  const device = await register('OTA-A')
  const otherProduct = await admin.post('/products', { ...model, name: '另一产品' })
  const other = await register('OTA-B', otherProduct.id)
  const mqtt = await register('OTA-C', undefined, 'MQTT')
  await viewer.post('/ota/jobs', { firmwareId: fw.id, deviceIds: [device.id], confirmed: true, sha256, hours: 1 }, 403)
  await viewer.del('/ota/firmware/' + fw.id, 403)
  for (const options of [{ confirmed: false }, { sha256: '0'.repeat(64) }, { hours: 169 }]) {
    await publish(fw.id, [device.id], 400, options)
  }
  for (const invalid of [device, other, mqtt]) {
    await publish(fw.id, [device.id, invalid.id], 400)
  }
  assert.deepEqual((await state()).jobs, [])
  const { ids: [id] } = await publish(fw.id, [device.id])
  await publish(fw.id, [device.id], 409)
  await admin.del('/ota/firmware/' + fw.id, 409)
  await viewer.post('/ota/jobs/' + id + '/cancel', {}, 403)
  const { ota } = await viewer.get('/state')
  assert.equal(ota.activeCount, 1)
  assert.equal(ota.jobs[0].status, 'pending')
  assert.ok(!('username' in ota.jobs[0]) && !('username' in ota.versions[0]))
  assert.ok(!('payload' in ota.versions[0]))
})

test('OTA 下载与设备隔离、进度、验包、成功回执及历史保留', async t => {
  const { admin, client, state, register, upload, publish } = await fixture(t)
  const fw = await admin.post(upload(), payload)
  const a = await register('OTA-A')
  const b = await register('OTA-B')
  const { ids: [id] } = await publish(fw.id, [a.id])
  const job = await a.task()
  assert.equal(job.id, id)
  assert.equal(job.download, '/api' + a.root + '/' + id + '/download')
  assert.equal(job.bytes, payload.length)
  assert.equal(job.sha256, sha256)
  assert.equal(job.version, version)
  assert.equal(await b.task(), null)
  await admin.get(a.root + '/task', 401)
  await client(b.token).get(a.root + '/task', 401)
  await b.download(id, 404)
  await b.report(id, { status: 'failed' }, 404)

  const verified = { status: 'verified', sha256 }
  const success = { status: 'success', version, sha256 }
  await a.report(id, verified, 409)
  assert.deepEqual(await a.download(id), payload)
  assert.equal((await a.task()).status, 'downloading')
  await a.report(id, { status: 'downloading', progress: 80 })
  await a.report(id, { status: 'downloading', progress: 79 }, 400)
  assert.equal((await a.task()).progress, 80)
  await a.report(id, success, 409)
  await a.report(id, { ...verified, sha256: '0'.repeat(64) }, 400)
  await a.report(id, verified)
  assert.equal((await a.task()).progress, 100)
  await a.report(id, { ...success, version: 'wrong' }, 400)
  await a.report(id, success)
  await a.report(id, success)
  await a.report(id, { status: 'failed' }, 409)
  await a.download(id, 409)
  assert.equal(await a.task(), null)
  await admin.del('/ota/firmware/' + fw.id)
  const ota = await state()
  assert.equal(ota.used, 0)
  assert.equal(ota.activeCount, 0)
  assert.equal(ota.jobs[0].status, 'success')
  assert.equal(ota.jobs[0].firmwareId, null)
  assert.equal(ota.jobs[0].sha256, sha256)
})

test('OTA 批量任务的撤销、超时、失败及同编号重建隔离', async t => {
  const { store, admin, state, register, upload, publish } = await fixture(t)
  const fw = await admin.post(upload(), payload)
  const a = await register('OTA-A')
  const b = await register('OTA-B')
  const c = await register('OTA-C')
  const d = await register('OTA-D')
  const { ids } = await publish(fw.id, [a.id, b.id, c.id, d.id])
  assert.equal((await state()).activeCount, 4)
  await admin.post('/ota/jobs/' + ids[0] + '/cancel', {})
  await a.download(ids[0], 409)
  await a.report(ids[0], { status: 'failed' }, 409)
  // 只修改当前测试的内存库，模拟任务到期。
  store.run('UPDATE ota_jobs SET expiresAt=? WHERE id=?', Date.now() - 1, ids[1])
  assert.equal(await b.task(), null)
  await b.download(ids[1], 409)
  await c.report(ids[2], { status: 'failed', message: '测试失败回执' })
  await admin.del('/devices/' + d.id)
  const replacement = await register('OTA-D')
  assert.equal(await replacement.task(), null)
  await replacement.download(ids[3], 404)
  const ota = await state()
  assert.equal(ota.activeCount, 0)
  assert.deepEqual(ids.map(id => ota.jobs.find(j => j.id === id).status),
    ['cancelled', 'expired', 'failed', 'cancelled'])
})

test('OTA 示例客户端只上报已验包，撤销后可清理文件', async t => {
  const { admin, state, register, upload, publish } = await fixture(t)
  const fw = await admin.post(upload(), payload)
  const device = await register('OTA-DEMO')
  assert.match((await device.runDemo()).stdout, /没有可领取/)
  const { ids: [id] } = await publish(fw.id, [device.id])
  const { stdout } = await device.runDemo()
  assert.ok(stdout.includes(sha256))
  assert.match(stdout, /未安装/)
  assert.match((await device.runDemo()).stdout, /无需重复下载/)
  const ota = await state()
  assert.equal(ota.activeCount, 1)
  assert.equal(ota.jobs[0].status, 'verified')
  assert.equal(ota.jobs[0].progress, 100)
  await admin.del('/ota/firmware/' + fw.id, 409)
  await admin.post('/ota/jobs/' + id + '/cancel', {})
  await admin.del('/ota/firmware/' + fw.id)
  assert.equal((await state()).used, 0)
})

test('OTA 库内字节被改变后拒绝下载，不推进任务', async t => {
  const { store, admin, register, upload, publish } = await fixture(t)
  const fw = await admin.post(upload(), payload)
  const device = await register('OTA-CHECK')
  const { ids: [id] } = await publish(fw.id, [device.id])
  store.run('UPDATE ota_blobs SET payload=? WHERE firmwareId=?', Buffer.alloc(payload.length), fw.id)
  await device.download(id, 409)
  assert.equal((await device.task()).status, 'pending')
})

test('OTA 示例客户端在传输内容与任务摘要不符时退出且不上报', async t => {
  const paths = []
  const job = { id: 1, bytes: payload.length, sha256, status: 'pending', expiresAt: Date.now() + 60000 }
  const server = createServer((req, res) => {
    paths.push(req.url)
    if (req.url.endsWith('/task')) res.end(JSON.stringify({ job }))
    else res.end(Buffer.alloc(payload.length))
  }).listen(0, '127.0.0.1')
  t.after(() => new Promise(resolve => server.close(resolve)))
  await once(server, 'listening')
  await assert.rejects(runDemo(server.address().port, 'OTA-LOCAL', 'local-only'),
    error => error.code === 1 && error.stderr.includes('摘要不匹配'))
  assert.deepEqual(paths, ['/api/ingest/OTA-LOCAL/ota/task', '/api/ingest/OTA-LOCAL/ota/1/download'])
})
