"use client";

import {useEffect,useRef,useState} from "react";
import {assessmentVersion,emptyProfile,options,validateProfile,type EnergyProfile,assessProfile} from "@/domains/energy-wizard/assessment";
import {partnerCode,type PartnerCode} from "@/domains/partner-offers/code";
import {siteBrand} from "@/lib/site-brand";

type Assessment=ReturnType<typeof assessProfile>;
const draftKey="flexexa.energy-wizard.draft.v1";
const steps=["Ditt hem","Din el","Dina resurser","Dina mål"];
const recommendationLabels: Partial<Record<Assessment["recommendations"][number]["id"], string>> = {
  energy: "Laddning och energistyrning för företag",
  tariff: "Jämför el och laddning",
};
const format=(n:number|null,unit:string)=>n===null?"Inte angivet":new Intl.NumberFormat("sv-SE").format(n)+" "+unit;

export function EnergyWizard(){
  const [profile,setProfile]=useState<EnergyProfile>({...emptyProfile,goals:[...emptyProfile.goals]});
  const [step,setStep]=useState(0),[loaded,setLoaded]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState("");
  const [result,setResult]=useState<Assessment|null>(null),[partner,setPartner]=useState<PartnerCode|null>(null);
  const heading=useRef<HTMLHeadingElement>(null),request=useRef<AbortController|null>(null);

  useEffect(()=>{let active=true;queueMicrotask(()=>{
    if(!active)return;
    setPartner(partnerCode(new URLSearchParams(location.search).get("partner")));
    try{const saved=JSON.parse(sessionStorage.getItem(draftKey)??"null");if(saved?.version===assessmentVersion && Number.isSafeInteger(saved.time) && Date.now()>=saved.time && Date.now()-saved.time<30*60*1000)setProfile(validateProfile(saved.profile));else sessionStorage.removeItem(draftKey);}catch{try{sessionStorage.removeItem(draftKey);}catch{}}
    setLoaded(true);
  });return()=>{active=false;request.current?.abort();};},[]);
  useEffect(()=>{if(!loaded)return;try{sessionStorage.setItem(draftKey,JSON.stringify({version:assessmentVersion,time:Date.now(),profile}));}catch{}},[profile,loaded]);

  function update<K extends keyof EnergyProfile>(key:K,value:EnergyProfile[K]){
    setProfile(p=>({...p,[key]:value,...(key==="solar"&&value!=="yes"?{solarKwp:null}:{}),...(key==="battery"&&value!=="yes"?{batteryKwh:null}:{})}));setError("");
  }
  function move(next:number){setStep(next);setError("");requestAnimationFrame(()=>heading.current?.focus());}
  function select<K extends Exclude<keyof typeof options,"goals">>(key:K,label:string){return <label>{label}<select name={key} value={profile[key]} onChange={e=>update(key,e.target.value as EnergyProfile[K])}>{Object.entries(options[key]).map(([value,text])=><option key={value} value={value}>{text}</option>)}</select></label>;}
  function numeric(key:"annualKwh"|"solarKwp"|"batteryKwh",label:string,max:number,unit:string){return <label>{label}<span className="wizard-input-unit"><input type="number" name={key} min="0" max={max} step="any" inputMode="decimal" value={profile[key]??""} onChange={e=>update(key,e.target.value===""?null:e.target.valueAsNumber)}/><span>{unit}</span></span><small>Lämna tomt om du inte vet. Ett tomt fält räknas inte som noll.</small></label>;}
  async function submit(event:React.FormEvent<HTMLFormElement>){
    event.preventDefault();if(busy)return;
    if(step<3){move(step+1);return;}
    try{validateProfile(profile);}catch(e){setError(e instanceof Error?e.message:"Kontrollera uppgifterna.");return;}
    const controller=new AbortController();request.current=controller;setBusy(true);setError("");
    try {
      const data = assessProfile(profile);
      setResult({
        ...data,
        recommendations: data.recommendations.map(recommendation => ({
          ...recommendation,
          label: recommendationLabels[recommendation.id] ?? recommendation.label,
        })),
      });
      requestAnimationFrame(() => heading.current?.focus());
    }
    catch(e){if(!controller.signal.aborted)setError(e instanceof Error&&e.name!=="TimeoutError"?e.message:"Tjänsten svarade inte i tid. Dina svar finns kvar; försök igen.");}
    finally{if(request.current===controller){request.current=null;setBusy(false);}}
  }
  function reset(){request.current?.abort();request.current=null;setBusy(false);setResult(null);setProfile({...emptyProfile,goals:[...emptyProfile.goals]});move(0);try{sessionStorage.removeItem(draftKey);}catch{}}
  const download=result?"data:application/json;charset=utf-8,"+encodeURIComponent(JSON.stringify(result,null,2)):"";
  return <section className="energy-wizard" aria-labelledby="wizard-title"><header className="wizard-intro"><span className="eyebrow">{siteBrand.name}</span><h1 id="wizard-title" ref={heading} tabIndex={-1}>{result?<>Ditt energiupplägg</>:<>Kartlägg ditt hem</>}</h1><p className="lead">Svara på frågor om bostaden, bilen och elen. Guiden ger förslag utifrån dina svar.</p>{partner?<p className="wizard-source">Länken visar vilken kampanj du kommer från. Rabatt kräver verifierad elleverans.</p>:null}</header>
  {result?<div className="wizard-result"><section className="wizard-panel"><span className="eyebrow">DIN KARTLÄGGNING</span><h2>Det här utgick vi från</h2><dl className="wizard-facts"><div><dt>Bostad</dt><dd>{options.home[result.profile.home]}</dd></div><div><dt>Elområde</dt><dd>{options.area[result.profile.area]}</dd></div><div><dt>Årsförbrukning</dt><dd>{format(result.profile.annualKwh,"kWh")}</dd></div><div><dt>Elavtal</dt><dd>{options.tariff[result.profile.tariff]}</dd></div><div><dt>Elbil</dt><dd>{options.ev[result.profile.ev]}</dd></div><div><dt>Huvudsäkring</dt><dd>{format(result.profile.fuseAmps,"A")}</dd></div><div><dt>Solcellseffekt</dt><dd>{result.profile.solar==="yes"?format(result.profile.solarKwp,"kWp"):options.solar[result.profile.solar]}</dd></div><div><dt>Husbatteri</dt><dd>{result.profile.battery==="yes"?format(result.profile.batteryKwh,"kWh"):options.battery[result.profile.battery]}</dd></div><div><dt>Dina mål</dt><dd>{result.profile.goals.map(g=>options.goals[g]).join(" · ")}</dd></div><div><dt>Resurser</dt><dd>{[options.heating[result.profile.heating],options.solar[result.profile.solar],options.battery[result.profile.battery]].join(" · ")}</dd></div></dl><p className="fine">Uppgifterna är dina egna svar och har inte verifierats mot mätare eller enheter.</p></section><section aria-labelledby="recommendations-heading"><h2 id="recommendations-heading">Ett passande nästa steg</h2><div className="wizard-recommendations">{result.recommendations.map((r,i)=><article className="wizard-panel" key={r.id}><span className="wizard-number">{String(i+1).padStart(2,"0")}</span><h3>{r.title}</h3><p>{r.reason}</p><p className="wizard-next">{r.nextStep}</p><a className="text-link" href={r.id==="ev"&&partner?"https://ladda.flexexa.com/elbilsabonnemang/flexexa/orderoversikt?partner="+partner:r.href}>{r.label}</a></article>)}</div></section>{result.missing.length?<section className="wizard-panel wizard-missing"><h2>Bra att ta fram innan nästa steg</h2><ul>{result.missing.map(item=><li key={item}>{item}</li>)}</ul></section>:null}<section className="wizard-panel"><h2>Spara eller ändra din kartläggning</h2><p>{result.availability}</p><p>Resultatet bygger på svaren i guiden. Det är ingen offert eller beräkning av garanterad besparing. Nya laddabonnemang är ännu inte öppna för köp.</p><div className="actions"><a className="button primary" href={download} download="gridex-energikartlaggning.json">Spara min sammanfattning</a><button className="button" onClick={()=>{setResult(null);move(0);}}>Ändra mina svar</button><button className="wizard-reset" onClick={reset}>Rensa och börja om</button></div>{partner?<p><a className="text-link" href={"/partner/"+partner}>Tillbaka till erbjudandena</a></p>:null}</section></div>:<div className="wizard-layout"><aside className="wizard-sidebar"><p className="eyebrow">Fyra steg</p><ol>{steps.map((label,index)=><li key={label} aria-current={index===step?"step":undefined}><span>{index+1}</span>{label}</li>)}</ol><p>Du behöver inga inloggningsuppgifter till elbolag eller utrustning. Välj ”Vet inte” eller lämna frivilliga talfält tomma om du saknar uppgiften.</p><p className="fine">Ett utkast sparas tillfälligt i den här fliken med 30 minuters giltighet från senaste aktivitet. Kartläggningen görs i din webbläsare. Dina svar stannar i webbläsaren. Laddplanering kräver separat godkänd produktåtkomst i kundportalen.</p><a href="/integritet" className="text-link">Så hanteras uppgifterna</a></aside><form className="wizard-panel wizard-form" onSubmit={submit} aria-busy={busy}><span className="eyebrow">Steg {step+1} av 4</span><h2>{steps[step]}</h2><fieldset disabled={busy}><legend className="sr-only">{steps[step]}</legend>{step===0?<>{select("home","Hur bor du?")}{select("tenure","Din relation till bostaden")}{select("area","Vilket elområde bor du i?")}{select("heating","Hur värms bostaden?")}</>:step===1?<>{numeric("annualKwh","Ungefärlig årsförbrukning",200000,"kWh/år")}{select("tariff","Vilken prisform har ditt elavtal?")}<label>Huvudsäkring<select name="fuseAmps" value={profile.fuseAmps??""} onChange={e=>update("fuseAmps",e.target.value===""?null:Number(e.target.value))}><option value="">Vet inte</option>{[16,20,25,35,50,63,80,100].map(a=><option key={a} value={a}>{a} A</option>)}</select></label><p className="fine">Årsförbrukningen finns normalt på din elhandelsfaktura. Huvudsäkring och effekttariff hittar du hos nätägaren.</p></>:step===2?<>{select("ev","Har du elbil eller laddhybrid?")}{profile.ev!=="no"?select("charger","Hur ser laddmöjligheten ut hemma?"):null}{select("solar","Solceller")}{profile.solar==="yes"?numeric("solarKwp","Installerad solcellseffekt",200,"kWp"):null}{select("battery","Husbatteri")}{profile.battery==="yes"?numeric("batteryKwh","Husbatteriets användbara kapacitet",500,"kWh"):null}{select("homeAssistant","Home Assistant")}</>:<><p>Vad vill du främst få hjälp med? Välj minst ett alternativ.</p><div className="wizard-goals">{Object.entries(options.goals).map(([value,label])=><label key={value}><input type="checkbox" checked={profile.goals.includes(value as EnergyProfile["goals"][number])} onChange={e=>update("goals",e.target.checked?[...profile.goals,value as EnergyProfile["goals"][number]]:profile.goals.filter(g=>g!==value))}/><span>{label}</span></label>)}</div><p>Vi använder dina svar för att förklara lämpliga nästa steg. Du kan gå tillbaka och ändra innan du visar resultatet.</p></>}</fieldset>{error?<p className="form-error" role="alert">{error}</p>:null}<div className="wizard-controls">{step>0?<button className="button" type="button" disabled={busy} onClick={()=>move(step-1)}>Tillbaka</button>:null}<button className="button primary" type="submit" disabled={busy}>{busy?"Tar fram ditt upplägg…":step===3?"Visa mitt energiupplägg":"Fortsätt"}</button></div><button className="wizard-reset" type="button" disabled={busy} onClick={reset}>Rensa mina svar</button></form></div>}
  </section>;
}
