import assert from "node:assert";
import { studentFacingLoginError, deviceLimitError, normalizeLoginEmail } from "../../lib/auth/login-errors.ts";
assert.equal(normalizeLoginEmail("  Bam@Gmail.COM "), "bam@gmail.com");
const wrong = studentFacingLoginError("Invalid login credentials");
const noAcct = studentFacingLoginError("User not found");
assert.equal(wrong, noAcct); // never reveals existence
assert.match(wrong, /Forgot password/);
assert.match(studentFacingLoginError("Email not confirmed"), /Forgot password/);
const raw = studentFacingLoginError("relation profiles does not exist XYZ");
assert.doesNotMatch(raw, /relation|XYZ/);
assert.match(raw, /courses@digitalskillx\.com/);
const dev = deviceLimitError(4, 4);
assert.match(dev, /limit is 4/); assert.match(dev, /Log out/); assert.match(dev, /courses@/);
assert.equal(studentFacingLoginError(dev), dev);
for (const m of [wrong, raw, dev]) assert.doesNotMatch(m, /—|[\u{1F300}-\u{1FAFF}]/u);
console.log("login-errors tests passed");
