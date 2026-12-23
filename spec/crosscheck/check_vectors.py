"""Independent cross-check of the PAC v1 test vectors, using PyNaCl (libsodium) and the Python
standard library only. It shares no code with PacPort. Run: python check_vectors.py [vectors-dir]
Exit status 0 means every vector was reproduced."""
import base64, hashlib, hmac, json, sys, pathlib
import nacl.bindings as nb

VEC = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else pathlib.Path(__file__).parent.parent / "vectors" / "v1")
WL = VEC.parent.parent / "wordlists" / VEC.name
failures = 0

def check(cond, what):
    global failures
    if not cond:
        failures += 1
        print("FAIL", what)

def b64u(s): return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))
def enc64(b): return base64.urlsafe_b64encode(b).rstrip(b"=").decode()

def normalize(code):
    s = "".join(ch for ch in code.upper() if ch in "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567")
    if len(s) != 26: raise ValueError("invalid_code")
    return s

def hkdf(code, info, length=32):  # RFC 5869, empty salt
    prk = hmac.new(b"\0" * 32, normalize(code).encode("ascii"), hashlib.sha256).digest()
    out, t, i = b"", b"", 1
    while len(out) < length:
        t = hmac.new(prk, t + info.encode("ascii") + bytes([i]), hashlib.sha256).digest()
        out += t; i += 1
    return out[:length]

def canonical(v):  # RFC 8785 for the value shapes used in the vectors
    if v is None: return "null"
    if v is True: return "true"
    if v is False: return "false"
    if isinstance(v, int): return str(v)
    if isinstance(v, float):
        if v == 0: return "0"
        if v.is_integer() and abs(v) < 1e21: return str(int(v))
        r = repr(v)
        if "e" in r:
            m, e = r.split("e"); e = int(e)
            return f"{m}e{'+' if e > 0 else '-'}{abs(e)}"
        return r
    if isinstance(v, str): return json.dumps(v, ensure_ascii=False).replace("\\u007f", "\x7f")
    if isinstance(v, list): return "[" + ",".join(canonical(x) for x in v) + "]"
    keys = sorted(v.keys(), key=lambda k: k.encode("utf-16-be"))
    return "{" + ",".join(canonical(k) + ":" + canonical(v[k]) for k in keys) + "}"

def load(name): return json.loads((VEC / name).read_text("utf-8"))

# normalization
n = load("normalization.json")
for v in n["valid"]: check(normalize(v["input"]) == v["normalized"], f"normalize {v['input']!r}")
for v in n["invalid"]:
    try: normalize(v["input"]); check(False, f"accepted {v['input']!r}")
    except ValueError: pass

# derivation
derived = {}
for v in load("derivation.json")["vectors"]:
    code = v["code"]
    check(hkdf(code, "pac/lookup/v1").hex() == v["lookup_id"], f"lookup {code}")
    seed = hkdf(code, "pac/sign/v1")
    pk, sk = nb.crypto_sign_seed_keypair(seed)
    check(enc64(seed) == v["sign_seed"] and enc64(pk) == v["sign_pub"], f"sign keys {code}")
    esk = hkdf(code, "pac/enc/v1")
    epk = nb.crypto_scalarmult_base(esk)
    check(enc64(esk) == v["enc_secret"] and enc64(epk) == v["enc_pub"], f"enc keys {code}")
    check(hkdf(code, "pac/codewords/v1", 4).hex() == v["codewords_hkdf_4"], f"codewords hkdf {code}")
    for a in v["assessments"]:
        s = hkdf(code, f"pac/assess/v1/{a['vendor_id']}/{a['assessment_id']}")
        check(enc64(s) == a["secret"] and enc64(nb.crypto_scalarmult_base(s)) == a["public"], f"assess {code} {a['info']}")
    derived[code] = dict(sk=sk, pk=pk, esk=esk, epk=epk)

# canonical JSON
for v in load("canonical_json.json")["vectors"]:
    check(canonical(json.loads(v["input"])) == v["canonical"], f"canonical {v['input']}")

def seal_with(msg, recipient_pk, eph_sk):
    eph_pk = nb.crypto_scalarmult_base(eph_sk)
    nonce = hashlib.blake2b(eph_pk + recipient_pk, digest_size=24).digest()
    return eph_pk + nb.crypto_box(msg, nonce, recipient_pk, eph_sk)

# records
for v in load("records.json")["vectors"]:
    d = derived[v["code"]]
    check(canonical(v["plaintext"]) == v["canonical"], "record canonical")
    ct = b64u(v["ciphertext"])
    check(seal_with(v["canonical"].encode(), d["epk"], b64u(v["eph_secret"])) == ct, f"record seal {v['plaintext']['type']}")
    check(nb.crypto_box_seal_open(ct, d["epk"], d["esk"]).decode() == v["canonical"], "record open (libsodium)")
    check(nb.crypto_sign(ct, d["sk"])[:64] == b64u(v["signature"]), "record signature")

# vendor results
vr = load("vendor_results.json")
reg = {e["key_id"]: e for e in vr["registry"]}
for e in vr["registry"]:
    check(hashlib.sha256(b64u(e["public_key"])).hexdigest() == e["key_id"], "vendor key id")
for v in vr["vectors"]:
    s = hkdf(v["code"], f"pac/assess/v1/{v['vendor_id']}/{v['assessment_id']}")
    p = nb.crypto_scalarmult_base(s)
    ct = b64u(v["ciphertext"])
    key = reg.get(v["vendor_key_id"])
    result = "ok"
    if not key: result = "unknown_key"
    elif not (key["valid_from"] <= v["record_date"] and ("revoked_from" not in key or v["record_date"] < key["revoked_from"])): result = "revoked_key"
    else:
        try: nb.crypto_sign_open(b64u(v["signature"]) + ct, b64u(key["public_key"]))
        except Exception: result = "bad_signature"
    check(result == v["expect"], f"vendor {v['case']}: got {result}")
    if v["expect"] == "ok":
        check(seal_with(canonical(v["plaintext"]).encode(), p, b64u(v["eph_secret"])) == ct, "vendor seal")

# code words
cwf = VEC / "codewords.json"
if cwf.exists():
    cw = json.loads(cwf.read_text("utf-8"))
    lists = {k: (WL / f"{k}.txt").read_text("utf-8").split() for k in ("adjectives", "nouns1", "nouns2")}
    for k, l in lists.items(): check(len(l) == 1024 and len(set(l)) == 1024, f"list {k}")
    block = set()
    for line in (WL / "blocklist.txt").read_text("utf-8").splitlines():
        line = " ".join(line.split("#")[0].lower().split())
        if line: block.add(line)
    def words(code, extra=()):
        for attempt in range(64):
            info = "pac/codewords/v1" if attempt == 0 else f"pac/codewords/v1/{attempt}"
            n = int.from_bytes(hkdf(code, info, 4), "big")
            w = [lists["adjectives"][(n >> 22) & 1023], lists["nouns1"][(n >> 12) & 1023], lists["nouns2"][(n >> 2) & 1023]]
            pats = {" ".join("*" if m >> i & 1 else x for i, x in enumerate(w)) for m in range(8)}
            if not (pats & block) and not (pats & set(extra)): return attempt, w
    for v in cw["vectors"]: check(words(v["code"]) == (v["attempt"], v["words"]), f"codewords {v['code']}")
    r = cw["blocklist_retry"]
    check(words(r["code"], {r["extra_blocked_phrase"]}) == (r["attempt"], r["words"]), "blocklist retry")
    r = cw["blocklist_wildcard"]
    check(words(r["code"], {r["extra_blocked_entry"]}) == (r["attempt"], r["words"]), "blocklist wildcard")
else:
    print("note: codewords.json absent, skipped")

print("all vectors reproduced" if failures == 0 else f"{failures} failure(s)")
sys.exit(1 if failures else 0)
