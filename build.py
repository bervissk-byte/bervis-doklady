"""Zostaví súbory pre Google Apps Script (src/Index.html, src/Hromadne.html) a statickú verziu (docs/ pre GitHub Pages) z priečinka web/."""
import pathlib, re, shutil, sys
root = pathlib.Path(__file__).resolve().parent
web, src, site = root / 'web', root / 'src', root / 'docs'
LOGO_URL = 'https://www.bervis.sk/wp-content/themes/bervis-astra-child/assets/img/logo-full.png'

def gas(html):
    html = re.sub(r'\s*<link rel="(manifest|icon|apple-touch-icon)"[^>]*>', '', html)
    html = html.replace('<link rel="stylesheet" href="style.css">', '<style>\n' + (web / 'style.css').read_text() + '\n</style>')
    for js in re.findall(r'<script src="([\w.-]+\.js)"></script>', html):
        code = (web / js).read_text()
        html = html.replace(f'<script src="{js}"></script>', '<script>\n' + code + '\n</script>')
    html = html.replace('data-app-url=""', 'data-app-url="<?= appUrl ?>"')
    html = html.replace('src="logo-bervis.png"', f'src="{LOGO_URL}"')
    if html.count('<?') != 1:
        sys.exit('V HTML/JS je znak "<?" – Apps Script šablóna by sa pokazila.')
    return html

for name, out in [('index.html', 'Index.html'), ('hromadne.html', 'Hromadne.html')]:
    (src / out).write_text(gas((web / name).read_text()))

if site.exists():
    shutil.rmtree(site)
shutil.copytree(web, site)
print('OK')
