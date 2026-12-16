import { COLLECTIONS, db } from './admin';

/**
 * LA MISMA SOLICITUD ENVIADA DOS VECES (16-dic). Luz mandó «olvidé marcar entrada, 11:00» a
 * las 12:17 y otra vez a las 12:42, y la Bandeja le pedía a Andree resolver dos veces lo
 * mismo. El reloj crea aquí una sola por persona, tipo y día mientras siga pendiente, y al
 * resolver una se resuelven las iguales que ya estuvieran guardadas.
 */

type Datos = Record<string, unknown>;

/** Dos instantes son la misma marca si caen en el mismo minuto: nadie teclea segundos. */
export function mismoMinuto(a: unknown, b: unknown): boolean {
  const uno = Date.parse(String(a));
  const otro = Date.parse(String(b));
  if (Number.isNaN(uno) || Number.isNaN(otro)) return false;
  return Math.floor(uno / 60000) === Math.floor(otro / 60000);
}

const horaPropuesta = (datos: Datos): unknown =>
  ((datos.proposed_value ?? {}) as Datos).proposedAt ?? null;

function mismaHora(a: Datos, b: Datos): boolean {
  const una = horaPropuesta(a);
  const otra = horaPropuesta(b);
  return una === null || otra === null ? una === otra : mismoMinuto(una, otra);
}

/**
 * Si una solicitud nueva ocupa el lugar de otra pendiente. La entrada y la salida de un día
 * son una: volver a mandarla con otra hora la corrige. De descansos puede haber varios el
 * mismo día, y de las correcciones también, así que ahí solo cuenta la que es idéntica.
 */
export function ocupaElLugarDe(nueva: Datos, pendiente: Datos): boolean {
  if (nueva.kind !== pendiente.kind || nueva.location_id !== pendiente.location_id) return false;
  if ((nueva.target_date ?? null) !== (pendiente.target_date ?? null)) return false;
  if (nueva.target_date !== null && nueva.target_date !== undefined) {
    if (nueva.kind === 'forgot_clock_in' || nueva.kind === 'forgot_clock_out') return true;
  }
  return mismaHora(nueva, pendiente) && nueva.reason === pendiente.reason;
}

/** Las pendientes de una persona. */
export const pendientesDe = (employeeId: string) =>
  db
    .collection(COLLECTIONS.timeEditRequests)
    .where('employee_id', '==', employeeId)
    .where('status', '==', 'pending');

/** Las iguales a `solicitud` —mismo tipo, día y hora— que se resuelven con ella. */
export function iguales<T extends { id: string; data: () => Datos }>(
  solicitudId: string,
  solicitud: Datos,
  pendientes: readonly T[],
): T[] {
  return pendientes.filter((doc) => {
    const otra = doc.data();
    return (
      doc.id !== solicitudId &&
      otra.kind === solicitud.kind &&
      otra.location_id === solicitud.location_id &&
      (otra.target_date ?? null) === (solicitud.target_date ?? null) &&
      horaPropuesta(solicitud) !== null &&
      mismaHora(otra, solicitud)
    );
  });
}
