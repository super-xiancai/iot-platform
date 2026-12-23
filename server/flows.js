import {check,comparisons,str,validValue} from './store.js'

const encode=JSON.stringify
const unpack=row=>({...row,enabled:!!row.enabled,conditions:JSON.parse(row.conditions),actions:JSON.parse(row.actions)})
const evaluate=(flow,values)=>{
  const results=flow.conditions.map(c=>comparisons[c.op](values[c.key],c.threshold))
  return {results,matched:flow.mode==='all'?results.every(Boolean):results.some(Boolean)}
}
const commandTargets=flow=>flow.actions.filter(a=>a.type==='command').map(a=>a.deviceId)

export function createFlows(s,mqtt){
  s.db.exec(`
    CREATE TABLE IF NOT EXISTS flows(
      id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 1,
      deviceId INTEGER NOT NULL REFERENCES devices ON DELETE CASCADE,mode TEXT,conditions TEXT,actions TEXT,
      enabled INTEGER NOT NULL DEFAULT 0,cooldown INTEGER,updatedAt INTEGER,lastRun INTEGER,matched INTEGER DEFAULT 0);
    CREATE INDEX IF NOT EXISTS flow_source ON flows(deviceId,enabled);
    CREATE TABLE IF NOT EXISTS flow_logs(
      id INTEGER PRIMARY KEY,flowId INTEGER,name TEXT,ts INTEGER,status TEXT,message TEXT);
    CREATE TABLE IF NOT EXISTS flow_alerts(
      alertId INTEGER PRIMARY KEY REFERENCES alerts ON DELETE CASCADE,flowId INTEGER,name TEXT,summary TEXT);
    CREATE TRIGGER IF NOT EXISTS flow_permission_changed AFTER UPDATE OF fields ON products BEGIN
      UPDATE flows SET enabled=0,matched=0,revision=revision+1,updatedAt=unixepoch()*1000
        WHERE enabled=1 AND EXISTS(
          SELECT 1 FROM json_each(flows.actions) a JOIN devices d ON d.id=json_extract(a.value,'$.deviceId')
          WHERE d.productId=NEW.id AND NOT EXISTS(
            SELECT 1 FROM json_each(NEW.fields) f
             WHERE json_extract(f.value,'$.key')=json_extract(a.value,'$.key') AND json_extract(f.value,'$.writable')=1
          )
        );
    END;
    CREATE TRIGGER IF NOT EXISTS flow_target_deleted BEFORE DELETE ON devices BEGIN
      UPDATE flows SET enabled=0,matched=0,revision=revision+1,updatedAt=unixepoch()*1000
      WHERE id IN (SELECT f.id FROM flows f,json_each(f.actions) a
        WHERE json_extract(a.value,'$.deviceId')=OLD.id);
    END;
  `)
  // 改动点表后，同一属性可能来自另一台设备或另一个地址，控制动作需重新确认。
  for(const [event,ref] of [['INSERT','NEW'],['UPDATE','NEW'],['DELETE','OLD']]){
    s.db.exec(`CREATE TRIGGER IF NOT EXISTS flow_modbus_${event} AFTER ${event} ON modbus BEGIN
      UPDATE flows SET enabled=0,matched=0,revision=revision+1,updatedAt=unixepoch()*1000
        WHERE deviceId=${ref}.deviceId AND EXISTS(
          SELECT 1 FROM json_each(flows.actions) WHERE json_extract(value,'$.type')='command'
        );
    END;`)
  }
  const field=(device,key)=>JSON.parse(s.find('products',device.productId).fields).find(f=>f.key===key)
  const getDevice=id=>s.get('SELECT * FROM devices WHERE id=?',id)
  function checkTarget(source,action){
    const d=getDevice(action.deviceId)
    check(d,'联动目标已删除，请更换设备')
    check(d.id!==source.id,'不能联动触发设备自身')
    check(['MQTT','HTTP'].includes(d.protocol),'编排不能自动写入 Modbus 设备')
    check(!source.demo||d.demo,'模拟设备只能控制模拟设备')
    if(source.protocol==='Modbus'&&!d.demo){
      const channel=s.get('SELECT config FROM modbus WHERE deviceId=?',source.id)
      const cfg=channel&&JSON.parse(channel.config)
      check(cfg&&(cfg.mode==='rtu'||(cfg.mode==='tcp'&&cfg.host&&cfg.host!=='127.0.0.1')),
        '未配置或本机联调的 Modbus 源只能联动模拟设备')
    }
    const f=field(d,action.key)
    check(f?.writable&&validValue(f,action.value),'目标属性不可写或下发值类型不符')
    return d
  }
  function normalize(input){
    const {deviceId,mode,conditions,actions,cooldown,enabled=false}=input
    check(Number.isSafeInteger(deviceId),'请选择触发设备')
    const d=s.find('devices',deviceId)
    check(['all','any'].includes(mode),'条件模式错误')
    check(typeof enabled==='boolean'&&Number.isInteger(cooldown)&&cooldown>=10&&cooldown<=86400,'冷却时间需为 10 至 86400 秒的整数')
    check(Array.isArray(conditions)&&conditions.length>=1&&conditions.length<=8,'请配置 1 至 8 个条件')
    check(Array.isArray(actions)&&actions.length>=1&&actions.length<=5,'请配置 1 至 5 个动作')
    const cleanConditions=conditions.map(c=>{
      check(c&&typeof c.key==='string'&&typeof c.op==='string'&&Object.hasOwn(comparisons,c.op),'条件格式错误')
      const f=field(d,c.key)
      check(validValue(f,c.threshold)&&(f.type==='number'||c.op==='=='),'触发条件与设备属性不匹配')
      return {key:c.key,op:c.op,threshold:c.threshold}
    })
    const seen=new Set()
    const cleanActions=actions.map(a=>{
      check(a&&['alert','command'].includes(a.type),'不支持的执行动作')
      if(a.type==='alert'){
        check(!seen.has('alert')&&['critical','warning'].includes(a.level),'仅可配置一条告警，请检查级别')
        seen.add('alert')
        return {type:'alert',name:str(a.name),level:a.level}
      }
      check(Number.isSafeInteger(a.deviceId)&&typeof a.key==='string','请指定联动设备和属性')
      checkTarget(d,a)
      const key=a.deviceId+'/'+a.key
      check(!seen.has(key),'同一目标属性不可重复下发')
      seen.add(key)
      return {type:'command',deviceId:a.deviceId,key:a.key,value:a.value}
    })
    return {deviceId,mode,cooldown,enabled,conditions:cleanConditions,actions:cleanActions}
  }

  // 从新动作的目标设备出发，如果沿已启用的联动可以回到源设备，就拒绝启用。
  function noCycles(flow,id){
    const graph=new Map()
    for(const row of s.all('SELECT deviceId,actions,conditions FROM flows WHERE enabled=1 AND id<>?',id)){
      const edges=graph.get(row.deviceId)||[]
      edges.push(...commandTargets(unpack(row)))
      graph.set(row.deviceId,edges)
    }
    const seen=new Set(),queue=commandTargets(flow)
    while(queue.length){
      const next=queue.pop()
      check(next!==flow.deviceId,'此编排会形成循环控制，请检查已有联动',409)
      if(seen.has(next))continue
      seen.add(next)
      for(const n of graph.get(next)||[])queue.push(n)
    }
  }
  function log(flow,status,message){
    s.run('INSERT INTO flow_logs(flowId,name,ts,status,message) VALUES(?,?,?,?,?)',flow.id,flow.name,Date.now(),status,message)
    // 历史保留最近 5000 次，列表只返回最近 100 次。
    s.run('DELETE FROM flow_logs WHERE id <= (SELECT max(id)-5000 FROM flow_logs)')
  }
  const online=d=>d.lastSeen&&Date.now()-d.lastSeen<=s.setting('timeout')*1000&&(!d.demo||s.setting('simulation'))
  function alert(flow,values,a,ts,results){
    const c=flow.conditions[results.findIndex(Boolean)]
    const summary=flow.conditions.map(x=>x.key+' '+x.op+' '+x.threshold+'（实测 '+values[x.key]+'）').join(flow.mode==='all'?' 且 ':' 或 ')
    const id=s.run('INSERT INTO alerts(deviceId,ruleId,name,key,value,op,threshold,level,createdAt) VALUES(?,NULL,?,?,?,?,?,?,?)',
      flow.deviceId,a.name,c.key,encode(values[c.key]),c.op,encode(c.threshold),a.level,ts).lastInsertRowid
    s.run('INSERT INTO flow_alerts VALUES(?,?,?,?)',id,flow.id,flow.name,summary)
    return '已生成告警 #'+id+' '+a.name
  }
  const destination=a=>a.deviceId+'/'+a.key
  function plan(flow,values,now){
    // 不拼接不同时刻的读数。部分上报也不会重置已经触发的条件。
    if(flow.conditions.some(c=>!Object.hasOwn(values,c.key)))return
    const {matched,results}=evaluate(flow,values)
    if(matched===!!flow.matched)return
    s.run('UPDATE flows SET matched=? WHERE id=?',Number(matched),flow.id)
    if(!matched)return
    if(flow.lastRun!=null&&now-flow.lastRun<flow.cooldown*1000){
      log(flow,'skipped','条件再次满足，仍在冷却期，本次未执行')
      return
    }
    return {flow,results}
  }
  function runFlow({flow,results},d,values,ts,now,planned,issued){
    s.run('UPDATE flows SET lastRun=? WHERE id=?',now,flow.id)
    const messages=[]
    let ok=0,failed=0
    for(const a of flow.actions){
      if(a.type==='alert'){
        messages.push(alert(flow,values,a,ts,results));ok++
        continue
      }
      try{
        const dest=checkTarget(d,a)
        const intent=planned.get(destination(a))
        if(intent.conflict){
          messages.push(dest.name+' · '+a.key+' 的联动值冲突，同次上报的该项指令全部跳过')
          failed++
          continue
        }
        if(intent.commandId){
          messages.push('相同动作已合并至指令 #'+intent.commandId+' → '+dest.name+' · '+a.key)
          ok++
          continue
        }
        if(!online(dest)){
          messages.push(dest.name+' 不在线，已跳过 '+a.key)
          continue
        }
        const {cmd}=s.enqueue(a,'编排 #'+flow.id)
        issued.push({dest,cmd,intent})
        messages.push('指令 #'+cmd.id+' → '+dest.name+' · '+a.key+' = '+a.value+'，等待设备回执')
        ok++
      }catch(e){
        if(!e.status)throw e
        failed++
        messages.push('未下发 '+a.key+'，'+e.message)
      }
    }
    const status=ok===flow.actions.length?'success':ok?'partial':failed?'failed':'skipped'
    log(flow,status,messages.join('；'))
  }
  s.bindTelemetry((d,values,ts)=>{
    const pushes=[],ready=[],planned=new Map(),now=Date.now()
    const disable=row=>{
      log(row,'failed','编排执行异常，已撤销本次动作并停用，请重新检查配置')
      s.run('UPDATE flows SET enabled=0,revision=revision+1 WHERE id=?',row.id)
    }
    // 先收集本次上报真正触发的动作，再判断多条编排是否会写入矛盾的值。
    for(const row of s.all('SELECT * FROM flows WHERE deviceId=? AND enabled=1 ORDER BY id',d.id)){
      try{
        const job=plan(unpack(row),values,now)
        if(!job)continue
        for(const a of job.flow.actions){
          if(a.type!=='command')continue
          const key=destination(a),prior=planned.get(key)
          if(!prior)planned.set(key,{value:a.value})
          else if(prior.value!==a.value)prior.conflict=true
        }
        ready.push(job)
      }catch{disable(row)}
    }
    for(const job of ready){
      const issued=[]
      s.db.exec('SAVEPOINT flow_action')
      try{
        runFlow(job,d,values,ts,now,planned,issued)
        s.db.exec('RELEASE flow_action')
      }catch{
        s.db.exec('ROLLBACK TO flow_action; RELEASE flow_action')
        disable(job.flow)
        continue
      }
      for(const {dest,cmd,intent} of issued){
        intent.commandId=cmd.id
        if(!dest.demo&&dest.protocol==='MQTT')pushes.push({serial:dest.serial,cmd})
      }
    }
    return ()=>{
      for(const {serial,cmd} of pushes){
        try{mqtt?.push(serial,cmd)}catch{console.warn('MQTT 编排指令等待重连',cmd.id)}
      }
    }
  })

  function state(state){
    const flows=s.all('SELECT * FROM flows ORDER BY id DESC').map(unpack)
    const flowLogs=s.all('SELECT * FROM flow_logs ORDER BY id DESC LIMIT 100')
    const alerts=[...state.alerts,...state.pendingAlerts].filter(a=>a.ruleId===null)
    if(alerts.length){
      const ids=[...new Set(alerts.map(a=>a.id))]
      const info=new Map(s.all('SELECT * FROM flow_alerts WHERE alertId IN ('+ids.map(()=>'?').join(',')+')',...ids).map(a=>[a.alertId,a]))
      for(const a of alerts)a.flow=info.get(a.id)
    }
    return {flows,flowLogs}
  }
  function current(req){
    const old=s.find('flows',req.params.id)
    check(req.body.revision===old.revision,'编排已被修改，请刷新后重试',409)
    return old
  }
  function save(req,res){
    const old=req.params.id?current(req):null
    const body=req.body
    if(old&&body.enabled===false&&Object.keys(body).every(k=>['enabled','revision'].includes(k))){
      s.run('UPDATE flows SET enabled=0,matched=0,revision=revision+1,updatedAt=? WHERE id=?',Date.now(),old.id)
      req.log('停用编排','#'+old.id+' '+old.name)
      return res.json({id:old.id,revision:old.revision+1})
    }
    const name=str(body.name)
    const flow=normalize(body)
    const {enabled,deviceId,mode,cooldown,conditions,actions}=flow
    if(enabled){
      noCycles(flow,old?.id||0)
      if(commandTargets(flow).some(id=>!getDevice(id).demo)){
        check(body.confirmControl===true,'启用前请确认真实设备控制动作',409)
      }
    }
    const args=[name,deviceId,mode,encode(conditions),encode(actions),cooldown,Number(enabled),Date.now()]
    let id=old?.id
    if(old){
      const reset=!enabled||!old.enabled||old.deviceId!==deviceId||old.mode!==mode||old.conditions!==args[3]
      s.run('UPDATE flows SET name=?,deviceId=?,mode=?,conditions=?,actions=?,cooldown=?,enabled=?,updatedAt=?,revision=revision+1,matched=? WHERE id=?',
        ...args,reset?0:old.matched,id)
    }else{
      id=s.run('INSERT INTO flows(name,deviceId,mode,conditions,actions,cooldown,enabled,updatedAt) VALUES(?,?,?,?,?,?,?,?)',...args).lastInsertRowid
    }
    req.log(enabled?'启用编排':old?'更新并停用编排':'新建编排','#'+id+' '+name)
    res.json({id,revision:(old?.revision||0)+1})
  }
  function mount(api){
    api.use('/flows',(req,res,next)=>{check(req.user.role==='admin','需要管理员权限',403);next()})
    api.post('/flows/test',(req,res)=>{
      const flow=normalize(req.body)
      const values=req.body.values
      check(values&&typeof values==='object'&&!Array.isArray(values),'请填写试算值')
      for(const c of flow.conditions){
        check(Object.hasOwn(values,c.key)&&typeof values[c.key]===typeof c.threshold&&
          (typeof c.threshold!=='number'||Number.isFinite(values[c.key])),'请补全试算属性 '+c.key)
      }
      const {matched,results}=evaluate(flow,values)
      const messages=flow.actions.map(a=>{
        if(!matched)return '未满足条件，不执行'
        if(a.type==='alert')return '将生成告警「'+a.name+'」'
        const dest=getDevice(a.deviceId)
        return dest.name+' · '+a.key+' = '+a.value+(online(dest)?'（拟下发）':'（当前离线，将跳过）')
      })
      res.json({matched,results,messages})
    })
    api.post('/flows',save)
    api.put('/flows/:id',save)
    api.delete('/flows/:id',(req,res)=>{
      const row=current(req)
      s.run('DELETE FROM flows WHERE id=?',row.id)
      req.log('删除编排','#'+row.id+' '+row.name)
      res.json({ok:true})
    })
  }
  return {mount,state}
}
