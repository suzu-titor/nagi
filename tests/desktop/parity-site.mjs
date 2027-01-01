// A local site for the parity tests: pages, a password, and a certificate nobody trusts.
import { createServer as createHttp } from "node:http";
import { createServer as createHttps } from "node:https";

/** Made for these tests only, for 127.0.0.1, and trusted by nobody. */
const KEY = `-----BEGIN PRIVATE KEY-----
MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQCSe5HXm1WzRDwq
7Z59IW+C9+AXd5/i5GWndgf6uhXtFCF0BYGalMT8U+kNEfwmU8on3QYVRedJYRvu
ayJQ0igjrr7GCuP0xa2rQhpzeeeLj8YbqWOHfIgBi9dXLmfbs/FQXZB1yIK/nWOu
iAjCp21Xxz6BmX0vEKE1nQd+klBrxkymT3Q4MYl5550ZrCm8ishnahGJLiT58FgH
797wE+sxJ+j09U/OysUnC+GPiN+FOSI9WOnIvv3C3RwI3bVj5x2OVOZUVOLxThmL
9jPekcq/YtBe1qWQd+mdFFVz1SrLqzjWfOUP67u/YEz65UV4dLg8USKywgfH/3iO
5Ky2IEG1AgMBAAECggEAAPBcQXPkOPLdhLijC8j+3Xv4QWLS1b+wB2cdodW3FdW5
ROJTS0VJj2AzK5JZJ3oF3w1l1zoQ+mGlCWb4iY1eJuz4maQ5zNQP1CBnaf/trTqw
DAgOtHmLOeorDR0TiKF6R9o79pi8fmF/zv9dywIv3bv0kEEY0hp608OBHt1bXZsv
zGOhBL2z9Pu1HrO4DQmvBVBAmdo1e5oJYG33XY5sOvCsCPvVI44tNCNdPmr0wRgd
rncavbxyzKOzDU7MygDd+kMwofQi88PIvKW3yjjFFcI/yC9fwwbT0k8gjA8Y5MeJ
DUdE666QRGZeyXpvFKxTij/XPXvcMR3qydKpSjokYQKBgQDLxpURvxvLVKfEe3T3
z1EH6fPvGWEVrs0Id+pccc7EE0LcUk/snzBDXSLKOKJCq7kqshCFviVvG5T+4UYu
sWz7lx/NtMcARj7NXsw+YhmGTlbY1Ae9DYgjjyLKmowwKyQKu+YoixLNW8HTVw6C
UbJeOihzfKv+aQIQrWzW3pKHUQKBgQC4BhQoARyhY6iEOZXZZ30wDyoCVbY4SJnx
eKeQ+ZbQiDYHwIt0tbONkVLangmi9Opyjc6viFRdzYB0pUQmknlyoobHZVI4OKZC
NM8maDxFKgUQe0KOa9rXVvmCSmAJBgotejPjmFvFGfg1Cr1kUkI+UhvvvhmK4wl6
Ul9CV+DDJQKBgQCTkx9GGOciHA7bxqTxCp0eZBoa4IBk2ZD3PxDlHi6l5WUYdiwX
qzmir4KQfO9V5VNWTlqU4R3vF0SSSccv7aKFme6YZQFxe23kAXFdBGKD15whr3xj
N7eOOQzzOXWpNLUHaQjH9+AIBRmb2oJRcqUAhJHjATj2KEoslcwq2Em54QKBgDiI
PYbwmIAH4owEOMGZ5j5uWiRvelQeEZS50RhbZHZZcee9wdmvvCIgY8ifRiyWerOI
Vtdb1Tcf23d6Ec6brs2FmkwFF1YIKSMrn/uXh/RjbTzb8N1ZytfeczYQbSI4hcXk
xa4EbyTEzphU3UvFbW5BwS1MRAKDrrSyO2thHb41AoGBAImWtkCjqTZ93JRAyaQP
UIYVGQF2Uyz6cp1ye//m0wfwjwf2NIvjw5jN+lHofzbxB76JQxmyDKwyaauLeEHs
2DqDx9qgJtkfa/QAbRjBs8iF+ofPt2fATX+IjP9AUy8lHUBrp+8MxshgEdu9B9VR
bvfk5nPtA1fhOwPHtokTQaOI
-----END PRIVATE KEY-----`;
const CERT = `-----BEGIN CERTIFICATE-----
MIIDCTCCAfGgAwIBAgIUHR1C+F+15cK5P7ZEpQ9esQEH6BowDQYJKoZIhvcNAQEL
BQAwFDESMBAGA1UEAwwJMTI3LjAuMC4xMB4XDTI3MDEwMTExMjMyNFoXDTM2MTIy
OTExMjMyNFowFDESMBAGA1UEAwwJMTI3LjAuMC4xMIIBIjANBgkqhkiG9w0BAQEF
AAOCAQ8AMIIBCgKCAQEAknuR15tVs0Q8Ku2efSFvgvfgF3ef4uRlp3YH+roV7RQh
dAWBmpTE/FPpDRH8JlPKJ90GFUXnSWEb7msiUNIoI66+xgrj9MWtq0Iac3nni4/G
G6ljh3yIAYvXVy5n27PxUF2QdciCv51jrogIwqdtV8c+gZl9LxChNZ0HfpJQa8ZM
pk90ODGJeeedGawpvIrIZ2oRiS4k+fBYB+/e8BPrMSfo9PVPzsrFJwvhj4jfhTki
PVjpyL79wt0cCN21Y+cdjlTmVFTi8U4Zi/Yz3pHKv2LQXtalkHfpnRRVc9Uqy6s4
1nzlD+u7v2BM+uVFeHS4PFEissIHx/94juSstiBBtQIDAQABo1MwUTAdBgNVHQ4E
FgQUoYbiClIdyPCPIZ/7gYYN3DLM3YowHwYDVR0jBBgwFoAUoYbiClIdyPCPIZ/7
gYYN3DLM3YowDwYDVR0TAQH/BAUwAwEB/zANBgkqhkiG9w0BAQsFAAOCAQEATKqo
qplKCeQRT7gJC9MxdXUL8NdPJb1/9ve2046yzLX0czLnJq8EUn/yehrVuuc39u48
QqB+kk40QHN40eYnCF9eX4j/nBTnBtDQkCt8OeZER78HId//OyiEhxq4E99I6YL7
FyUVuONeh4Yv0rjlfnQt4OJj2W9+Zm0+BMZdpIKg+a64TddujTkM0frvMWVqZc/K
+p/9Kt1rzy3HYlYw5mi6jPSyde7DtJmo9D94S/gT6ixlSgDNifymz6iSq6CF+s0s
els558Wll5ajR64AOO/fiZWtyZKMONYtVi56UxOhc+Uy5GWAMONOhbxgDWT2wMLk
cL1vamqZxnDw2K+7+g==
-----END CERTIFICATE-----`;

const html = (title, body) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head>
<body>${body}</body></html>`;

const PAGES = {
  "/spell": html(
    "Spell",
    `<textarea id="words" aria-label="words" spellcheck="true" style="width:20em;height:6em"></textarea>`,
  ),
  "/print": html("Print", `<h1>Harbour print</h1><p>Print this page to a PDF.</p>`),
  "/files": html(
    "Files",
    `<input id="pick" type="file"><p id="picked"></p>
     <div id="drop" style="width:300px;height:120px;border:1px solid">Drop here</div>
     <a id="out" href="/files" draggable="true">Drag me out</a>
     <p id="dragged"></p>
     <script>
       pick.onchange = async () => {
         picked.textContent = pick.files[0].name + ": " + await pick.files[0].text();
       };
       drop.ondragover = (e) => e.preventDefault();
       drop.ondrop = async (e) => {
         e.preventDefault();
         drop.textContent = e.dataTransfer.files[0].name + ": " + await e.dataTransfer.files[0].text();
       };
       out.ondragstart = (e) => {
         e.dataTransfer.setData("text/plain", "harbour-link");
         dragged.textContent = "started";
       };
     </script>`,
  ),
  "/notify": html(
    "Notify",
    `<button id="ask">ask</button><p id="state"></p>
     <script>
       ask.onclick = () => Notification.requestPermission().then((s) => { state.textContent = s; });
     </script>`,
  ),
  "/where": html(
    "Where",
    `<button id="ask">ask</button><p id="state"></p>
     <script>
       ask.onclick = () => navigator.geolocation.getCurrentPosition(
         () => { state.textContent = "here"; },
         (e) => { state.textContent = e.message || "refused"; },
       );
     </script>`,
  ),
  "/tree": html(
    "Tree",
    `<h1>Harbour tree</h1><p>A paragraph a reader can find.</p>
     <label>Name <input id="name" aria-label="Name"></label>`,
  ),
  "/ime": html("IME", `<input id="field" aria-label="field" style="width:20em">`),
  "/pip": html(
    "PiP",
    `<video id="clip" muted playsinline width="320" height="180"></video>
     <p id="state"></p>
     <script>
       const canvas = document.createElement("canvas");
       canvas.width = 320; canvas.height = 180;
       const pen = canvas.getContext("2d");
       const draw = () => {
         pen.fillStyle = "#046"; pen.fillRect(0, 0, 320, 180);
         pen.fillStyle = "#fff"; pen.fillText(String(Date.now() % 1000), 20, 90);
         requestAnimationFrame(draw);
       };
       draw();
       clip.srcObject = canvas.captureStream(10);
       clip.play();
     </script>`,
  ),
  "/secret": html("Secret", `<h1>Harbour secret</h1><p>The certificate was accepted.</p>`),
};

function handle(asked) {
  return (request, response) => {
    asked.push(request.url);
    if (request.url === "/locked") {
      response.statusCode = 401;
      response.setHeader("www-authenticate", 'Basic realm="Harbour staff"');
      response.setHeader("content-type", "text/html; charset=utf-8");
      response.end(html("Staff only", "<p>This page needs a password.</p>"));
      return;
    }
    if (request.url === "/note.pdf") {
      response.setHeader("content-type", "application/pdf");
      response.end(
        "%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents 4 0 R>>endobj\n4 0 obj<</Length 44>>stream\nBT /F1 12 Tf 20 100 Td (Harbour PDF) Tj ET\nendstream\nendobj\nxref\n0 5\ntrailer<</Size 5/Root 1 0 R>>\nstartxref\n0\n%%EOF\n",
      );
      return;
    }
    const page = PAGES[request.url];
    response.statusCode = page ? 200 : 404;
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(page ?? html("Not found", ""));
  };
}

/** HTTP pages, a 401, and an HTTPS page with a certificate made for this run. */
export async function paritySite() {
  const asked = [];
  const http = createHttp(handle(asked));
  await new Promise((done) => http.listen(0, "127.0.0.1", done));
  http.unref();
  const origin = `http://127.0.0.1:${http.address().port}`;

  const https = createHttps({ key: KEY, cert: CERT }, handle(asked));
  await new Promise((done) => https.listen(0, "127.0.0.1", done));
  https.unref();
  const secure = `https://127.0.0.1:${https.address().port}`;

  const askedCert = [];
  const locked = createHttps(
    { key: KEY, cert: CERT, requestCert: true, rejectUnauthorized: false },
    (request, response) => {
      askedCert.push(request.socket.getPeerCertificate()?.subject ?? null);
      response.setHeader("content-type", "text/html; charset=utf-8");
      response.end(html("Client certificate", "<h1>Harbour badge</h1>"));
    },
  );
  await new Promise((done) => locked.listen(0, "127.0.0.1", done));
  locked.unref();
  const badge = `https://127.0.0.1:${locked.address().port}`;

  return {
    origin,
    secure,
    badge,
    askedCert,
    asked,
    at: (path) => `${origin}${path}`,
    close: () => {
      http.closeAllConnections();
      http.close();
      https.closeAllConnections();
      https.close();
      locked.closeAllConnections();
      locked.close();
    },
  };
}
