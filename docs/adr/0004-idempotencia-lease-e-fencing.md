# ADR 0004 — Idempotência distribuída com lease e fencing token

**Status:** aceita

## Contexto

Clientes reenviam requisições (timeout, rede móvel), inclusive em paralelo e para réplicas diferentes. A mesma `Idempotency-Key` deve resultar na mesma reserva; corpo diferente → 422; requisição ainda em processamento → 409 ou aguardar.

## Decisão

- Documento por chave em `idempotency_keys` com `_id = chave` (o índice primário decide o primeiro).
- _Fingerprint_ SHA-256 de `{eventId, seatIds}`.
- Estado `IN_PROGRESS` com **lease** (`leaseExpiresAt`) e **ownerToken**. Concorrentes aguardam com backoff até `IDEMPOTENCY_WAIT_TIMEOUT_MS` (3s) e então recebem 409. Lease vencido (réplica caiu) → _takeover_ por compare-and-set no `ownerToken`.
- A conclusão (`COMPLETED` + id da reserva) acontece **dentro da transação** da reserva, filtrando pelo `ownerToken` (**fencing**): um dono antigo que "acorda" depois do takeover não consegue concluir — sua transação aborta.
- Erros de negócio (409 de assento) também ficam registrados; falhas de infraestrutura liberam a chave.
- TTL de 24h.

## Consequências

- (+) Correto com N réplicas e com queda no meio do processamento.
- (+) Sem dependência extra (Redis).
- (−) Uma escrita a mais por requisição; espera ativa curta em requisições paralelas com a mesma chave.
