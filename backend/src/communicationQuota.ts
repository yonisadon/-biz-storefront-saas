export type MonthlyAllowanceValidationError = 'allowance_cannot_be_negative' | 'allowance_below_consumption';

/** Returns a stable validation code for a proposed monthly allowance after an adjustment. */
export function monthlyAllowanceValidationError(allowance: number, consumedUnits: number): MonthlyAllowanceValidationError | null {
  if (!Number.isFinite(allowance) || allowance < 0) return 'allowance_cannot_be_negative';
  if (!Number.isFinite(consumedUnits) || consumedUnits < 0) return 'allowance_cannot_be_negative';
  if (allowance < consumedUnits) return 'allowance_below_consumption';
  return null;
}
