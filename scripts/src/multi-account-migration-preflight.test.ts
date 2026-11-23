import assert from "node:assert/strict";
import { test } from "node:test";
import { assessLegacyAccountMapping, type LegacyPersonalRecord } from "./multi-account-migration-preflight";

const record: LegacyPersonalRecord = {
  table: "decision_memory", id: "record-a", knownOwnerId: "owner-a",
};
const valid = () => ({
  inventoryComplete: true,
  records: [record],
  accounts: [{ id: "account-a", ownerId: "owner-a" }],
  assignments: [{
    table: "decision_memory" as const, recordId: "record-a",
    ownerId: "owner-a", tradingAccountId: "account-a", approved: true,
  }],
});

test("accepts an explicitly reviewed owner/account mapping without mutating its inputs", () => {
  const input = valid();
  const before = JSON.stringify(input);
  assert.deepEqual(assessLegacyAccountMapping(input), {
    mappingReady: true, blockers: [], mappedRecords: 1,
  });
  assert.equal(JSON.stringify(input), before);
});

test("never infers an account even when only one account exists", () => {
  const input = valid();
  input.assignments = [];
  assert.deepEqual(assessLegacyAccountMapping(input).blockers, ["MISSING_ASSIGNMENT"]);
});

test("rejects an unapproved mapping and an unknown account", () => {
  const input = valid();
  input.assignments[0].approved = false;
  assert.equal(assessLegacyAccountMapping(input).mappingReady, false);
  input.assignments[0].approved = true;
  input.accounts = [];
  assert.ok(assessLegacyAccountMapping(input).blockers.includes("ACCOUNT_NOT_VERIFIED"));
});

test("rejects another owner's account and conflicting legacy ownership", () => {
  const input = valid();
  input.accounts[0].ownerId = "owner-b";
  assert.ok(assessLegacyAccountMapping(input).blockers.includes("OWNER_MISMATCH"));
  input.accounts[0].ownerId = "owner-a";
  input.records[0] = { ...record, knownOwnerId: "owner-b" };
  assert.ok(assessLegacyAccountMapping(input).blockers.includes("OWNER_MISMATCH"));
});

test("requires a reviewed assignment even when historical ownership is absent", () => {
  const input = valid();
  input.records = [{ ...record, knownOwnerId: null }];
  assert.equal(assessLegacyAccountMapping(input).mappingReady, true);
  input.assignments[0].approved = false;
  assert.equal(assessLegacyAccountMapping(input).mappingReady, false);
});

test("blocks incomplete inventories, duplicate records/accounts/assignments and unknown records", () => {
  const input = valid();
  input.inventoryComplete = false;
  input.records.push(record);
  input.accounts.push(input.accounts[0]);
  input.assignments.push(input.assignments[0], { ...input.assignments[0], recordId: "unknown" });
  const result = assessLegacyAccountMapping(input);
  assert.equal(result.mappingReady, false);
  for (const blocker of ["INVENTORY_INCOMPLETE", "DUPLICATE_RECORD", "DUPLICATE_ACCOUNT",
    "DUPLICATE_ASSIGNMENT", "UNKNOWN_RECORD"]) {
    assert.ok(result.blockers.includes(blocker), blocker);
  }
});

test("keeps unowned system telemetry outside the personal-record attribution manifest", () => {
  const input = valid();
  input.records = [{ ...record, table: "audit_events" as LegacyPersonalRecord["table"] }];
  assert.ok(assessLegacyAccountMapping(input).blockers.includes("INVALID_RECORD"));
});

test("fails closed for blank ownership and identifiers", () => {
  const input = valid();
  input.accounts[0].ownerId = " ";
  assert.equal(assessLegacyAccountMapping(input).mappingReady, false);
  input.records[0] = { ...record, id: "" };
  assert.ok(assessLegacyAccountMapping(input).blockers.includes("INVALID_RECORD"));
});
