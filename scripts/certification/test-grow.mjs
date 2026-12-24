import assert from "node:assert";
const cap=(d,b,c)=> b>=0.02||c>=0.001?300:Math.floor(300*1.5**d);
assert.equal(cap(0,0,0),300);assert.equal(cap(1,0,0),450);assert.equal(cap(5,0.03,0),300);
console.log("grow PASS");
