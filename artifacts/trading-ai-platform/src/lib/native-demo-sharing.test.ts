import assert from "node:assert/strict";
import test from "node:test";
import { bertoMayShareDemo } from "./native-demo-sharing";

const main = { strategyId: "BERTO_GOLDEN_SETUP", deviceId: "work", accountId: "a", symbol: "US500" };
const dax = { strategyId: "BERTO_DAX_0910_DEMO", deviceId: "work", accountId: "a", symbol: "DAX" };

test("only the reviewed BERTO1/BERTO3 pair may share a DEMO PC and account", () => {
  assert.equal(bertoMayShareDemo(main, dax), true);
  assert.equal(bertoMayShareDemo(dax, main), true);
  for (const item of [
    { ...dax, strategyId: "BERTO_VARIANT_2" },
    { ...dax, symbol: "US500" }, { ...dax, symbol: undefined },
    { ...dax, deviceId: "home" }, { ...dax, accountId: "other" },
    { ...dax, deviceId: null }, { ...dax, accountId: null },
  ]) assert.equal(bertoMayShareDemo(main, item), false);
});
