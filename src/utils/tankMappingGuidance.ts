import type { FuelProductCode, FuelTank, UserRole } from '../types/models';

export interface FriendlyTankMappingStep {
  number: 1 | 2 | 3;
  icon: 'menu' | 'edit' | 'link';
  title: string;
  detail: string;
}

export interface FriendlyTankMappingGuide {
  headline: string;
  summary: string;
  fuelLabel: string;
  unmappedNozzles: string[];
  candidateTankNames: string[];
  canFixDirectly: boolean;
  actionButtonLabel: string;
  steps: FriendlyTankMappingStep[];
  nonAdminMessage: string;
}

export function getFriendlyFuelName(productCode: FuelProductCode): string {
  return productCode === 'MS' ? 'Petrol (MS)' : 'Diesel (HSD)';
}

/**
 * Translates a tank's unmapped-nozzle calculation state into plain,
 * non-technical, step-by-step instructions suitable for petrol station staff.
 * Strictly respects RBAC: only `admin` and `super_admin` get direct-fix actions.
 */
export function buildFriendlyTankMappingGuide(params: {
  productCode: FuelProductCode;
  unmappedNozzleIds: string[];
  sameProductTanks: Pick<FuelTank, 'name' | 'productCode' | 'active'>[];
  effectiveRole: UserRole;
  canOpenDispensersTab: boolean;
}): FriendlyTankMappingGuide {
  const fuelLabel = getFriendlyFuelName(params.productCode);
  const unmappedNozzles = params.unmappedNozzleIds
    .map((n) => n.trim())
    .filter(Boolean);

  const candidateTankNames = params.sameProductTanks
    .filter((t) => t.productCode === params.productCode && t.active !== false)
    .map((t) => t.name.trim())
    .filter(Boolean);

  const tankChoicesText =
    candidateTankNames.length > 0
      ? candidateTankNames.join(' or ')
      : `the correct ${fuelLabel} tank`;

  const canFixDirectly =
    (params.effectiveRole === 'super_admin' || params.effectiveRole === 'admin') &&
    params.canOpenDispensersTab;

  const consoleLabel =
    params.effectiveRole === 'super_admin'
      ? 'Super Admin Console → C. Dispensers & Nozzles'
      : 'Admin Panel → C. Dispensers & Nozzles';

  const nozzleCountWord =
    unmappedNozzles.length === 1 ? 'this pump nozzle' : `these ${unmappedNozzles.length} pump nozzles`;

  return {
    headline: `Quick Setup: Connect ${fuelLabel} Nozzles to Their Tank`,
    summary: `You have more than one ${fuelLabel} tank (${tankChoicesText}). Please tell the app which tank supplies ${nozzleCountWord} so your remaining fuel stock stays accurate.`,
    fuelLabel,
    unmappedNozzles,
    candidateTankNames,
    canFixDirectly,
    actionButtonLabel: 'Connect Nozzles Now',
    steps: [
      {
        number: 1,
        icon: 'menu',
        title: 'Open Dispensers & Nozzles',
        detail: `Go to ${consoleLabel} (or tap the button below).`,
      },
      {
        number: 2,
        icon: 'edit',
        title: 'Tap Edit on each nozzle listed above',
        detail:
          unmappedNozzles.length > 0
            ? `Look for ${unmappedNozzles.join(', ')} in the Nozzles list and click Edit.`
            : `Find each ${fuelLabel} nozzle marked "No tank linked" and click Edit.`,
      },
      {
        number: 3,
        icon: 'link',
        title: 'Pick its tank and click Update',
        detail: `Under "Select Linked Tank", choose ${tankChoicesText}, then click Update. Repeat for each nozzle.`,
      },
    ],
    nonAdminMessage: `Please ask your Station Admin or Super Admin to link ${
      unmappedNozzles.length > 0 ? unmappedNozzles.join(', ') : `the ${fuelLabel} nozzles`
    } to ${tankChoicesText} under C. Dispensers & Nozzles. Once linked, your meter sales will update automatically.`,
  };
}
