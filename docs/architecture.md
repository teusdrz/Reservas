# Arquitetura e fluxos

## Criação de reserva (caminho crítico)

```mermaid
sequenceDiagram
  autonumber
  participant C as Cliente
  participant LB as nginx
  participant A as api (réplica N)
  participant M as MongoDB
  participant Q as RabbitMQ

  C->>LB: POST /events/:id/reservations<br/>Idempotency-Key: k
  LB->>A: least_conn
  A->>M: findOne(event) → 404 se não existe
  Note over A: valida 1..6 assentos, sem repetição, dentro do layout (400)
  A->>M: insertOne(idempotency_keys {_id: k, fingerprint, lease, ownerToken})
  alt chave já existe
    M-->>A: E11000
    A->>M: findOne(k)
    Note over A: corpo diferente → 422<br/>concluída → devolve o mesmo resultado<br/>em andamento → espera até 3s (→ 409)<br/>lease vencido → takeover (CAS no ownerToken)
  end
  A->>M: leitura rápida: algum assento ≠ AVAILABLE? → 409 (lembrado na chave)
  rect rgb(235, 245, 255)
    Note over A,M: transação (snapshot, w: majority) — retry limitado em WriteConflict
    A->>M: seats.updateMany({status: AVAILABLE, seatId ∈ pedido}) → HELD
    Note over A: modifiedCount ≠ N → aborta tudo → 409
    A->>M: reservations.insertOne(PENDING, expiresAt)
    A->>M: outbox.insertOne(ReservationCreated + traceparent)
    A->>M: idempotency_keys.updateOne({_id: k, ownerToken}) → COMPLETED (fencing)
  end
  A-->>C: 201 PENDING
  A--)Q: caminho rápido: claim da outbox → publish (confirm) → PUBLISHED
  Note over A,Q: se a réplica cair aqui, o relay de qualquer réplica publica após o lease
```

## Processamento do pagamento

```mermaid
sequenceDiagram
  autonumber
  participant Q as payments.reservation-created
  participant W as worker
  participant G as gateway simulado
  participant M as MongoDB
  participant R as retry.{N}ms
  participant D as DLQ

  Q->>W: deliver (prefetch, ack manual)
  W->>M: findById(reserva)
  alt já liquidada (mensagem duplicada)
    W->>Q: ack (nada a fazer)
  else hold vencido
    W->>M: liquida CANCELLED/HOLD_EXPIRED
  else PENDING
    W->>G: charge (latência 200–1500ms)
    alt aprovado / recusado
      W->>M: transação: reserva PENDING→CONFIRMED|CANCELLED + assentos SOLD|AVAILABLE
      W->>Q: ack
    else falha transitória
      W->>R: publica tentativa+1 (confirm) e dá ack
      R-->>Q: após o TTL (dead-letter de volta)
    else tentativas esgotadas
      W->>D: publica na DLQ e dá ack
      Note over M: a expiração libera os assentos ao fim do hold
    end
  end
```

Se o worker morrer no meio do processamento, a mensagem não confirmada volta para a fila e outro worker processa. A guarda `status = PENDING` torna o reprocessamento inofensivo.

## Máquinas de estado

```mermaid
stateDiagram-v2
  direction LR
  [*] --> PENDING: POST /reservations (assentos HELD)
  PENDING --> CONFIRMED: pagamento aprovado (assentos SOLD)
  PENDING --> CANCELLED: pagamento recusado / hold expirado (assentos AVAILABLE)
  CONFIRMED --> [*]
  CANCELLED --> [*]
```

```mermaid
stateDiagram-v2
  direction LR
  [*] --> AVAILABLE
  AVAILABLE --> HELD: reserva criada
  HELD --> SOLD: reserva confirmada
  HELD --> AVAILABLE: reserva cancelada/expirada
```

## Modelo de dados (MongoDB)

| Coleção            | Documento                                                                                                           | Índices (motivo)                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `events`           | `{_id, name, startsAt, rows, seatsPerRow, version, createdAt, updatedAt}`                                           | `_id` (CAS por versão)                                                                                |
| `seats`            | `{eventId, seatId, row, number, status, reservationId, updatedAt}` — **um por assento**                             | único `{eventId, seatId}`; `{eventId, row, number}` (mapa ordenado); `{eventId, status}` (inventário) |
| `reservations`     | `{_id, eventId, seatIds, status, idempotencyKey, cancellationReason, createdAt, updatedAt, expiresAt}`              | parcial `PENDING` por `expiresAt` (varredura) e por `createdAt` (alerta de presas)                    |
| `idempotency_keys` | `{_id: chave, fingerprint, state, ownerToken, leaseExpiresAt, outcome, expiresAt}`                                  | TTL em `expiresAt` (24h)                                                                              |
| `outbox`           | `{_id, type, aggregateId, exchange, routingKey, payload, traceCarrier, status, attempts, availableAt, publishedAt}` | parcial `PENDING` por `availableAt`; TTL em `publishedAt` (1 dia)                                     |

## Topologia RabbitMQ

| Recurso                                    | Tipo           | Detalhe                                    |
| ------------------------------------------ | -------------- | ------------------------------------------ |
| `reservations`                             | exchange topic | routing key `reservation.created`          |
| `payments.reservation-created`             | quorum queue   | `x-delivery-limit: 10`, DLX → DLQ          |
| `payments.reservation-created.retry.{N}ms` | classic, TTL N | dead-letter de volta para a fila principal |
| `payments.reservation-created.dlq`         | quorum queue   | inspeção manual / reprocessamento          |
