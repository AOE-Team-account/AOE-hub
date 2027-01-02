// Pure checks that decide whether a machine translation (or a remembered
// "already in this language" answer) can be trusted. No server imports, so
// unit tests can call these directly.
//
// Why (Dec 20, 2026): the AI sometimes handed English text back unchanged and
// said nothing about the language. That echo was saved forever as "same", so
// comments stayed English for readers of Chinese. These checks catch that.

const HAN = /\p{Script=Han}/u;
const LATIN = /\p{Script=Latin}/u;
const LETTER = /\p{L}/u;

/** Upper bound on translated content length (rejects runaway additions/explanations). */
export function maxTranslatedContentLength(sourceText: string, targetLang?: string): number {
  const base = targetLang ? targetLang.trim().toLowerCase().replace(/_/g, "-").split("-")[0] : "";
  // Chinese, Japanese and Korean characters carry more meaning per character than
  // an alphabet does. Count that expansion, and still reject runaway additions.
  let extra = 0;
  if (!["zh", "ja", "ko"].includes(base)) {
    const dense = sourceText.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu) ?? [];
    extra = dense.length * 3.5;
  }
  return Math.max(Math.round(sourceText.length * 2.5 + extra) + 120, 200);
}

type LengthScript = "zh" | "ja" | "ko" | "alpha";

// Approximate full translation lengths for each pair of scripts.
// These are based on the per-pair limits used for the previous length checks.
type LengthRatios = Record<LengthScript, Record<LengthScript, number>>;
const EXPECTED_LENGTH_RATIOS: LengthRatios = {
  //          zh    ja    ko    alphabetic
  zh:    { zh: 1.25, ja: 1.50, ko: 1.75, alpha: 2.50 },
  ja:    { zh: 0.60, ja: 1.00, ko: 1.00, alpha: 1.40 },
  ko:    { zh: 0.60, ja: 0.90, ko: 1.00, alpha: 1.75 },
  alpha: { zh: 0.30, ja: 0.50, ko: 0.60, alpha: 1.05 },
};
// Reject only extremely short output. Shorter, but still usable, translations
// are saved and recorded as possibly incomplete.
const HARD_LENGTH_FRACTION = 0.21;

// Moderate length limits, based on the earlier per-pair checks. Warnings only.
const SOFT_LENGTH_RATIOS: LengthRatios = {
  zh:    { zh: 0.65, ja: 0.80, ko: 0.95, alpha: 1.50 },
  ja:    { zh: 0.33, ja: 0.55, ko: 0.55, alpha: 0.77 },
  ko:    { zh: 0.33, ja: 0.50, ko: 0.55, alpha: 0.96 },
  alpha: { zh: 0.17, ja: 0.28, ko: 0.33, alpha: 0.55 },
};

function lengthCheckText(text: string): string {
  return text
    .replace(/\x60\x60\x60[\s\S]*?\x60\x60\x60|\x60[^\x60\n]+\x60/g, " ")
    .replace(/https?:\/\/[^\s)\]>]+|[^\s@]+@[^\s@]+\.[^\s@]+/gi, " ")
    .replace(/<\/?[a-z][^>]*>/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const HAN_CHAR = /\p{Script=Han}/u;
const KANA_CHAR = /[\p{Script=Hiragana}\p{Script=Katakana}\u30FC]/u;
const HANGUL_CHAR = /\p{Script=Hangul}/u;
const CJK_PUNCTUATION = /[\u3000-\u303F\uFF00-\uFFEF]/u;

// Typical character lengths relative to English. Hebrew and Arabic are more
// compact than Latin-script languages, which also differ among themselves.
const TYPICAL_LANGUAGE_LENGTH: Record<string, number> = {
  zh: 0.285,
  ja: 0.385,
  ko: 0.49,
  en: 1,
  de: 1.07,
  fr: 1.12,
  he: 0.75,
  ar: 0.81,
};
const DEFAULT_LATIN_LENGTH = 1.05;

function languageLength(lang: string, fallback: number): number {
  return Object.hasOwn(TYPICAL_LANGUAGE_LENGTH, lang) ? TYPICAL_LANGUAGE_LENGTH[lang] : fallback;
}

/** Hard lower bound; 0 means the source is too short to judge. */
export function minTranslatedContentLength(sourceText: string, targetLang: string, sourceLang?: string | null): number {
  const previous = weightedLength(sourceText, targetLang, sourceLang, EXPECTED_LENGTH_RATIOS);
  const adjusted = weightedLength(sourceText, targetLang, sourceLang, "hard");
  return Math.floor(Math.max(previous, adjusted) * HARD_LENGTH_FRACTION + 1e-9);
}

/** Links, addresses and code are the same in every language and are not counted. */
function weightedLength(sourceText: string, targetLang: string, sourceLang: string | null | undefined, ratios: LengthRatios | "hard"): number {
  const text = lengthCheckText(sourceText);
  if (!text) return 0;
  const targetBase = (targetLang ?? "").trim().toLowerCase().replace(/_/g, "-").split("-")[0];
  const target: LengthScript = targetBase === "zh" || targetBase === "ja" || targetBase === "ko" ? targetBase : "alpha";
  const sourceBase = (sourceLang ?? "").trim().toLowerCase().replace(/_/g, "-").split("-")[0];
  const japanese = sourceBase === "ja" || [...text].some((ch) => /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(ch));

  let han = 0, kana = 0, hangul = 0, other = 0, letters = 0;
  let punctuation = 0;
  let hebrew = 0, arabic = 0, latin = 0;
  for (const ch of text) {
    if (/\p{L}/u.test(ch)) letters++;
    if (HAN_CHAR.test(ch)) han++;
    else if (KANA_CHAR.test(ch)) kana++;
    else if (HANGUL_CHAR.test(ch)) hangul++;
    else if (CJK_PUNCTUATION.test(ch)) punctuation++;
    else {
      other++;
      if (/\p{L}/u.test(ch)) {
        if (/\p{Script=Hebrew}/u.test(ch)) hebrew++;
        else if (/\p{Script=Arabic}/u.test(ch)) arabic++;
        else latin++;
      }
    }
  }
  const hanScript: LengthScript = japanese ? "ja" : "zh";
  const dense = han + kana + hangul;
  const denseScript: LengthScript = kana > 0 || (japanese && han > 0) ? "ja" : hangul > han ? "ko" : hanScript;

  // Skip very short sources: under about 20 Chinese characters or 50 alphabetic letters.
  const letterInfo = dense + Math.max(0, letters - dense) * 0.4;
  if (letters === 0 || letterInfo < 20) return 0;

  if (ratios === "hard") {
    const targetLength = target === "alpha"
      ? languageLength(targetBase, DEFAULT_LATIN_LENGTH)
      : TYPICAL_LANGUAGE_LENGTH[target];
    const alphabetLetters = hebrew + arabic + latin;
    let alphabet = 0;
    // Share spaces and punctuation among the alphabetic scripts in the source.
    const sourceLatin = languageLength(sourceBase, DEFAULT_LATIN_LENGTH);
    const latinLength = ["zh", "ja", "ko", "he", "ar"].includes(sourceBase) ? DEFAULT_LATIN_LENGTH : sourceLatin;
    if (alphabetLetters > 0) {
      const inverse =
        hebrew / TYPICAL_LANGUAGE_LENGTH.he +
        arabic / TYPICAL_LANGUAGE_LENGTH.ar +
        latin / latinLength;
      alphabet = other * inverse / alphabetLetters;
    } else {
      alphabet = other / latinLength;
    }
    const cjk =
      han / TYPICAL_LANGUAGE_LENGTH[hanScript] +
      kana / TYPICAL_LANGUAGE_LENGTH.ja +
      hangul / TYPICAL_LANGUAGE_LENGTH.ko +
      punctuation / (dense ? TYPICAL_LANGUAGE_LENGTH[denseScript] : latinLength);
    return (alphabet + cjk) * targetLength;
  }

  // CJK text usually expands more into English than into Hebrew or Arabic.
  const english = targetBase === "en" ? 1.35 : 1;
  return (
    (han * ratios[hanScript][target] +
      kana * ratios.ja[target] +
      hangul * ratios.ko[target]) * english +
    punctuation * (dense ? ratios[denseScript][target] * english : ratios.alpha[target]) +
    other * ratios.alpha[target]
  );
}

const ARABIC_LETTERS = /(?=[\p{L}\p{M}])\p{Script=Arabic}/u;
const HEBREW_LETTERS = /(?=[\p{L}\p{M}])\p{Script=Hebrew}/u;

/**
 * A Hebrew translation must not introduce stray Arabic letters (and vice versa).
 * Digits, punctuation and directional marks are not letters.
 * Words already present in the source, including quotations, may stay.
 */
export function hasRtlScriptMix(sourceText: string, output: string, targetLang: string): boolean {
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
export function isChineseForJapanese(sourceText: string, output: string, targetLang: string): boolean {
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
export function translatableRemainder(text: string): string {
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

export function isUiSourceFallback(source: string, output: string, targetLang: string): boolean {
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
// ---- End of shared language checks ----

/** True if "Alpha Omega" (with a space) was squashed into "AlphaOmega" in the translation. */
export function hasBrandSpacingSlip(sourceText: string, output: string): boolean {
  return /\bAlpha Omega\b/.test(sourceText) && /\bAlphaOmega\b/i.test(output);
}

/**
 * Guards against board-name UI keys (like "AOE experience board") staying untranslated
 * in English or duplicating the English phrase alongside a translation.
 */
export function isBadBoardNameTranslation(key: string, sourceText: string, output: string, targetLang: string): boolean {
  if (key !== "tabs.experience") return false;
  const base = normalizeLang(targetLang).split("-")[0];
  if (!base || base === "en") return false;
  return /\bexperience\s+board\b/i.test(sourceText) && /\bexperience\s+board\b/i.test(output);
}

export interface ScriptCounts {
  han: number;
  latin: number;
  letters: number;
}

export function scriptCounts(text: string): ScriptCounts {
  let han = 0;
  let latin = 0;
  let letters = 0;
  for (const ch of text) {
    if (!LETTER.test(ch)) continue;
    letters++;
    if (HAN.test(ch)) han++;
    else if (LATIN.test(ch)) latin++;
  }
  return { han, latin, letters };
}

/** Normal form of a language code: lowercase, "_" -> "-", script aliases folded. */
export function normalizeLang(code: string | null | undefined): string {
  if (!code) return "";
  const c = code.trim().toLowerCase().replace(/_/g, "-");
  if (c === "zh-hans" || c === "zh-sg" || c === "cmn-hans") return "zh-cn";
  if (c === "zh-hant" || c === "zh-hk" || c === "zh-mo" || c === "cmn-hant") return "zh-tw";
  return c;
}

/**
 * True when two language codes name the same written language.
 * "en" matches "en-US"; "zh-CN" and "zh-TW" stay different; a bare "zh" only matches a bare "zh".
 */
export function languagesMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = normalizeLang(a);
  const y = normalizeLang(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [xp, ...xr] = x.split("-");
  const [yp, ...yr] = y.split("-");
  if (xp !== yp) return false;
  if (xp === "zh") return false; // zh-CN vs zh-TW (or bare zh) are different written languages
  // Same base language: treat a bare code and a regional one as the same ("en" / "en-US", "pt" / "pt-BR").
  return xr.length === 0 || yr.length === 0;
}

export function isChineseTarget(lang: string): boolean {
  return normalizeLang(lang).split("-")[0] === "zh";
}

const NON_LATIN_LANGS = new Set([
  "zh", "ja", "ko", "ru", "uk", "be", "bg", "sr", "mk", "kk", "ky", "mn", "tg", "ar", "fa", "ur", "ps", "he", "yi",
  "hi", "mr", "ne", "bn", "pa", "gu", "ta", "te", "kn", "ml", "si", "th", "lo", "km", "my", "el", "ka", "hy", "am",
  "dv", "bo", "ug",
]);

/** True for languages normally written in the Latin alphabet (en, fr, es, de, pt, ...). */
export function isLatinScriptLanguage(lang: string): boolean {
  const base = normalizeLang(lang).split("-")[0];
  return Boolean(base) && !NON_LATIN_LANGS.has(base);
}

/** Latin-script source: has Latin letters and at most a few Chinese characters. */
export function isLatinSource(text: string): boolean {
  const c = scriptCounts(text);
  return c.latin > 0 && c.han / Math.max(1, c.letters) < 0.1;
}

/** Chinese-script source: a good share of the letters are Chinese characters. */
export function isCjkSource(text: string): boolean {
  const c = scriptCounts(text);
  return c.han > 0 && c.han / Math.max(1, c.letters) >= 0.3;
}

/**
 * Script sanity check of an AI translation.
 * - Target Chinese, Latin source: the output must contain Chinese characters.
 * - Target Latin-script language, Chinese source: the output must not be mostly Chinese.
 * Returns true when the output looks fine (or the check does not apply).
 */
export function scriptLooksTranslated(sourceText: string, output: string, targetLang: string): boolean {
  if (hasRtlScriptMix(sourceText, output, targetLang)) return false;
  if (isChineseForJapanese(sourceText, output, targetLang)) return false;
  const out = scriptCounts(output);
  if (isChineseTarget(targetLang) && isLatinSource(sourceText)) {
    return out.han > 0;
  }
  if (isLatinScriptLanguage(targetLang) && isCjkSource(sourceText)) {
    if (out.letters === 0) return true; // nothing to judge (numbers/symbols only)
    return out.han / out.letters < 0.5;
  }
  return true;
}

/**
 * Does the shown text's script clearly contradict the reader's language?
 * Used to spot a wrong "same" answer (Latin text shown to a Chinese reader, Chinese text shown to a Latin-script reader).
 */
export function scriptContradictsLanguage(text: string, lang: string): boolean {
  const c = scriptCounts(text);
  if (c.letters === 0) return false;
  if (isChineseTarget(lang)) return c.latin > 0 && c.han / c.letters < 0.1;
  if (isLatinScriptLanguage(lang)) return c.han / c.letters >= 0.5;
  return false;
}

/**
 * Should a remembered "same" (already in the reader's language) answer be trusted?
 * Not trusted when its source language is known and differs from the target, or when the
 * source language is unknown and the text's script contradicts the target language.
 */
export function cachedSameIsTrustworthy(sourceLang: string | null | undefined, targetLang: string, originalText: string): boolean {
  if (sourceLang && sourceLang.trim()) return languagesMatch(sourceLang, targetLang);
  return !scriptContradictsLanguage(originalText, targetLang);
}

export type AiFailReason = "too-short" | "zh-tw-pronoun" | "echo" | "script" | "missing" | "length" | "brand-spacing" | "rtl-script-mix" | "japanese" | "refusal";
export type AiVerdict =
  | { kind: "same" }
  | { kind: "translated" }
  | { kind: "fail"; reason: AiFailReason };

/**
 * Judge one AI answer for one text.
 * "same" only when the AI says the original is already in the target language.
 * An unchanged echo whose source language is not (or not known to be) the target language is a failure.
 */
export function isTranslationRefusal(text: string): boolean {
  const t = text.trim();
  if (!t || t.length > 600) return false;
  return /^(?:(?:i'm|i am) sorry[,.]?\s*)?(?:sorry[,.]?\s*)?(?:i (?:can't|cannot|can’t|won't|will not|am unable to|am not able to)|we (?:can't|cannot|are unable to))\s+(?:help|assist|translate|provide|comply|fulfill|process)/i.test(t)
    || /^(?:content_filter|safety|refused|refusal)[.!]?$/i.test(t);
}

/** Whether unchanged text is a legitimate "already in this language" answer for this script. */
function contradictsClaimedLanguage(sourceText: string, targetLang: string): boolean {
  const base = guardBaseLanguage(targetLang);
  if (!base || base === "en") return false;
  const rest = translatableRemainder(sourceText);
  const count = scriptCounts(rest);
  if (count.letters === 0) return false;
  const script = TARGET_SCRIPT[base];
  if (script) {
    if (!script.test(rest)) return true;
    return base === "ja" && isChineseForJapanese("", rest, "ja");
  }
  if (isLatinScriptLanguage(base) && count.han / count.letters >= 0.3) return true;
  if (isLatinScriptLanguage(base) && clearlyEnglish(rest)) return true;
  return false;
}

/** Clear English sentences; short or ambiguous Latin-language text is left to the model. */
function clearlyEnglish(text: string): boolean {
  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  if (words.length < 4) return false;
  const strong = new Set(["the", "this", "that", "these", "those", "with", "your", "our", "you", "are", "were", "have", "has", "please", "from", "about", "welcome", "everyone", "there", "their", "they", "would", "should", "could"]);
  return new Set(words.filter((w) => strong.has(w))).size >= 2;
}

function guardBaseLanguage(lang: string): string {
  return normalizeLang(lang).split("-")[0];
}

/** Only Traditional Chinese (Taiwan) uses the friendly second-person rule. */
export function hasFormalTaiwanPronoun(output: string, targetLang: string): boolean {
  return targetLang.trim().toLowerCase().replace(/_/g, "-") === "zh-tw" && output.includes("您");
}

const LINK_OR_EMAIL = /^(?:https?:\/\/\S+|www\.[^\s]+\.[^\s]+|[^\s@]+@[^\s@]+\.[^\s@]+|(?:[a-z0-9-]+\.)+[a-z]{2,}(?:[/?#]\S*)?)$/i;
const NAME_CONNECTORS = new Set(["and", "&"]);
const COMMON_ENGLISH_TITLE_WORDS = new Set((
  "a an the this that these those i me my mine we us our ours you your yours he him his she her hers it its they them their " +
  "who what when where why how which all every everyone everybody some any more most other another each both " +
  "am is are was were be been being do does did done have has had can could will would shall should may might must " +
  "and or but if then than so as of to for from in on at by with without about into out up down over under off " +
  "here there now today tomorrow yesterday tonight soon again together just very really too not no yes also " +
  "please read share write contact welcome help learn join start stop open close save send get give go come see look " +
  "make find tell ask say show add edit delete remove sign log login logout upload download play try use need want " +
  "love like know think thank thanks hello hi goodbye good great best better happy welcome " +
  "story stories book books home family families friend friends people child children kids parent parents school " +
  "day days week weeks time news post posts page pages question questions answer answers comment comments " +
  "info information details settings account privacy policy rules tips guide ideas idea help support about " +
  "back next previous first last one two three four five world life work party meeting event events"
).split(/\s+/));

/** Names, links, addresses and very short words may legitimately stay as written. */
function canRemainUnchanged(source: string, targetLang: string): boolean {
  const text = source.trim();
  if (!text) return false;
  if (!/\p{L}/u.test(translatableRemainder(text))) return true;

  let withoutAddresses = true;
  for (const token of text.split(/\s+/)) {
    const address = token.replace(/^[<([]+|[>)\]),;]+$/g, "");
    if (!LINK_OR_EMAIL.test(address)) { withoutAddresses = false; break; }
  }
  if (withoutAddresses) return true;

  const count = scriptCounts(text);
  const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text);
  const base = guardBaseLanguage(targetLang);
  if (!cjk && base && base !== "en" && !/\s/u.test(text) && !isUiSourceFallback(source, source, targetLang)) return true;

  // Shared short Latin-script words are valid for the UI checker in its target scripts.
  // Content also allows a very short single word.
  if (!cjk) {
    const single = text.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    if (/^[\p{L}\p{M}\p{N}]+(?:[-'’][\p{L}\p{M}]+)*$/u.test(single) && [...single].length <= 16) return true;

    // Personal names and place names, such as "Maria and Tom" or "New York".
    const words = text.split(/\s+/);
    if (text.length <= 60 && words.length >= 2 && words.length <= 4 && !/[.!?。！？\n]/.test(text)) {
      const isNameWord = (w: string) => /^[\p{Script=Latin}]$/u.test([...w][0] ?? "") &&
        /^[\p{Lu}][\p{L}\p{M}]*(?:[-'’][\p{L}\p{M}]+)*,?$/u.test(w) &&
        w.replace(/,$/, "").split(/[-'’]/).every((piece) => !COMMON_ENGLISH_TITLE_WORDS.has(piece.toLowerCase()));
      if (isNameWord(words[0]) && isNameWord(words[words.length - 1]) &&
          words.every((w, i) => isNameWord(w) || (i > 0 && i < words.length - 1 && NAME_CONNECTORS.has(w.toLowerCase()) && isNameWord(words[i - 1]) && isNameWord(words[i + 1])))) {
        return true;
      }
    }
  } else if (count.letters <= 1 && [...text].length <= 2) {
    return true;
  }
  return false;
}


const LIST_LINE = /^\s*(?:[-*+•‣◦▪–—]\s+|\d{1,3}[.)]\s+|\d{1,3}[、．]\s*|[（(]\d{1,3}[)）]\s*)/u;
const SENTENCE_END = /[.!?。！？．؟۔׃।॥…]/u;
const ABBREVIATIONS = new Set([
  "mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "mt", "vs", "etc", "e.g", "i.e", "no", "nr",
  "fig", "figs", "approx", "ca", "cf", "al", "inc", "ltd", "co", "dept", "est", "jan", "feb", "mar",
  "apr", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec", "z.b", "bzw", "usw", "ggf", "evtl",
  "inkl", "vgl", "hr", "fr", "d.h", "u.a", "mme", "mlle", "pp", "vol", "ed", "a.m", "p.m", "u.s", "u.k",
]);

const DECORATIVE_EMOJI = /(?:[0-9#*]\uFE0F?\u20E3|\p{Extended_Pictographic}|\p{Regional_Indicator}|\p{Emoji_Modifier}|[\uFE0E\uFE0F\u200D\u20E3])/gu;

function hasSentenceContent(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text.replace(DECORATIVE_EMOJI, ""));
}

function endsWithSentencePunctuation(text: string): boolean {
  let end = text.trim();
  // Ignore closing wrappers, formatting and emoji after the actual ending.
  for (;;) {
    const next = end
      .replace(/(?:(?:[0-9#*]\uFE0F?\u20E3|\p{Extended_Pictographic}|\p{Regional_Indicator}|\p{Emoji_Modifier}|[\uFE0E\uFE0F\u200D\u20E3]))+$/u, "")
      .replace(/[\s"'”’»›)\]}>*_~\u061C\u200B-\u200F\u2066-\u2069\uFEFF」』）】》]+$/u, "")
      .trimEnd();
    if (next === end) break;
    end = next;
  }
  return /[.!?。！？．؟۔׃।॥…]$/u.test(end);
}

export function translationStructure(text: string): { sentences: number; paragraphs: number; lists: number; ended: boolean } {
  const normalized = text
    .replace(/\r\n?/g, "\n")
    .replace(/[\u061C\u200B-\u200F\u2066-\u2069\uFEFF]/gu, "")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/(?:p|div|li|h[1-6]|ul|ol|blockquote|tr)>|<br\s*\/?>/gi, "\n")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/(?:https?:\/\/|www\.)[^\s<>。！？؟۔׃]+|[^\s@<>。！？؟۔]+@[^\s@<>。！？؟۔]+\.[^\s@<>。！？؟۔]+/gi, (m) => {
      const tail = m.match(/[.!?]+$/u)?.[0] ?? "";
      return "URL" + tail;
    });

  const lines = normalized.split("\n").map((l) => l.trim()).filter((l) => hasSentenceContent(l));
  let sentences = 0;
  let lists = 0;
  for (const raw of lines) {
    if (LIST_LINE.test(raw)) {
      // List items are counted separately; a translation may turn them into prose.
      lists++;
      continue;
    }
    const line = raw;
    const chars = [...line];
    let current = "";
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      current += ch;
      if (!SENTENCE_END.test(ch)) continue;

      let j = i + 1;
      while (j < chars.length && /[.!?。！？．؟۔׃।॥…"”’»›)\]」』）】》]/u.test(chars[j])) j++;
      const group = chars.slice(i, j).join("");
      const next = chars[j] ?? "";
      const before = current.slice(0, -1);
      const nextIsEmoji = Boolean(next && /[\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(next));

      if (ch === "." && !/[!?。！？．؟۔׃।॥]/u.test(group)) {
        const prev = chars[i - 1] ?? "";
        if (/\d/u.test(prev) && /\d/u.test(chars[i + 1] ?? "")) continue;
        const joinedSentence = /\p{Ll}/u.test(prev) && /\p{Lu}/u.test(next) && /\p{Ll}/u.test(chars[j + 1] ?? "");
        if (next && !/\s/u.test(next) && !joinedSentence && !nextIsEmoji && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(next)) continue;
        const word = before.match(/([\p{L}\p{M}][\p{L}\p{M}."']*)$/u)?.[1] ?? "";
        if (next && (ABBREVIATIONS.has(word.toLowerCase()) || /^\p{Lu}$/u.test(word) || /^(?:\p{L}\.)+\p{L}$/u.test(word))) continue;
        if (next && group === ".") {
          const rest = chars.slice(j).join("").trimStart();
          if (/^\p{Ll}/u.test(rest)) continue;
        }
      }

      current += chars.slice(i + 1, j).join("");
      i = j - 1;
      if (hasSentenceContent(current)) {
        sentences++;
        current = "";
      }
    }
    if (hasSentenceContent(current)) sentences++;
  }
  const last = lines[lines.length - 1] ?? "";
  const emojiEnding = /(?:[0-9#*]\uFE0F?\u20E3|\p{Extended_Pictographic}|\p{Regional_Indicator}|\p{Emoji_Modifier}|[\uFE0E\uFE0F\u200D\u20E3])$/u.test(last);
  return { sentences, paragraphs: lines.length - lists, lists, ended: emojiEnding || endsWithSentencePunctuation(last) };
}

/** Describe structural changes that may mean a translation is incomplete. These are warnings only. */
export function translationStructureProblem(sourceText: string, output: string): string | null {
  const s = translationStructure(sourceText);
  const o = translationStructure(output);
  const lostEnd = s.ended && !o.ended;

  // A prose source translated as a list still carries its content in list items.
  const outputSentences = s.lists === 0 && o.lists > 0 ? o.sentences + o.lists : o.sentences;
  if (s.sentences >= 4 && outputSentences / s.sentences <= 0.55) {
    return "Sentences are missing or merged (" + outputSentences + " of " + s.sentences + ").";
  }
  if (lostEnd && s.sentences - outputSentences >= 1 && s.sentences >= 2) {
    return "Sentences are missing and the output stops before the end (" + outputSentences + " of " + s.sentences + ").";
  }

  if (s.lists >= 3 && o.lists > 0) {
    if (s.lists - o.lists >= 2 && o.lists / s.lists <= 0.6) {
      return "List items are missing (" + o.lists + " of " + s.lists + ").";
    }
  } else if (s.lists >= 3 && o.paragraphs >= 3 && o.paragraphs < s.paragraphs) {
    // A plain set of lines can still preserve list items.
    if (s.lists - o.paragraphs >= 2 && o.paragraphs / s.lists <= 0.6) {
      return "List items are missing (" + o.paragraphs + " of " + s.lists + ").";
    }
  }

  if (s.paragraphs >= 3 && s.paragraphs - o.paragraphs >= 2 && o.paragraphs / s.paragraphs <= 0.5) {
    if (lostEnd || outputSentences < s.sentences * 0.75) {
      return "Paragraphs are missing or merged (" + o.paragraphs + " of " + s.paragraphs + ").";
    }
  }

  if (lostEnd) {
    const trimmed = output.trim();
    const closed = /[)\]}）】」』"”’»]$/u.test(trimmed);
    const address = /(?:https?:\/\/\S*|www\.\S+|[^\s@]+@[^\s@]+\.[^\s@]+)$/iu.test(trimmed);
    if ((closed || address) && outputSentences >= s.sentences) return null;
    return "The source ends with punctuation, but the output does not; its final sentence may be incomplete.";
  }
  return null;
}

/** Warning for a usable translation. It never prevents saving or causes another AI call. */
export function translationCompletenessWarning(
  sourceText: string,
  answer: { source: string | null; text: string },
  targetLang: string
): "possibly_incomplete" | null {
  const expected = weightedLength(sourceText, targetLang, answer.source, EXPECTED_LENGTH_RATIOS);
  if (expected <= 0) return null;
  // Use the more detailed language lengths for the middle-range warning when
  // the older script groups underestimated the expansion into this language.
  const adjusted = weightedLength(sourceText, targetLang, answer.source, "hard");
  const lengthNow = lengthCheckText(answer.text).length;
  if (adjusted > expected * 1.15 && lengthNow < Math.floor(adjusted * 0.60)) {
    return "possibly_incomplete";
  }
  const length = lengthCheckText(answer.text).length;
  if (length < Math.floor(weightedLength(sourceText, targetLang, answer.source, SOFT_LENGTH_RATIOS))) {
    return "possibly_incomplete";
  }

  const s = translationStructure(sourceText);
  const o = translationStructure(answer.text);
  const ratio = length / expected;
  const lostEnd = s.ended && !o.ended;
  const problem = translationStructureProblem(sourceText, answer.text);
  if (!problem && !lostEnd) return null;

  // A retained list that lost several items is suspicious even if other text remains.
  if (s.lists >= 3 && o.lists > 0 && o.lists <= s.lists * 0.6 && s.lists - o.lists >= 2) {
    return "possibly_incomplete";
  }
  const outputSentences = s.lists === 0 && o.lists > 0 ? o.sentences + o.lists : o.sentences;
  if (lostEnd) {
    const trimmed = answer.text.trim();
    const dangling = /[,，、;；:：\-–—(（\[「『]$/u.test(trimmed);
    if (dangling) return "possibly_incomplete";
    const closed = /[)\]}）】」』"”’»]$/u.test(trimmed);
    const address = /(?:https?:\/\/\S*|www\.\S+|[^\s@]+@[^\s@]+\.[^\s@]+)$/iu.test(trimmed);
    if ((closed || address) && outputSentences >= s.sentences) return null;

    // Leaving off final punctuation is normal when all sentences remain.
    // If sentences are also missing, flag a wider range of shortened output.
    const threshold = outputSentences < s.sentences ? 0.90 : 0.70;
    return ratio < threshold ? "possibly_incomplete" : null;
  }

  // Natural merging is acceptable at a normal length.
  if (problem && ratio < 0.88) return "possibly_incomplete";
  return null;
}

function isCommonEnglishTitle(source: string): boolean {
  const words = source.trim().split(/\s+/);
  if (words.length < 2 || words.length > 4) return false;
  const capitalized = /^[\p{Lu}][\p{L}]*$/u;
  if (!words.every((w) => capitalized.test(w) || NAME_CONNECTORS.has(w.toLowerCase()))) return false;
  return words.some((w) => !NAME_CONNECTORS.has(w.toLowerCase()) && COMMON_ENGLISH_TITLE_WORDS.has(w.toLowerCase()));
}

export function judgeAiAnswer(
  sourceText: string,
  answer: { source: string | null; text: string } | undefined,
  targetLang: string
): AiVerdict {
  if (!answer || !answer.text.trim()) return { kind: "fail", reason: "missing" };
  const echo = answer.text.trim() === sourceText.trim();
  const targetBase = normalizeLang(targetLang).split("-")[0];
  if (!echo && hasFormalTaiwanPronoun(answer.text, targetLang)) return { kind: "fail", reason: "zh-tw-pronoun" };
  if (languagesMatch(answer.source, targetLang)) {
    if (echo && targetBase && targetBase !== "en" && isCommonEnglishTitle(sourceText)) return { kind: "fail", reason: "echo" };
    if (!contradictsClaimedLanguage(sourceText, targetLang)) return { kind: "same" };
    // The model named the target language for text clearly written in another one.
    if (echo && !canRemainUnchanged(sourceText, targetLang)) return { kind: "fail", reason: "echo" };
  }
  if (echo) {
    // Store the unchanged value itself, so the cache keeps this allowed exception.
    return canRemainUnchanged(sourceText, targetLang) ? { kind: "translated" } : { kind: "fail", reason: "echo" };
  }
  // Punctuation-only changes do not turn an English source into a translation.
  if (targetBase && targetBase !== "en") {
    const lettersOnly = (v: string) => v.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
    const srcLetters = lettersOnly(sourceText);
    if (srcLetters && srcLetters === lettersOnly(answer.text) && sourceText.trim().split(/\s+/).length >= 3) {
      return { kind: "fail", reason: "echo" };
    }
  }
  if (isTranslationRefusal(answer.text) && !isTranslationRefusal(sourceText)) return { kind: "fail", reason: "refusal" };
  if (answer.text.length > maxTranslatedContentLength(sourceText, targetLang)) return { kind: "fail", reason: "length" };
  if (hasBrandSpacingSlip(sourceText, answer.text)) return { kind: "fail", reason: "brand-spacing" };
  if (hasRtlScriptMix(sourceText, answer.text, targetLang)) return { kind: "fail", reason: "rtl-script-mix" };
  if (isChineseForJapanese(sourceText, answer.text, targetLang)) return { kind: "fail", reason: "japanese" };
  if (!scriptLooksTranslated(sourceText, answer.text, targetLang)) return { kind: "fail", reason: "script" };
  if (targetBase && targetBase !== "en" && isLatinScriptLanguage(targetBase)) {
    const out = translatableRemainder(answer.text);
    if (clearlyEnglish(out) && (clearlyEnglish(sourceText) || isCjkSource(sourceText))) {
      return { kind: "fail", reason: "echo" };
    }
  }
  if (targetBase && targetBase !== "en") {
    const rest = translatableRemainder(sourceText);
    const out = translatableRemainder(answer.text);
    const script = TARGET_SCRIPT[targetBase];
    if (script && scriptCounts(rest).letters > 0 && !script.test(out)) {
      // A short name or identifier may legitimately stay in Latin letters.
      if (/\p{L}{2,}\s+\p{L}{2,}/u.test(rest) || isCjkSource(rest)) return { kind: "fail", reason: "script" };
    }
  }
  const minimum = minTranslatedContentLength(sourceText, targetLang, answer.source);
  if (minimum > 0 && lengthCheckText(answer.text).length < minimum) return { kind: "fail", reason: "too-short" };
  return { kind: "translated" };
}

/** Diagnostic detail without including the member's text or the model's full answer. */
function rtlMismatchDetail(sourceText: string, output: string, targetLang: string): string {
  const base = targetLang.trim().toLowerCase().replace(/_/g, "-").split("-")[0];
  const pattern = base === "he" ? ARABIC_LETTERS : HEBREW_LETTERS;
  const points = [...new Set([...output].filter((c) => pattern.test(c) && !sourceText.includes(c))
    .map((c) => "U+" + (c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")))];
  const general = "The output introduces Hebrew or Arabic letters that are not in the source.";
  return points.length ? general + " Characters: " + points.slice(0, 8).join(", ") + "." : general;
}

export function translationFailureDetail(
  sourceText: string,
  answer: { source: string | null; text: string } | undefined,
  targetLang: string,
  reason: string
): string {
  switch (reason) {
    case "length":
      return "Output has " + (answer?.text.length ?? 0) + " characters; limit is " +
        maxTranslatedContentLength(sourceText, targetLang) + " for source length " + sourceText.length + ".";
    case "too-short": {
      const minimum = minTranslatedContentLength(sourceText, targetLang, answer?.source);
      const length = lengthCheckText(answer?.text ?? "").length;
      if (minimum > 0 && length < minimum) {
        return "Output is too short: " + length + " characters excluding links and code; minimum is " +
          minimum + " for source length " + sourceText.length + ".";
      }
      const problem = translationStructureProblem(sourceText, answer?.text ?? "");
      return "Output is too short or incomplete: " + (problem ?? "part of the source is missing.");
    }
    case "missing": return "The provider response has no translation for this item.";
    case "zh-tw-pronoun": return "The Traditional Chinese (zh-TW) output uses the formal 您; use the friendly 你 instead.";
    case "echo": return "The output is unchanged source text for a different target language.";
    case "brand-spacing": return "The translated text removed the space in Alpha Omega.";
    case "rtl-script-mix": return rtlMismatchDetail(sourceText, answer?.text ?? "", targetLang);
    case "japanese": return "The output for Japanese appears to be Chinese.";
    case "refusal": return "The provider refused to translate this item.";
    case "script": return "The output does not use the expected writing system for " + targetLang + ".";
    default: return "Translation failed.";
  }
}

export function sanitizeTranslationError(err: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === "string" ? err : "Unknown error";
  return raw
    .replace(/https?:\/\/\S+/gi, "[url]")
    .replace(/\b(?:bearer\s+)?(?:sk-|gsk_|AIza)[\w-]+/gi, "[redacted]")
    .replace(/\bBearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/\s+/g, " ")
    .slice(0, 300);
}
