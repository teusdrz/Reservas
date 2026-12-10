# Seat Reservation API

API de reserva de assentos para abertura de vendas com alta disputa: várias réplicas atrás de um balanceador, pagamento assíncrono e garantias de consistência que **não dependem de estado em memória**.

**Stack:** NestJS 11 (TypeScript) · MongoDB 7 (replica set) · RabbitMQ 4 · nginx · OpenTelemetry · Prometheus · Loki · Tempo · Grafana

```mermaid
flowchart LR
  client([Clientes / k6]) --> lb[nginx :8080<br/>least_conn + DNS dinâmico]
  lb --> api1[api #1] & api2[api #2] & api3[api #3]
  api1 & api2 & api3 -- "transação: assentos + reserva<br/>+ outbox + idempotência" --> mongo[(MongoDB<br/>replica set)]
  api1 & api2 & api3 -- "outbox relay<br/>(publisher confirms)" --> rabbit[[RabbitMQ<br/>quorum queue]]
  rabbit --> w1[worker #1] & w2[worker #2]
  w1 & w2 -- "liquidação condicional<br/>(status = PENDING)" --> mongo
  w1 & w2 -. "retry (TTL) / DLQ" .-> rabbit
  api1 & w1 -. "OTLP traces + logs" .-> otel[OTel Collector] --> tempo[(Tempo)] & loki[(Loki)]
  prom[(Prometheus)] -. "scrape via DNS SD" .-> api1 & w1 & rabbit
  grafana[Grafana :3000] --> prom & loki & tempo
```

---

## Sumário

1. [Como rodar](#1-como-rodar)
2. [Como testar](#2-como-testar)
3. [Como cada regra de negócio é garantida](#3-como-cada-regra-de-negócio-é-garantida)
4. [Arquitetura do código](#4-arquitetura-do-código)
5. [Decisões, alternativas e trade-offs](#5-decisões-alternativas-e-trade-offs)
6. [Observabilidade](#6-observabilidade)
7. [Segurança e operação](#7-segurança-e-operação)
8. [Limitações conhecidas e o que faria com mais tempo](#8-limitações-conhecidas-e-o-que-faria-com-mais-tempo)
9. [Uso de IA](#9-uso-de-ia)

Documentos complementares: [`docs/architecture.md`](docs/architecture.md) (fluxos e diagramas), [`docs/runbook.md`](docs/runbook.md) (operar a pilha ao vivo) e [`docs/adr/`](docs/adr) (decisões registradas).

---

## 1. Como rodar

Pré-requisito: Docker com Compose v2. Nada mais (Node não é necessário para subir a pilha).

```bash
docker compose up -d --build --scale api=3 --scale worker=2
```

| Serviço         | Endereço                                                          | Acesso                                      |
| --------------- | ----------------------------------------------------------------- | ------------------------------------------- |
| API (via nginx) | http://localhost:8080                                             | —                                           |
| Grafana         | http://localhost:3000                                             | anônimo (Editor) · admin: `admin` / `admin` |
| RabbitMQ UI     | http://localhost:15672 (só localhost)                             | `reservation` / `reservation`               |
| Prometheus      | http://localhost:9090 (só localhost)                              | —                                           |
| MongoDB         | `mongodb://localhost:27017/?directConnection=true` (só localhost) | —                                           |

O dashboard **"Seat Reservation — Visão de produção"** é a home do Grafana e é provisionado por arquivo, assim como as fontes de dados (nenhum clique necessário).

Fluxo ponta a ponta rápido (requer `curl` e `jq`):

```bash
./scripts/smoke.sh
```

### Variáveis de ambiente

Todas têm padrão no `compose.yaml` (`${VAR:-padrão}`) e podem ser sobrescritas no ambiente de quem sobe a pilha (ou num `.env`, ver [`.env.example`](.env.example)):

| Variável                       | Padrão            | Efeito                                                             |
| ------------------------------ | ----------------- | ------------------------------------------------------------------ |
| `PAYMENT_MIN_LATENCY_MS`       | `200`             | Latência mínima do gateway simulado                                |
| `PAYMENT_MAX_LATENCY_MS`       | `1500`            | Latência máxima do gateway simulado                                |
| `PAYMENT_DECLINE_RATE`         | `0.2`             | Probabilidade de recusa                                            |
| `PAYMENT_TRANSIENT_ERROR_RATE` | `0`               | Probabilidade de falha transitória (aciona retry/DLQ)              |
| `PAYMENT_RETRY_DELAYS_MS`      | `1000,4000,16000` | Atraso de cada retry (uma fila por atraso); tentativas = itens + 1 |
| `HOLD_TTL_SECONDS`             | `120`             | Tempo máximo em `PENDING` antes de expirar e liberar os assentos   |
| `EXPIRATION_SWEEP_INTERVAL_MS` | `2000`            | Intervalo da varredura de expiração (com jitter)                   |
| `WORKER_PREFETCH`              | `16`              | Mensagens simultâneas por worker                                   |

Exemplo: `PAYMENT_DECLINE_RATE=0.5 PAYMENT_TRANSIENT_ERROR_RATE=0.3 docker compose up -d --scale api=3 --scale worker=2`.

A configuração é validada na subida (fail-fast): `PAYMENT_MIN_LATENCY_MS > PAYMENT_MAX_LATENCY_MS` ou taxas fora de `[0,1]` impedem o processo de iniciar com uma mensagem clara.

---

## 2. Como testar

### Testes automatizados

```bash
npm ci
npm test                 # suíte inteira: unitários + integração (MongoDB real)
npm run test:unit        # sem Docker
npm run test:integration # sobe mongo:7.0 (replica set) via Testcontainers
```

Para reaproveitar o Mongo do compose em vez do Testcontainers:
`MONGO_URL="mongodb://localhost:27017/?replicaSet=rs0&directConnection=true" npm run test:integration`

| Camada                                                  | O que cobre                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Unitários de domínio** (`test/unit/**`)               | Assento/layout, máquina de estados da reserva, seleção de assentos, idempotência (decisão pura), ETag/If-Match, datas ISO, backoff, gateway simulado (aleatoriedade injetada), configuração                                                                                                                                                                                               |
| **Casos de uso** (adaptadores em memória)               | Tudo-ou-nada, replay idempotente (sequencial e paralelo), 422, 409 em andamento, takeover de lease, erro de negócio idempotente, liberação da chave em falha de infra, pagamento × expiração                                                                                                                                                                                              |
| **Contrato HTTP** (`api-contract.spec.ts`)              | Sobe o `ApiModule` real (pipes, filtros, middlewares) e valida status, cabeçalhos (`ETag`, `Location`, `X-Request-Id`) e formato `{code,message}` de cada situação do contrato                                                                                                                                                                                                            |
| **Integração com MongoDB real** (`test/integration/**`) | **Concorrência**: 60 pedidos sobrepostos simultâneos (nenhum assento duplicado, tudo-ou-nada, 1 outbox por reserva); 30 pedidos idênticos (exatamente 1 vence); 25 PATCH com mesma versão (exatamente 1 vence); 15 reenvios paralelos com a mesma chave; confirmação × expiração × duplicatas; claim exclusivo da outbox; relay com falha e recuperação; fencing do lease de idempotência |

### Cenários k6 (com a pilha de pé)

```bash
# Linux e Codespaces
docker run --rm --network host -v "$PWD/k6:/scripts:ro" grafana/k6:2.4.0 run /scripts/double-booking.js
docker run --rm --network host -v "$PWD/k6:/scripts:ro" grafana/k6:2.4.0 run /scripts/lost-update.js
docker run --rm --network host -v "$PWD/k6:/scripts:ro" grafana/k6:2.4.0 run /scripts/idempotency.js
bash scripts/chaos.sh
docker run --rm --network host -v "$PWD/k6:/scripts:ro" grafana/k6:2.4.0 run /scripts/load.js   # observacional

# macOS / Windows (Docker Desktop)
docker run --rm -e BASE_URL=http://host.docker.internal:8080 -v "$PWD/k6:/scripts:ro" grafana/k6:2.4.0 run /scripts/double-booking.js
```

### CI

- [`ci.yml`](.github/workflows/ci.yml) — a cada push: formatação, lint (com regras para promessas esquecidas), typecheck, `npm test` (inclui integração com Mongo real) e build da imagem Docker com smoke test (não roda como root; entrypoints presentes).
- [`e2e.yml`](.github/workflows/e2e.yml) — sobe a pilha completa (3 APIs + 2 workers), roda os cenários do k6 e o `chaos.sh`, e despeja os logs em caso de falha.

---

## 3. Como cada regra de negócio é garantida

Nenhuma garantia depende de memória do processo: todas são decididas pelo MongoDB (operações condicionais, índices únicos e transações) ou pelo broker (ack). Por isso valem com N réplicas.

| #   | Regra                                                 | Mecanismo                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Onde                                                                                              |
| --- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| 1   | Assento nunca em duas reservas                        | Transição condicional `AVAILABLE → HELD` (`updateMany` filtrando `status: AVAILABLE`) dentro de transação _snapshot_. Duas transações sobre o mesmo assento geram `WriteConflict`; a perdedora é repetida (retry limitado com jitter) e passa a ver o assento `HELD`. Índice único `{eventId, seatId}`                                                                                                                                                                                                                                              | `MongoReservationRepository.placeHold`, `MongoTransactionRunner`                                  |
| 2   | Tudo-ou-nada                                          | Se `modifiedCount ≠ N`, a transação inteira é abortada: nenhum assento fica `HELD`. Antes, uma leitura barata fora da transação rejeita rápido os perdedores óbvios (evita tempestade de conflitos)                                                                                                                                                                                                                                                                                                                                                 | `placeHold`, `CreateReservationUseCase`                                                           |
| 3   | Idempotência                                          | Registro por chave com `_id = Idempotency-Key` (o índice primário decide o primeiro entre réplicas), _fingerprint_ SHA-256 de `{eventId, seatIds}` (corpo diferente → 422), **lease** com expiração (réplica que caiu é substituída) e **fencing token** (o dono antigo não consegue concluir após perder a posse). Concluir o registro acontece **na mesma transação** que cria a reserva. Requisição concorrente aguarda até 3s pelo resultado; depois, 409 `IDEMPOTENCY_KEY_IN_PROGRESS`. Erros de negócio (409 de assento) também são lembrados | `CreateReservationUseCase`, `MongoIdempotencyStore`, `domain/idempotency.ts`                      |
| 4   | Sem sobrescrita silenciosa                            | Controle otimista: `findOneAndUpdate({_id, version}, {$inc: {version: 1}})`. Sem `If-Match` → 428; `"*"` → 428 (anularia a proteção); versão antiga/inválida → 412. Reservas não alteram `version`                                                                                                                                                                                                                                                                                                                                                  | `UpdateEventUseCase`, `MongoEventRepository`, `domain/etag.ts`                                    |
| 5   | Pagamento assíncrono; nada fica `PENDING` para sempre | Reserva + mensagem na **outbox** no mesmo commit; relay publica com _publisher confirms_. Worker com **ack manual** só após liquidar; liquidação condicional `status = PENDING` (consumidor idempotente). Falha transitória → filas de retry com TTL → DLQ. **Expiração** (`HOLD_TTL_SECONDS`) cancela holds vencidos em todos os workers, sem líder, pela mesma guarda condicional                                                                                                                                                                 | `OutboxRelay`, `ReservationCreatedConsumer`, `ProcessPaymentUseCase`, `ExpireReservationsUseCase` |

Diferenciais implementados: **transactional outbox**, **trace contínuo HTTP → outbox → fila → worker** (contexto W3C gravado na outbox e propagado em headers AMQP), **retry com backoff + DLQ**, **expiração correta com várias réplicas**, **desligamento gracioso**, **CI que sobe a pilha e roda o k6**, **alertas** e **ADRs**.

---

## 4. Arquitetura do código

Arquitetura hexagonal (ports & adapters) por módulo de negócio. O domínio é TypeScript puro (sem Nest, sem Mongo); casos de uso dependem de **portas** (classes abstratas, usadas como tokens de injeção); adaptadores implementam as portas.

```
src/
├── apps/                    # composition roots: um processo por pasta
│   ├── api/                 #   HTTP (main.ts, bootstrap.ts, api.module.ts)
│   └── worker/              #   consumidor + expiração (sem HTTP público)
├── config/                  # leitura tipada e validada do ambiente (fail-fast)
├── modules/
│   ├── events/              # evento, layout de assentos, ETag/If-Match
│   │   ├── domain/          #   regras puras
│   │   ├── application/     #   casos de uso + portas
│   │   ├── infrastructure/  #   adaptadores MongoDB
│   │   └── http/            #   controller, DTOs, presenter
│   ├── reservations/        # reserva, idempotência, contrato da mensagem
│   ├── payments/            # gateway (porta) + simulado, consumidor RabbitMQ
│   ├── expiration/          # varredura de holds vencidos
│   ├── outbox/              # transactional outbox (store + relay)
│   └── persistence.module.ts# liga portas → adaptadores Mongo
└── shared/
    ├── domain/              # erros de negócio, catálogo de códigos, relógio
    ├── application/         # backoff, telemetria de negócio (porta), aleatoriedade
    └── infrastructure/      # mongo, messaging, http, health, observability
```

Convenções: códigos de erro num catálogo único (`error-codes.ts`) e mapeamento para HTTP só na camada HTTP (`error-http-mapping.ts`); tempo e aleatoriedade injetados (`Clock`, `RandomSource`) para testes determinísticos; prazos de espera em relógio monotônico (`performance.now()`).

---

## 5. Decisões, alternativas e trade-offs

Detalhes em [`docs/adr/`](docs/adr).

**Mensageria: RabbitMQ** ([ADR 0002](docs/adr/0002-rabbitmq-como-mensageria.md)). O problema é distribuição de _tarefas_ (uma cobrança por reserva) com ack individual, retry com atraso e DLQ — o modelo nativo do RabbitMQ. Uso _quorum queue_ (replicada por Raft quando em cluster e com `x-delivery-limit` contra mensagens venenosas) e filas de retry com TTL por fila (o nome contém o atraso), evitando o _head-of-line blocking_ do TTL por mensagem. Imagem oficial leve, UI para operar ao vivo, métricas Prometheus embutidas.
_Alternativas:_ Kafka (ótimo para log de eventos e replay, mas retry/DLQ por mensagem é construído à mão e o custo de memória é maior para 2 vCPU); Redis Streams (simples, mas durabilidade depende de AOF e não há DLQ/delay nativos); NATS JetStream (bom candidato, ecossistema de operação menor).

**MongoDB: um documento por assento + transações** ([ADR 0001](docs/adr/0001-mongodb-assento-por-documento-e-transacoes.md)). A unidade de concorrência é o assento, não o evento — evita o _hot document_ de um array de 2.600 assentos disputado por todos. O custo é precisar de transação multi-documento (replica set) para tudo-ou-nada; o ganho é paralelismo real entre pedidos de assentos diferentes.
_Alternativa:_ array de assentos no documento do evento com um único `updateOne` condicional (atômico sem transação), mas serializa todas as reservas do show num único documento.

**Transactional outbox** ([ADR 0003](docs/adr/0003-transactional-outbox.md)). Publicar direto no broker após o commit perde eventos se o processo cair entre os dois passos. A mensagem vai para a coleção `outbox` no mesmo commit; um caminho rápido publica logo em seguida e um relay (todas as réplicas, _claim_ por lease) garante o restante. Entrega _at-least-once_; o consumidor é idempotente.
_Alternativa:_ Change Streams do MongoDB — elegante, mas exige gerenciar _resume tokens_ e todas as réplicas receberiam todos os eventos.

**Idempotência com lease + fencing** ([ADR 0004](docs/adr/0004-idempotencia-lease-e-fencing.md)). Cache em memória não funciona com 3 réplicas; lock distribuído (Redis) adicionaria uma dependência e não resolveria a atomicidade com a escrita da reserva. O registro no Mongo é concluído na mesma transação da reserva.

**Expiração sem eleição de líder** ([ADR 0006](docs/adr/0006-expiracao-sem-lider.md)). Todos os workers varrem (com jitter); a guarda `status = PENDING` na transação garante que só um cancela. Mais simples e resiliente que eleger líder.

**Observabilidade: componentes separados** ([ADR 0005](docs/adr/0005-observabilidade.md)). Prometheus + Loki + Tempo + OTel Collector + Grafana em imagens oficiais, em vez do tudo-em-um `grafana/otel-lgtm`: cada peça é configurada explicitamente (e pode ser operada/explicada ao vivo), a aplicação só conhece OTLP (trocar backend = mudar o collector) e o consumo total cabe no orçamento de 7 GB (limites de memória por serviço no compose). Métricas são _pull_ (Prometheus descobre as réplicas por DNS, `up` por instância); traces e logs são _push_ via OTLP — sem montar o socket do Docker para coletar logs.

**Balanceador: nginx com `resolve`** ([ADR 0007](docs/adr/0007-nginx-balanceador.md)). `least_conn`, keep-alive para o upstream e re-resolução de DNS a cada 5s: escalar ou derrubar réplicas é percebido sem reload. Traefik descobriria réplicas sozinho, mas exigiria montar o socket do Docker (risco de segurança).

**Outros trade-offs conscientes**

- **Erros de negócio são lembrados pela idempotência.** Um reenvio de um pedido que recebeu 409 recebe o mesmo 409 (semântica do Stripe), mesmo que o assento seja liberado depois. Para tentar de novo, o cliente usa uma nova chave.
- **Ordem dos `seatIds` faz parte do corpo** para fins de idempotência (comparação literal do corpo).
- **Id malformado → 404** (o recurso não existe), sem expor detalhes do armazenamento.
- **`startsAt` é normalizado para UTC** (`2027-03-10T17:00:00-03:00` → `2027-03-10T20:00:00Z`).
- **Validação estrita**: campos desconhecidos → 400; sem conversão implícita (`"10"` não vira `10`).

---

## 6. Observabilidade

**Dashboard** (`infra/grafana/dashboards/seat-reservation.json`, carregado automaticamente):

- **Visão geral:** req/s, % de 5xx, p95, réplicas up, reservas `PENDING` e a idade da mais antiga.
- **HTTP por rota (RED):** taxa, respostas por status, taxa de erro, p50/p95/p99 e distribuição entre réplicas (prova o balanceamento).
- **Negócio:** reservas criadas/confirmadas/canceladas (por motivo), **conflitos por código de erro** (`SEAT_UNAVAILABLE`, `VERSION_MISMATCH`, idempotência), **tempo entre criação e confirmação** (p50/p95/p99), pagamentos por resultado, eventos de idempotência.
- **Pipeline assíncrono:** profundidade das filas (inclusive retry e DLQ), lag e pendências da outbox, resultados/retries/DLQ do worker, retries de transação por `WriteConflict`.
- **Runtime:** event loop lag, heap e CPU por instância.
- **Logs e traces:** logs JSON da API e do worker (filtro por nível) e traces recentes.

**Logs** são JSON (pino) com `trace_id`/`span_id` em toda linha, também no stdout (`docker compose logs api`). No Loki, o corpo é o próprio JSON (`| json` funciona) e o campo `trace_id` vira link para o Tempo.

**Traces:** HTTP → Nest → MongoDB → _publish_ (span PRODUCER, mesmo que a publicação venha do relay em outra réplica) → _process_ no worker (span CONSUMER) → MongoDB. A partir de um trace, "Logs for this span" abre os logs de API e worker daquele trace.

**Alertas** ([`infra/prometheus/alerts.yml`](infra/prometheus/alerts.yml), visíveis em Grafana → Alerting): taxa de 5xx, p95, API ou workers fora, **reserva PENDING há mais de 5 min**, **DLQ não vazia**, outbox acumulando, conflitos anormais.

Cardinalidade controlada: labels só com valores de conjunto fechado (rota-template, status, código de erro) — nunca ids.

---

## 7. Segurança e operação

- **Contêineres:** usuário não-root, código do app somente leitura (pertence ao root), `read_only: true` + `tmpfs /tmp`, `cap_drop: ALL`, `no-new-privileges`, `tini` como PID 1, `npm ci --ignore-scripts` no build, nginx _unprivileged_.
- **Superfície exposta:** só nginx (8080) e Grafana (3000) em todas as interfaces; Mongo, RabbitMQ UI e Prometheus apenas em `127.0.0.1`; métricas da aplicação em porta interna (não passam pelo balanceador).
- **Entrada:** limite de corpo (16 KB na API, 64 KB no nginx), validação estrita, `Idempotency-Key` restrita a ASCII visível, ids convertidos de forma estrita, erros sem stack/detalhes internos, `X-Powered-By`/`server_tokens` desligados, `nosniff` e `no-store`.
- **Resiliência:** retry com backoff exponencial + _full jitter_ em todos os pontos de rede (conexão inicial, reconexão do broker, transações, outbox); reconexão automática ao RabbitMQ com re-registro do consumidor; healthchecks distintos de _liveness_ (processo vivo) e _readiness_ (Mongo, RabbitMQ, consumidor ativo, não drenando).
- **Desligamento gracioso:** no SIGTERM a readiness vai para 503, o worker cancela o consumo e espera as mensagens em andamento (até `SHUTDOWN_GRACE_MS`), o relay termina o lote atual e a telemetria faz _flush_. O que não terminar é reentregue pelo broker (sem ack).

Operação ao vivo (escalar, derrubar serviços, ler logs, inspecionar filas e verificar invariantes no banco): [`docs/runbook.md`](docs/runbook.md).

---

## 8. Limitações conhecidas e o que faria com mais tempo

**Limitações**

- **Pagamento aprovado após a expiração** (corrida rara): a reserva já foi cancelada e o assento liberado; o worker registra `refund required`. Em produção: emitir um comando de estorno (compensação) e/ou estender o hold enquanto o pagamento está em curso.
- **MongoDB e RabbitMQ em nó único**, sem autenticação no Mongo (rede interna do compose). Em produção: replica set de 3 nós com `keyFile`/TLS, cluster RabbitMQ de 3 nós (as quorum queues já estão prontas para isso) e credenciais em um secret manager.
- **Fairness sob disputa extrema:** quem chega primeiro ao banco vence; não há fila virtual. Num show muito disputado, uma "sala de espera" antes da API reduziria a carga de conflitos.
- **Sem autenticação/autorização** e sem rate limiting por cliente (fora do escopo do desafio).
- **Retenção de observabilidade local/efêmera** (Loki/Tempo em `/tmp` dos contêineres).

**Com mais tempo**

- Rate limiting e _load shedding_ (fila virtual) na borda; SLOs formais com _burn rate alerts_.
- Exemplars (métrica → trace) e _span metrics_/service graph no Tempo.
- Testes de propriedade (fast-check) para a máquina de estados e um teste de caos automatizado no CI derrubando o primário do Mongo.
- Leituras de mapa de assentos via cache com invalidação por evento (o mapa é a rota mais lida em uma abertura de vendas).
- Pipeline de entrega: assinatura da imagem (cosign), SBOM e varredura de vulnerabilidades bloqueante.

---

## 9. Uso de IA

> **Preencha esta seção com o seu processo real antes de entregar** — o desafio pede transparência, e na conversa técnica você vai explicar e modificar qualquer trecho.

Usei um assistente de IA (Claude, da Anthropic) como par de programação para:

- **Discutir alternativas de arquitetura** (modelagem de assentos, outbox, idempotência distribuída, escolha do broker e da pilha de observabilidade) antes de decidir;
- **Gerar o esqueleto** de código, testes, configuração de infraestrutura e documentação a partir das decisões tomadas;
- **Revisar** casos de borda de concorrência (corridas entre réplicas, lease vencido, pagamento × expiração).

Todo o código foi revisado, executado e testado por mim; as decisões e trade-offs descritos acima são meus e estou preparado para justificá-los e alterá-los.
