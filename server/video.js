import {randomBytes,createCipheriv,createDecipheriv} from 'node:crypto'
import {readFileSync,writeFileSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {check,str} from './store.js'
import {ffmpegCamera,ffmpegPath,httpCamera,parseCameraUrl} from './video-sources.js'

function keyStore(db) {
  const location = db.location()
  let key
  function load(create) {
    if (key) return key
    if (!location) return key = randomBytes(32)
    const path = join(dirname(location),'video.key')
    try {
      key = readFileSync(path)
    } catch (err) {
      if (!create || err.code !== 'ENOENT') throw Error()
      const bytes = randomBytes(32)
      writeFileSync(path,bytes,{flag:'wx',mode:0o600})
      key = bytes
    }
    if (key.length !== 32) throw Error()
    return key
  }
  return {
    seal(type,text) {
      try {
        const iv = randomBytes(12)
        const cipher = createCipheriv('aes-256-gcm',load(true),iv)
        cipher.setAAD(Buffer.from(type))
        const data = Buffer.concat([cipher.update(text,'utf8'),cipher.final()])
        return Buffer.concat([iv,cipher.getAuthTag(),data]).toString('base64')
      } catch { check(false,'无法写入摄像头配置，请检查视频密钥文件',503) }
    },
    open(type,blob) {
      try {
        const data = Buffer.from(blob,'base64')
        const decipher = createDecipheriv('aes-256-gcm',load(false),data.subarray(0,12))
        decipher.setAuthTag(data.subarray(12,28))
        decipher.setAAD(Buffer.from(type))
        return Buffer.concat([decipher.update(data.subarray(28)),decipher.final()]).toString('utf8')
      } catch { check(false,'无法解密摄像头地址，请恢复视频密钥文件或重新配置地址',503) }
    }
  }
}

const boundary = 'lf-frame-' + randomBytes(12).toString('hex')
const tail = Buffer.from('\r\n')
const types = ['rtsp','snapshot','mjpeg','test']

export function createVideo(s) {
  s.db.exec('CREATE TABLE IF NOT EXISTS cameras (' +
    'id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, location TEXT NOT NULL, type TEXT NOT NULL,' +
    'deviceId INTEGER REFERENCES devices ON DELETE SET NULL, endpoint TEXT NOT NULL)')
  const vault = keyStore(s.db)
  const channels = new Map(), recent = new Map(), revisions = new Map()
  const bin = ffmpegPath()
  let closed = false
  function state() {
    const cameras = s.all('SELECT id,name,location,type,deviceId FROM cameras ORDER BY id DESC').map(row => {
      const ch = channels.get(row.id)
      const meta = recent.get(row.id)
      return {...row, revision:revisions.get(row.id) || 0, status:ch ? (ch.last ? 'live' : 'connecting') : meta?.error ? 'error' : 'idle',
        error:meta?.error || '',lastFrameAt:meta?.lastFrameAt ?? null,viewers:ch ? [...ch.clients].filter(client=>!client.recording).length : 0}
    })
    return {cameras,videoAvailable:!!bin}
  }

  function disconnect(ch,client,status=503,message='视频流已结束') {
    if (!ch.clients.delete(client)) return
    const {res} = client
    if (client.recording) {
      if (ch.stopped) client.onEnd(message)
    } else if (!res.destroyed && !res.writableEnded) {
      if (!res.headersSent) res.status(status).json({error:message})
      else res.end('--' + boundary + '--\r\n')
    }
    if (!ch.clients.size && !ch.stopped) ch.release = setTimeout(()=>stop(ch),3000)
  }
  function stop(ch,error='') {
    if (!ch || ch.stopped) return
    ch.stopped = true
    clearTimeout(ch.release)
    clearInterval(ch.timer)
    ch.destroy?.()
    channels.delete(ch.id)
    for (const client of ch.clients) disconnect(ch,client,502,error || '视频流已结束')
    if (error) {
      ch.meta.error = error
      ch.meta.retryAt = Date.now()+2500
    }
  }
  function authorized(client) {
    return !!s.get('SELECT 1 FROM sessions WHERE token=? AND expires>?',client.token,Date.now())
  }
  function deliver(ch,client) {
    if (client.recording) return client.onFrame(ch.last)
    const {res,snapshot} = client
    if (!ch.last || !ch.clients.has(client) || res.destroyed || res.writableEnded) return
    if (!res.headersSent && !authorized(client)) return disconnect(ch,client,401,'请重新登录')
    if (snapshot) {
      res.set({'Content-Type':'image/jpeg','Content-Disposition':'attachment; filename="camera-' + ch.id + '-' + ch.meta.lastFrameAt + '.jpg"'})
      res.end(ch.last)
      return disconnect(ch,client)
    }
    if (res.writableNeedDrain) return // 慢客户端跳帧，不排队积压。
    if (!res.headersSent) res.set({'Content-Type':'multipart/x-mixed-replace; boundary='+boundary,'X-Accel-Buffering':'no'})
    res.cork()
    res.write('--'+boundary+'\r\nContent-Type: image/jpeg\r\nContent-Length: '+ch.last.length+'\r\n\r\n')
    res.write(ch.last)
    res.write(tail)
    res.uncork()
  }
  // 服务端录制与浏览器共用同一个上游和解码进程。
  function capture(row,onFrame,onEnd) {
    const client = {recording:true,onFrame,onEnd}
    const channel = subscribe(row,client)
    return () => disconnect(channel,client)
  }
  function ensureIdle(id) {
    check(![...(channels.get(id)?.clients || [])].some(c=>c.recording),'此摄像头正在录像，请先停止录像',409)
  }
  function subscribe(row,client) {
    check(!closed,'服务停止中',503)
    let ch = channels.get(row.id)
    const create = !ch
    if (!ch) {
      // 切换九宫格时，优先释放无人观看的旧视频源。
      if (channels.size >= 9) {
        const idle = [...channels.values()].filter(v=>!v.clients.size)
          .sort((a,b)=>(a.meta.lastFrameAt ?? a.started)-(b.meta.lastFrameAt ?? b.started))
        if (idle.length) stop(idle[0])
      }
      check(channels.size < 9,'同时播放最多 9 个通道，请先关闭其他画面',429)
      const meta = recent.get(row.id) || {}
      check(!meta.retryAt || meta.retryAt <= Date.now(),meta.error || '请稍后重试',503)
      const external = row.type !== 'test'
      const convert = ['rtsp','test'].includes(row.type)
      check(!convert || bin,'FFmpeg 不可用，请检查安装',503)
      const url = external ? parseCameraUrl(vault.open(row.type,row.endpoint),row.type) : null
      meta.error = ''
      recent.set(row.id,meta)
      ch = {id:row.id,meta,clients:new Set(),started:Date.now(),last:null,convert,url}
      channels.set(row.id,ch)
    }
    check(ch.clients.size < 16,'通道连接数过多',429)
    clearTimeout(ch.release)
    ch.clients.add(client)
    if (!client.recording) {
      const {res} = client
      res.once('close',()=>disconnect(ch,client))
      res.on('error',()=>res.destroy())
      res.set({'Cache-Control':'no-store, private','Cross-Origin-Resource-Policy':'same-origin'})
    }
    if (!create) {
      if (!client.recording && ch.last && Date.now()-ch.meta.lastFrameAt < 2000) deliver(ch,client)
      return ch
    }
    const fail = message => stop(ch,message)
    ch.timer = setInterval(()=>{
      if (Date.now() - (ch.last ? ch.meta.lastFrameAt : ch.started) > 12000) return fail('摄像头超过 12 秒未返回有效画面')
      for (const viewer of ch.clients) if (!viewer.recording && !authorized(viewer)) disconnect(ch,viewer,401,'请重新登录')
    },1000)
    const frame = jpeg => {
      if (ch.stopped || (ch.last && Date.now()-ch.meta.lastFrameAt < 80)) return
      ch.last = jpeg
      ch.meta.lastFrameAt = Date.now()
      for (const viewer of ch.clients) deliver(ch,viewer)
    }
    try {
      ch.destroy = ch.convert ? ffmpegCamera(bin,ch.url,frame,fail) : httpCamera(ch.url,row.type,frame,fail)
    } catch { fail('视频源启动失败，请检查配置') }
    return ch
  }

  function save(req,res) {
    const id = req.params.id
    const existing = id ? s.find('cameras',id) : null
    if (existing) ensureIdle(existing.id)
    const {name,location,type,deviceId,url} = req.body
    check(types.includes(type),'摄像头类型不支持')
    const values = [str(name),str(location,100,false),type,deviceId == null ? null : s.find('devices',deviceId).id]
    if (type === 'test') values.push('')
    else if (!url && existing?.type === type) values.push(existing.endpoint)
    else values.push(vault.seal(type,parseCameraUrl(str(url,2048),type).href))
    let cameraId
    if (existing) {
      cameraId = existing.id
      s.run('UPDATE cameras SET name=?,location=?,type=?,deviceId=?,endpoint=? WHERE id=?',...values,cameraId)
      stop(channels.get(cameraId))
      recent.delete(cameraId)
      revisions.set(cameraId,(revisions.get(cameraId)||0)+1)
    } else {
      cameraId = s.run('INSERT INTO cameras(name,location,type,deviceId,endpoint) VALUES(?,?,?,?,?)',...values).lastInsertRowid
    }
    req.log(existing ? '更新摄像头' : '添加摄像头','#'+cameraId)
    res.json({id:cameraId})
  }
  function mount(api) {
    api.use('/cameras',(req,res,next)=>{
      check(req.user,'请重新登录',401)
      if (req.method !== 'GET') check(req.user.role === 'admin','需要管理员权限',403)
      next()
    })
    api.post('/cameras',save)
    api.put('/cameras/:id',save)
    api.delete('/cameras/:id',(req,res)=>{
      const {id} = s.find('cameras',req.params.id)
      ensureIdle(id)
      stop(channels.get(id))
      recent.delete(id)
      revisions.delete(id)
      s.run('DELETE FROM cameras WHERE id=?',id)
      req.log('删除摄像头','#'+id)
      res.json({ok:true})
    })
    for (const action of ['stream','snapshot']) {
      api.get('/cameras/:id/'+action,(req,res)=>subscribe(s.find('cameras',req.params.id),{token:req.token,res,snapshot:action === 'snapshot'}))
    }
  }
  function close() {
    closed = true
    for (const ch of channels.values()) stop(ch)
    recent.clear()
    revisions.clear()
  }
  return {mount,state,capture,close}
}

