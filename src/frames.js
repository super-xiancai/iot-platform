// The platform always frames MJPEG parts with Content-Length. Consume one complete
// part at a time, even when boundaries or headers span several network chunks.
export async function readFrames(response,show){
  const reader=response.body.getReader()
  const decoder=new TextDecoder('ascii')
  let header=[],frame=null,offset=0
  try{
    while(true){
      const {done,value}=await reader.read()
      if(done)throw new Error('视频连接已关闭')
      for(let i=0;i<value.length;){
        if(!frame){
          header.push(value[i++])
          const n=header.length
          if(n>4096)throw new Error('视频帧头过长')
          if(n>=4&&header[n-4]===13&&header[n-3]===10&&header[n-2]===13&&header[n-1]===10){
            const match=/content-length:\s*(\d+)/i.exec(decoder.decode(new Uint8Array(header)))
            const size=Number(match?.[1])
            if(!Number.isSafeInteger(size)||size<4||size>2097152)throw new Error('视频帧长度异常')
            header=[];frame=new Uint8Array(size);offset=0
          }
        }else{
          const n=Math.min(value.length-i,frame.length-offset)
          frame.set(value.subarray(i,i+n),offset)
          i+=n;offset+=n
          if(offset===frame.length){
            show(new Blob([frame],{type:'image/jpeg'}))
            frame=null
          }
        }
      }
    }
  }finally{
    await reader.cancel().catch(()=>{})
    reader.releaseLock()
  }
}
