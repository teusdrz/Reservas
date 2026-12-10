# ADR 0002 — RabbitMQ como mensageria

**Status:** aceita

## Contexto

Cada reserva gera uma tarefa de pagamento que deve ser processada por exatamente um worker (efeito), com retry com atraso para falhas transitórias, DLQ e tolerância à queda de um worker no meio do processamento. A pilha precisa caber em 2 vCPU / 7 GB.

## Decisão

RabbitMQ 4 com:

- exchange `reservations` (topic) → _quorum queue_ `payments.reservation-created` (`x-delivery-limit`, DLX para a DLQ);
- filas de retry por atraso (`...retry.{N}ms`, `x-message-ttl` fixo por fila, dead-letter de volta para a principal);
- _publisher confirms_ na publicação e _ack_ manual após liquidar no banco; `prefetch` configurável.

## Consequências

- (+) Retry/DLQ/ack por mensagem nativos; UI e métricas Prometheus embutidas para operar ao vivo.
- (+) Quorum queues prontas para cluster (replicação Raft) sem mudar o código.
- (−) Sem replay de histórico (não é um log); auditoria fica no MongoDB.
- (−) Ordem não é garantida entre retries — irrelevante aqui (cada mensagem é independente e idempotente).

## Alternativas

- **Kafka:** excelente para _event streaming_ e replay; retry com atraso e DLQ por mensagem exigem tópicos auxiliares e lógica própria; mais pesado para o orçamento de recursos.
- **Redis Streams:** leve, mas durabilidade depende de AOF/fsync e não há delay/DLQ nativos.
- **NATS JetStream:** boa opção (ack, redelivery, `MaxDeliver`); ecossistema de operação e ferramental menor.
- **Azure Service Bus (emulador):** semântica parecida, mas acopla a um provedor e o emulador é mais pesado.
