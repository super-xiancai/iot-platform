// Windows 启动入口。已有实例时只打开页面，避免重复启动。
import {spawn} from 'node:child_process'
const url='http://127.0.0.1:8787'
async function running(){
  try{
    const response=await fetch(url+'/api/session',{signal:AbortSignal.timeout(2500)})
    return typeof (await response.json()).initialized==='boolean'
  }catch{return false}
}
if(!await running()){
  process.env.IOT_HOST='127.0.0.1'
  process.env.PORT='8787'
  await import('./index.js')
}
if(!process.argv.includes('--no-browser')){
  const child=spawn('rundll32.exe',['url.dll,FileProtocolHandler',url],{windowsHide:true,stdio:'ignore'})
  child.on('error',()=>console.log('请在浏览器打开 '+url))
  child.unref()
}
