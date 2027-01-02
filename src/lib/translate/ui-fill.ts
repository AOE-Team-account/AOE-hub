const ARABIC_LETTERS = /(?=[\p{L}\p{M}])\p{Script=Arabic}/u;
const HEBREW_LETTERS = /(?=[\p{L}\p{M}])\p{Script=Hebrew}/u;

/**
 * A Hebrew translation must not introduce stray Arabic letters (and vice versa).
 * Digits, punctuation and directional marks are not letters.
 * Words already present in the source, including quotations, may stay.
 */
function hasRtlScriptMix(sourceText: string, output: string, targetLang: string): boolean {
  const base = targetLang.trim().toLowerCase().replace(/_/g, "-").split("-")[0];
  if (base !== "he" && base !== "ar") return false;
  const letters = base === "he" ? ARABIC_LETTERS : HEBREW_LETTERS;
  if (!letters.test(output)) return false;
  // The source itself contains words in that script, for example a quotation.
  return !letters.test(sourceText);
}

// Chinese forms that differ from Japanese kanji. Shared kanji labels remain valid.
const CHINESE_DISTINCT = new Set(Array.from("专业丛东丝两严丧丰临为丽举么义乌乐乔习乡书买亏亚产亩亲亵亿仅仑仓仪们众优伙伛伞伟传伡伣伤伦伪伫佣佥侣侥侦侧侨侪侬俠俦俨俩俪俭俱倂债值倾偻偿傥储傩兑內兰关兴兹养兽冈军农冯冻净减凑凤凫凯击凿刍划刘则刚创删别刭剀剂剎剑剧劝务动劲劳势勋勻匮华协单卖卢卤卧卫卽厅历厉压厌厕厢县叆叇发变叠叹吓吕吨启吳吴呐呒呓呕呗员呙呜咛响哑哗唤啞啟啧啬啭啮啸喷嗫嘤噓嚙嚣团园围图圆圣圹场块坚坛坞坟坠垄垒垦垩埘埚堑墙壳壶壸处备复头夹夺奁奂奋奖妆妇妈妪姊姬娄娇娴婴婵媪嫔孙宁实宠审宪宫宽宾对寻导尔尘尝尧层屃屿岁岂岖岗岚岛岭峣峥峦崄崭嵘巢巩币帅师帏帐帘帜带帧帼幂庆庐庑库应庙废廪开异张弹强归录彥彻徕徵忆忏忧忾怀态怂怃怅怆总怿恳恶恸恺恻恼恽悫悬悭悯惊惩惫惭惮惯愤慑慭懑懒懔戋戏战戶户戾扑执扩扪扫扬扰抚抟抢护报拟拣拥拨择挚挛挞挠挤挥捞损换捣掷揭揽搁搅搔摄摆摇摈摊摑擊敌敛斋斩时旷旸昙显晓晔晕晖晚暂暧暨曆术杀杂权杨极构枞枣枥枪枫枭柜柠查栀栅标栈栉栋栌栎栏树样栾桠桡桢桤桥桦检棱椠椭榄榅榆榈槛槟槪樯樱橹橼欢欤步歲歷歼殁殇殒殚殡毁毂每毕毙毡汇汉汙污汤汹沟沥沦沧沪泞泷泸泻泼泽泾洁洼浃浆浇浊测济浏浑浒浓浔涂涉涟涡涣涤润涧涨涩淚渍渐渔渖渗渴溃溅溫溼滚满滢滥滨滩潇潋潑澜濑濒灭灵灶灾灿炀炖炼炽烁烂烛烦烧烨烬热焕焘焰爱爷牍牵牺犊犷狀狈狞狮狯狱猎猬獭玛环现玺珐珑珲琏琐琼璎瓯產电畅疗疟疠疡疬疮疯疴痈痉痨痫痹瘘瘦癞癣癫皑皱皲盏盐监盘眾睑睪瞆瞒瞩矫矶矾矿码砖砚砾础硏硕硖硗硙确碛碱祯祸禱离秃秆种积秽稅稳穑穷窍窑窜窝窥窦窭竖竞笃笔笕笺笼筚筛筹签筿简箦箧箫篑篓篮篱籁籴类粜粝粪糉紧絕緣繡繫纠纡红纣纤约级纩纪纬纭纮纯纰纱纲纳纵纶纷纸纹纺纻纽线绀绁练组绅细织终绊绍绎经绐绒结绕绗绘给绚绛络绝绞统绢绣绥绦继绩绪绫续绮绯绰绳维绵绶绷绸绹绻综绽绾绿缀缁缄缅缆缈缉缎缐缒缓缔缕编缗缘缙缚缛缝缟缠缢缤缥缦缧缨缩缪缬缭缮缯缲缽罂罗罚罢罴羁翘耸聂聋职聍联聪肃肠肤肾肿胀胁胜胧胪胫胶脍脐脑脓脔脫脸腊腘腭腳腻腼腽腾膻舆舣舰舱舻艰艺节芜苇苌苍苎苏茏茑茔茕茧荆荔荚荛荞荟荠荡荣荤荦荨荫药莲莳莴获莸莹莺莼菸萊萝萤营萧萨蓝蓟蓣蓦蔣蔥蔷蔺蔼蕰蕴藓藴虏虑虛虽虾蚀蚁蚬蛊蛏蛰蛲蜕蜗蜡蝇蝼蝾蟬蠟衅衔补衬衮袄袅袜袭裆裈褛褴襕见观规觅视觇览觉觊觋觌觎觏觐觞訚誊說计订讣认讥讦讧讨让讫讬训议讯记讱讲讳讴讶讷许讹论讼讽设访诀证诂诃评诅识诈诉诊诋词诏译诒诔试诗诘诙诚诛话诞诟诠诡询诣诤该详诧诨诫诬语诮误诰诱诲诳说诵请诸诹诺读诽课谀谁调谄谅谆谈谊谋谌谍谏谐谑谒谓谔谕谗谘谙谚谛谜谝谟谡谢谣谤谥谦谧谨谩谪谬谭谮谱谲谴谵谶貓贗贝贞负贡财责贤败货质贩贪贫贬购贮贯贰贱贲贳贴贵贷贸费贺贻贼贽贾贿赀赁赂赃资赆赈赉赋赌赍赎赏赐赑赔赖赘赙赚赛赝赞赟赠赡赢赵趋跃跄跸跻踌踬踯蹑蹒躏车轧轨轩转轭轮软轰轲轳轴轶轸轹轻轼载轾轿辂较辄辅辆辇辈辉辍辎辏辐辑输辔辕辖辗辘辙辩辫边辽达迁过迈运还这进远违连迟迳适选逊递逻遗邓邮邹邻郑郸鄉酦酱酿醬醱释鉴銮銳錄錾鍊针钉钊钏钐钓钗钜钝钞钟钢钣钤钥钦钧钩钮钰钱钲钳钴钵钺钻钾钿铁铂铃铄铅铆铇铉铊铍铎铓铔铗铙铛铜铠铢铣铦铨铫铭铮铰铳银铸铺铻链铿销锁锄锅锋锐锖错锚锜锡锢锣锤锥锦锭键锯锱锳锵锷锹锺锻锽锾镀镂镇镊镌镐镒镕镘镛镜镝镞镠镡镢镣镦镫镮镴长閱门闩闪闭问闯闰闲间闵闷闸闹闺闻闼闾阀阁阄阅阇阈阉阋阎阏阐阑阒阔阖阙队阳阴阵阶际陆陇陈陕陨险隐隽难雏雞雠雳雾霁霉霭靥鞑韦韩韬页顶顷项顺须顽顾顿颁颂颃预颅领颇颈颉颍颐频颔颕颖颗题颚颜额颞颠颢颤颦颧风飒飓飘飙飞飨饥饨饫饬饭饮饯饰饱饲饴饵饶饷饺饼饿馀馁馅馆馈馏馑馒馔马驭驯驰驱驳驴驶驷驹驻驼驽驾驿骀骁骂骄骆骇骈骉骊骋验骎骏骐骑骓骖骗骚骞骠骡骤骥骧髅鬓鬭魇魉鱉鱼鲁鲂鲆鲇鲈鲊鲋鲍鲑鲔鲙鲛鲜鲣鲤鲧鲨鲬鲭鲱鲲鲵鲶鲷鲸鲹鲻鲽鳁鳃鳅鳆鳇鳌鳍鳏鳔鳕鳖鳗鳞鳟鳢鷗鸟鸠鸡鸢鸣鸥鸦鸨鸩鸪鸫鸭鸯鸰鸱鸳鸴鸵鸷鸽鸾鸿鹀鹃鹄鹅鹈鹉鹊鹎鹏鹑鹗鹘鹜鹞鹟鹡鹢鹤鹦鹧鹩鹪鹫鹬鹭鹰鹳鹼麴麵麽黃黉黡黩黾齐齑齿龀龃龄龆龈龉龊龋龌龙龛龟經驗們這國學會體讀寫應對轉從訊檔聯傳歡儲隱關檢擇點幫籤顯舉讚廳實輯"));
const CHINESE_PHRASES = /分享板|经验分享|經驗分享|分享经验|分享經驗|我們|我们|你們|你们|他們|他们|已經|已经|什麼|什么|這個|这个|可以在這裡|無法保存|无法保存/;

/** True when a Japanese translation looks like Chinese. Within reason: short kanji-only Japanese labels pass. */
function isChineseForJapanese(sourceText: string, output: string, targetLang: string): boolean {
  const base = targetLang.trim().toLowerCase().replace(/_/g, "-").split("-")[0];
  if (base !== "ja") return false;
  let text = output;
  // A name or quoted phrase copied from a non-Chinese source may keep its original characters.
  const sourceHan = (sourceText.match(/\p{Script=Han}/gu) ?? []).length;
  const sourceLetters = (sourceText.match(/\p{L}/gu) ?? []).length;
  if (sourceHan > 0 && sourceHan / Math.max(1, sourceLetters) < 0.3) {
    const names = sourceText.match(/\p{Script=Han}+/gu) ?? [];
    for (const name of names) text = text.split(name).join(" ");
  }
  const han = text.match(/\p{Script=Han}/gu) ?? [];
  if (han.length === 0) return false;
  const kana = (text.match(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu) ?? []).length;
  const distinct = han.filter((c) => CHINESE_DISTINCT.has(c)).length;
  if (kana === 0) {
    if (distinct > 0 || CHINESE_PHRASES.test(text)) return true;
    // A long passage with no kana at all is very unlikely to be Japanese.
    return han.length >= 20;
  }
  // Mostly Chinese text with a stray kana character.
  return distinct >= 4 && distinct > kana * 2;
}

// Short international words that are spelled the same in some Latin-script languages.
const SHARED_LATIN_WORDS = new Set(["notifications", "contact", "rose", "olive", "espresso", "caramel", "description", "section", "question", "curriculum", "audio", "image", "document", "original", "remix", "discussion", "suggestion", "urgent", "version", "sources", "zoom", "position", "code", "assistant", "model", "download", "downloads", "printables", "app", "apps", "video", "videos", "amber", "citrus", "aurora", "link", "links", "platform", "email", "e-mail", "account", "computer", "winter", "web-app", "unschooling", "manual"]);

const PRESERVED_UI = /https?:\/\/\S+|[^\s@]+@[^\s@]+\.[^\s@]+|\{\w+\}|<\/?\w+>|\b(?:Alpha Omega Education|Alpha Omega|AOE ?Hub|AOEhub|AOE Team|AOE|Buzzora|Google AI Studio|Alibaba Cloud Model Studio|YouTube|PayPal|Creator|Watcher|Deacon|Answerer|Verified)\b/gi;

/** Remove brand names and other text that translation should leave unchanged. */
function translatableRemainder(text: string): string {
  return text.replace(PRESERVED_UI, " ").replace(/\s+/g, " ").trim();
}

function normalizedUi(text: string): string {
  return text.normalize("NFKC").replace(/[\u061C\u200B-\u200F\u2066-\u2069\uFEFF]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
}

const TARGET_SCRIPT: Record<string, RegExp> = {
  he: /\p{Script=Hebrew}/u,
  ar: /\p{Script=Arabic}/u,
  ja: /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u,
  zh: /\p{Script=Han}/u,
  ko: /\p{Script=Hangul}/u,
  el: /\p{Script=Greek}/u,
  ru: /\p{Script=Cyrillic}/u,
  uk: /\p{Script=Cyrillic}/u,
};

/** Interface text from English must not be stored unchanged for another language. */
const PROPER_UI_NAMES = new Set(["bilibili", "douyin", "facebook", "instagram", "wechat", "xiaohongshu", "groq", "siliconflow", "anthropic", "openai", "ok", "solana"]);

const UI_INVARIANT_TERMS = [
  "IP Geolocation by DB-IP", "Weather data by Open-Meteo.com",
  "Alpha Omega Education", "Alpha Omega", "AOE Hub", "AOEhub", "AOE Team", "AOE", "Buzzora",
  "Google AI Studio", "Alibaba Cloud Model Studio", "YouTube", "PayPal",
  "Creator", "Watcher", "Deacon", "Answerer", "Verified",
  "DB-IP", "Open-Meteo.com", "Open-Meteo", "IP", "AI", "IA", "KI",
];

/** Labels made entirely of glossary names, attribution credits, or AI markers may stay as written. */
function isInvariantUiLabel(text: string, source = text): boolean {
  const normal = normalizedUi(text);
  let rest = normal;
  const format = source.normalize("NFKC").match(/https?:\/\/\S+|\{\w+\}|<\/?\w+>/g) ?? [];
  for (const part of format) rest = rest.split(normalizedUi(part)).join(" ");
  if (!/\p{L}/u.test(rest)) return false;
  const terms = UI_INVARIANT_TERMS.slice().sort((a, b) => b.length - a.length);
  for (const term of terms) {
    const escaped = term.toLowerCase().replace(/[.*+?^$\{}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+");
    const pattern = new RegExp("(?<![\\p{L}\\p{M}\\p{N}])" + escaped + "(?![\\p{L}\\p{M}\\p{N}])", "giu");
    rest = rest.replace(pattern, " ");
  }
  return !/[\p{L}\p{M}\p{N}]/u.test(rest);
}

function allowsInvariantUiLabel(source: string, output: string): boolean {
  if (/\bAlpha Omega\b/i.test(source) && /\bAlphaOmega\b/i.test(output)) return false;
  // Both labels must consist only of known terms; preserve the original brand names.
  if (!isInvariantUiLabel(source) || !isInvariantUiLabel(output, source)) return false;
  const a = normalizedUi(source), b = normalizedUi(output);
  const brands = UI_INVARIANT_TERMS.filter((t) => !["IP", "AI", "IA", "KI", "Creator", "Watcher", "Deacon", "Answerer", "Verified", ...UI_INVARIANT_TERMS.slice(0, 2)].includes(t));
  let remainingSource = a;
  for (const term of brands.slice().sort((x, y) => y.length - x.length)) {
    const t = term.toLowerCase();
    if (remainingSource.includes(t)) {
      if (!b.includes(t)) return false;
      remainingSource = remainingSource.split(t).join(" ");
    }
    if (b.includes(t) && !a.includes(t)) {
      // Overlapping names such as AOE Hub and AOE were checked above.
      if (!(t === "aoe" && a.includes("aoe"))) return false;
    }
  }
  return true;
}

function isUiSourceFallback(source: string, output: string, targetLang: string): boolean {
  const base = targetLang.trim().toLowerCase().replace(/_/g, "-").split("-")[0];
  if (!base || base === "en") return false;
  if (allowsInvariantUiLabel(source, output)) return false;
  const rest = translatableRemainder(source);
  if (!/\p{L}/u.test(rest)) return false;
  // A single proper name or acronym may stay as written.
  if (normalizedUi(source) === normalizedUi(output)) {
    const plain = rest.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "");
    if (/^[A-Z0-9][A-Z0-9.+/ -]*$/.test(rest) && rest.length <= 12) return false;
    if (source.trim().startsWith("[PLACEHOLDER:") && source.trim().endsWith("]")) return false;
    if (PROPER_UI_NAMES.has(plain.toLowerCase())) return false;
    // Currency notation, for example CA$, is the same in every language.
    if (/^(?:CA|US|AU|HK|NT|NZ)?[$€£¥]$/.test(source.trim())) return false;
  }
  // The glossary tells the model to keep role names in English.
  if (!/\p{L}/u.test(translatableRemainder(output)) &&
      /^(?:a |an |the )?(?:Creator|Watcher|Deacon|Answerer|Verified)$/i.test(source.trim())) return false;
  // French, German and other Latin-script languages share some short labels with English.
  const nonLatin = ["zh", "ja", "ko", "ru", "uk", "be", "bg", "sr", "mk", "kk", "ky", "mn", "tg", "ar", "fa", "ur", "ps", "he", "yi", "hi", "mr", "ne", "bn", "pa", "gu", "ta", "te", "kn", "ml", "si", "th", "lo", "km", "my", "el", "ka", "hy", "am", "dv", "bo", "ug"];
  if (!nonLatin.includes(base)) {
    const plainSource = normalizedUi(rest);
    const plainOutput = normalizedUi(translatableRemainder(output));
    if (plainSource.replace(/\s/g, "") === plainOutput.replace(/\s/g, "")) {
      const terms = plainSource.match(/[\p{L}]+(?:-[\p{L}]+)*/gu) ?? [];
      if (terms.length === 1 && SHARED_LATIN_WORDS.has(terms[0])) return false;
      // French uses the same licence labels as English.
      if (base === "fr" && /^licence\s*:\s*(?:cc by(?:-[a-z]+)*\s*[\d.]*)$/i.test(plainSource)) return false;
    }
  }
  if (normalizedUi(source) === normalizedUi(output)) return true;
  const outRest = translatableRemainder(output);
  if (normalizedUi(rest).replace(/[^\p{L}\p{N}]/gu, "") === normalizedUi(outRest).replace(/[^\p{L}\p{N}]/gu, "")) return true;
  const script = TARGET_SCRIPT[base];
  if (script && !script.test(outRest)) return true;
  return false;
}

function hasBrandSpacingSlip(sourceText: string, output: string): boolean {
  return /\bAlpha Omega\b/.test(sourceText) && /\bAlphaOmega\b/i.test(output);
}

function isBadBoardNameTranslation(key: string, sourceText: string, output: string, targetLang: string): boolean {
  if (key !== "tabs.experience") return false;
  const base = targetLang.trim().toLowerCase().replace(/_/g, "-").split("-")[0];
  if (!base || base === "en") return false;
  return /\bexperience\s+board\b/i.test(sourceText) && /\bexperience\s+board\b/i.test(output);
}
// The pure part of building and mending an AI-added language: which interface
// keys the AI covers, how a translated reply is checked, and the "fill in the
// missing keys" step. It has no database, no AI and no server-only imports of
// its own: everything outside is passed in (see FillDeps), so it can be tested
// with stand-ins and never calls a real service.

/** Keys used only inside the Creator panel stay in English and Chinese. */
const CREATOR_PREFIX = "creator.";
/** Creator-prefixed keys that other people (Watchers, Deacons) also see, so the AI covers them. */
export const AI_CREATOR_ALLOWLIST: ReadonlySet<string> = new Set(["creator.didNotWork"]);

/** A key that fails the check this many times is left in English and not tried again. */
export const MAX_FILL_TRIES = 3;
/** Interface strings translated per AI call. */
export const CHUNK = 40;

/**
 * The one spelling of a language code the hub uses. zh-cn, ZH-CN, zh-Hans, zh-SG,
 * plain zh, and the three-letter codes zho, cmn and chi are zh-CN; zh-tw, zh-Hant,
 * zh-HK, zh-MO and cmn-Hant are zh-TW; en-GB, eng and so on are en. Any other
 * code gets the standard casing (pt-br becomes pt-BR). Null when it is not a code.
 *
 * Canonicalise first (including 3-letter to 2-letter), then apply the zh/en
 * rules, and repeat until the code stops changing.
 */
export function normalizeLangCode(raw: string): string | null {
  let tag = raw.trim().toLowerCase();
  if (!/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/.test(tag)) return null;
  for (let i = 0; i < 8; i++) {
    const next = canonicalStep(tag);
    if (!next) return null;
    if (next === tag) return tag;
    tag = next;
  }
  return tag;
}

function canonicalStep(tag: string): string | null {
  let next = tag;
  try {
    const [canonical] = Intl.getCanonicalLocales(tag);
    if (canonical) next = canonical;
  } catch {
    // Keep the tag and still apply the zh/en rules below.
  }
  const lower = next.toLowerCase();
  if (lower === "en" || lower.startsWith("en-")) return "en";
  if (lower === "zh" || lower.startsWith("zh-")) return /(^|-)(hant|tw|hk|mo)(-|$)/.test(lower) ? "zh-TW" : "zh-CN";
  return next;
}

const EMAIL = /\b[\w.+-]+@[\w.-]+\.\w+/;
const HANDLE = /(^|[^\w.])@[\w][\w.-]*\w/;
const URL_HOST = /\bhttps?:\/\/[a-z0-9]/i;

/**
 * A key that carries an address, handle or URL must stay in English: the AI
 * is not asked to translate it. Account keys (*.account, contact.email) are
 * always included, and so is any key whose English value contains an email,
 * @handle or http(s) address.
 */
export function isPinnedFactKey(key: string, english: string = ""): boolean {
  if (key === "contact.email" || /\.account$/.test(key)) return true;
  return EMAIL.test(english) || HANDLE.test(english) || URL_HOST.test(english);
}

export function isAiKey(key: string, english: string = ""): boolean {
  if (key.startsWith(CREATOR_PREFIX) && !AI_CREATOR_ALLOWLIST.has(key)) return false;
  if (isPinnedFactKey(key, english)) return false;
  return true;
}

/** The keys an AI-added language covers: all interface keys except the Creator-only ones and pinned fact keys. */
export function uiKeysForAi(en: Record<string, string>): string[] {
  return Object.keys(en).filter((k) => isAiKey(k, en[k]));
}

const PLACEHOLDERS = /\{\w+\}/g;
const TAGS = /<\/?\w+>/g;
// Anything that opens like a tag but is not a bare <b> / </b> (attributes, <!--, <?...) is refused.
const ODD_TAG = /<(?!\/?\w+>)[A-Za-z\/!?]/;
/** Named or numeric HTML entities. */
const ENTITY = /&(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);/;
/** Zero-width, soft-hyphen, and bidirectional format characters. */
const INVISIBLE = /[\u00AD\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/u;
/** A translation may be longer than its English, but not without limit. */
export const maxTranslatedLength = (source: string) => Math.max(source.length * 4, 2000);
const sameSet = (a: string | null, b: string | null, re: RegExp) => {
  const x = (a?.match(re) ?? []).sort().join("|");
  const y = (b?.match(re) ?? []).sort().join("|");
  return x === y;
};

const ALLOWED_SCHEMES = new Set(["https:", "mailto:"]);
const NAMED_SCHEME = /(?:javascript|vbscript|data|file|blob|about|view-source|tel|sms|intent|shell|smb):/g;
const SLASH_SCHEME = /[a-z][a-z0-9+.-]*:\/\//g;
const SAFE_SCHEME = /\b(?:https?|mailto|ftp|ws|wss):/g;

/** NFKC, decode percent-encoded letters, drop format characters. Regular spaces stay, so "Visit https://…" is not read as one word. */
function forSchemeCheck(s: string): string {
  const nfkc = s.normalize("NFKC");
  const decoded = nfkc.replace(/%([0-9a-fA-F]{2})/g, (_, h) => {
    const n = parseInt(h, 16);
    if ((n >= 65 && n <= 90) || (n >= 97 && n <= 122) || n === 58 || n === 47) return String.fromCharCode(n);
    return `%${h}`;
  });
  return decoded.replace(/[\u00AD\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/gu, "").toLowerCase();
}

function namesOf(re: RegExp, text: string): string[] {
  return [...text.matchAll(re)].map((m) => {
    const t = m[0].toLowerCase();
    const colon = t.indexOf(":");
    return colon >= 0 ? t.slice(0, colon + 1) : t;
  });
}

function schemesIn(s: string): string[] {
  const text = forSchemeCheck(s);
  // Packed copy is only for disguised names such as "java script:".
  return [...new Set([...namesOf(SAFE_SCHEME, text), ...namesOf(SLASH_SCHEME, text), ...namesOf(NAMED_SCHEME, text.replace(/\s+/g, ""))])];
}

function hasDisallowedScheme(value: string, source: string): boolean {
  const allowedFromSource = new Set(schemesIn(source));
  for (const scheme of schemesIn(value)) {
    if (!ALLOWED_SCHEMES.has(scheme) && !allowedFromSource.has(scheme)) return true;
  }
  return false;
}

/**
 * Checks the AI's answer for the asked keys. A translation is kept only when it
 * is a non-empty string with exactly the English text's {placeholders} and tags.
 * Everything else is "bad" and stays English. Pinned fact keys must keep the
 * exact English value if they are ever sent.
 */
export interface UiValidationFailure {
  guard: string;
  detail: string;
}

const SAFE_DIRECTION_MARKS = /[\u061C\u200E\u200F\u2066-\u2069]/gu;

// Names and contact facts that commonly remain unchanged.
function isNamedUiValue(key: string): boolean {
  return key.startsWith("aiKey.provider.") ||
    /^contact\.icon\.[^.]+\.label$/.test(key) ||
    key === "upload.licence.ccBy" || key === "takedown.agentBody" ||
    /^support\.rows\.\d+\.(?:coin|address)$/.test(key);
}

function rtlMismatchDetail(sourceText: string, output: string, targetLang: string): string {
  const base = targetLang.trim().toLowerCase().replace(/_/g, "-").split("-")[0];
  const pattern = base === "he" ? ARABIC_LETTERS : HEBREW_LETTERS;
  const points = [...new Set([...output].filter((c) => pattern.test(c) && !sourceText.includes(c))
    .map((c) => "U+" + (c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")))];
  const general = "The output introduces Hebrew or Arabic letters that are not in the source.";
  return points.length ? general + " Characters: " + points.slice(0, 8).join(", ") + "." : general;
}

function uiFailure(v: unknown, source: string, key: string, targetLang?: string): UiValidationFailure | null {
  const fail = (guard: string, detail: string) => ({ guard, detail });
  if (typeof v !== "string" || !v.trim()) return fail("missing", "The provider response has no translation for this key.");
  if (v.length > maxTranslatedLength(source)) return fail("length", "Output has " + v.length + " characters; limit is " + maxTranslatedLength(source) + ".");
  if (ODD_TAG.test(v)) return fail("html", "The output contains a disallowed HTML tag.");
  if (ENTITY.test(v) && !ENTITY.test(source)) return fail("html", "The output introduces an HTML entity.");
  if (INVISIBLE.test(v) && !INVISIBLE.test(source)) return fail("invisible", "The output introduces invisible characters.");
  if (hasDisallowedScheme(v, source)) return fail("unsafe-link", "The output contains a disallowed link scheme.");
  if (!sameSet(source, v, PLACEHOLDERS)) return fail("placeholders", "The placeholders differ from the source.");
  if (!sameSet(source, v, TAGS)) return fail("html", "The HTML tags differ from the source.");
  if (hasBrandSpacingSlip(source, v)) return fail("brand-spacing", "The translated text removed the space in Alpha Omega.");
  if (targetLang) {
    if (targetLang.trim().toLowerCase().replace(/_/g, "-") === "zh-tw" && v.includes("您")) return fail("zh-tw-pronoun", "The Traditional Chinese (zh-TW) output uses the formal 您; use the friendly 你 instead.");
    if (hasRtlScriptMix(source, v, targetLang)) return fail("rtl-script-mix", rtlMismatchDetail(source, v, targetLang));
    if (isChineseForJapanese(source, v, targetLang)) return fail("japanese", "The output for Japanese appears to be Chinese.");
    if (isBadBoardNameTranslation(key, source, v, targetLang)) return fail("board-name", "The board name still contains the English phrase.");
    if (!isNamedUiValue(key) && isUiSourceFallback(source, v, targetLang)) return fail("echo", "The output is untranslated or does not use the target language " + targetLang + ".");
  }
  return null;
}

export function validateTranslations(
  en: Record<string, string>,
  keys: readonly string[],
  out: Record<string, unknown> | null,
  targetLang?: string,
): { good: { key: string; value: string }[]; bad: string[]; failures: Record<string, UiValidationFailure> } {
  const good: { key: string; value: string }[] = [];
  const bad: string[] = [];
  const failures: Record<string, UiValidationFailure> = {};
  for (const key of keys) {
    const source = en[key] ?? "";
    let v = out?.[key];
    if (isPinnedFactKey(key, source)) {
      if (typeof v !== "string" || v !== source) {
        bad.push(key);
        failures[key] = { guard: "pinned-fact", detail: "This key must keep its original value." };
      } else good.push({ key, value: v });
      continue;
    }
    // Models often add harmless directional marks to Arabic and Hebrew.
    // Remove only those marks; other invisible or override characters are still rejected.
    if (typeof v === "string" && targetLang && ["ar", "he", "fa", "ur"].includes(targetLang.toLowerCase().split(/[-_]/)[0]) && !INVISIBLE.test(source)) {
      v = v.replace(SAFE_DIRECTION_MARKS, "");
    }
    const failure = uiFailure(v, source, key, targetLang);
    if (failure) {
      bad.push(key);
      failures[key] = failure;
      continue;
    }
    good.push({ key, value: v as string });
  }
  return { good, bad, failures };
}

/**
 * Keys still to translate: not stored yet and not given up on. Keys never tried
 * come first, then those that failed fewest times; at most `limit` are returned.
 */
const BADGE_OR_TAG_PREFIXES = [
  "badge.",
  "files.badge.",
  "files.section.",
  "files.media.",
  "exp.cat.",
  "buzz.tab.",
];
const BADGE_OR_TAG_EXACT = new Set(["exp.fromAoehub", "exp.pinned", "game.playable"]);

/** True for visible badge, category, and tag UI keys so AI-added languages fill them first. */
export function isBadgeOrTagKey(key: string): boolean {
  return BADGE_OR_TAG_EXACT.has(key) || BADGE_OR_TAG_PREFIXES.some((p) => key.startsWith(p));
}

export function pickMissing(
  keys: readonly string[],
  have: ReadonlySet<string>,
  tries: ReadonlyMap<string, number>,
  limit: number,
  maxTries: number = MAX_FILL_TRIES,
): { pick: string[]; fillable: string[]; givenUp: number } {
  const missing = keys.filter((k) => !have.has(k));
  const fillable = missing.filter((k) => (tries.get(k) ?? 0) < maxTries);
  const ordered = [...fillable].sort((a, b) => {
    const td = (tries.get(a) ?? 0) - (tries.get(b) ?? 0);
    if (td !== 0) return td;
    return Number(isBadgeOrTagKey(b)) - Number(isBadgeOrTagKey(a));
  });
  return { pick: ordered.slice(0, limit), fillable, givenUp: missing.length - fillable.length };
}

/**
 * Reads every row of a paged list. Stops only on an empty page (not on a short
 * one), so a server whose own page size is below `pageSize` is still fully read.
 * Throws if a page cannot be read.
 */
export async function readAllPages<T>(
  fetchPage: (from: number, to: number) => Promise<T[]>,
  pageSize: number = 1000,
  maxPages: number = 50,
): Promise<T[]> {
  const out: T[] = [];
  let from = 0;
  for (let i = 0; i < maxPages; i++) {
    const rows = await fetchPage(from, from + pageSize - 1);
    if (rows.length === 0) break;
    out.push(...rows);
    from += rows.length;
  }
  return out;
}

/**
 * True when the AI was not reached or the provider was down: those calls are
 * refunded. False for an unusable answer, including an HTTP 200 with empty text
 * ("empty answer"). Only 429, 5xx and network errors are treated as unreachable.
 */
export function isProviderUnreachable(err: unknown): boolean {
  const status =
    err && typeof err === "object" && "status" in err && typeof (err as { status: unknown }).status === "number"
      ? (err as { status: number }).status
      : undefined;
  const msg =
    err instanceof Error
      ? err.message
      : err && typeof err === "object" && "message" in err
        ? String((err as { message: unknown }).message)
        : "";
  if (/empty answer/i.test(msg)) return false;
  if (status === 429 || (status !== undefined && status >= 500)) return true;
  if (status !== undefined) return false;
  return true;
}

export interface FillDeps {
  /** The language's row, or null when unknown. */
  language(code: string): Promise<{ englishName: string; status: string } | null>;
  /** Keys that already have a stored translation. */
  haveKeys(code: string): Promise<Set<string>>;
  /** How many times each key failed the check so far. */
  triesFor(code: string): Promise<Map<string, number>>;
  /** One AI call for the given keys. Throws when the AI service fails or is busy; null for an unusable answer. */
  translate(code: string, englishName: string, input: Record<string, string>): Promise<Record<string, unknown> | null>;
  /** Stores checked translations. False when it could not. */
  save(code: string, good: { key: string; value: string }[]): Promise<boolean>;
  /** Adds one to the failure count of each key. */
  recordFailures(code: string, keys: string[]): Promise<void>;
  /** True while the language is resting after too many unusable AI answers. Throws if the rest state cannot be read. */
  resting(code: string): Promise<boolean>;
  /** Notes whether the AI's answer was usable (3 unusable in a row start a rest). */
  noteOutcome(code: string, usable: boolean): Promise<void>;
  /** Takes one chunk from today's interface allowance; false when it is used up. */
  takeBudget(): Promise<boolean>;
  /** Gives the chunk back (the AI service was down or unreachable, or the save failed). */
  refundBudget(): Promise<void>;
}

export interface UiFailure {
  key?: string;
  reason: string;
  detail: string;
}

export type FillResult =
  | { ok: true; filled: number; remaining: number; paused?: boolean; languageResting?: boolean; failures?: UiFailure[] }
  | { ok: false; error: string; failures?: UiFailure[] };

function diagnosticError(err: unknown): string {
  const raw = err instanceof Error ? err.message : "Unknown error";
  return raw
    .replace(/https?:\/\/\S+/gi, "[url]")
    .replace(/\b(?:sk-|gsk_|AIza)[\w-]+/gi, "[redacted]")
    .replace(/\bBearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/\s+/g, " ")
    .slice(0, 300);
}

/**
 * Translates the next block of MISSING keys of a language that is already
 * ready. `remaining` counts keys never tried yet, so a caller that loops on it
 * stops once only retries are left (those wait for a later visit). Keys that
 * fail the check are counted and given up on after MAX_FILL_TRIES.
 */
export async function fillMissingStep(deps: FillDeps, code: string, en: Record<string, string>): Promise<FillResult> {
  const row = await deps.language(code);
  if (!row) return { ok: false, error: "Unknown language." };
  // A language still being built is finished by the build, not here.
  if (row.status !== "ready") return { ok: true, filled: 0, remaining: 0 };

  // Resting after repeated unusable answers, or the rest table could not be
  // read: no AI call, and the caller stops looping (fail closed).
  try {
    if (await deps.resting(code)) return { ok: true, filled: 0, remaining: 0, paused: true, languageResting: true };
  } catch {
    return { ok: true, filled: 0, remaining: 0, paused: true };
  }

  const keys = uiKeysForAi(en);
  const [have, tries] = await Promise.all([deps.haveKeys(code), deps.triesFor(code)]);
  const { pick, fillable } = pickMissing(keys, have, tries, CHUNK);
  const untried = (list: readonly string[]) => list.filter((k) => (tries.get(k) ?? 0) === 0).length;
  if (pick.length === 0) return { ok: true, filled: 0, remaining: 0 };

  if (!(await deps.takeBudget())) return { ok: true, filled: 0, remaining: untried(fillable), paused: true };

  const input: Record<string, string> = {};
  for (const k of pick) input[k] = en[k];
  let out: Record<string, unknown> | null;
  try {
    out = await deps.translate(code, row.englishName, input);
  } catch (err) {
    const detail = diagnosticError(err);
    const reason = /refus|content[_ -]?filter|safety|blocked/i.test(detail) ? "provider-refusal" : "provider-error";
    const failures = pick.map((key) => ({ key, reason, detail }));
    if (!isProviderUnreachable(err)) {
      // The provider answered (including an empty body) but not usefully: paid for, so charged.
      await deps.recordFailures(code, pick);
      await deps.noteOutcome(code, false);
      return { ok: false, error: "The translation service gave an unusable answer. It will try again.", failures };
    }
    await deps.refundBudget();
    return { ok: false, error: "The translation service is busy right now. It will carry on later.", failures };
  }
  if (!out) {
    // The AI answered but not with usable JSON: the call was paid for, so it keeps
    // counting against the allowance and the keys, and repeated ones rest the language.
    await deps.recordFailures(code, pick);
    await deps.noteOutcome(code, false);
    return {
      ok: false,
      error: "The translation service gave an unusable answer. It will try again.",
      failures: pick.map((key) => ({ key, reason: "provider-response", detail: "The provider returned an empty or unusable answer." })),
    };
  }

  const { good, bad, failures: rejected } = validateTranslations(en, pick, out, code);
  const failures: UiFailure[] = bad.map((key) => ({ key, reason: rejected[key].guard, detail: rejected[key].detail }));
  if (good.length && !(await deps.save(code, good))) {
    await deps.refundBudget();
    return {
      ok: false,
      error: "Could not save the translation. It will try again.",
      failures: [...failures, ...good.map((g) => ({ key: g.key, reason: "database", detail: "Could not save the interface translation." }))],
    };
  }
  if (bad.length) await deps.recordFailures(code, bad);
  await deps.noteOutcome(code, good.length > 0);
  const done = new Set(pick);
  return { ok: true, filled: good.length, remaining: untried(fillable.filter((k) => !done.has(k))), ...(failures.length ? { failures } : {}) };
}
