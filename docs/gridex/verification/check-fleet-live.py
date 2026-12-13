"""Verify the public fleet cutover without following legacy redirects."""
import datetime, json, xml.etree.ElementTree as ET

from urllib.request import HTTPRedirectHandler, build_opener, Request
from urllib.error import HTTPError

class FixedDestination(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

def read(path, method='GET', host='www.flexexa.com'):
    try:
        response = build_opener(FixedDestination()).open(Request('https://'+host+path, method=method), timeout=15)
    except HTTPError as error:
        response = error
    with response:
        return response.status, response.headers, response.read(2000000)

target = 'https://gridex.se/foretag/flottladdning#main-content'
checks = {}
for method in ('GET', 'HEAD'):
    status, headers, _ = read('/energi', method)
    checks[method] = [status, headers.get('Location'), headers.get('Cache-Control'),
                      headers.get('Referrer-Policy'), 'Set-Cookie' in headers]
for path in ('/energi?visa=webb', '/'):
    checks[path] = read(path)[0]
status, _, xml = read('/sitemap.xml')
urls = [e.text for e in ET.fromstring(xml).findall('{*}url/{*}loc')]
checks['sitemap'] = [status, len(urls), any(u.rstrip('/').endswith('/energi') for u in urls)]
status, _, html = read('/foretag/flottladdning', host='gridex.se')
checks['destination'] = [status, b'id="main-content"' in html]
print(json.dumps(dict(time=datetime.datetime.now(datetime.timezone.utc).isoformat(), checks=checks), indent=2))
for method in ('GET', 'HEAD'):
    code, location, cache, policy, cookie = checks[method]
    assert (code, location, policy, cookie) == (307, target, 'no-referrer', False) and 'no-store' in (cache or '')
assert checks['/energi?visa=webb'] == checks['/'] == 200
assert checks['sitemap'] == [200, 10, False]
assert checks['destination'] == [200, True]
