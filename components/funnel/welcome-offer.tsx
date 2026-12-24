"use client";
import {useEffect,useState} from "react";import Link from "next/link";
export function WelcomeOfferCard({title,contents,price,publicPrice,href}:{title:string;contents:string[];price:number;publicPrice:number;href:string}){
 const [hide,setHide]=useState(true);
 useEffect(()=>{const v=localStorage.getItem("welcome_offer_hide_until");setHide(Boolean(v&&Date.now()<Number(v)))},[]);
 if(hide)return null;
 return <section className="rounded-xl border-2 border-[#C00000]/60 bg-white p-5 text-neutral-900">
 <h2 className="text-lg font-bold">Welcome offer: {title}</h2>
 <ul className="mt-2 list-disc pl-5 text-left text-sm">{contents.slice(0,6).map(c=><li key={c}>{c}</li>)}</ul>
 <p className="mt-3"><s>₦{publicPrice.toLocaleString()}</s> <strong>₦{price.toLocaleString()}</strong> student price</p>
 <Link className="mt-3 inline-block rounded bg-[#C00000] px-5 py-3 font-bold text-white" href={href}>Get it at my student price</Link>
 <button className="ml-4 underline" onClick={()=>{localStorage.setItem("welcome_offer_hide_until",String(Date.now()+7*864e5));setHide(true)}}>Not now</button>
 </section>}
