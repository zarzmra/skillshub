"""Second implementation of the signature checks, to validate trust-v1.json.

Shares no code with the client. Needs `pip install cryptography`, only here: CI
runs it, and neither the package nor `npm test` depends on it.
"""
import base64, hashlib, json, pathlib
from cryptography.hazmat.primitives.serialization import load_der_public_key, load_pem_public_key

v = json.loads((pathlib.Path(__file__).parent / "trust-v1.json").read_text("utf-8"))
sha = lambda data: hashlib.sha256(data).hexdigest()
unb64 = lambda text: base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))
dump = lambda value: json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def canonical(value):  # keys in UTF-16 code unit order
    if isinstance(value, dict):
        keys = sorted(value, key=lambda k: k.encode("utf-16-be"))
        return "{" + ",".join(dump(k) + ":" + canonical(value[k]) for k in keys) + "}"
    if isinstance(value, list):
        return "[" + ",".join(map(canonical, value)) + "]"
    return dump(value)


for case in v["canonical"]:
    assert canonical(json.loads(case["input"])) == case["output"]
keys = {}
for label, key in v["keys"].items():
    der = base64.b64decode(key["publicKey"])
    assert sha(der) == key["keyId"], label
    keys[key["keyId"]] = load_der_public_key(der)
assert sha(v["root1"].encode()) == v["rootFingerprint1"]
for name, domain in (("root1", "root"), ("root2", "root"), ("index1", "index"), ("index2", "index")):
    document = json.loads(v[name])
    assert canonical(document) == v[name], name
    for item in document["signatures"]:
        keys[item["keyId"]].verify(unb64(item["signature"]), (v["domains"][domain] + canonical(document["signed"])).encode())
rotation = v["authorRotation"]
keys[v["keys"]["author-1"]["keyId"]].verify(unb64(rotation["signature"]), (v["domains"]["authorRotation"] + rotation["payload"]).encode())
for entry, item in zip(json.loads(v["index2"])["signed"]["skills"][0]["versions"], v["bundles"]):
    raw = item["bytes"].encode()
    assert sha(raw) == item["digest"] == entry["digest"] and len(raw) == item["size"] == entry["size"]
    bundle = json.loads(raw)
    manifest = json.loads(bundle["manifest"])
    signature, pem = manifest.pop("signature"), manifest.pop("publicKey")
    load_pem_public_key(pem.encode()).verify(unb64(signature), dump(manifest).encode())
    contents = {f["path"]: base64.b64decode(f["contentBase64"]) for f in bundle["files"]}
    assert all("sha256-" + sha(contents[f["path"]]) == f["integrity"] for f in manifest["files"])
print("vectors verified by the second implementation")
