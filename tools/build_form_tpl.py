# Embeds the client's Excel form (header + styles only) into api.js between markers.
import re, json, zipfile, sys
src = sys.argv[1] if len(sys.argv) > 1 else '/tmp/cf/form.xlsx'
z = zipfile.ZipFile(src)
files = {}
for n in z.namelist():
    if n.endswith('/'): continue
    files[n] = z.read(n).decode('utf-8')
s = files['xl/worksheets/sheet1.xml']
head = s[:s.index('</row>') + 6]
head = re.sub(r'<dimension ref="[^"]*"/>', '<dimension ref="A1:F__N__"/>', head)
head = re.sub(r'<selection[^>]*/>', '<selection activeCell="A1" sqref="A1"/>', head)
files['xl/worksheets/sheet1.xml'] = head   # tail appended at export time
js = '/*FORM_TPL_BEGIN*/const CLIENT_FORM_TPL=' + json.dumps(files, ensure_ascii=False) + ';/*FORM_TPL_END*/'
a = open('api.js', encoding='utf-8').read()
if 'FORM_TPL_BEGIN' in a:
    a = re.sub(r'/\*FORM_TPL_BEGIN\*/.*?/\*FORM_TPL_END\*/', lambda m: js, a, flags=re.S)
else:
    a = a.replace('  const EXPORT_COLS =', '  ' + js + '\n  const EXPORT_COLS =', 1)
open('api.js', 'w', encoding='utf-8').write(a)
print('ok', len(js))
