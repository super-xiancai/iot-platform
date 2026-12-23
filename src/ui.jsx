import React,{useEffect,useRef} from 'react'
import {X} from 'lucide-react'

export async function api(path,body,method){
  const response=await fetch('/api'+path,{
    method:method||(body===undefined?'GET':'POST'),
    headers:body===undefined?{}:{'Content-Type':'application/json'},
    body:body===undefined?undefined:JSON.stringify(body)
  })
  const result=await response.json().catch(()=>({error:'服务器返回格式有误'}))
  if(!response.ok)throw Object.assign(new Error(result.error||'请求失败'),{status:response.status})
  return result
}
export function fmt(ms){
  if(!ms)return '—'
  const d=new Date(ms)
  const pad=v=>String(v).padStart(2,'0')
  return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())+' '+[d.getHours(),d.getMinutes(),d.getSeconds()].map(pad).join(':')
}
export function Badge({tone='gray',children}){
  return <span className={'badge '+tone}>{children}</span>
}
export function Modal({title,onClose,width=560,children}){
  const ref=useRef(null)
  useEffect(()=>{
    const dialog=ref.current
    dialog.showModal()
    return ()=>dialog.close()
  },[])
  return <dialog className="modal" aria-label={typeof title==='string'?title:'详情'} ref={ref} onCancel={e=>{e.preventDefault();onClose?.()}} style={{width}}>
    <div className="modalTitle between"><h3>{title}</h3><button type="button" className="icon" aria-label="关闭" onClick={onClose}><X size={19}/></button></div>
    <div className="modalBody">{children}</div>
  </dialog>
}
