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
  const HISTORY_T2S_PAIRS="「“」”『‘』’㑯㑔㑳㑇㑶㐹㒺罔㓂寇㓨刾㕁却㕑厨㕘参㕥以㘚㘎㘭坳㜄㚯㜏㛣㝛宿㝠冥㠀岛㠏㟆㠯以㠶帆㡌帽㢘廉㤙恩㥦惬㥮㤘㨗捷㨪晃㨿据㩗携㩜㨫㩦携㩳㧐㩵擜㪚散㪟敦㬉暖㬪叠㯭橹㱃饮㳒法㴱深㼝碗㽞留㿜瘪䁻䀥䃮鿎䈰筲䊀糊䊷䌶䋙䌺䋚䌻䋹䌿䋻䌾䍦䍠䎱䎬䗬蜂䘏恤䘑脉䘚卒䙡䙌䛐词䛡话䜀䜧䝔獾䝼䞍䠀蹚䠶射䥇䦂䥑鿏䥥镰䥱䥾䦛䦶䦟䦷䬃飒䭾驮䯀䯅䰟魂䰾鲃䱷䲣䱽䲝䲁鳚䲘鳤䳘鹅䴉鹮䶊衄丟丢丣卯並并乗乘乹干乾干亁干亂乱亙亘亝斋亞亚亱夜亷廉亾亡佇伫佈布佔占併并來来侖仑侶侣侷局俁俣係系俔伣俠侠俥伡俬私俻备倀伥倆俩倈俫倉仓個个倐倏們们倖幸倣仿倫伦倲㑈倸睬偉伟偑㐽側侧偵侦偽伪傌㐷傑杰傖伧傘伞備备傚效傢家傭佣傯偬傳传傴伛債债傷伤傾倾僂偻僅仅僉佥僊仙働动僑侨僕仆僞伪僥侥僨偾僱雇價价儀仪儁俊儂侬億亿儈侩儉俭儌侥儎傤儐傧儔俦儕侪儘尽償偿優优儲储儷俪儸㑩儺傩儻傥儼俨兇凶兌兑兎兔兒儿兗兖兠兜內内兩两冄冉冊册冐冒冑胄冪幂冺泯凈净凍冻凜凛凢凡凱凯凴凭別别刦劫刧劫刪删刼劫剄刭則则剉锉剋克剎刹剏创剗刬剙创剛刚剝剥剮剐剳札剴剀創创剷铲剹戮劃划劄札劇剧劉刘劊刽劌刿劍剑劏㓥劑剂劒剑劚㔉効效勁劲勅敕勌倦動动務务勛勋勝胜勞劳勢势勦剿勩勚勱劢勳勋勵励勸劝勻匀匟炕匭匦匯汇匱匮匲奁匳奁區区協协卹恤卻却卽即厀膝厙厍厠厕厤历厭厌厰厂厲厉厴厣參参叄叁叢丛吒咤吚咿吳吴吶呐呂吕呌叫呪咒咊和咼呙員员哶咩唄呗唕唣唘启唚吣唸念啎忤問问啑喋啓启啗啖啞哑啟启啢唡啣衔喎㖞喚唤喪丧喫吃喬乔單单喲哟嗁啼嗆呛嗇啬嗊唝嗎吗嗚呜嗩唢嗶哔嘆叹嘍喽嘑呼嘓啯嘔呕嘖啧嘗尝嘜唛嘠嘎嘩哗嘮唠嘯啸嘰叽嘵哓嘷嗥嘸呒嘽啴噁恶噉啖噓嘘噚㖊噝咝噠哒噥哝噦哕噯嗳噲哙噴喷噸吨噹当嚀咛嚇吓嚌哜嚐尝嚕噜嚙啮嚥咽嚦呖嚨咙嚮向嚲亸嚳喾嚴严嚶嘤囀啭囁嗫囂嚣囅冁囈呓囉啰囌苏囑嘱囓啮囙因囪囱圅函圇囵國国圍围園园圓圆圖图團团坿附垜垛垻坝埡垭埰采執执堅坚堊垩堖垴堝埚堯尧報报場场塊块塋茔塏垲塒埘塗涂塚冢塟葬塢坞塤埙塲场塵尘塹堑墊垫墖塔墜坠墮堕墰坛墳坟墶垯墻墙墾垦壇坛壋垱壎埙壓压壘垒壙圹壚垆壜坛壞坏壟垄壠垅壢坜壩坝壪塆壯壮壺壶壻婿壼壸壽寿夘卯夠够夢梦夥伙夾夹奐奂奧奥奩奁奪夺奬奖奮奋奼姹妝妆妬妒妳你妷侄姉姊姍姗姙妊姦奸姪侄姸妍娛娱婁娄婣姻婦妇婬淫婭娅媍妇媧娲媯妫媰㛀媼媪媽妈媿愧嫋袅嫗妪嫰嫩嫵妩嫺娴嫻娴嫿婳嬀妫嬃媭嬈娆嬋婵嬌娇嬙嫱嬝袅嬡嫒嬤嬷嬪嫔嬭奶嬰婴嬸婶嬾懒孃娘孋㛤孌娈孫孙學学孼孽孿孪宂冗宮宫寀采寃冤寑寝寢寝實实寧宁審审寫写寬宽寳宝寵宠寶宝尅克將将專专尋寻對对導导尒尔尙尚尟鲜尠鲜尷尴屆届屍尸屓屃屛屏屜屉屢屡層层屨屦屬属屭屃岅坂岡冈峝峒峯峰峴岘島岛峽峡崍崃崑昆崗岗崙仑崢峥崬岽嵐岚嵗岁嵾㟥嶁嵝嶃崭嶄崭嶇岖嶔嵚嶗崂嶠峤嶢峣嶧峄嶨峃嶮崄嶸嵘嶺岭嶼屿嶽岳巋岿巒峦巔巅巖岩巰巯巵卮巹卺帀匝帋纸帥帅師师帬裙帳帐帶带幀帧幃帏幇帮幑徽幓㡎幗帼幘帻幙幕幚帮幟帜幣币幫帮幬帱幹干幾几庫库庻庶庽寓廁厕廂厢廄厩廈厦廎庼廐厩廕荫廚厨廝厮廟庙廠厂廡庑廢废廣广廩廪廬庐廳厅廵巡廹迫廻回弒弑弔吊弳弪張张強强彆别彈弹彌弥彎弯彔录彙汇彞彝彠彟彥彦彫雕彲彨彿佛徃往後后徑径從从徠徕徧遍復复徵征徹彻怱匆怳恍恆恒恠怪恡吝恥耻悅悦悞悮悤匆悵怅悶闷悽凄惏婪惡恶惥恿惱恼惲恽惷蠢惻恻愛爱愜惬愨悫愴怆愷恺愽博愾忾慄栗態态慍愠慘惨慙惭慚惭慟恸慣惯慤悫慪怄慫怂慮虑慳悭慴慑慶庆慺㥪慼戚慽戚慾欲憂忧憇憩憊惫憍㤭憐怜憑凭憒愦憖慭憚惮憤愤憫悯憮怃憲宪憶忆懇恳應应懌怿懍懔懞蒙懟怼懣懑懤㤽懧㤖懨恹懲惩懶懒懷怀懸悬懺忏懼惧懾慑戀恋戇戆戔戋戞戛戧戗戩戬戰战戱戯戲戏戶户戹厄扞捍抝拗拋抛拚拼挩捝挱挲挵弄挾挟捄救捨舍捫扪捱挨捲卷掃扫掄抡掆㧏掗挜掙挣掛挂採采掽碰揀拣揑捏揚扬換换揫揪揮挥揯搄揷插揹背搆构搇揿搉榷損损搖摇搗捣搤扼搥捶搨拓搯掏搵揾搶抢搾榨摃扛摑掴摜掼摟搂摯挚摳抠摶抟摺折摻掺撈捞撏挦撐撑撓挠撝㧑撟挢撡操撣掸撥拨撦扯撫抚撲扑撳揿撻挞撾挝撿捡擁拥擄掳擇择擊击擋挡擓㧟擔担擕携據据擠挤擣捣擥㧛擧举擬拟擯摈擰拧擱搁擲掷擴扩擷撷擺摆擻擞擼撸擽㧰擾扰攄摅攆撵攏拢攔拦攖撄攙搀攛撺攜携攝摄攢攒攣挛攤摊攩挡攪搅攬揽攷考敂叩敍叙敎教敓敚敗败敘叙敵敌數数敺驱斂敛斃毙斆敩斕斓斬斩斷断於于旂旗旣既旤祸旹时旾春昇升昬昏時时晉晋晝昼暈晕暉晖暘旸暢畅暫暂暱昵曄晔曆历曇昙曉晓曏向曖暧曠旷曡叠曨昽曬晒書书會会朞期朢望朧胧朮术朶朵東东杴锨枱台枴拐柵栅柺拐査查栁柳栞刊栢柏栰筏桒桑桮杯桺柳桿杆梔栀梘枧條条梟枭梲棁棄弃棊棋棖枨棗枣棟栋棡㭎棧栈棲栖棶梾椏桠椗碇椲㭏椶棕椷缄椾笺楊杨楓枫楥楦楨桢業业極极榘矩榦干榪杩榮荣榲榅榿桤構构槍枪槓杠槕桌槤梿槧椠槨椁槮椮槳桨槶椢槼椝樁桩樂乐樅枞樑梁樓楼標标樞枢樢㭤樣样樧榝樫㭴樳桪樸朴樹树樺桦樿椫橈桡橋桥橜橛機机橢椭橫横檁檩檉柽檔档檜桧檟槚檢检檣樯檮梼檯台檳槟檸柠檻槛櫃柜櫈凳櫓橹櫚榈櫛栉櫝椟櫞橼櫟栎櫥橱櫧槠櫨栌櫪枥櫫橥櫬榇櫱蘖櫳栊櫸榉櫻樱欄栏欅榉權权欏椤欒栾欖榄欝郁欞棂欵款欽钦歎叹歐欧歛敛歟欤歡欢歲岁歴历歷历歸归歿殁殀夭殘残殞殒殤殇殨㱮殫殚殭僵殮殓殯殡殰㱩殲歼殺杀殻壳殼壳毀毁毆殴毧绒毬球毿毵氂牦氈毡氊毡氌氇氣气氫氢氬氩氳氲氷冰氾泛汎泛汙污汚污決决沒没沖冲況况泝溯洩泄洶汹浹浃涇泾涖莅涗涚涼凉淒凄淚泪淛浙淥渌淨净淩凌淪沦淵渊淶涞淺浅渖沈渙涣減减渢沨渦涡測测渾浑湊凑湞浈湧涌湯汤湼涅溈沩準准溝沟溫温溮浉溳涢溼湿滄沧滅灭滌涤滎荥滙汇滛淫滬沪滯滞滲渗滷卤滸浒滻浐滾滚滿满漁渔漊溇漚沤漢汉漣涟漬渍漲涨漵溆漸渐漿浆潁颍潄漱潑泼潔洁潙沩潚㴋潛潜潤润潯浔潰溃潷滗潿涠澀涩澁涩澆浇澇涝澐沄澗涧澠渑澤泽澦滪澩泶澮浍澱淀澾㳠濁浊濃浓濄㳡濇涩濕湿濘泞濚溁濛蒙濜浕濟济濤涛濧㳔濫滥濰潍濱滨濶阔濺溅濼泺濾滤瀂澛瀅滢瀆渎瀇㲿瀉泻瀋沈瀏浏瀕濒瀘泸瀝沥瀟潇瀠潆瀦潴瀧泷瀨濑瀰弥瀲潋瀾澜灃沣灄滠灋法灑洒灕漓灘滩灝灏灠漤灡㳕灣湾灤滦灧滟灩滟災灾為为烏乌烖灾烴烃無无煉炼煑煮煒炜煗暖煙烟煢茕煥焕煩烦煬炀煱㶽熅煴熈熙熒荧熗炝熱热熲颎熾炽燁烨燄焰燈灯燉炖燒烧燙烫燜焖營营燦灿燬毁燭烛燴烩燶㶶燻熏燼烬燾焘爍烁爐炉爗烨爛烂爭争爲为爺爷爾尔牀床牆墙牋笺牎窗牐闸牓榜牕窗牘牍牠它牴抵牽牵犖荦犛牦犢犊犧牺狀状狥徇狹狭狽狈猂悍猙狰猨猿猶犹猻狲獁犸獃呆獄狱獅狮獎奖獘毙獧狷獨独獪狯獫猃獮狝獰狞獱㺍獲获獵猎獷犷獸兽獺獭獻献獼猕玀猡玅妙現现琖盏琱雕琺珐琿珲瑇玳瑋玮瑒玚瑣琐瑤瑶瑩莹瑪玛瑯琅瑲玱璉琏璡琎璢瑠璣玑璦瑷璫珰璯㻅環环璵玙璸瑸璽玺璿璇瓊琼瓏珑瓔璎瓚瓒甌瓯甎砖甕瓮甖罂甞尝產产産产甦苏甯宁畂亩畆亩畝亩畢毕畧略畫画畮亩異异畱留畵画當当疇畴疊叠疎疏疘肛疿痱痐蛔痙痉痠酸痲痳痺痹痾疴瘂痖瘉愈瘋疯瘍疡瘓痪瘖喑瘞瘗瘡疮瘧疟瘮瘆瘲疭瘺瘘瘻瘘療疗癄憔癅瘤癆痨癇痫癈废癉瘅癒愈癘疠癟瘪癡痴癢痒癤疖癥症癧疬癩癞癬癣癭瘿癮瘾癰痈癱瘫癲癫發发皁皂皐皋皚皑皜皓皰疱皷鼓皸皲皺皱盃杯盇盍盌碗盜盗盞盏盡尽監监盤盘盧卢盪荡眎视眞真眡视眥眦眾众睏困睜睁睞睐睠眷睪睾瞇眯瞖翳瞘眍瞜䁖瞞瞒瞭了瞶瞆瞼睑矁瞅矇蒙矓眬矙瞰矚瞩矯矫砲炮硃朱硜硁硤硖硨砗硯砚碕埼碩硕碪砧碭砀碸砜確确碼码碽䂵磑硙磚砖磟碌磠硵磣碜磧碛磯矶磽硗磾䃅礄硚礆硷礎础礙碍礦矿礪砺礫砾礬矾礱砻祕秘祘算祿禄禍祸禎祯禕祎禡祃禦御禪禅禮礼禰祢禱祷禿秃秈籼秊年秌秋秖只稅税稈秆稉粳稏䅉稜棱稟禀稬糯稭秸種种稱称稾稿穀谷穇䅟穌稣積积穎颖穠秾穡穑穢秽穤糯穨颓穩稳穫获穭穞穽阱窓窗窩窝窪洼窮穷窯窑窰窑窵窎窶窭窺窥窻窗竄窜竅窍竇窦竈灶竊窃竝并竢俟竪竖競竞筆笔筍笋筞策筧笕筩筒筯箸筴䇲箇个箋笺箏筝箒帚箠棰節节範范築筑篋箧篔筼篛箬篠筿篤笃篩筛篳筚簀箦簍篓簑蓑簒篡簞箪簡简簣篑簫箫簮簪簷檐簹筜簽签簾帘籃篮籌筹籐藤籔䉤籙箓籛篯籜箨籟籁籠笼籤签籩笾籪簖籬篱籮箩籲吁粃秕粧妆粵粤糉粽糝糁糞粪糧粮糰团糲粝糴籴糶粜糹纟糾纠紀纪紂纣約约紅红紆纡紇纥紈纨紉纫紋纹納纳紐纽紓纾純纯紕纰紖纼紗纱紘纮紙纸級级紛纷紜纭紝纴紡纺紥扎紬䌷紮扎細细紱绂紲绁紳绅紵纻紹绍紺绀紼绋紿绐絀绌終终絃弦組组絅䌹絆绊絎绗絏绁結结絕绝絛绦絝绔絞绞絡络絢绚給给絨绒絰绖統统絲丝絳绛絶绝絹绢綁绑綃绡綆绠綈绨綉绣綌绤綏绥綐䌼綑捆經经綜综綞缍綠绿綢绸綣绻綫线綬绶維维綯绹綰绾綱纲網网綳绷綴缀綵彩綸纶綹绺綺绮綻绽綽绰綾绫綿绵緄绲緇缁緊紧緋绯緐繁緑绿緒绪緓绬緔绱緗缃緘缄緙缂線线緜绵緝缉緞缎締缔緡缗緣缘緥褓緦缌編编緩缓緬缅緯纬緱缑緲缈練练緶缏緹缇緻致緼缊縈萦縉缙縊缢縋缒縐绉縑缣縕缊縗缞縛缚縝缜縞缟縟缛縣县縧绦縫缝縭缡縮缩縱纵縲缧縳䌸縴纤縵缦縶絷縷缕縹缥總总績绩繃绷繅缫繆缪繒缯織织繕缮繖伞繙翻繚缭繞绕繡绣繢缋繦襁繩绳繪绘繫系繭茧繮缰繯缳繰缲繳缴繸䍁繹绎繼继繽缤繾缱繿䍀纇颣纈缬纊纩續续纍累纏缠纓缨纔才纖纤纘缵纜缆缐线缽钵罃䓨罇樽罈坛罋瓮罌罂罎坛罰罚罵骂罷罢罸罚羅罗羆罴羈羁羋芈羗羌羢绒羣群羥羟羨羡義义羶膻翄翅習习翫玩翬翚翶翱翹翘翽翙耡锄耬耧耮耢聖圣聞闻聯联聰聪聲声聳耸聵聩聶聂職职聹聍聽听聾聋肅肃肎肯肐胳肧胚胷胸脃脆脅胁脇胁脈脉脗吻脛胫脣唇脩修脫脱脹胀腁胼腎肾腖胨腡脶腦脑腫肿腳脚腸肠膃腽膓肠膕腘膚肤膞䏝膠胶膩腻膽胆膾脍膿脓臈腊臉脸臋臀臍脐臏膑臕膘臘腊臙胭臚胪臝裸臟脏臠脔臢臜臥卧臨临臯皋臺台與与興兴舉举舊旧舖铺舘馆舩船艙舱艢樯艤舣艦舰艪橹艫舻艱艰艷艳芲花芻刍茘荔茲兹荊荆荳豆莊庄莖茎莢荚莧苋華华菴庵菸烟萇苌萊莱萬万萲萱萴荝萵莴葉叶葒荭葠参葤荮葦苇葯药葷荤蒐搜蒓莼蒔莳蒕蒀蒞莅蒼苍蓀荪蓆席蓋盖蓡参蓮莲蓯苁蓴莼蓽荜蔔卜蔕蒂蔘参蔞蒌蔣蒋蔥葱蔦茑蔭荫蕁荨蕆蒇蕎荞蕒荬蕓芸蕕莸蕘荛蕚萼蕢蒉蕩荡蕪芜蕭萧蕷蓣蕿萱薀蕰薈荟薊蓟薌芗薑姜薔蔷薘荙薟莶薦荐薩萨薳䓕薴苧薵䓓薹苔薺荠藍蓝藎荩藝艺藥药藪薮藭䓖藴蕴藶苈藹蔼藺蔺藼萱蘀萚蘄蕲蘆芦蘇苏蘊蕴蘋苹蘐萱蘓苏蘚藓蘞蔹蘢茏蘤花蘭兰蘺蓠蘿萝虆蔂處处虛虚虜虏號号虧亏虯虬蚘蛔蛕蛔蛺蛱蛻蜕蜆蚬蜋螂蜖蛔蜨蝶蝕蚀蝟猬蝦虾蝨虱蝯猿蝱虻蝸蜗螄蛳螎融螞蚂螡蚊螢萤螮䗖螻蝼螿螀蟁蚊蟄蛰蟇蟆蟈蝈蟎螨蟣虮蟬蝉蟯蛲蟲虫蟶蛏蟻蚁蠁蚃蠅蝇蠆虿蠍蝎蠏蟹蠐蛴蠑蝾蠒茧蠔蚝蠟蜡蠣蛎蠨蟏蠭蜂蠱蛊蠶蚕蠻蛮衂衄衆众衇脉衊蔑術术衕同衚胡衛卫衝冲衞卫衺邪袞衮袟帙袵衽裊袅裌袷裏里補补裝装裠裙裡里製制複复褌裈褘袆褭袅褲裤褳裢褸褛褻亵襃褒襇裥襉裥襍杂襏袯襖袄襝裣襠裆襤褴襪袜襬摆襯衬襲袭襴襕覇霸覈核覊羁見见覎觃規规覓觅覔觅視视覘觇覡觋覥觍覦觎覩睹親亲覬觊覯觏覲觐覷觑覺觉覽览覿觌觀观觝抵觴觞觶觯觸触訁讠訂订訃讣計计訊讯訌讧討讨訐讦訒讱訓训訕讪訖讫託托記记訛讹訝讶訟讼訢䜣訣诀訥讷訩讻訪访設设許许訴诉訶诃診诊註注証证詁诂詆诋詎讵詐诈詒诒詔诏評评詖诐詗诇詘诎詛诅詞词詠咏詡诩詢询詣诣試试詩诗詫诧詬诟詭诡詮诠詰诘話话該该詳详詵诜詶酬詼诙詿诖誄诔誅诛誆诓誇夸誌志認认誑诳誒诶誕诞誖悖誘诱誚诮語语誠诚誡诫誣诬誤误誥诰誦诵誨诲說说説说誰谁課课誶谇誹诽誼谊誾訚調调諂谄諄谆談谈諉诿請请諍诤諏诹諑诼諒谅論论諗谂諛谀諜谍諝谞諞谝諡谥諢诨諤谔諦谛諧谐諫谏諭谕諮咨諱讳諳谙諶谌諷讽諸诸諺谚諼谖諾诺謀谋謁谒謂谓謄誊謅诌謊谎謌歌謎谜謐谧謔谑謖谡謗谤謙谦謚谥講讲謝谢謠谣謡谣謨谟謫谪謬谬謭谫謳讴謹谨謾谩譁哗證证譌讹譎谲譏讥譔撰譖谮識识譙谯譚谭譜谱譟噪譫谵譭毁譯译議议譴谴護护譸诪譼䛓譽誉譾谫讀读讁谪讅谉變变讋詟讌䜩讎雠讐雠讒谗讓让讕谰讖谶讚赞讜谠讞谳讬托谘咨豈岂豎竖豐丰豓艳豔艳豬猪豶豮貍狸貓猫貙䝙貛獾貝贝貞贞貟贠負负財财貢贡貧贫貨货販贩貪贪貫贯責责貯贮貰贳貲赀貳贰貴贵貶贬買买貸贷貺贶費费貼贴貽贻貿贸賀贺賁贲賂赂賃赁賄贿賅赅資资賈贾賉恤賊贼賑赈賒赊賓宾賕赇賙赒賚赉賛赞賜赐賞赏賠赔賡赓賢贤賣卖賤贱賦赋賧赕質质賫赍賬账賭赌賰䞐賴赖賵赗賷赍賺赚賻赙購购賽赛賾赜贄贽贅赘贇赟贈赠贊赞贋赝贍赡贏赢贐赆贓赃贔赑贖赎贗赝贛赣贜赃赬赪趂趁趕赶趙赵趨趋趲趱跡迹跥跺踁胫踐践踫碰踰逾踴踊蹌跄蹏蹄蹕跸蹟迹蹠跖蹣蹒蹤踪蹧糟蹵蹴蹺跷躂跶躉趸躊踌躋跻躍跃躎䟢躑踯躒跞躓踬躕蹰躚跹躡蹑躥蹿躦躜躪躏躭耽躳躬躶裸軀躯車车軋轧軌轨軍军軑轪軒轩軔轫軛轭軟软軤轷軫轸軲轱軸轴軹轵軺轺軻轲軼轶軾轼較较輅辂輇辁輈辀載载輊轾輒辄輓挽輔辅輕轻輙辄輛辆輜辎輝辉輞辋輟辍輥辊輦辇輩辈輪轮輬辌輭软輯辑輳辏輸输輻辐輼辒輾辗輿舆轀辒轂毂轄辖轅辕轆辘轉转轍辙轎轿轔辚轟轰轡辔轢轹轤轳辠罪辢辣辤辞辦办辭辞辮辫辯辩農农辳农迴回迻移逈迥逕迳這这連连逥回逩奔逬迸週周進进遉侦遊游運运過过達达違违遙遥遜逊遞递遠远遡溯適适遯遁遲迟遶绕遷迁選选遺遗遼辽邁迈還还邇迩邊边邏逻邐逦郟郏郵邮鄆郓鄉乡鄒邹鄔邬鄖郧鄧邓鄭郑鄰邻鄲郸鄴邺鄶郐鄺邝酇酂酈郦酖鸩酧酬醃腌醆盏醕醇醖酝醜丑醞酝醟蒏醣糖醫医醬酱醯酰醱酦醻酬醼宴釀酿釁衅釃酾釅酽釋释釐厘釒钅釓钆釔钇釕钌釗钊釘钉釙钋針针釣钓釤钐釦扣釧钏釩钒釬焊釵钗釷钍釹钕釺钎釾䥺鈀钯鈁钫鈃钘鈄钭鈅钥鈈钚鈉钠鈍钝鈎钩鈐钤鈑钣鈒钑鈔钞鈕钮鈞钧鈡钟鈣钙鈥钬鈦钛鈧钪鈮铌鈰铈鈳钶鈴铃鈷钴鈸钹鈹铍鈺钰鈽钸鈾铀鈿钿鉀钾鉄铁鉅巨鉆钻鉈铊鉉铉鉋铇鉍铋鉑铂鉕钷鉗钳鉚铆鉛铅鉞钺鉢钵鉤钩鉦钲鉨鿭鉬钼鉭钽鉳锫鉶铏鉸铰鉺铒鉻铬鉿铪銀银銃铳銅铜銍铚銑铣銓铨銖铢銘铭銚铫銛铦銜衔銠铑銣铷銥铱銦铟銨铵銩铥銪铕銫铯銬铐銱铞銲焊銳锐銷销銹锈銻锑銼锉鋁铝鋃锒鋅锌鋇钡鋌铤鋏铗鋒锋鋙铻鋝锊鋟锓鋣铘鋤锄鋥锃鋦锔鋨锇鋩铓鋪铺鋭锐鋮铖鋯锆鋰锂鋱铽鋶锍鋸锯鋼钢錁锞錄录錆锖錇锫錈锩錏铔錐锥錒锕錕锟錘锤錙锱錚铮錛锛錟锬錠锭錡锜錢钱錦锦錨锚錩锠錫锡錮锢錯错録录錳锰錶表錸铼錼镎鍀锝鍁锨鍃锪鍅钫鍆钔鍇锴鍈锳鍊炼鍋锅鍍镀鍔锷鍘铡鍚钖鍛锻鍠锽鍤锸鍥锲鍩锘鍫锹鍬锹鍰锾鍳鉴鍵键鍶锶鍺锗鍼针鍾钟鎂镁鎄锿鎇镅鎊镑鎌镰鎔镕鎖锁鎗枪鎘镉鎚锤鎛镈鎡镃鎢钨鎣蓥鎦镏鎧铠鎩铩鎪锼鎬镐鎭镇鎮镇鎰镒鎲镋鎳镍鎵镓鎶鿔鎸镌鎻锁鎿镎鏃镞鏇旋鏈链鏌镆鏍镙鏐镠鏑镝鏗铿鏘锵鏜镗鏝镘鏞镛鏟铲鏡镜鏢镖鏤镂鏨錾鏰镚鏵铧鏷镤鏹镪鏺䥽鏽锈鐃铙鐋铴鐐镣鐒铹鐓镦鐔镡鐘钟鐙镫鐝镢鐠镨鐥䦅鐦锎鐧锏鐨镄鐫镌鐮镰鐯䦃鐲镯鐳镭鐵铁鐶镮鐸铎鐺铛鐿镱鑄铸鑈鿭鑊镬鑌镔鑑鉴鑒鉴鑔镲鑕锧鑚钻鑛矿鑞镴鑠铄鑣镳鑤刨鑥镥鑭镧鑰钥鑱镵鑲镶鑵罐鑷镊鑹镩鑼锣鑽钻鑾銮鑿凿钁镢钂镋钜巨锺钟镟旋長长門门閂闩閃闪閆闫閈闬閉闭開开閌闶閎闳閏闰閑闲閒闲間间閔闵閘闸閙闹閡阂閣阁閤合閥阀閧哄閨闺閩闽閫阃閬阆閭闾閱阅閲阅閶阊閹阉閻阎閼阏閽阍閾阈閿阌闃阒闆板闇暗闈闱闊阔闋阕闌阑闍阇闐阗闒阘闓闿闔阖闕阙闖闯闚窥關关闞阚闠阓闡阐闢辟闤阛闥闼阨厄阬坑陗峭陘陉陜陕陝陕陞升陣阵陰阴陳陈陸陆陻堙陽阳陿狭隂阴隄堤隉陧隊队階阶隕陨隖坞際际隣邻隨随險险隯陦隱隐隴陇隷隶隸隶隻只雋隽雖虽雙双雛雏雜杂雞鸡離离難难雲云電电霑沾霢霡霧雾霽霁靂雳靄霭靆叇靈灵靉叆靚靓靜静靝靔靦腼靨靥靭韧靱韧鞀鼗鞏巩鞝绱鞦秋鞵鞋鞽鞒韁缰韃鞑韆千韈袜韉鞯韋韦韌韧韍韨韓韩韙韪韜韬韝鞲韞韫韤袜韮韭韻韵響响頁页頂顶頃顷項项順顺頇顸須须頊顼頌颂頎颀頏颃預预頑顽頒颁頓顿頗颇領领頜颌頟额頡颉頤颐頦颏頭头頮颒頰颊頲颋頴颕頷颔頸颈頹颓頻频頼赖頽颓顆颗顇悴顋腮題题額额顎颚顏颜顒颙顓颛顔颜願愿顙颡顛颠類类顢颟顥颢顦憔顧顾顫颤顬颥顯显顰颦顱颅顳颞顴颧風风颭飐颮飑颯飒颱台颳刮颶飓颸飔颺飏颻飖颼飕飀飗飃飘飄飘飆飙飈飚飛飞飜翻飠饣飢饥飣饤飤饲飥饦飩饨飪饪飫饫飭饬飯饭飱飧飲饮飴饴飼饲飽饱飾饰飿饳餁饪餃饺餄饸餅饼餈糍餉饷養养餌饵餎饹餏饻餑饽餒馁餓饿餕馂餖饾餘余餚肴餛馄餜馃餞饯餡馅館馆餬糊餱糇餳饧餵喂餶馉餷馇餹糖餺馎餻糕餼饩餽馈餾馏餿馊饁馌饃馍饅馒饈馐饉馑饊馓饋馈饌馔饍膳饑饥饒饶饗飨饜餍饝馍饞馋饢馕馀余馬马馭驭馮冯馱驮馳驰馴驯馹驲駁驳駈驱駐驻駑驽駒驹駔驵駕驾駘骀駙驸駛驶駝驼駟驷駡骂駢骈駭骇駰骃駱骆駸骎駿骏騁骋騂骍騅骓騌骔騍骒騎骑騏骐騐验騖骛騙骗騣鬃騤骙騧䯄騫骞騭骘騮骝騰腾騶驺騷骚騸骟騾骡驀蓦驁骜驂骖驃骠驄骢驅驱驊骅驌骕驍骁驏骣驕骄驗验驘骡驚惊驛驿驟骤驢驴驤骧驥骥驦骦驪骊驫骉骯肮骽腿骾鲠髈膀髏髅髒脏體体髕髌髖髋髥髯髮发鬀剃鬆松鬉鬃鬍胡鬚须鬢鬓鬥斗鬦斗鬧闹鬨哄鬩阋鬪斗鬮阄鬰郁鬱郁鬹鬶魎魉魘魇魚鱼魛鱽魢鱾魨鲀魯鲁魴鲂魷鱿魺鲄鮁鲅鮃鲆鮊鲌鮋鲉鮍鲏鮎鲇鮐鲐鮑鲍鮒鲋鮓鲊鮚鲒鮜鲘鮝鲞鮞鲕鮣䲟鮦鲖鮪鲔鮫鲛鮭鲑鮮鲜鮳鲓鮶鲪鮺鲝鯀鲧鯁鲠鯇鲩鯉鲤鯊鲨鯒鲬鯔鲻鯕鲯鯖鲭鯗鲞鯛鲷鯝鲴鯡鲱鯢鲵鯤鲲鯧鲳鯨鲸鯪鲮鯫鲰鯰鲶鯴鲺鯷鳀鯽鲫鯿鳊鰁鳈鰂鲗鰃鳂鰆䲠鰈鲽鰉鳇鰌䲡鰍鳅鰏鲾鰐鳄鰒鳆鰓鳃鰛鳁鰜鳒鰟鳑鰠鳋鰣鲥鰥鳏鰧䲢鰨鳎鰩鳐鰭鳍鰮鳁鰱鲢鰲鳌鰳鳓鰵鳘鰷鲦鰹鲣鰺鲹鰻鳗鰼鳛鰾鳔鱂鳉鱅鳙鱈鳕鱉鳖鱒鳟鱔鳝鱖鳜鱗鳞鱘鲟鱝鲼鱟鲎鱠鲙鱣鳣鱤鳡鱧鳢鱨鲿鱭鲚鱯鳠鱷鳄鱸鲈鱺鲡鳥鸟鳧凫鳩鸠鳬凫鳲鸤鳳凤鳴鸣鳶鸢鳾䴓鴆鸩鴇鸨鴈雁鴉鸦鴒鸰鴕鸵鴛鸳鴝鸲鴞鸮鴟鸱鴣鸪鴦鸯鴨鸭鴯鸸鴰鸹鴴鸻鴷䴕鴻鸿鴿鸽鵁䴔鵂鸺鵃鸼鵐鹀鵑鹃鵒鹆鵓鹁鵜鹈鵝鹅鵞鹅鵠鹄鵡鹉鵪鹌鵬鹏鵮鹐鵯鹎鵰雕鵲鹊鵶鸦鵷鹓鵾鹍鶄䴖鶇鸫鶉鹑鶊鹒鶓鹋鶖鹙鶘鹕鶚鹗鶡鹖鶥鹛鶩鹜鶪䴗鶬鸧鶯莺鶲鹟鶴鹤鶹鹠鶺鹡鶻鹘鶼鹣鶿鹚鷀鹚鷁鹢鷂鹞鷄鸡鷈䴘鷉䴘鷊鹝鷓鹧鷖鹥鷗鸥鷙鸷鷚鹨鷥鸶鷦鹪鷫鹔鷯鹩鷰燕鷲鹫鷳鹇鷴鹇鷸鹬鷹鹰鷺鹭鷽鸴鸂㶉鸇鹯鸊䴙鸌鹱鸎莺鸏鹲鸕鸬鸘鹴鸚鹦鸛鹳鸝鹂鸞鸾鹵卤鹹咸鹺鹾鹻碱鹼碱鹽盐麗丽麥麦麩麸麪面麫面麯曲麴曲麵面麹曲麺面麼么麽么黃黄黌黉點点黨党黲黪黴霉黶黡黷黩黽黾黿鼋鼂鼌鼃蛙鼇鳌鼈鳖鼉鼍鼕冬鼴鼹齊齐齋斋齎赍齏齑齒齿齔龀齕龁齗龂齙龅齜龇齟龃齠龆齡龄齣出齦龈齧啮齪龊齬龉齲龋齶腭齷龌龍龙龎厐龐庞龑䶮龔龚龕龛龜龟鿁䜤鿐䲤鿓鿒｢“｣”";
  const HISTORY_NON_ASCII_RE=/[^\x00-\x7f]/;
  const HISTORY_CJK_RE=/[\u3400-\u9fff]/;
  const HISTORY_KEEP_ZHU_RE=/著作|著名|显著|名著|原著|编著|专著|著书|著述|著称|土著/;
  const HISTORY_TOPIC_RE=/\s*-\s*topic\s*$/i;
  const HISTORY_LATIN_SUBTITLE_RE=/\s+-\s+[A-Za-z0-9"'(\[][A-Za-z0-9\s.,!?&'"/()[\]:;+-]*$/;
  const HISTORY_DISTINCT_VERSION_RE=/\b(remix|live|acoustic|radio\s*mix|edit|instrumental|piano|cover|demo|version|taylor'?s\s+version|from\s+the\s+vault)\b|现场|翻唱|伴奏|纯音乐|粤语版|国语版|普通话版/i;
  const HISTORY_PAREN_RE=/\s*(?:\([^)]*\)|（[^）]*）|\[[^\]]*\]|【[^】]*】)/g;
  let historyT2sMap=null;
  function historySimplifyCjk(value){
    const s=String(value||"");
    if(!s||!HISTORY_NON_ASCII_RE.test(s))return s;
    if(!historyT2sMap){
      historyT2sMap=new Map();
      for(let i=0;i<HISTORY_T2S_PAIRS.length;i+=2)historyT2sMap.set(HISTORY_T2S_PAIRS[i],HISTORY_T2S_PAIRS[i+1]);
    }
    let out="";
    for(let i=0;i<s.length;i++)out+=historyT2sMap.get(s[i])||s[i];
    if(out.includes("藉"))out=out.replace(/藉口/g,"借口").replace(/藉着|藉著/g,"借着");
    if(out.includes("著")&&!HISTORY_KEEP_ZHU_RE.test(out))out=out.replace(/著/g,"着");
    return out;
  }
  const HISTORY_ARTIST_ALIASES=Object.freeze({
    "eason chan":"陈奕迅","jay chou":"周杰伦","song dongye":"宋冬野",
    "gem":"邓紫棋","g.e.m.":"邓紫棋","g.e.m. 邓紫棋":"邓紫棋","g.e.m.邓紫棋":"邓紫棋","gem 邓紫棋":"邓紫棋","deng ziqi":"邓紫棋",
    "ronghao li":"李荣浩","li ronghao":"李荣浩","sun yanzi":"孙燕姿","stefanie sun":"孙燕姿",
    "jacky cheung":"张学友","jj lin":"林俊杰","jj林俊杰":"林俊杰","jj 林俊杰":"林俊杰","lin junjie":"林俊杰",
    "khalil fong":"方大同","david tao":"陶喆","xu wei":"许巍","kenny bee":"钟镇涛",
    "xia hu":"胡夏","hu xia":"胡夏","weibird":"韦礼安","wei li an":"韦礼安","william wei":"韦礼安",
    "冯沁苑lajiao":"买辣椒也用券","冯沁苑":"买辣椒也用券",
    "五月天 (mayday)":"五月天","五月天(mayday)":"五月天","mayday":"五月天",
    "penny tai":"戴佩妮","rainie yang":"杨丞琳","tseng pei tsz":"曾沛慈","pets tseng":"曾沛慈",
    "guo ding":"郭顶","yoyo sham":"岑宁儿","sandy lam":"林忆莲","silk ye":"七叔",
    "lin yu chun":"林育群","lin yuchun":"林育群","jing chang":"张芸京","suki low":"刘纾妤",
    "angela chang":"张韶涵","li jiawei":"李佳薇","jess lee":"李佳薇",
    "amei":"张惠妹","a-mei":"张惠妹","a mei":"张惠妹","chang hui mei":"张惠妹",
    "andy lau":"刘德华","eric chou":"周兴哲","beyond":"Beyond","faye wong":"王菲",
    "tanya chua":"蔡健雅","hebe tien":"田馥甄","fish leong":"梁静茹","jolin tsai":"蔡依林",
    "lee hom":"王力宏","leehom wang":"王力宏","wang leehom":"王力宏","terry lin":"林志炫",
    "zhou shen":"周深","charlie zhou":"周深","mao buyi":"毛不易","xue zhiqian":"薛之谦","joker xue":"薛之谦",
    "emil chau":"周华健","wakin chau":"周华健","alan tam":"谭咏麟","leslie cheung":"张国荣",
    "priscilla chan":"陈慧娴","sally yeh":"叶倩文","teresa teng":"邓丽君","karen mok":"莫文蔚",
    "rene liu":"刘若英","lala hsu":"徐佳莹","sodagreen":"苏打绿","accusefive":"告五人",
    "zhao lei":"赵雷","chen li":"陈粒","jeff chang":"张信哲","richie jen":"任贤齐",
    "lo ta-yu":"罗大佑","luo dayou":"罗大佑","della":"丁当","ding dang":"丁当",
    "claire kuo":"郭静","andrew tan":"陈势安","frances yip":"叶丽仪","li yugang":"李玉刚",
    "diamond zhang":"张碧晨","zhang bichen":"张碧晨"
  });
  function historyCanonicalSingleArtist(raw){
    const cleaned=historySimplifyCjk(String(raw||"").replace(HISTORY_TOPIC_RE,"").trim());
    if(!cleaned)return "";
    const key=cleaned.normalize("NFKC").toLocaleLowerCase().replace(/\s+/g," ").trim();
    return HISTORY_ARTIST_ALIASES[key]||cleaned;
  }
  function historyCanonicalArtistDisplay(raw){
    const trimmed=String(raw||"").trim();
    if(!trimmed)return "";
    const stripped=historySimplifyCjk(trimmed.replace(HISTORY_TOPIC_RE,"").trim());
    if(!stripped)return "";
    const key=stripped.normalize("NFKC").toLocaleLowerCase().replace(/\s+/g," ").trim();
    if(HISTORY_ARTIST_ALIASES[key])return HISTORY_ARTIST_ALIASES[key];
    if(stripped.includes(",")){
      const parts=stripped.split(",").map(historyCanonicalSingleArtist).filter(Boolean);
      if(parts.length)return parts.join(", ");
    }
    return stripped;
  }
  function historyStripSubtitle(value){
    const s=historySimplifyCjk(String(value||"").normalize("NFKC")).replace(/\s+/g," ").trim();
    if(!s||!HISTORY_CJK_RE.test(s))return s;
    const out=s.replace(HISTORY_LATIN_SUBTITLE_RE,"").replace(/\s+[?？]\s*$/,"").trim();
    return out||s;
  }
  function historyHasDistinctVersionTag(value){return HISTORY_DISTINCT_VERSION_RE.test(String(value||""));}
  function historyStripCjkEditionParens(value){
    const base=historyStripSubtitle(value);
    if(!base||!HISTORY_CJK_RE.test(base)||historyHasDistinctVersionTag(base))return base;
    const stripped=base.replace(HISTORY_PAREN_RE," ").replace(/\s+/g," ").trim();
    return stripped.length>=2?stripped:base;
  }
  function normalizeHistoryToken(value){return historySimplifyCjk(String(value||"").normalize("NFKC")).toLocaleLowerCase().replace(/\([^)]*\)|\[[^\]]*\]/g,"").replace(/[\s\p{P}\p{S}]+/gu,"");}
  function normalizeHistoryExactToken(value){return historySimplifyCjk(String(value||"").normalize("NFKC")).toLocaleLowerCase().replace(/\s*(?:\(\d+\)|\[\d+\]|副本|copy)\s*$/i,"").replace(/[\s\p{P}\p{S}]+/gu,"");}
  function normalizeHistoryArtistToken(value){return normalizeHistoryExactToken(historyCanonicalArtistDisplay(value));}
  function historyArtistTokens(value){
    const out=new Set(),canon=historyCanonicalArtistDisplay(value);
    const full=normalizeHistoryExactToken(canon);if(full)out.add(full);
    const parts=String(canon||"").split(/\s*(?:,|、|\/|&|\bfeat\.?\b|\bft\.?\b)\s*/i);
    if(parts.length>1)parts.forEach(p=>{const tok=normalizeHistoryArtistToken(p);if(tok&&tok.length>=2)out.add(tok);});
    return [...out];
  }
  function historyTitleTokens(value){
    const out=new Set();
    const add=v=>{const tok=normalizeHistoryExactToken(v);if(tok)out.add(tok);};
    add(value);
    const noSub=historyStripSubtitle(value);add(noSub);
    add(historyStripCjkEditionParens(noSub));
    return [...out];
  }
  function meaningfulParsedArtist(parsed){const token=normalizeHistoryArtistToken(parsed?.artist);return token&&token!=="未知艺人"&&token!=="unknownartist"?parsed.artist:null;}
  function historyIdentityCandidates(track,existingEntry=null){
    const parsed=parseName(track?.name||track?.file?.name||""),versions=track?.metadataVersions||{};
    const parsedBefore=versions.before?.fileName?parseName(versions.before.fileName):null;
    const parsedAfter=versions.after?.fileName?parseName(versions.after.fileName):null;
    const rawArtists=[track?.artist,meaningfulParsedArtist(parsed),meaningfulParsedArtist(parsedBefore),meaningfulParsedArtist(parsedAfter),...(track?.identityLinks?.artistAliases||[]),...(existingEntry?.identity?.artistAliases||[]),versions.before?.metadata?.artist,versions.after?.metadata?.artist].filter(Boolean);
    const rawTitles=[track?.title,parsed?.title,parsedBefore?.title,parsedAfter?.title,...(track?.identityLinks?.titleAliases||[]),...(existingEntry?.identity?.titleAliases||[]),versions.before?.metadata?.title,versions.after?.metadata?.title].filter(Boolean);
    const artists=new Set(),titles=new Set();
    rawArtists.forEach(a=>historyArtistTokens(a).forEach(tok=>artists.add(tok)));
    rawTitles.forEach(ti=>historyTitleTokens(ti).forEach(tok=>titles.add(tok)));
    return {artists,titles,hasVersionTag:rawTitles.some(historyHasDistinctVersionTag)};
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
  let historyLookupCache={revision:-1,songs:null,index:null};
  function getHistoryLookupIndex(store){
    const songs=store?.songs||{};
    if(historyLookupCache.songs===songs&&historyLookupCache.revision===historyStoreRevision&&historyLookupCache.index)return historyLookupCache.index;
    const byId=new Map(),byTitle=new Map(),metaByKey=new Map();
    const addMap=(map,k,val)=>{if(!k)return;let list=map.get(k);if(!list){list=[];map.set(k,list);}list.push(val);};
    for(const [key,entry] of Object.entries(songs)){
      if(!entry)continue;
      const identity=entry.identity||{};
      const entryIds=[key,identity.spectrumId,identity.audioEssenceKey,entry.spectrumId,...(identity.legacyContentKeys||[])].filter(Boolean);
      const keyParts=key.includes("||")?key.split("||"):[];
      const rawEntryArtists=[entry.artist,keyParts[0],...(identity.artistAliases||[])].filter(Boolean);
      const rawEntryTitles=[entry.title,keyParts.slice(1).join("||"),...(identity.titleAliases||[])].filter(Boolean);
      const entryArtists=Array.from(new Set(rawEntryArtists.flatMap(historyArtistTokens)));
      const entryTitles=Array.from(new Set(rawEntryTitles.flatMap(historyTitleTokens)));
      const meta={key,entry,spectrumId:identity.spectrumId||entry.spectrumId||null,entryArtists,entryTitles,hasVersionTag:rawEntryTitles.some(historyHasDistinctVersionTag),duration:Number(entry.duration)||0};
      metaByKey.set(key,meta);
      entryIds.forEach(id=>addMap(byId,id,key));
      entryTitles.forEach(title=>addMap(byTitle,title,key));
    }
    const index={byId,byTitle,metaByKey};
    historyLookupCache={revision:historyStoreRevision,songs,index};
    return index;
  }
  function findMatchingHistoryEntryKeys(store,track,ownedStableKeys=null,uniqueTitleOwners=null,lookupIndex=null,precomputedCandidates=null){
    const songs=store?.songs||{};
    const stable=spectrumHistoryKey(track),legacy=trackKey(track),trackIds=trackHistoryIds(track);
    const candidates=precomputedCandidates||historyIdentityCandidates(track,songs[stable]||null);
    const matches=[],matchSet=new Set();
    const add=key=>{if(key&&Object.prototype.hasOwnProperty.call(songs,key)&&!matchSet.has(key)){matchSet.add(key);matches.push(key);}};
    add(stable);add(legacy);
    const index=lookupIndex||getHistoryLookupIndex(store);
    const candidateKeys=new Set();
    for(const id of trackIds){
      const hit=index.byId.get(id);
      if(hit)for(let i=0;i<hit.length;i++)candidateKeys.add(hit[i]);
    }
    for(const title of candidates.titles){
      const hit=index.byTitle.get(title);
      if(hit)for(let i=0;i<hit.length;i++)candidateKeys.add(hit[i]);
    }
    for(const key of candidateKeys){
      if(matchSet.has(key))continue;
      const meta=index.metaByKey.get(key);
      if(!meta)continue;
      const entry=meta.entry,identity=entry.identity||{};
      const entryIds=[key,identity.spectrumId,identity.audioEssenceKey,entry.spectrumId,...(identity.legacyContentKeys||[])].filter(Boolean);
      if(entryIds.some(id=>trackIds.has(id))){add(key);continue;}
      const ownedByOther=ownedStableKeys&&key!==stable&&(ownedStableKeys.has(key)||(meta.spectrumId&&ownedStableKeys.has(meta.spectrumId)&&!trackIds.has(meta.spectrumId)));
      if(ownedByOther)continue;
      if(!meta.entryTitles.some(title=>candidates.titles.has(title)))continue;
      if(meta.hasVersionTag!==candidates.hasVersionTag)continue;
      if(artistsCompatible(candidates.artists,meta.entryArtists)){add(key);continue;}
      const durationOk=!(meta.duration>0&&Number(track?.duration)>0)||Math.abs(meta.duration-Number(track.duration))<=5;
      if(uniqueTitleOwners&&durationOk&&meta.entryTitles.some(title=>uniqueTitleOwners.get(title)===stable))add(key);
    }
    return matches;
  }
  function findHistoryEntryKey(store,track,lookupIndex=null){
    const stable=spectrumHistoryKey(track),legacy=trackKey(track);if(store.songs[stable])return stable;if(store.songs[legacy])return legacy;
    return findMatchingHistoryEntryKeys(store,track,null,null,lookupIndex)[0]||null;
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
    const lookupIndex=getHistoryLookupIndex(store);
    const trackCandidates=new Array(playlist.length);
    for(let i=0;i<playlist.length;i++){
      const t=playlist[i];
      const stable=spectrumHistoryKey(t);if(!stable)continue;
      ownedStableKeys.add(stable);
      const candidates=historyIdentityCandidates(t,store.songs?.[stable]||null);
      trackCandidates[i]=candidates;
      candidates.titles.forEach(title=>{
        if(!uniqueTitleOwners.has(title))uniqueTitleOwners.set(title,stable);
        else if(uniqueTitleOwners.get(title)!==stable)uniqueTitleOwners.set(title,null);
      });
    }
    for(let i=0;i<playlist.length;i++){
      const t=playlist[i];
      const key=spectrumHistoryKey(t),matchedKeys=findMatchingHistoryEntryKeys(store,t,ownedStableKeys,uniqueTitleOwners,lookupIndex,trackCandidates[i]);
      if(!matchedKeys.length)continue;
      const existing=store.songs[key];
      if(matchedKeys.length===1&&matchedKeys[0]===key&&existing&&existing.daily&&Number.isFinite(Number(existing.legacyUndatedPlayCount))&&existing.artist===t.artist&&existing.title===t.title&&(existing.album||null)===(t.album||existing.album||null)&&(existing.genre||null)===(t.genre||existing.genre||null))continue;
      const before=JSON.stringify(existing||null);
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
    }
    if(changed){
      historyLookupCache={revision:-1,songs:null,index:null};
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
  let ctNodePending=null,ctNodeSyncing=null;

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
        if(pushed>0||reason==="manual"||reason==="timer"||reason==="online"){
          ctNodeWriteSyncMeta({lastSyncedAt:Date.now()});
        }
      }catch(err){
        ok=false;
      }
      if(pullDisk&&typeof GPDataVault!=="undefined"&&typeof GPDataVault.checkDiskLocalSync==="function"){
        try{await GPDataVault.checkDiskLocalSync(true);}catch(e){}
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
    const store=loadHistoryStore(),lookupIndex=getHistoryLookupIndex(store),counts=new Map();
    for(let i=0;i<playlist.length;i++){
      const track=playlist[i];
      const key=findHistoryEntryKey(store,track,lookupIndex),entry=key?store.songs[key]:null;
      counts.set(track.id,entry?sumPlayCountRange(entry,null,Number(track.duration)||Number(entry.duration)||0):0);
    }
    return counts;
  }
  let historyTrackIndex=null;
  function invalidateHistoryTrackIndex(){historyTrackIndex=null;historyLookupCache={revision:-1,songs:null,index:null};historyRenderedSignatures.clear();}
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
    const artists=new Set([entry?.artist,...(entry?.identity?.artistAliases||[])].flatMap(historyArtistTokens));
    const titles=new Set([entry?.title,...(entry?.identity?.titleAliases||[])].flatMap(historyTitleTokens));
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
    const merged=new Map();
    Object.entries(store.songs||{}).forEach(([historyKey,s])=>{
      const rangeSeconds=sumSongRange(s,range);if(rangeSeconds<=0)return;
      const track=currentTrackForHistory(historyKey,s);
      const title=track?.title||historySimplifyCjk(s.title)||s.title;
      const artist=track?.artist||historyCanonicalArtistDisplay(s.artist)||s.artist;
      const dedupeKey=track?.id?`id:${track.id}`:`${normalizeHistoryArtistToken(artist)}||${normalizeHistoryExactToken(title)}`;
      const prev=merged.get(dedupeKey);
      if(prev){prev.rangeSeconds+=rangeSeconds;if(!prev.track&&track)prev.track=track;}
      else merged.set(dedupeKey,{...s,historyKey,track,title,artist,rangeSeconds});
    });
    const candidates=[...merged.values()].sort((a,b)=>b.rangeSeconds-a.rangeSeconds),ranked=candidates.slice(0,50);
    const topSong=$("#historyStatTopSong");
    if(topSong)topSong.textContent=ranked[0]?.title||"—";
    const topList=$("#topList");if(!ranked.length){setBatchedScrollHTML(topList,`<div class="empty-state"><p>${tr("这个时间段还没有听歌记录","No listening history for this range")}</p></div>`);return;}
    const artistTotals=new Map();candidates.forEach(item=>{const name=historyCanonicalArtistDisplay(item.artist)||tr("未知艺人","Unknown Artist");artistTotals.set(name,(artistTotals.get(name)||0)+item.rangeSeconds);});
    let topArtist="—",topArtistSeconds=0;artistTotals.forEach((seconds,name)=>{if(seconds>topArtistSeconds){topArtistSeconds=seconds;topArtist=name;}});
    const topArtistEl=$("#historyStatTopArtist");if(topArtistEl)topArtistEl.textContent=topArtist;
    const historyIndex=getHistoryTrackIndex(),fallback=`<svg class="single-alpha-icon rounded-glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="6" cy="18" r="3"/><path d="M9 17V5l12-2v12"/><circle cx="18" cy="16" r="3"/></svg>`;
    const coverFor=s=>{if(s.track)return s.track.thumbUrl||s.track.coverUrl||null;const normalized=normalizeHistoryArtistToken(s.artist)+"||"+normalizeHistoryExactToken(s.title);return historyIndex.coverByKey.get(s.historyKey)||historyIndex.coverByKey.get(normalized)||null;};
    const top3=ranked.slice(0,3),ranks4to10=ranked.slice(3,10),ranks11to50=ranked.slice(10,50),maxSec=ranked[0].rangeSeconds||1,podiumOrder=[top3[1],top3[0],top3[2]];
    const artAttrFor=(s,kind)=>{const idx=s.track?playlist.indexOf(s.track):-1;return idx>=0&&(s.track.hasThumb||s.track.hasCover)?` data-art-idx="${idx}" data-art-kind="${kind}"`:"";};
    const podium=`<div class="podium">${podiumOrder.map(s=>{if(!s)return `<div class="podium-item podium-empty"></div>`;const rank=s===top3[0]?1:s===top3[1]?2:3,cover=coverFor(s);return `<div class="podium-item rank${rank}"><div class="podium-cover-wrap">${cover?`<img src="${cover}" class="podium-cover" loading="lazy" decoding="async">`:`<div class="podium-cover-fallback"${artAttrFor(s,"cover")}>${fallback}</div>`}<div class="podium-medal">${rank}</div></div><div class="podium-name">${escapeHtml(s.title)}</div><div class="podium-artist">${escapeHtml(s.artist)}</div><div class="podium-time">${fmtDuration(s.rangeSeconds)}</div></div>`;}).join("")}</div>`;
    const rankRows=(items,startRank)=>items.map((s,i)=>{const cover=coverFor(s);return `<div class="top-row"><div class="top-rank">${startRank+i}</div><div class="top-row-main">${cover?`<img src="${cover}" class="track-thumb" loading="lazy" decoding="async">`:`<div class="track-thumb"${artAttrFor(s,"thumb")}>${fallback}</div>`}<div class="top-info"><div class="t-title">${escapeHtml(s.title)}</div><div class="t-artist">${escapeHtml(s.artist)}</div></div></div><div class="top-row-metrics"><div class="top-bar-wrap"><div class="top-bar-fill" style="width:${(s.rangeSeconds/maxSec*100).toFixed(0)}%"></div></div><div class="top-meta"><span>${fmtDuration(s.rangeSeconds)}</span></div></div></div>`;}).join("");
    const rankHeading=`<div class="history-ranks-heading"><span>${tr("歌曲","Song")}</span><span>${tr("时长","Duration")}</span></div>`;
    const leftMarkup=`<div class="history-ranking-kicker"><span class="history-kicker-wide">${tr("Top 10","Top 10")}</span><span class="history-kicker-narrow">${tr("Top 50","Top 50")}</span></div>${podium}`;
    const leftRows=rankRows(ranks4to10,4),rightRows=rankRows(ranks11to50,11);
    const leftRanksMarkup=`${rankHeading}<div class="history-rank-rows">${leftRows||`<div class="history-ranking-caption">${tr("暂无更多歌曲","No more songs in this range")}</div>`}</div>`;
    const rightRanksMarkup=`<div class="history-ranking-kicker">${tr("11–50","11–50")}</div>${rankHeading}<div class="history-rank-rows">${rightRows||`<div class="history-ranking-caption">${tr("暂无更多歌曲","No more songs in this range")}</div>`}</div>`;
    setBatchedScrollHTML(topList,`<div class="history-ranking-grid"><div class="history-ranking-left" id="historyRankingLeft" data-gp-sse><section class="history-top10" id="historyTop3">${leftMarkup}</section><section class="history-left-ranks" id="historyRanks4to10">${leftRanksMarkup}</section></div><section class="history-ranks-list" id="historyRanks11to50" data-gp-sse>${rightRanksMarkup}</section></div>`);
    if(typeof scheduleVisibleArtworkHydration==="function")scheduleVisibleArtworkHydration(topList);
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
    const win=chooseNeuralWindow(store),items=Object.entries(store.songs||{}).map(([key,s])=>{const track=currentTrackForHistory(key,s),rangeSeconds=sumSongInRange(s,win.days,new Date());return {...s,key,track,title:track?.title||historySimplifyCjk(s.title)||s.title,artist:track?.artist||historyCanonicalArtistDisplay(s.artist)||s.artist,album:track?.album||historySimplifyCjk(s.album)||s.album,genre:track?.genre||s.genre,rangeSeconds,recentScore:recentAffinity(s,win.days)};}).filter(s=>s.rangeSeconds>0&&s.recentScore>0);
    const song=[...items].sort((a,b)=>b.recentScore-a.recentScore)[0],artist=topAggregate(items,s=>historyCanonicalArtistDisplay(s.track?.artist||s.artist)),album=topAggregate(items,s=>s.track?.album||s.album),genre=topAggregate(items,s=>s.track?.genre||s.genre);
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
    const totals=new Map();Object.entries(store.songs||{}).forEach(([key,s])=>{const sec=sumDailyOffsets(s.daily,start,count);if(sec>0){const track=currentTrackForHistory(key,s),artist=historyCanonicalArtistDisplay(track?.artist||s.artist)||tr("未知艺人","Unknown Artist");totals.set(artist,(totals.get(artist)||0)+sec);}});return [...totals.entries()].sort((a,b)=>b[1]-a[1])[0]||[tr("暂无","None"),0];
  }
  function artistTopForMonth(store,date){
    const prefix=`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,"0")}-`,totals=new Map();Object.entries(store.songs||{}).forEach(([key,s])=>{let sec=0;Object.entries(s.daily||{}).forEach(([day,value])=>{if(day.startsWith(prefix))sec+=Number(value)||0;});if(sec>0){const track=currentTrackForHistory(key,s),artist=historyCanonicalArtistDisplay(track?.artist||s.artist)||tr("未知艺人","Unknown Artist");totals.set(artist,(totals.get(artist)||0)+sec);}});return [...totals.entries()].sort((a,b)=>b[1]-a[1])[0]||[tr("暂无","None"),0];
  }
  function artistTopForCalendarRange(store,range){
    const totals=new Map();Object.entries(store.songs||{}).forEach(([key,entry])=>{const seconds=sumSongRange(entry,range),track=currentTrackForHistory(key,entry),artist=historyCanonicalArtistDisplay(track?.artist||entry.artist)||tr("未知艺人","Unknown Artist");if(seconds>0)totals.set(artist,(totals.get(artist)||0)+seconds);});return [...totals.entries()].sort((a,b)=>b[1]-a[1])[0]||[tr("暂无","None"),0];
  }
  function periodBars(rows){const max=Math.max(1,...rows.map(r=>r.value));return `<div class="period-bars">${rows.map(r=>`<div class="period-row" data-chart-tip="${escapeHtml(`${r.label} · ${r.name} · ${fmtDuration(r.value)}`)}"><span class="period-label">${escapeHtml(r.label)}</span><span class="period-name">${escapeHtml(r.name)}</span><span class="period-track"><span class="period-fill" style="display:block;width:${(r.value/max*100).toFixed(1)}%"></span></span></div>`).join("")}</div>`;}
  function chooseInsightWindow(store){
    const candidates=[4,6,8,12,16];let fallback={weeks:4,activeWeeks:0,activeDays:0,total:0,confident:false};
    for(const weeks of candidates){const total=sumDailyOffsets(store.daily,0,weeks*7),activeDays=Array.from({length:weeks*7},(_,i)=>Number(store.daily?.[todayKey(historyDay(i))])||0).filter(Boolean).length,activeWeeks=Array.from({length:weeks},(_,i)=>sumDailyOffsets(store.daily,i*7,7)).filter(Boolean).length,result={weeks,activeWeeks,activeDays,total,confident:total>=7200&&activeDays>=6&&activeWeeks>=Math.min(3,Math.ceil(weeks*.42))};fallback=result;if(result.confident)return result;}
    return fallback;
  }
  function topHistoryDimension(store,start,count,field){
    const totals=new Map();Object.entries(store.songs||{}).forEach(([key,s])=>{const seconds=sumDailyOffsets(s.daily,start,count),track=currentTrackForHistory(key,s),value=field==="album"?(track?.album||historySimplifyCjk(s.album)||s.album):field==="genre"?(track?.genre||s.genre):field==="song"?(track?.title||historySimplifyCjk(s.title)||s.title):(track?.artist||historyCanonicalArtistDisplay(s.artist)||s.artist);if(seconds>0&&value)totals.set(value,(totals.get(value)||0)+seconds);});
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
    if(total<=0){const compare=$("#historyCompare"),topList=$("#topList");compare.textContent=tr("当前无听歌数据","No listening data for this period");compare.className="history-compare flat";setBatchedScrollHTML(topList,`<div class="empty-state"><p>${tr("当前无听歌数据","No listening data for this period")}</p></div>`);return;}
    renderHistoryComparison(store,range,dateRange,total);renderHistoryRanking(store,dateRange);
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
