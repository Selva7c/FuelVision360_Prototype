import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertDailyClosingTransition,
  assertExpenseTransition,
  assertRecordVersion,
  assertRetailTransition,
  assertSettlementTransition,
  AtomicRecordEngine,
  ConcurrencyConflictError,
  DuplicateIdempotencyError,
} from '../utils/calculations';

interface GenericDoc {
  id: string;
  status: string;
  locked?: boolean;
  recordVersion?: number;
  idempotencyKey?: string;
  utr?: string;
}

test('Concurrency 1: two users attempting to submit the same shift simultaneously -> only one succeeds', async () => {
  const engine = new AtomicRecordEngine<GenericDoc>();
  engine.setSeed('shift_1', { id: 'shift_1', status: 'draft', recordVersion: 1 });

  const attempt = (uid: string) =>
    engine.executeAtomic({
      lockKey: 'shift_1',
      handler: (read, write) => {
        const cur = read('shift_1')!;
        assertRetailTransition({
          currentStatus: cur.status as 'draft',
          targetStatus: 'submitted',
          actorRole: 'shift_operator',
          actorUid: uid,
        });
        const nextVersion = assertRecordVersion('shift_1', 1, cur.recordVersion);
        write('shift_1', { ...cur, status: 'submitted', recordVersion: nextVersion });
        return nextVersion;
      },
    });

  const results = await Promise.allSettled([attempt('op1'), attempt('op2')]);
  const fulfilled = results.filter((r) => r.status === 'fulfilled');
  const rejected = results.filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(engine.get('shift_1')?.status, 'submitted');
  assert.equal(engine.get('shift_1')?.recordVersion, 2);
});

test('Concurrency 2: two supervisors approving the same shift simultaneously -> only one succeeds', async () => {
  const engine = new AtomicRecordEngine<GenericDoc>();
  engine.setSeed('shift_2', { id: 'shift_2', status: 'submitted', recordVersion: 2 });

  const approve = (uid: string) =>
    engine.executeAtomic({
      lockKey: 'shift_2',
      handler: (read, write) => {
        const cur = read('shift_2')!;
        const { nextLocked } = assertRetailTransition({
          currentStatus: cur.status as 'submitted',
          currentLocked: cur.locked,
          targetStatus: 'approved',
          actorRole: 'supervisor_manager',
          actorUid: uid,
          createdByUid: 'op1',
        });
        const nextVersion = assertRecordVersion('shift_2', 2, cur.recordVersion);
        write('shift_2', { ...cur, status: 'approved', locked: nextLocked, recordVersion: nextVersion });
      },
    });

  const results = await Promise.allSettled([approve('sup1'), approve('sup2')]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(results.filter((r) => r.status === 'rejected').length, 1);
  assert.equal(engine.get('shift_2')?.locked, true);
});

test('Concurrency 3: two users settling the same UTR simultaneously + retry idempotency -> settles once only', async () => {
  const engine = new AtomicRecordEngine<GenericDoc>();
  engine.setSeed('pay_1', { id: 'pay_1', status: 'pending', recordVersion: 1 });

  const settle = () =>
    engine.executeAtomic({
      lockKey: 'utr_UTR12345',
      idempotencyKey: 'utr_station-main_UTR12345',
      handler: (read, write) => {
        const cur = read('pay_1')!;
        assertSettlementTransition({
          currentStatus: cur.status as 'pending',
          targetStatus: 'settled',
          actorRole: 'supervisor_manager',
          utr: 'UTR12345',
        });
        const nextVersion = assertRecordVersion('pay_1', 1, cur.recordVersion);
        write('pay_1', { ...cur, status: 'settled', locked: true, utr: 'UTR12345', recordVersion: nextVersion });
      },
    });

  const parallel = await Promise.allSettled([settle(), settle()]);
  assert.equal(parallel.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(parallel.filter((r) => r.status === 'rejected').length, 1);

  // Subsequent retry must also be blocked idempotently
  await assert.rejects(() => settle(), DuplicateIdempotencyError);
});

test('Concurrency 4: two users posting the same tanker receipt simultaneously -> only one succeeds', async () => {
  const engine = new AtomicRecordEngine<GenericDoc>();
  const postReceipt = () =>
    engine.executeAtomic({
      lockKey: 'tanker_INV-888',
      idempotencyKey: 'tanker_receipt__station-main__inv-888',
      handler: (_read, write) => {
        write('tr_inv_888', { id: 'tr_inv_888', status: 'submitted', recordVersion: 1 });
      },
    });

  const parallel = await Promise.allSettled([postReceipt(), postReceipt()]);
  assert.equal(parallel.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(parallel.filter((r) => r.status === 'rejected').length, 1);
  await assert.rejects(() => postReceipt(), DuplicateIdempotencyError);
});

test('Concurrency 5: two users collecting the same credit receipt simultaneously -> only one succeeds', async () => {
  const engine = new AtomicRecordEngine<GenericDoc>();
  const collectCredit = () =>
    engine.executeAtomic({
      lockKey: 'credit_REC-501',
      idempotencyKey: 'credit__station-main__credit_collection__rec-501',
      handler: (_read, write) => {
        write('cred_501', { id: 'cred_501', status: 'posted', locked: true, recordVersion: 1 });
      },
    });

  const parallel = await Promise.allSettled([collectCredit(), collectCredit()]);
  assert.equal(parallel.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(parallel.filter((r) => r.status === 'rejected').length, 1);
  await assert.rejects(() => collectCredit(), DuplicateIdempotencyError);
});

test('Concurrency 6: two users approving the same expense simultaneously -> only one succeeds', async () => {
  const engine = new AtomicRecordEngine<GenericDoc>();
  engine.setSeed('exp_1', { id: 'exp_1', status: 'submitted', recordVersion: 1 });

  const approveExp = () =>
    engine.executeAtomic({
      lockKey: 'exp_1',
      handler: (read, write) => {
        const cur = read('exp_1')!;
        const { nextLocked } = assertExpenseTransition({
          currentStatus: cur.status as 'submitted',
          targetStatus: 'approved',
          actorRole: 'supervisor_manager',
        });
        const nextVersion = assertRecordVersion('exp_1', 1, cur.recordVersion);
        write('exp_1', { ...cur, status: 'approved', locked: nextLocked, recordVersion: nextVersion });
      },
    });

  const parallel = await Promise.allSettled([approveExp(), approveExp()]);
  assert.equal(parallel.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(parallel.filter((r) => r.status === 'rejected').length, 1);
  assert.equal(engine.get('exp_1')?.locked, true);
});

test('Concurrency 7: strict daily closing lifecycle rejects skipping + two users closing submitted day simultaneously -> only one succeeds', async () => {
  // Strict closing lifecycle rejects skipping SUBMITTED (OPEN -> CLOSED, OPEN -> VERIFIED, SUBMITTED -> VERIFIED)
  assert.throws(
    () =>
      assertDailyClosingTransition({
        currentStatus: 'open',
        targetStatus: 'closed',
        actorRole: 'supervisor_manager',
      }),
    /OPEN cannot skip directly to CLOSED/
  );
  assert.throws(
    () =>
      assertDailyClosingTransition({
        currentStatus: 'open',
        targetStatus: 'verified',
        actorRole: 'owner',
      }),
    /OPEN cannot skip directly to VERIFIED/
  );
  assert.throws(
    () =>
      assertDailyClosingTransition({
        currentStatus: 'submitted',
        targetStatus: 'verified',
        actorRole: 'owner',
      }),
    /SUBMITTED cannot skip directly to VERIFIED/
  );

  const engine = new AtomicRecordEngine<GenericDoc>();
  engine.setSeed('close_2026-12-17', { id: 'close_2026-12-17', status: 'submitted', recordVersion: 1 });

  const closeDay = (expectedVersion: number) =>
    engine.executeAtomic({
      lockKey: 'close_2026-12-17',
      handler: (read, write) => {
        const cur = read('close_2026-12-17')!;
        const { nextLocked } = assertDailyClosingTransition({
          currentStatus: cur.status as 'submitted',
          targetStatus: 'closed',
          actorRole: 'supervisor_manager',
        });
        const nextVersion = assertRecordVersion('DailyClosing', expectedVersion, cur.recordVersion);
        write('close_2026-12-17', { ...cur, status: 'closed', locked: nextLocked, recordVersion: nextVersion });
      },
    });

  const parallel = await Promise.allSettled([closeDay(1), closeDay(1)]);
  assert.equal(parallel.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(parallel.filter((r) => r.status === 'rejected').length, 1);

  // Stale version conflict explicitly throws ConcurrencyConflictError
  assert.throws(() => assertRecordVersion('DailyClosing', 1, 2), ConcurrencyConflictError);
});
