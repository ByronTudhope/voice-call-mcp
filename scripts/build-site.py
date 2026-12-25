"""Build a static Pages artifact for the repository and branch selected for deployment."""
import argparse
import html
from html.parser import HTMLParser
from pathlib import Path
import re
import shutil

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ('styles.css', 'handset.webp')


class Links(HTMLParser):
    def __init__(self):
        super().__init__()
        self.ids = set()
        self.hrefs = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if 'id' in attrs:
            if attrs['id'] in self.ids:
                raise ValueError(f"Duplicate id: {attrs['id']}")
            self.ids.add(attrs['id'])
        if tag == 'use' and not attrs.get('href', '').startswith('#'):
            raise ValueError('Diagram icons must reference local SVG symbols')
        if tag in ('a', 'link', 'use'):
            self.hrefs.append(attrs['href'])
        if tag == 'img' and attrs.get('src') not in ASSETS:
            raise ValueError(f"Image missing from Pages assets: {attrs.get('src')}")


def build(repository, ref):
    # Both values also appear in a copyable shell command. Reject shell metacharacters.
    if not re.fullmatch(r'[\w.-]+/[\w.-]+', repository, re.ASCII):
        raise ValueError('Expected owner/repository')
    if not re.fullmatch(r'[\w.][\w./-]*', ref, re.ASCII) or '..' in ref:
        raise ValueError('Use a simple branch name for Pages')
    base = f'https://github.com/{repository}'
    page = (ROOT / 'site/index.html').read_text(encoding='utf-8')
    links = Links()
    links.feed(page)
    for href in set(links.hrefs):
        if href.startswith('#') and href[1:] in links.ids:
            continue
        if href in ASSETS or href.startswith('https://'):
            continue
        if not href.startswith('../'):
            raise ValueError(f'Unexpected or broken link: {href}')
        path, _, anchor = href[3:].partition('#')
        target = ROOT / path
        if not target.exists() or not target.resolve().is_relative_to(ROOT):
            raise ValueError(f'Missing repository target: {href}')
        if anchor:
            headings = re.findall(r'^#{1,6} (.+)$', target.read_text(encoding='utf-8'), re.M)
            if anchor not in {re.sub(r'[^\w -]', '', h.lower()).replace(' ', '-') for h in headings}:
                raise ValueError(f'Missing heading: {href}')
        kind = 'tree' if target.is_dir() else 'blob'
        # The release branch can differ from the repository's default branch.
        url = f'{base}/{kind}/{ref}/{href[3:]}' if path else f'{base}/tree/{ref}'
        page = page.replace(f'href="{href}"', f'href="{html.escape(url)}"')
    clone = f'git clone --branch {ref} {base}.git'
    page = page.replace('git clone "$REPO_URL"', clone)
    directory = repository.split('/', 1)[1]
    page = page.replace('$REPO_DIR', directory)
    if clone not in page or f'cd "{directory}"' not in page or 'href="../' in page or '$REPO_' in page:
        raise ValueError('Incomplete Pages template')
    return page


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('repository')
    parser.add_argument('branch')
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    page = build(args.repository, args.branch)
    # Require a fresh directory so unrelated files cannot enter the Pages artifact.
    args.output.mkdir(parents=True)
    (args.output / 'index.html').write_text(page, encoding='utf-8')
    for asset in ASSETS:
        shutil.copyfile(ROOT / 'site' / asset, args.output / asset)
