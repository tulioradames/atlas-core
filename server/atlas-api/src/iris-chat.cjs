'use strict';
const endpoint='http://iris-chat:8080/v1/chat/completions';
const clean = text => String(text).replace(/<\|[^|]*\|>/g,'').replace(/\/(?:no_)?think\b/g,'');
function messages(question,turns) {
  const system='Você é Íris do Atlas. Responda em português brasileiro, em até 3 frases. Não invente dados nem afirme executar ações.';
  let remaining=Math.min(420,Math.max(0,800-question.length));
  const recent=[];
  for(const turn of turns){
    if (remaining<120) break;
    const user=clean(turn.question).slice(0,Math.min(220,remaining-80));
    const reply=clean(turn.outcome||turn.answer).slice(0,Math.min(480,remaining-user.length));
    remaining-=user.length+reply.length;
    recent.unshift({role:'user',content:user},{role:'assistant',content:reply});
  }
  return [{role:'system',content:system},...recent,{role:'user',content:clean(question)}];
}
async function* deltas(body){
  const decoder=new TextDecoder();
  let buffer='';
  for await(const chunk of body){
    buffer+=decoder.decode(chunk,{stream:true});
    const lines=buffer.split('\n');
    buffer=lines.pop();
    for(const line of lines) {
      if (!line.startsWith('data:')) continue;
      const data=line.slice(5).trim();
      if(data==='[DONE]') return;
      const choice=JSON.parse(data).choices?.[0];
      const token=choice?.delta?.content;
      if(typeof token==='string' && token) yield token;
      if(choice?.finish_reason==='length') yield '\n\n[Limite da resposta. Peça para continuar.]';
    }
  }
  throw Error('stream');
}
async function chat(res,request,question,turns) {
  const abort=new AbortController();
  const stop=()=>abort.abort();
  res.once('close',stop);
  res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8','Cache-Control':'no-store, no-transform','X-Accel-Buffering':'no'});
  const send=data=>{if(!res.destroyed) res.write(JSON.stringify(data)+'\n');};
  send({waiting:true});
  const timer=setInterval(()=>send({waiting:true}),10000);
  const timeout=setTimeout(stop,240000);
  try {
    const response=await request(endpoint,{method:'POST',redirect:'error',signal:abort.signal,
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({messages:messages(question,turns),stream:true,temperature:.45,max_tokens:180,repeat_penalty:1.1})});
    if(!response.ok) throw Error();
    let length=0;
    for await(const text of deltas(response.body)){
      length+=text.length;
      if(length>6000) throw Error();
      send({text});
    }
    if(!length) throw Error();
    send({done:true});
  } catch {
    send({error:'Não consegui concluir a resposta local. Tente uma pergunta mais curta.'});
  } finally {
    clearInterval(timer); clearTimeout(timeout); stop(); res.off('close',stop);
    if(!res.destroyed) res.end();
  }
}
module.exports={chat,messages,deltas};
