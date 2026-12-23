import test from 'node:test'
import assert from 'node:assert/strict'
import {readFrames} from '../src/frames.js'

function response(chunks){
  return new Response(new ReadableStream({
    start(controller){for(const chunk of chunks)controller.enqueue(chunk);controller.close()}
  }))
}
test('监控浏览器接收器可连续读取跨包的图像边界、长度与 JPEG 数据',async()=>{
  const jpeg=Buffer.from([255,216,0,13,10,255,217])
  const part=Buffer.concat([Buffer.from('--frame\r\nContent-Type: image/jpeg\r\nContent-Length: '+jpeg.length+'\r\n\r\n'),jpeg,Buffer.from('\r\n')])
  const stream=Buffer.concat([part,part,part])
  for(const size of [1,3,15,stream.length]){
    const chunks=[]
    for(let i=0;i<stream.length;i+=size)chunks.push(stream.subarray(i,i+size))
    const frames=[]
    await assert.rejects(readFrames(response(chunks),frame=>frames.push(frame)),/视频连接已关闭/)
    assert.equal(frames.length,3)
    for(const frame of frames)assert.deepEqual(Buffer.from(await frame.arrayBuffer()),jpeg)
  }
})
test('截断视频拒绝不完整帧，超限帧不分配缓冲区',async()=>{
  for(const length of [10,999999999]){
    const chunks=[Buffer.from('--frame\r\nContent-Length: '+length+'\r\n\r\nxx')]
    await assert.rejects(readFrames(response(chunks),()=>assert.fail()),length===10?/已关闭/:/长度异常/)
  }
})
