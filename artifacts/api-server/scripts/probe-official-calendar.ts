import { fetchOfficialMacroCalendar } from "../src/lib/fiveBrainsPublicSources";

// Read-only: no broker, account, order, subscription or database operations.
const checkedAt = Date.now();
const result = await fetchOfficialMacroCalendar(checkedAt, "all", "OFFICIAL_SCHEDULE_RECHECK");
console.log(JSON.stringify({ checkedAt: new Date(checkedAt).toISOString(), ...result }, null, 2));
if (result.health !== "OK") process.exitCode = 1;
