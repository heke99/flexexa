import test from 'node:test';import assert from 'node:assert/strict';
import {partnerCatalog,partnerCode} from '../src/domains/partner-offers/catalog.ts';
test('partner advertising describes conditional price and closed purchase without sharing customer data',()=>{
 const c=partnerCatalog('gridex');assert.ok(c);assert.equal(c.customer_data_shared,false);assert.equal(c.integration_status,'public_handoff_only');
 assert.deepEqual(c.offers.map(({id,name})=>[id,name]),[['flexexa','Gridex Laddabonnemang'],['flexexa-gridex','Gridex El + Laddning']]);
 assert.deepEqual(c.offers.map(o=>o.amount_minor),[166000,157000]);assert.ok(c.offers.every(o=>o.purchase_available===false&&o.vat_included===true));
 assert.match(c.offers[1].price_condition,/bekräftad rabattgrundande elleverans/);assert.match(c.offers[1].price_condition,/faktureras separat/);
 for(const offer of c.offers){const u=new URL(offer.url);assert.equal(u.origin,'https://ladda.flexexa.com');assert.deepEqual([...u.searchParams.keys()],['partner']);assert.equal(u.searchParams.get('partner'),'gridex');}
});
test('unknown or injected partners cannot mint redirect URLs or claim eligibility',()=>{
 for(const value of ['unknown','https://evil.test','../gridex','Gridex','gridex?discount=100',null]){assert.equal(partnerCode(value),null);assert.equal(partnerCatalog(value),null);}
});

// Exercise the actual public contract, including JSON parsing and local refs.
// This catches malformed documentation and fields added to the live catalogue
// without a consumable schema for partner apps.
import {readFile} from 'node:fs/promises';
test('published OpenAPI parses and describes the current catalogue and immutable v6 terms',async()=>{
 const doc=JSON.parse(await readFile(new URL('../public/openapi/partner-offers-v1.json',import.meta.url),'utf8'));
 assert.equal(doc.openapi,'3.1.0');assert.equal(doc.servers[0].url,'https://www.flexexa.com');assert.deepEqual(doc.security,[]);
 const response=doc.paths['/api/v1/partners/{partner}/offers'].get.responses['200'];
 const ref=response.content['application/json'].schema.$ref;
 assert.equal(ref,'#/components/schemas/PartnerCatalogue');
 const schema=doc.components.schemas.PartnerCatalogue,catalog=partnerCatalog('gridex');
 const assertShape=(value,contract)=>{
  for(const key of contract.required)assert.ok(Object.hasOwn(value,key),'missing required '+key);
  for(const [key,valueType] of Object.entries(value)){
   const field=contract.properties[key];assert.ok(field,'undocumented '+key);
   if(field.type==='array')assert.ok(Array.isArray(valueType));
   else if(field.type==='integer')assert.ok(Number.isInteger(valueType));
   else assert.equal(typeof valueType,field.type);
   if(Object.hasOwn(field,'const'))assert.equal(valueType,field.const);
   if(field.enum)assert.ok(field.enum.includes(valueType));
   if(field.format==='uri')assert.equal(new URL(valueType).protocol,'https:');
  }
 };
 assertShape(catalog,schema);
 assert.equal(schema.properties.offers.items.$ref,'#/components/schemas/Offer');
 for(const offer of catalog.offers){
  assertShape(offer,doc.components.schemas.Offer);
  assert.equal(offer.renewal_binding_months,2);assert.equal(offer.renewal_months,2);
  assert.equal(new URL(offer.terms_url).pathname,'/terms/'+offer.terms_version+'.pdf');
 }
});

import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {partnerLinks} from '../src/domains/partner-offers/catalog.ts';
import {customerPortalOrderUrl} from '../src/lib/customer-portal-entry.ts';
import {approvedPublication,readPublicOffers,validatePublicOfferRelease} from '../src/domains/partner-offers/publication.ts';
import release from '../src/domains/partner-offers/releases/flexexa-partner-offers-2026-12-11-v3.json' with {type:'json'};

test('public offers require an approved, current Commerce release and retain approved purchase closure',()=>{
 const before=new Date('2026-12-10T22:59:59Z'),effective=new Date('2026-12-10T23:00:00Z');
 assert.equal(readPublicOffers(before),null);
 assert.equal(partnerCatalog('gridex',before),null);
 assert.equal(readPublicOffers(effective).initialMinimumMinor,332000);
 assert.equal(readPublicOffers(effective).gridexAmountMinor,157000);
 assert.equal(readPublicOffers(effective).purchaseAvailable,false);
 assert.equal(readPublicOffers(effective).termsUrl,'https://ladda.gridex.se/terms/privat-2026-12-11-v6.pdf');
 assert.equal(validatePublicOfferRelease({...release,standardAmountMinor:166001},approvedPublication,effective),null);
 const matchingPointer=value=>({version:value.version,sha256:createHash('sha256').update(JSON.stringify(value)).digest('hex')});
 for(const changes of [
  {standardAmountMinor:-1},{gridexDiscountMinor:166000},{gridexDiscountMinor:0},{vatIncluded:false},{currency:'EUR'},
  {purchaseAvailable:true},{termsVersion:'../../other'},{effectiveFrom:'2026-02-31'},{availabilityReason:''},
  {gridexDiscountCondition:'always'},{initialBindingMonths:0},{commerceRevision:'latest'},{interval:'year'},
 ]){
  const value={...release,...changes};
  assert.equal(validatePublicOfferRelease(value,matchingPointer(value),effective),null,JSON.stringify(changes));
 }
 assert.equal(validatePublicOfferRelease(release,{...approvedPublication,version:'different-release'},effective),null);
 assert.equal(validatePublicOfferRelease(release,approvedPublication,new Date(NaN)),null);
});

test('validated partner links retain their origin, path and only the known query value',()=>{
 assert.deepEqual(partnerLinks('gridex'),{
  landing:'https://flexexa.com/partner/gridex',
  energyWizard:'https://flexexa.com/energy-wizard?partner=gridex',
  orders:'https://ladda.flexexa.com/bestallningar?partner=gridex',
  standalone:'https://ladda.flexexa.com/elbilsabonnemang/flexexa/orderoversikt?partner=gridex',
  gridex:'https://ladda.flexexa.com/elbilsabonnemang/flexexa-gridex?partner=gridex',
 });
 for(const invalid of ['gridex%26source=other','gridex#stripe','GRIDEX','https://evil.test','gridex/../other']){
  assert.equal(partnerLinks(invalid),null);
 }
});

test('public destination switches are independent and preserve accepted contracts', (t) => {
  const campaign = 'FLEXEXA_GRIDEX_PARTNER_REDIRECT';
  const guide = 'FLEXEXA_GRIDEX_ENERGY_GUIDE_REDIRECT';
  const portal = 'GRIDEX_PUBLIC_CHARGING_PORTAL_ORIGIN';
  for (const key of [campaign, guide, portal]) {
    const original = process.env[key];
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
    delete process.env[key];
  }
  const baseline = partnerLinks('gridex');
  const published = partnerCatalog('gridex');
  process.env[campaign] = 'true';
  const landing = 'https://gridex.se/partner/gridex';
  assert.deepEqual(partnerLinks('gridex'), { ...baseline, landing });
  delete process.env[campaign];
  process.env[guide] = 'true';
  const energyWizard = 'https://gridex.se/energiguide?partner=gridex';
  assert.deepEqual(partnerLinks('gridex'), { ...baseline, energyWizard });
  delete process.env[guide];
  for (const value of ['https://ladda.gridex.se.invalid', 'http://ladda.gridex.se', 'https://user@ladda.gridex.se', 'https://ladda.gridex.se/?test=1']) {
    process.env[portal] = value;
    assert.deepEqual(partnerLinks('gridex'), baseline);
  }
  process.env[portal] = 'https://ladda.gridex.se/';
  const portalLinks = {
    ...baseline,
    standalone: 'https://ladda.gridex.se/elbilsabonnemang/laddabonnemang/orderoversikt?partner=gridex',
    gridex: 'https://ladda.gridex.se/elbilsabonnemang/el-och-laddning?partner=gridex',
    orders: 'https://ladda.gridex.se/bestallningar?partner=gridex',
  };
  assert.deepEqual(partnerLinks('gridex'), portalLinks);
  process.env[campaign] = process.env[guide] = 'true';
  assert.deepEqual(partnerCatalog('gridex'), {
    ...published,
    landing_url: landing,
    energy_wizard_url: energyWizard,
    offers: published.offers.map((offer, index) => ({ ...offer, url: index === 0 ? portalLinks.standalone : portalLinks.gridex })),
  });
  assert.ok(published.offers.every(offer => offer.terms_url === 'https://ladda.gridex.se/terms/privat-2026-12-11-v6.pdf'));
  const orderId = 'c0e9875b-153e-4058-810f-15e14d7c9c09';
  assert.equal(customerPortalOrderUrl(orderId), `https://ladda.flexexa.com/bestallningar?order=${orderId}`);
});

test('approved publication agrees with pinned Commerce terms and policy', {skip:!process.env.COMMERCE_OFFER_SOURCE_DIR},()=>{
 const source=process.env.COMMERCE_OFFER_SOURCE_DIR;
 const read=path=>execFileSync('git',['-C',source,'show',release.commerceRevision+':'+path],{encoding:'utf8'});
 const terms=read('docs/web/private-terms-2026-12-11-v6-sv.md');
 const policy=JSON.parse(read('docs/web/private-contract-policy-v6.json'));
 assert.equal(release.termsVersion,policy.version);
 assert.equal(release.termsOrigin,'https://ladda.gridex.se');
 assert.equal(createHash('sha256').update(execFileSync('git',['-C',source,'show',release.commerceRevision+':web/public'+policy.terms_document.path])).digest('hex'),policy.terms_document.sha256);
 assert.equal(release.initialBindingMonths,policy.initial_binding_months);
 assert.equal(release.renewalBindingMonths,policy.renewal_months);
 assert.equal(release.noticeMonths,policy.notice_months);
 assert.equal(release.purchaseAvailable,policy.purchase_enabled);
 assert.equal(release.calendarTimezone,policy.energy_surcharge.time_zone);
 const prices=/Ordinarie månadspris är ([\d ]+) kr inklusive moms\. Rabatt .* är ([\d ]+) kr per månad, vilket ger ([\d ]+) kr inklusive moms\./.exec(terms);
 assert.ok(prices);
 const amounts=prices.slice(1).map(value=>Number(value.replaceAll(' ',''))*100);
 assert.deepEqual(amounts,[release.standardAmountMinor,release.gridexDiscountMinor,release.standardAmountMinor-release.gridexDiscountMinor]);
 assert.match(terms,/Rabatten gäller endast medan sådan elleverans är aktiv/);
});
