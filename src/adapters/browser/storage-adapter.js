  /* /src/storage/indexeddb.js */
  class GPIndexedDBAdapter{
    constructor(options){
      const config=options||{};
      this.name=config.name||"glass-player-gen4";
      this.version=config.version||5;
      this._openPromise=null;
    }
    open(){
      if(this._openPromise)return this._openPromise;
      this._openPromise=new Promise((resolve,reject)=>{
        if(!window.indexedDB){reject(new Error("IndexedDB unavailable"));return;}
        const request=window.indexedDB.open(this.name,this.version);
        request.onupgradeneeded=()=>{
          const db=request.result;
          if(!db.objectStoreNames.contains("trackFeatures")){
            const store=db.createObjectStore("trackFeatures",{keyPath:"contentKey"});
            store.createIndex("analyzedAt","analyzedAt",{unique:false});
            store.createIndex("schemaVersion","schemaVersion",{unique:false});
          }
          if(!db.objectStoreNames.contains("behaviorEvents")){
            const store=db.createObjectStore("behaviorEvents",{keyPath:"id",autoIncrement:true});
            store.createIndex("contentKey","contentKey",{unique:false});
            store.createIndex("timestamp","timestamp",{unique:false});
            store.createIndex("type","type",{unique:false});
          }
          if(!db.objectStoreNames.contains("userModel"))db.createObjectStore("userModel",{keyPath:"id"});
          if(!db.objectStoreNames.contains("recommendations"))db.createObjectStore("recommendations",{keyPath:"id"});
          if(!db.objectStoreNames.contains("trackCache")){
            const store=db.createObjectStore("trackCache",{keyPath:"contentKey"});
            store.createIndex("cachedAt","cachedAt",{unique:false});
            store.createIndex("fileName","fileName",{unique:false});
            store.createIndex("fileSize","fileSize",{unique:false});
            store.createIndex("fileIdentity","fileIdentity",{unique:false});
            store.createIndex("audioEssenceKey","audioEssenceKey",{unique:false});
            store.createIndex("spectrumId","spectrumId",{unique:false});
            store.createIndex("anchorHead","recognition.anchorHead",{unique:false});
            store.createIndex("anchorMiddle","recognition.anchorMiddle",{unique:false});
            store.createIndex("anchorTail","recognition.anchorTail",{unique:false});
            store.createIndex("flacPcmMd5","recognition.flacPcmMd5",{unique:false});
          }else{
            const store=request.transaction.objectStore("trackCache");
            if(!store.indexNames.contains("fileIdentity"))store.createIndex("fileIdentity","fileIdentity",{unique:false});
            if(!store.indexNames.contains("audioEssenceKey"))store.createIndex("audioEssenceKey","audioEssenceKey",{unique:false});
            if(!store.indexNames.contains("spectrumId"))store.createIndex("spectrumId","spectrumId",{unique:false});
            if(!store.indexNames.contains("anchorHead"))store.createIndex("anchorHead","recognition.anchorHead",{unique:false});
            if(!store.indexNames.contains("anchorMiddle"))store.createIndex("anchorMiddle","recognition.anchorMiddle",{unique:false});
            if(!store.indexNames.contains("anchorTail"))store.createIndex("anchorTail","recognition.anchorTail",{unique:false});
            if(!store.indexNames.contains("flacPcmMd5"))store.createIndex("flacPcmMd5","recognition.flacPcmMd5",{unique:false});
          }
        };
        request.onsuccess=()=>resolve(request.result);
        request.onerror=()=>{this._openPromise=null;reject(request.error||new Error("IndexedDB open failed"));};
        request.onblocked=()=>{this._openPromise=null;reject(new Error("IndexedDB upgrade blocked"));};
      });
      return this._openPromise;
    }
    async run(storeName,mode,operation){
      const db=await this.open();
      return new Promise((resolve,reject)=>{
        const transaction=db.transaction(storeName,mode);
        const store=transaction.objectStore(storeName);
        let request;
        try{request=operation(store);}catch(error){reject(error);return;}
        request.onsuccess=()=>resolve(request.result);
        request.onerror=()=>reject(request.error||new Error("IndexedDB request failed"));
        transaction.onabort=()=>reject(transaction.error||new Error("IndexedDB transaction aborted"));
      });
    }
    get(storeName,key){return this.run(storeName,"readonly",store=>store.get(key));}
    getByIndex(storeName,indexName,key){return this.run(storeName,"readonly",store=>store.index(indexName).get(key));}
    getAllByIndex(storeName,indexName,key){return this.run(storeName,"readonly",store=>store.index(indexName).getAll(key));}
    getAll(storeName){return this.run(storeName,"readonly",store=>store.getAll());}
    getAllKeys(storeName){return this.run(storeName,"readonly",store=>store.getAllKeys());}
    count(storeName){return this.run(storeName,"readonly",store=>store.count());}
    async iterate(storeName,mode,onRow,options={}){
      const db=await this.open();
      return new Promise((resolve,reject)=>{
        const transaction=db.transaction(storeName,mode);
        const store=transaction.objectStore(storeName);
        const source=options.indexName?store.index(options.indexName):store;
        const limit=Number.isFinite(options.limit)&&options.limit>0?options.limit:Infinity;
        let seen=0,settled=false;
        const finish=()=>{if(!settled){settled=true;resolve(seen);}};
        const request=source.openCursor(options.range??null,options.direction||"next");
        request.onsuccess=()=>{
          const cursor=request.result;
          if(!cursor){finish();return;}
          let keepGoing;
          try{keepGoing=onRow(cursor.value,cursor.key,cursor.primaryKey);}catch(error){transaction.abort();if(!settled){settled=true;reject(error);}return;}
          seen++;
          if(keepGoing===false||seen>=limit){finish();return;}
          cursor.continue();
        };
        request.onerror=()=>{if(!settled){settled=true;reject(request.error||new Error("IndexedDB cursor failed"));}};
        transaction.onabort=()=>{if(!settled){settled=true;reject(transaction.error||new Error("IndexedDB transaction aborted"));}};
      });
    }
    async putMany(storeName,rows){
      const db=await this.open();
      return new Promise((resolve,reject)=>{
        const transaction=db.transaction(storeName,"readwrite"),store=transaction.objectStore(storeName);
        rows.forEach(row=>store.put(row));
        transaction.oncomplete=()=>resolve(rows.length);
        transaction.onerror=transaction.onabort=()=>reject(transaction.error||new Error("IndexedDB transaction failed"));
      });
    }
    put(storeName,value){return this.run(storeName,"readwrite",store=>store.put(value));}
    delete(storeName,key){return this.run(storeName,"readwrite",store=>store.delete(key));}
    clear(storeName){return this.run(storeName,"readwrite",store=>store.clear());}
  }

  /* /src/core/database.js */
  const GPDatabase={
    adapter:null,
    use(adapter){this.adapter=adapter;return this;},
    requireAdapter(){if(!this.adapter)throw new Error("GP storage adapter is not configured");return this.adapter;},
    getTrackFeatures(contentKey){return this.requireAdapter().get("trackFeatures",contentKey);},
    saveTrackFeatures(record){return this.requireAdapter().put("trackFeatures",record);},
    deleteTrackFeatures(contentKey){return this.requireAdapter().delete("trackFeatures",contentKey);},
    getTrackCache(contentKey){return this.requireAdapter().get("trackCache",contentKey);},getAllTrackCaches(){return this.requireAdapter().getAll("trackCache");},getAllTrackCacheKeys(){return this.requireAdapter().getAllKeys("trackCache");},iterateTrackCaches(onRow){return this.requireAdapter().iterate("trackCache","readonly",onRow);},getAllTrackFeatures(){return this.requireAdapter().getAll("trackFeatures");},
    countStore(storeName){return this.requireAdapter().count(storeName);},
    getTrackCacheByFileIdentity(fileIdentity){return this.requireAdapter().getByIndex("trackCache","fileIdentity",fileIdentity);},
    getTrackCacheByEssenceKey(audioEssenceKey){return this.requireAdapter().getByIndex("trackCache","audioEssenceKey",audioEssenceKey);},
    getTrackCacheBySpectrumId(spectrumId){return this.requireAdapter().getByIndex("trackCache","spectrumId",spectrumId);},
    getTrackCacheByRecognitionIndex(indexName,value){return value?this.requireAdapter().getByIndex("trackCache",indexName,value):Promise.resolve(null);},
    addTrackCache(record){return this.requireAdapter().run("trackCache","readwrite",store=>store.add(record));},
    saveTrackCache(record){return this.requireAdapter().put("trackCache",record);},
    addBehaviorEvent(event){return this.requireAdapter().put("behaviorEvents",event);},
    getBehaviorEvents(){return this.requireAdapter().getAll("behaviorEvents");},
    getBehaviorEventsByType(type){return this.requireAdapter().getAllByIndex("behaviorEvents","type",type);},
    async getRecentBehaviorEvents(minTimestamp=0,limit=12000){
      const ad=this.requireAdapter();
      if(typeof ad.iterate!=="function"){
        const all=await ad.getAll("behaviorEvents")||[];
        return all.filter(ev=>(Number(ev?.timestamp)||0)>=minTimestamp).sort((a,b)=>(Number(a?.timestamp)||0)-(Number(b?.timestamp)||0)).slice(-limit);
      }
      const range=(typeof IDBKeyRange!=="undefined"&&minTimestamp>0)?IDBKeyRange.lowerBound(minTimestamp):null;
      const rows=[];
      await ad.iterate("behaviorEvents","readonly",value=>{
        if(value&&(Number(value.timestamp)||0)>=minTimestamp)rows.push(value);
      },{indexName:"timestamp",range,direction:"prev",limit});
      rows.reverse();
      return rows;
    },
    saveUserModel(model){return this.requireAdapter().put("userModel",model);},
    getUserModel(id){return this.requireAdapter().get("userModel",id||"default");},
    saveRecommendations(record){return this.requireAdapter().put("recommendations",record);},
    getRecommendations(id){return this.requireAdapter().get("recommendations",id||"daily");}
  };
  const GPBrowserStorage=Object.freeze({
    getLocal(key){return localStorage.getItem(key);},
    setLocal(key,value){localStorage.setItem(key,value);},
    removeLocal(key){localStorage.removeItem(key);}
  });

  /* /src/storage/data-vault.js
     The browser's storage stays the live copy, so playing music never touches the disk. data/db holds a saved copy, in the same
     records, written about once an hour (or on leaving the tab, if it's been ten minutes) and only for what has changed. Covers are
     image files shared between tracks. Reading from disk or importing only adds: no record is deleted, and play counts keep the higher. */
  const GPDataVault=(()=>{
    const DB_NAME="glass-player-gen4",DB_VERSION=5,FORMAT="glass-player-export",HOURLY=3600000,LEAVING=600000,BATCH_ROWS=50,BATCH_BYTES=64*1048576;
    const STORES=Object.freeze({trackCache:"contentKey",trackFeatures:"contentKey",behaviorEvents:"id",userModel:"id",recommendations:"id"});
    const HISTORY="glassPlayerHistory",PREFS="glassPlayerPrefs",SIDEBAR="glassPlayerSidebarCollapsed",PLAYLISTS="glassPlayerPlaylists",FAVORITES="glassPlayerFavorites",REVISION="glassPlayerDiskRevision";
    const SYNC_THROTTLE_MS=15000;
    const EXTENSIONS=Object.freeze({"image/png":"png","image/jpeg":"jpg","image/webp":"webp","image/gif":"gif"});
    const onDisk = location.protocol.startsWith("http") || location.protocol === "app:" || location.protocol === "nexus:" || location.protocol === "file:" || Boolean(window.macxWindow || window.electronAPI || window.__ELECTRON__ || window.glassAPI);
    const adapter=()=>GPDatabase.requireAdapter();
    let lastFlushAt=Date.now(),lastSyncCheckAt=0,syncingLocal=null,flushing=null,importing=false,reporter=null,coverRefs=null,savedAt=0,state=onDisk?"ready":"unavailable",notify=()=>{};
    const setState=value=>{state=value;notify(status());};
    const progress=(percent,phase,completed,total)=>reporter?.({percent:Math.min(100,percent),phase,completed,total});
    const nextPaint=()=>new Promise(resolve=>setTimeout(resolve));
    const FINISHED="glassPlayerDataFinished";
    const rowWeight=store=>store==="trackCache"?200:1;   // a track carries its covers, so it takes far longer than any other record: the bar follows the work
    const weigh=counts=>Object.entries(counts).reduce((sum,[store,count])=>sum+count*rowWeight(store),0)||1;
    const status=()=>Object.freeze({state,savedAt});
    const knownRevision=()=>Number(GPBrowserStorage.getLocal(REVISION))||0;
    const stamp=row=>row.updatedAt||row.analyzedAt||row.generatedAt||row.savedAt||row.timestamp||0;
    const toHex=buffer=>[...new Uint8Array(buffer)].map(byte=>byte.toString(16).padStart(2,"0")).join("");
    const hashOf=async data=>toHex(await crypto.subtle.digest("SHA-256",data));
    const docText=rows=>`[\n${rows.map(row=>JSON.stringify(row)).join(",\n")}\n]`;
    async function readDisk(path){
      const response=await fetch(`/db/${path}`);
      if(response.status===404)return null;
      if(!response.ok)throw new Error(`Disk read failed: ${path}`);
      return path.startsWith("covers/")?response.blob():response.json();
    }
    async function writeDisk(path,body,headers){
      const response=await fetch(`/db/${path}`,{method:"PUT",headers:{"X-GP":"1",...headers},body});
      if(!response.ok)throw Object.assign(new Error(`Disk write failed: ${path}`),{status:response.status});
    }
    const ISO_DATE_RE=/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
    const parseIsoTimestamp=value=>{
      if(typeof value!=="string"||!ISO_DATE_RE.test(value))return NaN;
      return Date.parse(value);
    };
    // Merging two histories never lowers a count or timestamp, whichever copy is behind
    function mergeHigher(a,b){
      if(typeof a==="number"&&typeof b==="number")return Math.max(a,b);
      if(typeof a==="string"&&typeof b==="string"){
        const ta=parseIsoTimestamp(a),tb=parseIsoTimestamp(b);
        if(Number.isFinite(ta)&&Number.isFinite(tb))return Math.max(ta,tb)===ta?a:b;
        if(Number.isFinite(ta)&&!b.trim())return a;
        if(Number.isFinite(tb)&&!a.trim())return b;
      }
      if(Array.isArray(a)&&Array.isArray(b))return Array.from(new Set([...a,...b]));
      if(a&&b&&typeof a==="object"&&typeof b==="object"&&!Array.isArray(a)&&!Array.isArray(b)){
        const merged={...a};
        for(const key of Object.keys(b))merged[key]=key in a?mergeHigher(a[key],b[key]):b[key];
        return merged;
      }
      return b??a;
    }
    const parseLocal=key=>{try{return JSON.parse(GPBrowserStorage.getLocal(key));}catch(error){return null;}};
    const parseJsonValue=val=>{
      if(typeof val==="string"){try{return JSON.parse(val);}catch(error){return null;}}
      return val&&typeof val==="object"?val:null;
    };
    const playlistUpdatedMs=pl=>{
      if(!pl||typeof pl!=="object")return 0;
      const raw=pl.updatedAt??pl.createdAt;
      if(typeof raw==="number")return Number.isFinite(raw)?raw:0;
      if(typeof raw==="string"){const ts=Date.parse(raw);return Number.isFinite(ts)?ts:0;}
      return 0;
    };
    function mergePlaylistsById(localList,incomingList,preferIncomingOnTie){
      const byId=new Map(),order=[];
      const upsert=(list,preferOnTie)=>{
        if(!Array.isArray(list))return;
        for(const pl of list){
          if(!pl||typeof pl!=="object")continue;
          const id=String(pl.id??"").trim();
          if(!id)continue;
          if(!byId.has(id)){byId.set(id,pl);order.push(id);continue;}
          const prevTs=playlistUpdatedMs(byId.get(id)),nextTs=playlistUpdatedMs(pl);
          if(nextTs>prevTs||(preferOnTie&&nextTs===prevTs))byId.set(id,pl);
        }
      };
      upsert(localList,false);
      upsert(incomingList,Boolean(preferIncomingOnTie));
      return order.map(id=>byId.get(id));
    }
    function mergeFavoritesUnion(localList,incomingList){
      const out=[],seen=new Set();
      for(const list of [localList,incomingList]){
        if(!Array.isArray(list))continue;
        for(const item of list){
          const key=typeof item==="string"?item:JSON.stringify(item);
          if(!key||seen.has(key))continue;
          seen.add(key);
          out.push(item);
        }
      }
      return out;
    }
    function mergeLocal(incoming,replace){
      if(!incoming||typeof incoming!=="object")return;
      if(incoming[HISTORY]){
        try{
          const incomingHistory=parseJsonValue(incoming[HISTORY]);
          if(incomingHistory&&typeof incomingHistory==="object"&&!Array.isArray(incomingHistory)){
            const merged=mergeHigher(parseLocal(HISTORY),incomingHistory);
            GPBrowserStorage.setLocal(HISTORY,JSON.stringify(merged));
          }
        }catch(error){}
      }
      if(incoming[PLAYLISTS]!=null){
        const incomingPlaylists=parseJsonValue(incoming[PLAYLISTS]);
        if(Array.isArray(incomingPlaylists)){
          const mergedPlaylists=mergePlaylistsById(parseLocal(PLAYLISTS),incomingPlaylists,replace);
          GPBrowserStorage.setLocal(PLAYLISTS,JSON.stringify(mergedPlaylists));
        }
      }
      if(incoming[FAVORITES]!=null){
        const incomingFavorites=parseJsonValue(incoming[FAVORITES]);
        if(Array.isArray(incomingFavorites)){
          const mergedFavorites=mergeFavoritesUnion(parseLocal(FAVORITES),incomingFavorites);
          GPBrowserStorage.setLocal(FAVORITES,JSON.stringify(mergedFavorites));
        }
      }
      for(const key of [PREFS,SIDEBAR])if(incoming[key]!=null&&(replace||GPBrowserStorage.getLocal(key)==null))GPBrowserStorage.setLocal(key,incoming[key]);
    }
    async function syncNewerLocalFromDisk(manifest){
      if(!manifest||Number(manifest.revision)<=knownRevision())return false;
      const diskLocal=await readDisk("local.json");
      if(diskLocal&&typeof diskLocal==="object")mergeLocal(diskLocal,false);
      GPBrowserStorage.setLocal(REVISION,String(manifest.revision));
      savedAt=manifest.savedAt||savedAt;
      try{window.dispatchEvent(new CustomEvent("gp:disk-history-synced",{detail:{revision:manifest.revision}}));}catch(error){}
      return true;
    }
    function checkDiskLocalSync(force=false){
      if(!onDisk||importing||flushing||syncingLocal)return Promise.resolve(false);
      const now=Date.now();
      if(!force&&now-lastSyncCheckAt<SYNC_THROTTLE_MS)return Promise.resolve(false);
      lastSyncCheckAt=now;
      return syncingLocal=(async()=>{
        try{
          const manifest=await readDisk("manifest.json");
          if(manifest&&Number(manifest.revision)>knownRevision()){
            return await syncNewerLocalFromDisk(manifest);
          }
          return false;
        }catch(error){return false;}
        finally{syncingLocal=null;}
      })();
    }
    async function revive(value){
      if(!value||typeof value!=="object")return value;
      if(value.__file)return new Blob([await readDisk(value.__file)],{type:value.type});
      if(value.__blob!==undefined||value.__bytes!==undefined){
        const bytes=Uint8Array.from(atob(value.data),char=>char.charCodeAt(0));
        if(value.__blob!==undefined)return new Blob([bytes],{type:value.__blob});
        return value.__bytes==="ArrayBuffer"?bytes.buffer:new globalThis[value.__bytes](bytes.buffer);
      }
      if(Array.isArray(value))return Promise.all(value.map(revive));
      const out={};
      for(const key of Object.keys(value))out[key]=await revive(value[key]);
      return out;
    }
    // Writes rows in batches, keeping any local record that is as new as the incoming one (replace: the local copy is empty, so anything there is only a start-up default)
    function rowWriter(store,replace){
      const keyPath=STORES[store];
      let local=null,batch=[],bytes=0,written=0;
      const flushBatch=async()=>{
        const rows=[];
        for(const row of batch)rows.push(await revive(row));
        batch=[];bytes=0;
        if(rows.length){await adapter().putMany(store,rows);written+=rows.length;}
      };
      return{
        async add(row,size=0){
          if(row.folderHandle)return;   // a folder's permission belongs to the browser it was granted in
          if(!local){
            local=new Map();
            if(typeof adapter().iterate==="function"){
              await adapter().iterate(store,"readonly",item=>{if(item)local.set(item[keyPath],stamp(item));});
            }else{
              (await adapter().getAll(store)).forEach(item=>local.set(item[keyPath],stamp(item)));
            }
          }
          const known=local.get(row[keyPath]);
          if(!replace&&known!==undefined&&known>=stamp(row))return;
          batch.push(row);bytes+=size;
          if(batch.length>=BATCH_ROWS||bytes>=BATCH_BYTES)await flushBatch();
        },
        async finish(){await flushBatch();return written;}
      };
    }
    async function localIsEmpty(){
      const ad=adapter();
      const [trackCount,eventCount]=typeof ad.count==="function"
        ? await Promise.all([ad.count("trackCache"),ad.count("behaviorEvents")])
        : await Promise.all([ad.getAll("trackCache").then(r=>r.length),ad.getAll("behaviorEvents").then(r=>r.length)]);
      const history=parseLocal(HISTORY);
      return !trackCount&&!eventCount&&!Object.keys(history?.songs||{}).length;
    }
    async function pullFromDisk(manifest,replace){
      const total=weigh(manifest.counts||{});
      let done=0,count=0;
      const rowTotal=Object.values(manifest.counts||{}).reduce((sum,value)=>sum+value,0);
      mergeLocal(await readDisk("local.json")||{},replace);
      for(const store of Object.keys(STORES)){
        const writer=rowWriter(store,replace);
        for(const row of await readDisk(`${store}.json`)||[]){
          await writer.add(row);
          done+=rowWeight(store);count++;
          if(!(count%10))progress(done/total*100,"restore",count,rowTotal);
        }
        await writer.finish();
      }
      GPBrowserStorage.setLocal(REVISION,String(manifest.revision));
    }
    // What came back, for the message once the page has reloaded
    async function summary(){
      const ad=adapter();
      const [trackCount,eventCount]=typeof ad.count==="function"
        ? await Promise.all([ad.count("trackCache"),ad.count("behaviorEvents")])
        : await Promise.all([ad.getAll("trackCache").then(r=>r.length),ad.getAll("behaviorEvents").then(r=>r.length)]);
      return{tracks:trackCount,events:eventCount,songs:Object.keys(parseLocal(HISTORY)?.songs||{}).length};
    }
    async function markFinished(){sessionStorage.setItem(FINISHED,JSON.stringify(await summary()));}
    function takeFinished(){
      const value=sessionStorage.getItem(FINISHED);
      sessionStorage.removeItem(FINISHED);
      return value?JSON.parse(value):null;
    }
    // A cover already on disk isn't read again: rows point at it by track, kind and size
    async function loadCoverRefs(){
      coverRefs=new Map();
      for(const row of await readDisk("trackCache.json")||[])for(const field of ["coverBlob","thumbBlob"])if(row[field]?.__file)coverRefs.set(`${row.contentKey}:${field}:${row[field].size}`,row[field]);
    }
    async function coverRef(row,field){
      const blob=row[field];
      if(!blob)return blob??null;
      const key=`${row.contentKey}:${field}:${blob.size}`;
      if(coverRefs.has(key))return coverRefs.get(key);
      const bytes=await blob.arrayBuffer(),name=`covers/${await hashOf(bytes)}.${EXTENSIONS[blob.type]||"bin"}`;
      await writeDisk(name,bytes);
      const ref={__file:name,type:blob.type,size:blob.size};
      coverRefs.set(key,ref);
      return ref;
    }
    async function saveToDisk(attempt=0){
      const manifest=await readDisk("manifest.json");
      const base=manifest?.revision||0;
      let diskLocal=null,mergedExternal=false;
      if(base&&base>knownRevision()){
        diskLocal=await readDisk("local.json");
        if(diskLocal&&typeof diskLocal==="object"){mergeLocal(diskLocal,false);mergedExternal=true;}
      }else if(base&&base!==knownRevision()){setState("conflict");return false;}
      if(!base&&await localIsEmpty())return false;
      if(!coverRefs)await loadCoverRefs();
      const counts={},files={};
      const encoder=new TextEncoder();
      let changed=!base;
      const flushDoc=async(name,text)=>{
        files[name]=await hashOf(encoder.encode(text));
        if(files[name]===manifest?.files?.[name])return;
        await writeDisk(name,text);
        changed=true;
      };
      const ad=adapter();
      for(const store of Object.keys(STORES)){
        if(store==="trackCache"&&typeof ad.getAllKeys==="function"){
          const keys=await ad.getAllKeys(store),parts=[];
          for(let index=0;index<keys.length;index++){
            const row=await ad.get(store,keys[index]);
            if(!row||row.folderHandle)continue;
            row.coverBlob=await coverRef(row,"coverBlob");row.thumbBlob=await coverRef(row,"thumbBlob");
            parts.push(JSON.stringify(row));
            if(!(index%10))progress(index/Math.max(1,keys.length)*100,"disk",index,keys.length);
          }
          counts[store]=parts.length;
          await flushDoc(`${store}.json`,`[\n${parts.join(",\n")}\n]`);
          parts.length=0;
          continue;
        }
        const rows=(await ad.getAll(store)).filter(row=>!row.folderHandle);
        if(store==="trackCache")for(let index=0;index<rows.length;index++){
          const row=rows[index];
          row.coverBlob=await coverRef(row,"coverBlob");row.thumbBlob=await coverRef(row,"thumbBlob");
          if(!(index%10))progress(index/rows.length*100,"disk",index,rows.length);
        }
        counts[store]=rows.length;
        await flushDoc(`${store}.json`,docText(rows));
      }
      if(!diskLocal&&base)diskLocal=await readDisk("local.json").catch(()=>null);
      const localPayload={...(diskLocal&&typeof diskLocal==="object"?diskLocal:{}),[HISTORY]:GPBrowserStorage.getLocal(HISTORY),[PREFS]:GPBrowserStorage.getLocal(PREFS),[SIDEBAR]:GPBrowserStorage.getLocal(SIDEBAR)};
      for(const key of [PLAYLISTS,FAVORITES]){const val=GPBrowserStorage.getLocal(key);if(val!=null)localPayload[key]=val;}
      await flushDoc("local.json",JSON.stringify(localPayload));
      if(!changed)return false;
      const next={format:1,revision:base+1,savedAt:Date.now(),files,counts};
      try{
        await writeDisk("manifest.json",JSON.stringify(next,null,2),{"X-GP-Base":String(base)});
      }catch(error){
        if(error&&error.status===409){
          const latestLocal=await readDisk("local.json").catch(()=>null);
          if(latestLocal&&typeof latestLocal==="object"){
            mergeLocal(latestLocal,false);
            try{window.dispatchEvent(new CustomEvent("gp:disk-history-synced",{detail:{conflict:true}}));}catch(e){}
          }
          if(attempt<2)return saveToDisk(attempt+1);
        }
        throw error;
      }
      GPBrowserStorage.setLocal(REVISION,String(next.revision));
      savedAt=next.savedAt;
      if(mergedExternal){
        try{window.dispatchEvent(new CustomEvent("gp:disk-history-synced",{detail:{revision:next.revision}}));}catch(error){}
      }
      return true;
    }
    function flush(onProgress){
      if(!onDisk||importing)return Promise.resolve(false);   // an import saves once it has finished
      lastFlushAt=Date.now();
      reporter=typeof onProgress==="function"?onProgress:null;
      return flushing??=saveToDisk().then(saved=>{if(state!=="conflict")setState("ready");return saved;},error=>{console.warn("[GP Data]",error);setState(error.status===409?"conflict":"failed");return false;}).finally(()=>{flushing=null;reporter=null;});
    }
    async function start({beforeReload,onStatus,onProgress}={}){
      notify=onStatus||notify;
      notify(status());
      if(!onDisk)return;
      try{
        const manifest=await readDisk("manifest.json");
        savedAt=manifest?.savedAt||0;
        if(manifest&&manifest.revision!==knownRevision()){
          const replace=await localIsEmpty();
          if(replace){
            reporter=onProgress;
            await pullFromDisk(manifest,true);
            reporter=null;
            await markFinished();
            beforeReload?.();
            location.reload();
            return;
          }
          // IndexedDB is the live copy. Still merge newer disk local.json history monotonically without reloading.
          if(Number(manifest.revision)>knownRevision())await syncNewerLocalFromDisk(manifest);
          else GPBrowserStorage.setLocal(REVISION,String(manifest.revision));
        }
        if(!manifest)setTimeout(flush,60000);
        notify(status());
      }catch(error){console.warn("[GP Data]",error);setState("failed");return;}
      setInterval(flush,HOURLY);
      window.addEventListener("focus",()=>{void checkDiskLocalSync(false);});
      document.addEventListener("visibilitychange",()=>{if(document.hidden&&Date.now()-lastFlushAt>=LEAVING)flush();else if(!document.hidden)void checkDiskLocalSync(false);});
    }
    const toBase64=blob=>new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(",")[1]||"");reader.onerror=()=>reject(reader.error);reader.readAsDataURL(blob);});
    async function encode(value){
      if(value instanceof Blob)return{__blob:value.type,data:await toBase64(value)};
      if(value instanceof ArrayBuffer||ArrayBuffer.isView(value))return{__bytes:value.constructor.name,data:await toBase64(new Blob([value]))};
      if(Array.isArray(value))return Promise.all(value.map(encode));
      if(value===null||typeof value!=="object"||value instanceof Date)return value;
      if(window.FileSystemHandle&&value instanceof FileSystemHandle)return{__handle:value.kind,name:value.name};
      const out={};
      for(const key of Object.keys(value))out[key]=await encode(value[key]);
      return out;
    }
    // One record to a line, in parts, so the size of a library never hits the limit on one string. It's still ordinary JSON
    async function exportFile(onProgress){
      const local={},ad=adapter();
      const storeNames=Object.keys(STORES);
      const countMap={};
      for(const store of storeNames){
        countMap[store]=typeof ad.count==="function"?await ad.count(store):(await ad.getAll(store)).length;
      }
      const total=weigh(countMap);
      const rowTotal=Object.values(countMap).reduce((sum,len)=>sum+len,0);
      let done=0,count=0;
      for(const key of [HISTORY,PREFS,SIDEBAR]){const value=GPBrowserStorage.getLocal(key);if(value!=null)local[key]=value;}
      const parts=[`{"format":"${FORMAT}","version":2,"exportedAt":${JSON.stringify(new Date().toISOString())},"localStorage":${JSON.stringify(local)},"indexedDB":{"${DB_NAME}":{"version":${DB_VERSION},"stores":{\n`];
      let firstStore=true;
      for(const store of storeNames){
        parts.push(`${firstStore?"":",\n"}"${store}":[\n`);firstStore=false;
        if(typeof ad.getAllKeys==="function"){
          const keys=await ad.getAllKeys(store);
          for(let index=0;index<keys.length;index++){
            const row=await ad.get(store,keys[index]);
            parts.push(`${index?",\n":""}${JSON.stringify(await encode(row))}`);
            done+=rowWeight(store);count++;
            if(!(count%10)){onProgress?.({percent:done/total*100,phase:"export",completed:count,total:rowTotal});await nextPaint();}
          }
        }else{
          const rows=await ad.getAll(store);
          for(let index=0;index<rows.length;index++){
            parts.push(`${index?",\n":""}${JSON.stringify(await encode(rows[index]))}`);
            done+=rowWeight(store);count++;
            if(!(count%10)){onProgress?.({percent:done/total*100,phase:"export",completed:count,total:rowTotal});await nextPaint();}
          }
        }
        parts.push("\n]");
      }
      parts.push("}}}}\n");
      return new Blob(parts,{type:"application/json"});
    }
    async function* fileLines(file,onChunk){
      const reader=file.stream().pipeThrough(new TextDecoderStream()).getReader();
      let pending=[];   // only each new piece is searched, as an older export is one very long line
      for(;;){
        const {value,done}=await reader.read();
        if(done)break;
        onChunk(value);
        let start=0,end;
        while((end=value.indexOf("\n",start))>=0){
          pending.push(value.slice(start,end));
          yield pending.join("");
          pending=[];
          start=end+1;
        }
        if(start<value.length)pending.push(value.slice(start));
      }
      if(pending.length)yield pending.join("");
    }
    // Takes this format, and the older export that's all on one line. Other apps' data in that file stays out
    async function importFile(file,onProgress){
      importing=true;
      await flushing;
      reporter=onProgress||null;
      try{await readImport(file);await markFinished();}finally{importing=false;reporter=null;}
    }
    async function readImport(file){
      const replace=await localIsEmpty();
      let isFirst=true,writer=null,total=0,recognised=false,oneLine=null,read=0;
      const onChunk=chunk=>{
        oneLine??=!chunk.startsWith(`{"format":"${FORMAT}"`);
        read+=chunk.length;
        progress(read/file.size*(oneLine?40:100),"read");
      };
      for await(const line of fileLines(file,onChunk)){
        if(isFirst){
          isFirst=false;
          if(line.startsWith(`{"format":"${FORMAT}"`)){
            mergeLocal(JSON.parse(`${line}}}}}`).localStorage||{},true);
            recognised=true;
            continue;
          }
          progress(40,"read");
          await nextPaint();
          const data=JSON.parse(line),stores=data.indexedDB?.[DB_NAME]?.stores;
          if(!stores)break;
          const rowCount=Object.keys(STORES).reduce((sum,store)=>sum+(stores[store]?.length||0),0);
          const weight=weigh(Object.fromEntries(Object.keys(STORES).map(store=>[store,stores[store]?.length||0])));
          let done=0,count=0;
          recognised=true;
          mergeLocal(data.localStorage||{},true);
          for(const store of Object.keys(STORES)){
            const rows=rowWriter(store,replace);
            for(const row of stores[store]||[]){
              await rows.add(row,row.coverBlob?.data?.length||0);
              done+=rowWeight(store);count++;
              if(!(count%10))progress(40+done/weight*60,"restore",count,rowCount);
            }
            total+=await rows.finish();
          }
          continue;
        }
        const opening=line.match(/^,?"(\w+)":\[$/);
        if(opening){writer=STORES[opening[1]]?rowWriter(opening[1],replace):null;continue;}
        if(line.startsWith("]")){if(writer)total+=await writer.finish();writer=null;continue;}
        if(writer)await writer.add(JSON.parse(line.endsWith(",")?line.slice(0,-1):line),line.length);
      }
      if(!recognised)throw new Error("Not a Glass Player export");
      return total;
    }
    return Object.freeze({start,flush,checkDiskLocalSync,status,exportFile,importFile,takeFinished});
  })();
