import {test} from 'node:test';
import assert from 'node:assert/strict';
import worker,{LeadCounter,transition,validate,escapeHTML,buttons,card} from './worker.mjs';
const env={TELEGRAM_CHAT_ID:'-5303355401',TELEGRAM_BOT_TOKEN:'42:test-only',CALLBACK_SIGNING_SECRET:'mock-signing-secret',TELEGRAM_WEBHOOK_SECRET:'mock-webhook-secret',TURNSTILE_SECRET_KEY:'mock-turnstile-secret',TURNSTILE_HOSTNAME:'example.test',ALLOWED_ORIGIN:'https://example.test',FORM_LIMIT:{limit:async()=>({success:true})},LEAD_COUNTER:{getByName:()=>({fetch:async()=>Response.json({number:1})})}};
const d={name:'Тест <&>',phone:'+38 (067) 123-45-67',email:'',message:'Опис',turnstileToken:'mock'};
test('all transitions, release and ownership',()=>{
  let n=transition(0,'0','take',123);assert.deepEqual(n,{s:1,owner:'123'});
  for(const [s,a,to] of [[1,'agree',2],[2,'start',3],[3,'finish',4],[4,'reopen',3],[1,'reject',5],[5,'restore',1]]) {
    assert.deepEqual(transition(s,'123',a,123),{s:to,owner:'123'});
    assert.equal(transition(s,'123',a,456),null);
  }
  assert.deepEqual(transition(1,'123','release',123),{s:0,owner:'0'});
  assert.equal(transition(0,'0','finish',123),null);
});
test('validation and escaping',()=>{assert.equal(validate(d).name,d.name);for(const bad of [{name:'x'},{phone:'123'},{message:'x'.repeat(1801)},{email:'bad'},{turnstileToken:''}])assert.throws(()=>validate({...d,...bad}));assert.equal(escapeHTML('<&>'),'&lt;&amp;&gt;');});
test('request protection and mocked form delivery',async()=>{
  const original=globalThis.fetch;const calls=[];
  globalThis.fetch=async(url,options)=>{calls.push({url,body:JSON.parse(options.body)});return Response.json(url.includes('siteverify')?{success:true,hostname:'example.test',action:'lead'}:{ok:true,result:{message_id:42}});};
  try{
    const req=(body=d,origin=env.ALLOWED_ORIGIN)=>new Request('https://worker.test/api/leads',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)});
    assert.equal((await worker.fetch(req(d,'https://evil.test'),env)).status,403);
    assert.equal((await worker.fetch(req({...d,name:''}),env)).status,400);
    assert.equal(calls.length,0);
    const r=await worker.fetch(req(),env);assert.equal(r.status,200);assert.deepEqual(await r.json(),{ok:true,id:'1'});assert.equal(calls.length,2);assert.match(calls[1].body.text,/&lt;&amp;&gt;/);
    assert.match(calls[1].body.text,/LandSoul · #1\n/);
    assert.equal(calls[1].body.reply_markup.inline_keyboard[0][0].text,'🙋 Взяти заявку');
    assert.equal((await worker.fetch(new Request('https://worker.test/telegram/webhook',{method:'POST',body:'{}'}),env)).status,403);
  }finally{globalThis.fetch=original;}
});

test('the counter starts at 1 and resumes from its only stored value', async () => {
  const kv = new Map();
  const state = {storage: {
    kv: {get: key => kv.get(key), put: (key, value) => kv.set(key, value)},
    transactionSync: fn => fn(),
  }};
  const request = () => new Request('https://counter.internal/next', {method:'POST'});
  const counter = new LeadCounter(state);
  const results = await Promise.all([counter.fetch(request()), counter.fetch(request())]);
  assert.deepEqual(await Promise.all(results.map(r=>r.json())), [{number:1},{number:2}]);
  assert.deepEqual(await (await new LeadCounter(state).fetch(request())).json(), {number:3});
  assert.deepEqual([...kv], [['last',3]]);
});
test('callbacks edit same card, outsiders only popup; forged/stale blocked',async()=>{
  const original=globalThis.fetch;const calls=[];
  globalThis.fetch=async(url,options)=>{calls.push({method:url.split('/').at(-1),body:JSON.parse(options.body)});return Response.json({ok:true,result:true});};
  const id=811,text=card(d,'TEST');
  const markup=await buttons(env,id,text,0,'0',0);
  const m={message_id:id,chat:{id:Number(env.TELEGRAM_CHAT_ID),type:'group'},from:{id:42,is_bot:true},text,reply_markup:markup};
  const invoke=async(message,data,user=123)=>worker.fetch(new Request('https://worker.test/telegram/webhook',{method:'POST',headers:{'X-Telegram-Bot-Api-Secret-Token':env.TELEGRAM_WEBHOOK_SECRET},body:JSON.stringify({callback_query:{id:'test',from:{id:user,first_name:'Олександр'},message,data}})}),env);
  try{
    for(const altered of [{...m,forward_origin:{type:'user'}},{...m,from:{id:43,is_bot:true}},{...m,text:card(d,'DIFFERENT')}]) {
      calls.length=0;await invoke(altered,markup.inline_keyboard[0][0].callback_data);
      assert.deepEqual(calls.map(c=>c.method),['answerCallbackQuery']);
    }
    calls.length=0;await invoke(m,markup.inline_keyboard[0][0].callback_data);
    const edit=calls.find(c=>c.method==='editMessageText');assert.equal(edit.body.message_id,id);assert.match(edit.body.text,/tg:\/\/user\?id=123/);
    const owned={...m,text:text.replace('🆕 Нова заявка\n👷 Відповідальний: Не призначено','📞 Очікуємо на результат\n👷 Відповідальний: Олександр'),reply_markup:edit.body.reply_markup};
    calls.length=0;await invoke(owned,owned.reply_markup.inline_keyboard[0][0].callback_data,456);assert.deepEqual(calls.map(c=>c.method),['answerCallbackQuery']);assert.equal(calls[0].body.text,'Цю заявку веде Олександр');
    calls.length=0;await invoke(m,markup.inline_keyboard[0][0].callback_data);assert.deepEqual(calls.map(c=>c.method),['answerCallbackQuery']);
    calls.length=0;await invoke(owned,'forged');assert.deepEqual(calls.map(c=>c.method),['answerCallbackQuery']);
    calls.length=0;await invoke({...owned,message_id:id+1},owned.reply_markup.inline_keyboard[0][0].callback_data);assert.deepEqual(calls.map(c=>c.method),['answerCallbackQuery']);
    calls.length=0;await invoke({...owned,chat:{id:9,type:'group'}},owned.reply_markup.inline_keyboard[0][0].callback_data);assert.deepEqual(calls.map(c=>c.method),['answerCallbackQuery']);
    for(const row of owned.reply_markup.inline_keyboard)assert.ok(new TextEncoder().encode(row[0].callback_data).length<=64);
  }finally{globalThis.fetch=original;}
});
test('rate limit, Turnstile denial and upstream failures',async()=>{
  const original=globalThis.fetch;
  const req=()=>new Request('https://worker.test/api/leads',{method:'POST',headers:{Origin:env.ALLOWED_ORIGIN,'Content-Type':'application/json'},body:JSON.stringify(d)});
  try {
    assert.equal((await worker.fetch(req(),{...env,FORM_LIMIT:{limit:async()=>({success:false})}})).status,429);
    globalThis.fetch=async()=>Response.json({success:true,hostname:'evil.test',action:'lead'});
    assert.equal((await worker.fetch(req(),env)).status,403);
    globalThis.fetch=async()=>{throw Error('network');};
    const offline=await worker.fetch(req(),env);
    assert.equal(offline.status,503);assert.equal((await offline.json()).uncertain,undefined);
    globalThis.fetch=async url=>Response.json(url.includes('siteverify')?{success:true,hostname:'example.test',action:'lead'}:{ok:false});
    const failedDelivery=await worker.fetch(req(),env);
    assert.equal(failedDelivery.status,503);assert.equal((await failedDelivery.json()).uncertain,true);
  } finally {globalThis.fetch=original;}
});
