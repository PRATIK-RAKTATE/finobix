export type ValidationIssueCode =
  | 'total_not_grounded' | 'invoice_number_not_grounded' | 'date_not_grounded'
  | 'arithmetic_mismatch' | 'line_items_mismatch' | 'date_outside_fy' | 'missing_total' | 'missing_date'
  | 'vision_review' | 'invalid_gstin' | 'foreign_currency' | 'low_confidence';

/** blocking → needs_review; advisory → shown to the reviewer but the item still passes. Missing severity = blocking. */
export type ValidationSeverity = 'blocking' | 'advisory';
export type ValidationIssue = { code: ValidationIssueCode; field?: string; message: string; severity?: ValidationSeverity };

export type ValidationResult = {
  passed: boolean;            // true (no blocking issues) → status 'extracted', false → 'needs_review'
  issues: ValidationIssue[];
};

export type ModelUsage = {
  tier: 'primary' | 'escalation' | 'vision';
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  usd?: number;
};
