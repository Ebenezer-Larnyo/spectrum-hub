#!/usr/bin/env python3
"""Spectrum Hub crawler: polite, robots.txt-aware collector for public ASD resource pages.
Usage: python crawler.py --sources sources.json --out resources.json --inject index.html"""
import argparse, datetime as dt, json, pathlib, re, time
from collections import deque
from urllib import robotparser
from urllib.parse import urldefrag, urljoin, urlparse
import requests
from bs4 import BeautifulSoup

def _ua():
    """Contact details come from site_config.json so the crawler, About and Privacy pages always agree."""
    try:
        cfg = json.load(open(pathlib.Path(__file__).with_name("site_config.json"), encoding="utf-8"))
        return f"SpectrumHubBot/0.1 (research project; contact: {cfg['contact_email']}; +{cfg['site_url'].rstrip('/')}/about.html)"
    except Exception:
        return "SpectrumHubBot/0.1 (research project; set contact_email and site_url in site_config.json)"


UA = _ua()
CATS = {  # needs, aligned with the themes in Larnyo et al. (2024)
    "signs": ["sign", "symptom", "early", "milestone", "characteristic"],
    "diagnosis": ["diagnos", "screening", "evaluation", "assessment"],
    "care": ["therap", "treatment", "intervention", "speech", "occupational", "medication"],
    "caregivers": ["caregiver", "parent", "famil", "respite", "sibling"],
    "mental": ["anxiety", "depress", "mental health", "sleep", "gastro", "co-occurring"],
    "tech": ["assistive tech", "augmentative", "aac", "speech-generating", "communication device", "communication app", "visual schedule", "visual support", "text-to-speech", "speech-to-text", "wearable", "noise-cancelling", "noise cancelling", " apps ", "app for", "apps for", "ipad", "tablet computer", "assistive software", "telehealth", "telepractice", "virtual reality", "social robot"],
    "advocacy": ["advocacy", "self-advocate", "stigma", "acceptance", "rights", "neurodiversity"],
    "daily": ["routine", "school", "employment", "transition", "sensory", "daily living", "covid"],
    "local": ["find a provider", "find services", "find support", "find a clinic", "directory", "near you", "locator", "state resources", "regional center", "early intervention program", "helpline", "support group", "local chapter", "affiliate", "resource guide", "services in your"],
}
AUD = {
    "adults": ["autistic adult", "adults with autism", "self-advocate", "adulthood"],
    "caregivers": ["parent", "caregiver", "famil"],
    "professionals": ["clinician", "provider", "professional", "educator", "researcher"],
}
_robots = {}
SKIP_PATH = re.compile(r"/(author|authors|tag|tags|donate|donation|give|ways-to-give|team|our-team|staff|careers?|jobs|privacy|terms|cookie|login|cart|election|press-releases?|capitol-connection|newsletter)(/|$)|-author-at-|/page/\d+", re.I)
SKIP_TITLE = re.compile(r"(, author at |^donate\b|^our team\b|^careers?\b|^privacy|^terms\b|\bcapitol connection\b|ways to give|employer match|^contact us\b|^blog\b|recipient of the|^work with us|^celebrating\b|responds to the)", re.I)


def norm(u):
    u, _ = urldefrag(u)
    p = urlparse(u)
    q = "&".join(x for x in p.query.split("&") if x and not x.startswith(("utm_", "fbclid")))
    return p._replace(query=q, path=p.path.rstrip("/") or "/").geturl()


REPORT = {}  # source name -> notes for crawl_report.json


def allowed(url):
    p = urlparse(url)
    base = f"{p.scheme}://{p.netloc}"
    if base not in _robots:
        rp, why = None, "robots.txt unreadable"
        try:
            r = requests.get(base + "/robots.txt", headers={"User-Agent": UA}, timeout=15)
            if r.status_code == 200:
                rp = robotparser.RobotFileParser()
                rp.parse(r.text.splitlines())
                why = "ok"
            elif r.status_code == 404:  # no robots.txt means no restrictions
                rp = robotparser.RobotFileParser()
                rp.parse([])
                why = "no robots.txt (allowed)"
            else:
                why = f"robots.txt returned HTTP {r.status_code}, skipped to be safe"
        except requests.RequestException as e:
            why = f"robots.txt fetch failed ({type(e).__name__}), skipped to be safe"
        _robots[base] = (rp, why)
    rp, why = _robots[base]
    return bool(rp and rp.can_fetch(UA, url))


def extract(html):
    soup = BeautifulSoup(html, "html.parser")
    meta = lambda **k: (soup.find("meta", attrs=k) or {}).get("content", "")
    title = meta(property="og:title") or (soup.title.string if soup.title and soup.title.string else "")
    desc = meta(name="description") or meta(property="og:description")
    for t in soup(["script", "style", "nav", "footer", "header", "form"]):
        t.decompose()
    text = " ".join(x.get_text(" ", strip=True) for x in soup.select("h1,h2,h3,p,li"))[:4000]
    if not desc:
        desc = next((p.get_text(" ", strip=True) for p in soup.find_all("p") if len(p.get_text(strip=True)) >= 80), "")
    return " ".join(title.split()), " ".join(desc.split())[:240], text, soup


FOCUS_RX = {  # which community a page names. Used on page title, URL and description (and on body text only for sources set to focus_match)
    "black": r"\bblack\b|african[- ]american|afro[- ]|\bafrican\b",
    "latino": r"\blatino|\blatina\b|\blatinx\b|\bhispan|\bspanish\b|espa[ñn]ol",
    "asian": r"\basian|\baapi\b|pacific islander|south asian|\bchinese\b|\bvietnamese\b|\bkorean\b|\bfilipino\b|\bhmong\b",
    "indigenous": r"indigenous|native american|american indian|alaska native|first nations|\btribal\b|native hawaiian|aboriginal|torres strait|m[aā]ori",
    "minority": r"racial and ethnic|ethnic minorit|minority communit|people of color|communities of color|\bbipoc\b|health disparit|racial disparit|underserved communit",
}


def page_focus(*texts):
    blob = " ".join(texts).lower()
    return [k for k, rx in FOCUS_RX.items() if re.search(rx, blob)]


FLOORS = {"tech": 2, "local": 2}  # topics that few pages are mainly about get a lower bar


def tags(table, text, title, floor, n, desc=""):
    """Topics for a page. Words in the title or description count triple. Tech and local pages also need two different
    keywords, or one in the title or description, so a stray mention in a press release does not file a page there."""
    low, head = text.lower(), (title + " " + desc).lower()
    out, sc = [], {}
    for k, ws in table.items():
        sc[k] = sum(low.count(w) for w in ws) + 3 * sum(head.count(w) for w in ws)
        if table is CATS and k in FLOORS:
            distinct = sum(1 for w in ws if w in low or w in head)
            if distinct < 2 and not any(w in head for w in ws):
                sc[k] = 0
    return [k for k in sorted(sc, key=sc.get, reverse=True)[:n] if sc[k] >= (FLOORS.get(k, floor) if table is CATS else floor)]


def crawl(src, max_pages, delay):
    seen, out, q = set(), [], deque(src["seeds"])
    started, fetched = time.monotonic(), 0
    max_fetch = src.get("max_fetch", max_pages * 3)  # pages requested, kept or not
    budget = src.get("time_budget", 150)  # seconds per source, so one slow site cannot stall the daily run
    while q and len(out) < max_pages:
        if fetched >= max_fetch or time.monotonic() - started > budget:
            print(f"  stopped early ({fetched} pages fetched, {int(time.monotonic() - started)}s)")
            break
        url = norm(q.popleft())
        if url in seen or not any(url.startswith(a) for a in src["allow"]) or not allowed(url):
            continue
        seen.add(url)
        fetched += 1
        try:
            r = requests.get(url, headers={"User-Agent": UA}, timeout=15)
            time.sleep(delay)
        except requests.RequestException as e:
            print("  skip", url, e)
            continue
        if r.status_code != 200 or "html" not in r.headers.get("content-type", "") or len(r.content) > 2_000_000:
            continue
        title, desc, text, soup = extract(r.text)
        for a in soup.find_all("a", href=True):
            q.append(urljoin(url, a["href"]))
        if not title or (not src.get("trusted_topic") and text.lower().count("autis") < 2):
            continue  # keep the crawl on topic
        if SKIP_PATH.search(urlparse(url).path) or SKIP_TITLE.search(title):
            continue  # not a resource: author archive, donation page, staff list, newsletter
        by_page = page_focus(title, url, desc)
        listed = list(src.get("focus", []))
        if src.get("focus_match"):  # tag only pages whose own text names the community
            head = page_focus(title, url, desc)
            listed = [f for f in listed if f in head or len(re.findall(FOCUS_RX[f], text.lower())) >= 3]
        focus = sorted(set(listed) | set(by_page))
        out.append({
            "title": title, "url": url, "source": src["name"], "tier": src["tier"],
            "audience": sorted(set(src.get("audience", [])) | set(tags(AUD, text, title, 2, 3))) or ["adults", "caregivers"],
            "cats": tags(CATS, text, title, 3, 3, desc) or src.get("cats", []),
            "regions": src.get("regions", ["global"]), "focus": focus,
            "summary": desc or text[:200], "checked": dt.date.today().isoformat(),
        })
        print("  +", title[:70])
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--sources", default="sources.json")
    ap.add_argument("--out", default="resources.json")
    ap.add_argument("--inject", help="HTML file whose <script id=data> block is refreshed")
    ap.add_argument("--delay", type=float, default=1.5, help="seconds between requests")
    ap.add_argument("--max-pages", type=int, help="override per-source page limit")
    a = ap.parse_args()
    items, seen_t = [], set()
    for src in json.load(open(a.sources)):
        print(src["name"])
        found = crawl(src, a.max_pages or src.get("max_pages", 20), a.delay)
        for it in found:
            key = (it["source"], it["title"].lower())
            if key not in seen_t:
                seen_t.add(key)
                items.append(it)
        base = "{0.scheme}://{0.netloc}".format(urlparse(src["seeds"][0]))
        REPORT[src["name"]] = {"pages": len(found), "robots": _robots.get(base, (None, "not checked"))[1]}
        if not found:
            print("  0 pages:", REPORT[src["name"]]["robots"])
    mp = pathlib.Path(__file__).with_name("manual.json")
    if mp.exists():  # hand-listed starter entries for sites that block or cannot be crawled
        have = {i["url"].rstrip("/"): i for i in items}
        for m in json.load(open(mp, encoding="utf-8")):
            hit = have.get(m["url"].rstrip("/"))
            if hit:
                hit["focus"] = sorted(set(hit["focus"]) | set(m.get("focus", [])))
            else:
                items.append({**{"audience": ["adults", "caregivers"], "cats": [], "regions": ["global"], "focus": [], "checked": "seed"}, **m})
    json.dump(items, open(a.out, "w"), indent=1, ensure_ascii=False)
    rep = {"date": dt.date.today().isoformat(), "total": len(items), "sources": REPORT,
           "by_focus": {f: sum(1 for i in items if f in i["focus"]) for f in FOCUS_RX}}
    json.dump(rep, open("crawl_report.json", "w"), indent=1, ensure_ascii=False)
    print(f"{len(items)} resources -> {a.out}")
    if a.inject:
        s = open(a.inject, encoding="utf-8").read()
        blob = json.dumps(items, ensure_ascii=False).replace("</", "<\\/")
        s = re.sub(r'(<script id="data" type="application/json">).*?(</script>)', lambda m: m.group(1) + blob + m.group(2), s, flags=re.S)
        open(a.inject, "w", encoding="utf-8").write(s)
        print("refreshed", a.inject)


if __name__ == "__main__":
    main()
