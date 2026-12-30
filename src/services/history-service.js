  /* ================= listening history tracking ================= */
  let historyStoreCache=null,historyStoreRevision=0,visibleHistoryRefreshTimer=0,lastVisibleHistoryRefreshAt=0;
  let historyPersistenceTimer=0,historyPersistenceIdle=0,historyStoreDirty=false;
  function loadHistoryStore(){
    if(historyStoreCache)return historyStoreCache;
    try{ historyStoreCache=JSON.parse(GPBrowserStorage.getLocal("glassPlayerHistory")) || {songs:{},daily:{}}; }
    catch(e){ historyStoreCache={songs:{},daily:{}}; }
    return historyStoreCache;
  }
  function persistHistoryStoreNow(store=historyStoreCache){
    clearTimeout(historyPersistenceTimer);historyPersistenceTimer=0;
    if(historyPersistenceIdle&&"cancelIdleCallback" in window)cancelIdleCallback(historyPersistenceIdle);
    historyPersistenceIdle=0;
    if(!store||!historyStoreDirty)return;
    try{GPBrowserStorage.setLocal("glassPlayerHistory",JSON.stringify(store));historyStoreDirty=false;}catch(e){}
  }
  function scheduleHistoryPersistence(){
    if(historyPersistenceTimer||historyPersistenceIdle)return;
    historyPersistenceTimer=setTimeout(()=>{
      historyPersistenceTimer=0;
      if("requestIdleCallback" in window)historyPersistenceIdle=requestIdleCallback(()=>{historyPersistenceIdle=0;persistHistoryStoreNow();},{timeout:5000});
      else persistHistoryStoreNow();
    },24000);
  }
  function saveHistoryStore(store,immediate=false){
    historyStoreCache=store;historyStoreRevision+=1;historyRenderedSignatures.clear();
    historyStoreDirty=true;
    if(immediate)persistHistoryStoreNow(store);else scheduleHistoryPersistence();
    scheduleVisibleHistoryRefresh();
  }

  function spectrumHistoryKey(track){return track?.spectrumId||track?.audioEssenceKey||trackKey(track);}
  function bindHistoryIdentityBeforeMetadataChange(track){
    const store=loadHistoryStore(),stable=spectrumHistoryKey(track),legacy=trackKey(track);if(stable===legacy||!store.songs[legacy])return;
    if(store.songs[stable])mergeHistoryEntries(store.songs[stable],store.songs[legacy]);else store.songs[stable]=store.songs[legacy];delete store.songs[legacy];
    ensureSongEntry(store,stable,track);saveHistoryStore(store);
  }
  function normalizeHistoryToken(value){return String(value||"").normalize("NFKC").toLocaleLowerCase().replace(/\([^)]*\)|\[[^\]]*\]/g,"").replace(/[\s\p{P}\p{S}]+/gu,"");}
  function normalizeHistoryExactToken(value){return String(value||"").normalize("NFKC").toLocaleLowerCase().replace(/\s*(?:\(\d+\)|\[\d+\]|副本|copy)\s*$/i,"").replace(/[\s\p{P}\p{S}]+/gu,"");}
  function meaningfulParsedArtist(parsed){const token=normalizeHistoryExactToken(parsed?.artist);return token&&token!=="未知艺人"&&token!=="unknownartist"?parsed.artist:null;}
  function historyIdentityCandidates(track,existingEntry=null){
    const parsed=parseName(track?.name||track?.file?.name||""),versions=track?.metadataVersions||{};
    const parsedBefore=versions.before?.fileName?parseName(versions.before.fileName):null;
    const parsedAfter=versions.after?.fileName?parseName(versions.after.fileName):null;
    const artists=new Set([track?.artist,meaningfulParsedArtist(parsed),meaningfulParsedArtist(parsedBefore),meaningfulParsedArtist(parsedAfter),...(track?.identityLinks?.artistAliases||[]),...(existingEntry?.identity?.artistAliases||[]),versions.before?.metadata?.artist,versions.after?.metadata?.artist]);
    const titles=new Set([track?.title,parsed?.title,parsedBefore?.title,parsedAfter?.title,...(track?.identityLinks?.titleAliases||[]),...(existingEntry?.identity?.titleAliases||[]),versions.before?.metadata?.title,versions.after?.metadata?.title]);
    return {artists:new Set([...artists].map(normalizeHistoryExactToken).filter(Boolean)),titles:new Set([...titles].map(normalizeHistoryExactToken).filter(Boolean))};
  }
  function artistsCompatible(trackArtists,entryArtists){
    for(const artist of entryArtists){
      if(trackArtists.has(artist))return true;
      if(artist.length<2||artist==="未知艺人"||artist==="unknownartist")continue;
      for(const candidate of trackArtists){
        if(candidate.length>=2&&candidate!=="未知艺人"&&candidate!=="unknownartist"&&(artist.includes(candidate)||candidate.includes(artist)))return true;
      }
    }
    return false;
  }
  function trackHistoryIds(track){
    return new Set([spectrumHistoryKey(track),track?.spectrumId,track?.audioEssenceKey,track?.contentKey,...(track?.legacyContentKeys||[])].filter(Boolean));
  }
  function findMatchingHistoryEntryKeys(store,track,ownedStableKeys=null,uniqueTitleOwners=null){
    const songs=store?.songs||{};
    const stable=spectrumHistoryKey(track),legacy=trackKey(track),trackIds=trackHistoryIds(track);
    const candidates=historyIdentityCandidates(track,songs[stable]||null);
    const matches=[];
    const add=key=>{if(key&&Object.prototype.hasOwnProperty.call(songs,key)&&!matches.includes(key))matches.push(key);};
    add(stable);add(legacy);
    for(const [key,entry] of Object.entries(songs)){
      if(!entry||matches.includes(key))continue;
      const identity=entry.identity||{};
      const entryIds=[key,identity.spectrumId,identity.audioEssenceKey,entry.spectrumId,...(identity.legacyContentKeys||[])].filter(Boolean);
      if(entryIds.some(id=>trackIds.has(id))){add(key);continue;}
      const ownedByOther=ownedStableKeys&&key!==stable&&(ownedStableKeys.has(key)||(identity.spectrumId&&ownedStableKeys.has(identity.spectrumId)&&!trackIds.has(identity.spectrumId)));
      if(ownedByOther)continue;
      const keyParts=key.includes("||")?key.split("||"):[];
      const entryArtists=[entry.artist,keyParts[0],...(identity.artistAliases||[])].map(normalizeHistoryExactToken).filter(Boolean);
      const entryTitles=[entry.title,keyParts.slice(1).join("||"),...(identity.titleAliases||[])].map(normalizeHistoryExactToken).filter(Boolean);
      if(!entryTitles.some(title=>candidates.titles.has(title)))continue;
      if(artistsCompatible(candidates.artists,entryArtists)){add(key);continue;}
      const isLegacyEntry=!key.startsWith("gpsid:")&&!identity.spectrumId&&!entry.spectrumId;
      const durationOk=!(Number(entry.duration)>0&&Number(track?.duration)>0)||Math.abs(Number(entry.duration)-Number(track.duration))<=5;
      if(isLegacyEntry&&uniqueTitleOwners&&durationOk&&entryTitles.some(title=>uniqueTitleOwners.get(title)===stable))add(key);
    }
    return matches;
  }
  function findHistoryEntryKey(store,track){
    const stable=spectrumHistoryKey(track),legacy=trackKey(track);if(store.songs[stable])return stable;if(store.songs[legacy])return legacy;
    return findMatchingHistoryEntryKeys(store,track)[0]||null;
  }
  function mergeHistoryEntries(target,source){
    if(!source||target===source)return target;
    const targetHasDated=Object.values(target.dailyPlays||{}).some(count=>(Number(count)||0)>0);
    const sourceHasDated=Object.values(source.dailyPlays||{}).some(count=>(Number(count)||0)>0);
    const targetLegacyDaily=target.legacyDailySeconds&&Object.keys(target.legacyDailySeconds).length?target.legacyDailySeconds:(!targetHasDated&&Object.keys(target.daily||{}).length?{...target.daily}:null);
    const sourceLegacyDaily=source.legacyDailySeconds&&Object.keys(source.legacyDailySeconds).length?source.legacyDailySeconds:(!sourceHasDated&&Object.keys(source.daily||{}).length?{...source.daily}:null);
    const sourceUndated=source.daily?(Number(source.legacyUndatedSeconds)||0):(Number(source.totalSeconds)||0);
    if(!target.daily){
      target.daily={};
      target.legacyUndatedSeconds=(Number(target.legacyUndatedSeconds)||0)+(Number(target.totalSeconds)||0);
    }
    if(sourceUndated>0)target.legacyUndatedSeconds=(Number(target.legacyUndatedSeconds)||0)+sourceUndated;
    target.playCount=(target.playCount||0)+(source.playCount||0);target.totalSeconds=(target.totalSeconds||0)+(source.totalSeconds||0);
    target.daily=target.daily||{};Object.entries(source.daily||{}).forEach(([day,seconds])=>target.daily[day]=(target.daily[day]||0)+(Number(seconds)||0));
    target.dailyPlays=target.dailyPlays||{};Object.entries(source.dailyPlays||{}).forEach(([day,count])=>target.dailyPlays[day]=(target.dailyPlays[day]||0)+(Number(count)||0));
    if(targetLegacyDaily||sourceLegacyDaily){
      const mergedLegacyDaily={...(targetLegacyDaily||{})};
      Object.entries(sourceLegacyDaily||{}).forEach(([day,seconds])=>mergedLegacyDaily[day]=(mergedLegacyDaily[day]||0)+(Number(seconds)||0));
      target.legacyDailySeconds=mergedLegacyDaily;
    }
    const datedPlays=Object.values(target.dailyPlays).reduce((sum,count)=>sum+(Number(count)||0),0);
    target.legacyUndatedPlayCount=Math.max(0,(Number(target.playCount)||0)-datedPlays);
    target.duration=Number(target.duration)||Number(source.duration)||0;
    target.album=target.album||source.album||null;
    target.genre=target.genre||source.genre||null;
    target.identity=target.identity||{};const sourceIdentity=source.identity||{};
    target.identity.artistAliases=Array.from(new Set([...(target.identity.artistAliases||[]),...(sourceIdentity.artistAliases||[]),source.artist].filter(Boolean)));
    target.identity.titleAliases=Array.from(new Set([...(target.identity.titleAliases||[]),...(sourceIdentity.titleAliases||[]),source.title].filter(Boolean)));
    target.identity.genreSnapshots=Array.from(new Set([...(target.identity.genreSnapshots||[]),...(sourceIdentity.genreSnapshots||[]),source.genre].filter(Boolean)));
    target.identity.spectrumId=target.identity.spectrumId||sourceIdentity.spectrumId||source.spectrumId||null;
    target.identity.audioEssenceKey=target.identity.audioEssenceKey||sourceIdentity.audioEssenceKey||null;
    target.identity.legacyContentKeys=Array.from(new Set([...(target.identity.legacyContentKeys||[]),...(sourceIdentity.legacyContentKeys||[])].filter(Boolean)));
    return target;
  }

  function ensureSongEntry(store, key, t){
    const legacyKey=trackKey(t);
    if(key!==legacyKey&&store.songs[legacyKey]){
      if(store.songs[key])mergeHistoryEntries(store.songs[key],store.songs[legacyKey]);else store.songs[key]=store.songs[legacyKey];
      delete store.songs[legacyKey];
    }
    if(!store.songs[key]) store.songs[key] = {artist:t.artist, title:t.title, playCount:0, totalSeconds:0, daily:{},dailyPlays:{}};
    const entry = store.songs[key];
    if(!entry.daily){
      // Legacy totals have no trustworthy date. Never fabricate activity for today.
      entry.daily = {};
      entry.legacyUndatedSeconds = Number(entry.totalSeconds)||0;
    }
    entry.dailyPlays=entry.dailyPlays||{};
    if(!Number.isFinite(Number(entry.legacyUndatedPlayCount))){
      const datedPlays=Object.values(entry.dailyPlays).reduce((sum,count)=>sum+(Number(count)||0),0);
      entry.legacyUndatedPlayCount=Math.max(0,(Number(entry.playCount)||0)-datedPlays);
    }
    const hasDatedPlays=Object.values(entry.dailyPlays).some(count=>(Number(count)||0)>0);
    if(!hasDatedPlays&&!entry.legacyDailySeconds&&Object.keys(entry.daily).length)entry.legacyDailySeconds={...entry.daily};
    const versions=t.metadataVersions||{};
    entry.identity=entry.identity||{spectrumId:t.spectrumId||t.audioEssenceKey||null,canonicalArtistId:null,artistAliases:[],titleAliases:[],genreSnapshots:[]};
    entry.identity.spectrumId=t.spectrumId||t.audioEssenceKey||entry.identity.spectrumId||null;
    entry.identity.audioEssenceKey=t.audioEssenceKey||entry.identity.audioEssenceKey||entry.identity.spectrumId||null;
    entry.identity.legacyContentKeys=Array.from(new Set([...(entry.identity.legacyContentKeys||[]),...(t.legacyContentKeys||[])].filter(id=>id&&id!==key)));
    entry.identity.artistAliases=Array.from(new Set([...(entry.identity.artistAliases||[]),entry.artist,t.artist,...(t.identityLinks?.artistAliases||[]),versions.before?.metadata?.artist,versions.after?.metadata?.artist].filter(Boolean)));
    entry.identity.titleAliases=Array.from(new Set([...(entry.identity.titleAliases||[]),entry.title,t.title,...(t.identityLinks?.titleAliases||[]),versions.before?.metadata?.title,versions.after?.metadata?.title].filter(Boolean)));
    entry.identity.genreSnapshots=Array.from(new Set([...(entry.identity.genreSnapshots||[]),t.genre].filter(Boolean)));
    entry.artist=t.artist;entry.title=t.title;entry.album=t.album||entry.album||null;entry.genre=t.genre||entry.genre||null;entry.duration=Number(t.duration)||Number(entry.duration)||0;
    return entry;
  }
  function syncHistoryMetadataForPlaylist(){
    const store=loadHistoryStore();let changed=false;
    const ownedStableKeys=new Set(),uniqueTitleOwners=new Map();
    playlist.forEach(t=>{
      const stable=spectrumHistoryKey(t);if(!stable)return;
      ownedStableKeys.add(stable);
      const {titles}=historyIdentityCandidates(t,store.songs?.[stable]||null);
      titles.forEach(title=>{
        if(!uniqueTitleOwners.has(title))uniqueTitleOwners.set(title,stable);
        else if(uniqueTitleOwners.get(title)!==stable)uniqueTitleOwners.set(title,null);
      });
    });
    playlist.forEach(t=>{
      const key=spectrumHistoryKey(t),matchedKeys=findMatchingHistoryEntryKeys(store,t,ownedStableKeys,uniqueTitleOwners);
      if(!matchedKeys.length)return;
      const before=JSON.stringify(store.songs[key]||null);
      matchedKeys.forEach(sourceKey=>{
        if(sourceKey===key)return;
        if(store.songs[key])mergeHistoryEntries(store.songs[key],store.songs[sourceKey]);
        else store.songs[key]=store.songs[sourceKey];
        delete store.songs[sourceKey];
        changed=true;
      });
      const entry=ensureSongEntry(store,key,t);
      entry.artist=t.artist;entry.title=t.title;entry.album=t.album||entry.album||null;entry.genre=t.genre||entry.genre||null;
      if(before!==JSON.stringify(entry))changed=true;
    });
    if(changed){
      invalidateHistoryTrackIndex();
      saveHistoryStore(store,true);
      if($(".view[data-view=\"history\"]")?.classList.contains("active"))scheduleHistoryRender();
    }
  }
  function flushHistory(forcePersist=false){
    if(!listeningKey) return;
    const delta = Math.max(0, audio.currentTime - lastTimeMark);
    lastTimeMark = audio.currentTime;
    if(delta <= 0 || delta > 5) return; // guard against seeks/jumps
    const store = loadHistoryStore();
    const t = playlist[currentIndex];
    if(!t) return;
    const day = todayKey();
    if(typeof studyModeActive!=="undefined"&&studyModeActive){
      store.study = store.study && typeof store.study === "object" ? store.study : { totalSeconds: 0, daily: {} };
      store.study.daily = store.study.daily || {};
      store.study.daily[day] = (store.study.daily[day] || 0) + delta;
      store.study.totalSeconds = (store.study.totalSeconds || 0) + delta;
      saveHistoryStore(store, forcePersist);
      return;
    }
    const entry = ensureSongEntry(store, listeningKey, t);
    entry.daily[day] = (entry.daily[day]||0) + delta;
    entry.totalSeconds = (entry.totalSeconds||0) + delta;
    store.daily[day] = (store.daily[day]||0) + delta;
    store.hourly=store.hourly||{};store.hourly[day]=store.hourly[day]||{};
    const hour=String(new Date().getHours()).padStart(2,"0");
    store.hourly[day][hour]=(store.hourly[day][hour]||0)+delta;
    saveHistoryStore(store,forcePersist);
    ctNodeQueueListening(t, delta, false, forcePersist);
  }
  function incrementPlayCount(){
    if(!listeningKey||(typeof studyModeActive!=="undefined"&&studyModeActive)) return;
    const store = loadHistoryStore();
    const t = playlist[currentIndex];
    if(!t) return;
    const entry = ensureSongEntry(store, listeningKey, t);
    entry.playCount += 1;
    const day=todayKey();
    entry.dailyPlays[day]=(entry.dailyPlays[day]||0)+1;
    saveHistoryStore(store);
    if($(".view[data-view=\"library\"]")?.classList.contains("active")&&typeof syncLibraryPlayCountsUI==="function")syncLibraryPlayCountsUI();
    ctNodeQueueListening(t, 0, true, true);
  }

  /* ================= CT Node multi-device additive auto-sync (30m + offline queue) ================= */
  const CTNODE_SYNC_BASE="http://127.0.0.1:38472";
  const CTNODE_DEVICE_ID="nexus-desktop";
  const CTNODE_DEVICE_NAME="Nexus Desktop";
  const CTNODE_DEVICE_PLATFORM="nexus-desktop";
  const CTNODE_AUTO_SYNC_MS=30*60*1000;
  const CTNODE_OUTBOX_KEY="glassPlayerCtNodeOutbox";
  const CTNODE_SYNC_META_KEY="glassPlayerCtNodeSyncMeta";
  const CTNODE_MAX_OUTBOX=500;
  const CTNODE_BATCH_SIZE=100;
  let ctNodePending=null,ctNodeSyncing=null,ctNodeLastDevicesRange="",ctNodeLastDevicesAt=0,ctNodeDeviceReqId=0,ctNodeLastPayload=null,ctNodeLastLocalTotal=0,ctNodeLastError="";

  function ctNodeReadOutbox(){
    try{
      const raw=GPBrowserStorage.getLocal(CTNODE_OUTBOX_KEY);
      const list=raw?JSON.parse(raw):[];
      return Array.isArray(list)?list.filter(ev=>ev&&typeof ev==="object"&&ev.title):[];
    }catch(e){return [];}
  }
  function ctNodeWriteOutbox(list){
    const safe=Array.isArray(list)?list.slice(-CTNODE_MAX_OUTBOX):[];
    try{GPBrowserStorage.setLocal(CTNODE_OUTBOX_KEY,JSON.stringify(safe));}catch(e){}
    return safe;
  }
  function ctNodeReadSyncMeta(){
    try{
      const raw=GPBrowserStorage.getLocal(CTNODE_SYNC_META_KEY);
      const obj=raw?JSON.parse(raw):null;
      return obj&&typeof obj==="object"?obj:{lastSyncedAt:0};
    }catch(e){return {lastSyncedAt:0};}
  }
  function ctNodeWriteSyncMeta(patch){
    const next={...ctNodeReadSyncMeta(),...(patch||{})};
    try{GPBrowserStorage.setLocal(CTNODE_SYNC_META_KEY,JSON.stringify(next));}catch(e){}
    return next;
  }
  function ctNodeCommitPendingToOutbox(force=false){
    const item=ctNodePending;
    if(!item)return 0;
    if(!force&&item.seconds<3&&!item.completed)return 0;
    if(item.seconds<1&&!item.completed){ctNodePending=null;return 0;}
    ctNodePending=null;
    const secs=Math.round(Math.max(0,item.seconds)*10)/10;
    const ts=Date.now();
    const eventKey=`${CTNODE_DEVICE_ID}:${item.artist}|${item.title}:${ts}:${Math.round(secs*10)}`;
    const outbox=ctNodeReadOutbox();
    outbox.push({
      artist:item.artist,
      title:item.title,
      album:item.album,
      seconds:secs,
      completed:Boolean(item.completed),
      ts,
      eventKey,
      deviceId:CTNODE_DEVICE_ID,
      deviceName:CTNODE_DEVICE_NAME,
      platform:CTNODE_DEVICE_PLATFORM
    });
    ctNodeWriteOutbox(outbox);
    return outbox.length;
  }
  function ctNodeQueueListening(track,deltaSec,completed,commitNow=false){
    if(!track||(!deltaSec&&!completed))return;
    const artist=String(track.artist||"").trim()||"Unknown Artist";
    const title=String(track.title||track.name||"").trim();
    if(!title)return;
    const album=String(track.album||"").trim();
    const key=`${artist}||${title}`;
    if(ctNodePending&&ctNodePending.key!==key)ctNodeCommitPendingToOutbox(true);
    if(!ctNodePending)ctNodePending={key,artist,title,album,seconds:0,completed:false};
    if(deltaSec>0)ctNodePending.seconds+=deltaSec;
    if(completed)ctNodePending.completed=true;
    if(commitNow||completed||ctNodePending.seconds>=30){
      ctNodeCommitPendingToOutbox(Boolean(commitNow||completed));
    }
  }
  async function ctNodeFlushOutbox({reason="auto",keepalive=false,pullDisk=false}={}){
    ctNodeCommitPendingToOutbox(true);
    if(keepalive){
      const outbox=ctNodeReadOutbox();
      if(!outbox.length)return false;
      const chunk=outbox.slice(0,CTNODE_BATCH_SIZE);
      try{
        fetch(`${CTNODE_SYNC_BASE}/api/music/history`,{
          method:"POST",
          headers:{"Content-Type":"application/json"},
          keepalive:true,
          body:JSON.stringify({
            action:"syncBatch",
            deviceId:CTNODE_DEVICE_ID,
            deviceName:CTNODE_DEVICE_NAME,
            platform:CTNODE_DEVICE_PLATFORM,
            events:chunk
          })
        }).then(res=>{
          if(!res.ok)return;
          const keys=new Set(chunk.map(ev=>ev.eventKey));
          ctNodeWriteOutbox(ctNodeReadOutbox().filter(ev=>!keys.has(ev.eventKey)));
          ctNodeWriteSyncMeta({lastSyncedAt:Date.now()});
        }).catch(()=>{});
      }catch(e){}
      return true;
    }
    if(ctNodeSyncing)return ctNodeSyncing;
    ctNodeSyncing=(async()=>{
      let pushed=0;
      let ok=true;
      try{
        while(true){
          const outbox=ctNodeReadOutbox();
          if(!outbox.length)break;
          const chunk=outbox.slice(0,CTNODE_BATCH_SIZE);
          const res=await fetch(`${CTNODE_SYNC_BASE}/api/music/history`,{
            method:"POST",
            headers:{"Content-Type":"application/json"},
            cache:"no-store",
            body:JSON.stringify({
              action:"syncBatch",
              deviceId:CTNODE_DEVICE_ID,
              deviceName:CTNODE_DEVICE_NAME,
              platform:CTNODE_DEVICE_PLATFORM,
              events:chunk
            })
          });
          if(!res.ok)throw new Error(`HTTP ${res.status}`);
          const payload=await res.json().catch(()=>null);
          if(payload&&payload.ok===false)throw new Error(payload.error||"Sync rejected");
          const ackKeys=new Set(chunk.map(ev=>ev.eventKey));
          ctNodeWriteOutbox(ctNodeReadOutbox().filter(ev=>!ackKeys.has(ev.eventKey)));
          pushed+=chunk.length;
        }
        ctNodeLastError="";
        if(pushed>0||reason==="manual"||reason==="timer"||reason==="online"){
          ctNodeWriteSyncMeta({lastSyncedAt:Date.now()});
        }
      }catch(err){
        ok=false;
        ctNodeLastError=String(err?.message||"Offline");
      }
      if(pullDisk&&typeof GPDataVault!=="undefined"&&typeof GPDataVault.checkDiskLocalSync==="function"){
        try{await GPDataVault.checkDiskLocalSync(true);}catch(e){}
      }
      if($(".view[data-view=\"history\"]")?.classList.contains("active")){
        const activeRange=$("#rangeSeg button.active")?.dataset.r||"month";
        ctNodeLastDevicesAt=0;
        refreshCtNodeDevices(activeRange,ctNodeLastLocalTotal);
      }
      return ok;
    })().finally(()=>{ctNodeSyncing=null;});
    return ctNodeSyncing;
  }
  if(typeof window!=="undefined"&&typeof window.addEventListener==="function"){
    window.addEventListener("gp:disk-history-synced",()=>{
      historyStoreCache=null;
      historyStoreRevision+=1;
      historyRenderedSignatures.clear();
      if(playlist.length&&typeof syncHistoryMetadataForPlaylist==="function")syncHistoryMetadataForPlaylist();
      if($(".view[data-view=\"history\"]")?.classList.contains("active"))scheduleHistoryRender();
      if($(".view[data-view=\"library\"]")?.classList.contains("active")&&typeof syncLibraryPlayCountsUI==="function")syncLibraryPlayCountsUI();
    });
    window.addEventListener("online",()=>{void ctNodeFlushOutbox({reason:"online",pullDisk:true});});
    window.addEventListener("pagehide",()=>{void ctNodeFlushOutbox({reason:"pagehide",keepalive:true});});
    window.addEventListener("beforeunload",()=>{void ctNodeFlushOutbox({reason:"unload",keepalive:true});});
    if(typeof setTimeout==="function")setTimeout(()=>{void ctNodeFlushOutbox({reason:"startup",pullDisk:true});},4500);
    if(typeof setInterval==="function")setInterval(()=>{void ctNodeFlushOutbox({reason:"timer",pullDisk:true});},CTNODE_AUTO_SYNC_MS);
  }
  function ctNodePlatformLabel(plat){
    switch(String(plat||"").toLowerCase()){
      case "nexus-desktop":return tr("桌面端","Nexus Desktop");
      case "ios-pwa":return tr("iPhone 应用","iPhone App");
      case "ios-web":return tr("iPhone 浏览器","iPhone Web");
      case "android-pwa":return tr("Android 应用","Android App");
      case "android-web":
      case "android":return "Android";
      case "desktop-web":return tr("网页端","Desktop Web");
      case "legacy":return tr("历史记录","Earlier");
      default:return tr("设备","Device");
    }
  }
  function ctNodeFormatSyncStatus(){
    const queued=ctNodeReadOutbox().length;
    const meta=ctNodeReadSyncMeta();
    if(ctNodeSyncing)return tr("同步中…","Syncing…");
    if(queued>0&&ctNodeLastError)return tr(`离线 · 待同步 ${queued} 条`,`Offline · ${queued} queued`);
    if(queued>0)return tr(`待同步 ${queued} 条 · 30m 自动`,`${queued} queued · 30m auto`);
    if(meta.lastSyncedAt){
      const d=new Date(meta.lastSyncedAt);
      const hh=String(d.getHours()).padStart(2,"0"),mm=String(d.getMinutes()).padStart(2,"0");
      return tr(`30m 自动 · ${hh}:${mm} 已同步`,`30m auto · Synced ${hh}:${mm}`);
    }
    return tr("30m 自动增量同步","30m Additive Sync");
  }
  function ensureCtNodeDeviceCardHost(){
    const pane=$("#historyTimePane");
    if(!pane)return null;
    let host=$("#ctNodeDeviceCard");
    if(!host){
      host=document.createElement("section");
      host.id="ctNodeDeviceCard";
      host.className="history-stat-card glass ct-sync-devices";
      host.style.cssText="margin:12px 0 6px;padding:14px 16px;display:flex;flex-direction:column;gap:10px;";
      const grid=pane.querySelector(".history-summary-grid");
      if(grid&&grid.nextSibling)pane.insertBefore(host,grid.nextSibling);
      else pane.appendChild(host);
    }
    return host;
  }
  function renderCtNodeDevicesCard(payload,localTotalSec){
    const host=ensureCtNodeDeviceCardHost();
    if(!host)return;
    ctNodeLastPayload=payload;
    ctNodeLastLocalTotal=Number(localTotalSec)||0;
    const devices=Array.isArray(payload?.devices)?payload.devices:[];
    const events=Array.isArray(payload?.recentEvents)?payload.recentEvents.slice(0,6):[];
    const queued=ctNodeReadOutbox().length;
    if(!devices.length&&!events.length&&!queued){host.style.display="none";return;}
    host.style.display="flex";
    const remoteTotal=Number(payload?.summary?.totalSeconds)||0;
    if(remoteTotal>localTotalSec+1){
      const statEl=$("#statNumber");
      if(statEl)statEl.textContent=fmtDuration(remoteTotal);
    }
    const rowsHtml=devices.map((d,idx)=>{
      const pct=Math.max(0,Math.min(100,Number(d.sharePct)||0));
      const barColor=idx===0?"var(--accent,#5ca8ff)":"rgba(255,255,255,0.28)";
      const meta=[fmtDuration(Number(d.totalSeconds)||0),d.playCount?`${d.playCount} ${tr("次","plays")}`:"",`${pct.toFixed(1)}%`].filter(Boolean).join(" · ");
      return `<div style="display:flex;flex-direction:column;gap:4px;">`
        +`<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12.5px;">`
        +`<span style="display:inline-flex;align-items:center;gap:6px;min-width:0;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(d.deviceName||ctNodePlatformLabel(d.platform))}<span style="font-size:10.5px;font-weight:500;opacity:0.68;padding:1px 6px;border-radius:999px;border:1px solid rgba(255,255,255,0.14);">${escapeHtml(ctNodePlatformLabel(d.platform))}</span></span>`
        +`<span style="font-variant-numeric:tabular-nums;opacity:0.82;white-space:nowrap;">${escapeHtml(meta)}</span>`
        +`</div>`
        +`<div style="height:5px;border-radius:999px;background:rgba(255,255,255,0.10);overflow:hidden;"><div style="height:100%;width:${pct.toFixed(1)}%;background:${barColor};border-radius:999px;"></div></div>`
        +`</div>`;
    }).join("");
    const evHtml=events.length
      ? `<div style="border-top:1px solid rgba(255,255,255,0.10);padding-top:8px;display:flex;flex-direction:column;gap:4px;">`
        +`<div style="font-size:11px;font-weight:600;opacity:0.62;letter-spacing:0.04em;text-transform:uppercase;">${escapeHtml(tr("最近同步记录","Recent Synced Plays"))}</div>`
        +events.map(ev=>`<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;opacity:0.86;">`
          +`<span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(ev.title||"Unknown")} <span style="opacity:0.62;">— ${escapeHtml(ev.artist||"")}</span></span>`
          +`<span style="flex:none;font-size:11px;font-variant-numeric:tabular-nums;opacity:0.75;">${escapeHtml(ev.deviceName||ctNodePlatformLabel(ev.platform))} · ${escapeHtml(fmtDuration(Number(ev.seconds)||0))}</span>`
          +`</div>`).join("")
        +`</div>`
      : "";
    host.innerHTML=`<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">`
      +`<span class="history-stat-label" style="margin:0;">${escapeHtml(tr("多设备听歌来源","Listening by Device"))}</span>`
      +`<span style="display:inline-flex;align-items:center;gap:8px;font-size:11.5px;opacity:0.82;font-variant-numeric:tabular-nums;">`
      +`<span>${escapeHtml(ctNodeFormatSyncStatus())}</span>`
      +`<button type="button" id="ctNodeSyncNowBtn" style="font:inherit;font-size:11px;padding:2px 8px;border-radius:999px;border:1px solid rgba(255,255,255,0.18);background:rgba(255,255,255,0.08);color:inherit;cursor:pointer;">${escapeHtml(tr("立即同步","Sync Now"))}</button>`
      +`</span>`
      +`</div>`
      +(rowsHtml?`<div style="display:flex;flex-direction:column;gap:8px;">${rowsHtml}</div>`:"")
      +evHtml;
    const syncBtn=host.querySelector("#ctNodeSyncNowBtn");
    if(syncBtn){
      syncBtn.addEventListener("click",()=>{
        syncBtn.disabled=true;
        syncBtn.textContent=tr("同步中…","Syncing…");
        void ctNodeFlushOutbox({reason:"manual",pullDisk:true});
      });
    }
  }
  function refreshCtNodeDevices(rangeKey,localTotalSec){
    ctNodeLastLocalTotal=Number(localTotalSec)||0;
    const r=({day:"day",week:"week",month:"month",year:"year",all:"all"})[rangeKey]||"month";
    const now=Date.now();
    if(r===ctNodeLastDevicesRange&&now-ctNodeLastDevicesAt<4000)return;
    ctNodeLastDevicesRange=r;ctNodeLastDevicesAt=now;
    const reqId=++ctNodeDeviceReqId;
    fetch(`${CTNODE_SYNC_BASE}/api/music/history?range=${encodeURIComponent(r)}`,{cache:"no-store"})
      .then(res=>res.ok?res.json():null)
      .then(payload=>{
        if(reqId!==ctNodeDeviceReqId||!payload||payload.ok===false)return;
        renderCtNodeDevicesCard(payload,localTotalSec);
      })
      .catch(()=>{
        if(reqId!==ctNodeDeviceReqId)return;
        if(ctNodeReadOutbox().length>0)renderCtNodeDevicesCard(ctNodeLastPayload||{devices:[],recentEvents:[]},localTotalSec);
      });
  }
  function sumSongInRange(entry, days, now){
    if(!entry.daily) return days===Infinity?(entry.totalSeconds||0):0;
    if(days === Infinity) return Object.values(entry.daily).reduce((a,b)=>a+b,0)+(Number(entry.legacyUndatedSeconds)||0);
    let sum = 0;
    for(let i=0;i<days;i++){ const d = new Date(now); d.setDate(d.getDate()-i); sum += entry.daily[todayKey(d)] || 0; }
    return sum;
  }
  function sumPlayCountInRange(entry,days,now,duration=0){
    const daily=entry.dailyPlays||{};
    const datedTotal=Object.values(daily).reduce((sum,count)=>sum+(Number(count)||0),0);
    const legacySnapshot=entry.legacyDailySeconds;
    const legacyDaily=legacySnapshot&&Object.keys(legacySnapshot).length?legacySnapshot:(datedTotal?{}:(entry.daily||{}));
    const legacySecondsTotal=Object.values(legacyDaily).reduce((sum,seconds)=>sum+(Number(seconds)||0),0);
    const inferLegacy=seconds=>{
      const listened=Math.max(0,Number(seconds)||0);
      if(!listened)return 0;
      if(duration>0)return Math.max(1,Math.floor(listened/(duration*.75)));
      return 1;
    };
    if(days===Infinity)return Math.max(Number(entry.playCount)||0,datedTotal+inferLegacy(legacySecondsTotal));
    let datedInRange=0;
    for(let i=0;i<days;i++){const d=new Date(now);d.setDate(d.getDate()-i);datedInRange+=Number(daily[todayKey(d)])||0;}
    const legacy=Math.max(0,Number(entry.legacyUndatedPlayCount)||0);
    if(!legacy)return datedInRange+inferLegacy(Array.from({length:days},(_,i)=>{const d=new Date(now);d.setDate(d.getDate()-i);return Number(legacyDaily[todayKey(d)])||0;}).reduce((sum,seconds)=>sum+seconds,0));
    const allLegacySeconds=Object.values(legacyDaily).reduce((sum,seconds)=>sum+(Number(seconds)||0),0);
    if(!allLegacySeconds)return datedInRange;
    let rangeSeconds=0;
    for(let i=0;i<days;i++){const d=new Date(now);d.setDate(d.getDate()-i);rangeSeconds+=Number(legacyDaily[todayKey(d)])||0;}
    return datedInRange+Math.max(0,Math.min(legacy,Math.round(legacy*rangeSeconds/allLegacySeconds)));
  }
  setInterval(flushHistory, 8000);
  window.addEventListener("beforeunload",()=>{emitListeningCheckpoint("unload");flushHistory(true);persistHistoryStoreNow();});
  window.addEventListener("pagehide",()=>{emitListeningCheckpoint("pagehide");flushHistory(true);persistHistoryStoreNow();});
  document.addEventListener("visibilitychange",()=>{if(document.hidden){emitListeningCheckpoint("hidden");flushHistory(true);persistHistoryStoreNow();}else resetBehaviorMediaClock();});

  $("#rangeSeg").addEventListener("click", (e) => {
    const btn = e.target.closest("button"); if(!btn) return;
    historyOpeningRangeChosen=true;
    $$("#rangeSeg button").forEach(b=>b.classList.remove("active"));
    btn.classList.add("active");
    requestAnimationFrame(()=>updateGlider($("#rangeSeg"),true));
    scheduleHistoryRender();
  });

  function historyDay(offset=0){const d=new Date();d.setHours(12,0,0,0);d.setDate(d.getDate()-offset);return d;}
  function sumDailyOffsets(daily,start,count){let total=0;for(let i=start;i<start+count;i++)total+=Number(daily?.[todayKey(historyDay(i))])||0;return total;}
  function calendarHistoryRange(kind,offset=0){
    const now=new Date(),start=new Date(now),end=new Date(now);start.setHours(0,0,0,0);end.setHours(0,0,0,0);
    if(kind==="day"){start.setDate(start.getDate()-offset);end.setTime(start.getTime());end.setDate(end.getDate()+1);}
    else if(kind==="week"){
      const mondayDelta=(start.getDay()+6)%7;start.setDate(start.getDate()-mondayDelta-offset*7);end.setTime(start.getTime());end.setDate(end.getDate()+7);
    }else if(kind==="month"){
      start.setDate(1);start.setMonth(start.getMonth()-offset);end.setTime(start.getTime());end.setMonth(end.getMonth()+1);
    }else if(kind==="year"){
      start.setMonth(0,1);start.setFullYear(start.getFullYear()-offset);end.setTime(start.getTime());end.setFullYear(end.getFullYear()+1);
    }else return null;
    return {start,end};
  }
  function dayKeyInRange(key,range){if(!range)return true;const stamp=new Date(`${key}T12:00:00`).getTime();return stamp>=range.start.getTime()&&stamp<range.end.getTime();}
  function sumDailyRange(daily,range){return Object.entries(daily||{}).reduce((sum,[key,value])=>sum+(dayKeyInRange(key,range)?Number(value)||0:0),0);}
  function sumSongRange(entry,range){return range?sumDailyRange(entry?.daily,range):sumSongInRange(entry,Infinity);}
  function sumPlayCountRange(entry,range,duration=0){
    if(!range)return sumPlayCountInRange(entry,Infinity,new Date(),duration);
    const dated=Object.entries(entry?.dailyPlays||{}).reduce((sum,[key,value])=>sum+(dayKeyInRange(key,range)?Number(value)||0:0),0);
    const legacySeconds=sumDailyRange(entry?.legacyDailySeconds||(!Object.keys(entry?.dailyPlays||{}).length?entry?.daily:{}),range);
    return dated+(legacySeconds>0?(duration>0?Math.max(1,Math.floor(legacySeconds/(duration*.75))):1):0);
  }
  function getLibraryPlayCounts(){
    const store=loadHistoryStore(),counts=new Map();
    playlist.forEach(track=>{
      const key=findHistoryEntryKey(store,track),entry=key?store.songs[key]:null;
      counts.set(track.id,entry?sumPlayCountRange(entry,null,Number(track.duration)||Number(entry.duration)||0):0);
    });
    return counts;
  }
  let historyTrackIndex=null;
  function invalidateHistoryTrackIndex(){historyTrackIndex=null;historyRenderedSignatures.clear();}
  function getHistoryTrackIndex(){
    if(historyTrackIndex)return historyTrackIndex;
    const byKey=new Map(),byAlias=new Map(),coverByKey=new Map();
    playlist.forEach(track=>{
      const legacy=trackKey(track),cover=track.thumbUrl||track.coverUrl||null,candidates=historyIdentityCandidates(track);
      const keys=new Set([legacy,...trackHistoryIds(track)]);
      keys.forEach(id=>{
        if(!byKey.has(id))byKey.set(id,track);
        if(cover&&!coverByKey.has(id))coverByKey.set(id,cover);
      });
      for(const artist of candidates.artists)for(const title of candidates.titles){
        const aliasKey=artist+"||"+title;
        if(!byAlias.has(aliasKey))byAlias.set(aliasKey,track);
        if(cover&&!coverByKey.has(aliasKey))coverByKey.set(aliasKey,cover);
      }
    });
    historyTrackIndex={byKey,byAlias,coverByKey};return historyTrackIndex;
  }
  function currentTrackForHistory(key,entry){
    const index=getHistoryTrackIndex(),direct=index.byKey.get(key);if(direct)return direct;
    const entryIds=[entry?.identity?.spectrumId,entry?.identity?.audioEssenceKey,entry?.spectrumId,...(entry?.identity?.legacyContentKeys||[])].filter(Boolean);
    for(const id of entryIds){const match=index.byKey.get(id);if(match)return match;}
    const artists=new Set([entry?.artist,...(entry?.identity?.artistAliases||[])].map(normalizeHistoryExactToken).filter(Boolean));
    const titles=new Set([entry?.title,...(entry?.identity?.titleAliases||[])].map(normalizeHistoryExactToken).filter(Boolean));
    for(const artist of artists)for(const title of titles){const match=index.byAlias.get(artist+"||"+title);if(match)return match;}
    return null;
  }
  function setBatchedScrollHTML(element,html){
    if(!element)return;element.dataset.gpSseBatch="1";element.innerHTML=html;
    requestAnimationFrame(()=>{delete element.dataset.gpSseBatch;scheduleScrollEdgeUpdate(element);});
  }
  const HISTORY_COMPARE_LABELS={
    day:["昨日对比","Compared with Yesterday"],
    week:["上周对比","Compared with Last Week"],
    month:["上月对比","Compared with Last Month"],
    year:["去年对比","Compared with Last Year"],
    all:["累计趋势","Overall Trend"]
  };
  function updateHistoryCompareLabel(range){
    const label=$("#historyCompareLabel");if(!label)return;
    const [zh,en]=HISTORY_COMPARE_LABELS[range]||HISTORY_COMPARE_LABELS.day;
    if(GP?.i18n?.setText)GP.i18n.setText(label,zh,en);
    else label.textContent=tr(zh,en);
  }
  function formatPeriodComparison(dailyMap,range,currentRange,current,emptyText){
    const safe=value=>typeof escapeHtml==="function"?escapeHtml(value):String(value??"");
    if(!currentRange)return {className:"history-compare flat",html:safe(tr("持续积累中","Growing with every listen"))};
    if(current<=0)return {className:"history-compare flat",html:safe(emptyText)};
    const previous=sumDailyRange(dailyMap,calendarHistoryRange(range,1)),diff=current-previous;
    if(Math.abs(diff)<1)return {className:"history-compare flat",html:safe(tr("与上一周期持平","No change from the previous period"))};
    const up=diff>0,period=uiLanguage==="zh"?({day:"昨天",week:"上一周",month:"上一个月",year:"去年"}[range]):({day:"yesterday",week:"the previous week",month:"the previous month",year:"last year"}[range]);
    return {className:`history-compare ${up?"up":"down"}`,html:`<span class="compare-arrow">${up?"▲":"▼"}</span>${safe(tr(`相比${period}${up?"增加":"减少"} ${fmtDuration(Math.abs(diff))}`,`${fmtDuration(Math.abs(diff))} ${up?"more":"less"} than ${period}`))}`};
  }
  function renderHistoryComparison(store,range,currentRange,current){
    const el=$("#historyCompare");if(!el)return;
    if(!currentRange){el.textContent=tr("持续积累中","Growing with every listen");el.className="history-compare flat";return;}
    const state=formatPeriodComparison(store.daily,range,currentRange,current,tr("当前无听歌数据","No listening data for this period"));
    el.className=state.className;el.innerHTML=state.html;
  }
  function renderHistoryRanking(store,range){
    const candidates=Object.entries(store.songs||{}).map(([historyKey,s])=>{const track=currentTrackForHistory(historyKey,s);return {...s,historyKey,track,title:track?.title||s.title,artist:track?.artist||s.artist,rangeSeconds:sumSongRange(s,range)};}).filter(s=>s.rangeSeconds>0).sort((a,b)=>b.rangeSeconds-a.rangeSeconds),ranked=candidates.slice(0,50);
    const topSong=$("#historyStatTopSong");
    if(topSong)topSong.textContent=ranked[0]?.title||"—";
    const topList=$("#topList");if(!ranked.length){setBatchedScrollHTML(topList,`<div class="empty-state"><p>${tr("这个时间段还没有听歌记录","No listening history for this range")}</p></div>`);return;}
    const artistTotals=new Map();candidates.forEach(item=>{const name=(item.artist||"").trim()||tr("未知艺人","Unknown Artist");artistTotals.set(name,(artistTotals.get(name)||0)+item.rangeSeconds);});
    let topArtist="—",topArtistSeconds=0;artistTotals.forEach((seconds,name)=>{if(seconds>topArtistSeconds){topArtistSeconds=seconds;topArtist=name;}});
    const topArtistEl=$("#historyStatTopArtist");if(topArtistEl)topArtistEl.textContent=topArtist;
    const historyIndex=getHistoryTrackIndex(),fallback=`<svg class="single-alpha-icon rounded-glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="6" cy="18" r="3"/><path d="M9 17V5l12-2v12"/><circle cx="18" cy="16" r="3"/></svg>`;
    const coverFor=s=>{const normalized=normalizeHistoryExactToken(s.artist)+"||"+normalizeHistoryExactToken(s.title);return historyIndex.coverByKey.get(s.historyKey)||historyIndex.coverByKey.get(normalized)||s.track?.thumbUrl||s.track?.coverUrl||null;};
    const top3=ranked.slice(0,3),ranks4to10=ranked.slice(3,10),ranks11to50=ranked.slice(10,50),maxSec=ranked[0].rangeSeconds||1,podiumOrder=[top3[1],top3[0],top3[2]];
    const podium=`<div class="podium">${podiumOrder.map(s=>{if(!s)return `<div class="podium-item podium-empty"></div>`;const rank=s===top3[0]?1:s===top3[1]?2:3,cover=coverFor(s);return `<div class="podium-item rank${rank}"><div class="podium-cover-wrap">${cover?`<img src="${cover}" class="podium-cover" loading="lazy" decoding="async">`:`<div class="podium-cover-fallback">${fallback}</div>`}<div class="podium-medal">${rank}</div></div><div class="podium-name">${escapeHtml(s.title)}</div><div class="podium-artist">${escapeHtml(s.artist)}</div><div class="podium-time">${fmtDuration(s.rangeSeconds)}</div></div>`;}).join("")}</div>`;
    const rankRows=(items,startRank)=>items.map((s,i)=>{const cover=coverFor(s);return `<div class="top-row"><div class="top-rank">${startRank+i}</div><div class="top-row-main">${cover?`<img src="${cover}" class="track-thumb" loading="lazy" decoding="async">`:`<div class="track-thumb">${fallback}</div>`}<div class="top-info"><div class="t-title">${escapeHtml(s.title)}</div><div class="t-artist">${escapeHtml(s.artist)}</div></div></div><div class="top-row-metrics"><div class="top-bar-wrap"><div class="top-bar-fill" style="width:${(s.rangeSeconds/maxSec*100).toFixed(0)}%"></div></div><div class="top-meta"><span>${fmtDuration(s.rangeSeconds)}</span></div></div></div>`;}).join("");
    const rankHeading=`<div class="history-ranks-heading"><span>${tr("歌曲","Song")}</span><span>${tr("时长","Duration")}</span></div>`;
    const leftMarkup=`<div class="history-ranking-kicker"><span class="history-kicker-wide">${tr("Top 10","Top 10")}</span><span class="history-kicker-narrow">${tr("Top 50","Top 50")}</span></div>${podium}`;
    const leftRows=rankRows(ranks4to10,4),rightRows=rankRows(ranks11to50,11);
    const leftRanksMarkup=`${rankHeading}<div class="history-rank-rows">${leftRows||`<div class="history-ranking-caption">${tr("暂无更多歌曲","No more songs in this range")}</div>`}</div>`;
    const rightRanksMarkup=`<div class="history-ranking-kicker">${tr("11–50","11–50")}</div>${rankHeading}<div class="history-rank-rows">${rightRows||`<div class="history-ranking-caption">${tr("暂无更多歌曲","No more songs in this range")}</div>`}</div>`;
    setBatchedScrollHTML(topList,`<div class="history-ranking-grid"><div class="history-ranking-left" id="historyRankingLeft" data-gp-sse><section class="history-top10" id="historyTop3">${leftMarkup}</section><section class="history-left-ranks" id="historyRanks4to10">${leftRanksMarkup}</section></div><section class="history-ranks-list" id="historyRanks11to50" data-gp-sse>${rightRanksMarkup}</section></div>`);
  }
  function chooseNeuralWindow(store){
    const candidates=[7,14,21,30,45],thresholds={7:[1200,2],14:[1800,3],21:[2400,4],30:[3000,5],45:[3600,6]};
    let fallback={days:45,total:0,active:0,confident:false};
    for(const days of candidates){
      const total=sumDailyOffsets(store.daily,0,days),active=Array.from({length:days},(_,i)=>Number(store.daily?.[todayKey(historyDay(i))])||0).filter(Boolean).length,[minimumSeconds,minimumDays]=thresholds[days];
      const result={days,total,active,confident:total>=minimumSeconds&&active>=minimumDays};
      fallback=result;if(result.confident)return result;
    }
    return fallback;
  }
  function recentAffinity(entry,days){
    const halfLife=Math.max(3.5,days*.28),daily=entry?.daily||{};let weightedSeconds=0,weightedPlays=0,recentSeconds=0,olderSeconds=0;
    for(let offset=0;offset<days;offset++){
      const key=todayKey(historyDay(offset)),seconds=Number(daily[key])||0,weight=Math.pow(.5,offset/halfLife);
      weightedSeconds+=seconds*weight;weightedPlays+=(Number(entry?.dailyPlays?.[key])||0)*weight;
      if(offset<Math.max(3,Math.ceil(days*.34)))recentSeconds+=seconds;else olderSeconds+=seconds;
    }
    const recentSpan=Math.max(3,Math.ceil(days*.34)),olderSpan=Math.max(1,days-recentSpan);
    const momentum=Math.max(.72,Math.min(1.45,(recentSeconds/recentSpan+30)/(olderSeconds/olderSpan+30)));
    return (weightedSeconds+weightedPlays*75)*momentum;
  }
  function topAggregate(items,keyFn){const totals=new Map();items.forEach(item=>{const key=keyFn(item);if(key)totals.set(key,(totals.get(key)||0)+item.recentScore);});return [...totals.entries()].sort((a,b)=>b[1]-a[1])[0]||null;}
  function renderRecentFavorites(store){
    const win=chooseNeuralWindow(store),items=Object.entries(store.songs||{}).map(([key,s])=>{const track=currentTrackForHistory(key,s),rangeSeconds=sumSongInRange(s,win.days,new Date());return {...s,key,track,title:track?.title||s.title,artist:track?.artist||s.artist,album:track?.album||s.album,genre:track?.genre||s.genre,rangeSeconds,recentScore:recentAffinity(s,win.days)};}).filter(s=>s.rangeSeconds>0&&s.recentScore>0);
    const song=[...items].sort((a,b)=>b.recentScore-a.recentScore)[0],artist=topAggregate(items,s=>s.track?.artist||s.artist),album=topAggregate(items,s=>s.track?.album||s.album),genre=topAggregate(items,s=>s.track?.genre||s.genre);
    const buckets={morning:0,noon:0,afternoon:0,evening:0,late:0};let hourTotal=0,activeHourDays=0;
    for(let i=0;i<win.days;i++){const hours=store.hourly?.[todayKey(historyDay(i))];if(!hours)continue;activeHourDays++;Object.entries(hours).forEach(([h,sec])=>{const key=listeningPeriodForHour(+h);buckets[key]+=Number(sec)||0;hourTotal+=Number(sec)||0;});}
    const periodRows=Object.entries(buckets).sort((a,b)=>b[1]-a[1]);
    const periodLabels={morning:tr("清晨","Early Morning"),noon:tr("午间","Midday"),afternoon:tr("下午","Afternoon"),evening:tr("晚间","Evening"),late:tr("深夜","Late Night")};
    const periodDescriptors={morning:tr("晨光清醒","Clear Mornings"),noon:tr("午间舒展","Easy Midday"),afternoon:tr("下午专注","Focused Afternoons"),evening:tr("晚间沉浸","Immersive Evenings"),late:tr("深夜独处","Late-night Solitude")};
    const timeGenre=neuralModel?.preference?.timeGenre||{};
    const preferredGenre=slot=>Object.entries(timeGenre[slot]||{}).filter(([,score])=>Number(score)>0).sort((a,b)=>b[1]-a[1])[0]?.[0]||"";
    const qualifiedPeriods=periodRows.filter(([,seconds])=>seconds>=Math.max(600,hourTotal*.12)).slice(0,3);
    const habitReady=Boolean(qualifiedPeriods.length&&hourTotal>=1800&&activeHourDays>=3);
    const habitParts=habitReady?qualifiedPeriods.map(([slot])=>{const genre=preferredGenre(slot);return {period:periodDescriptors[slot]||periodLabels[slot],genre};}):[];
    const confidenceText=habitReady?(win.confident?tr("Resonance Boost 已形成稳定结论","Resonance Boost found a stable pattern"):tr("样本较少，结论会随收听继续调整","Limited evidence — this will refine as you listen")):"";
    const card=(label,value)=>`<article class="favorite-card"><div class="favorite-label">${label}</div><div class="favorite-answer"><strong>${escapeHtml(value||tr("等待更多收听记录","Waiting for more listening"))}</strong></div></article>`;
    const habitMarkup=habitReady?habitParts.map(part=>`<span class="habit-part"><strong>${escapeHtml(part.period)}</strong>${part.genre?`<span>${escapeHtml(part.genre)}</span>`:""}</span>`).join(""):`<span class="habit-learning">${tr("仍在学习你的听歌时段","Still learning your listening rhythm")}</span>`;
    setBatchedScrollHTML($("#favoritesGrid"),`<div class="favorite-matrix">${card(tr("最爱歌曲","Favorite Song"),song?.title)}${card(tr("最爱艺人","Favorite Artist"),artist?.[0])}${card(tr("最爱专辑","Favorite Album"),album?.[0])}${card(tr("最爱风格","Favorite Genre"),genre?.[0])}</div><article class="favorite-habit-panel"><div class="habit-heading"><div class="favorite-label">${tr("听歌习惯","Listening Rhythm")}</div>${confidenceText?`<div class="favorite-confidence">${confidenceText}</div>`:""}</div><div class="favorite-answer habit-parts">${habitMarkup}</div></article>`);
  }
  function artistTopForOffsets(store,start,count){
    const totals=new Map();Object.entries(store.songs||{}).forEach(([key,s])=>{const sec=sumDailyOffsets(s.daily,start,count);if(sec>0){const track=currentTrackForHistory(key,s),artist=(track?.artist||s.artist||"").trim()||tr("未知艺人","Unknown Artist");totals.set(artist,(totals.get(artist)||0)+sec);}});return [...totals.entries()].sort((a,b)=>b[1]-a[1])[0]||[tr("暂无","None"),0];
  }
  function artistTopForMonth(store,date){
    const prefix=`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,"0")}-`,totals=new Map();Object.entries(store.songs||{}).forEach(([key,s])=>{let sec=0;Object.entries(s.daily||{}).forEach(([day,value])=>{if(day.startsWith(prefix))sec+=Number(value)||0;});if(sec>0){const track=currentTrackForHistory(key,s),artist=(track?.artist||s.artist||"").trim()||tr("未知艺人","Unknown Artist");totals.set(artist,(totals.get(artist)||0)+sec);}});return [...totals.entries()].sort((a,b)=>b[1]-a[1])[0]||[tr("暂无","None"),0];
  }
  function artistTopForCalendarRange(store,range){
    const totals=new Map();Object.entries(store.songs||{}).forEach(([key,entry])=>{const seconds=sumSongRange(entry,range),track=currentTrackForHistory(key,entry),artist=(track?.artist||entry.artist||"").trim()||tr("未知艺人","Unknown Artist");if(seconds>0)totals.set(artist,(totals.get(artist)||0)+seconds);});return [...totals.entries()].sort((a,b)=>b[1]-a[1])[0]||[tr("暂无","None"),0];
  }
  function periodBars(rows){const max=Math.max(1,...rows.map(r=>r.value));return `<div class="period-bars">${rows.map(r=>`<div class="period-row" data-chart-tip="${escapeHtml(`${r.label} · ${r.name} · ${fmtDuration(r.value)}`)}"><span class="period-label">${escapeHtml(r.label)}</span><span class="period-name">${escapeHtml(r.name)}</span><span class="period-track"><span class="period-fill" style="display:block;width:${(r.value/max*100).toFixed(1)}%"></span></span></div>`).join("")}</div>`;}
  function chooseInsightWindow(store){
    const candidates=[4,6,8,12,16];let fallback={weeks:4,activeWeeks:0,activeDays:0,total:0,confident:false};
    for(const weeks of candidates){const total=sumDailyOffsets(store.daily,0,weeks*7),activeDays=Array.from({length:weeks*7},(_,i)=>Number(store.daily?.[todayKey(historyDay(i))])||0).filter(Boolean).length,activeWeeks=Array.from({length:weeks},(_,i)=>sumDailyOffsets(store.daily,i*7,7)).filter(Boolean).length,result={weeks,activeWeeks,activeDays,total,confident:total>=7200&&activeDays>=6&&activeWeeks>=Math.min(3,Math.ceil(weeks*.42))};fallback=result;if(result.confident)return result;}
    return fallback;
  }
  function topHistoryDimension(store,start,count,field){
    const totals=new Map();Object.entries(store.songs||{}).forEach(([key,s])=>{const seconds=sumDailyOffsets(s.daily,start,count),track=currentTrackForHistory(key,s),value=field==="album"?(track?.album||s.album):field==="genre"?(track?.genre||s.genre):field==="song"?(track?.title||s.title):(track?.artist||s.artist);if(seconds>0&&value)totals.set(value,(totals.get(value)||0)+seconds);});
    return [...totals.entries()].sort((a,b)=>b[1]-a[1])[0]||null;
  }
  function buildListeningInsights(store){
    const win=chooseInsightWindow(store),days=win.weeks*7,insights=[],weekly=Array.from({length:win.weeks},(_,i)=>artistTopForOffsets(store,i*7,7)),artistWeeks=new Map();weekly.forEach(([name,value])=>{if(value>0)artistWeeks.set(name,(artistWeeks.get(name)||0)+1);});
    const dominant=[...artistWeeks.entries()].sort((a,b)=>b[1]-a[1])[0],album=topHistoryDimension(store,0,days,"album"),song=topHistoryDimension(store,0,days,"song");
    if(dominant)insights.push(tr(`在可信的 <strong>${win.weeks} 周</strong>观察窗口中，<strong>${escapeHtml(dominant[0])}</strong> 有 <strong>${dominant[1]} 周</strong>成为最爱艺人。`,`Across a reliable <strong>${win.weeks}-week</strong> window, <strong>${escapeHtml(dominant[0])}</strong> was your favorite artist for <strong>${dominant[1]} weeks</strong>.`));
    if(album)insights.push(tr(`这段观察期听得最久的专辑是 <strong>${escapeHtml(album[0])}</strong>，累计 <strong>${fmtDuration(album[1])}</strong>。`,`Your most-listened album in this window was <strong>${escapeHtml(album[0])}</strong> at <strong>${fmtDuration(album[1])}</strong>.`));
    if(song)insights.push(tr(`单曲 <strong>${escapeHtml(song[0])}</strong>获得了最高收听时长：<strong>${fmtDuration(song[1])}</strong>。`,`The song <strong>${escapeHtml(song[0])}</strong> led listening time with <strong>${fmtDuration(song[1])}</strong>.`));
    const previous=sumDailyOffsets(store.daily,days,days);if(win.total>0&&previous>0){const diff=win.total-previous,percent=Math.round(Math.abs(diff)/Math.max(1,previous)*100);insights.push(tr(`总听歌时长较前一个同等窗口<strong>${diff>=0?"增加":"减少"} ${percent}%</strong>，当前为 <strong>${fmtDuration(win.total)}</strong>。`,`Total listening time <strong>${diff>=0?"rose":"fell"} ${percent}%</strong> versus the previous equal window, reaching <strong>${fmtDuration(win.total)}</strong>.`));}
    const weekdays=new Map();for(let i=0;i<days;i++){const d=historyDay(i),seconds=Number(store.daily?.[todayKey(d)])||0;if(seconds){const label=d.toLocaleDateString(uiLanguage==="zh"?"zh-CN":"en-US",{weekday:"long"});weekdays.set(label,(weekdays.get(label)||0)+seconds);}}const topDay=[...weekdays.entries()].sort((a,b)=>b[1]-a[1])[0];if(topDay)insights.push(tr(`<strong>${escapeHtml(topDay[0])}</strong>最容易进入听歌状态，累计 <strong>${fmtDuration(topDay[1])}</strong>。`,`You listened most often on <strong>${escapeHtml(topDay[0])}</strong>, totaling <strong>${fmtDuration(topDay[1])}</strong>.`));
    if(!insights.length)insights.push(tr("数据仍不足以形成可信洞察；Resonance Boost 会继续在本地积累证据。","There is not enough evidence for reliable insights yet; Resonance Boost will keep learning locally."));
    return insights.slice(0,5);
  }
  function renderDailyCurveSVG(dailyMap){
    const recent=Array.from({length:10},(_,i)=>{const offset=9-i,d=historyDay(offset);return {label:d.toLocaleDateString(uiLanguage==="zh"?"zh-CN":"en-US",{month:"numeric",day:"numeric"}),tip:d.toLocaleDateString(uiLanguage==="zh"?"zh-CN":"en-US",{month:"short",day:"numeric",weekday:"short"}),value:Number(dailyMap?.[todayKey(d)])||0};}),max=Math.max(1,...recent.map(d=>d.value)),W=720,H=170,padX=30,padTop=20,padBottom=30;
    const points=recent.map((d,i)=>({x:padX+i*(W-padX*2)/9,y:H-padBottom-(d.value/max)*(H-padTop-padBottom),...d}));
    const curvePath=monotoneCurvePath(points,.62);
    const areaPath=`${curvePath} L ${W-padX} ${H-padBottom} L ${padX} ${H-padBottom} Z`;
    return `<svg class="line-chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet"><defs><linearGradient id="historyAreaGradient" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--accent)"/><stop offset="1" stop-color="var(--accent)" stop-opacity="0"/></linearGradient></defs>${[0,.5,1].map(n=>`<line class="chart-grid" x1="${padX}" y1="${padTop+n*(H-padTop-padBottom)}" x2="${W-padX}" y2="${padTop+n*(H-padTop-padBottom)}"/>`).join("")}<path class="chart-area" d="${areaPath}"/><path class="chart-line" d="${curvePath}"/>${points.map(p=>`<circle class="chart-dot" cx="${p.x}" cy="${p.y}" r="4.5" data-chart-tip="${escapeHtml(`${p.tip} · ${fmtDuration(p.value)}`)}"/><text class="chart-label" x="${p.x}" y="${H-8}">${escapeHtml(p.label)}</text>`).join("")}</svg>`;
  }
  function renderStudyHistory(store,range){
    const shell=$("#studyHistoryShell");if(!shell)return;
    const daily=store.study?.daily||{},dateRange=calendarHistoryRange(range),total=sumDailyRange(daily,dateRange),allTotal=sumDailyRange(daily,null);
    const activeDays=Object.entries(daily).filter(([key,val])=>dayKeyInRange(key,dateRange)&&(Number(val)||0)>0).length;
    const compareTitle=HISTORY_COMPARE_LABELS[range]?tr(...HISTORY_COMPARE_LABELS[range]):tr("持续积累中","All-Time");
    const cmp=formatPeriodComparison(daily,range,dateRange,total,tr("当前无学习数据","No study data for this period"));
    const chartSvg=renderDailyCurveSVG(daily);
    const daysText=tr(`${activeDays} 天`,`${activeDays} ${activeDays===1?"day":"days"}`);
    const bodyHtml=`
      <div class="history-summary-grid study-history-summary">
        <section class="history-stat-card glass"><span class="history-stat-label">${escapeHtml(tr("学习时长","Study Duration"))}</span><strong class="stat-number" id="studyStatNumber">${escapeHtml(fmtDuration(total))}</strong></section>
        <section class="history-stat-card glass"><span class="history-stat-label">${escapeHtml(compareTitle)}</span><strong class="history-stat-value"><span class="${cmp.className}" id="studyHistoryCompare">${cmp.html}</span></strong></section>
        <section class="history-stat-card glass"><span class="history-stat-label">${escapeHtml(tr("学习天数","Study Days"))}</span><strong class="history-stat-value" id="studyStatDays">${escapeHtml(daysText)}</strong></section>
        <section class="history-stat-card glass"><span class="history-stat-label">${escapeHtml(tr("累计学习","All-Time Study"))}</span><strong class="history-stat-value" id="studyStatAllTime">${escapeHtml(fmtDuration(allTotal))}</strong></section>
      </div>
      <section class="data-card wide"><h3>${escapeHtml(tr("过去十天学习时间","Study Time · Last Ten Days"))}</h3>${allTotal>0||total>0?chartSvg:`<div class="study-history-empty">${escapeHtml(tr("暂无学习记录","No study sessions recorded yet"))}</div>`}</section>`;
    setBatchedScrollHTML(shell,bodyHtml);
  }
  function renderListeningData(store){
    const svg=renderDailyCurveSVG(store.daily);
    const weeks=Array.from({length:12},(_,i)=>{const age=11-i,[name,value]=artistTopForCalendarRange(store,calendarHistoryRange("week",age));return {label:age===0?tr("本周","This week"):tr(`${age}周前`,`${age}w ago`),name,value};});
    const months=Array.from({length:12},(_,i)=>{const d=new Date();d.setDate(1);d.setMonth(d.getMonth()-(11-i));const [name,value]=artistTopForMonth(store,d);return {label:d.toLocaleDateString(uiLanguage==="zh"?"zh-CN":"en-US",{month:"short"}),name,value};});
    const insights=buildListeningInsights(store);
    setBatchedScrollHTML($("#dataDashboard"),`<section class="data-card wide"><h3>${tr("过去十天听歌时间","Listening Time · Last Ten Days")}</h3><div class="data-sub">${tr("悬停数据点查看日期与详细时长","Hover a point for the date and listening time")}</div>${svg}</section><section class="data-card"><h3>${tr("过去十二周最爱艺人","Favorite Artists · Twelve Weeks")}</h3><div class="data-sub">${tr("每周以听歌时长计算","Calculated from weekly listening time")}</div>${periodBars(weeks)}</section><section class="data-card"><h3>${tr("过去十二个月最爱艺人","Favorite Artists · Twelve Months")}</h3><div class="data-sub">${tr("悬停条形查看月份、艺人和时长","Hover a bar for month, artist and time")}</div>${periodBars(months)}</section><section class="data-card wide"><div class="neural-insights">${insights.map(text=>`<div class="neural-insight">${text}</div>`).join("")}</div></section>`);
  }
  const historyRenderedSignatures=new Map();
  // The first time the page opens, an empty Today gives way to the shortest range that has listening. A range you pick after that stays
  let historyOpeningRangeChosen=false;
  function chooseOpeningHistoryRange(store){
    if(historyOpeningRangeChosen||$(".view.active")?.dataset.view!=="history")return;
    historyOpeningRangeChosen=true;
    const mode=$("#historyModeSeg button.active")?.dataset.historyMode||"time";
    const dailySource=mode==="study"?store.study?.daily:store.daily;
    const range=["day","week","month","year","all"].find(kind=>sumDailyRange(dailySource,calendarHistoryRange(kind))>0);
    if(!range||range==="day")return;
    $$("#rangeSeg button").forEach(button=>button.classList.toggle("active",button.dataset.r===range));
    requestAnimationFrame(()=>updateGlider($("#rangeSeg"),false));
  }
  function renderHistory(){
    /* Metadata migration already runs after import and manual rescan. Repeating
       the full identity reconciliation on every tab click blocked first paint. */
    const store=loadHistoryStore(),mode=$("#historyModeSeg button.active")?.dataset.historyMode||"time";
    chooseOpeningHistoryRange(store);
    lastVisibleHistoryRefreshAt=Date.now();
    $$(".history-pane").forEach(p=>p.classList.toggle("active",p.id===({time:"historyTimePane",favorites:"historyFavoritesPane",data:"historyDataPane",study:"historyStudyPane"}[mode])));
    const activeRange=$("#rangeSeg button.active")?.dataset.r||"day";
    const signature=`${historyStoreRevision}|${uiLanguage}|${playlist.length}|${activeRange}`;
    if(historyRenderedSignatures.get(mode)===signature)return;
    historyRenderedSignatures.set(mode,signature);
    if(mode==="favorites"){renderRecentFavorites(store);return;}if(mode==="data"){renderListeningData(store);return;}if(mode==="study"){renderStudyHistory(store,activeRange);return;}
    const range=activeRange,dateRange=calendarHistoryRange(range),total=sumDailyRange(store.daily,dateRange);
    updateHistoryCompareLabel(range);
    $("#statNumber").textContent=fmtDuration(total);
    $("#historyStatTopSong").textContent="—";
    $("#historyStatTopArtist").textContent="—";
    if(total<=0){const compare=$("#historyCompare"),topList=$("#topList");compare.textContent=tr("当前无听歌数据","No listening data for this period");compare.className="history-compare flat";setBatchedScrollHTML(topList,`<div class="empty-state"><p>${tr("当前无听歌数据","No listening data for this period")}</p></div>`);if(typeof refreshCtNodeDevices==="function")refreshCtNodeDevices(range,total);return;}
    renderHistoryComparison(store,range,dateRange,total);renderHistoryRanking(store,dateRange);if(typeof refreshCtNodeDevices==="function")refreshCtNodeDevices(range,total);
  }
  let historyModeRenderFrame=0,historyIdleRender=0,historyFallbackTimer=0;
  function cancelScheduledHistoryRender(){
    if(historyModeRenderFrame){cancelAnimationFrame(historyModeRenderFrame);historyModeRenderFrame=0;}
    if(historyIdleRender&&"cancelIdleCallback" in window){cancelIdleCallback(historyIdleRender);historyIdleRender=0;}
    if(historyFallbackTimer){clearTimeout(historyFallbackTimer);historyFallbackTimer=0;}
  }
  function scheduleHistoryRender(){
    cancelScheduledHistoryRender();
    historyModeRenderFrame=requestAnimationFrame(()=>{
      historyModeRenderFrame=0;
      const run=()=>{historyIdleRender=0;historyFallbackTimer=0;renderHistory();requestAnimationFrame(refreshScrollEdgeFrames);};
      if("requestIdleCallback" in window)historyIdleRender=requestIdleCallback(run,{timeout:180});
      else historyFallbackTimer=setTimeout(run,24);
    });
  }
  function scheduleVisibleHistoryRefresh(){
    const historyView=$(".view[data-view=\"history\"]");
    if(!historyView?.classList.contains("active"))return;
    clearTimeout(visibleHistoryRefreshTimer);
    const delay=Math.max(250,30000-(Date.now()-lastVisibleHistoryRefreshAt));
    visibleHistoryRefreshTimer=setTimeout(()=>{
      visibleHistoryRefreshTimer=0;
      if($(".view[data-view=\"history\"]")?.classList.contains("active"))scheduleHistoryRender();
    },delay);
  }
  $("#historyModeSeg").addEventListener("click",e=>{
    const btn=e.target.closest("button");if(!btn)return;
    $$("#historyModeSeg button").forEach(b=>b.classList.remove("active"));btn.classList.add("active");
    const mode=btn.dataset.historyMode,targetId={time:"historyTimePane",favorites:"historyFavoritesPane",data:"historyDataPane",study:"historyStudyPane"}[mode];
    requestAnimationFrame(()=>updateGlider($("#historyModeSeg"),true));
    const host=$("#historyModeSeg");
    transitionMotionSector(host,()=>$(".history-pane.active"),()=>{
      let target=null;
      $$(".history-pane").forEach(p=>{const active=p.id===targetId;p.classList.toggle("active",active);if(active)target=p;});
      /* Render while the old pane is already invisible, before the new pane
         begins its entry. A superseded rapid click leaves rendering to the
         final queued target instead of flashing intermediate statistics. */
      if($("#historyModeSeg button.active")?.dataset.historyMode===mode){
        cancelScheduledHistoryRender();renderHistory();
      }
      requestAnimationFrame(refreshScrollEdgeFrames);return target;
    },true);
  });
  document.addEventListener("pointerover",e=>{const target=e.target.closest?.("[data-chart-tip]");if(!target)return;const tip=$("#chartTooltip");tip.textContent=target.dataset.chartTip;tip.classList.add("show");});
  let chartTooltipFrame=0,chartTooltipPoint=null;
  document.addEventListener("pointermove",e=>{const tip=$("#chartTooltip");if(!tip.classList.contains("show"))return;chartTooltipPoint={x:e.clientX,y:e.clientY};if(chartTooltipFrame)return;chartTooltipFrame=requestAnimationFrame(()=>{chartTooltipFrame=0;if(!chartTooltipPoint||!tip.classList.contains("show"))return;tip.style.left=`${Math.min(innerWidth-tip.offsetWidth-12,chartTooltipPoint.x+14)}px`;tip.style.top=`${Math.min(innerHeight-tip.offsetHeight-12,chartTooltipPoint.y+14)}px`;});});
  document.addEventListener("pointerout",e=>{if(e.target.closest?.("[data-chart-tip]"))$("#chartTooltip").classList.remove("show");});

  /* ================= seek bar + track peak/format analysis ================= */
  let seekProgress = 0;
  function loadWaveformFor(t){
    drawWaveform();
    updateTrackInfoCard(t);
  }
  function drawWaveform(){
    if(!audio.duration){ $("#seek").value = 0; $("#seek").style.setProperty("--seek-pct","0%"); return; }
    const pct = seekProgress*100;
    $("#seek").value = Math.round(seekProgress*1000);
    $("#seek").style.setProperty("--seek-pct", pct+"%");
  }
  let seekBehaviorStart=null,seekEnvelopeActive=false;
  $("#seek").addEventListener("pointerdown",()=>{seekBehaviorStart=finiteNumber(audio.currentTime,0);settleBehaviorProgress();if(audioCtx&&isPlaying){seekEnvelopeActive=true;smoothAudioParam(masterGain.gain,0,.012);}});
  $("#seek").addEventListener("input", () => {
    if(!audio.duration) return;
    flushHistory();
    const ratio = $("#seek").value/1000;
    audio.currentTime = ratio * audio.duration;
    lastTimeMark = audio.currentTime;
    seekProgress = ratio;
    $("#seek").style.setProperty("--seek-pct", (ratio*100)+"%");
    resetBehaviorMediaClock();
  });
  $("#seek").addEventListener("change",()=>{if(seekBehaviorStart===null)return;const to=finiteNumber(audio.currentTime,0);recordBehaviorEvent("seek",playlist[currentIndex]||null,{from:seekBehaviorStart,to,duration:finiteNumber(audio.duration,0),delta:to-seekBehaviorStart});seekBehaviorStart=null;resetBehaviorMediaClock();if(seekEnvelopeActive&&audioCtx){seekEnvelopeActive=false;smoothAudioParam(masterGain.gain,parseFloat($("#vol").value)||0.7,.02);}});
