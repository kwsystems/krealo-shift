import bcrypt from 'bcryptjs';

import { submitTimeEditRequest } from '../../kiosk-api';
import { COLLECTIONS, db } from '../../shared/admin';
import { issueActionToken } from '../../shared/kiosk';
import { reviewTimeEditRequest } from '../../solicitudes';

/**
 * LA BANDEJA DEL 16-DIC EN ASIA. Luz mandó dos veces «olvidé marcar entrada, 11:00» y salían
 * dos tarjetas; y la de Emilia no se podía aprobar porque su entrada de las 11:00 ya se había
 * agregado a mano. Lo que tiene que ser cierto: una sola pendiente por persona, día y tipo, y
 * aprobar lo que ya está registrado la cierra sin duplicar el fichaje.
 */

const PROYECTO = 'demo-krealo-shift';
const ORG = 'org-repetidas';
const SEDE = 'sede-repetidas';
const APARATO = 'aparato-r';
const PUBLICO = 'publico-r';
const CREDENCIAL = 'credencial-del-aparato-de-repetidas';
const GERENTE = 'uid-gerente-repetidas';
const PERSONA = 'emp-repetidas';

type Datos = Record<string, unknown>;

// Un lunes pasado, en Lima (UTC-5).
const L = (hora: string) => {
  const [h, m] = hora.split(':').map(Number) as [number, number];
  return new Date(Date.UTC(2026, 8, 21, h + 5, m)).toISOString();
};

const correr = (fn: unknown, data: Datos, uid?: string): Promise<Datos> =>
  (fn as { run: (r: unknown) => Promise<Datos> }).run({
    data,
    auth: uid === undefined ? undefined : { uid, token: {} },
    rawRequest: {},
  });

const pedir = (kind: string, proposedAt: string, reason = 'Olvidé marcar') =>
  correr(submitTimeEditRequest, {
    kioskAuth: { devicePublicId: PUBLICO, credential: CREDENCIAL },
    actionToken: issueActionToken({ employeeId: PERSONA, deviceId: APARATO, locationId: SEDE })
      .token,
    kind,
    proposedAt,
    reason,
  });

const revisar = (id: string, decision: string, events: Datos[] | null = null) =>
  correr(
    reviewTimeEditRequest,
    { p_request_id: id, p_decision: decision, p_comment: null, p_events: events },
    GERENTE,
  );

const solicitudes = async (): Promise<Datos[]> =>
  (await db.collection(COLLECTIONS.timeEditRequests).get()).docs.map((doc) => ({
    id: doc.id,
    ...doc.data(),
  }));

const eventos = async () =>
  (await db.collection(COLLECTIONS.timeEvents).get()).docs.map((doc) => doc.data());

async function fichaje(id: string, tipo: string, instante: string, seq: number) {
  await db.collection(COLLECTIONS.timeEvents).doc(id).set({
    id,
    organization_id: ORG,
    employee_id: PERSONA,
    location_id: SEDE,
    event_type: tipo,
    source: 'manager',
    occurred_at: instante,
    seq,
    shift_id: null,
  });
}

async function guardada(id: string, extra: Datos = {}) {
  await db
    .collection(COLLECTIONS.timeEditRequests)
    .doc(id)
    .set({
      organization_id: ORG,
      employee_id: PERSONA,
      location_id: SEDE,
      work_session_id: null,
      target_date: '2026-09-21',
      kind: 'forgot_clock_in',
      proposed_value: { proposedAt: L('11:00') },
      reason: 'Olvidé marcar',
      status: 'pending',
      reviewer_comment: null,
      created_at: L('12:17'),
      ...extra,
    });
}

beforeEach(async () => {
  const url = `http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROYECTO}/databases/(default)/documents`;
  const res = await fetch(url, { method: 'DELETE', headers: { Authorization: 'Bearer owner' } });
  if (!res.ok) throw new Error(`no se pudo vaciar Firestore: ${res.status}`);

  await db
    .collection(COLLECTIONS.locations)
    .doc(SEDE)
    .set({ id: SEDE, organization_id: ORG, timezone: 'America/Lima', settings: {} });
  await db.collection(COLLECTIONS.kioskDevices).doc(APARATO).set({
    id: APARATO,
    organization_id: ORG,
    location_id: SEDE,
    device_public_id: PUBLICO,
    status: 'active',
  });
  await db
    .collection(COLLECTIONS.kioskDeviceSecrets)
    .doc(APARATO)
    .set({ credential_hash: bcrypt.hashSync(CREDENCIAL, 4) });
  await db
    .collection(COLLECTIONS.memberships)
    .doc(`${ORG}_${GERENTE}`)
    .set({
      organization_id: ORG,
      user_id: GERENTE,
      role: 'manager',
      status: 'active',
      managed_location_ids: [SEDE],
    });
});

describe('mandar la misma solicitud desde el reloj', () => {
  it('dos veces la entrada del mismo día deja una, con la última hora', async () => {
    const primera = await pedir('forgot_clock_in', L('11:00'));
    const segunda = await pedir('forgot_clock_in', L('11:10'), 'Corrijo la hora');

    expect(segunda.requestId).toBe(primera.requestId);
    expect(segunda.status).toBe('pending');
    const todas = await solicitudes();
    expect(todas).toHaveLength(1);
    expect(todas[0]).toMatchObject({
      proposed_value: { proposedAt: L('11:10') },
      reason: 'Corrijo la hora',
    });
  });

  it('dos toques a la vez también dejan una', async () => {
    await Promise.all([pedir('forgot_clock_in', L('11:00')), pedir('forgot_clock_in', L('11:00'))]);
    expect(await solicitudes()).toHaveLength(1);
  });

  it('la entrada y la salida son dos, y dos descansos distintos también', async () => {
    await pedir('forgot_clock_in', L('11:00'));
    await pedir('forgot_clock_out', L('20:00'));
    await pedir('forgot_break', L('13:00'));
    await pedir('forgot_break', L('17:00'));
    expect(await solicitudes()).toHaveLength(4);
  });

  it('una ya resuelta no se toca: se crea otra', async () => {
    await guardada('vieja', { status: 'rejected' });
    await pedir('forgot_clock_in', L('11:00'));
    const todas = await solicitudes();
    expect(todas.map((s) => s.status).sort()).toEqual(['pending', 'rejected']);
  });
});

describe('aprobar lo que ya está registrado', () => {
  it('la entrada que se agregó a mano a la misma hora: se aprueba y no se duplica', async () => {
    await fichaje('a-mano', 'clock_in', L('11:00'), 1);
    await guardada('emilia');

    const r = await revisar('emilia', 'approved', [{ type: 'clock_in', occurred_at: L('11:00') }]);

    expect(r).toMatchObject({ status: 'approved', applied: true, eventIds: [] });
    expect(await eventos()).toHaveLength(1);
    expect((await solicitudes())[0]).toMatchObject({
      status: 'approved',
      work_session_id: `${PERSONA}_${L('11:00')}`,
    });
  });

  it('con la entrada ya puesta y la salida escrita, registra solo la salida', async () => {
    await fichaje('a-mano', 'clock_in', L('11:00'), 1);
    await guardada('emilia');

    await revisar('emilia', 'approved', [
      { type: 'clock_in', occurred_at: L('11:00') },
      { type: 'clock_out', occurred_at: L('20:00') },
    ]);

    const tipos = (await eventos()).map((e) => e.event_type).sort();
    expect(tipos).toEqual(['clock_in', 'clock_out']);
    const sesiones = (await db.collection(COLLECTIONS.workSessions).get()).docs.map((d) =>
      d.data(),
    );
    expect(sesiones).toHaveLength(1);
    expect(sesiones[0]).toMatchObject({ starts_at: L('11:00'), ends_at: L('20:00') });
  });
});

describe('resolver una resuelve las iguales', () => {
  it('aprobar una de las dos de Luz cierra las dos con un solo fichaje', async () => {
    await guardada('luz-1');
    await guardada('luz-2', { created_at: L('12:42') });
    await guardada('otra-hora', { proposed_value: { proposedAt: L('09:00') } });

    await revisar('luz-2', 'approved', [
      { type: 'clock_in', occurred_at: L('11:00') },
      { type: 'clock_out', occurred_at: L('20:00') },
    ]);

    const porId = new Map((await solicitudes()).map((s) => [s.id, s]));
    expect(porId.get('luz-2')).toMatchObject({ status: 'approved' });
    expect(porId.get('luz-1')).toMatchObject({ status: 'approved', duplicate_of: 'luz-2' });
    expect(porId.get('otra-hora')).toMatchObject({ status: 'pending' });
    expect(await eventos()).toHaveLength(2);
  });

  it('rechazar una también rechaza la repetida', async () => {
    await guardada('luz-1');
    await guardada('luz-2');
    await revisar('luz-1', 'rejected');
    expect((await solicitudes()).map((s) => s.status)).toEqual(['rejected', 'rejected']);
  });
});
