// The manager sends framed datagrams over a private, attached container exec.
// Each host peer gets its own connected UDP socket, scoped to the managed PBX.
import dgram from 'node:dgram';
import { lookup } from 'node:dns/promises';

const { address } = await lookup('pbx', { family: 4 });
const peers = new Map<number,{socket:dgram.Socket, port:number, seen:number}>();
function remove(id:number) {
  const p=peers.get(id);
  if (p) { peers.delete(id); p.socket.close(); }
}
const sweep=setInterval(()=>{
  for (const [id,p] of peers) if (Date.now()-p.seen>120_000) remove(id);
},15000);
function forward(id:number,port:number,data:Buffer) {
  if (port!==5060 && port!==5070 && (port<10000 || port>10099)) return;
  let p=peers.get(id);
  if (!p) {
    if (peers.size>=512) return;
    const socket=dgram.createSocket('udp4');
    p={socket,port,seen:Date.now()};
    peers.set(id,p);
    socket.on('error',()=>remove(id));
    socket.on('message',msg=>{
      if(msg.length>8192 || process.stdout.writableLength>256*1024) return;
      const head=Buffer.allocUnsafe(8);
      head.writeUInt16BE(msg.length);head.writeUInt16BE(port,2);head.writeUInt32BE(id,4);
      process.stdout.write(Buffer.concat([head,msg]));
    });
    socket.connect(port,address,()=>socket.send(data));
  } else if (p.port===port) {
    p.seen=Date.now();
    try { p.socket.send(data); } catch { /* first datagram is still connecting */ }
  }
}
let buffer:Buffer=Buffer.alloc(0);
process.stdout.write('VC01');
try {
  for await (const chunk of process.stdin) {
    buffer=Buffer.concat([buffer,chunk]);
    while (buffer.length>=8) {
      const size=buffer.readUInt16BE(0);
      if(!size||size>8192) throw new Error('Invalid datagram');
      if(buffer.length<size+8) break;
      forward(buffer.readUInt32BE(4),buffer.readUInt16BE(2),buffer.subarray(8,size+8));
      buffer=buffer.subarray(8+size);
    }
  }
} finally {
  clearInterval(sweep);
  for (const id of peers.keys()) remove(id);
}
