import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import { config } from '../config.ts';
import { maintenanceLocked } from '../maintenance.ts';

const component = z.object({
  version:z.string(), state:z.enum(['absent','running','unhealthy','stopped']),
  address:z.string().optional().default(''), target:z.string().optional(),
});
const track = z.enum(['stable','beta','development']);
const policy = z.object({channel:track, automatic:z.boolean(),
  window:z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d-(?:[01]\d|2[0-3]):[0-5]\d$/),
}).refine(p=>p.window.slice(0,5)!==p.window.slice(6),'Choose different start and end times.');
const bytes=z.int().nonnegative();
const statusSchema=z.object({
  app:component, pbx:component, manager:component, address:z.string(), mediaPort:z.int().min(1024).max(65535).optional(), policy,
  result:z.string().optional(), checkedAt:z.string().optional(), busy:z.string().optional(),
  storage:z.object({images:bytes, phone:bytes, previous:bytes, data:bytes, history:bytes.nullable(),
    unmeasured:z.array(z.enum(['images','phone','previous','obsolete'])).optional(),
    temporary:bytes, obsolete:bytes, measured:z.boolean(), logs:bytes.nullable(), shared:z.boolean(), rollback:z.boolean(), rollbackBytes:bytes.optional(), checkedAt:z.string()}).optional(),
});
type Status=z.infer<typeof statusSchema>;
type HostAction='create-pbx'|'remove-pbx'|'restart-pbx'|'repair-pbx'|'check'|'update'|'preferences'|'storage'|'clean'|'uninstall';
type Request={id:string,action:HostAction,address?:string,policy?:z.infer<typeof policy>,rollback?:boolean};
const poll=z.object({verify:z.boolean().optional(),probe:z.boolean().optional(),timestamp:z.int(), nonce:z.string().regex(/^[a-f0-9]{32}$/),status:statusSchema,
  reply:z.object({id:z.string(),error:z.string().max(400).optional()}).optional()});
let seen=0;
let status:Status|undefined;
let pending: {request:Request, done:(message?:string)=>void, delivered:boolean}|undefined;
const nonces = new Map<string,number>();

export function hasManager(env=process.env) {
  return /^[0-9a-f]{64}$/.test(env.VOICE_MANAGER_TOKEN??'');
}
function signature(text:string,env=process.env) {
  return createHmac('sha256',env.VOICE_MANAGER_TOKEN??'').update(text).digest('hex');
}
function matches(a:unknown,b:string) {
  return typeof a==='string' && /^[0-9a-f]{64}$/.test(a) && timingSafeEqual(Buffer.from(a),Buffer.from(b));
}
// The first password closes setup. Older managers signed a timestamp in place
// of the installation ID, which also works as an opaque identifier.
export function validSetupClaim(value:unknown,env=process.env) {
  if (!hasManager(env)||typeof value!=='string') return false;
  const claim=/^([a-f0-9]{24}|[0-9]{13})\.([a-f0-9]{64})$/.exec(value);
  return !!claim && matches(claim[2],signature('setup:'+claim[1],env));
}
export function managerStatus(){
  if (!hasManager()) return undefined;
  if (!status) return undefined;
  return {...status,connected:Date.now()-seen<15000};
}
export async function requestManager(action:HostAction,args:Omit<Request,'action'|'id'>={}){
  if (!managerStatus()?.connected) throw new Error('Open Voice Call MCP on this computer and try again.');
  if(pending) throw new Error('Wait for the current operation to finish.');
  const id=randomBytes(16).toString('hex');
  return new Promise<void>((resolve,reject)=>{
    const timeout=setTimeout(()=>finish('The manager did not respond. Check its status before retrying.'),10*60_000);
    function finish(message?:string){
      if(pending?.request.id!==id)return;
      clearTimeout(timeout);
      pending=undefined;
      if(message)reject(new Error(message));else resolve();
    }
    pending={request:{...args,id,action},done:finish,delivered:false};
  });
}

// A local manager polls the published loopback dashboard port. No socket or
// host execution endpoint is exposed to the application or its browser.
export async function managerPoll(req:IncomingMessage,res:ServerResponse,env:NodeJS.ProcessEnv,setup:()=>{setupRequired:boolean,phoneState:string}){
  const fail=()=>{res.writeHead(403);res.end();};
  if (!hasManager(env)||req.headers.origin||req.method!=='POST') return fail();
  const parts:Buffer[]=[];
  let size=0;
  for await (const part of req) {
    size+=part.length;
    if(size>16384)return fail();
    parts.push(part);
  }
  const raw=Buffer.concat(parts).toString();
  if(!matches(req.headers['x-voice-signature'],signature(raw,env)))return fail();
  const input=poll.parse(JSON.parse(raw));
  const now=Date.now();
  for(const [nonce,expires] of nonces)if(expires<now)nonces.delete(nonce);
  if(Math.abs(now-input.timestamp)>30000 || nonces.has(input.nonce))return fail();
  nonces.set(input.nonce,now+61000);
  if (!input.probe) {status=input.status;seen=now;}
  if(input.reply && pending?.request.id===input.reply.id) pending.done(input.reply.error);
  const request=!input.probe && !input.status.busy && pending && !pending.delivered ? pending.request : undefined;
  if(request && pending)pending.delivered=true;
  let phone;
  if (input.verify) {
    if (!input.probe || !maintenanceLocked()) return fail();
    const { verifyManagedPbx } = await import('./pbx.ts');
    phone=await verifyManagedPbx();
  }
  const body=JSON.stringify({nonce:input.nonce, request,phone,timezone:config.timezone,...(input.probe?setup():{})});
  res.writeHead(200,{'Content-Type':'application/json','X-Voice-Signature':signature(body,env)});
  res.end(body);
}

const actions=z.discriminatedUnion('command',[
  z.strictObject({command:z.literal('preferences'),policy}),
  z.strictObject({command:z.literal('clean'),rollback:z.boolean()}),
  z.strictObject({command:z.literal(['update','check','storage','uninstall'])}),
]);
export async function manage(input:unknown){
  const parsed=actions.safeParse(input);
  if (!parsed.success)throw new Error('Check the selected action and update window.');
  const {command,...args}=parsed.data;
  await requestManager(command,args);
  return managerStatus();
}
