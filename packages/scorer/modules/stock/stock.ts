// PacPort stock scoring module (pac-score/1). Scores the item API's kinds against a fixed answer key:
//   choice        the chosen index equals the key's
//   multi_choice  the chosen indexes equal the key's, in any order
//   numeric       within the key's tolerance (default 0)
//   short         equal to one of the key's answers, ignoring case and surrounding spaces
// Input (canonical JSON): { "answers": [{ "id", "value" }], "items": [{ "id", "kind", ... }] }.
// Data (data.bin, JSON):  { "<item id>": { "answer": <value or list of accepted strings>, "tolerance"?: number } }.
// Output (JSON): { "item_results": [{ "correct", "id" }], "max_score", "score" }.
// No imports: the module reaches nothing outside its own memory. Build: npm run build:stock.

class J {
  kind: i32 = 0; // 0 null, 1 bool, 2 number, 3 string, 4 array, 5 object
  b: bool = false;
  n: f64 = 0;
  s: string = '';
  items: Array<J> = [];
  keys: Array<string> = [];

  get(key: string): J | null {
    for (let i = 0; i < this.keys.length; i++) if (this.keys[i] == key) return this.items[i];
    return null;
  }
}

class Parser {
  s: string;
  i: i32 = 0;
  ok: bool = true;
  constructor(s: string) { this.s = s; }

  ws(): void {
    while (this.i < this.s.length) {
      const c = this.s.charCodeAt(this.i);
      if (c == 32 || c == 9 || c == 10 || c == 13) this.i++; else break;
    }
  }

  value(): J {
    this.ws();
    const v = new J();
    if (this.i >= this.s.length) { this.ok = false; return v; }
    const c = this.s.charCodeAt(this.i);
    if (c == 123) { // {
      v.kind = 5; this.i++; this.ws();
      if (this.s.charCodeAt(this.i) == 125) { this.i++; return v; }
      while (this.ok) {
        this.ws();
        if (this.s.charCodeAt(this.i) != 34) { this.ok = false; break; }
        const k = this.str();
        this.ws();
        if (this.s.charCodeAt(this.i) != 58) { this.ok = false; break; }
        this.i++;
        v.keys.push(k); v.items.push(this.value());
        this.ws();
        const d = this.s.charCodeAt(this.i++);
        if (d == 125) break;
        if (d != 44) this.ok = false;
      }
    } else if (c == 91) { // [
      v.kind = 4; this.i++; this.ws();
      if (this.s.charCodeAt(this.i) == 93) { this.i++; return v; }
      while (this.ok) {
        v.items.push(this.value());
        this.ws();
        const d = this.s.charCodeAt(this.i++);
        if (d == 93) break;
        if (d != 44) this.ok = false;
      }
    } else if (c == 34) {
      v.kind = 3; v.s = this.str();
    } else if (this.s.startsWith('true', this.i)) {
      v.kind = 1; v.b = true; this.i += 4;
    } else if (this.s.startsWith('false', this.i)) {
      v.kind = 1; this.i += 5;
    } else if (this.s.startsWith('null', this.i)) {
      this.i += 4;
    } else {
      const start = this.i;
      while (this.i < this.s.length) {
        const d = this.s.charCodeAt(this.i);
        if ((d >= 48 && d <= 57) || d == 45 || d == 43 || d == 46 || d == 101 || d == 69) this.i++; else break;
      }
      if (this.i == start) { this.ok = false; return v; }
      v.kind = 2; v.n = parseFloat(this.s.substring(start, this.i));
    }
    return v;
  }

  str(): string {
    this.i++; // opening quote
    let out = '';
    let start = this.i;
    while (this.i < this.s.length) {
      const c = this.s.charCodeAt(this.i);
      if (c == 34) { out += this.s.substring(start, this.i); this.i++; return out; }
      if (c == 92) {
        out += this.s.substring(start, this.i);
        const e = this.s.charCodeAt(this.i + 1);
        if (e == 110) out += '\n';
        else if (e == 116) out += '\t';
        else if (e == 114) out += '\r';
        else if (e == 98) out += '\b';
        else if (e == 102) out += '\f';
        else if (e == 117) { out += String.fromCharCode(<i32>parseInt(this.s.substring(this.i + 2, this.i + 6), 16)); this.i += 4; }
        else out += String.fromCharCode(e);
        this.i += 2;
        start = this.i;
      } else this.i++;
    }
    this.ok = false;
    return out;
  }
}

function quote(s: string): string {
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c == 34) out += '\\"';
    else if (c == 92) out += '\\\\';
    else if (c < 32) out += '\\u00' + (c < 16 ? '0' : '') + c.toString(16);
    else out += String.fromCharCode(c);
  }
  return out + '"';
}

function sameNumber(v: J, key: J, tolerance: f64): bool {
  return v.kind == 2 && key.kind == 2 && Math.abs(v.n - key.n) <= tolerance;
}

function sameSet(v: J, key: J): bool {
  if (v.kind != 4 || key.kind != 4 || v.items.length != key.items.length) return false;
  for (let i = 0; i < v.items.length; i++) {
    if (v.items[i].kind != 2) return false;
    let found = false;
    for (let j = 0; j < key.items.length; j++) if (key.items[j].kind == 2 && key.items[j].n == v.items[i].n) { found = true; break; }
    if (!found) return false;
    for (let j = 0; j < i; j++) if (v.items[j].n == v.items[i].n) return false; // repeated choice
  }
  return true;
}

function sameText(v: J, key: J): bool {
  if (v.kind != 3) return false;
  const given = v.s.trim().toLowerCase();
  if (key.kind == 3) return given == key.s.trim().toLowerCase();
  if (key.kind == 4) {
    for (let i = 0; i < key.items.length; i++) if (key.items[i].kind == 3 && given == key.items[i].s.trim().toLowerCase()) return true;
  }
  return false;
}

function correct(kind: string, v: J | null, k: J | null): bool {
  if (v == null || k == null) return false;
  const key = k.get('answer');
  if (key == null) return false;
  const tol = k.get('tolerance');
  if (kind == 'choice') return sameNumber(v, key, 0);
  if (kind == 'multi_choice') return sameSet(v, key);
  if (kind == 'numeric') return sameNumber(v, key, tol != null && tol.kind == 2 ? tol.n : 0);
  if (kind == 'short') return sameText(v, key);
  return false;
}

function failure(): i64 { return 0; }

function output(s: string): i64 {
  const buf = String.UTF8.encode(s);
  return (<i64>changetype<usize>(buf) << 32) | <i64>buf.byteLength;
}

export function alloc(len: i32): usize {
  return heap.alloc(<usize>(len > 0 ? len : 1));
}

export function score(input: usize, inputLen: i32, data: usize, dataLen: i32): i64 {
  const p = new Parser(String.UTF8.decodeUnsafe(input, <usize>inputLen));
  const doc = p.value();
  const d = new Parser(String.UTF8.decodeUnsafe(data, <usize>dataLen));
  const keys = d.value();
  if (!p.ok || !d.ok || doc.kind != 5 || keys.kind != 5) return failure();
  const items = doc.get('items');
  const answers = doc.get('answers');
  if (items == null || items.kind != 4) return failure();
  let points = 0;
  let results = '';
  for (let i = 0; i < items.items.length; i++) {
    const it = items.items[i];
    const idv = it.get('id');
    const kindv = it.get('kind');
    if (idv == null || idv.kind != 3 || kindv == null || kindv.kind != 3) return failure();
    let given: J | null = null;
    if (answers != null && answers.kind == 4) {
      for (let j = 0; j < answers.items.length; j++) {
        const a = answers.items[j];
        const aid = a.get('id');
        if (aid != null && aid.kind == 3 && aid.s == idv.s) { given = a.get('value'); break; }
      }
    }
    const ok = correct(kindv.s, given, keys.get(idv.s));
    if (ok) points++;
    if (i > 0) results += ',';
    results += '{"correct":' + (ok ? 'true' : 'false') + ',"id":' + quote(idv.s) + '}';
  }
  return output('{"item_results":[' + results + '],"max_score":' + items.items.length.toString() + ',"score":' + points.toString() + '}');
}
