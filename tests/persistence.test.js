import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,readdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
import {createApp} from '../server/app.js'
import {openStore} from '../server/store.js'

test('在线备份可打开，保留设备历史，清除登录会话并取消待执行指令，原库不变', t=>{
  const dir=mkdtempSync(join(tmpdir(),'iot-test-'))
  const dest=join(dir,'snapshots')
  const path=join(dir,'platform.db')
  const s=openStore(path)
  let snapshot
  t.after(()=>{
    snapshot?.db.close()
    s.db.close()
    rmSync(dir,{force:true,recursive:true})
  })
  const p=s.saveProduct({name:'泵站',fields:[{key:'pump',name:'开关',type:'boolean',writable:true}]})
  const d=s.addDevice({name:'一号泵',productId:p.id,serial:'P1',protocol:'HTTP'})
  s.report('P1',{pump:true})
  s.enqueue({key:'pump',deviceId:d.id,value:false},'admin')
  createApp(s,null)
  const now=Date.now()
  s.run(`INSERT INTO ota_jobs(deviceId,serial,deviceName,productName,version,sha256,bytes,status,createdAt,expiresAt,updatedAt,username)
         VALUES(?,'P1','一号泵','泵站','1.0','test',4,'verified',?,?,?,'admin')`,d.id,now,now+60000,now)
  const src=s.addDevice({name:'二号泵',productId:p.id,serial:'P2',protocol:'HTTP'})
  for(const a of [{type:'alert',name:'告警',level:'warning'},{type:'command',deviceId:d.id,key:'pump',value:true}]){
    s.run(`INSERT INTO flows(name,deviceId,mode,conditions,actions,enabled,cooldown,matched)
           VALUES(?,?,'all',?,?,1,60,1)`,a.type,src.id,JSON.stringify([{key:'pump',op:'==',threshold:false}]),JSON.stringify([a]))
  }
  s.run("INSERT INTO users(username,role) VALUES('a','admin')")
  s.run("INSERT INTO sessions VALUES('test-session',1,?)",Date.now()+60000)
  execFileSync(process.execPath,['server/backup.js'],{env:{...process.env,IOT_DATA:dir,IOT_BACKUPS:dest},windowsHide:true})
  snapshot=openStore(join(dest,readdirSync(dest).find(f=>f.endsWith('.db'))))
  assert.equal(snapshot.get('SELECT count(*) n FROM samples').n,1)
  assert.equal(snapshot.state().devices.find(device=>device.id===d.id).values.pump,true)
  assert.equal(snapshot.state().commands[0].status,'expired')
  assert.equal(snapshot.get('SELECT count(*) n FROM sessions').n,0)
  assert.equal(snapshot.get('SELECT status FROM ota_jobs').status,'cancelled')
  assert.equal(s.get('SELECT status FROM ota_jobs').status,'verified')
  assert.equal(snapshot.get("SELECT enabled FROM flows WHERE name='command'").enabled,0)
  assert.equal(snapshot.get("SELECT enabled FROM flows WHERE name='alert'").enabled,1)
  assert.equal(s.get('SELECT count(*) n FROM flows WHERE enabled=1').n,2)
  assert.equal(s.pending('P1').length,1)
  assert.equal(s.get('SELECT count(*) n FROM sessions').n,1)
})
