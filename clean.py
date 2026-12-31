"""Extract main content and image links from rendered HTML."""
import json
import re
import sys
from urllib.parse import urljoin, urlsplit

from bs4 import BeautifulSoup
from trafilatura import extract

NOISE = "nav, footer, aside, script, style, noscript, [hidden], [role=navigation], .advertisement, .comments, #comments, .share-buttons, .related-posts, .avatar, .logo"


def absolute(base, value):
    try:
        url = urljoin(base, value.strip())
        parts = urlsplit(url)
        if parts.scheme in ("http", "https") and parts.hostname and not parts.username and not parts.password:
            return url.replace(" ", "%20").replace("(", "%28").replace(")", "%29")
    except ValueError:
        pass
    return ""


def image_source(img, base):
    picture = img.find_parent("picture")
    sources = picture.find_all("source") if picture else []
    for tag in [img, *sources]:
        candidates = []
        for item in (tag.get("data-srcset") or tag.get("srcset") or "").split(","):
            match = re.fullmatch(r"(\S+)\s+([0-9.]+)[wx]", item.strip())
            if match and re.fullmatch(r"\d+(?:\.\d+)?", match[2]):
                url = absolute(base, match[1])
                if url:
                    candidates.append((float(match[2]), url))
        if candidates:
            return max(candidates)[1]
    for key in ("data-src", "data-original", "data-lazy-src", "data-url", "src"):
        if img.get(key) and (url := absolute(base, img[key])):
            return url
    return ""


def prepare(root, base):
    for tag in root.select(NOISE):
        tag.decompose()
    images = {}
    for img in root.select("img"):
        src = image_source(img, base)
        small = any(re.fullmatch(r"\d{1,2}", img.get(k, "")) and 0 < int(img[k]) <= 24 for k in ("width", "height"))
        if not src or small or re.search(r"\b(logo|avatar|emoji|icon|tracking|spacer)\b", " ".join(img.get("class", [])), re.I):
            img.decompose()
            continue
        alt = " ".join(img.get("alt", "").split()).replace("]", "").replace("[", "")
        img.attrs = {"src": src, "alt": alt}
        images.setdefault(src, alt)
    return images


def result(data, images, fmt):
    if data and fmt == "markdown":
        missing = [f"![{alt}]({src})" for src, alt in images.items() if src not in data]
        data = "\n\n".join([data, *missing])
    return {"data": data, "images": list(images)}


def article(html, url, fmt):
    soup = BeautifulSoup(html, "lxml")
    base = soup.find("base", href=True)
    base = (absolute(url, base["href"]) if base else "") or url
    articles = soup.find_all("article", limit=2)
    root = soup.select_one('[itemprop="articleBody"]') or (articles[0] if len(articles) == 1 else None) or soup.find("main") or soup
    images = prepare(root, base)
    markdown = fmt == "markdown"
    document = str(soup) if root is soup else f"<html><body><main>{root}</main></body></html>"
    data = extract(
        document, url=base, output_format="markdown" if markdown else "txt",
        include_comments=False, include_links=markdown, include_images=markdown,
        include_tables=True, include_formatting=markdown, favor_precision=True,
    )
    data = (data or "").strip()
    if root is soup:
        # Without a semantic container only trust images retained by extraction.
        if not markdown:
            retained = extract(str(root), url=base, output_format="markdown", include_images=True,
                               include_comments=False, favor_precision=True) or ""
        else:
            retained = data
        images = {src: alt for src, alt in images.items() if src in retained}
    return result(data, images, fmt)


def clean(html, url, fmt):
    return article(html, url, fmt)["data"]


if __name__ == "__main__":
    payload = json.load(sys.stdin)
    print(json.dumps(article(payload["html"], payload["url"], payload["format"]), ensure_ascii=False))
