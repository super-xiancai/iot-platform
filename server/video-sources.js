import {spawn} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {existsSync} from 'node:fs'
import {isIPv4} from 'node:net'
import {networkInterfaces} from 'node:os'
import {get} from 'node:http'

import {check} from './store.js'
import {relayRtsp} from './video-rtsp.js'

export function ffmpegPath() {
  try {
    const local = fileURLToPath(new URL('../tools/ffmpeg.exe',import.meta.url))
    const path = process.env.FFMPEG_PATH || local
    return existsSync(path) ? path : null
  } catch { return null }
}

export function parseCameraUrl(raw,type) {
  const scheme = type === 'rtsp' ? 'rtsp:' : 'http:'
  const invalid = '请输入完整的 ' + scheme + '// 摄像头地址，账号、密码中的特殊字符请用百分号编码'
  check(raw && raw.length <= 2048 && !/[\\\s#\x00-\x1f\x7f]/.test(raw),invalid)
  const match = /^(?:rtsp|http):\/\/(?:[^@/?#]+@)?([\d.]+)(?::[0-9]+)?(?:[/?]|$)/i.exec(raw)
  check(match && isIPv4(match[1]),'只允许使用私网 IPv4 字面地址')
  let url
  try {
    url = new URL(raw)
    const username = decodeURIComponent(url.username)
    const password = decodeURIComponent(url.password)
    if (/[:\x00-\x1f\x7f]/.test(username) || /[\x00-\x1f\x7f]/.test(password) ||
        (password && !username)) throw Error()
  } catch { check(false,invalid) }
  check(url.protocol === scheme && url.hostname === match[1] && url.port !== '0',invalid)
  const [a,b,,d] = url.hostname.split('.').map(Number)
  const privateIp = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
  const local = Object.values(networkInterfaces()).flat().some(addr => addr.address === url.hostname)
  check(privateIp && !local && d !== 255 && d !== 0,'只允许私网内其他设备的单播 IPv4 地址')
  if (scheme === 'rtsp:' && !url.pathname) url.pathname = '/'
  return url
}

// 摄像头有时在 JPEG 数据前插入 MIME 帧头。边界标记可跨任意 TCP 分片。
function jpegReader(frame,fail) {
  const soi = Buffer.from([255,216]), eoi = Buffer.from([255,217])
  let buf = Buffer.alloc(0), inside = false
  return chunk => {
    const start = buf.length
    buf = buf.length ? Buffer.concat([buf,chunk]) : chunk
    let from = Math.max(0,start - 1)
    while (buf.length) {
      if (!inside) {
        const index = buf.indexOf(soi,from)
        if (index < 0) {
          buf = buf.subarray(-1)
          return
        }
        buf = buf.subarray(index)
        from = 2
        inside = true
      }
      const end = buf.indexOf(eoi,from)
      if ((end < 0 ? buf.length : end + 2) > 2 * 1024 * 1024) return fail('单帧超过 2 MiB，请降低摄像头分辨率')
      if (end < 0) return
      frame(buf.subarray(0,end + 2))
      buf = buf.subarray(end + 2)
      inside = false
      from = 0
    }
  }
}

// HTTP 只接收原始 JPEG 或 MJPEG，不让 FFmpeg 打开任意外部资源或播放列表。
export function httpCamera(url,type,frame,fail) {
  let closed = false, request, timer
  const snapshot = type === 'snapshot'
  const done = msg => { if (!closed) fail(msg) }
  const problem = () => done('无法读取 HTTP 视频，请核对地址、凭据与图像格式')
  function poll() {
    if (closed) return
    const opts = {
      host:url.hostname, family:4, port:Number(url.port || 80), agent:false,
      path:url.pathname + url.search, headers:{Accept:snapshot ? 'image/jpeg' : 'multipart/x-mixed-replace'}
    }
    if (url.username) opts.auth = decodeURIComponent(url.username) + ':' + decodeURIComponent(url.password)
    let received = false
    const push = data => {
      if (!closed && (!received || !snapshot)) frame(data)
      received = true
    }
    request = get(opts, res => {
      res.on('error',problem)
      const contentType = String(res.headers['content-type'] || '').split(';')[0].trim().toLowerCase()
      const valid = snapshot ? contentType === 'image/jpeg' : ['multipart/x-mixed-replace','video/x-motion-jpeg','video/mjpeg'].includes(contentType)
      if (res.statusCode !== 200 || !valid) {
        done(res.statusCode >= 300 && res.statusCode < 400 ? '不允许重定向，请填写摄像头直连地址' : '摄像头未返回预期图像，请检查 URL 和认证')
        res.destroy()
        return
      }
      res.on('data',jpegReader(push,done))
      res.once('end',()=>{
        if (closed) return
        if (!received || !snapshot) return problem()
        timer = setTimeout(poll,1000)
      })
    })
    request.setTimeout(9000,()=>request.destroy())
    request.on('error',problem)
  }
  poll()
  return () => {
    closed = true
    clearTimeout(timer)
    request?.destroy()
  }
}

// 限制转换通道像素、帧率和线程。进程参数绝不包含真实 RTSP 地址或认证信息。
export function ffmpegCamera(bin,url,frame,fail) {
  let closed = false, proc, release
  const failed = message => { if (!closed) fail(message) }
  const issue = () => failed('视频转换中断，请检查 FFmpeg 与视频编码')
  function launch(proxy) {
    const input = proxy
      ? ['-rtsp_transport','tcp','-allowed_media_types','video','-protocol_whitelist','tcp,rtp','-f','rtsp','-i',proxy]
      : ['-re','-f','lavfi','-i','testsrc2=size=640x360:rate=8']
    const args = ['-hide_banner','-nostdin','-loglevel','error','-threads','1',...input,
      '-an','-sn','-dn','-map','0:v:0','-filter_threads','1','-vf',
      "fps=8,scale=w='min(960,iw)':h='min(540,ih)':force_original_aspect_ratio=decrease",
      '-c:v','mjpeg','-q:v','5','-threads','1','-f','image2pipe','pipe:1']
    try {
      proc = spawn(bin,args,{shell:false,windowsHide:true,stdio:['ignore','pipe','ignore']})
      proc.on('error',issue).once('exit',issue)
      proc.stdout.on('error',issue).on('data',jpegReader(frame,failed))
    } catch { queueMicrotask(issue) }
  }
  if (url) release = relayRtsp(url,launch,failed)
  else launch()
  return () => {
    closed = true
    release?.()
    if (proc?.pid && proc.exitCode == null && proc.signalCode == null) proc.kill('SIGKILL')
  }
}


