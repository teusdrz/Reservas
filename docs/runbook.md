# Runbook — operando a pilha ao vivo

## Subir, escalar, derrubar

```bash
docker compose up -d --build --scale api=3 --scale worker=2   # sobe tudo
docker compose ps                                              # estado + health
docker compose up -d --scale api=5 --no-recreate               # escala a API (nginx e Prometheus percebem em ~5s)
docker compose up -d --scale worker=1 --no-recreate            # reduz workers
docker compose stop worker                                     # para todos os workers (reservas ficam PENDING; fila acumula)
docker compose start worker                                    # voltam a consumir; backlog é drenado
docker kill $(docker compose ps -q worker | head -1)           # mata um worker sem graça (mensagens sem ack são reentregues)
docker compose restart rabbitmq                                # broker cai: API continua aceitando reservas (outbox acumula) e reconecta sozinha
docker compose down -v                                         # derruba e apaga volumes
```

Ver o balanceamento: `docker compose logs -f lb | grep upstream_addr` (o access log JSON mostra qual réplica respondeu).

## Logs

```bash
docker compose logs -f api worker                    # JSON com trace_id
docker compose logs worker | grep '"level":"error"'
```

No Grafana → Explore → Loki:

```logql
{service_name="reservation-worker"} | json | msg = "reservation payment processed"
{service_name=~"reservation-api|reservation-worker"} | json | level = "error"
{service_name=~"reservation-api|reservation-worker"} |= "<trace_id>"
```

## Simular falhas do gateway

```bash
PAYMENT_TRANSIENT_ERROR_RATE=0.5 PAYMENT_DECLINE_RATE=0.3 \
  docker compose up -d --scale api=3 --scale worker=2      # recria só o que mudou
```

Observe no dashboard: "Worker: resultados, retries e DLQ" e "Profundidade das filas" (filas `retry.*`).

## Verificar invariantes no banco

```bash
docker compose exec mongo mongosh seat_reservation --quiet
```

```javascript
// Nenhum assento HELD/SOLD sem reserva correspondente no mesmo estado
db.seats
  .aggregate([
    { $match: { status: { $ne: 'AVAILABLE' } } },
    {
      $lookup: { from: 'reservations', localField: 'reservationId', foreignField: '_id', as: 'r' },
    },
    {
      $match: {
        $or: [
          { r: { $size: 0 } },
          { status: 'HELD', 'r.status': { $ne: 'PENDING' } },
          { status: 'SOLD', 'r.status': { $ne: 'CONFIRMED' } },
        ],
      },
    },
  ])
  .toArray(); // esperado: []

// Reservas presas
db.reservations.find({ status: 'PENDING', expiresAt: { $lt: new Date() } }).count(); // esperado: 0 (ou transitório)

// Outbox pendente
db.outbox.find({ status: 'PENDING' }, { attempts: 1, lastError: 1, availableAt: 1 });
```

## Reservas presas em PENDING

1. Workers estão de pé? `docker compose ps worker` e painel "Workers up".
2. A fila está andando? RabbitMQ UI → `payments.reservation-created` (ready/unacked).
3. Outbox está publicando? Painel "Outbox: atraso até publicar e pendências" / `db.outbox.find({status:'PENDING'})`.
4. A expiração libera tudo ao fim de `HOLD_TTL_SECONDS` mesmo sem pagamento.

## Mensagens na DLQ

RabbitMQ UI → `payments.reservation-created.dlq` → _Get messages_ (o header `x-failure-reason` diz o motivo). Para reprocessar: _Move messages_ (plugin shovel) ou publicar de volta em `reservations` com routing key `reservation.created`. O consumidor é idempotente: reservas já liquidadas são ignoradas.

## API com erros 5xx

1. Painel "Erros 5xx por rota" → rota afetada.
2. Logs `level="error"` → `trace_id` → trace no Tempo (qual dependência falhou).
3. `GET /health/ready` de cada réplica: `docker compose exec api wget -qO- http://127.0.0.1:3000/health/ready`.
