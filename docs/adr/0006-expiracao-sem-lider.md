# ADR 0006 — Expiração de holds sem eleição de líder

**Status:** aceita

## Contexto

Nenhuma reserva pode ficar `PENDING` para sempre (worker fora, mensagem na DLQ, falha prolongada do gateway). A expiração precisa ser correta com várias réplicas.

## Decisão

Cada worker roda uma varredura periódica (com jitter) que busca reservas `PENDING` com `expiresAt ≤ agora` (índice parcial) e as liquida como `CANCELLED/HOLD_EXPIRED` usando a **mesma** operação transacional e condicional (`status = PENDING`) do pagamento.

## Consequências

- (+) Sem eleição de líder, sem lock distribuído: correção vem do banco.
- (+) Corrida pagamento × expiração resolvida deterministicamente: só uma liquidação vence.
- (−) Trabalho duplicado de leitura entre workers (barato: índice parcial pequeno).
- (−) Pagamento aprovado após a expiração exige compensação (estorno) — registrado em log; ver limitações no README.
