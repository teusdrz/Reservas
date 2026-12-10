# ADR 0001 — Um documento por assento + transações multi-documento

**Status:** aceita

## Contexto

Milhares de clientes disputam os mesmos assentos com várias réplicas da API. A reserva é tudo-ou-nada (até 6 assentos) e nenhum assento pode ir para duas reservas.

## Decisão

Modelar cada assento como um documento (`seats`) com índice único `{eventId, seatId}` e fazer a reserva numa transação _snapshot_ (`w: majority`): `updateMany` condicional `AVAILABLE → HELD`; se `modifiedCount ≠ N`, aborta. Conflitos de escrita (`WriteConflict`, rótulo `TransientTransactionError`) são repetidos com limite (10) e _full jitter_. MongoDB roda como replica set de 1 nó (requisito de transações).

## Consequências

- (+) Paralelismo entre pedidos de assentos diferentes; nenhum _hot document_ por evento.
- (+) Atomicidade com a outbox e a idempotência no mesmo commit.
- (−) Exige replica set; transações têm custo maior que operações de documento único.
- (−) Sob disputa extrema há retries; mitigado por uma leitura de _fail-fast_ antes da transação.

## Alternativas

- Array de assentos no documento do evento com `updateOne` condicional: atômico sem transação, mas serializa todas as reservas do show.
- Lock distribuído (Redis/Redlock): nova dependência, problemas de expiração de lock e não resolve a atomicidade com a escrita.
