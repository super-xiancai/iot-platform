import {mkdirSync,existsSync,rmSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {once} from 'node:events'
import {openStore} from './store.js'
import {createApp} from './app.js'
import {startMqtt} from './mqtt.js'
import {tick} from './demo.js'

const dir=process.env.IOT_DATA||fileURLToPath(new URL('../data/',import.meta.url))
mkdirSync(dir,{recursive:true})
const s=openStore(join(dir,'platform.db'))
const host=process.env.IOT_HOST||'127.0.0.1'
const port=Number(process.env.PORT||8787)
const mqttPort=Number(process.env.MQTT_PORT||1883)
if(host!=='127.0.0.1'&&!s.get('SELECT 1 FROM users LIMIT 1')){
  console.error('请先使用默认本机地址完成初始化。')
  process.exit(1)
}
let mqtt
if(mqttPort){
  try{
    mqtt=await startMqtt({host,port:mqttPort,verify:(serial,token)=>s.verify('MQTT',serial,token),report:s.report,ack:s.ack,pending:s.pending})
    console.log('MQTT  mqtt://'+host+':'+mqtt.port)
  }catch(e){console.warn('MQTT 启动失败，请检查端口：',e.message)}
}
const app=createApp(s,mqtt,host)
const {video,modbus,recordings}=app.locals.integrations
const server=app.listen(port,host)
try{
  await once(server,'listening')
}catch(e){
  console.error('管理服务启动失败，请检查地址与端口：',e.message)
  await mqtt?.close()
  process.exit(1)
}
modbus.start()
console.log('物联网平台  http://'+host+':'+port)
console.log('数据目录    '+dir+'\n按 Ctrl+C 停止服务。')
function cleanup(){
  const now=Date.now()
  s.run('DELETE FROM sessions WHERE expires<?',now)
  s.run('DELETE FROM samples WHERE ts<?',now-30*86400000)
  s.expire()
}
cleanup()
const stopFile=join(dir,'stop.request')
rmSync(stopFile,{force:true})
const checkStop=setInterval(()=>{
  if(existsSync(stopFile)){
    rmSync(stopFile,{force:true})
    shutdown().catch(e=>{console.error(e);process.exitCode=1})
  }
},600)
const purge=setInterval(cleanup,3600000)
const sim=setInterval(()=>{try{tick(s)}catch(e){console.error(e.message)}},3000)
let stopping=false
async function shutdown(){
  if(stopping)return
  stopping=true
  clearInterval(checkStop)
  clearInterval(sim)
  clearInterval(purge)
  const drained=new Promise(resolve=>server.close(resolve))
  await Promise.all([mqtt?.close(),modbus.close(),recordings.close()])
  await video.close()
  await drained
  s.db.close()
}
process.once('SIGINT',shutdown)
process.once('SIGTERM',shutdown)

