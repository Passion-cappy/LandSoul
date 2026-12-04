export {LeadCounter} from './lead-counter.mjs';

const enc = new TextEncoder();
export const statuses = ['🆕 Нова заявка','📞 Очікуємо на результат','📅 Очікуємо початку робіт','🌿 Працюємо над ділянкою','✅ Роботи завершено','❌ Відмова клієнта'];
const actions = {take:[0,1,'🙋 Взяти заявку'],agree:[1,2,'🤝 Домовились'],reject:[1,5,'❌ Клієнту не підійшло'],release:[1,0,'↩️ Звільнити заявку'],start:[2,3,'🌿 Розпочати роботи'],finish:[3,4,'✅ Завершити роботи'],reopen:[4,3,'🔄 Повернути до роботи'],restore:[5,1,'🔄 Відновити заявку']};
export const escapeHTML = s => String(s).replace(/[&<>\"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const clean = s => s.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g,'').trim();
export function validate(b) {
  if (!b || typeof b !== 'object') throw Error('invalid');
  const d={};
  for(const [k,max] of Object.entries({name:80,phone:40,email:254,message:1800,turnstileToken:2048})) {
    if(typeof b[k] !== 'string' || b[k].length>max) throw Error('invalid');
    d[k]=clean(b[k]);
  }
  if(d.name.length<2 || !/^\+?380\d{9}$/.test(d.phone.replace(/[\s()-]/g,'')) || (d.email && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(d.email)) || !d.turnstileToken) throw Error('invalid');
  return d;
}
async function mac(secret,value) {
  const key=await crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC',key,enc.encode(value))))).replace(/\+/g,'-').replace(/\//g,'_').slice(0,22);
}
const stateKey = (chat,id) => `${chat}:${id}`;
// The first keyboard travels with sendMessage, before Telegram assigns an ID.
// Its signed text includes a random card number. All later keyboards bind to the message ID.
const signedButton = (env,id,text,payload) =>
  mac(env.CALLBACK_SIGNING_SECRET, JSON.stringify([env.TELEGRAM_CHAT_ID,id,text,payload]));
const recent = new Map(); // Best effort only; lost on restart and not shared between isolates.
const locks = new Map();
async function serial(key,fn) {
  const prev=locks.get(key)||Promise.resolve();
  const task=prev.catch(()=>{}).then(fn); locks.set(key,task);
  try{return await task;}finally{if(locks.get(key)===task)locks.delete(key);}
}
export async function buttons(env,id,text,s,owner,revision) {
  const rows=[];
  for(const [a,[from,,label]] of Object.entries(actions)) if(from===s){
    const payload=`${s}.${owner}.${revision}.${a}`;
    const sig=await signedButton(env,revision===0 ? 0 : id,text,payload);
    rows.push([{text:label,callback_data:`${payload}.${sig}`}]);
  }
  return {inline_keyboard:rows};
}
export function transition(s,owner,a,user) {
  if(!actions[a] || actions[a][0]!==s) return null;
  if(owner!=='0' && owner!==String(user)) return null;
  return {s:actions[a][1],owner:a==='release'?'0':a==='take'?String(user):owner};
}
async function telegram(env,method,body) {
  // Never log URL, exceptions, request or Telegram response (may contain PII).
  const r=await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(9000)});
  const j=await r.json(); if(!r.ok || !j.ok) throw Error('telegram'); return j.result;
}
const footer = (s,name) => `\n\n${statuses[s]}\n👷 Відповідальний: ${name||'Не призначено'}`;
export function card(d,id) {return `🌿 Нова заявка LandSoul · #${id}\n👤 Ім’я: ${d.name}\n📞 Телефон: ${d.phone}\n📧 Email: ${d.email||'Не вказано'}\n📝 Опис проєкту:\n${d.message||'Не вказано'}${footer(0)}`;}
async function callback(q,env) {
  const m=q.message;
  const answer=text=>telegram(env,'answerCallbackQuery',{callback_query_id:q.id,text,show_alert:false});
  const botId=env.TELEGRAM_BOT_TOKEN?.split(':',1)[0];
  if(!m || String(m.chat?.id)!==env.TELEGRAM_CHAT_ID || !['group','supergroup'].includes(m.chat.type) || !m.from?.is_bot || String(m.from.id)!==botId || m.forward_origin || !q.from || q.from.is_bot) {await answer('Ця кнопка недоступна.');return;}
  await serial(stateKey(m.chat.id,m.message_id),async()=>{
    const parts=String(q.data).split('.');
    if(parts.length!==5) {await answer('Некоректна кнопка.');return;}
    const [ss,owner,rev,a,sig]=parts, s=Number(ss);
    const payload=parts.slice(0,4).join('.');
    const initial=rev==='0';
    if(!/^\d+$/.test(owner)||!/^\d+$/.test(rev)||!m.text ||
      (initial && (ss!=='0'||owner!=='0'||a!=='take')) ||
      sig!==await signedButton(env,initial ? 0 : m.message_id,m.text,payload)) {
      await answer('Некоректна або застаріла кнопка.');return;
    }
    const key=stateKey(m.chat.id,m.message_id), cached=recent.get(key);
    if(cached && cached.revision!==Number(rev)) {await answer('Картку вже оновлено. Скористайтесь актуальними кнопками.');return;}
    if(!m.reply_markup?.inline_keyboard?.flat().some(b=>b.callback_data===q.data)) {await answer('Кнопка вже неактуальна.');return;}
    const marker='👷 Відповідальний: ';
    const name=m.text.slice(m.text.lastIndexOf(marker)+marker.length);
    if(owner!=='0' && owner!==String(q.from.id)){await answer(`Цю заявку веде ${name}`.slice(0,200));return;}
    const next=transition(s,owner,a,q.from.id);
    if(!next){await answer('Ця дія вже недоступна.');return;}
    const pos=m.text.lastIndexOf(`\n\n${statuses[s]}\n👷 Відповідальний: `);
    if(pos<0){await answer('Не вдалося прочитати картку.');return;}
    const ownerName=a==='take'?clean([q.from.first_name,q.from.last_name].filter(Boolean).join(' ')).slice(0,100)||'Учасник':name;
    const text=m.text.slice(0,pos)+footer(next.s,next.owner==='0'?null:ownerName);
    const html=escapeHTML(m.text.slice(0,pos))+footer(next.s,next.owner==='0'?null:`<a href="tg://user?id=${next.owner}">${escapeHTML(ownerName)}</a>`);
    const revision=Number(rev)+1;
    await telegram(env,'editMessageText',{chat_id:env.TELEGRAM_CHAT_ID,message_id:m.message_id,text:html,parse_mode:'HTML',reply_markup:await buttons(env,m.message_id,text,next.s,next.owner,revision)});
    recent.set(key,{revision}); if(recent.size>2000)recent.delete(recent.keys().next().value);
    await answer('Оновлено').catch(()=>{}); // An expired popup must not retry a successful edit.
  });
}
async function body(request,max) {
  const reader=request.body?.getReader(); if(!reader)throw Error('invalid');
  let size=0;const chunks=[];
  while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>max){await reader.cancel();throw Error('invalid');}chunks.push(value);}
  const bytes=new Uint8Array(size);let offset=0;for(const c of chunks){bytes.set(c,offset);offset+=c.length;}return JSON.parse(new TextDecoder().decode(bytes));
}
export default {async fetch(req,env) {
  const path=new URL(req.url).pathname;
  const origin=req.headers.get('Origin');
  const headers={'Content-Type':'application/json','Cache-Control':'no-store','Vary':'Origin'};
  if(origin===env.ALLOWED_ORIGIN)Object.assign(headers,{'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'Content-Type'});
  const reply=(status,data)=>new Response(JSON.stringify(data),{status,headers});
  if(path==='/telegram/webhook') {
    if(req.method!=='POST')return reply(405,{ok:false});
    if(!env.TELEGRAM_WEBHOOK_SECRET || req.headers.get('X-Telegram-Bot-Api-Secret-Token')!==env.TELEGRAM_WEBHOOK_SECRET)return reply(403,{ok:false});
    try{const u=await body(req,65536);if(u.callback_query)await callback(u.callback_query,env);return reply(200,{ok:true});}catch{return reply(503,{ok:false});}
  }
  if(path!=='/api/leads')return reply(404,{ok:false});
  if(origin!==env.ALLOWED_ORIGIN)return reply(403,{ok:false});
  if(req.method==='OPTIONS')return reply(204,undefined);
  if(req.method!=='POST')return reply(405,{ok:false});
  if(!req.headers.get('Content-Type')?.startsWith('application/json'))return reply(415,{ok:false});
  if(!env.FORM_LIMIT || !env.LEAD_COUNTER || !env.TELEGRAM_BOT_TOKEN || !env.CALLBACK_SIGNING_SECRET || !env.TURNSTILE_SECRET_KEY)return reply(503,{ok:false});
  let d;
  try{if(!(await env.FORM_LIMIT.limit({key:req.headers.get('CF-Connecting-IP')||'unknown'})).success)return reply(429,{ok:false});d=validate(await body(req,16384));}catch{return reply(400,{ok:false});}
  try{
    const r=await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({secret:env.TURNSTILE_SECRET_KEY,response:d.turnstileToken,remoteip:req.headers.get('CF-Connecting-IP')}),signal:AbortSignal.timeout(9000)});
    const v=await r.json();if(!r.ok||!v.success||v.hostname!==env.TURNSTILE_HOSTNAME||v.action!=='lead')return reply(403,{ok:false});
  }catch{return reply(503,{ok:false});}
  let id;
  try {
    const counter = env.LEAD_COUNTER.getByName('landsoul-leads');
    const response = await counter.fetch('https://counter.internal/next', {method:'POST'});
    if (!response.ok) return reply(503,{ok:false});
    const {number} = await response.json();
    if (!Number.isSafeInteger(number) || number < 1) return reply(503,{ok:false});
    id = String(number);
  } catch { return reply(503,{ok:false}); }
  const text=card(d,id);
  const reply_markup=await buttons(env,0,text,0,'0',0);
  try{
    await telegram(env,'sendMessage',{
      chat_id:env.TELEGRAM_CHAT_ID,text:escapeHTML(text),parse_mode:'HTML',
      link_preview_options:{is_disabled:true},reply_markup
    });
    return reply(200,{ok:true,id});
  }catch{return reply(503,{ok:false,uncertain:true});}
}};
