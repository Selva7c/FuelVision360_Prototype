import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFriendlyTankMappingGuide, getFriendlyFuelName } from '../utils/tankMappingGuidance';

const SAMPLE_TANKS = [
  { name: 'Tank 01', productCode: 'MS' as const, active: true },
  { name: 'MS', productCode: 'MS' as const, active: true },
  { name: 'HSD Tank 1', productCode: 'HSD' as const, active: true },
];

test('getFriendlyFuelName returns plain English labels for MS and HSD', () => {
  assert.equal(getFriendlyFuelName('MS'), 'Petrol (MS)');
  assert.equal(getFriendlyFuelName('HSD'), 'Diesel (HSD)');
});

test('buildFriendlyTankMappingGuide provides direct-fix steps without technical jargon for Super Admin', () => {
  const guide = buildFriendlyTankMappingGuide({
    productCode: 'MS',
    unmappedNozzleIds: ['MS PUMP 1', 'MS PUMP II', 'N1 (MS)', 'N3 (MS)'],
    sameProductTanks: SAMPLE_TANKS,
    effectiveRole: 'super_admin',
    canOpenDispensersTab: true,
  });

  assert.equal(guide.canFixDirectly, true);
  assert.equal(guide.fuelLabel, 'Petrol (MS)');
  assert.deepEqual(guide.candidateTankNames, ['Tank 01', 'MS']);
  assert.deepEqual(guide.unmappedNozzles, ['MS PUMP 1', 'MS PUMP II', 'N1 (MS)', 'N3 (MS)']);
  assert.equal(guide.steps.length, 3);
  assert.ok(guide.summary.includes('Tank 01 or MS'));
  assert.ok(guide.steps[2].detail.includes('Update'));

  // Ensure technical jargon is never shown to non-technical station staff
  const combinedText = [
    guide.headline,
    guide.summary,
    ...guide.steps.map((s) => `${s.title} ${s.detail}`),
  ].join(' ');
  assert.ok(!combinedText.toLowerCase().includes('ambiguous'));
  assert.ok(!combinedText.toLowerCase().includes('equal-split'));
  assert.ok(!combinedText.toLowerCase().includes('tank id'));
});

test('buildFriendlyTankMappingGuide hides direct-fix action for non-admin roles (RBAC fail-closed)', () => {
  for (const role of ['owner', 'supervisor_manager', 'shift_operator'] as const) {
    const guide = buildFriendlyTankMappingGuide({
      productCode: 'MS',
      unmappedNozzleIds: ['N1 (MS)'],
      sameProductTanks: SAMPLE_TANKS,
      effectiveRole: role,
      canOpenDispensersTab: true, // even if passed true, role check blocks it
    });

    assert.equal(guide.canFixDirectly, false);
    assert.ok(guide.nonAdminMessage.includes('Station Admin or Super Admin'));
    assert.ok(guide.nonAdminMessage.includes('N1 (MS)'));
  }
});

test('buildFriendlyTankMappingGuide respects admin tab visibility when Admin lacks dispensers access', () => {
  const guide = buildFriendlyTankMappingGuide({
    productCode: 'HSD',
    unmappedNozzleIds: ['N2 (HSD)'],
    sameProductTanks: [
      { name: 'Diesel Tank A', productCode: 'HSD', active: true },
      { name: 'Diesel Tank B', productCode: 'HSD', active: true },
    ],
    effectiveRole: 'admin',
    canOpenDispensersTab: false,
  });

  assert.equal(guide.canFixDirectly, false);
  assert.equal(guide.fuelLabel, 'Diesel (HSD)');
  assert.ok(guide.summary.includes('Diesel Tank A or Diesel Tank B'));
});
