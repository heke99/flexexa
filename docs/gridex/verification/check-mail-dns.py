import urllib.request as web, json, concurrent.futures, datetime
expected = {
 'resend._domainkey TXT':'p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQD4R2g9YUWMC6/F3CHC0skF1gbV5jJJKkJrNqBamnwzhFPGenA5iBm7vjGlL2Tmo4nrzXqrp4VE7SoWolW2ly7CTiPhsaNGMi9ZHubYtqcJhJ+W8F0b7JN2T0yZJppVtG3VyOE8QDVcZL2vJ+37zDy5gcOxfjgoSxs9hrIFNqxVCQIDAQAB',
 'send MX':'10 feedback-smtp.eu-west-1.amazonses.com',
 'send TXT':'v=spf1 include:amazonses.com ~all',
 'mail CNAME':'send.forge.rmta.net',
 '_dmarc TXT':None,
}
def query(pair):
    resolver,item=pair
    name,kind=item.split()
    url='https://'+resolver+'?name='+name+'.gridex.se&type='+kind
    with web.urlopen(web.Request(url,headers={'Accept':'application/dns-json'}),timeout=12) as res:
        data=json.load(res)
    values=[a['data'].replace('" "', '').strip('"').rstrip('.') for a in data.get('Answer',[]) if a['type']=={'TXT':16,'MX':15,'CNAME':5}[kind]]
    if kind == 'MX':
        return dict(resolver=resolver,item=item,status=data['Status'],count=len(values),
                    records=values,exact=values==[expected[item]],
                    matches=len(values)==1 and values[0].split()[1:]==expected[item].split()[1:])
    return dict(resolver=resolver,item=item,status=data['Status'],count=len(values),matches=values==[expected[item]] if expected[item] else len(values)==1 and values[0].startswith('v=DMARC1'))
with concurrent.futures.ThreadPoolExecutor(4) as pool:
    results=list(pool.map(query,[(r,i) for r in ['dns.google/resolve','cloudflare-dns.com/dns-query'] for i in expected]))
print(json.dumps(dict(time=datetime.datetime.now(datetime.timezone.utc).isoformat(),results=results),indent=2))
if not all(r['matches'] and r['status']==0 for r in results): raise SystemExit(1)
