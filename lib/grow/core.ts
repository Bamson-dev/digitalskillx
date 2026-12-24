export function promoDailyCap(dayIndex:number,bounceRate:number,complaintRate:number,prevCap=300){
 if(bounceRate>=0.02||complaintRate>=0.001) return prevCap;
 return Math.floor(300*Math.pow(1.5,Math.max(0,dayIndex)));
}
export function welcomeStep(ageDays:number){return ageDays>=6?2:ageDays>=3?1:0}
export function welcomeHiddenUntil(now=new Date()){return new Date(now.getTime()+7*864e5).toISOString()}
