'use strict';
// The model can describe a projection, never code. Field resolution, predicates and
// aggregation run against the same permission-checked snapshot in either mode.
(function(root) {
  const norm=v=>String(v??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim().replace(/\s+/g,' ');
  const words=v=>' '+norm(v).replace(/[^\p{L}\p{N}]+/gu,' ').trim()+' ';
  const mentions=(q,v)=>!!norm(v) && words(q).includes(words(v));
  const numbers=['zero','um','dois','tres','quatro','cinco','seis','sete','oito','nove','dez'];
  const fmt=v=>v.toLocaleString('pt-BR',{maximumFractionDigits:4});
  const numeric=c=>['number','currency','percentage'].includes(c.type);
  const labels={count:'Contagem',sum:'Soma',average:'Média',median:'Mediana',min:'Mínimo',max:'Máximo',distinct:'Valores distintos'};
  const operators={eq:'=',ne:'≠',gt:'>',gte:'≥',lt:'<',lte:'≤',contains:'contém',empty:'vazio',filled:'preenchido'};
  const action=/\b(cri\w+|mov\w+|distribu\w+|transfer\w*|transfir\w+|cadastr\w*|exclu\w+|apag\w+|alter\w+|marqu\w*|atualiz\w*|convert\w*|transform\w*|abra|abrir|agend\w*|program\w*|painel|dashboard|grafico|import\w*|separ\w*|divid\w*)\b/;
  function intent(text) {
    const q=norm(text);
    if (/\b(como faco|como posso|me ensine|o que conversamos|historico de conversas)\b/.test(q)) return false;
    if (action.test(q) && !/\b(nao|sem alterar|sem mover)\b/.test(q)) return false;
    return /\b(som[ae]r?|total|media|mediana|minimo|maximo|ranking|top|mais car[oa]s?|mais barat[oa]s?|maiores|menores|duplicad\w*|repetid\w*|gasto\w*|conte|contar|quantidade|quant[oa]s?|existe|existem|ha|acima|abaixo)\b/.test(q);
  }
  function fail(message) { throw new Error(message); }
  function number(raw) {
    if (typeof raw==='number') return Number.isFinite(raw)?raw:null;
    let s=norm(raw);
    if (numbers.includes(s)) return numbers.indexOf(s);
    if (!s || !/^[+-]?[\d.,]+$/.test(s)) return null;
    if (s.includes(',')) s=s.replace(/\./g,'').replace(',','.');
    const n=Number(s);
    return Number.isFinite(n)?n:null;
  }
  function scope(text) {
    const q=norm(text);
    const sub=/\b(sub[ -]?(itens|item|elementos?)|filhos?)\b/.test(q);
    if (sub && /\b(inclu[ií]\w*|inclusive|junto com|pais e|com os|e os|elementos e)\b/.test(q) &&
        !/\b(sem|nao|exceto|excluindo)\b/.test(q)) return 'all';
    if (sub && /\b(sem|nao incluir|exceto|excluindo|desconsider\w*|ignor\w*)\b/.test(q)) return 'parents';
    if (sub) return 'children';
    if (/\b(principais|principal|pais)\b/.test(q)) return 'parents';
    return '';
  }

  function compile(question,columns,groups,proposal={}) {
    const q=norm(question), model=proposal.query||{};
    const regular=columns.filter(c=>numeric(c)||['status','select','date','text','checkbox'].includes(c.type));
    const pseudo=[{name:'Registro',kind:'item'},{name:'Setor',kind:'group'}];
    function resolve(name) {
      const key=norm(name);
      let matches=regular.filter(c=>norm(c.name)===key);
      if (!matches.length && /^(registro|registros|nome|nome do (registro|item|elemento)|item|elemento)$/.test(key)) return pseudo[0];
      if (!matches.length && /^(grupo|setor|setores)$/.test(key)) return pseudo[1];
      if (!matches.length && key==='status') matches=regular.filter(c=>c.type==='status');
      if (matches.length!==1) fail('Não identifiquei uma coluna única e acessível para “'+name+'”. Informe o título exato.');
      return matches[0];
    }
    const selected=/\b(selecionad\w*|selecao)\b/.test(q);
    const hierarchy=scope(q);
    const duplicates=/\b(duplicad\w*|repetid\w*)\b/.test(q);
    const ranking=/\b(top|ranking|mais car[oa]s?|mais barat[oa]s?|maiores|menores|ordem (de)?crescente)\b/.test(q);
    const exists=/\b(ha|existe|existem|tem algum)\b/.test(q) && !/\b(quant\w*|conte|contar|total)\b/.test(q);
    const named=regular.filter(c=>mentions(q,c.name));
    const isAmount=/\b(som[ae]r?|total|gast\w*|media|mediana|minimo|maximo)\b/.test(q);
    const measures=named.filter(numeric);
    const inferred=measures.length===1?measures[0]:!measures.length&&regular.filter(numeric).length===1?regular.find(numeric):null;
    const fields=new Set(), groupBy=[], filters=[];
    function use(c){fields.add(c);return c;}
    function group(c){if (!groupBy.includes(c)) groupBy.push(use(c));}
    function add(c,op,value) {
      if (!Object.hasOwn(operators,op)) fail('Operador inválido.');
      if (['empty','filled'].includes(op)) value='';
      else if (!norm(value)) fail('Falta o valor do filtro de '+c.name+'.');
      else if (numeric(c)) {
        value=number(value);
        if (value===null) fail('O filtro de '+c.name+' exige um número.');
      } else if (!['eq','ne','contains'].includes(op)) fail('Comparação numérica exige uma coluna numérica.');
      if (!filters.some(t=>t.c===c && t.op===op && norm(t.value)===norm(value))) filters.push({c:use(c),op,value});
    }
    if (/\b(ou|ontem|hoje|semana|mes|ano|ultimos|ultimas|entre\s+\d)\b/.test(q.replace(/(maior|menor) ou igual/g,'')))
      fail('Esse recorte exige uma condição alternativa ou temporal. Não calculei um total sem esse filtro.');
    const inspect=proposal.action==='plan' && proposal.steps?.length===1 && proposal.steps[0].op==='inspect'?proposal.steps[0]:null;
    const by=model.groupBy|| (inspect?[inspect.by]:[]);
    for (const name of by) group(resolve(name));
    for (const c of [...regular,...pseudo]) {
      const label=norm(c.name);
      if (['por ','por cada ','de cada ','agrupado por ','por valor da coluna '].some(p=>mentions(q,p+label))) group(c);
    }
    if (duplicates) {groupBy.length=0;group(pseudo[1]);group(pseudo[0]);}
    const tests=model.where||inspect?.where||[];
    for (const t of tests) add(resolve(t.field),t.op,t.value);
    const nameFilter=q.match(/\b(?:registro|nome)\s+contem\s+["“]?([^"”?.!,]+)/) ||
      q.match(/\b(?:tem|tenham|com|contem|possuem)\s+["“]?([^"”?.!,]+?)["”]?\s+no nome\b/);
    if (nameFilter && !filters.some(t=>t.c.kind==='item'))
      add(pseudo[0],'contains',nameFilter[1].split(/\s+e\s+/)[0]);
    // Cross-check the model against explicit values. A missing filter must not
    // silently turn a scoped request into an aggregate over the entire board.
    for (const g of groups) {
      if (mentions(q,'setor '+g.name)||mentions(q,'grupo '+g.name)) add(pseudo[1],'eq',g.name);
    }
    for (const c of named) {
      const label=norm(c.name), pos=q.indexOf(label);
      const before=q.slice(0,pos).trim(), tail=q.slice(pos+label.length).replace(/^[\s:="“”]+/,'').replace(/[.?!]+$/,'');
      if (/\bsem$/.test(before) || /^(vazi[oa]|em branco|nao preenchid[oa])\b/.test(tail)) {add(c,'empty','');continue;}
      const comparison=tail.match(/^(maior ou igual a|menor ou igual a|maior que|menor que|acima de|abaixo de|igual a|>=|<=|>|<)\s*(\S+)/);
      if (comparison && numeric(c)) {
        const op=/maior ou|>=/.test(comparison[1])?'gte':/menor ou|<=/.test(comparison[1])?'lte':
          /maior|acima|>/.test(comparison[1])?'gt':/menor|abaixo|</.test(comparison[1])?'lt':'eq';
        add(c,op,comparison[2]);
      }
      const projected=model.metrics?.some(m=>norm(m.field)===label);
      if (!numeric(c) && !projected && !groupBy.includes(c) && !filters.some(t=>t.c===c) && tail && !/^[,;:]/.test(tail) &&
          !/^(dos?|das?|por|somente|apenas|sem|incluindo|e|em|no|na|para|considerando)\b/.test(tail)) {
        const part=tail.split(/\s+(?:e|com|cujo|onde|por|sem|incluindo|considerando|em uma|apenas|somente)\s+/)[0];
        add(c,/^contem /.test(part)?'contains':'eq',part.replace(/^(igual a|contem|e )\s*/,'').replace(/["”]+$/,''));
      }
    }
    if (/\bsem\b/.test(q) && !filters.some(t=>t.op==='empty') && !/\bsem (incluir|considerar|os |as |sub|filh|alterar|mover|filtros?)/.test(q))
      fail('Qual coluna deve estar vazia?');
    if (/\b(acima|abaixo|maior que|menor que|igual a|contem|cujo|onde|com valor|no nome|com prioridade)\b/.test(q) && !filters.length)
      fail('Não identifiquei o campo e o valor da condição. Não calculei um total geral.');
    if (/\b(por|de cada)\s+/.test(q) && !groupBy.length && !/\b(por favor|por ordem)\b/.test(q))
      fail('Qual é o título da coluna de agrupamento?');
    const detect=[['median',/\bmediana\b/],['average',/\bmedia\b/],['min',/\bminimo\b/],['max',/\bmaximo\b/],['sum',/\b(som[ae]r?|total|gast\w*)\b/]];
    let metrics=model.metrics||[];
    const explicit=detect.filter(([,r])=>r.test(q)).map(([op])=>op);
    if (duplicates || exists) metrics=[{op:'count'}];
    else if (ranking && !groupBy.length) metrics=[];
    else if (!metrics.length || (isAmount && explicit.length && metrics.every(m=>m.op==='count') && !/\b(quantidade|quantos|quantas)\b/.test(q))) {
      metrics=explicit.length?explicit.map(op=>({op})):[{op:'count'}];
    }
    const bindNumber=name=>{
      const c=name?resolve(name):inferred;
      if (!c || !numeric(c) || (!measures.length && named.length && !name && !ranking && !filters.length && !groupBy.length))
        fail('Indique uma coluna numérica pelo nome. Ex.: “Some a coluna Valor”.');
      return use(c);
    };
    const projections=metrics.map(({op,field})=>{
      if (!Object.hasOwn(labels,op)) fail('Operação de cálculo indisponível.');
      return {op,c:op==='count'?null:op==='distinct'?use(resolve(field)):bindNumber(field)};
    });
    const order=ranking&&!groupBy.length?bindNumber(model.sortField||metrics[0]?.field):null;
    if (!filters.length && !groupBy.length && projections.some(m=>m.c)) {
      const residue=regular.reduce((s,c)=>s.replaceAll(norm(c.name),' '),q)
        .replace(/\b(dos?|das?)\s+(?:itens|elementos|registros|subitens|subelementos|filhos|pais|selecionad\w*|coluna|campo|quadro|todos|todas|selecao|principais)\b/g,' ');
      if (/\b(?:da|do|apenas|somente|com|para|em)\s+(?!dos?\b|das?\b|os\b|as\b|sub\w*\b|filhos\b|pais\b|selecionad\w*\b|media\b|todos\b|principais\b|uma tabela\b)[a-z]/.test(residue) &&
          !/incluindo|incluir|subelementos|subitens/.test(q))
        fail('Falta identificar uma condição da consulta. Informe a coluna e o valor do filtro.');
    }
    const explicitLimit=q.match(/\b(\d+|um|dois|tres|quatro|cinco|seis|sete|oito|nove|dez)\s+(?:maiores|menores|elementos|registros|itens|mais)\b/);
    const limit=explicitLimit?number(explicitLimit[1]):model.limit||10;
    const level=hierarchy||model.level||(inspect||projections[0]?.op==='count'?'parents':'all');
    if (!['parents','children','all'].includes(level) || !Number.isInteger(limit)||limit<1||limit>100) fail('Confira o nível e o limite da consulta (1 a 100).');
    if (!projections.length&&!order) fail('Qual medida devo calcular?');
    return {fields:[...fields],filters,groupBy,projections,level,selected,order,limit,duplicates,exists,
      ascending:/\b(menores|mais barat\w*|crescente)\b/.test(q)||model.direction==='asc',ranking};
  }

  function run(plan,rows) {
    const {level,selected,filters,fields,groupBy,projections,order,limit}=plan;
    const matches=[], buckets=new Map();
    let considered=0;
    for (const row of rows) {
      if ((selected&&!row.selected)||(level==='parents'&&row.child)||(level==='children'&&!row.child)) continue;
      considered++;
      const values=new Map();
      let applicable=true;
      for (const c of fields) {
        const raw=c.kind==='group'?row.group:c.kind==='item'?row.name:row.read(c);
        if (raw===undefined) {applicable=false;break;}
        if (raw!==null && typeof raw==='object') fail('Não posso comparar valores compostos de '+c.name+'.');
        const n=numeric(c)&&norm(raw)?number(raw):raw;
        if (numeric(c)&&norm(raw)&&n===null) fail('Número inválido em '+c.name+'. Confira os dados.');
        values.set(c,n);
      }
      if (!applicable) continue;
      if (!filters.every(({c,op,value})=>{
        const a=values.get(c);
        if (op==='empty') return !norm(a);
        if (op==='filled') return !!norm(a);
        if (!norm(a)) return false;
        switch(op) {
          case 'eq':return norm(a)===norm(value);
          case 'ne':return norm(a)!==norm(value);
          case 'contains':return norm(a).includes(norm(value));
          case 'gt':return a>value;
          case 'lt':return a<value;
          case 'gte':return a>=value;
          case 'lte':return a<=value;
        }
      })) continue;
      const rec={row,values};
      matches.push(rec);
      const names=groupBy.map(c=>norm(values.get(c))?String(values.get(c)):'Sem valor');
      const key=JSON.stringify(groupBy.map(c=>norm(values.get(c))));
      if (!buckets.has(key)) buckets.set(key,{names,rows:[]});
      buckets.get(key).rows.push(rec);
    }
    if (selected && !considered) fail('Selecione as linhas que deseja consultar.');
    const scope={parents:'elementos principais',children:'subelementos',all:'principais e subelementos'}[level];
    const head=[selected?'seleção':'quadro',scope,...filters.map(t=>[t.c.name,operators[t.op],t.value].join(' ').trim()),matches.length+' registro(s)'].join(' · ');
    if (!matches.length) return head+'\nNenhum registro corresponde ao recorte.';
    if (plan.exists) return head+'\nSim: '+matches.slice(0,5).map(r=>r.row.name).join(', ')+'.';
    const direction=plan.ascending?1:-1;
    if (order) {
      const ranked=matches.filter(r=>norm(r.values.get(order))).sort((a,b)=>direction*(a.values.get(order)-b.values.get(order)));
      if (!ranked.length) fail('Não há números preenchidos em '+order.name+'.');
      return [head,order.name+' · '+(direction===1?'crescente':'decrescente'),...ranked.slice(0,limit).map((r,i)=>
        (i+1)+'. '+r.row.name+' · '+fmt(r.values.get(order)))].join('\n');
    }
    const aggregate=(records,{op,c})=>{
      if (op==='count') return {value:records.length,n:records.length};
      const values=records.map(r=>r.values.get(c)).filter(v=>norm(v));
      const n=values.length;
      if (!n) return {value:null,n};
      if (op==='distinct') return {value:new Set(values.map(norm)).size,n};
      if (op==='sum'||op==='average') {
        const sum=values.reduce((a,b)=>a+b,0);
        return {value:op==='average'?sum/n:sum,n};
      }
      values.sort((a,b)=>a-b);
      return {value:op==='min'?values[0]:op==='max'?values[n-1]:(values[Math.floor((n-1)/2)]+values[Math.floor(n/2)])/2,n};
    };
    const results=[...buckets.values()].filter(b=>!plan.duplicates||b.rows.length>1)
      .map(b=>({name:b.names.join(' / '),cells:projections.map(m=>aggregate(b.rows,m))}));
    if (!results.length) return head+'\nNenhuma repetição encontrada.';
    if (plan.ranking) results.sort((a,b)=>direction*(a.cells[0].value-b.cells[0].value));
    const titles=projections.map(m=>labels[m.op]+(m.c?' de '+m.c.name:''));
    const lines=[head];
    const cap=plan.ranking?limit:50;
    if (groupBy.length) lines.push(groupBy.map(c=>c.name).join(' / ')+' | '+titles.join(' | '));
    for (const r of results.slice(0,cap)) {
      const cells=r.cells.map(({value,n},i)=>{
        if (value!==null&&!Number.isFinite(value)) fail('Resultado fora da faixa numérica.');
        const s=value===null?'Sem valores':fmt(value);
        return groupBy.length?s:titles[i]+': '+s+' ('+n+' valores)';
      });
      lines.push(groupBy.length?r.name+(plan.duplicates?' × ':': ')+cells.join(' | '):cells.join('\n'));
    }
    if (results.length>cap) lines.push('Exibindo '+cap+' de '+results.length+' grupos.');
    return lines.join('\n').slice(0,15000);
  }
  const api={compile,run,intent};
  if (typeof module==='object' && module.exports) module.exports=api;
  else root.AtlasQuery=api;
})(globalThis);
