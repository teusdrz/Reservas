# ADR 0007 — nginx como balanceador com re-resolução de DNS

**Status:** aceita

## Contexto

A API roda com N réplicas (`--scale api=N`) e a avaliação inclui escalar e derrubar serviços ao vivo.

## Decisão

`nginx-unprivileged` 1.28 com `upstream { zone; least_conn; server api:3000 resolve; keepalive }` e `resolver 127.0.0.11 valid=5s`: réplicas novas/removidas são percebidas sem reload. Retry em outra réplica apenas para falha de conexão/502/503 (o nginx não repete POST/PATCH já enviados). Access log em JSON com `upstream_addr`.

## Consequências

- (+) Sem acesso ao socket do Docker; imagem oficial, sem root.
- (−) Sem _health check_ ativo no nginx open source (falha passiva via `max_fails`); readiness do compose protege a subida.

## Alternativas

- Traefik com provider Docker: descoberta automática, mas exige montar o socket do Docker.
- HAProxy com `server-template` + DNS: equivalente; nginx é mais familiar para a maioria dos times.
