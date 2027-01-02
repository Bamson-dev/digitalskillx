export const USD_TABLE:Record<number,number>={4999:4.99,9999:9.99,14999:19.99,15000:19.99,20000:24.99,29999:29.99,39999:39.99,49999:49.99};
/** Every USD selling price ends in .99: $10 -> $9.99, $15 -> $14.99. */
export function normalizeUsd99(v:number):number{
 if(!Number.isFinite(v)||v<=0)return 0;
 return Math.max(0.99,Math.ceil(v)-0.01);
}
export function usdPublicPrice(p:{publicPriceNgn:number;priceUsd?:number;fixedPriceNgn?:number}):number|null{
 // A stored price with cents is exact (admin typed it, e.g. 4.99/7.49)
 // and wins as-is. Legacy whole-dollar stored values keep the canonical
 // table price (Masterclass stored $15 sells at $19.99, Vault $10 at
 // $9.99) until migration 0079 rewrites them to exact .99 values.
 const stored=Number(p.priceUsd??0);
 if(stored>0&&!Number.isInteger(stored))return Math.round(stored*100)/100;
 const table=USD_TABLE[p.publicPriceNgn];
 if(table)return table;
 if(stored>0)return Math.round(stored*100)/100;
 return null;
}
export function usdQuote(p:{publicPriceNgn:number;priceUsd?:number;fixedPriceNgn?:number},isStudent:boolean,isLaunch=false):number|null{
 const pub=usdPublicPrice(p); if(pub==null)return null;
 if(p.fixedPriceNgn||!isStudent)return pub;
 const pct=isLaunch?50:40; const raw=pub*(1-pct/100);
 return Math.max(0.99,Math.round(raw-0.99)+0.99);
}
export function defaultCurrencyForCountry(c:string|null|undefined):"NGN"|"USD"{return !c||c.toUpperCase()==="NG"?"NGN":"USD";}
export function formatUsd(v:number):string{return "$"+v.toFixed(2);}
