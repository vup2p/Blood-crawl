"""Read Wikipedia article text and retain illustrations in document order."""
import json
import os
import sys
from urllib.parse import quote, unquote, urlsplit

import httpx
import wikipediaapi
from bs4 import BeautifulSoup
from markdownify import markdownify

from clean import absolute, prepare, result


def read(payload):
    parsed = urlsplit(payload["url"])
    lang = parsed.hostname.split(".")[0]
    title = unquote(parsed.path[6:]).replace("_", " ").strip()
    agent = os.getenv("WIKIPEDIA_USER_AGENT", "BloodBrowser/1.0 (Wikipedia article reader)")
    wiki = wikipediaapi.Wikipedia(language=lang, user_agent=agent, timeout=5, max_retries=0)
    page = wiki.page(title)
    if not page.exists():
        return {"error": "missing"}
    url = f"https://{lang}.wikipedia.org/wiki/" + quote(page.title.replace(" ", "_"))
    fmt = payload["format"]
    try:
        with httpx.stream("GET", url, headers={"User-Agent": agent}, timeout=8) as response:
            response.raise_for_status()
            body = bytearray()
            for chunk in response.iter_bytes():
                body.extend(chunk)
                if len(body) > 8 * 1024 * 1024:
                    raise ValueError("oversize")
        soup = BeautifulSoup(body.decode(), "lxml")
        root = soup.select_one("#mw-content-text > .mw-parser-output") or soup.select_one("body.mw-parser-output") or soup.select_one("#mw-content-text")
        if not root:
            raise ValueError("no article")
        for tag in root.select(".navbox, .mw-editsection, .metadata, .reference, .reflist, .mw-references-wrap, .noprint, .toc, .mw-indicators, .mw-kartographer-maplink, .flagicon, .mw-file-element[typeof='mw:Extension/math']"):
            tag.decompose()
        images = prepare(root, url)
        if fmt == "markdown":
            for link in root.select("a[href]"):
                link["href"] = absolute(url, link["href"])
            data = markdownify(str(root), heading_style="ATX", keep_inline_images_in=["td", "th"]).strip()
        else:
            data = page.text.strip()
        return result(data, images, fmt)
    except (ValueError, httpx.HTTPError):
        return {"data": page.text.strip(), "images": [], "warning": "Wikipedia HTML unavailable"}


if __name__ == "__main__":
    try:
        print(json.dumps(read(json.load(sys.stdin)), ensure_ascii=False))
    except Exception as exc:
        print(json.dumps({"error": "upstream", "reason": type(exc).__name__}))
