"""Makes small.crx and small.id: a tiny extension signed with a key that is thrown away.
Needs openssl. Run it here only to make them anew."""
import hashlib, io, os, struct, subprocess, tempfile, zipfile

def varint(n):
    out = b""
    while n > 127:
        out += bytes([n & 127 | 128]); n >>= 7
    return out + bytes([n])

def field(number, value):
    return varint(number << 3 | 2) + varint(len(value)) + value

with tempfile.TemporaryDirectory() as folder:
    key = os.path.join(folder, "key.pem")
    subprocess.run(["openssl", "genrsa", "-out", key, "2048"], check=True, capture_output=True)
    public = subprocess.run(["openssl", "rsa", "-in", key, "-pubout", "-outform", "DER"], check=True, capture_output=True).stdout
    name = hashlib.sha256(public).digest()[:16]
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("manifest.json", '\ufeff{"manifest_version":3,"name":"Small","version":"1.2.3"}')
        z.writestr("popup/index.html", "<p>Hello</p>")
        z.writestr("_metadata/verified_contents.json", "[]")
    signed = field(1, name)
    data = b"CRX3 SignedData\0" + struct.pack("<I", len(signed)) + signed + archive.getvalue()
    path = os.path.join(folder, "data")
    open(path, "wb").write(data)
    proof = subprocess.run(["openssl", "dgst", "-sha256", "-sign", key, path], check=True, capture_output=True).stdout
    header = field(2, field(1, public) + field(2, proof)) + field(10000, signed)
    open("small.crx", "wb").write(b"Cr24" + struct.pack("<II", 3, len(header)) + header + archive.getvalue())
    open("small.id", "w").write("".join(chr(97 + int(c, 16)) for c in name.hex()) + "\n")
