import {DatabaseSync} from 'node:sqlite'
import {randomBytes,createHash} from 'node:crypto'

export const secret = () => randomBytes(32).toString('base64url')
export const hash = s => createHash('sha256').update(s).digest('hex')
export const check = (ok,message='参数错误',status=400) => {
  if(!ok) throw Object.assign(new Error(message),{status})
}
export function str(value,max=60,required=true){
  if(!required && value==null) return ''
  check(typeof value==='string' && (!required || value.trim()) && value.trim().length<=max,
    '请检查必填项和文字长度（最多 '+max+' 个字符）')
  return value.trim()
}
export const validValue = (field,v) => field && (field.type==='boolean' ? typeof v==='boolean' : Number.isFinite(v))
export const comparisons = {'>':(a,b)=>a>b,'<':(a,b)=>a<b,'>=':(a,b)=>a>=b,'<=':(a,b)=>a<=b,'==':(a,b)=>a===b}
const parse = JSON.parse, json = JSON.stringify
const product = p => ({...p,fields:parse(p.fields),demo:!!p.demo})
const rule = r => ({...r,threshold:parse(r.threshold),enabled:!!r.enabled})
const command = c => ({...c,value:parse(c.value)})

export function openStore(path){
  const db=new DatabaseSync(path)
  db.exec(`
    PRAGMA foreign_keys=ON;
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY AUTOINCREMENT,username TEXT UNIQUE COLLATE NOCASE,role TEXT,password TEXT);
    CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,userId INTEGER REFERENCES users ON DELETE CASCADE,expires INTEGER);
    CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY,ts INTEGER,username TEXT,action TEXT,detail TEXT);
    CREATE TABLE IF NOT EXISTS products(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT UNIQUE,description TEXT,fields TEXT,demo INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS devices(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT,serial TEXT UNIQUE,productId INTEGER REFERENCES products,
      location TEXT,protocol TEXT,token TEXT,lastSeen INTEGER,latest TEXT DEFAULT '{}',demo INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS samples(id INTEGER PRIMARY KEY,deviceId INTEGER REFERENCES devices ON DELETE CASCADE,ts INTEGER,payload TEXT);
    CREATE INDEX IF NOT EXISTS byDevice ON samples(deviceId,ts);
    CREATE INDEX IF NOT EXISTS byTime ON samples(ts);
    CREATE TABLE IF NOT EXISTS rules(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT,productId INTEGER REFERENCES products,key TEXT,op TEXT,threshold TEXT,level TEXT,enabled INTEGER);
    CREATE TABLE IF NOT EXISTS active(ruleId INTEGER REFERENCES rules ON DELETE CASCADE,deviceId INTEGER REFERENCES devices ON DELETE CASCADE,PRIMARY KEY(ruleId,deviceId));
    CREATE TABLE IF NOT EXISTS alerts(id INTEGER PRIMARY KEY AUTOINCREMENT,deviceId INTEGER REFERENCES devices ON DELETE CASCADE,
      ruleId INTEGER,name TEXT,key TEXT,value TEXT,op TEXT,threshold TEXT,level TEXT,createdAt INTEGER,handledAt INTEGER,handledBy TEXT);
    CREATE TABLE IF NOT EXISTS commands(id INTEGER PRIMARY KEY AUTOINCREMENT,deviceId INTEGER REFERENCES devices ON DELETE CASCADE,
      key TEXT,value TEXT,status TEXT,createdAt INTEGER,expiresAt INTEGER,finishedAt INTEGER,message TEXT DEFAULT '',username TEXT);
    CREATE INDEX IF NOT EXISTS queue ON commands(deviceId,status);
    CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value INTEGER);
    INSERT OR IGNORE INTO settings VALUES('simulation',0),('timeout',180);
  `)
  const run=(sql,...args)=>db.prepare(sql).run(...args)
  const get=(sql,...args)=>db.prepare(sql).get(...args)
  const all=(sql,...args)=>db.prepare(sql).all(...args)
  function tx(fn){
    db.exec('BEGIN IMMEDIATE')
    try {const result=fn(); db.exec('COMMIT');return result}
    catch(e){db.exec('ROLLBACK');throw e}
  }
  const setting=k=>get('SELECT value FROM settings WHERE key=?',k).value
  const audit=(username,action,detail='')=>run('INSERT INTO audit(ts,username,action,detail) VALUES(?,?,?,?)',Date.now(),username,action,String(detail))
  function find(table,id){
    check(/^[1-9]\d*$/.test(String(id)),'无效编号')
    const row=get('SELECT * FROM '+table+' WHERE id=?',Number(id))
    check(row,'记录不存在',404)
    return row
  }
  const fieldsOf=id=>parse(find('products',id).fields)
  function saveProduct({name,description,fields},id){
    name=str(name); description=str(description,300,false)
    check(Array.isArray(fields)&&fields.length>=1&&fields.length<=32,'模型需要 1 至 32 个属性')
    const keys=new Set()
    const clean=fields.map(f=>{
      check(f&&typeof f.key==='string'&&/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(f.key)&&!['constructor','prototype'].includes(f.key)&&!keys.has(f.key),'属性标识不合法或重复')
      keys.add(f.key)
      check(['number','boolean'].includes(f.type),'属性类型不支持')
      return {key:f.key,name:str(f.name),type:f.type,unit:str(f.unit,16,false),writable:f.writable===true}
    })
    check(!get('SELECT id FROM products WHERE name=? AND id<>?',name,id||0),'产品名称已存在')
    if(id){
      const old=product(find('products',id))
      if(old.demo) check(json(old.fields)===json(clean),'模拟产品模型固定')
      for(const f of old.fields){
        const next=clean.find(n=>n.key===f.key)
        if(!next||next.type!==f.type){
          check(!get('SELECT 1 FROM devices WHERE productId=?',id)&&!get('SELECT 1 FROM rules WHERE productId=? AND key=?',id,f.key),'请先解除关联设备或规则，再修改属性标识或类型')
        }
        if(f.writable&&!next?.writable) check(!get("SELECT 1 FROM commands c JOIN devices d ON d.id=c.deviceId WHERE d.productId=? AND c.key=? AND c.status='pending' AND c.expiresAt>?",id,f.key,Date.now()),'该属性仍有待执行指令')
      }
      run('UPDATE products SET name=?,description=?,fields=? WHERE id=?',name,description,json(clean),id)
    }else id=run('INSERT INTO products(name,description,fields) VALUES(?,?,?)',name,description,json(clean)).lastInsertRowid
    return {id:Number(id)}
  }
  function addDevice({name,serial,productId,location,protocol},demo=false){
    serial=str(serial,64)
    check(/^[A-Za-z0-9_-]+$/.test(serial),'设备编号仅允许字母、数字、短横线和下划线')
    check(!get('SELECT 1 FROM devices WHERE serial=?',serial),'设备编号已存在')
    check(['MQTT','HTTP','Modbus'].includes(protocol),'协议不支持')
    const p=find('products',productId)
    const token=secret()
    const id=run('INSERT INTO devices(name,serial,productId,location,protocol,token,demo) VALUES(?,?,?,?,?,?,?)',
      str(name),serial,p.id,str(location,100,false),protocol,hash(token),Number(demo)).lastInsertRowid
    return protocol==='Modbus'?{id}:{id,token}
  }
  function saveRule({name,productId,key,op,threshold,level,enabled},id){
    const f=fieldsOf(productId).find(f=>f.key===key)
    check(validValue(f,threshold)&&Object.hasOwn(comparisons,op)&&(f.type==='number'||op==='=='),'请检查属性、比较条件和阈值')
    check(['warning','critical'].includes(level)&&typeof enabled==='boolean','告警等级或启用状态错误')
    const values=[str(name),Number(productId),key,op,json(threshold),level,Number(enabled)]
    if(id){
      const old=find('rules',id)
      run('UPDATE rules SET name=?,productId=?,key=?,op=?,threshold=?,level=?,enabled=? WHERE id=?',...values,id)
      if(!enabled||old.key!==key||old.op!==op||old.threshold!==json(threshold)||old.productId!==Number(productId))run('DELETE FROM active WHERE ruleId=?',id)
    }else id=run('INSERT INTO rules(name,productId,key,op,threshold,level,enabled) VALUES(?,?,?,?,?,?,?)',...values).lastInsertRowid
    return {id:Number(id)}
  }
  const lookup=serial=>get('SELECT * FROM devices WHERE serial=?',serial)
  const verify=(protocol,serial,token)=>{
    const d=lookup(serial)
    return !!d&&!d.demo&&d.protocol===protocol&&typeof token==='string'&&hash(token)===d.token
  }
  let onTelemetry=null
  function bindTelemetry(fn){onTelemetry=fn}
  function report(serial,values,ts=Date.now()){
    const d=lookup(serial)
    check(d,'设备不存在',404)
    check(values&&typeof values==='object'&&!Array.isArray(values)&&Object.keys(values).length,'上报内容应为非空属性对象')
    const fields=fieldsOf(d.productId)
    for(const [key,v] of Object.entries(values)) check(validValue(fields.find(f=>f.key===key),v),'未知属性或类型错误：'+key)
    const published=tx(()=>{
      run('INSERT INTO samples(deviceId,ts,payload) VALUES(?,?,?)',d.id,ts,json(values))
      run('UPDATE devices SET lastSeen=?,latest=? WHERE id=?',ts,json({...parse(d.latest),...values}),d.id)
      for(const r of all('SELECT * FROM rules WHERE enabled=1 AND productId=?',d.productId)){
        if(!Object.hasOwn(values,r.key)) continue
        const value=values[r.key]
        if(comparisons[r.op](value,parse(r.threshold))){
          const added=run('INSERT OR IGNORE INTO active VALUES(?,?)',r.id,d.id)
          if(added.changes)run('INSERT INTO alerts(deviceId,ruleId,name,key,value,op,threshold,level,createdAt) VALUES(?,?,?,?,?,?,?,?,?)',
            d.id,r.id,r.name,r.key,json(value),r.op,r.threshold,r.level,ts)
        }else run('DELETE FROM active WHERE ruleId=? AND deviceId=?',r.id,d.id)
      }
      return onTelemetry?.(d,values,ts)
    })
    // 只有入库成功后才通知 MQTT 客户端。
    published?.()
    return {ok:true,ts}
  }
  const expire=()=>run("UPDATE commands SET status='expired',finishedAt=expiresAt WHERE status='pending' AND expiresAt<=?",Date.now())
  const pending=serial=>all("SELECT id,key,value,createdAt,expiresAt FROM commands WHERE deviceId=(SELECT id FROM devices WHERE serial=?) AND status='pending' AND expiresAt>? ORDER BY id",serial,Date.now()).map(command)
  function enqueue({deviceId,key,value},username){
    const d=find('devices',deviceId)
    const f=fieldsOf(d.productId).find(f=>f.key===key)
    check(f?.writable && validValue(f,value),'属性不可写或指令值类型错误')
    check(pending(d.serial).length<50,'该设备待执行指令已达上限')
    const createdAt=Date.now(),expiresAt=createdAt+300000
    const id=run("INSERT INTO commands(deviceId,key,value,status,createdAt,expiresAt,username) VALUES(?,?,?,'pending',?,?,?)",d.id,key,json(value),createdAt,expiresAt,username).lastInsertRowid
    return {d,cmd:{id,key,value,createdAt,expiresAt}}
  }
  function ack(serial,id,ok,message){
    check(Number.isSafeInteger(id)&&typeof ok==='boolean','回执格式错误')
    const now=Date.now()
    const result=run("UPDATE commands SET status=?,message=?,finishedAt=? WHERE id=? AND deviceId=(SELECT id FROM devices WHERE serial=?) AND status='pending' AND expiresAt>?",
      ok?'success':'failed',str(message,200,false),now,id,serial,now)
    if(!result.changes && get('SELECT 1 FROM commands WHERE id=? AND deviceId=(SELECT id FROM devices WHERE serial=?) AND status=?',id,serial,ok?'success':'failed')) return {ok:true}
    check(result.changes,'指令不存在、已处理或已过期',409)
    return {ok:true}
  }
  function state(hours=24){
    expire()
    const now=Date.now(),timeout=setting('timeout')
    const start=new Date(now).setHours(0,0,0,0)
    const step=hours*3600000/24
    const since=now-24*step
    const trend=Array.from({length:24},(_,i)=>({ts:since+i*step,count:0,devices:0}))
    for(const row of all('SELECT CAST((ts-?)/? AS INTEGER) AS bucket,count(*) AS count,count(distinct deviceId) AS devices FROM samples WHERE ts>=? AND ts<? GROUP BY bucket',since,step,since,now)){
      Object.assign(trend[row.bucket],{count:row.count,devices:row.devices})
    }
    return {
      timeout,simulation:!!setting('simulation'),now,trend,
      today:get('SELECT count(*) n FROM samples WHERE ts>=?',start).n,
      open:get('SELECT count(*) n FROM alerts WHERE handledAt IS NULL').n,
      products:all('SELECT * FROM products ORDER BY id DESC').map(product),
      devices:all('SELECT id,name,serial,productId,location,protocol,lastSeen,latest,demo FROM devices ORDER BY lastSeen DESC,id DESC').map(({latest,...d})=>({...d,demo:!!d.demo,values:parse(latest),online:!!d.lastSeen&&now-d.lastSeen<=timeout*1000})),
      rules:all('SELECT * FROM rules ORDER BY id DESC').map(rule),
      pendingAlerts:all('SELECT * FROM alerts WHERE handledAt IS NULL ORDER BY createdAt DESC,id DESC LIMIT 500').map(a=>({...a,value:parse(a.value),threshold:parse(a.threshold)})),
      alerts:all('SELECT * FROM alerts ORDER BY createdAt DESC,id DESC LIMIT 500').map(a=>({...a,value:parse(a.value),threshold:parse(a.threshold)})),
      commands:all('SELECT * FROM commands ORDER BY id DESC LIMIT 500').map(command)
    }
  }
  return {db,all,get,run,tx,bindTelemetry,find,setting,audit,saveProduct,addDevice,saveRule,report,verify,enqueue,ack,pending,state,expire}
}

