#!/usr/bin/env bash
# Fluxo ponta a ponta contra a pilha local: cria evento, reserva, reenvia com a
# mesma Idempotency-Key e acompanha a reserva até o estado final.
# Requer: curl e jq.
set -euo pipefail

BASE_URL="${BASE_URL:-http://localhost:8080}"
command -v jq >/dev/null || { echo "jq é necessário"; exit 1; }

echo "→ criando evento"
EVENT=$(curl -fsS -X POST "$BASE_URL/events" -H 'Content-Type: application/json' \
  -d '{"name":"Smoke","startsAt":"2027-03-10T20:00:00Z","rows":2,"seatsPerRow":5}')
EVENT_ID=$(jq -r .id <<<"$EVENT")
echo "$EVENT" | jq -c .

KEY="smoke-$(date +%s%N)"
echo "→ reservando A1,A2 (Idempotency-Key: $KEY)"
FIRST=$(curl -fsS -X POST "$BASE_URL/events/$EVENT_ID/reservations" -H 'Content-Type: application/json' \
  -H "Idempotency-Key: $KEY" -d '{"seatIds":["A1","A2"]}')
SECOND=$(curl -fsS -X POST "$BASE_URL/events/$EVENT_ID/reservations" -H 'Content-Type: application/json' \
  -H "Idempotency-Key: $KEY" -d '{"seatIds":["A1","A2"]}')
RESERVATION_ID=$(jq -r .id <<<"$FIRST")
[ "$RESERVATION_ID" = "$(jq -r .id <<<"$SECOND")" ] && echo "✓ reenvio devolveu a mesma reserva ($RESERVATION_ID)"

echo "→ conflito esperado (409) em A2,A3"
curl -sS -o /dev/stderr -w '  status %{http_code}\n' -X POST "$BASE_URL/events/$EVENT_ID/reservations" \
  -H 'Content-Type: application/json' -H "Idempotency-Key: $KEY-conflict" -d '{"seatIds":["A2","A3"]}'

echo "→ aguardando o worker"
for _ in $(seq 1 30); do
  STATUS=$(curl -fsS "$BASE_URL/reservations/$RESERVATION_ID" | jq -r .status)
  [ "$STATUS" != "PENDING" ] && break
  sleep 0.5
done
echo "✓ reserva $RESERVATION_ID terminou em $STATUS"
curl -fsS "$BASE_URL/events/$EVENT_ID" | jq -c .seats
