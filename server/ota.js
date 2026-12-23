import express from 'express'
import {check, hash, str} from './store.js'

const MAX_FILE = 16 * 1024 * 1024
const MAX_BYTES = 256 * 1024 * 1024
const MAX_VERSIONS = 256
const MAX_ACTIVE = 500
const ACTIVE = "('pending','downloading','verified')"
const isActive = job => ['pending','downloading','verified'].includes(job.status)
const validId = id => Number.isSafeInteger(id) && id > 0

// 只保存原始字节，所有任务由设备主动查询。主机不解包、不执行固件。
export function createOta(s) {
  s.db.exec(`
    CREATE TABLE IF NOT EXISTS ota_firmware(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      productId INTEGER REFERENCES products(id) ON DELETE SET NULL,
      productName TEXT NOT NULL, version TEXT NOT NULL, name TEXT NOT NULL,
      bytes INTEGER NOT NULL, sha256 TEXT NOT NULL, username TEXT NOT NULL,
      createdAt INTEGER NOT NULL, UNIQUE(productId,version)
    );
    CREATE TABLE IF NOT EXISTS ota_blobs(
      firmwareId INTEGER PRIMARY KEY REFERENCES ota_firmware(id) ON DELETE CASCADE,
      payload BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ota_jobs(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      firmwareId INTEGER REFERENCES ota_firmware(id) ON DELETE SET NULL,
      deviceId INTEGER REFERENCES devices(id) ON DELETE SET NULL,
      serial TEXT NOT NULL, deviceName TEXT NOT NULL, productName TEXT NOT NULL,
      version TEXT NOT NULL, sha256 TEXT NOT NULL, bytes INTEGER NOT NULL,
      status TEXT NOT NULL, progress INTEGER NOT NULL DEFAULT 0, message TEXT NOT NULL DEFAULT '',
      createdAt INTEGER NOT NULL, expiresAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
      username TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ota_active ON ota_jobs(deviceId)
      WHERE status IN ${ACTIVE};
    CREATE INDEX IF NOT EXISTS ota_version_jobs ON ota_jobs(firmwareId,status);
    CREATE TRIGGER IF NOT EXISTS ota_remove_device BEFORE DELETE ON devices BEGIN
      UPDATE ota_jobs SET status='cancelled',updatedAt=unixepoch()*1000,message='设备已删除'
        WHERE deviceId=OLD.id AND status IN ${ACTIVE};
    END;
  `)

  function expire() {
    const now=Date.now()
    s.run(`UPDATE ota_jobs SET status='expired',updatedAt=?,message='已过有效期'
      WHERE expiresAt<=? AND status IN ${ACTIVE}`,now,now)
  }
  function inventory() {
    return s.get('SELECT count(*) AS count, COALESCE(sum(bytes),0) AS used FROM ota_firmware')
  }
  function state(admin) {
    expire()
    const versions=s.all('SELECT * FROM ota_firmware ORDER BY id DESC')
    const active=s.all(`SELECT * FROM ota_jobs WHERE status IN ${ACTIVE} ORDER BY id DESC`)
    const history=s.all(`SELECT * FROM ota_jobs WHERE status NOT IN ${ACTIVE} ORDER BY id DESC LIMIT 500`)
    const jobs=[...active,...history].sort((a,b)=>b.id-a.id)
    if(!admin) {
      for(const item of [...versions,...jobs]) delete item.username
    }
    return {ota:{versions,jobs,activeCount:active.length,used:inventory().used,
      maxFile:MAX_FILE,maxBytes:MAX_BYTES,maxVersions:MAX_VERSIONS}}
  }
  function upload(req,res) {
    const {productId}=req.query
    const p=s.find('products',productId)
    check(!p.demo,'请为实际产品上传固件')
    const name=str(req.query.name,120)
    check(!/[\\/\x00-\x1f\x7f]/.test(name),'文件名不能包含路径或控制字符')
    const version=str(req.query.version,48)
    check(/^[A-Za-z0-9][A-Za-z0-9._+-]{0,47}$/.test(version),'版本号格式不正确')
    const payload=req.body
    check(Buffer.isBuffer(payload)&&payload.length>0&&payload.length<=MAX_FILE,'请提交 1 字节至 16 MiB 的原始文件')
    const sha256=hash(payload)
    check(req.query.sha256===sha256,'上传文件的 SHA-256 不匹配')
    const {used,count}=inventory()
    check(used+payload.length<=MAX_BYTES&&count<MAX_VERSIONS,'固件库容量已满，请先清理闲置版本',409)
    check(!s.get('SELECT 1 FROM ota_firmware WHERE productId=? AND version=?',p.id,version),'该产品已有同名版本',409)
    const id=s.tx(()=>{
      const id=s.run(`INSERT INTO ota_firmware(productId,productName,version,name,bytes,sha256,username,createdAt)
        VALUES(?,?,?,?,?,?,?,?)`,p.id,p.name,version,name,payload.length,sha256,req.user.username,Date.now()).lastInsertRowid
      s.run('INSERT INTO ota_blobs(firmwareId,payload) VALUES(?,?)',id,payload)
      req.log('上传固件',p.name+' · '+version+' · '+sha256.slice(0,12))
      return id
    })
    res.json({id,sha256})
  }
  function publish(req,res) {
    expire()
    const {firmwareId,deviceIds,hours,confirmed,sha256}=req.body||{}
    check(validId(firmwareId),'请选择固件')
    const f=s.find('ota_firmware',firmwareId)
    check(confirmed===true&&sha256===f.sha256,'请确认固件摘要、设备兼容性及发布范围')
    check(f.productId!=null,'原产品已删除，无法发布该版本',409)
    const product=s.find('products',f.productId)
    check(!product.demo,'模拟产品无法创建升级任务')
    check(Number.isInteger(hours)&&hours>=1&&hours<=168,'有效期应为 1 到 168 个整小时')
    check(Array.isArray(deviceIds)&&deviceIds.length>0&&deviceIds.length<=50&&deviceIds.every(validId)
      &&new Set(deviceIds).size===deviceIds.length,'每批请指定 1 至 50 台不同的设备')
    const active=s.get(`SELECT count(*) n FROM ota_jobs WHERE status IN ${ACTIVE}`).n
    check(active+deviceIds.length<=MAX_ACTIVE,'进行中的任务不能超过 500 条',409)
    const now=Date.now()
    const ids=s.tx(()=>deviceIds.map(id=>{
      const d=s.find('devices',id)
      check(!d.demo&&d.protocol==='HTTP'&&d.productId===f.productId,'只能发布到同产品的非模拟 HTTP 设备')
      check(!s.get(`SELECT 1 FROM ota_jobs WHERE deviceId=? AND status IN ${ACTIVE}`,id),
        d.serial+' 已有未结束的升级任务',409)
      const jobId=s.run(`INSERT INTO ota_jobs(firmwareId,deviceId,serial,deviceName,productName,version,sha256,bytes,
        status,createdAt,expiresAt,updatedAt,username) VALUES(?,?,?,?,?,?,?,?,'pending',?,?,?,?)`,
        f.id,id,d.serial,d.name,product.name,f.version,f.sha256,f.bytes,now,now+hours*3600000,now,req.user.username).lastInsertRowid
      req.log('发布升级任务','#'+jobId+' · '+d.serial+' · '+f.version+' · '+f.sha256.slice(0,12))
      return jobId
    }))
    res.json({ids})
  }
  function mount(api) {
    api.use('/ota',(req,res,next)=>{
      check(req.user?.role==='admin','需要管理员权限',403)
      next()
    })
    api.post('/ota/firmware',express.raw({type:'application/octet-stream',limit:MAX_FILE,inflate:false}),upload)
    api.delete('/ota/firmware/:id',(req,res)=>{
      expire()
      const f=s.find('ota_firmware',req.params.id)
      check(!s.get(`SELECT 1 FROM ota_jobs WHERE firmwareId=? AND status IN ${ACTIVE}`,f.id),'请先撤销该固件的未结束任务',409)
      s.run('DELETE FROM ota_firmware WHERE id=?',f.id)
      req.log('删除固件',f.productName+' · '+f.version+' · '+f.sha256.slice(0,12))
      res.json({ok:true})
    })
    api.post('/ota/jobs',publish)
    api.post('/ota/jobs/:id/cancel',(req,res)=>{
      expire()
      const job=s.find('ota_jobs',req.params.id)
      check(isActive(job),'任务已结束，不能撤销',409)
      s.run("UPDATE ota_jobs SET status='cancelled',updatedAt=?,message='管理员撤销' WHERE id=?",Date.now(),job.id)
      req.log('撤销升级任务','#'+job.id+' · '+job.serial+' · '+job.version)
      res.json({ok:true})
    })
  }

  // 外层 /ingest/:serial 中间件已验证设备令牌。所有读写再按设备数据库主键限定，
  // 删除后用原编号重新注册的设备也无法读取旧任务。
  function mountIngest(api) {
    const root='/ingest/:serial/ota'
    api.use(root,(req,res,next)=>{
      const d=s.get("SELECT id FROM devices WHERE serial=? AND protocol='HTTP' AND demo=0",req.params.serial)
      check(d,'设备认证失败',401)
      req.otaDeviceId=d.id
      expire()
      next()
    })
    api.get(root+'/task',(req,res)=>{
      const job=s.get(`SELECT id,version,sha256,bytes,status,progress,expiresAt FROM ota_jobs
        WHERE deviceId=? AND status IN ${ACTIVE}`,req.otaDeviceId)
      if(job)job.download='/api/ingest/'+req.params.serial+'/ota/'+job.id+'/download'
      res.json({job:job||null})
    })
    function assigned(req) {
      const id=Number(req.params.id)
      check(validId(id),'任务编号不正确')
      const job=s.get('SELECT * FROM ota_jobs WHERE id=? AND deviceId=?',id,req.otaDeviceId)
      check(job,'任务不存在',404)
      return job
    }
    api.get(root+'/:id/download',(req,res)=>{
      const job=assigned(req)
      check(isActive(job),'任务已结束',409)
      const bytes=s.get('SELECT payload FROM ota_blobs WHERE firmwareId=?',job.firmwareId)?.payload
      check(bytes&&bytes.byteLength===job.bytes&&hash(bytes)===job.sha256,'固件完整性检查未通过',409)
      if(req.method==='GET'&&job.status==='pending'){
        s.run("UPDATE ota_jobs SET status='downloading',updatedAt=? WHERE id=?",Date.now(),job.id)
        s.audit(job.serial,'请求下载固件','#'+job.id+' · '+job.version)
      }
      res.set({'Content-Type':'application/octet-stream','Content-Disposition':'attachment; filename="firmware-'+job.id+'.bin"',
        'Content-Length':String(job.bytes),'Cache-Control':'no-store, private'})
      res.end(Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength))
    })
    api.post(root+'/:id/report',(req,res)=>{
      const job=assigned(req)
      const {status,progress,sha256,version,message}=req.body||{}
      check(['downloading','verified','success','failed'].includes(status),'未知回执状态')
      const note=str(message,200,false)
      if(status==='verified'||status==='success')check(sha256===job.sha256,'设备核对的 SHA-256 与目标不符')
      if(status==='success')check(version===job.version,'设备报告版本与目标版本不符')
      if(!isActive(job)){
        check(job.status===status,'任务已结束',409)
        return res.json({ok:true})
      }
      let percent=job.progress
      if(status==='downloading'){
        check(job.status==='downloading','请先请求下载文件',409)
        check(Number.isInteger(progress)&&progress>=job.progress&&progress<=100,'进度应为不回退的 0 到 100 整数')
        percent=progress
      }else if(status==='verified'){
        check(['downloading','verified'].includes(job.status),'请先请求下载文件',409)
        percent=100
      }else if(status==='success'){
        check(job.status==='verified','请先上报验包结果',409)
      }
      s.run('UPDATE ota_jobs SET status=?,progress=?,updatedAt=?,message=? WHERE id=?',status,percent,Date.now(),note,job.id)
      if(job.status!==status){
        const text={verified:'设备确认验包',success:'设备确认升级',failed:'设备报告升级失败'}
        s.audit(job.serial,text[status],'#'+job.id+' · '+job.version)
      }
      res.json({ok:true})
    })
  }
  return {mount,mountIngest,state}
}
