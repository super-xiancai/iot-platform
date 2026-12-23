import {fileURLToPath} from 'node:url'
import express from 'express'
import {createFlows} from './flows.js'
import {createRecordings} from './recordings.js'
import {createOta} from './ota.js'
import {createBoards} from './boards.js'
import {createVideo} from './video.js'
import {createModbus} from './modbus.js'
import {scryptSync,timingSafeEqual} from 'node:crypto'
import {check,str,hash,secret} from './store.js'
import {populate,tick,removeDemo} from './demo.js'

function passwordHash(pw,salt=secret()){
  check(typeof pw==='string'&&pw.trim().length>=10&&pw.length<=128,'密码需为 10 至 128 个字符')
  return salt+'.'+scryptSync(pw,salt,64).toString('hex')
}
function matches(pw,saved){
  if(typeof pw!=='string'||pw.trim().length<10||pw.length>128)return false
  return timingSafeEqual(Buffer.from(passwordHash(pw,saved.split('.')[0])),Buffer.from(saved))
}
function username(name){
  const user=str(name,32)
  check(/^[\p{L}\p{N}_-]{2,32}$/u.test(user),'账号需使用 2 至 32 个汉字、字母、数字、短横线或下划线')
  return user
}
export function createApp(s,mqtt,host='127.0.0.1'){
  const app=express()
  const video=createVideo(s),modbus=createModbus(s),boards=createBoards(s)
  const recordings=createRecordings(s,video),flows=createFlows(s,mqtt),ota=createOta(s)
  app.locals.integrations={video,modbus,recordings}
  app.disable('x-powered-by')
  app.use((req,res,next)=>{
    res.set({'X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer',
      'Content-Security-Policy':"default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'"})
    if(host==='127.0.0.1')check(['localhost','127.0.0.1'].includes(req.hostname),'访问地址不正确',403)
    next()
  })
  const api=express.Router()
  app.use('/api',api)
  api.use('/boards',express.json({limit:'96kb'}))
  api.use((req,res,next)=>{
    res.set('Cache-Control','no-store')
    if(!['GET','HEAD'].includes(req.method)){
      const firmware=req.method==='POST'&&req.path==='/ota/firmware'&&req.is('application/octet-stream')
      check(firmware||req.is('application/json'),'请检查请求内容类型',415)
      if(req.headers.origin)check(['http://'+req.headers.host,'https://'+req.headers.host].includes(req.headers.origin),'请求来源不匹配',403)
    }
    next()
  },express.json({limit:'32kb'}))
  api.use('/ingest/:serial',(req,res,next)=>{
    const auth=req.get('authorization')||''
    check(auth.startsWith('Bearer ')&&s.verify('HTTP',req.params.serial,auth.slice(7)),'设备认证失败',401)
    next()
  })
  ota.mountIngest(api)
  api.post('/ingest/:serial/telemetry',(req,res)=>res.json(s.report(req.params.serial,req.body)))
  api.get('/ingest/:serial/commands',(req,res)=>res.json({commands:s.pending(req.params.serial)}))
  api.post('/ingest/:serial/ack',(req,res)=>res.json(s.ack(req.params.serial,req.body.id,req.body.ok,req.body.message)))

  const initialized=()=>!!s.get('SELECT 1 FROM users LIMIT 1')
  const cookie='lf_session'
  function login(res,user){
    const t=secret()
    s.run('INSERT INTO sessions VALUES(?,?,?)',hash(t),user.id,Date.now()+43200000)
    res.cookie(cookie,t,{httpOnly:true,sameSite:'strict',secure:process.env.COOKIE_SECURE==='1',maxAge:43200000})
    s.audit(user.username,'登录')
    res.json({ok:true})
  }
  api.use((req,res,next)=>{
    req.token=hash(/(?:^|;\s*)lf_session=([\w-]+)/.exec(req.get('cookie')||'')?.[1]||'')
    req.user=s.get('SELECT id,username,role FROM users JOIN sessions ON users.id=sessions.userId WHERE token=? AND expires>?',req.token,Date.now())
    next()
  })
  api.get('/session',(req,res)=>res.json({initialized:initialized(),user:req.user||null}))
  api.post('/setup',(req,res)=>{
    check(!initialized(),'平台已经初始化',409)
    check(['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress),'请先在服务器本机初始化',403)
    const name=username(req.body.username)
    const pw=passwordHash(req.body.password)
    if(req.body.demo===true)populate(s)
    const id=s.run("INSERT INTO users(username,password,role) VALUES(?,?,'admin')",name,pw).lastInsertRowid
    login(res,{id,username:name})
  })
  let attempts=[]
  api.post('/login',(req,res)=>{
    attempts=attempts.filter(a=>a.ts>Date.now()-60000)
    check(attempts.filter(a=>a.ip===req.ip).length<10,'失败次数过多，请稍后再试',429)
    const user=s.get('SELECT * FROM users WHERE username=?',str(req.body.username,32))
    if(!user||!matches(req.body.password,user.password)){
      attempts.push({ts:Date.now(),ip:req.ip})
      check(false,'账号或密码不正确',401)
    }
    login(res,user)
  })
  api.use((req,res,next)=>{
    check(req.user,'请重新登录',401)
    req.log=(action,detail)=>s.audit(req.user.username,action,detail)
    next()
  })
  api.post('/logout',(req,res)=>{
    s.run('DELETE FROM sessions WHERE token=?',req.token)
    res.clearCookie(cookie).json({ok:true})
  })
  api.post('/password',(req,res)=>{
    const user=s.find('users',req.user.id)
    check(matches(req.body.current,user.password),'原密码错误')
    s.run('UPDATE users SET password=? WHERE id=?',passwordHash(req.body.password),user.id)
    s.run('DELETE FROM sessions WHERE userId=? AND token<>?',user.id,req.token)
    req.log('修改密码')
    res.json({ok:true})
  })
  api.get('/state',(req,res)=>{
    const hours=Number(req.query.hours||24)
    check([1,6,24].includes(hours))
    const admin=req.user.role==='admin'
    const state={...s.state(hours),...video.state(admin),...modbus.state(admin),...boards.state()}
    Object.assign(state,recordings.state(admin),flows.state(state),ota.state(admin))
    const channels=new Map(state.modbus.map(item=>[item.deviceId,item]))
    for(const d of state.devices)if(d.protocol==='Modbus')d.online=channels.get(d.id)?.online??false
    if(req.user.role==='admin'){
      state.users=s.all('SELECT id,username,role FROM users ORDER BY id')
      state.logs=s.all('SELECT * FROM audit ORDER BY id DESC LIMIT 100')
    }
    res.json({...state,user:req.user,mqttPort:mqtt?.port||null})
  })
  boards.mount(api)
  video.mount(api)
  modbus.mount(api)
  recordings.mount(api)
  flows.mount(api)
  ota.mount(api)
  api.get('/devices/:id/history',(req,res)=>{
    const d=s.find('devices',req.params.id)
    const hours=Number(req.query.hours||24)
    check(Number.isInteger(hours)&&hours>=1&&hours<=720)
    const rows=s.all('SELECT ts,payload FROM samples WHERE deviceId=? AND ts>=? ORDER BY ts DESC,id DESC LIMIT 2000',d.id,Date.now()-hours*3600000)
    res.json({rows:rows.reverse().map(r=>({ts:r.ts,values:JSON.parse(r.payload)}))})
  })
  api.use((req,res,next)=>{
    check(req.user.role==='admin','需要管理员权限',403)
    next()
  })
  function action(method,path,fn){
    api[method](path,(req,res)=>res.json(fn(req,req.body,req.params.id)||{ok:true}))
  }
  action('post','/users',(req,b)=>{
    const name=username(b.username)
    check(['admin','viewer'].includes(b.role),'请选择角色')
    check(!s.get('SELECT 1 FROM users WHERE username=?',name),'该账号已存在')
    s.run('INSERT INTO users(username,password,role) VALUES(?,?,?)',name,passwordHash(b.password),b.role)
    req.log('新增账号',name)
  })
  action('delete','/users/:id',(req,b,id)=>{
    const u=s.find('users',id)
    check(req.user.id!==u.id,'不能删除当前账号')
    s.run('DELETE FROM users WHERE id=?',id)
    req.log('删除账号',u.username)
  })
  action('put','/timeout',(req,b)=>{
    check(Number.isInteger(b.timeout)&&b.timeout>=30&&b.timeout<=86400,'离线时间须为 30 至 86400 秒')
    s.run("UPDATE settings SET value=? WHERE key='timeout'",b.timeout)
    req.log('调整离线时间',b.timeout+' 秒')
  })
  action('post','/demo',(req,b)=>{
    if(b.mode==='create'){
      check(!s.get('SELECT 1 FROM products WHERE demo=1'),'已存在模拟产品')
      populate(s)
    }else if(b.mode==='remove')removeDemo(s)
    else{
      check(['start','stop'].includes(b.mode))
      s.run("UPDATE settings SET value=? WHERE key='simulation'",Number(b.mode==='start'))
      tick(s,true)
    }
    req.log('模拟环境',({create:'加载',start:'启动',stop:'暂停',remove:'清除'})[b.mode])
  })
  for(const [table,label,save] of [['products','产品',s.saveProduct],['rules','规则',s.saveRule]]){
    for(const method of ['post','put'])action(method,'/'+table+(method==='put'?'/:id':''),(req,b,id)=>{
      const result=save(b,id)
      req.log((id?'更新':'新增')+label,b.name)
      return result
    })
    action('delete','/'+table+'/:id',(req,b,id)=>{
      const row=s.find(table,id)
      if(table==='products')check(!s.get('SELECT 1 FROM devices WHERE productId=?',id)&&!s.get('SELECT 1 FROM rules WHERE productId=?',id),'请先删除关联设备和规则')
      s.run('DELETE FROM '+table+' WHERE id=?',id)
      req.log('删除'+label,row.name)
    })
  }
  action('post','/devices',(req,b)=>{
    const result=s.addDevice(b)
    req.log('注册设备',b.serial)
    return result
  })
  action('put','/devices/:id',(req,b,id)=>{
    const d=s.find('devices',id)
    s.run('UPDATE devices SET name=?,location=? WHERE id=?',str(b.name),str(b.location,100,false),d.id)
    req.log('编辑设备',d.serial)
  })
  action('delete','/devices/:id',(req,b,id)=>{
    const d=s.find('devices',id)
    if(d.protocol==='Modbus')modbus.remove(d.id)
    mqtt?.kick(d.serial)
    s.run('DELETE FROM devices WHERE id=?',d.id)
    req.log('删除设备',d.serial)
  })
  action('post','/devices/:id/reset',(req,b,id)=>{
    const d=s.find('devices',id)
    check(!d.demo&&d.protocol!=='Modbus','此设备没有接入密钥')
    const token=secret()
    s.run('UPDATE devices SET token=? WHERE id=?',hash(token),id)
    mqtt?.kick(d.serial)
    req.log('重置密钥',d.serial)
    return {token}
  })
  action('post','/commands',(req,b)=>{
    const target=s.find('devices',b.deviceId)
    if(target.protocol==='Modbus')modbus.checkCommand(target,b.key,b.value,b.modbusRevision)
    const {d,cmd}=s.enqueue(b,req.user.username)
    if(d.protocol==='Modbus')modbus.send(d,cmd)
    req.log('下发指令',d.serial+' · '+cmd.key+' = '+cmd.value)
    if(!d.demo&&d.protocol==='MQTT') mqtt?.push(d.serial,cmd)
    return {id:cmd.id}
  })
  action('post','/alerts/:id/handle',(req,b,id)=>{
    const alert=s.find('alerts',id)
    check(!alert.handledAt,'此告警已被处理',409)
    s.run('UPDATE alerts SET handledAt=?,handledBy=? WHERE id=?',Date.now(),req.user.username,id)
    req.log('处理告警',alert.name+' #'+id)
  })
  api.use((req,res)=>res.status(404).json({error:'接口不存在'}))
  app.use(express.static(fileURLToPath(new URL("../dist/",import.meta.url))))
  app.use((error,req,res,next)=>{
    const status=error.status||500
    if(res.headersSent)return next(error)
    if(status===500)console.error(error)
    res.status(status).json({error:status===500?'服务内部错误':error.type==='entity.parse.failed'?'JSON 格式错误':error.message})
  })
  return app
}


