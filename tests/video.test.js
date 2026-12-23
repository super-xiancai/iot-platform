import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer as httpServer} from 'node:http'
import {createServer as tcpServer} from 'node:net'
import {execFileSync} from 'node:child_process'
import {once} from 'node:events'
import {setTimeout as sleep} from 'node:timers/promises'
import {openStore} from '../server/store.js'
import {createApp} from '../server/app.js'
import {ffmpegPath,httpCamera,ffmpegCamera,parseCameraUrl} from '../server/video-sources.js'

async function fixture(t) {
  const store = openStore(':memory:')
  const app = createApp(store,null)
  const server = app.listen(0,'127.0.0.1')
  t.after(async()=>{
    app.locals.integrations.video.close()
    server.closeAllConnections()
    await new Promise(resolve=>server.close(resolve))
    store.db.close()
  })
  await once(server,'listening')
  const base = 'http://127.0.0.1:'+server.address().port+'/api'
  function client() {
    let cookie
    return async (path,body,method=body?'POST':'GET',status=200)=>{
      const resp = await fetch(base+path,{method,signal:AbortSignal.timeout(10000),
        headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},body:JSON.stringify(body)})
      assert.equal(resp.status,status,path)
      if (resp.headers.has('set-cookie')) cookie = resp.headers.get('set-cookie').split(';')[0]
      return resp.headers.get('content-type').includes('application/json') ? resp.json() : resp
    }
  }
  const admin=client(),viewer=client()
  await admin('/setup',{username:'video-admin',password:'test-camera-password'})
  const login={username:'viewer1',password:'test-view-camera'}
  await admin('/users',{...login,role:'viewer'})
  await viewer('/login',login)
  return {admin,viewer,client,store}
}

test('视频通道权限、地址限制、加密存储与脱敏编辑',async t=>{
  const {admin,viewer,client,store}=await fixture(t)
  const camera = {name:'测试摄像头',location:'北门',type:'rtsp',url:'rtsp://cam:mock-password@10.211.2.199:554/test'}
  await client()('/cameras/1/stream',undefined,'GET',401)
  await viewer('/cameras',camera,'POST',403)
  for (const url of ['rtsp://127.0.0.1/a','rtsp://[::1]/','rtsp://localhost/test','rtsp://169.254.1.2/video','rtsp://8.8.8.8','file:///camera','rtsp://172.32.1.2','rtsp://invalid@127.1/']) {
    await admin('/cameras',{...camera,url},'POST',400)
  }
  assert.equal(parseCameraUrl(camera.url,'rtsp').hostname,'10.211.2.199')
  const {id}=await admin('/cameras',camera)
  const saved=store.find('cameras',id)
  assert.ok(saved.endpoint && !saved.endpoint.includes('mock-password'))
  await viewer('/cameras/'+id,camera,'PUT',403)
  await viewer('/cameras/'+id,{},'DELETE',403)
  await admin('/cameras/'+id,{...camera,name:'西门',url:''},'PUT')
  assert.equal(store.find('cameras',id).endpoint,saved.endpoint)
  for (const get of [viewer,admin]) {
    const state=await get('/state')
    assert.equal(state.cameras[0].name,'西门')
    assert.equal(state.cameras[0].status,'idle')
    assert.doesNotMatch(JSON.stringify(state),/mock-password|10\.211\.2\.199|endpoint/)
  }
  await admin('/cameras/'+id,{},'DELETE')
  assert.equal((await viewer('/state')).cameras.length,0)
})

test('本地 FFmpeg 测试源提供可下载快照与同会话多路预览，释放闲置进程',async t=>{
  const {admin,viewer}=await fixture(t)
  const {id}=await admin('/cameras',{type:'test',name:'模拟画面'})
  const path='/cameras/'+id
  const response=await viewer(path+'/snapshot')
  assert.match(response.headers.get('content-disposition'),/attachment/)
  const jpg=Buffer.from(await response.arrayBuffer())
  assert.equal(jpg.readUInt16BE(0),0xffd8)
  assert.equal(jpg.readUInt16BE(jpg.length-2),0xffd9)
  assert.ok(jpg.length>1024)
  const stream=await viewer(path+'/stream')
  const other=await admin(path+'/stream')
  assert.match(stream.headers.get('content-type'),/^multipart\/x-mixed-replace/)
  assert.equal((await viewer('/state')).cameras[0].viewers,2)
  assert.equal((await admin('/state')).cameras[0].status,'live')
  await viewer('/logout',{})
  await sleep(1300)
  assert.equal((await admin('/state')).cameras[0].viewers,1)
  await Promise.all([stream.body.cancel(),other.body.cancel()])
  await sleep(3300)
  assert.equal((await admin('/state')).cameras[0].status,'idle')
})

test('HTTP 直连解析分片 JPEG、MJPEG，拒绝重定向',async t=>{
  let redirected = false
  const server=httpServer((req,res)=>{
    if(req.url==='/redirect') {
      res.writeHead(302,{Location:'/blocked'})
      res.end()
      return
    }
    if(req.url==='/blocked')redirected=true
    assert.equal(req.headers.authorization,'Basic '+Buffer.from('demo:pass').toString('base64'))
    res.setHeader('Content-Type',req.url==='/single'?'image/jpeg':'multipart/x-mixed-replace;boundary=test')
    res.write(Buffer.from([255]))
    setTimeout(()=>res.end(Buffer.from([216,0,0,255,217])),12)
  }).listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  for(const [path,type] of [['/single','snapshot'],['/multipart','mjpeg'],['/redirect','snapshot']]){
    const url=new URL('http://demo:pass@127.0.0.1:'+server.address().port+path)
    let stop
    const value=await new Promise(resolve=>{
      stop=httpCamera(url,type,resolve,resolve)
    })
    stop()
    if(path==='/redirect')assert.match(value,/重定向/)
    else assert.deepEqual(value,Buffer.from([255,216,0,0,255,217]))
  }
  assert.equal(redirected,false)
})

// 通过回环地址模拟 RTSP 从站，生成 H.264 RTP 包，实测 TCP 交错收流和转码。
test('RTSP 认证握手、SDP 控制地址、RTP/H.264 转 JPEG',async t=>{
  const bin=ffmpegPath()
  const h264=execFileSync(bin,['-loglevel','error','-f','lavfi','-i','color=c=green:size=160x90:rate=25',
    '-frames:v','1','-c:v','libx264','-threads','1','-tune','zerolatency','-f','h264','pipe:1'],{windowsHide:true})
  const units=h264.toString('latin1').split(/\x00\x00\x00?\x01/).filter(Boolean).map(p=>Buffer.from(p,'latin1'))
  const methods=[]
  let authenticated=false
  const server=tcpServer(socket=>{
    let buf=Buffer.alloc(0),timer,seq=0,ts=0
    const origin='rtsp://127.0.0.1:'+server.address().port+'/video'
    function push(){
      for (let i=0;i<units.length;i++){
        const unit=units[i]
        const header=Buffer.alloc(16)
        header[0]=36
        header.writeUInt16BE(unit.length+12,2)
        header[4]=0x80
        header[5]=i===units.length-1?0xe0:0x60
        header.writeUInt16BE(seq++,6)
        header.writeUInt32BE(ts,8)
        header.writeUInt32BE(7,12)
        socket.write(Buffer.concat([header,unit]))
      }
      ts+=3600
    }
    socket.on('error',()=>{})
    socket.on('close',()=>clearInterval(timer))
    socket.on('data',chunk=>{
      buf=Buffer.concat([buf,chunk])
      while(buf.length){
        if(buf[0]===36){
          if(buf.length<4||buf.length<4+buf.readUInt16BE(2))return
          buf=buf.subarray(4+buf.readUInt16BE(2))
          continue
        }
        const end=buf.indexOf('\r\n\r\n')
        if(end<0)return
        const req=buf.subarray(0,end).toString()
        buf=buf.subarray(end+4)
        const [method,uri]=req.split(' ')
        const cseq=/CSeq: (\d+)/.exec(req)[1]
        let code='200 OK',info='',body=''
        if(!req.includes('Authorization: Basic '+Buffer.from('alice:secret').toString('base64'))){
          code='401 Unauthorized'
          info='WWW-Authenticate: Basic realm="test"\r\n'
        }else{
          authenticated=true
          methods.push(method)
          if(method==='OPTIONS') info='Public: OPTIONS, DESCRIBE, SETUP, PLAY, TEARDOWN\r\n'
          if(method==='DESCRIBE'){
            info='Content-Type: application/sdp\r\nContent-Base: '+origin+'/\r\n'
            body=['v=0','o=- 0 0 IN IP4 127.0.0.1','s=Test','t=0 0','a=control:*','m=video 0 RTP/AVP 96',
              'a=rtpmap:96 H264/90000','a=fmtp:96 packetization-mode=1','a=control:trackID=0',''].join('\r\n')
          }
          if(method==='SETUP'){
            assert.equal(uri,origin+'/trackID=0')
            info='Session: 1234\r\nTransport: RTP/AVP/TCP;unicast;interleaved=0-1\r\n'
          }
          if(method==='PLAY'){
            info='Session: 1234\r\n'
            timer=setInterval(push,15)
          }
        }
        socket.write('RTSP/1.0 '+code+'\r\nCSeq: '+cseq+'\r\n'+info+'Content-Length: '+body.length+'\r\n\r\n'+body)
      }
    })
  }).listen(0,'127.0.0.1')
  await once(server,'listening')
  let stop,timeout
  t.after(()=>{clearTimeout(timeout);stop?.();server.close()})
  const url=new URL('rtsp://alice:secret@127.0.0.1:'+server.address().port+'/video')
  const first=await new Promise((resolve,reject)=>{
    timeout=setTimeout(()=>reject(Error('RTSP timeout '+methods.join(','))),9000)
    stop=ffmpegCamera(bin,url,resolve,msg=>reject(Error(msg+' '+methods.join(','))))
  })
  assert.ok(authenticated)
  assert.ok(methods.includes('PLAY'))
  assert.equal(first.readUInt16BE(0),0xffd8)
  assert.equal(first.readUInt16BE(first.length-2),0xffd9)
})
