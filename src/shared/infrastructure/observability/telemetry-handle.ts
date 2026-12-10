/**
 * Ponte entre o bootstrap do OpenTelemetry (carregado via `node --require`) e o
 * restante da aplicação, sem reimportar/reiniciar o SDK.
 */
export interface TelemetryHandle {
  shutdown(): Promise<void>;
}

const HANDLE_KEY = Symbol.for('seat-reservation.telemetry');

type GlobalWithTelemetry = typeof globalThis & { [HANDLE_KEY]?: TelemetryHandle };

export function registerTelemetry(handle: TelemetryHandle): void {
  (globalThis as GlobalWithTelemetry)[HANDLE_KEY] = handle;
}

export function isTelemetryEnabled(): boolean {
  return (globalThis as GlobalWithTelemetry)[HANDLE_KEY] !== undefined;
}

/** Faz flush dos spans/logs pendentes antes do processo encerrar. */
export async function shutdownTelemetry(): Promise<void> {
  await (globalThis as GlobalWithTelemetry)[HANDLE_KEY]?.shutdown();
}
