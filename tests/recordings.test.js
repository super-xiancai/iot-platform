import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {once} from 'node:events'
import {mkdtempSync, readdirSync, rmSync, truncateSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {openStore} from '../server/store.js'
import {createApp} from '../server/app.js'
import {ffmpegPath} from '../server/video-sources.js'

async function fixture(t) {
  // 录像目录由 SQLite 文件所在目录决定。每个用例独占临时目录和本机端口。
  const root = mkdtempSync(join(tmpdir(), 'iot-recordings-'))
  const store = openStore(join(root, 'test.db'))
  const app = createApp(store, null)
  const {recordings, video, modbus} = app.locals.integrations
  const server = app.listen(0, '127.0.0.1')
  t.after(async () => {
    const closed = new Promise(resolve => server.close(resolve))
    server.closeAllConnections()
    await recordings.close()
    video.close()
    await modbus.close()
    await closed
    store.db.close()
    rmSync(root, {recursive: true, force: true, maxRetries: 5})
  })
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port + '/api'
  function client() {
    let cookie
    return async (path, body, status = 200, method = body ? 'POST' : 'GET', headers = {}) => {
      const res = await fetch(base + path, {
        method, body: JSON.stringify(body), signal: AbortSignal.timeout(16000),
        headers: {'Content-Type': 'application/json', ...(cookie ? {Cookie: cookie} : {}), ...headers}
      })
      if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0]
      const isJson = res.headers.get('content-type')?.includes('application/json')
      const result = isJson ? await res.json() : {headers: res.headers, data: Buffer.from(await res.arrayBuffer())}
      assert.equal(res.status, status, method + ' ' + path + ' ' + (result.error || ''))
      return result
    }
  }
  const admin = client(), viewer = client(), guest = client()
  await admin('/setup', {username: 'rec-admin', password: 'test-record-admin'})
  const login = {username: 'rec-viewer', password: 'test-record-viewer'}
  await admin('/users', {...login, role: 'viewer'})
  await viewer('/login', login)
  const camera = {name: '录像联调', location: '本机', type: 'test'}
  const {id: cameraId} = await admin('/cameras', camera)
  return {admin, viewer, guest, cameraId, camera, folder: join(root, 'recordings')}
}

const needsEncoder = {skip: !ffmpegPath() && '需安装支持 VP8 的 FFmpeg'}

test('录像仅允许管理员操作，拒绝未登录访问和错误时长', async t => {
  const {admin, viewer, guest, cameraId} = await fixture(t)
  const task = {cameraId, seconds: 15}
  await guest('/recordings', task, 401)
  await guest('/recordings/1/media', undefined, 401)
  await guest('/recordings/1/media?download=1', undefined, 401)
  await viewer('/recordings', task, 403)
  await viewer('/recordings/1/stop', {}, 403)
  await viewer('/recordings/1', {}, 403, 'DELETE')
  for (const seconds of [4, 900.1, 901, 5.5, '60']) {
    await admin('/recordings', {cameraId, seconds}, 400)
  }
  await admin('/recordings', {...task, revision: 'stale'}, 409)
  assert.deepEqual((await admin('/state')).recordings, [])
})

test('本机测试图录像可提前停止，支持只读回放、分段读取、下载和清理', needsEncoder, async t => {
  const {admin, viewer, guest, camera, cameraId, folder} = await fixture(t)
  const {revision} = (await admin('/state')).cameras.find(c => c.id === cameraId)
  const task = {cameraId, seconds: 60, revision}
  const {id} = await admin('/recordings', task)
  const path = '/recordings/' + id
  const media = path + '/media'
  const channel = '/cameras/' + cameraId
  await admin('/recordings', task, 409)
  await admin(channel, camera, 409, 'PUT')
  await admin(channel, {}, 409, 'DELETE')
  await admin(path, {}, 409, 'DELETE')
  await viewer(path + '/stop', {}, 403)
  await viewer(media, undefined, 409)
  // 同一测试源返回首帧后再采样一段时间，避免把 FFmpeg 启动耗时当作有效画面。
  const frame = await viewer(channel + '/snapshot')
  assert.equal(frame.headers.get('content-type'), 'image/jpeg')
  await sleep(850)
  const stopped = await admin(path + '/stop', {})
  assert.equal(stopped.status, 'ready', stopped.message)
  await admin(path + '/stop', {}, 409)

  const state = await viewer('/state')
  const [row] = state.recordings
  assert.equal(row.id, id)
  assert.equal(row.status, 'ready')
  assert.equal(row.cameraName, camera.name)
  assert.equal(row.source, 'test')
  assert.equal(row.location, camera.location)
  assert.ok(row.endedAt > row.startedAt && row.frames >= 2)
  assert.equal('fileKey' in row, false)
  assert.equal(state.recordingStorage.used, row.bytes)
  const files = readdirSync(folder)
  assert.equal(files.length, 1)
  assert.match(files[0], /\.webm$/)
  await guest(media, undefined, 401)
  await guest(media + '?download=1', undefined, 401)
  const playback = await viewer(media)
  assert.equal(playback.headers.get('content-type'), 'video/webm')
  assert.match(playback.headers.get('content-disposition'), /^inline;/)
  assert.match(playback.headers.get('cache-control'), /no-store/)
  assert.equal(playback.headers.get('accept-ranges'), 'bytes')
  assert.equal(playback.data.length, row.bytes)
  assert.equal(playback.data.subarray(0, 4).toString('hex'), '1a45dfa3')
  // 真实解码回放接口给出的 WebM，排除只有容器头、没有可播放画面的文件。
  const decoded = execFileSync(ffmpegPath(), [
    '-loglevel', 'error', '-xerror', '-i', 'pipe:0', '-frames:v', '1',
    '-vf', 'scale=16:16', '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1'
  ], {input: playback.data, windowsHide: true, timeout: 10000})
  assert.equal(decoded.length, 16 * 16)
  assert.ok(new Set(decoded).size > 1)
  const part = await viewer(media, undefined, 206, 'GET', {Range: 'bytes=32-95'})
  assert.equal(part.headers.get('content-range'), 'bytes 32-95/' + row.bytes)
  assert.equal(part.headers.get('content-length'), '64')
  assert.deepEqual(part.data, playback.data.subarray(32, 96))
  await viewer(media, undefined, 416, 'GET', {Range: 'bytes=' + row.bytes + '-'})
  const download = await viewer(media + '?download=1')
  assert.match(download.headers.get('content-disposition'), /^attachment;.*\.webm"/)
  assert.deepEqual(download.data, playback.data)
  await viewer(path, {}, 403, 'DELETE')
  await admin(path, {}, 200, 'DELETE')
  assert.deepEqual(readdirSync(folder), [])
  await viewer(media, undefined, 404)
  assert.equal((await admin('/state')).recordingStorage.used, 0)
})

test('本机测试图达到设定时长后自动保存，文件不完整时拒绝返回', needsEncoder, async t => {
  const {admin, viewer, cameraId, folder} = await fixture(t)
  const {id} = await admin('/recordings', {cameraId, seconds: 5})
  let row
  const deadline = Date.now() + 25000
  do {
    await sleep(250)
    row = (await viewer('/state')).recordings.find(item => item.id === id)
  } while (['recording', 'finalizing'].includes(row.status) && Date.now() < deadline)
  assert.equal(row.status, 'ready', row.message)
  assert.ok(row.endedAt - row.startedAt >= 4900)
  const media = '/recordings/' + id + '/media'
  const clip = await admin(media)
  assert.equal(clip.data.length, row.bytes)
  truncateSync(join(folder, readdirSync(folder)[0]), 1)
  await viewer(media, undefined, 410)
  await admin(media + '?download=1', undefined, 410)
})
