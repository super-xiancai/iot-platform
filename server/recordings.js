import {spawn} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {existsSync,lstatSync,mkdirSync,readdirSync,renameSync,statfsSync,unlinkSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {check} from './store.js'
import {ffmpegPath} from './video-sources.js'

const MiB=1024*1024
const limits={quota:2048*MiB,clip:128*MiB,reserve:512*MiB,channels:2,rows:500,maxSeconds:900}
const fps=8

function disk(dir){
  check(dir,'录像需要持久化数据目录',503)
  if(!existsSync(dir))mkdirSync(dir,{mode:0o700})
  const st=lstatSync(dir)
  check(st.isDirectory()&&!st.isSymbolicLink(),'录像目录无效，不支持链接或目录联接',503)
  return dir
}

function files(dir,key){
  check(/^[a-f0-9]{32}$/.test(key),'录像文件标识无效',409)
  const base=join(disk(dir),key)
  return {clip:base+'.webm',temp:base+'.part'}
}

function regular(file){
  const st=lstatSync(file,{throwIfNoEntry:false})
  check(!st||(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1),'无法打开此录像文件',409)
  return st
}

function available(dir){
  const {bsize,bavail}=statfsSync(dir)
  return bavail*bsize
}

function reserve(dir,jobs){
  let used=0
  for(const name of readdirSync(disk(dir))){
    const stat=lstatSync(join(dir,name),{throwIfNoEntry:false})
    if(stat?.isFile())used+=stat.size
  }
  const budget=(jobs+1)*limits.clip
  check(used+budget<=limits.quota,'录像空间不足，每个任务需预留 128 MiB。请先导出并清理旧录像',409)
  check(available(dir)>=limits.reserve+budget,'磁盘可用空间不足，需保留 512 MiB 空闲空间',409)
}

function encode(bin,temp,seconds){
  const args=['-hide_banner','-loglevel','error','-nostdin','-n','-threads','1',
    '-analyzeduration','0','-probesize','32','-f','image2pipe','-framerate',String(fps),
    '-c:v','mjpeg','-i','pipe:0','-an','-filter_threads','1',
    '-vf',"scale=w='min(960,iw)':h='min(540,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
    '-pix_fmt','yuv420p','-c:v','libvpx','-threads','1','-deadline','realtime','-cpu-used','8',
    '-b:v','700k','-g',String(fps*2),'-t',String(seconds),'-fs',String(limits.clip-2*MiB),
    '-f','webm',temp]
  return spawn(bin,args,{windowsHide:true,shell:false,stdio:['pipe','ignore','ignore']})
}

export function createRecordings(s,video){
  const dbFile=s.db.location()
  const dir=dbFile?join(dirname(dbFile),'recordings'):null
  const jobs=new Map()
  let closing=false
  s.db.exec(`CREATE TABLE IF NOT EXISTS recordings(
    id INTEGER PRIMARY KEY AUTOINCREMENT, cameraId INTEGER NOT NULL, cameraName TEXT NOT NULL,
    location TEXT NOT NULL, deviceId INTEGER, deviceName TEXT, source TEXT NOT NULL,
    fileKey TEXT UNIQUE NOT NULL, seconds INTEGER NOT NULL, startedAt INTEGER NOT NULL,
    endedAt INTEGER, status TEXT NOT NULL, bytes INTEGER DEFAULT 0, frames INTEGER DEFAULT 0,
    username TEXT NOT NULL, message TEXT DEFAULT '')`)
  // 非正常退出或从快照恢复后不重放录制任务，也不改动用户已恢复的介质。
  s.run("UPDATE recordings SET status='failed',message='录像中断，未生成可播放文件' WHERE status IN ('recording','finalizing')")

  function state(){
    const recordings=s.all(`SELECT id,cameraId,cameraName,location,deviceId,deviceName,source,seconds,
      startedAt,endedAt,status,bytes,frames,username,message FROM recordings ORDER BY id DESC`)
    return {recordings,recordingStorage:{...limits,used:recordings.reduce((sum,r)=>sum+r.bytes,0),fps}}
  }

  function start(req){
    const {cameraId,seconds,revision}=req.body
    check(!closing,'录像服务已停止',503)
    check(Number.isSafeInteger(cameraId)&&Number.isInteger(seconds)&&seconds>=5&&seconds<=limits.maxSeconds,'请选择摄像头和 5 至 900 秒的录制时长')
    const camera=s.find('cameras',cameraId)
    if(revision!=null)check(video.state().cameras.find(c=>c.id===cameraId)?.revision===revision,'摄像头配置发生变化，请刷新后重新确认',409)
    check(![...jobs.values()].some(j=>j.cameraId===cameraId),'该摄像头正在录像或保存文件',409)
    check(jobs.size<limits.channels,'最多同时录制两路画面',409)
    check(s.get('SELECT count(*) n FROM recordings').n<limits.rows,'录像记录已达上限，请先清理旧记录',409)
    const bin=ffmpegPath()
    check(bin,'未安装 FFmpeg，无法录制',503)
    reserve(dir,jobs.size)
    const key=randomBytes(16).toString('hex')
    const {clip,temp}=files(dir,key)
    const name=camera.deviceId?s.find('devices',camera.deviceId).name:null
    const username=req.user.username
    const job={cameraId}
    let child,release,id,resolve,timeout,sampler,guard,killTimer
    let latest,lastAt=0,began=0,frames=0,ending=false,reason='',fatal=''
    const done=new Promise(r=>{resolve=r})

    function finish(message=''){
      if(ending)return done
      ending=true
      reason=message
      clearTimeout(timeout)
      clearInterval(sampler)
      clearInterval(guard)
      release?.()
      s.run("UPDATE recordings SET status='finalizing',endedAt=? WHERE id=?",Date.now(),id)
      if(!child){finalize(-1);return done}
      child.stdin.end()
      killTimer=setTimeout(()=>{if(child.exitCode===null)child.kill()},8000)
      return done
    }

    function finalize(code){
      if(!jobs.has(id))return
      clearTimeout(killTimer)
      if(!ending){
        if(code!==0)fatal='视频编码失败，请检查 FFmpeg、数据源和磁盘'
        else reason='已达到录像时长或文件大小上限'
        ending=true
        clearTimeout(timeout)
        clearInterval(sampler)
        clearInterval(guard)
        release?.()
      }
      let bytes=0
      try{
        const st=regular(temp)
        if(!fatal&&code===0&&frames>0&&st?.size>0&&st.size<=limits.clip&&!regular(clip)){
          renameSync(temp,clip)
          bytes=st.size
        }else if(st)unlinkSync(temp)
      }catch{fatal='保存录像失败，请检查录像目录与磁盘空间'}
      const status=bytes?'ready':'failed'
      const message=fatal||reason||(bytes?'':'未收到可录制的画面')
      s.run('UPDATE recordings SET status=?,message=?,frames=?,bytes=?,endedAt=COALESCE(endedAt,?) WHERE id=?',
        status,message,frames,bytes,Date.now(),id)
      s.audit(username,bytes?'保存录像':'录像失败','#'+id+' '+message)
      jobs.delete(id)
      resolve({id,status,message})
    }

    // 以固定帧率采样最新 JPEG，低帧率时保持上一帧。编码器忙时不堆积图像。
    function sample(){
      if(ending||!latest)return
      if(Date.now()-lastAt>3200)return finish('画面中断，已提前停止')
      if(frames>=seconds*fps)return finish()
      if(child.stdin.writableNeedDrain){
        if(Date.now()-began-frames*1000/fps>2000)finish('编码速度不足，已提前停止')
        return
      }
      if(!child.stdin.writable)return finish('编码器停止接收画面')
      child.stdin.write(latest)
      frames++
    }
    function frame(jpeg){
      if(ending)return
      latest=jpeg
      lastAt=Date.now()
      if(began)return
      began=lastAt
      s.run('UPDATE recordings SET startedAt=? WHERE id=?',began,id)
      clearTimeout(timeout)
      timeout=setTimeout(()=>finish(),seconds*1000)
      try{child=encode(bin,temp,seconds)}
      catch{fatal='无法启动录像编码器';finish();return}
      child.once('error',()=>{fatal='无法启动录像编码器'})
      child.stdin.on('error',()=>finish('编码器异常，已停止录制'))
      child.once('close',finalize)
      sampler=setInterval(sample,1000/fps)
      sample()
    }

    release=video.capture(camera,frame,message=>queueMicrotask(()=>finish(message)))
    try{
      id=s.run(`INSERT INTO recordings(cameraId,cameraName,location,deviceId,deviceName,source,
        fileKey,seconds,startedAt,status,username) VALUES(?,?,?,?,?,?,?,?,?,'recording',?)`,
        camera.id,camera.name,camera.location,camera.deviceId,name,camera.type,key,seconds,Date.now(),username).lastInsertRowid
    }catch(err){release();throw err}
    jobs.set(id,{...job,finish})
    timeout=setTimeout(()=>finish('未收到摄像头画面'),13000)
    guard=setInterval(()=>{
      try{
        if(available(disk(dir))<limits.reserve||((regular(temp)?.size||0)>limits.clip-3*MiB))finish('录像空间不足，已提前停止')
      }catch{finish('无法读取录像目录，已提前停止')}
    },1000)
    req.log('启动录像','#'+id+' · 通道 '+camera.id+' · '+seconds+' 秒')
    return {id}
  }

  function media(req,res){
    const row=s.find('recordings',req.params.id)
    check(row.status==='ready','录像尚不可播放',409)
    const {clip}=files(dir,row.fileKey)
    const info=regular(clip)
    check(info&&info.size===row.bytes,'录像介质不存在或不完整，请恢复原文件',410)
    const download=req.query.download==='1'
    res.set({'Content-Type':'video/webm','Cache-Control':'private, no-store','Cross-Origin-Resource-Policy':'same-origin',
      'Content-Disposition':(download?'attachment':'inline')+'; filename="camera-'+row.cameraId+'-'+row.id+'.webm"'})
    if(!req.headers.range||req.headers.range.startsWith('bytes=0-'))req.log(download?'下载录像':'回放录像','#'+row.id)
    res.sendFile(clip,{acceptRanges:true,cacheControl:false})
  }

  function mount(api){
    api.use('/recordings',(req,res,next)=>{
      check(req.user,'请重新登录',401)
      if(!['GET','HEAD'].includes(req.method))check(req.user.role==='admin','需要管理员权限',403)
      next()
    })
    api.post('/recordings',(req,res)=>res.json(start(req)))
    api.post('/recordings/:id/stop',async(req,res)=>{
      const row=s.find('recordings',req.params.id)
      const job=jobs.get(row.id)
      check(job,'此录像任务已结束',409)
      req.log('停止录像','#'+row.id)
      res.json(await job.finish())
    })
    api.get('/recordings/:id/media',media)
    api.delete('/recordings/:id',(req,res)=>{
      const row=s.find('recordings',req.params.id)
      check(!jobs.has(row.id),'请先停止录像并等待保存',409)
      const {clip,temp}=files(dir,row.fileKey)
      for(const path of [clip,temp])if(regular(path))unlinkSync(path)
      s.run('DELETE FROM recordings WHERE id=?',row.id)
      req.log('删除录像','#'+row.id)
      res.json({ok:true})
    })
  }
  async function close(){
    closing=true
    await Promise.all([...jobs.values()].map(job=>job.finish('平台停止，已提前结束')))
  }
  return {mount,state,close}
}
