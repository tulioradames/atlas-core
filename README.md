# Atlas Core

<p align="center"><img src="docs/portfolio-banner.svg" alt="Atlas Core — Gestão operacional, automação e redes" width="100%"></p>

![Versão](https://img.shields.io/badge/versão-2.6.0-7c3aed)
![JavaScript](https://img.shields.io/badge/JavaScript-F7DF1E?logo=javascript&logoColor=black)
![Node.js](https://img.shields.io/badge/Node.js-339933?logo=nodedotjs&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?logo=postgresql&logoColor=white)
[![Qualidade](https://github.com/tulioradames/atlas-core/actions/workflows/quality.yml/badge.svg)](https://github.com/tulioradames/atlas-core/actions/workflows/quality.yml)

## Visão geral

Plataforma web modular para centralizar documentação técnica, projetos, manutenções, expansões e informações de operações de rede. O projeto reúne gestão de processos, automação, integração de dados e controle de acesso em uma aplicação.

| Desafio operacional | Solução implementada |
| --- | --- |
| Informações dispersas | Quadros configuráveis, busca e armazenamento central |
| Controle de acesso | Autenticação própria e permissões por perfil |
| Falhas de comunicação | Reconexão, validação de gravação e recuperação local |
| Coleta de informações | Formulários públicos e anexos |
| Qualidade e manutenção | Testes automatizados, auditoria e homologação |

## Arquitetura em alto nível

```mermaid
flowchart LR
    A[Navegador] --> B[API Atlas]
    B --> C[(PostgreSQL)]
    B --> D[Arquivos privados]
    E[Formulários públicos] --> F[Serviço de formulários]
    F --> C
    F --> D
    A --> G[Serviço de arquivos operacionais]
    G --> H[Armazenamento central]
```

**Competências demonstradas:** desenvolvimento frontend e backend, APIs, bancos relacionais, autenticação, segurança de aplicações, automação e testes de regressão.

**Explore:** [Manual do usuário](manual.html) · [Segurança](SECURITY.md) · [Testes](tests/) · [Automação de qualidade](.github/workflows/quality.yml)

## Documentação técnica e histórico de versões

## Novidades da V2.6.0

**Revisões 7 a 10.** A Íris inicia em Groq + local e permite separar subelementos entre dois registros. É possível combinar filtros, criar ou reutilizar setores, criar registros e distribuir famílias por coluna. A prévia mostra quantos registros serão movidos e quais destinos serão usados. A sincronização do quadro é verificada antes da gravação.

Uma continuação pode usar a coluna ou o destino da última operação confirmada no quadro. Por exemplo, peça “Crie um setor por valor da coluna Região”, confirme a prévia e depois peça “Distribua os registros nos setores existentes pela mesma coluna”. Valores sem destino correspondente permanecem na origem. Para consultar sem mover, peça uma contagem por coluna.

**Revisão 6.** Quadros longos mantêm a posição lateral durante atualizações e arrastes. A Íris pode transformar colunas em subelementos inclusive em registros únicos, pedir a coluna em caso de dúvida e reaproveitar correções enquanto o usuário permanece no quadro. A integração opcional com a Groq usa a IA local como reserva.

Painéis com setores, cartões de observação, indicadores por seleção e subelementos. Íris local com histórico privado, conversa livre, análises e prévia de ações. Importação de planilhas com preservação de status.

Importação de pastas por setor: prévia, criação e atualização de registros, imagens, documentos e textos.

## Novidades da V2.5.7

- Correções da revisão de dezembro/2026.

Em instalações existentes, aplique `server/atlas-api/sql/011_correcoes_revisao_2026_12.sql`
(último passo da ordem em [Configuração](#configuração)).

## Novidades da V2.5.6.8

- a exclusão de usuários transfere formulários vinculados ao Root e remove conta e perfil na mesma transação, inclusive perfis sem conta correspondente.

## Novidades da V2.5.6.7

- registros e subitens podem ser arrastados pela alça para trocar de posição no mesmo nível e setor; o Atlas confirma a ordem no servidor antes de atualizar a interface.

## Novidades da V2.5.6.6

- imagens enviadas nas colunas de imagem são preservadas na resolução, no formato e nos bytes originais; não há mais redução para 1400 pixels nem recompressão no navegador.

## Novidades da V2.5.6.5

- o botão Novo elemento permanece visível enquanto a lista de registros do formulário é percorrida.

## Novidades da V2.5.6.4

- formulários públicos exibem o nome e os valores atuais das perguntas publicadas do registro selecionado;
- localizações mostram o mapa e imagens mostram miniaturas ampliáveis, inclusive anexos locais antigos;
- o serviço de formulários recebe a permissão de leitura necessária, mantendo o acesso restrito ao link, registro e coluna publicada.

## Novidades da V2.5.6.3

- seleção do registro e campos do formulário lado a lado no computador, com navegação simplificada no celular;
- valores atuais das perguntas publicadas aparecem para quem possui o link ao selecionar o registro;
- consulta limitada ao setor e aos campos publicados, sem expor arquivos ou colunas ocultas.

## Novidades da V2.5.6.2

- formulários públicos permitem criar e editar elementos e subelementos pelo mesmo link;
- o formulário organiza os registros como no setor do quadro, com ações na própria linha;
- a lista de registros é atualizada antes de preencher outra resposta pelo mesmo link;
- o servidor valida o tipo e o setor do registro antes de aceitar cada edição.
- links antigos restritos a subelementos continuam com as permissões originais.

## Novidades da V2.5.6.1

- somente no KMZ, a hierarquia é definida pelo tipo de item escolhido como principal;
- todos os tipos são importados; itens de outro tipo na mesma coordenada viram subitens do principal;
- KML e planilhas não exibem as opções exclusivas de KMZ.

## Novidades da V2.5.6

- importação KMZ com opção de setor único e item principal para coordenadas iguais;
- ordenação por distância a partir de uma coordenada de referência, sem alterar os registros salvos;
- modal de importação ajustado para não cortar o histórico do último lote.

## Novidades da V2.5.5

- o importador aceita KML e KMZ, detectando pastas, marcadores, traçados, coordenadas e campos adicionais;
- a prévia permite revisar o mapeamento antes de criar registros, grupos e colunas;
- a leitura rejeita arquivos inválidos e limita o volume descompactado.

## Novidades da V2.5.4

- formulários por link podem criar subelementos sob elementos do setor publicado;
- visitantes podem editar nome e campos publicados de subelementos existentes sem apagar dados não enviados;
- a gravação valida elemento pai, setor, quadro e campos no servidor.

## Novidades da V2.5.3

- alertas de prazo repetidos aparecem uma vez por item, nivel e vencimento;
- contador e leitura das notificacoes consideram as copias do mesmo alerta;
- varredura SQL gera notificacoes apenas apos reservar a marca do alerta, inclusive sob execucoes concorrentes;
- a migration nao exclui o historico nem altera os destinatarios.

Em instalacoes existentes, a migration `server/atlas-api/sql/010_sla_notificacoes_unicas.sql`
deve ser aplicada no banco separadamente; publicar os arquivos web nao altera a funcao SQL.

## Novidades da V2.5.2

- tela de conexao bloqueia os controles enquanto o servidor estiver indisponivel;
- novos itens e subitens aparecem somente apos confirmacao da gravacao no banco;
- reconexao automatica, com verificacao de disponibilidade antes das acoes protegidas;
- movimentacao verifica a existencia de itens e setor no servidor;
- falhas de sincronizacao tentam preservar uma copia local dos registros e referencias de anexos;
- testes de indisponibilidade, reconexao, recusa de gravacao e clique duplicado.

Sem migracao de banco nesta versao. Importacao e duplicacao mantem seus fluxos
de persistencia; a confirmacao antes da insercao local cobre a criacao direta.

## Novidades da V2.5.0

- autenticação, sessões e aprovação administrativa geridas pelo próprio Atlas;
- API própria entre navegador e PostgreSQL, sem acesso direto do cliente ao banco;
- perfis Visitante, Analista, Gestor e Root;
- perfil pessoal com foto privada, cargo, setor e telefone;
- recuperação de senha e troca de e-mail por códigos de uso único;
- formulários públicos, inclusive imagens e atualização de registros existentes;
- anexos privados de conversa e avatar armazenados no servidor;
- sincronização por consulta incremental ao banco;
- lista vertical de obras, filtros por coluna e configuração dedicada de quadro.
- armazenamento central no servidor, sem escolher provedor por quadro;
- presença de usuários e conversas privadas com anexos protegidos;
- Íris com processamento local, histórico privado, conversa livre e confirmação de ações;
- localização com mapa, identidade visual renovada e abertos recentemente;
- cliente da API com suporte a RPC single/maybeSingle, sem registros duplicados.

Alterações devem ser validadas primeiro em homologação e promovidas somente
após autorização explícita. Documentos de versões V2.0/V2.1 estão em
[`docs/archive/`](docs/archive/) apenas como histórico.

## Arquitetura

```text
Navegador -> API Atlas -> PostgreSQL
                    |-> disco local de arquivos privados
Link público -> serviço de formulários -> PostgreSQL + disco local
Anexos operacionais -> serviço central de arquivos no servidor
```

O navegador recebe somente a URL pública da API. Senhas do banco, segredos de
sessão, SMTP e chaves de assinatura ficam exclusivamente no servidor.

## Componentes

- `js/`, `css/`, `assets/`: aplicação web estática;
- `server/atlas-api/`: autenticação, Data API, RPCs e arquivos privados;
- `server/atlas-files/`: anexos operacionais no servidor próprio;
- `server-forms/`: formulários públicos e imagens recebidas por link;
- `server/atlas-api/sql/`: migrações idempotentes do banco;
- `appscript/`: compatibilidade histórica com anexos antigos do Google Drive;
- `tests/`: testes de regressão, segurança e regras operacionais.

## Configuração

1. Faça backup do banco e aplique os SQLs na ordem abaixo (todos são
   idempotentes; pule apenas o que já estiver aplicado). As RPCs dos
   formulários públicos ficam em `supabase/`, não em `server/atlas-api/sql/`.
   Veja também [`supabase/README.md`](supabase/README.md) sobre o esquema real.
   1. Instalação nova: restaure o esquema de `supabase/BASELINE_PRODUCAO.sql`
      (estado de produção de 2026-09-18). Em instalação existente, pule.
   2. Formulários públicos: `supabase/ATLAS_V2_4_5_FORMULARIOS.sql`,
      `supabase/ATLAS_V2_4_6_FORMULARIOS_IMAGENS.sql` e
      `supabase/ATLAS_V2_4_6_FORMULARIOS_REGISTROS_EXISTENTES.sql`.
   3. Contas e papéis da V2.5.0 (defina antes, na mesma sessão,
      `set atlas.root_email='root@example.com';`):
      `supabase/ATLAS_V2_5_0_PAPEIS.sql`, `ATLAS_V2_5_0_PERFIL.sql`,
      `ATLAS_V2_5_0_VISAO_SEM_PODER.sql`, `ATLAS_V2_5_0_FOTO_PERFIL.sql`,
      `ATLAS_V2_5_0_FOTO_GUARD_SEM_DONO.sql`, `ATLAS_V2_5_0_TROCA_EMAIL.sql` e
      `ATLAS_V2_5_0_CADASTRO_CONFIRMADO.sql`.
   4. API Atlas: `server/atlas-api/sql/001_contas_sessoes_atlas.sql` até
      `010_sla_notificacoes_unicas.sql`, em ordem numérica (a `004` reescreve as
      funções privadas criadas no passo 2).
   5. Formulários com subelementos e elementos:
      `supabase/ATLAS_V2_5_4_FORMULARIOS_SUBELEMENTOS.sql` e depois
      `supabase/ATLAS_V2_5_6_2_FORMULARIOS_ELEMENTOS.sql`.
   6. Correções da revisão de dezembro/2026:
      `server/atlas-api/sql/011_correcoes_revisao_2026_12.sql`.
   7. Formulários: aplique `supabase/ATLAS_V2_5_6_2_FORMULARIOS_VALORES_ATUAIS.sql` e `supabase/ATLAS_V2_5_6_4_FORMULARIOS_PREVIAS.sql`.
   8. Em `server/atlas-api/sql/`, aplique `011_exclusao_usuario_formularios.sql`, `012_iris_memory.sql` e `013_iris_history.sql`, nessa ordem.

A Íris usa dois serviços privados na rede da API: `atlas-semantic:8080` (classificação em `server/atlas-ia`) e `iris-chat:8080` (servidor llama.cpp com API de chat compatível e streaming). Não exponha essas portas publicamente. Os pesos dos modelos não estão incluídos.

Para interpretar continuações, a API do Atlas compara os nomes visíveis de colunas e setores com o histórico do usuário naquele quadro. Quando há uma referência identificável, a Groq recebe um marcador como `@field` ou `@target`, sem o nome original. O texto digitado na própria pergunta é enviado como está.

A Íris inicia em **Groq + local**, com a autorização de envio desmarcada a cada nova sessão. A opção **Somente local** mantém as consultas no Atlas. Para habilitar a opção externa, configure `ATLAS_HELP_KEY_FILE` na API com o caminho de um arquivo de segredo fora do repositório. No modo **Groq + local**, após autorização, a Íris envia à Groq a pergunta atual, sem anexar histórico nem linhas do quadro. Não inclua dados confidenciais na pergunta. As propostas de alteração exigem confirmação.

Se faltar a chave, a cota acabar ou a consulta falhar, o Atlas usa o processamento local. Os limites internos são por processo e não substituem os limites da conta na Groq.
2. Crie um usuário PostgreSQL exclusivo para a API e conceda a ele o papel
   `atlas_app_user` e acesso às tabelas internas da API.
3. Configure os serviços por variáveis de ambiente fora do repositório.
4. Defina `API_URL` e `PUBLIC_FORMS_ORIGIN` em `config/config.js`.
5. Mantenha `_headers` e `worker-security.js` alinhados com os domínios próprios.
6. Rode as verificações antes de qualquer publicação.

## Segurança

- nunca publique senhas, tokens, credenciais SMTP ou segredos de assinatura;
- sessões usam tokens opacos, com apenas o hash persistido;
- toda consulta operacional executa com RLS e contexto de usuário;
- tabelas e funções expostas pela API usam listas explícitas;
- mutações sem filtro são bloqueadas;
- uploads têm limite, validação de tipo e caminho normalizado;
- produção exige backup, plano de reversão e autorização específica.

## Desenvolvimento

Gerenciador de pacotes: **pnpm** (`pnpm-lock.yaml`). A única dependência de
desenvolvimento é o PGlite, usado pelos testes de banco.

```powershell
pnpm install --frozen-lockfile
pnpm run test:all        # suítes unitárias (as mesmas que o deploy exige)
pnpm run check:js        # node --check em todo JavaScript publicado
pnpm run test:forms      # formulários e SLA contra PostgreSQL em PGlite
pnpm run test:api        # server/atlas-api (node --test, sem banco)
pnpm run test:files      # server/atlas-files
pnpm run checksums       # regrava CHECKSUMS_SHA256.txt (rode antes do commit)
```

Os testes de navegador (`pnpm run test:browser-all`) precisam do Playwright,
que não fica no lockfile: instale-o à parte e aponte `PLAYWRIGHT_PACKAGE` para a
pasta do pacote (o CI fixa a versão em `.github/workflows/quality.yml`).
Capturas de tela vão para `test-results/`.

O teste integrado da API requer uma API e uma base descartáveis. Sem
`TEST_API_BASE` ele falha com "NAO EXECUTADO" (não conta como aprovado); no CI
só roda quando a variável de repositório `TEST_API_BASE` existe:

```powershell
$env:TEST_API_BASE = "http://127.0.0.1:8790"
$env:ATLAS_DATABASE_URL = "postgresql://usuario:senha@host/banco_teste"
node server\atlas-api\tests\integration-smoke.cjs
```

## Publicação

O script `deploy-cloudflare.ps1` publica em `SEU-WORKER-HOMOLOG` por padrão e verifica
se `API_URL` pertence à homologação. Produção só é aceita com o parâmetro de
confirmação explícito documentado no próprio script.

### Variáveis de ambiente do servidor

Modelos em `server/atlas-api/.env.example`, `server/atlas-files/.env.example` e
`server-forms/.env.example`. Pontos que quebram o uso se ficarem de fora:

- `ATLAS_PROXY_SECRET` (API, formulários **e** segredo do Worker com o mesmo
  nome): o Worker repassa o IP real do navegador em `X-Atlas-Client-IP`, aceito
  só com esse segredo. Sem ele, atrás do Worker todos chegam com o mesmo IP e o
  limite de login/recuperação vale para a empresa inteira. O deploy preserva os
  segredos do Worker (`keep_bindings`).
- `ATLAS_TRUSTED_PROXIES` (API) e `ATLAS_FORMS_TRUSTED_PROXIES` (formulários):
  IPs de proxy cujo `CF-Connecting-IP`/`X-Forwarded-For` valem. Sem segredo e
  sem lista, os serviços avisam no log e usam o `X-Forwarded-For` anexado por
  proxy de rede privada (aproximado). `ATLAS_FORMS_TRUST_PROXY=1` é legado:
  confia em qualquer proxy de rede privada.
- `ATLAS_ORIGENS` (arquivos): origens que podem chamar o conector; vazio usa
  `ATLAS_ALLOWED_ORIGINS`. Sem nenhum dos dois, envio/prévia/lixeira de anexos
  falham no navegador.
- `ATLAS_LINK_LEGADO` (arquivos): `1` por padrão. Desligar (`0`) só depois que
  todos os navegadores usarem a versão que pede links com validade.

## Direitos de uso

Copyright (c) 2026 Túlio Radamés. Todos os direitos reservados.

O código próprio do Atlas neste repositório não é oferecido sob uma licença de código aberto. A publicação no GitHub não concede a terceiros autorização para usar, modificar, distribuir ou explorar comercialmente o software. Qualquer autorização de uso deve ser concedida por escrito pelo titular, respeitados os Termos de Serviço do GitHub e a legislação aplicável.

Bibliotecas e componentes de terceiros mantêm suas respectivas licenças.

---

[Portfólio profissional — Túlio Radamés](https://github.com/tulioradames)
