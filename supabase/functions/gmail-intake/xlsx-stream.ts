// Memory-light streaming .xlsx reader for Edge Functions (256 MB limit).
// Reads the first worksheet row by row: the sheet XML is inflated in chunks and never held in memory
// as a whole. Only the zip central directory, the shared strings and the date-style table are kept.
// Dates are returned as "yyyy-MM-ddTHH:mm:ss" (same shape the browser importer produces).
// deno-lint-ignore-file no-explicit-any

const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] * 16777216)) >>> 0;

interface ZEntry { name: string; method: number; csize: number; off: number }

function readZip(b: Uint8Array): Map<string, ZEntry> {
  let e = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) {
    if (u32(b, i) === 0x06054b50) { e = i; break; }
  }
  if (e < 0) throw new Error("Not a valid .xlsx file (zip directory not found).");
  const total = u16(b, e + 10);
  let off = u32(b, e + 16);
  const td = new TextDecoder();
  const map = new Map<string, ZEntry>();
  for (let i = 0; i < total; i++) {
    if (u32(b, off) !== 0x02014b50) break;
    const method = u16(b, off + 10), csize = u32(b, off + 20);
    const nlen = u16(b, off + 28), elen = u16(b, off + 30), clen = u16(b, off + 32), lho = u32(b, off + 42);
    const name = td.decode(b.subarray(off + 46, off + 46 + nlen));
    map.set(name, { name, method, csize, off: lho });
    off += 46 + nlen + elen + clen;
  }
  return map;
}

function entryStream(b: Uint8Array, z: ZEntry): ReadableStream<Uint8Array> {
  const nlen = u16(b, z.off + 26), elen = u16(b, z.off + 28);
  const start = z.off + 30 + nlen + elen;
  const data = b.subarray(start, start + z.csize);
  const src = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(data); c.close(); } });
  if (z.method === 0) return src;
  if (z.method !== 8) throw new Error("Unsupported zip compression method " + z.method);
  return src.pipeThrough(new DecompressionStream("deflate-raw") as any) as ReadableStream<Uint8Array>;
}

async function* textChunks(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = stream.getReader();
  const dec = new TextDecoder("utf-8");
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const s = dec.decode(value, { stream: true });
    if (s) yield s;
  }
  const t = dec.decode();
  if (t) yield t;
}

async function readAll(b: Uint8Array, z: ZEntry | undefined): Promise<string> {
  if (!z) return "";
  let s = "";
  for await (const c of textChunks(entryStream(b, z))) s += c;
  return s;
}

const ENT: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
const unesc = (s: string) =>
  s.indexOf("&") < 0 ? s : s.replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/g, (_m, g: string) =>
    g[0] === "#" ? String.fromCodePoint(g[1] === "x" || g[1] === "X" ? parseInt(g.slice(2), 16) : parseInt(g.slice(1), 10)) : ENT[g]);

/** Yields the full XML text of every <tag ...>...</tag> (or <tag .../>) element, streaming. */
async function* elements(chunks: AsyncIterable<string>, tag: string): AsyncGenerator<string> {
  const open = "<" + tag, close = "</" + tag + ">";
  let buf = "";
  for await (const c of chunks) {
    buf += c;
    let pos = 0, partial = -1;
    for (;;) {
      let s = buf.indexOf(open, pos);
      while (s >= 0 && !" >/\t\r\n".includes(buf[s + open.length] ?? "!")) {
        if (s + open.length >= buf.length) break; // need more data to decide
        s = buf.indexOf(open, s + 1);
      }
      if (s < 0) break;
      if (s + open.length >= buf.length) { partial = s; break; }
      const gt = buf.indexOf(">", s);
      if (gt < 0) { partial = s; break; }
      if (buf[gt - 1] === "/") { yield buf.slice(s, gt + 1); pos = gt + 1; continue; }
      const e = buf.indexOf(close, gt);
      if (e < 0) { partial = s; break; }
      yield buf.slice(s, e + close.length);
      pos = e + close.length;
    }
    if (partial >= 0) buf = buf.slice(partial);
    else {
      const lt = buf.lastIndexOf("<");
      buf = lt >= pos ? buf.slice(lt) : "";
    }
  }
}

async function readSharedStrings(b: Uint8Array, z: ZEntry | undefined): Promise<string[]> {
  const out: string[] = [];
  if (!z) return out;
  for await (const si of elements(textChunks(entryStream(b, z)), "si")) {
    const clean = si.replace(/<rPh[\s\S]*?<\/rPh>/g, "");
    let t = "";
    const re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(clean))) t += m[1];
    out.push(unesc(t));
  }
  return out;
}

const attrRe = new Map<string, RegExp>();
function attr(s: string, name: string): string | null {
  let re = attrRe.get(name);
  if (!re) { re = new RegExp("\\b" + name + '="([^"]*)"'); attrRe.set(name, re); }
  const m = re.exec(s);
  return m ? m[1] : null;
}

function isDateFormat(id: number, code: string | undefined): boolean {
  if ((id >= 14 && id <= 22) || (id >= 27 && id <= 36) || (id >= 45 && id <= 47) || (id >= 50 && id <= 58)) return true;
  if (!code) return false;
  const c = code.replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "").replace(/\\./g, "").replace(/_./g, "");
  return /[dmyhs]/i.test(c) && !/^general$/i.test(c);
}

function readDateStyles(styles: string): Set<number> {
  const custom = new Map<number, string>();
  for (const m of styles.matchAll(/<numFmt\b([^>]*)\/?>/g)) {
    const id = attr(m[1], "numFmtId"), code = attr(m[1], "formatCode");
    if (id != null && code != null) custom.set(parseInt(id), unesc(code));
  }
  const dates = new Set<number>();
  const block = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles);
  if (block) {
    let i = 0;
    for (const m of block[1].matchAll(/<xf\b([^>]*)>/g)) {
      const id = parseInt(attr(m[1], "numFmtId") || "0");
      if (isDateFormat(id, custom.get(id))) dates.add(i);
      i++;
    }
  }
  return dates;
}

const colIndex = (letters: string) => {
  let n = 0;
  for (let i = 0; i < letters.length; i++) n = n * 26 + (letters.charCodeAt(i) - 64);
  return n - 1;
};

function serialToIso(v: number, epoch: number): string {
  const d = new Date(Math.round((v - epoch) * 86400000));
  return isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 19);
}

/** Streams the rows (arrays of strings, blank rows included) of the first worksheet. */
export async function* xlsxRows(bytes: Uint8Array, skipFrom = 0, skipTo = 0): AsyncGenerator<string[]> {
  const zip = readZip(bytes);
  const workbook = await readAll(bytes, zip.get("xl/workbook.xml"));
  const epoch = /<workbookPr\b[^>]*date1904="(1|true)"/.test(workbook) ? 24107 : 25569;

  // first sheet path via workbook rels
  let sheetPath = "";
  const first = /<sheet\b([^>]*)>/.exec(workbook);
  const rid = first ? attr(first[1], "r:id") : null;
  if (rid) {
    const rels = await readAll(bytes, zip.get("xl/_rels/workbook.xml.rels"));
    for (const m of rels.matchAll(/<Relationship\b([^>]*)>/g)) {
      if (attr(m[1], "Id") === rid) {
        const t = attr(m[1], "Target") || "";
        sheetPath = t.startsWith("/") ? t.slice(1) : "xl/" + t.replace(/^\.\//, "");
        break;
      }
    }
  }
  if (!sheetPath || !zip.has(sheetPath)) {
    sheetPath = [...zip.keys()].filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k)).sort((a, b) =>
      parseInt(a.replace(/\D/g, "")) - parseInt(b.replace(/\D/g, "")))[0] || "";
  }
  const sheet = zip.get(sheetPath);
  if (!sheet) throw new Error("Worksheet not found in .xlsx file.");

  const shared = await readSharedStrings(bytes, zip.get("xl/sharedStrings.xml"));
  const dateStyles = readDateStyles(await readAll(bytes, zip.get("xl/styles.xml")));

  let lastRow = 0;
  for await (const rowXml of elements(textChunks(entryStream(bytes, sheet)), "row")) {
    const rn = /^<row\b[^>]*?\br="(\d+)"/.exec(rowXml);
    const rowNum = rn ? parseInt(rn[1]) : lastRow + 1;
    while (lastRow + 1 < rowNum) { yield []; lastRow++; }
    lastRow = rowNum;
    // rows in [skipFrom, skipTo] are already imported: keep numbering, skip the (expensive) cell parsing
    if (skipTo > 0 && rowNum >= skipFrom && rowNum <= skipTo) { yield []; continue; }

    const cells: string[] = [];
    let width = 0, nextCol = 0;
    for (const m of rowXml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const a = m[1], body = m[2] || "";
      const ref = /\br="([A-Z]+)\d+"/.exec(a);
      const col = ref ? colIndex(ref[1]) : nextCol;
      nextCol = col + 1;
      if (!body) continue;
      const t = attr(a, "t") || "n";
      let val = "";
      if (t === "inlineStr") {
        let s = "";
        for (const tm of body.replace(/<rPh[\s\S]*?<\/rPh>/g, "").matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) s += tm[1];
        val = unesc(s);
      } else {
        const vm = /<v>([\s\S]*?)<\/v>/.exec(body);
        if (!vm) continue;
        const raw = vm[1];
        if (t === "s") val = shared[parseInt(raw)] ?? "";
        else if (t === "str") val = unesc(raw);
        else if (t === "b") val = raw === "1" ? "true" : "false";
        else if (t === "e") val = "";
        else if (t === "d") val = raw;
        else {
          const n = Number(raw);
          if (!isFinite(n)) val = raw;
          else {
            const s = attr(a, "s");
            val = s != null && dateStyles.has(parseInt(s)) ? serialToIso(n, epoch) : String(n);
          }
        }
      }
      cells[col] = val;
      if (col + 1 > width) width = col + 1;
    }
    const row = new Array<string>(width);
    for (let i = 0; i < width; i++) row[i] = cells[i] ?? "";
    yield row;
  }
}
