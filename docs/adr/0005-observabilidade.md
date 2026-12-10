# ADR 0005 — Observabilidade com OpenTelemetry, Prometheus, Loki, Tempo e Grafana

**Status:** aceita

## Contexto

É preciso ver latência, taxas e erros por rota, métricas de negócio, logs estruturados com `trace_id` e traces HTTP — tudo provisionado automaticamente e cabendo em 7 GB.

## Decisão

- **Métricas:** `prom-client` em porta interna (9464) por processo; Prometheus descobre as réplicas por DNS (`dns_sd_configs`) — `up` por instância e escala sem reconfiguração. Labels de baixa cardinalidade (rota-template).
- **Traces e logs:** OpenTelemetry SDK (instrumentações http, express, nestjs, mongodb) → OTLP → **OTel Collector** → Tempo / Loki (ingestão OTLP nativa). Logs pino em JSON vão ao stdout e, como corpo intacto, ao Loki; `trace_id` também como _structured metadata_.
- **Propagação pela fila:** `traceparent` salvo na outbox e enviado em headers AMQP; o worker cria um span CONSUMER filho.
- **Grafana:** fontes de dados e dashboard provisionados por arquivo; links log ↔ trace.

## Consequências

- (+) Aplicação só conhece OTLP: trocar de backend = trocar a configuração do collector.
- (+) Sem montar o socket do Docker para coletar logs.
- (−) Mais contêineres que o tudo-em-um `grafana/otel-lgtm` (mitigado com limites de memória por serviço).

## Alternativas

- `grafana/otel-lgtm`: uma imagem só, ótimo para demo; menos controle/visibilidade de cada componente.
- Promtail/Alloy lendo logs do Docker: exige montar `/var/run/docker.sock` ou `/var/lib/docker` (privilégio alto).
