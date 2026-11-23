/**
 * Offline validation for a reviewed legacy-data attribution manifest.
 * No database connection, writes, default account or inferred ownership.
 * A passing result validates attribution only, NOT production readiness.
 */
export type LegacyPersonalTable =
  | "broker_connections"
  | "paper_proposals"
  | "paper_analyses"
  | "decision_memory";

export interface LegacyPersonalRecord {
  table: LegacyPersonalTable;
  id: string;
  knownOwnerId: string | null;
}

export interface VerifiedAccount {
  id: string;
  ownerId: string;
}

export interface ReviewedAssignment {
  table: LegacyPersonalTable;
  recordId: string;
  ownerId: string;
  tradingAccountId: string;
  approved: boolean;
}

export function assessLegacyAccountMapping(input: {
  inventoryComplete: boolean;
  records: readonly LegacyPersonalRecord[];
  accounts: readonly VerifiedAccount[];
  assignments: readonly ReviewedAssignment[];
}): { mappingReady: boolean; blockers: string[]; mappedRecords: number } {
  const blockers: string[] = [];
  const key = (table: string, id: string) => JSON.stringify([table, id]);
  const nonempty = (value: unknown): value is string =>
    typeof value === "string" && value.trim().length > 0;
  if (input.inventoryComplete !== true) blockers.push("INVENTORY_INCOMPLETE");
  const accounts = new Map<string, VerifiedAccount>();
  for (const account of input.accounts) {
    if (!nonempty(account.id) || !nonempty(account.ownerId)) {
      blockers.push("INVALID_ACCOUNT");
    } else if (accounts.has(account.id)) {
      blockers.push("DUPLICATE_ACCOUNT");
    } else {
      accounts.set(account.id, account);
    }
  }
  const records = new Map<string, LegacyPersonalRecord>();
  const allowed = new Set<LegacyPersonalTable>([
    "broker_connections", "paper_proposals", "paper_analyses", "decision_memory",
  ]);
  for (const record of input.records) {
    if (!allowed.has(record.table) || !nonempty(record.id) ||
      (record.knownOwnerId !== null && !nonempty(record.knownOwnerId))) {
      blockers.push("INVALID_RECORD");
      continue;
    }
    const recordKey = key(record.table, record.id);
    if (records.has(recordKey)) blockers.push("DUPLICATE_RECORD");
    else records.set(recordKey, record);
  }
  const assignments = new Map<string, ReviewedAssignment>();
  for (const assignment of input.assignments) {
    const recordKey = key(assignment.table, assignment.recordId);
    if (assignments.has(recordKey)) blockers.push("DUPLICATE_ASSIGNMENT");
    else assignments.set(recordKey, assignment);
    if (!records.has(recordKey)) blockers.push("UNKNOWN_RECORD");
  }
  let mappedRecords = 0;
  for (const [recordKey, record] of records) {
    const assignment = assignments.get(recordKey);
    if (!assignment) {
      blockers.push("MISSING_ASSIGNMENT");
      continue;
    }
    const account = accounts.get(assignment.tradingAccountId);
    if (assignment.approved !== true) {
      blockers.push("ASSIGNMENT_NOT_APPROVED");
    } else if (!nonempty(assignment.ownerId) || !account) {
      blockers.push("ACCOUNT_NOT_VERIFIED");
    } else if (account.ownerId !== assignment.ownerId ||
      (record.knownOwnerId !== null && record.knownOwnerId !== assignment.ownerId)) {
      blockers.push("OWNER_MISMATCH");
    } else {
      mappedRecords++;
    }
  }
  return { mappingReady: blockers.length === 0, blockers: [...new Set(blockers)], mappedRecords };
}
