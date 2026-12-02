# API de leads com n8n

**[Testar a demo pública ↗](https://api-leads-n8n.onrender.com/)** · [Ver testes no GitHub Actions](https://github.com/cadualvg/api-leads-n8n/actions/workflows/test.yml)

Uma demo de portfólio em Node.js, TypeScript e Express. A API recebe leads por webhook, deduplica eventos no PostgreSQL embarcado com PGlite e registra cada tentativa de entrega ao n8n. Os cenários usam leads fictícios com e-mails `example.test`. O workflow responde às requisições de teste sem enviar mensagens ou gravar em sistemas externos.

**Fluxo de entrega** `API → fila no PostgreSQL → worker de entrega → n8n`

## Experimentar a demo

Escolha um cenário e clique em **Rodar cenário**. O painel mostra o percurso do evento e o histórico de entrega.

| Cenário | Resultado esperado |
| --- | --- |
| **Lead duplicado** | A primeira requisição recebe `202`, a segunda recebe `200` com `duplicate: true`. O banco conserva um único evento, com uma tentativa bem-sucedida. |
| **Falha e reenvio** | A primeira tentativa recebe `503`. A API agenda um reenvio automático e registra o `200` da segunda tentativa no mesmo histórico. |

## Decisões técnicas

- **Um evento por ID, mesmo com requisições simultâneas.** O PostgreSQL insere o evento uma única vez. Se o mesmo ID chegar novamente, a API compara os dados e retorna `200` para uma repetição ou `409` para um conflito. [Gravação e deduplicação](https://github.com/cadualvg/api-leads-n8n/blob/4419a47c6e332d9ce0f7a2e0c9c650879565ce10/src/store.ts#L69-L87) · [Respostas da API](https://github.com/cadualvg/api-leads-n8n/blob/4419a47c6e332d9ce0f7a2e0c9c650879565ce10/src/server.ts#L92-L99) · [Teste de concorrência e conflito](https://github.com/cadualvg/api-leads-n8n/blob/4419a47c6e332d9ce0f7a2e0c9c650879565ce10/test/demo.test.ts#L98-L109)
- **Reenvio com histórico por evento.** O worker reserva a entrega e registra a tentativa em uma transação. Se a falha for transitória, a entrega inicial e os reenvios somam até três tentativas, com 2,5 segundos de intervalo por padrão. Cada envio ao webhook usa o mesmo `eventId` no cabeçalho `Idempotency-Key`. Um destino que grava dados precisa usar essa chave para evitar gravar o mesmo evento duas vezes. [Reserva e registro das tentativas](https://github.com/cadualvg/api-leads-n8n/blob/4419a47c6e332d9ce0f7a2e0c9c650879565ce10/src/store.ts#L115-L150) · [Envio ao webhook](https://github.com/cadualvg/api-leads-n8n/blob/4419a47c6e332d9ce0f7a2e0c9c650879565ce10/src/delivery.ts#L20-L39) · [Teste do reenvio e da chave repetida](https://github.com/cadualvg/api-leads-n8n/blob/4419a47c6e332d9ce0f7a2e0c9c650879565ce10/test/demo.test.ts#L111-L123)
- **Histórico durável no ambiente local.** Ao reabrir o mesmo diretório do banco, a API consegue identificar eventos já recebidos e consultar suas tentativas. [Consulta do histórico](https://github.com/cadualvg/api-leads-n8n/blob/4419a47c6e332d9ce0f7a2e0c9c650879565ce10/src/store.ts#L89-L103) · [Teste de persistência após reiniciar](https://github.com/cadualvg/api-leads-n8n/blob/4419a47c6e332d9ce0f7a2e0c9c650879565ce10/test/demo.test.ts#L125-L148)

## Rodar localmente

Na pasta do projeto, com Node.js 24 instalado, execute:

```sh
npm ci
npm start
```

Abra [a demo local](http://127.0.0.1:3100). A API local usa uma instância do processo e persiste em `.data/postgres`.

Por padrão, o painel indica **Simulado**. O servidor API e o banco funcionam localmente, e o próprio processo simula as respostas do destino. Para passar por um workflow do n8n, use a configuração abaixo.

## Conectar ao n8n local

O [workflow importável](n8n/lead-delivery.json) é compatível com n8n 2.23.4. Ele recebe `POST /webhook/lead-delivery-demo` e exige que o cabeçalho `Idempotency-Key` corresponda ao `eventId`. O export vem inativo e não contém credenciais.

Em um terminal PowerShell, configure e inicie uma instância isolada do n8n. Os dados da instância ficam em `.runtime/n8n-user` dentro do projeto.

```powershell
$env:N8N_USER_FOLDER = Join-Path (Get-Location).Path '.runtime/n8n-user'
$env:N8N_HOST = '127.0.0.1'
$env:N8N_LISTEN_ADDRESS = '127.0.0.1'
$env:N8N_PORT = '5679'
$env:N8N_RUNNERS_BROKER_PORT = '5680'
$env:N8N_DIAGNOSTICS_ENABLED = 'false'
$env:N8N_VERSION_NOTIFICATIONS_ENABLED = 'false'
npx --yes n8n@2.23.4 import:workflow --input=n8n/lead-delivery.json
npx --yes n8n@2.23.4 publish:workflow --id=leadDeliveryDemo01
npx --yes n8n@2.23.4 start
```

Em outro terminal PowerShell, na pasta do projeto, aponte a API para o webhook. Encerre a API anterior com `Ctrl+C` se ela já estiver rodando.

```powershell
$env:N8N_WEBHOOK_URL = 'http://127.0.0.1:5679/webhook/lead-delivery-demo'
npm start
```

Abra a demo novamente e confira a indicação **Destino n8n** no painel. O arquivo [.env.example](.env.example) mostra as opções locais de porta, pasta do banco e intervalo de reenvio.

Se preferir o n8n em contêiner, estes comandos usam a imagem oficial e publicam a porta apenas no loopback. Execute `docker exec` depois que `docker logs api-leads-n8n-demo` indicar que o editor está pronto.

```powershell
$workflows = (Resolve-Path 'n8n').Path
docker run -d --rm --name api-leads-n8n-demo -p 127.0.0.1:5679:5678 `
  --mount "type=bind,source=$workflows,target=/workflows,readonly" `
  -v api_leads_n8n_demo:/home/node/.n8n `
  -e N8N_DIAGNOSTICS_ENABLED=false docker.n8n.io/n8nio/n8n:2.23.4
docker exec api-leads-n8n-demo n8n import:workflow --input=/workflows/lead-delivery.json
docker exec api-leads-n8n-demo n8n publish:workflow --id=leadDeliveryDemo01
```

Use o mesmo `N8N_WEBHOOK_URL` no terminal da API. [Instalação do n8n em Docker](https://docs.n8n.io/hosting/installation/docker/)

## Testar a API diretamente

```powershell
$url = 'http://127.0.0.1:3100/api/leads'
$id = [guid]::NewGuid().ToString()
$lead = @{ eventId = $id; name = 'Marina Demo'; email = 'marina@example.test'; source = 'landing-page-demo'; simulateFailure = $false } | ConvertTo-Json -Compress
Invoke-RestMethod $url -Method Post -ContentType 'application/json' -Body $lead
Invoke-RestMethod $url -Method Post -ContentType 'application/json' -Body $lead
Invoke-RestMethod "$url/$id" | ConvertTo-Json -Depth 6
```

As duas primeiras respostas retornam o mesmo `eventId`. A primeira tem `duplicate: false` e a segunda tem `duplicate: true`. Para reproduzir a falha pela API, crie outro `eventId`, use `simulateFailure = $true` e consulte o histórico após alguns segundos.

## Executar a versão pública

Na Render, a API (`Dockerfile`) e o n8n (`Dockerfile.n8n`) rodam em dois serviços web. A API só aceita os dados fictícios dos dois cenários. A imagem da API inclui um banco PostgreSQL vazio, inicializado durante o build para reduzir o pico de memória no startup. A demo guarda o histórico no disco efêmero, que a Render descarta ao substituir o contêiner. Eventos encerrados há mais de uma hora são removidos quando chega um novo envio.

- Configure `N8N_WEBHOOK_TOKEN` nos dois serviços com o mesmo segredo aleatório de pelo menos 32 caracteres.
- No serviço da API, aponte `N8N_READY_URL` para `/ready` e `N8N_WEBHOOK_URL` para `/webhook/lead-delivery-demo` no endereço HTTPS do serviço do n8n.
- Use `/api/demo` como health check da API e `/health` como health check do serviço do n8n.

O serviço do n8n importa e publica o workflow durante a construção da imagem. O editor escuta só no loopback. Um servidor HTTP exige o token para encaminhar o webhook e consultar se o workflow está pronto. Enquanto o destino sai do repouso, a API mantém o evento na fila sem contar uma tentativa.

O GitHub Actions sobe os dois contêineres com 512 MB cada e executa os dois cenários contra o webhook real com `node scripts/check-deployment.mjs http://127.0.0.1:3110 n8n`. Para rodar só o contêiner da API com o destino simulado, use `docker build -t leads-api .` e `docker run --rm -p 127.0.0.1:3100:3100 leads-api`.

## Verificação

```sh
npm run typecheck
npm test
```

Os testes cobrem entrada inválida, duplicidade concorrente, conflito, falha seguida de reenvio e persistência após reiniciar. Por padrão usam um receptor HTTP isolado. Para repetir os casos de entrega no n8n em execução, defina `$env:N8N_TEST_WEBHOOK_URL = 'http://127.0.0.1:5679/webhook/lead-delivery-demo'` antes de `npm test`.
