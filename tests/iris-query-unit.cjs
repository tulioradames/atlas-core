'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {compile,run,intent}=require('../js/iris-query.js');
const columns=[{name:'Peso',type:'number'},{name:'Cor',type:'text'},{name:'Lote',type:'text'}];
const rows=[[0,'Azul',''],[4,'Verde','a'],[13,'Azul','b'],[5,'Verde','c'],[8,'Verde','']].map(([Peso,Cor,Lote],i)=>({
  group:'Estoque',name:'Caixa '+i,child:i>=3,selected:i===1||i===2,read:c=>({Peso,Cor,Lote})[c.name]
}));
function ask(text,query) {return run(compile(text,columns,[{name:'Estoque'}],{query}),rows);}
test('recortes independentes de valores e nomes do quadro',()=>{
  assert.match(ask('Some Peso incluindo os filhos'),/Peso: 30 /);
  assert.match(ask('Some Peso sem incluir filhos'),/Peso: 17 /);
  assert.match(ask('Qual a média de Peso só dos subitens?'),/Peso: 6,5 /);
  assert.match(ask('Some Peso dos selecionados'),/Peso: 17 /);
  assert.match(ask('Mediana de Peso dos selecionados'),/Peso: 8,5 /);
  assert.match(ask('Some Peso da Cor Verde'),/Peso: 17 /);
  assert.match(ask('Some Peso por Cor sem filhos'),/Verde: 4/);
  assert.match(ask('Quantos registros por Cor com Peso igual a zero?'),/Azul: 1/);
  assert.match(ask('Conte por Cor os itens sem Lote'),/Azul: 1/);
  assert.match(ask('Conte por Cor onde o Registro contém Caixa'),/Azul: 2/);
  assert.match(ask('Existe Peso acima de 10?'),/Caixa 2/);
  assert.match(ask('Dois maiores valores de Peso entre elementos principais'),/Caixa 2.*13\n2. Caixa 1.*4/);
});
test('composição de projeções, escopo e grupos sem frase cadastrada',()=>{
  const q={level:'all',groupBy:['Cor'],metrics:[{op:'min',field:'Peso'},{op:'max',field:'Peso'},{op:'distinct',field:'Lote'}],
    where:[{field:'Peso',op:'gte',value:'4'}]};
  assert.match(ask('Por Cor compare extremos de Peso e variedade de Lote, mínimo de corte 4',q),/Verde: 4 \| 8 \| 2/);
});
test('não ignora condições, campos ambíguos ou falta de acesso',()=>{
  assert.throws(()=>ask('Some Peso da Filial Norte'),/condição/);
  assert.throws(()=>ask('Some Peso por Cidade'),/agrupamento/);
  assert.throws(()=>ask('Some Cor'),/numérica/);
  assert.throws(()=>compile('Some Peso',[...columns,...columns],[]),/numérica|única/);
  assert.throws(()=>run(compile('Some Peso',columns,[]),[{read(){throw Error('sem acesso')}}]),/sem acesso/);
  assert.equal(intent('Crie um registro no setor 4'),false);
});
