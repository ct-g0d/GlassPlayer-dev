  GPModules.register("createBrowserFileAdapter",function createBrowserFileAdapter({fileInput,folderInput,storage}){
    const DEFAULT_MUSIC_FOLDER_ID="defaultMusicFolder";
    const DEFAULT_STUDY_FOLDER_ID="defaultStudyFolder";
    function pick(input){return new Promise(resolve=>{if(!input){resolve([]);return;}const done=()=>{input.removeEventListener("change",done);resolve(Array.from(input.files||[]));};input.addEventListener("change",done,{once:true});input.click();});}
    const nativeMusic=globalThis.glassAPI?.music||null;
    const nativeStudy=globalThis.glassAPI?.study||null;
    function nativeBridge(kind){return kind==="study"?(nativeStudy||globalThis.glassAPI?.study||null):(nativeMusic||globalThis.glassAPI?.music||null);}
    function supportsPersistedFolder(kind="music"){if(nativeBridge(kind))return true;return typeof globalThis.showDirectoryPicker==="function"&&typeof storage?.getRecommendation==="function"&&typeof storage?.saveRecommendation==="function";}
    function supportsPersistedAudioFolder(){return supportsPersistedFolder("music");}
    async function hasReadPermission(handle){try{return handle?.kind==="directory"&&await handle.queryPermission({mode:"read"})==="granted";}catch(error){return false;}}
    async function filesFromDirectory(handle){
      const files=[];
      async function visit(directory){for await(const entry of directory.values()){if(entry.kind==="file")files.push(await entry.getFile());else if(entry.kind==="directory")await visit(entry);}}
      await visit(handle);return files;
    }
    /* Electron: the music folder is remembered by the main process (a native folder dialog, no permission prompt) and listed
       again at every start-up. Each song becomes a file-shaped object that reads its bytes from app://…/music/<path> with
       Range requests, so recognition reads only the few samples it needs, and playback streams the same URL (gpUrl). */
    const AUDIO_TYPES={mp3:"audio/mpeg",flac:"audio/flac",wav:"audio/wav",ogg:"audio/ogg",m4a:"audio/mp4",aac:"audio/aac",wma:"audio/x-ms-wma",opus:"audio/opus"};
    function diskFile(entry,folderName,kind="music"){
      const prefix=kind==="study"?"/study/":"/music/";
      const url=`${location.origin}${prefix}${entry.rel.split("/").map(encodeURIComponent).join("/")}`,size=entry.size;
      const read=(start,end)=>end<=start?Promise.resolve(new ArrayBuffer(0)):fetch(url,{headers:{Range:`bytes=${start}-${end-1}`}}).then(response=>{if(!response.ok)throw new Error(`Cannot read ${entry.rel} (${response.status})`);return response.arrayBuffer();});
      const clamp=(value,fallback,length)=>{if(value===undefined)return fallback;value=Math.trunc(Number(value)||0);return value<0?Math.max(0,length+value):Math.min(value,length);};
      const part=(offset,length,type)=>({size:length,type,arrayBuffer:()=>read(offset,offset+length),
        slice:(start,end,sliceType="")=>{const s=clamp(start,0,length),e=Math.max(s,clamp(end,length,length));return part(offset+s,e-s,sliceType);}});
      const ext=(entry.name.split(".").pop()||"").toLowerCase(),whole=part(0,size,AUDIO_TYPES[ext]||"");
      const addedAt=Number.isFinite(entry.addedAt)&&entry.addedAt>0?entry.addedAt:entry.lastModified;
      return Object.freeze({...whole,name:entry.name,lastModified:entry.lastModified,addedAt,webkitRelativePath:`${folderName}/${entry.rel}`,gpUrl:url,
        arrayBuffer:signal=>fetch(url,signal?{signal}:undefined).then(response=>response.arrayBuffer()),stream:()=>{const body=new TransformStream();fetch(url).then(response=>response.body.pipeTo(body.writable));return body.readable;}});
    }
    async function nativeFolderFiles(kind="music"){const bridge=nativeBridge(kind);if(!bridge)return [];const listing=await bridge.scan();return listing?listing.files.map(entry=>diskFile(entry,listing.name,kind)):[];}
    async function pickAndRememberFolderFor(kind="music",onSelected=()=>{}){
      const bridge=nativeBridge(kind);
      if(bridge){if(!await bridge.choose())throw Object.assign(new Error("No folder chosen"),{name:"AbortError"});await onSelected();return nativeFolderFiles(kind);}
      if(!supportsPersistedFolder(kind))return pick(folderInput);
      const handle=await globalThis.showDirectoryPicker({mode:"read"});
      await onSelected();
      const recordId=kind==="study"?DEFAULT_STUDY_FOLDER_ID:DEFAULT_MUSIC_FOLDER_ID;
      if(await hasReadPermission(handle))try{await storage.saveRecommendation({id:recordId,folderHandle:handle,savedAt:Date.now()});}catch(error){console.warn(`Default ${kind} folder persistence failed`,error);}
      return filesFromDirectory(handle);
    }
    async function restoreRememberedFolderFor(kind="music"){
      const bridge=nativeBridge(kind);
      if(bridge){try{return await nativeFolderFiles(kind);}catch(error){console.warn(`${kind} folder listing failed`,error);return [];}}
      if(!supportsPersistedFolder(kind))return [];
      const recordId=kind==="study"?DEFAULT_STUDY_FOLDER_ID:DEFAULT_MUSIC_FOLDER_ID;
      let record=null;try{record=await storage.getRecommendation(recordId);}catch(error){return [];}
      const handle=record?.folderHandle;if(!await hasReadPermission(handle))return [];
      try{return await filesFromDirectory(handle);}catch(error){return [];}
    }
    return Object.freeze({
      pickAudioFiles:()=>pick(fileInput),
      pickAudioFolder:()=>pick(folderInput),
      supportsPersistedAudioFolder,
      pickAndRememberAudioFolder:(onSelected)=>pickAndRememberFolderFor("music",onSelected),
      restoreRememberedAudioFolder:()=>restoreRememberedFolderFor("music"),
      hasNativeMusicFolder:()=>!!nativeBridge("music"),
      supportsPersistedStudyFolder:()=>supportsPersistedFolder("study"),
      pickAndRememberStudyFolder:(onSelected)=>pickAndRememberFolderFor("study",onSelected),
      restoreRememberedStudyFolder:()=>restoreRememberedFolderFor("study"),
      hasNativeStudyFolder:()=>!!nativeBridge("study")
    });
  });
