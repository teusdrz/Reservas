# ADR 0003 — Transactional outbox

**Status:** aceita

## Contexto

"Salvar a reserva" e "publicar o evento" são dois sistemas. Publicar após o commit perde o evento se o processo cair entre os passos; publicar antes cria eventos de reservas que não existem.

## Decisão

Gravar a mensagem na coleção `outbox` **na mesma transação** da reserva, com o contexto de trace W3C. Publicação em dois caminhos:

1. **Rápido:** após o commit, a própria requisição reivindica a mensagem (lease) e publica com confirmação.
2. **Garantido:** um relay em cada réplica da API faz polling (`status: PENDING, availableAt ≤ agora`), reivindica com `findOneAndUpdate` (lease) e publica. Falha → reagenda com backoff.

## Consequências

- (+) Nenhuma reserva sem evento, mesmo com queda entre salvar e publicar.
- (+) Sem coordenação entre réplicas: o lease garante exclusividade na prática; duplicatas eventuais são absorvidas pelo consumidor idempotente.
- (−) _At-least-once_: o consumidor precisa ser idempotente (é: guarda `status = PENDING`).
- (−) Polling custa algumas consultas por segundo (índice parcial pequeno).

## Alternativas

- Change Streams: menos polling, mas exige persistir _resume tokens_ e todas as réplicas recebem todos os eventos.
- CDC (Debezium): robusto, porém pesado para o escopo.
