import {check,str} from './store.js'

const types=['metric','gauge','tank','motor','trend','alerts','list','video','text','kpi','pipe','clock','bars']
const hasId=n=>Number.isSafeInteger(n)&&n>0
const numberIn=(n,min,max)=>Number.isInteger(n)&&n>=min&&n<=max

// Only accept this layout vocabulary. No user-provided HTML, CSS or remote URLs.
function layout(input){
  const name=str(input.name)
  const theme=input.theme
  const widgets=input.widgets
  check(['ocean','graphite','light'].includes(theme),'未知配色')
  check(Array.isArray(widgets)&&widgets.length<=48,'单个大屏最多 48 个组件')
  const ids=new Set()
  const clean=widgets.map(w=>{
    check(w&&types.includes(w.type),'未知组件')
    const {id,type,x,y,width,height}=w
    check(typeof id==='string'&&/^[a-zA-Z0-9_-]{1,40}$/.test(id)&&!ids.has(id),'组件编号无效或重复')
    ids.add(id)
    check(numberIn(width,60,1440)&&numberIn(height,20,810)&&numberIn(x,0,1440-width)&&numberIn(y,0,810-height),'组件位置超出画布')
    const {deviceId=null,cameraId=null,min=0,max=100,hours=24,color='#36d4e5',key='',digits=1,alarm=null}=w
    check((deviceId===null||hasId(deviceId))&&(cameraId===null||hasId(cameraId)),'绑定编号不正确')
    check(typeof key==='string'&&/^[a-zA-Z0-9_]{0,40}$/.test(key)&&!['__proto__','prototype','constructor'].includes(key),'属性标识错误')
    if(type==='kpi')check(['all','online','today','alerts','rate'].includes(key),'全局指标无效')
    check(Number.isFinite(min)&&Number.isFinite(max)&&min<max&&Number.isFinite(max-min),'量程上限应高于下限')
    check([1,6,24,168].includes(hours)&&numberIn(digits,0,4),'时间或小数位数不正确')
    check(typeof color==='string'&&/^#[a-f0-9]{6}$/i.test(color),'颜色格式不正确')
    check(alarm===null||Number.isFinite(alarm),'警戒值无效')
    return {id,type,x,y,width,height,title:str(w.title,60,false),text:str(w.text,200,false),key,deviceId,cameraId,min,max,hours,color,digits,alarm,vertical:w.vertical===true}
  })
  check(clean.filter(w=>w.type==='video').length<=9,'单屏最多显示 9 路视频')
  return {name,theme,widgets:clean}
}

export function createBoards(s){
  s.db.exec(`CREATE TABLE IF NOT EXISTS boards(
    id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,theme TEXT NOT NULL,
    widgets TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 1,updatedAt INTEGER,author TEXT)`)
  function state(){
    return {boards:s.all('SELECT id,name,revision,updatedAt,author FROM boards ORDER BY id DESC')}
  }
  function mount(api){
    api.get('/boards/:id',(req,res)=>{
      const row=s.find('boards',req.params.id)
      res.json({...row,widgets:JSON.parse(row.widgets)})
    })
    api.use('/boards',(req,res,next)=>{
      check(req.user.role==='admin','需要管理员权限',403)
      next()
    })
    function current(req){
      const board=s.find('boards',req.params.id)
      check(req.body.revision===board.revision,'其他人已更新此大屏，请另存或重新打开后再试',409)
      return board
    }
    function save(req,res){
      const old=req.params.id?current(req):null
      const {name,theme,widgets}=layout(req.body)
      const args=[name,theme,JSON.stringify(widgets),Date.now(),req.user.username]
      let id=old?.id
      if(old)s.run('UPDATE boards SET name=?,theme=?,widgets=?,updatedAt=?,author=?,revision=revision+1 WHERE id=?',...args,id)
      else id=s.run('INSERT INTO boards(name,theme,widgets,updatedAt,author) VALUES(?,?,?,?,?)',...args).lastInsertRowid
      req.log(old?'更新大屏':'新增大屏',name)
      res.json({id,revision:(old?.revision||0)+1})
    }
    api.post('/boards',save)
    api.put('/boards/:id',save)
    api.delete('/boards/:id',(req,res)=>{
      const old=current(req)
      s.run('DELETE FROM boards WHERE id=?',old.id)
      req.log('删除大屏',old.name)
      res.json({ok:true})
    })
  }
  return {state,mount}
}
