const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const Module = require("node:module");

const root = path.resolve(__dirname, "..");
const readSource = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

function section(text, start, end) {
  const from = text.indexOf(start);
  const to = text.indexOf(end, from);
  assert.notEqual(from, -1, `missing source start: ${start}`);
  assert.notEqual(to, -1, `missing source end: ${end}`);
  return text.slice(from, to);
}

function testRendererMediaSessionUpdatesSynchronouslyWhileMinimized() {
  const playback = readSource("src/services/playback-runtime.js");
  const metadataSection = section(playback, "  let lastMediaSessionMetaKey=", "\n  function loadTrack(");
  const setPlaybackSection = section(playback, "  function setPlaybackVisualState(", "\n  let playbackMotionFrame=");

  const metadataUpdates = [];
  const positionUpdates = [];
  const playbackActiveCalls = [];
  let rAFQueued = 0;

  class FakeMediaMetadata {
    constructor(init) {
      Object.assign(this, init);
    }
  }
  const mediaSession = {
    _metadata: null,
    get metadata() { return this._metadata; },
    set metadata(v) { this._metadata = v; metadataUpdates.push(v); },
    playbackState: "none",
    setPositionState(state) { positionUpdates.push(state); }
  };

  const sandbox = {
    navigator: { mediaSession },
    MediaMetadata: FakeMediaMetadata,
    performance: { now: () => 5000 },
    document: { hidden: true, pictureInPictureElement: null },
    glassAPI: { setPlaybackActive: (v) => playbackActiveCalls.push(v) },
    playlist: [
      { id: 1, title: "Song A", artist: "Artist A", album: "Album A", duration: 210, thumbUrl: "blob:thumb-a", coverUrl: "blob:full-a" },
      { id: 2, title: "Song B", artist: "Artist B", album: "Album B", duration: 185, thumbUrl: null, coverUrl: "blob:full-b" }
    ],
    currentIndex: 0,
    isPlaying: true,
    wantsPlayback: true,
    nativeEndPausePending: false,
    coverDisplayMode: "rotate",
    playbackRate: 1.25,
    audio: { duration: 210, currentTime: 12.5, playbackRate: 1.25 },
    trackDetailRevision: 0,
    trackDetailHoldUntil: 5330,
    seekProgress: 0,
    importRunning: false,
    soundPanelActive: false,
    $: () => ({ textContent: "", classList: { toggle() {} } }),
    fmtTime: (s) => String(s),
    transitionNowPlayingMeta: () => {},
    syncNowFormatTag: () => {},
    drawWaveform: () => {},
    updateArtDisplay: () => {},
    syncCurrentTrackPlaybackIndicator: () => {},
    updateAmbient: () => { throw new Error("rAF-deferred UI work must not run while minimized"); },
    renderMiniQueue: () => {},
    applyAdaptiveAccent: () => {},
    updateTrackInfoCard: () => {},
    loadWaveformFor: () => {},
    syncDiscRotationTimeline: () => {},
    syncPlaybackMotion120: () => {},
    updatePlayIcon: () => {},
    // Simulate a minimized Chromium window where requestAnimationFrame never fires
    requestAnimationFrame: () => { rAFQueued++; return rAFQueued; },
    setTimeout: () => 0
  };

  vm.runInNewContext(
    `${metadataSection}\n${setPlaybackSection}\n` +
    `globalThis.api = { updateNowPlayingUI, syncMediaSession, setPlaybackVisualState, setState: (patch) => { if ("currentIndex" in patch) currentIndex = patch.currentIndex; if ("nativeEndPausePending" in patch) nativeEndPausePending = patch.nativeEndPausePending; if ("audio" in patch) audio = patch.audio; } };`,
    sandbox,
    { filename: "playback-runtime.js" }
  );

  // 1. Track A updates metadata & position synchronously even though rAF never fires
  sandbox.api.updateNowPlayingUI(sandbox.playlist[0]);
  assert.equal(rAFQueued, 1, "visual details remain deferred behind rAF");
  assert.equal(metadataUpdates.length, 1, "MediaMetadata updated immediately without waiting for rAF");
  assert.equal(metadataUpdates[0].title, "Song A");
  assert.equal(metadataUpdates[0].artwork[0].src, "blob:thumb-a", "prefers fast 192x192 thumbnail over full-res cover");
  assert.equal(metadataUpdates[0].artwork[0].sizes, "192x192");
  assert.equal(positionUpdates.length, 1, "position state synced immediately");
  assert.equal(positionUpdates[0].duration, 210);
  assert.equal(positionUpdates[0].playbackRate, 1.25);

  // 2. Track B without thumbUrl falls back to coverUrl immediately while minimized
  sandbox.api.setState({ currentIndex: 1, audio: { duration: 185, currentTime: 0, playbackRate: 1 } });
  sandbox.api.updateNowPlayingUI(sandbox.playlist[1]);
  assert.equal(metadataUpdates.length, 2);
  assert.equal(metadataUpdates[1].title, "Song B");
  assert.equal(metadataUpdates[1].artwork[0].src, "blob:full-b");

  // 3. Natural track-end pause handoff must NOT flip MediaSession to paused
  mediaSession.playbackState = "playing";
  sandbox.api.setState({ nativeEndPausePending: true });
  sandbox.api.setPlaybackVisualState(false);
  assert.equal(mediaSession.playbackState, "playing", "MediaSession stays playing during 32ms natural-end handoff");

  // 4. Real pause (nativeEndPausePending === false) updates MediaSession & powerSaveBlocker
  sandbox.api.setState({ nativeEndPausePending: false });
  sandbox.api.setPlaybackVisualState(false);
  assert.equal(mediaSession.playbackState, "paused");
  assert.equal(playbackActiveCalls[playbackActiveCalls.length - 1], false);

  sandbox.api.setPlaybackVisualState(true);
  assert.equal(mediaSession.playbackState, "playing");
  assert.equal(playbackActiveCalls[playbackActiveCalls.length - 1], true);

  console.log("  PASS: Renderer MediaSession sync (minimized, instant artwork, natural-end handoff)");
}

function testRendererHotkeysAndDebounce() {
  const pip = readSource("src/services/pip-runtime.js");
  const keySection = section(pip, "  const functionKeyAction=", "\n  document.addEventListener(\"keydown\", (e) =>");

  let now = 1000;
  const calls = [];
  const winListeners = new Map();
  const docListeners = new Map();
  let ipcMediaListener = null;
  let ipcMinListener = null;
  const msHandlers = new Map();

  const sandbox = {
    performance: { now: () => now },
    window: {
      addEventListener: (ev, fn) => winListeners.set(ev, fn)
    },
    document: {
      hidden: false,
      addEventListener: (ev, fn) => docListeners.set(ev, fn)
    },
    navigator: {
      mediaSession: {
        setActionHandler: (name, fn) => msHandlers.set(name, fn)
      }
    },
    glassAPI: {
      onMediaControl: (fn) => { ipcMediaListener = fn; },
      onWindowMinimized: (fn) => { ipcMinListener = fn; }
    },
    prevTrack: () => calls.push("prev"),
    togglePlay: () => calls.push("toggle"),
    nextTrack: () => calls.push("next"),
    playAudio: () => calls.push("play"),
    pauseAudio: () => calls.push("pause"),
    syncMediaSession: (opts) => calls.push(["syncMS", opts]),
    syncMediaSessionPosition: (force) => calls.push(["syncPos", force]),
    drawWaveform: () => {},
    $: () => ({ textContent: "" }),
    fmtTime: (s) => String(s),
    currentIndex: 0,
    isPlaying: true,
    wantsPlayback: true,
    seekProgress: 0,
    audio: { duration: 120, currentTime: 30 }
  };

  vm.runInNewContext(keySection, sandbox, { filename: "pip-runtime.js" });

  // Global IPC triggers work for F9/F10/F11 -> prev/toggle/next
  assert.equal(typeof ipcMediaListener, "function");
  ipcMediaListener("prev");
  ipcMediaListener("toggle");
  ipcMediaListener("next");
  assert.deepEqual(calls.slice(0, 3), ["prev", "toggle", "next"]);

  // Duplicate event within 120ms is debounced (prevents double-trigger)
  const keydown = winListeners.get("keydown");
  let prevented = false;
  keydown({
    code: "F11", key: "F11", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false,
    repeat: false, target: {}, preventDefault: () => { prevented = true; }, stopImmediatePropagation: () => {}
  });
  assert.equal(prevented, true);
  assert.equal(calls.length, 3, "F11 keydown within 120ms of IPC 'next' must not double-trigger");

  // After 120ms, focused bare F9/F10/F11 work, while modified Ctrl+F11 is ignored
  now += 200;
  let ctrlPrevented = false;
  keydown({
    code: "F11", key: "F11", ctrlKey: true, altKey: false, shiftKey: false, metaKey: false,
    repeat: false, target: {}, preventDefault: () => { ctrlPrevented = true; }, stopImmediatePropagation: () => {}
  });
  assert.equal(ctrlPrevented, false, "Ctrl+F11 must pass through untouched");
  assert.equal(calls.length, 3);

  keydown({
    code: "F9", key: "F9", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false,
    repeat: false, target: {}, preventDefault: () => {}, stopImmediatePropagation: () => {}
  });
  assert.equal(calls[3], "prev");

  // MediaSession play/pause handlers share the canonical playState debounce with toggle
  msHandlers.get("play")();
  assert.equal(calls.length, 5);
  msHandlers.get("pause")();
  assert.equal(calls.length, 5, "pause within 120ms of play in same bucket is debounced");
  now += 200;
  msHandlers.get("pause")();
  assert.deepEqual(calls.slice(4, 6), ["play", "pause"]);

  // Window minimize triggers forced MediaSession resync
  calls.length = 0;
  ipcMinListener(true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "syncMS");
  assert.equal(calls[0][1].force, true);

  console.log("  PASS: F9/F10/F11 + Media* hotkeys, canonical debounce, modifier passthrough, and MediaSession actions");
}

function testPrePlayAndPauseResumeToggleCycles() {
  const playback = readSource("src/services/playback-runtime.js");
  const playSection = section(playback, "  function playAudio(){", "\n  function updatePlayIcon(){");

  let playCalls = 0;
  let loadCalls = [];
  let audioPaused = true;
  let audioEnded = false;
  let scheduledPauseCb = null;
  const deck = {
    src: "",
    get paused() { return audioPaused; },
    get ended() { return audioEnded; },
    play: () => { playCalls++; audioPaused = false; return Promise.resolve(); },
    pause: () => { audioPaused = true; }
  };

  const sandbox = {
    playlist: [],
    playQueue: [],
    currentIndex: -1,
    isPlaying: false,
    wantsPlayback: false,
    pendingAutoPlayOnReady: false,
    playbackIntentToken: 0,
    pendingPlayToken: 0,
    playMode: "sequential",
    manualQueueActive: false,
    playingQueuedTrack: false,
    firstPlaybackQueueAlignment: false,
    queueAlignOnNextPlayback: false,
    crossfadeSwapTimer: null,
    crossfading: false,
    pauseCommitTimer: 0,
    pauseEnvelopeToken: 0,
    activeIdx: 0,
    decks: [deck],
    deckGains: [null],
    audio: deck,
    audioCtx: { currentTime: 0 },
    masterGain: { gain: { value: 0.7, cancelScheduledValues() {}, setValueAtTime() {}, linearRampToValueAtTime() {} } },
    $: () => ({ value: "0.7" }),
    clearNativeEndPause: () => {},
    ensureAudioCtx: () => {},
    ensureTrackMediaURL: (t) => t.url,
    loadTrack: (idx, auto) => {
      loadCalls.push([idx, auto]);
      sandbox.currentIndex = idx;
      deck.src = sandbox.playlist[idx].url;
      if (auto) sandbox.api.playAudio();
    },
    positionCurrentQueueRow: () => {},
    resetBehaviorMediaClock: () => {},
    syncMediaSessionMetadata: () => {},
    syncMediaSession: () => {},
    syncMediaSessionPosition: () => {},
    setPlaybackVisualState: (v) => { sandbox.isPlaying = Boolean(v); },
    settleBehaviorProgress: () => {},
    emitListeningCheckpoint: () => {},
    flushHistory: () => {},
    setTimeout: (fn) => { scheduledPauseCb = fn; return 99; },
    clearTimeout: () => { scheduledPauseCb = null; }
  };

  const ctx = vm.createContext({ ...sandbox, deck });
  vm.runInContext(
    `${playSection}\nglobalThis.api = { playAudio, pauseAudio, togglePlay, getPending: () => pendingAutoPlayOnReady, getWants: () => wantsPlayback, getPlaying: () => isPlaying, addTrack: (t) => { playlist.push(t); }, setCurrent: (i) => { currentIndex = i; } };`,
    ctx,
    { filename: "playback-runtime.js" }
  );

  // 1. Pressing F10 before startup folder scan finishes queues pendingAutoPlayOnReady
  ctx.api.togglePlay();
  assert.equal(ctx.api.getPending(), true, "togglePlay before library loads arms pendingAutoPlayOnReady");

  // 2. Once track is loaded (paused, never manually clicked Play), togglePlay starts playback & populates audio.src
  ctx.api.addTrack({ id: 1, title: "Track 1", url: "app://glassplayer/music/1.flac" });
  ctx.api.setCurrent(0);
  deck.src = "";
  ctx.api.togglePlay();
  assert.equal(deck.src, "app://glassplayer/music/1.flac", "playAudio restores missing audio.src");
  assert.equal(playCalls, 1, "first F10 press starts playback without manual Play click");
  assert.equal(ctx.api.getWants(), true);

  // 3. Pressing F10 again pauses playback
  ctx.api.togglePlay();
  assert.equal(ctx.api.getWants(), false);
  assert.equal(ctx.api.getPlaying(), false);

  // 4. Pressing F10 immediately (even before 24ms pauseCommitTimer completes) resumes playback cleanly
  ctx.api.togglePlay();
  assert.equal(playCalls, 2, "F10 after pausing resumes playback immediately");
  assert.equal(ctx.api.getWants(), true);

  // 5. Pause and let 24ms fade-out finish, then press F10 again -> resumes cleanly
  ctx.api.togglePlay();
  if (scheduledPauseCb) scheduledPauseCb();
  assert.equal(deck.paused, true);
  ctx.api.togglePlay();
  assert.equal(playCalls, 3, "F10 after completed pause resumes playback again");

  console.log("  PASS: Pre-play F10, pendingAutoPlayOnReady, and repeated pause/resume F10 cycles");
}

async function testMainProcessHotkeysAndLifecycle() {
  const registered = new Map();
  const unregistered = [];
  let unregisterAllCalled = false;
  const sent = [];
  const winHandlers = new Map();
  const wcHandlers = new Map();
  const wcOnceHandlers = new Map();
  const ipcOnHandlers = new Map();
  const powerState = { activeIds: new Set(), nextId: 1 };
  let readyCb = null;
  let smtcGuardStarted = false;
  let smtcGuardStopped = false;
  let smtcOnStolen = null;

  const mockElectron = {
    app: {
      commandLine: { appendSwitch: () => {} },
      whenReady: () => ({ then: (fn) => { readyCb = fn; return Promise.resolve(); } }),
      on: () => {},
      quit: () => {},
      getPath: () => path.join(os.tmpdir(), "gp-hotkey-test-appdata"),
      setPath: () => {},
      setAppUserModelId: () => {}
    },
    BrowserWindow: class {
      constructor() {
        this.webContents = {
          setWindowOpenHandler: () => {},
          on: (ev, fn) => {
            if (!wcHandlers.has(ev)) wcHandlers.set(ev, []);
            wcHandlers.get(ev).push(fn);
          },
          once: (ev, fn) => {
            if (!wcOnceHandlers.has(ev)) wcOnceHandlers.set(ev, []);
            wcOnceHandlers.get(ev).push(fn);
          },
          send: (ch, payload) => sent.push([ch, payload]),
          executeJavaScript: () => Promise.resolve(),
          insertCSS: () => Promise.resolve()
        };
      }
      loadURL() {}
      once() {}
      on(ev, fn) {
        if (!winHandlers.has(ev)) winHandlers.set(ev, []);
        winHandlers.get(ev).push(fn);
      }
      show() {}
      isDestroyed() { return false; }
      isVisible() { return false; }
      setAppDetails() {}
      getNativeWindowHandle() { return Buffer.alloc(8); }
      static fromWebContents() { return null; }
      static getAllWindows() { return []; }
    },
    protocol: { registerSchemesAsPrivileged: () => {}, handle: () => {} },
    ipcMain: {
      handle: () => {},
      on: (ch, fn) => ipcOnHandlers.set(ch, fn)
    },
    screen: { getDisplayMatching: () => ({ workArea: { y: 0 } }), getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
    globalShortcut: {
      register: (accel, cb) => {
        if (accel === "F11") return false; // simulate another app already holding F11
        registered.set(accel, cb);
        return true;
      },
      unregister: (accel) => { unregistered.push(accel); registered.delete(accel); },
      unregisterAll: () => { unregisterAllCalled = true; }
    },
    powerSaveBlocker: {
      start: () => { const id = powerState.nextId++; powerState.activeIds.add(id); return id; },
      stop: (id) => { powerState.activeIds.delete(id); },
      isStarted: (id) => powerState.activeIds.has(id)
    }
  };

  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "electron") return mockElectron;
    if (request === "./app-splash.cjs" || request === "./native-window.cjs" || request === "./gpu-warmup.cjs" || request === "./userdata-d.cjs") {
      return () => {};
    }
    if (request === "./theme-sync.cjs") return { main: () => {} };
    if (request === "./smtc-guard.cjs") {
      return {
        createSmtcPriorityGuard: ({ onStolen }) => {
          smtcOnStolen = onStolen;
          return {
            start: () => { smtcGuardStarted = true; },
            stop: () => { smtcGuardStopped = true; },
            resetBackoff: () => {}
          };
        }
      };
    }
    return origLoad.call(this, request, parent, isMain);
  };

  try {
    delete require.cache[require.resolve("../main.cjs")];
    require("../main.cjs");
    await readyCb();
  } finally {
    Module._load = origLoad;
  }

  assert.equal(registered.has("F9"), true, "F9 registered globally");
  assert.equal(registered.has("F10"), true, "F10 registered globally");
  assert.equal(registered.has("F11"), false, "failed F11 registration not falsely tracked");
  // Hardware media keys MUST NOT be claimed via Electron globalShortcut because doing so disables
  // Chromium's Windows SMTC session and breaks Bluetooth AVRCP earbuds (e.g. Bose QC).
  assert.equal(registered.has("MediaPreviousTrack"), false, "MediaPreviousTrack must stay unclaimed for Windows SMTC / Bluetooth AVRCP");
  assert.equal(registered.has("MediaPlayPause"), false, "MediaPlayPause must stay unclaimed for Windows SMTC / Bluetooth AVRCP");
  assert.equal(registered.has("MediaNextTrack"), false, "MediaNextTrack must stay unclaimed for Windows SMTC / Bluetooth AVRCP");

  // Trigger global F9 and F10
  registered.get("F9")();
  registered.get("F10")();
  assert.deepEqual(sent.slice(0, 2), [["gp-media-control", "prev"], ["gp-media-control", "toggle"]]);

  // Fallback before-input-event handles bare F11 when global F11 was unavailable
  const beforeInput = wcHandlers.get("before-input-event")[0];
  let prevented = false;
  beforeInput({ preventDefault: () => { prevented = true; } }, { type: "keyDown", key: "F11", isAutoRepeat: false });
  assert.equal(prevented, true);
  assert.deepEqual(sent[2], ["gp-media-control", "next"]);

  // SMTC priority guard starts on did-finish-load and forwards gp-reclaim-smtc when another app steals SMTC
  (wcOnceHandlers.get("did-finish-load") || []).forEach((fn) => fn());
  assert.equal(smtcGuardStarted, true, "SMTC priority guard starts after did-finish-load");
  smtcOnStolen("Outlook.exe");
  assert.deepEqual(sent[3], ["gp-reclaim-smtc", undefined]);

  // Minimize/hide/restore/show IPC fires and keeps global shortcuts registered
  winHandlers.get("minimize").forEach((fn) => fn());
  winHandlers.get("restore").forEach((fn) => fn());
  winHandlers.get("hide").forEach((fn) => fn());
  winHandlers.get("show").forEach((fn) => fn());
  assert.deepEqual(sent.slice(4, 8), [
    ["gp-window-minimized", true],
    ["gp-window-minimized", false],
    ["gp-window-minimized", true],
    ["gp-window-minimized", false]
  ]);
  assert.equal(registered.has("F10"), true, "F9/F10 hotkeys stay registered across minimize/restore");

  // Power save blocker activates during playback and stops on pause/close
  const onPlayback = ipcOnHandlers.get("gp-playback-state");
  onPlayback({}, true);
  assert.equal(powerState.activeIds.size, 1);
  onPlayback({}, false);
  assert.equal(powerState.activeIds.size, 0);
  onPlayback({}, true);
  assert.equal(powerState.activeIds.size, 1);

  // Closing window stops SMTC guard, unregisters ONLY our keys (never unregisterAll), and releases powerSaveBlocker
  winHandlers.get("closed").forEach((fn) => fn());
  assert.equal(smtcGuardStopped, true, "SMTC priority guard stops on window close");
  assert.equal(unregisterAllCalled, false, "must never call globalShortcut.unregisterAll()");
  assert.deepEqual(unregistered.sort(), ["F10", "F9"]);
  assert.equal(powerState.activeIds.size, 0);

  // 5. Native window minimize/hide pauses visual loops even when document.hidden === false
  //    (because backgroundThrottling:false keeps Chromium's PageVisibility visible)
  const pip = readSource("src/services/pip-runtime.js");
  const visSection = section(pip, "  function applyWindowVisualVisibility(", "\n  if(\"mediaSession\" in navigator)");
  let minimizedCb = null;
  const hiddenClasses = new Set();
  const visLog = [];
  const visSandbox = {
    gpWindowHidden: false,
    gpDeferredVisualSync: true,
    isWindowVisuallyHidden() { return Boolean(visSandbox.document.hidden || visSandbox.gpWindowHidden); },
    document: {
      hidden: false,
      body: { classList: { toggle: (cls, on) => { on ? hiddenClasses.add(cls) : hiddenClasses.delete(cls); } } },
      addEventListener: () => {}
    },
    glassAPI: {
      onMediaControl: () => {},
      onWindowMinimized: (cb) => { minimizedCb = cb; },
      onReclaimSmtc: () => {}
    },
    playlist: [{ id: 1, title: "Track" }],
    currentIndex: 0,
    isPlaying: true,
    wantsPlayback: true,
    importRunning: false,
    soundPanelActive: false,
    seekProgress: 0,
    audio: { duration: 180, currentTime: 45, paused: false, ended: false },
    $: () => ({ textContent: "" }),
    fmtTime: (s) => `${s}s`,
    syncTitleMarqueePlayback: () => visLog.push("marquee:" + visSandbox.isWindowVisuallyHidden()),
    syncMiniEqMeter: () => visLog.push("minieq:" + visSandbox.isWindowVisuallyHidden()),
    syncPlaybackMotion120: () => visLog.push("motion120:" + visSandbox.isWindowVisuallyHidden()),
    pauseDiscRotation: () => visLog.push("disc:pause"),
    syncDiscRotationTimeline: (playing) => visLog.push("disc:resume:" + playing),
    drawWaveform: () => visLog.push("waveform"),
    updateAmbient: (opts) => visLog.push("ambient:" + Boolean(opts?.instant)),
    applyAdaptiveAccent: () => visLog.push("accent"),
    updateArtDisplay: (opts) => visLog.push("art:" + Boolean(opts?.instant)),
    renderMiniQueue: () => visLog.push("queue"),
    updateTrackInfoCard: () => visLog.push("info"),
    syncMediaSession: () => visLog.push("smtc")
  };
  vm.runInNewContext(visSection, visSandbox, { filename: "pip-runtime-visibility.js" });
  assert.equal(typeof minimizedCb, "function", "onWindowMinimized listener bound");
  minimizedCb(true);
  assert.equal(visSandbox.gpWindowHidden, true);
  assert.equal(hiddenClasses.has("gp-window-hidden"), true, "body gets gp-window-hidden class while minimized");
  assert.ok(visLog.includes("disc:pause") && visLog.includes("minieq:true") && visLog.includes("motion120:true") && visLog.includes("marquee:true"));
  visLog.length = 0;
  minimizedCb(false);
  assert.equal(visSandbox.gpWindowHidden, false);
  assert.equal(hiddenClasses.has("gp-window-hidden"), false, "gp-window-hidden cleared on restore");
  assert.equal(visSandbox.gpDeferredVisualSync, false, "deferred track visuals flushed on restore");
  assert.ok(visLog.includes("ambient:true") && visLog.includes("art:true") && visLog.includes("waveform") && visLog.includes("disc:resume:true"));

  console.log("  PASS: Main-process F9/F10/F11 globalShortcut (SMTC/AVRCP-safe), SMTC priority guard, minimize/hide visual pause, and powerSaveBlocker");
}

function testSmtcReclaimPlayingAndPaused() {
  const pip = readSource("src/services/pip-runtime.js");
  const reclaimSection = section(pip, "  let smtcReclaimAudio=null,", "\n  const functionKeyAction=");

  const stateLog = [];
  const syncCalls = [];
  const audioEvents = [];
  let timerCb = null;

  class FakeAudio {
    constructor(url) {
      this.src = url;
      this.currentTime = 0;
    }
    setAttribute() {}
    play() { audioEvents.push("play"); return Promise.resolve(); }
    pause() { audioEvents.push("pause"); }
  }

  const sandbox = {
    Audio: FakeAudio,
    Blob: class FakeBlob { constructor(parts, opts) { this.parts = parts; this.opts = opts; } },
    URL: { createObjectURL: () => "blob:silent-wav" },
    document: { body: { appendChild: () => {} } },
    navigator: {
      mediaSession: {
        _state: "playing",
        get playbackState() { return this._state; },
        set playbackState(v) { this._state = v; stateLog.push(v); }
      }
    },
    playlist: [{ id: 1, title: "Track A", artist: "Artist A" }],
    currentIndex: 0,
    isPlaying: true,
    wantsPlayback: true,
    syncMediaSessionMetadata: () => {},
    syncMediaSession: (opts) => {
      syncCalls.push(opts);
      sandbox.navigator.mediaSession.playbackState = opts.playing ? "playing" : "paused";
    },
    setTimeout: (fn) => { timerCb = fn; return 42; },
    clearTimeout: () => { timerCb = null; }
  };

  vm.runInNewContext(
    `${reclaimSection}\nglobalThis.api = { reclaimMediaSessionFocus, setPlaying: (v) => { isPlaying = v; wantsPlayback = v; } };`,
    sandbox,
    { filename: "pip-runtime-reclaim.js" }
  );

  // 1. While actively playing: emits Paused -> Playing SMTC edge without touching silent helper audio
  sandbox.api.reclaimMediaSessionFocus();
  assert.deepEqual(stateLog, ["paused"], "playing reclaim starts with a paused edge");
  assert.equal(audioEvents.length, 0, "playing reclaim does not spin up silent helper audio");
  assert.equal(typeof timerCb, "function");
  timerCb();
  assert.deepEqual(stateLog, ["paused", "playing"], "playing reclaim finishes back on playing");
  assert.equal(syncCalls.at(-1).playing, true);

  // 2. While paused: plays 6.5s silent helper audio briefly and restores paused state
  stateLog.length = 0;
  sandbox.api.setPlaying(false);
  sandbox.api.reclaimMediaSessionFocus();
  assert.deepEqual(stateLog, ["playing"]);
  assert.deepEqual(audioEvents, ["play"]);
  return Promise.resolve().then(() => {
    assert.equal(typeof timerCb, "function");
    timerCb();
    assert.deepEqual(audioEvents, ["play", "pause"]);
    assert.equal(stateLog.at(-1), "paused");
    console.log("  PASS: SMTC reclaim (playing Paused->Playing edge & paused silent helper pulse)");
  });
}

(async () => {
  testRendererMediaSessionUpdatesSynchronouslyWhileMinimized();
  testRendererHotkeysAndDebounce();
  testPrePlayAndPauseResumeToggleCycles();
  await testMainProcessHotkeysAndLifecycle();
  await testSmtcReclaimPlayingAndPaused();
  console.log("PASS media session & global hotkey regression tests");
})().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
