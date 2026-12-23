// 模拟设备仅写入本地数据库，不建立外部连接。
const model = [
  {name:'环境监测终端',key:'temperature',label:'温度',unit:'℃',actuator:'fan',control:'风机',base:25,span:6,threshold:30},
  {name:'智能配电柜',key:'current',label:'电流',unit:'A',actuator:'power',control:'电源',base:15,span:5,threshold:19},
  {name:'供水监测终端',key:'pressure',label:'水压',unit:'kPa',actuator:'pump',control:'水泵',base:280,span:35,threshold:312}
]
const places=['一号车间','二号车间','装配区','成品仓库','动力站','测试车间']
function reading(index,ts,prior={}){
  const m=model[index%3]
  const wave=Math.sin(ts/1800000+index*1.43)
  const values={
    [m.key]:Math.round(10*(m.base+m.span*(wave+0.08*Math.sin(ts/110000))))/10,
    [m.actuator]:prior[m.actuator]??true
  }
  if(index%3===0) values.humidity=Math.round(55+10*Math.sin(ts/960000+index))
  return values
}
export function seed(s){
  const now=Date.now()
  const products=model.map((m,i)=>{
    const fields=[{key:m.key,name:m.label,type:'number',unit:m.unit},
      {key:m.actuator,name:m.control,type:'boolean',writable:true}]
    if(!i) fields.push({key:'humidity',name:'湿度',type:'number',unit:'%'})
    let name=m.name+' · 模拟', suffix=1
    while(s.get('SELECT 1 FROM products WHERE name=?',name))name=m.name+' · 模拟 '+(++suffix)
    const {id}=s.saveProduct({name,description:'用于测试告警和控制的模拟设备',fields})
    s.run('UPDATE products SET demo=1 WHERE id=?',id)
    s.saveRule({name:m.label+'超限',productId:id,key:m.key,op:'>',threshold:m.threshold,level:i===1?'critical':'warning',enabled:true})
    return id
  })
  const insert=s.db.prepare('INSERT INTO samples(deviceId,ts,payload) VALUES(?,?,?)')
  const recent=[]
  for(let i=0;i<12;i++){
    let prefix='SIM-', n=1
    const code=String(i+1).padStart(3,'0')
    while(s.get('SELECT 1 FROM devices WHERE serial=?',prefix+code))prefix='SIM-'+(++n)+'-'
    const serial=prefix+code
    const {id}=s.addDevice({name:['温湿度传感器','配电监测仪','水压传感器'][i%3]+' '+serial.slice(-2),location:places[Math.floor(i/2)],productId:products[i%3],serial,protocol:i%4?'MQTT':'HTTP'},true)
    let ts=now-86400000
    const end=now-(i>=10? (i-9)*6600000:0)
    let values
    while(ts<end){
      values=reading(i,ts)
      insert.run(id,ts,JSON.stringify(values))
      s.run('UPDATE devices SET lastSeen=?,latest=? WHERE id=?',ts,JSON.stringify(values),id)
      ts+=Math.round(43000+12500*Math.sin(ts/3700000)+6500*Math.cos(ts/1240000)+Math.random()*8000)
    }
    if(i<10){
      for(let n=50;n>=0;n--){
        const t=now-n*45000-i*1350
        recent.push({serial,t,values:reading(i,t)})
      }
    }
  }
  // 最近一段数据经过与实际接入相同的规则处理。
  s.run('DELETE FROM samples WHERE ts>=? AND deviceId IN (SELECT id FROM devices WHERE demo=1)',now-2265000)
  s.run("UPDATE settings SET value=1 WHERE key='simulation'")
  return recent.sort((a,b)=>a.t-b.t)
}
export function populate(s){
  const recent=s.tx(()=>seed(s))
  for(const {serial,values,t} of recent)s.report(serial,values,t)
}
export function tick(s,force=false){
  if(!s.setting('simulation')) return
  for(const d of s.all('SELECT * FROM devices WHERE demo=1')){
    const i=Number(d.serial.slice(-3))-1
    if(i>=10) continue
    const cmds=s.pending(d.serial)
    if(!force&&!cmds.length&&Date.now()-d.lastSeen<36000+i*1700)continue
    const values=reading(i,Date.now(),JSON.parse(d.latest))
    for(const c of cmds) values[c.key]=c.value
    s.report(d.serial,values)
    for(const c of cmds)s.ack(d.serial,c.id,true,'模拟设备已执行')
  }
}
export function removeDemo(s){
  s.tx(()=>{
    s.run("UPDATE settings SET value=0 WHERE key='simulation'")
    s.run('DELETE FROM devices WHERE demo=1')
    s.run('DELETE FROM rules WHERE productId IN (SELECT id FROM products WHERE demo=1 AND id NOT IN (SELECT productId FROM devices))')
    s.run('DELETE FROM products WHERE demo=1 AND id NOT IN (SELECT productId FROM devices)')
    s.run('UPDATE products SET demo=0 WHERE demo=1')
  })
}

