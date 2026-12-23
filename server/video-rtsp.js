// 本地单会话 RTSP 中继。FFmpeg 只见临时随机路由，不接收摄像头密码。
// 只发起一次到固定摄像头 IPv4 的 TCP 连接。媒体与信令都在这条连接内传输。
import {createServer, connect} from 'node:net'
import {randomBytes, createHash} from 'node:crypto'

const random = () => randomBytes(16).toString('hex')
const quote = text => '"' + text.replace(/["\\]/g, '\\$&') + '"'

function authHeader(challenge, target, method, uri, counter) {
  const username = decodeURIComponent(target.username)
  const password = decodeURIComponent(target.password)
  if (/^Basic\b/i.test(challenge)) return 'Basic ' + Buffer.from(username + ':' + password).toString('base64')
  if (!/^Digest\b/i.test(challenge)) throw Error()
  const fields = new Map()
  for (const [, key, value, other] of challenge.matchAll(/(\w+)\s*=\s*(?:"([^"]*)"|([^,\s]+))/g)) {
    fields.set(key.toLowerCase(), value ?? other)
  }
  const realm = fields.get('realm')
  const nonce = fields.get('nonce')
  const alg = (fields.get('algorithm') || 'MD5').toUpperCase()
  const qop = fields.get('qop')
  if (realm == null || !nonce || !['MD5','SHA-256'].includes(alg) ||
      (qop && !qop.split(',').some(s => s.trim() === 'auth'))) throw Error()
  const hash = text => createHash(alg.replace('-','').toLowerCase()).update(text).digest('hex')
  const a1 = hash([username,realm,password].join(':'))
  const a2 = hash(method + ':' + uri)
  const nc = counter.toString(16).padStart(8,'0')
  const cnonce = random()
  const digest = hash(qop ? [a1,nonce,nc,cnonce,'auth',a2].join(':') : [a1,nonce,a2].join(':'))
  let result = 'Digest username=' + quote(username) + ', realm=' + quote(realm) + ', nonce=' + quote(nonce) +
    ', uri=' + quote(uri) + ', response=' + quote(digest) + ', algorithm=' + alg
  if (qop) result += ', qop=auth, nc=' + nc + ', cnonce=' + quote(cnonce)
  if (fields.has('opaque')) result += ', opaque=' + quote(fields.get('opaque'))
  return result
}

// RTSP 头、SDP 正文以及以 $ 起始的交错 RTP/RTCP 包可能跨 TCP 分片。
function parser(message, packet, fail) {
  let buf = Buffer.alloc(0)
  return chunk => {
    try {
      buf = buf.length ? Buffer.concat([buf,chunk]) : chunk
      while (buf.length) {
        if (buf[0] === 36) {
          if (buf.length < 4) return
          const n = 4 + buf.readUInt16BE(2)
          if (buf.length < n) return
          packet(buf.subarray(0,n))
          buf = buf.subarray(n)
          continue
        }
        const end = buf.indexOf('\r\n\r\n')
        if (end > 32768 || (end < 0 && buf.length > 32768)) throw Error()
        if (end < 0) return
        const headers = buf.subarray(0,end).toString('latin1').split('\r\n')
        const first = headers.shift()
        if (headers.some(h => !/^[\w-]+:[^\r\n]*$/.test(h))) throw Error()
        const get = key => headers.find(s => s.toLowerCase().startsWith(key + ':'))?.split(':').slice(1).join(':').trim()
        const size = Number(get('content-length') || 0)
        if (!Number.isSafeInteger(size) || size < 0 || size > 262144) throw Error()
        const n = end + 4 + size
        if (buf.length < n) return
        message({first,headers,get,body:buf.subarray(end + 4,n)})
        buf = buf.subarray(n)
      }
    } catch { fail() }
  }
}

function write(socket, from, data) {
  if (!socket || socket.destroyed) return
  if (socket.writableLength > 2 * 1024 * 1024) throw Error()
  if (!socket.write(data) && !from.isPaused()) {
    from.pause()
    socket.once('drain', () => from.resume())
  }
}
function frame(first, headers, body) {
  if (body.length) headers.push('Content-Length: ' + body.length)
  return Buffer.concat([Buffer.from([first,...headers,'',''].join('\r\n'),'latin1'),body])
}

export function relayRtsp(target, ready, failed) {
  const token = random()
  const authority = 'rtsp://' + target.host
  const input = authority + target.pathname + target.search
  let stopped = false, client, remote, local
  let base = input.replace(/\/?$/,'/')
  let serial = 0, challenge, count = 0
  const inflight = new Map()
  const controls = new Map()
  const server = createServer(onClient)
  function stop() {
    if (stopped) return
    stopped = true
    client?.destroy()
    remote?.destroy()
    if (server.listening) server.close()
  }
  function fail() {
    if (stopped) return
    stop()
    failed('RTSP 连接中断，请检查摄像头、地址、认证和 TCP 传输设置')
  }

  // 即便设备在 SDP 中声明另一个地址，也只使用当前 TCP 连接及配置的主机。
  function resolveControl(value) {
    if (value === '*') return input
    const parsed = new URL(value,base)
    if (parsed.protocol !== 'rtsp:') throw Error()
    return authority + parsed.pathname + parsed.search
  }
  function onResponse({first,headers,get,body}) {
    const matched = /^RTSP\/1\.0 (\d{3}) /.exec(first + ' ')
    if (!matched) throw Error()
    const code = Number(matched[1])
    if (code >= 300 && code < 400) throw Error()
    const seq = Number(get('cseq'))
    const pending = inflight.get(seq)
    if (!pending) throw Error()
    inflight.delete(seq)
    if (code === 401) {
      challenge = get('www-authenticate')
      if (!target.username || !challenge || pending.retry) throw Error()
      count = 0
      send(pending.req,true)
      return
    }
    const safe = headers.filter(h => !/^(?:cseq|content-length|location|content-base|content-location|www-authenticate):/i.test(h))
    safe.push('CSeq: ' + pending.req.get('cseq'))
    if (pending.req.first.startsWith('DESCRIBE ') && code === 200) {
      base = get('content-base') ? resolveControl(get('content-base')) : base
      if (!base.endsWith('/')) base += '/'
      safe.push('Content-Base: ' + local + '/')
      const text = body.toString('latin1').replace(/^a=control:([^\r\n]+)/gmi, (line, val) => {
        if (val.trim() === '*') return 'a=control:*'
        const track = local + '/track-' + controls.size
        controls.set(track,resolveControl(val.trim()))
        return 'a=control:' + track
      })
      body = Buffer.from(text,'latin1')
    }
    write(client,remote,frame(first,safe,body))
  }
  function send(req,retry = false) {
    const parts = /^(OPTIONS|DESCRIBE|SETUP|PLAY|PAUSE|TEARDOWN|GET_PARAMETER|SET_PARAMETER) (\S+) RTSP\/1\.0$/.exec(req.first)
    if (!parts || inflight.size >= 8 || !/^\d+$/.test(req.get('cseq'))) throw Error()
    const [,method,path] = parts
    const uri = controls.get(path) || (path === local || path === local + '/' ? input : null)
    if (!uri || (method === 'SETUP' && !/RTP\/AVP\/TCP/i.test(req.get('transport')))) throw Error()
    if (!remote) {
      remote = connect({host:target.hostname,port:Number(target.port || 554),family:4})
      remote.on('error',fail).on('close',fail)
      remote.on('data',parser(onResponse,packet=>write(client,remote,packet),fail))
    }
    const seq = ++serial
    const headers = req.headers.filter(h => !/^(?:cseq|authorization|content-length|host):/i.test(h))
    headers.push('CSeq: ' + seq)
    if (challenge) headers.push('Authorization: ' + authHeader(challenge,target,method,uri,++count))
    inflight.set(seq,{req,retry})
    write(remote,client,frame(method + ' ' + uri + ' RTSP/1.0',headers,req.body))
  }
  function onClient(socket) {
    if (stopped || client) return socket.destroy()
    client = socket
    server.close()
    client.on('error',fail).on('close',fail)
    client.on('data',parser(send,packet=>write(remote,client,packet),fail))
  }
  server.on('error',fail)
  server.listen(0,'127.0.0.1',()=>{
    if (stopped) return server.close()
    local = 'rtsp://127.0.0.1:' + server.address().port + '/' + token
    ready(local)
  })
  return stop
}
