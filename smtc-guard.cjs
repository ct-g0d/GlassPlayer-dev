'use strict';

/* Lightweight Windows 11 SMTC priority guard (pure in-process koffi -> combase.dll WinRT,
   zero child processes, zero visible windows). While Glass Player is open, watches which app
   holds Windows' GlobalSystemMediaTransportControls CurrentSession; whenever another app
   (such as a browser playing YouTube) steals SMTC, invokes onStolen() so Glass Player can
   re-claim Windows media / Bluetooth AVRCP controls. Stops cleanly when Glass Player closes. */

function guid(text) {
  const hex = text.replace(/-/g, '');
  const buf = Buffer.alloc(16);
  buf.writeUInt32LE(parseInt(hex.slice(0, 8), 16), 0);
  buf.writeUInt16LE(parseInt(hex.slice(8, 12), 16), 4);
  buf.writeUInt16LE(parseInt(hex.slice(12, 16), 16), 6);
  Buffer.from(hex.slice(16), 'hex').copy(buf, 8);
  return buf;
}

const IID_MANAGER_STATICS = guid('2050c4ee-11a0-57de-aed7-c97c70338245');
const IID_IASYNC_INFO = guid('00000036-0000-0000-C000-000000000046');

let winrtApi;
function loadWinRT() {
  if (winrtApi !== undefined) return winrtApi;
  if (process.platform !== 'win32') {
    winrtApi = null;
    return null;
  }
  try {
    const koffi = require('koffi');
    const combase = koffi.load('combase.dll');
    const protos = new Map();
    const releaseProto = koffi.proto('uint32_t __stdcall GpSmtc_Release(void *self)');

    function vcall(obj, index, name, args, ...vals) {
      if (!protos.has(name)) {
        protos.set(name, koffi.proto(`int __stdcall GpSmtc_${name}(void *self${args ? ', ' + args : ''})`));
      }
      const vtable = koffi.decode(obj, 'void *');
      const fn = koffi.decode(vtable, index * 8, 'void *');
      return koffi.call(fn, protos.get(name), obj, ...vals);
    }

    function release(obj) {
      if (!obj) return;
      try {
        const vtable = koffi.decode(obj, 'void *');
        const fn = koffi.decode(vtable, 16, 'void *');
        koffi.call(fn, releaseProto, obj);
      } catch {}
    }

    winrtApi = {
      RoInitialize: combase.func('int __stdcall RoInitialize(int initType)'),
      WindowsCreateString: combase.func('int __stdcall WindowsCreateString(const char16_t *src, uint32_t len, _Out_ void **hstr)'),
      WindowsDeleteString: combase.func('int __stdcall WindowsDeleteString(void *hstr)'),
      WindowsGetStringRawBuffer: combase.func('const char16_t * __stdcall WindowsGetStringRawBuffer(void *hstr, _Out_ uint32_t *len)'),
      RoGetActivationFactory: combase.func('int __stdcall RoGetActivationFactory(void *activatableClassId, void *iid, _Out_ void **factory)'),
      vcall,
      release
    };
  } catch {
    winrtApi = null;
  }
  return winrtApi;
}

async function acquireSessionManager(api) {
  try { api.RoInitialize(1); } catch {}
  const clsName = 'Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager';
  const hstr = [null];
  if (api.WindowsCreateString(clsName, clsName.length, hstr) < 0 || !hstr[0]) return null;
  const factory = [null];
  const hrFactory = api.RoGetActivationFactory(hstr[0], IID_MANAGER_STATICS, factory);
  api.WindowsDeleteString(hstr[0]);
  if (hrFactory < 0 || !factory[0]) return null;

  const asyncOp = [null];
  const hrReq = api.vcall(factory[0], 6, 'RequestAsync', '_Out_ void **op', asyncOp);
  api.release(factory[0]);
  if (hrReq < 0 || !asyncOp[0]) return null;

  const asyncInfo = [null];
  const hrQi = api.vcall(asyncOp[0], 0, 'QueryInterface', 'void *iid, _Out_ void **out', IID_IASYNC_INFO, asyncInfo);
  if (hrQi < 0 || !asyncInfo[0]) {
    api.release(asyncOp[0]);
    return null;
  }

  const status = [0];
  for (let i = 0; i < 60; i++) {
    api.vcall(asyncInfo[0], 7, 'GetStatus', '_Out_ int *st', status);
    if (status[0] !== 0) break;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  api.release(asyncInfo[0]);

  if (status[0] !== 1) {
    api.release(asyncOp[0]);
    return null;
  }

  const mgr = [null];
  const hrRes = api.vcall(asyncOp[0], 8, 'GetResults', '_Out_ void **mgr', mgr);
  api.release(asyncOp[0]);
  if (hrRes < 0 || !mgr[0]) return null;
  return mgr[0];
}

function readCurrentSessionAumid(api, mgr) {
  const cur = [null];
  const hr = api.vcall(mgr, 6, 'GetCurrentSession', '_Out_ void **sess', cur);
  if (hr < 0 || !cur[0]) return null;
  let aumid = null;
  try {
    const hstr = [null];
    if (api.vcall(cur[0], 6, 'GetAumid', '_Out_ void **h', hstr) >= 0 && hstr[0]) {
      const len = [0];
      aumid = api.WindowsGetStringRawBuffer(hstr[0], len) || '';
      api.WindowsDeleteString(hstr[0]);
    }
  } finally {
    api.release(cur[0]);
  }
  return aumid;
}

function createSmtcPriorityGuard({ targetAumid = 'MacX.Planner', intervalMs = 1200, cooldownMs = 2400, maxAttemptsPerTakeover = 2, onStolen } = {}) {
  let active = false;
  let timer = null;
  let mgr = null;
  let api = null;
  let lastExternalKey = null;
  let attemptsForCurrentExternal = 0;
  let lastReclaimAt = 0;

  const targetNorm = String(targetAumid || '').toLowerCase();

  function tick() {
    if (!active || !mgr || !api) return;
    let current = null;
    try {
      current = readCurrentSessionAumid(api, mgr);
    } catch {
      return;
    }
    const currentNorm = String(current || '').toLowerCase();
    if (currentNorm && targetNorm && currentNorm === targetNorm) {
      lastExternalKey = null;
      attemptsForCurrentExternal = 0;
      return;
    }
    const key = currentNorm || '<none>';
    if (key !== lastExternalKey) {
      lastExternalKey = key;
      attemptsForCurrentExternal = 0;
    }
    const now = Date.now();
    if (attemptsForCurrentExternal >= maxAttemptsPerTakeover) return;
    if (now - lastReclaimAt < cooldownMs) return;
    attemptsForCurrentExternal++;
    lastReclaimAt = now;
    try { onStolen?.(current); } catch {}
  }

  function start() {
    if (active) return;
    api = loadWinRT();
    if (!api) return;
    active = true;
    lastExternalKey = null;
    attemptsForCurrentExternal = 0;
    lastReclaimAt = 0;
    acquireSessionManager(api).then((acquired) => {
      if (!active) {
        if (acquired) api.release(acquired);
        return;
      }
      if (!acquired) {
        active = false;
        return;
      }
      mgr = acquired;
      tick();
      timer = setInterval(tick, Math.max(500, Number(intervalMs) || 1200));
      if (typeof timer.unref === 'function') timer.unref();
    }).catch(() => {
      active = false;
    });
  }

  function stop() {
    active = false;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (mgr && api) {
      api.release(mgr);
      mgr = null;
    }
    lastExternalKey = null;
    attemptsForCurrentExternal = 0;
  }

  function resetBackoff() {
    lastExternalKey = null;
    attemptsForCurrentExternal = 0;
  }

  return { start, stop, resetBackoff };
}

module.exports = { createSmtcPriorityGuard };
