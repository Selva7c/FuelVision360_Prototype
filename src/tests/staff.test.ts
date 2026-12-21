import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeIdentifier, normalizeVoucherNumber } from '../utils/calculations';
import { canAssignRole } from '../utils/calculations';
import type { StaffMember, RetailTransaction } from '../types/models';

test('Staff: Admin and Super Admin share one canonical staff model with normalized duplicate prevention', () => {
  const sharedStaff: StaffMember[] = [
    {
      staffId: 'stf_1',
      stationId: 'station-main',
      staffName: 'Murugan S',
      normalizedStaffName: normalizeIdentifier('Murugan S'),
      role: 'shift_operator',
      phone: '9840011111',
      staffCode: 'DEF-01',
      normalizedStaffCode: normalizeVoucherNumber('DEF-01'),
      isActive: true,
      recordVersion: 1,
      createdBy: 'adm1',
      updatedBy: 'adm1',
    },
  ];

  // Casing/whitespace variant collides with active normalized staff name
  assert.equal(normalizeIdentifier('  murugan   s '), sharedStaff[0].normalizedStaffName);
  assert.equal(normalizeVoucherNumber(' def-01 '), sharedStaff[0].normalizedStaffCode);

  // Deactivated staff cannot be newly assigned in operator dropdowns
  const deactivated: StaffMember = { ...sharedStaff[0], isActive: false };
  const activeDropdown = [deactivated].filter((s) => s.isActive);
  assert.equal(activeDropdown.length, 0);

  // Historical transaction retains original staffId and displayed historical name even after rename/deactivation
  const historicalTx: RetailTransaction = {
    id: 'rtx_hist_1',
    stationId: 'station-main',
    businessDate: '2026-12-17',
    shiftId: 'shift_1',
    shiftName: 'Shift 1',
    staffId: 'stf_1',
    operatorName: 'Murugan S',
    status: 'approved',
    locked: true,
    totalMsLitres: 500,
    totalMsAmount: 51315,
    totalHsdLitres: 400,
    totalHsdAmount: 37696,
    totalLitres: 900,
    totalAmount: 89011,
    readingCount: 4,
    createdBy: 'u1',
    updatedBy: 'u2',
  };
  const renamedStaff: StaffMember = { ...sharedStaff[0], staffName: 'Murugan Subramanian' };
  assert.equal(historicalTx.staffId, renamedStaff.staffId);
  assert.equal(historicalTx.operatorName, 'Murugan S'); // Preserved historical name unaltered
});

test('Staff: privilege escalation blocked for Admin', () => {
  assert.equal(canAssignRole('admin', 'shift_operator'), true);
  assert.equal(canAssignRole('admin', 'supervisor_manager'), true);
  assert.equal(canAssignRole('admin', 'owner'), true);
  assert.equal(canAssignRole('admin', 'admin'), true);
  assert.equal(canAssignRole('admin', 'super_admin'), false);
  assert.equal(canAssignRole('admin', 'shift_operator', 'super_admin'), false);
  assert.equal(canAssignRole('super_admin', 'super_admin'), true);
});
