import React,{useState} from 'react'
import {ArrowRight,Eye,EyeOff,LockKeyhole,UserRound} from 'lucide-react'
import {api} from './ui.jsx'

function Network(){
  const bases=[[268,166,86,70],[114,185,50,26],[408,194,55,40],[254,271,52,28],[439,95,34,14],[77,81,32,12]]
  return <svg viewBox="0 0 520 340" aria-hidden className="network">
    <defs>
      <linearGradient id="top" x2="1" y2="1"><stop stopColor="#9ef5ff"/><stop offset="1" stopColor="#357af8"/></linearGradient>
      <linearGradient id="edge" x2="0" y2="1"><stop stopColor="#397fff"/><stop offset="1" stopColor="#163d9b"/></linearGradient>
      <linearGradient id="side" x2=".2" y2="1"><stop stopColor="#78dfff"/><stop offset="1" stopColor="#2865da"/></linearGradient>
      <filter id="glow" x="-100%" y="-100%" width="300%" height="300%"><feGaussianBlur stdDeviation="4"/></filter>
    </defs>
    {Array.from({length:19},(_,i)=><path key={i} d={'M-50 '+(i*30-270)+'l620 340 M570 '+(i*30-270)+'l-620 340'} stroke="#b9dcff" strokeOpacity=".09"/>)}
    {['M77 81l80 44 111-60 171 30','M114 185l100-55 54 36 100-55 71-16','M408 194l-74-40-80 117-140-86','M77 81l-52 28 0 68 89 53 86-46 54 87 73 42 146-84-65-35'].map((d,i)=><g key={i}>
      <path d={d} stroke="#58e5ff" fill="none" strokeWidth={3} filter="url(#glow)"/>
      <path d={d} stroke="#92dcff" fill="none" strokeWidth={1.5}/>
      <path d={d} stroke="#fff" fill="none" strokeWidth={3} strokeDasharray="9 900"><animate attributeName="stroke-dashoffset" from="0" to="-900" dur={5+i+'s'} repeatCount="indefinite"/></path>
    </g>)}
    {bases.map(([x,y,w,h],i)=><g key={i} transform={'translate('+x+' '+y+')'}>
      <g transform={'scale('+w/100+')'} strokeLinejoin="round" stroke="#92ccff">
        <path d="M-117 0 0-65 117 0 0 65Z" fill="#0c3396" opacity=".9"/>
        {Array.from({length:i?1:3},(_,j)=><g key={j} transform={'translate(0 '+(-j*29-4)+')'}>
          <path d="M-98 0 0 54V26L-98-28Z" fill="url(#side)"/>
          <path d="M98 0 0 54V26L98-28Z" fill="url(#edge)"/>
          <path d="M-98-28 0-82 98-28 0 26Z" fill="url(#top)"/>
          <path d="M10 39 85-3" stroke="#5ff9ff" strokeWidth="4" strokeDasharray="4 5"/>
          <path d="M-70-28 0-66 70-28 0 10Z" fill="#1d65dc" stroke="#efffff"/>
        </g>)}
      </g>
      <circle cy={-h-18} r="12" fill="#6affef" filter="url(#glow)"/>
      <circle cy={-h-18} r="4.5" fill="#fff"/>
      <path d={'M0 '+(-h-19)+'v-40'} stroke="#81edff" strokeDasharray="3 3"/>
    </g>)}
  </svg>
}
export function Brand(){
  return <div className="brand"><img src="/logo.svg" width="36" height="36" alt=""/>物联网平台</div>
}
export default function Auth({setup,onSuccess}){
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[show,setShow]=useState(false)
  async function submit(e){
    e.preventDefault()
    const f=Object.fromEntries(new FormData(e.currentTarget))
    if(setup&&f.password!==f.repeat)return setError('两次输入的密码不一致')
    setBusy(true);setError('')
    try{
      await api(setup?'/setup':'/login',{username:f.username,password:f.password,demo:f.demo==='on'})
      await onSuccess()
    }catch(err){setError(err.message)}finally{setBusy(false)}
  }
  return <main className="auth">
    <section className="visual">
      <Brand/>
      <div className="visualContent">
        <div className="eyebrow"><i/> INDUSTRIAL IOT</div>
        <h1>设备互联，状态可见</h1>
        <p>集中监测现场数据，及时处理设备告警。</p>
        <Network/>
      </div>
      <div className="authFoot">设备管理　 /　 数据采集　 /　 远程控制</div>
    </section>
    <div className="loginArea"><form className="login" onSubmit={submit}>
      <div className="compactBrand"><Brand/></div>
      <h2>{setup?'创建管理员账号':'欢迎登录'}</h2>
      <p className="muted">{setup?'首次使用，请设置本机平台的管理员账号和密码。':'使用平台账号进入管理控制台。'}</p>
      <label>账号<div className="field"><UserRound/><input name="username" autoComplete="username" required minLength={2} maxLength={32} defaultValue={setup?'admin':''} placeholder="请输入账号"/></div></label>
      <label>密码<div className="field"><LockKeyhole/><input name="password" type={show?'text':'password'} minLength={10} maxLength={128} autoComplete={setup?'new-password':'current-password'} required placeholder={setup?'至少 10 个字符':'请输入密码'}/><button type="button" className="icon" aria-label={show?'隐藏密码':'显示密码'} onClick={()=>setShow(!show)}>{show?<EyeOff/>:<Eye/>}</button></div></label>
      {setup&&<><label>确认密码<div className="field"><LockKeyhole/><input type={show?'text':'password'} name="repeat" autoComplete="new-password" required placeholder="请再次输入密码"/></div></label>
        <label className="demoCheck"><input type="checkbox" name="demo" defaultChecked/>加载模拟车间数据（可在系统设置中清除）</label></>}
      {error&&<div role="alert" className="err">{error}</div>}
      <button className="btn primary" disabled={busy}>{busy?'请稍候…':setup?'创建并进入平台':'登录'} <ArrowRight size={18}/></button>
    </form></div>
  </main>
}
