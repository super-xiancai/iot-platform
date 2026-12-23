import {backup,DatabaseSync} from 'node:sqlite'
import {mkdirSync,existsSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
const root=fileURLToPath(new URL('../',import.meta.url))
const dir=process.env.IOT_DATA||join(root,'data')
const output=process.env.IOT_BACKUPS?resolve(process.env.IOT_BACKUPS):join(root,'backups')
mkdirSync(output,{recursive:true})
const target=join(output,'platform-'+new Date().toISOString().replace(/[:.]/g,'-')+'.db')
const source=new DatabaseSync(join(dir,'platform.db'),{readOnly:true})
try{await backup(source,target)}finally{source.close()}
const copy=new DatabaseSync(target)
try{
  copy.exec("DELETE FROM sessions; UPDATE commands SET status='expired',finishedAt=unixepoch()*1000,message='备份快照不重放指令' WHERE status='pending'; PRAGMA journal_mode=DELETE;")
  const hasTable=table=>copy.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)
  if(hasTable('ota_jobs'))copy.exec("UPDATE ota_jobs SET status='cancelled',updatedAt=unixepoch()*1000,message='备份快照不重放任务' WHERE status IN ('pending','downloading','verified')")
  if(hasTable('flows'))copy.exec("UPDATE flows SET enabled=0,matched=0,revision=revision+1 WHERE enabled=1 AND EXISTS(SELECT 1 FROM json_each(flows.actions) WHERE json_extract(value,'$.type')='command')")
  if(hasTable('recordings')&&copy.prepare('SELECT 1 FROM recordings LIMIT 1').get())console.log('请同时单独备份已完成的 .webm 录像文件：'+join(dir,'recordings'))
  if(copy.prepare('PRAGMA quick_check').get().quick_check!=='ok')throw new Error('快照检查失败，请勿使用该文件')
}finally{copy.close()}
console.log('备份完成：'+target)
if(existsSync(join(dir,'video.key')))console.log('视频地址密钥不包含在快照中。请单独安全备份 '+join(dir,'video.key'))
