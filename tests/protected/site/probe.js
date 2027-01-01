const lines = [];
let state = "running";
window.probe = () => ({ lines: lines.splice(0), state });
const h264 = 'video/mp4; codecs="avc1.4d401f"';
const aac = 'audio/mp4; codecs="mp4a.40.2"';
const widevine = "com.widevine.alpha";

async function keys(system) {
  let step = "access";
  try {
    const access = await navigator.requestMediaKeySystemAccess(system, [
      {
        initDataTypes: ["cenc"],
        videoCapabilities: [{ contentType: h264 }],
        audioCapabilities: [{ contentType: aac }],
        sessionTypes: ["temporary"],
      },
    ]);
    lines.push(`${system} granted ${JSON.stringify(access.getConfiguration())}`);
    step = "createMediaKeys";
    const mediaKeys = await access.createMediaKeys();
    lines.push(`${system} created MediaKeys`);
    return mediaKeys;
  } catch (error) {
    lines.push(`${system} ${step} failed: ${error}`);
  }
}

// Shaka's public Sintel demo has a clear lead. Require usable keys and frames past it.
async function play(mediaKeys) {
  const video = document.querySelector("video");
  await video.setMediaKeys(mediaKeys);
  const session = mediaKeys.createSession();
  session.onkeystatuseschange = () => {
    lines.push(`Key status: ${[...session.keyStatuses.values()]}`);
  };
  session.onmessage = async (event) => {
    const reply = await fetch("https://cwip-shaka-proxy.appspot.com/no_auth", {
      method: "POST",
      body: event.message,
    });
    if (!reply.ok) throw new Error(`License HTTP ${reply.status}`);
    await session.update(await reply.arrayBuffer());
  };
  video.addEventListener(
    "encrypted",
    (event) => session.generateRequest(event.initDataType, event.initData),
    { once: true },
  );
  video.onerror = () => {
    throw new Error(video.error.message);
  };
  const source = new MediaSource();
  const opened = new Promise((resolve) =>
    source.addEventListener("sourceopen", resolve, { once: true }),
  );
  video.src = URL.createObjectURL(source);
  await opened;
  const response = await fetch(
    "https://storage.googleapis.com/shaka-demo-assets/sintel-widevine/v-0240p-0400k-libx264.mp4",
    {
      headers: { Range: "bytes=0-2097151" },
    },
  );
  if (!response.ok) throw new Error(`Video HTTP ${response.status}`);
  source.addSourceBuffer(h264).appendBuffer(await response.arrayBuffer());
  await video.play();
  function frame(_, info) {
    if (info.mediaTime >= 18 && [...session.keyStatuses.values()].includes("usable")) {
      lines.push(`Widevine played to ${info.mediaTime}s, ${info.presentedFrames} frames`);
      state = "played";
      video.pause();
    } else {
      video.requestVideoFrameCallback(frame);
    }
  }
  video.requestVideoFrameCallback(frame);
}

async function run() {
  lines.push(
    `${location.origin} secure=${isSecureContext}, EME=${typeof navigator.requestMediaKeySystemAccess}`,
  );
  lines.push(
    `MSE ${h264}=${MediaSource.isTypeSupported(h264)}, ${aac}=${MediaSource.isTypeSupported(aac)}`,
  );
  await keys("org.w3.clearkey");
  await keys("com.microsoft.playready");
  await keys("com.microsoft.playready.recommendation");
  const available = await keys(widevine);
  if (available) await play(available);
  else state = "unavailable";
}

function fail(error) {
  lines.push(`Probe error: ${error}`);
  state = "failed";
}
window.onerror = fail;
window.onunhandledrejection = (event) => fail(event.reason);
run().catch(fail);
