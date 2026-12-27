import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const core = await import("../../lib/funnel/core.ts");
const cases=[[9999,5999],[14999,8999],[15000,8999],[20000,11999],[29999,17999],[49999,29999]];
for(const [pub,exp] of cases){const q=core.quotePrice({publicPriceNgn:pub,launchedAt:null},{isStudent:true});assert.equal(q.priceNgn,exp,`${pub}->${exp}`);assert.ok(q.priceNgn<q.publicPriceNgn);}
const read=(f)=>readFileSync(new URL("../../"+f,import.meta.url),"utf8");
assert.match(read("app/funnel/checkout/page.tsx"),/readImpersonation/);
assert.match(read("app/funnel/checkout/page.tsx"),/catalog\.find\(\(p\) => p\.id === rawProduct\)/);
assert.match(read("lib/funnel/server.ts"),/any priced course counts/);
assert.match(read("components/funnel/offer-card.tsx"),/See everything inside/);
assert.match(read("app/(student)/store/page.tsx"),/Get it now/);
assert.doesNotMatch(read("components/student/student-fixed-announcement.tsx"),/\{announcement\.message\}/);
console.log("checkout/price/button tests passed");
