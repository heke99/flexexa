#!/usr/bin/env python3
"""Verify the staged release of the public, closed Gridex charging catalogue."""

import argparse
import hashlib
import json
import re
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, build_opener


CATALOGUE_PATH = "/api/v1/partners/gridex/offers"
UPSTREAM = "https://www.flexexa.com" + CATALOGUE_PATH
GRIDEX = "https://gridex.se" + CATALOGUE_PATH
TERMS_VERSION = "privat-2026-12-11-v6"
TERMS_URL = f"https://ladda.gridex.se/terms/{TERMS_VERSION}.pdf"
TERMS_SHA256 = "36081b67a859e95a848806ec276a6d15111da32e103278b8b46ca0c02981106d"
OFFER_LINKS = (
    "https://ladda.gridex.se/elbilsabonnemang/laddabonnemang/orderoversikt?partner=gridex",
    "https://ladda.gridex.se/elbilsabonnemang/el-och-laddning?partner=gridex",
)


class FixedDestination(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def read(url):
    try:
        response = build_opener(FixedDestination()).open(url, timeout=12)
    except HTTPError as error:
        response = error
    with response:
        return response.status, response.headers, response.read(2_000_000)


def check_offers(status, body, *, gridex):
    assert status == 200, f"expected a published catalogue, got HTTP {status}"
    catalogue = json.loads(body)
    assert catalogue["partner_code"] == "gridex"
    offers = catalogue["offers"]
    expected_ids = ["laddabonnemang", "el-och-laddning"] if gridex else ["flexexa", "flexexa-gridex"]
    assert [offer["id"] for offer in offers] == expected_ids
    assert [offer["amount_minor"] for offer in offers] == [166000, 157000]
    assert all(offer["currency"] == "SEK" and offer["vat_included"] is True for offer in offers)
    assert all(offer["purchase_available"] is False for offer in offers)
    assert all(offer["terms_version"] == TERMS_VERSION and offer["terms_url"] == TERMS_URL for offer in offers)
    if gridex:
        assert b"flexexa" not in body.lower()
        assert [offer["url"] for offer in offers] == list(OFFER_LINKS)


def verify(phase):
    urls = [UPSTREAM, GRIDEX, TERMS_URL, *OFFER_LINKS, "https://gridex.se/laddning"]
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = dict(zip(urls, pool.map(read, urls)))

    pdf_status, pdf_headers, pdf_body = results[TERMS_URL]
    assert pdf_status == 200 and pdf_headers.get_content_type() == "application/pdf"
    assert hashlib.sha256(pdf_body).hexdigest() == TERMS_SHA256
    for url in OFFER_LINKS:
        status, headers, _ = results[url]
        assert status == 307 and headers.get("Location") == "https://gridex.se/laddning#erbjudanden"
        assert headers.get("Referrer-Policy") == "no-referrer" and "no-store" in headers.get("Cache-Control", "")
    page_status, _, page = results["https://gridex.se/laddning"]
    assert page_status == 200 and re.search(rb"id=[\"']erbjudanden[\"']", page)

    source_status, _, source_body = results[UPSTREAM]
    if phase != "baseline":
        check_offers(source_status, source_body, gridex=False)

    status, headers, body = results[GRIDEX]
    if phase == "live":
        check_offers(status, body, gridex=True)
        assert headers.get("Access-Control-Allow-Origin") == "*"
        assert all(label not in page.decode("utf-8") for label in (
            "Logga in i laddportalen", "Fortsätt en befintlig beställning", "Till laddportalen",
        ))
    else:
        assert status == 503 and "no-store" in headers.get("Cache-Control", "")

    return {
        "checkedAt": datetime.now(timezone.utc).isoformat(),
        "phase": phase,
        "sourceStatus": source_status,
        "sourceTermsVersions": sorted({offer["terms_version"] for offer in json.loads(source_body)["offers"]})
        if source_status == 200 else [],
        "gridexStatus": status,
        "termsSha256": TERMS_SHA256,
        "offerRedirectStatuses": [results[url][0] for url in OFFER_LINKS],
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("phase", choices=("baseline", "source", "live"))
    try:
        print(json.dumps(verify(parser.parse_args().phase), indent=2))
    except AssertionError as error:
        sys.exit(f"Catalogue verification failed: {error or 'unexpected public response'}")
