// Translates Buzzora country, region, US state, and "Worldwide" tags into the
// reader's language. Country/region names come from the runtime's Intl.DisplayNames
// (zero AI calls, instant, supports every language including AI-added ones).
// "Worldwide" and US states use a small reviewed list (with Taiwan wording for zh-TW).

const WORLDWIDE_BY_LANG: Record<string, string> = {
  en: "Worldwide",
  "zh-CN": "全球",
  "zh-TW": "全球",
  ja: "全世界",
  ko: "전 세계",
  fr: "Monde entier",
  es: "Todo el mundo",
  nl: "Wereldwijd",
  pt: "Mundo inteiro",
  de: "Weltweit",
  it: "Tutto il mondo",
  fi: "Koko maailma",
  nb: "Hele verden",
  no: "Hele verden",
  sv: "Hela världen",
  da: "Hele verden",
  pl: "Cały świat",
  el: "Παγκοσμίως",
  ar: "حول العالم",
  he: "ברחבי העולם",
};

/** Short names for Hong Kong and Macao, in place of Intl's long "SAR" names. */
const SHORT_REGION_NAMES: Record<string, { HK: string; MO: string }> = {
  en: { HK: "Hong Kong", MO: "Macao" },
  "zh-CN": { HK: "香港", MO: "澳门" },
  "zh-TW": { HK: "香港", MO: "澳門" },
  ja: { HK: "香港", MO: "マカオ" },
  ko: { HK: "홍콩", MO: "마카오" },
  fr: { HK: "Hong Kong", MO: "Macao" },
  es: { HK: "Hong Kong", MO: "Macao" },
  nl: { HK: "Hongkong", MO: "Macau" },
  pt: { HK: "Hong Kong", MO: "Macau" },
  de: { HK: "Hongkong", MO: "Macau" },
  it: { HK: "Hong Kong", MO: "Macao" },
  fi: { HK: "Hongkong", MO: "Macao" },
  nb: { HK: "Hongkong", MO: "Macao" },
  no: { HK: "Hongkong", MO: "Macao" },
  sv: { HK: "Hongkong", MO: "Macao" },
  da: { HK: "Hongkong", MO: "Macao" },
  pl: { HK: "Hongkong", MO: "Makau" },
  el: { HK: "Χονγκ Κονγκ", MO: "Μακάο" },
  ar: { HK: "هونغ كونغ", MO: "ماكاو" },
  he: { HK: "הונג קונג", MO: "מקאו" },
};

function shortRegionName(code: string, lang: string, baseLang: string): string | null {
  if (code !== "HK" && code !== "MO") return null;
  const entry = SHORT_REGION_NAMES[lang] ?? SHORT_REGION_NAMES[baseLang];
  return entry ? entry[code] : null;
}

const WORLDWIDE_ALIASES = new Set(["worldwide", "world", "global", "international"]);

/** Reviewed US state names (+ DC): en, zh-CN, and zh-TW (Taiwan standard wording). */
export const US_STATE_NAMES: Record<string, { en: string; "zh-CN": string; "zh-TW": string }> = {
  alabama: { en: "Alabama", "zh-CN": "亚拉巴马州", "zh-TW": "阿拉巴馬州" },
  alaska: { en: "Alaska", "zh-CN": "阿拉斯加州", "zh-TW": "阿拉斯加州" },
  arizona: { en: "Arizona", "zh-CN": "亚利桑那州", "zh-TW": "亞利桑那州" },
  arkansas: { en: "Arkansas", "zh-CN": "阿肯色州", "zh-TW": "阿肯色州" },
  california: { en: "California", "zh-CN": "加利福尼亚州", "zh-TW": "加利福尼亞州" },
  colorado: { en: "Colorado", "zh-CN": "科罗拉多州", "zh-TW": "科羅拉多州" },
  connecticut: { en: "Connecticut", "zh-CN": "康涅狄格州", "zh-TW": "康乃狄克州" },
  delaware: { en: "Delaware", "zh-CN": "特拉华州", "zh-TW": "德拉瓦州" },
  "district of columbia": { en: "District of Columbia", "zh-CN": "哥伦比亚特区", "zh-TW": "哥倫比亞特區" },
  florida: { en: "Florida", "zh-CN": "佛罗里达州", "zh-TW": "佛羅里達州" },
  georgia: { en: "Georgia", "zh-CN": "佐治亚州", "zh-TW": "喬治亞州" },
  hawaii: { en: "Hawaii", "zh-CN": "夏威夷州", "zh-TW": "夏威夷州" },
  idaho: { en: "Idaho", "zh-CN": "爱达荷州", "zh-TW": "愛達荷州" },
  illinois: { en: "Illinois", "zh-CN": "伊利诺伊州", "zh-TW": "伊利諾州" },
  indiana: { en: "Indiana", "zh-CN": "印第安纳州", "zh-TW": "印第安納州" },
  iowa: { en: "Iowa", "zh-CN": "艾奥瓦州", "zh-TW": "愛荷華州" },
  kansas: { en: "Kansas", "zh-CN": "堪萨斯州", "zh-TW": "堪薩斯州" },
  kentucky: { en: "Kentucky", "zh-CN": "肯塔基州", "zh-TW": "肯塔基州" },
  louisiana: { en: "Louisiana", "zh-CN": "路易斯安那州", "zh-TW": "路易斯安那州" },
  maine: { en: "Maine", "zh-CN": "缅因州", "zh-TW": "緬因州" },
  maryland: { en: "Maryland", "zh-CN": "马里兰州", "zh-TW": "馬里蘭州" },
  massachusetts: { en: "Massachusetts", "zh-CN": "马萨诸塞州", "zh-TW": "麻薩諸塞州" },
  michigan: { en: "Michigan", "zh-CN": "密歇根州", "zh-TW": "密西根州" },
  minnesota: { en: "Minnesota", "zh-CN": "明尼苏达州", "zh-TW": "明尼蘇達州" },
  mississippi: { en: "Mississippi", "zh-CN": "密西西比州", "zh-TW": "密西西比州" },
  missouri: { en: "Missouri", "zh-CN": "密苏里州", "zh-TW": "密蘇里州" },
  montana: { en: "Montana", "zh-CN": "蒙大拿州", "zh-TW": "蒙大拿州" },
  nebraska: { en: "Nebraska", "zh-CN": "内布拉斯加州", "zh-TW": "內布拉斯加州" },
  nevada: { en: "Nevada", "zh-CN": "内华达州", "zh-TW": "內華達州" },
  "new hampshire": { en: "New Hampshire", "zh-CN": "新罕布什尔州", "zh-TW": "新罕布夏州" },
  "new jersey": { en: "New Jersey", "zh-CN": "新泽西州", "zh-TW": "紐澤西州" },
  "new mexico": { en: "New Mexico", "zh-CN": "新墨西哥州", "zh-TW": "新墨西哥州" },
  "new york": { en: "New York", "zh-CN": "纽约州", "zh-TW": "紐約州" },
  "north carolina": { en: "North Carolina", "zh-CN": "北卡罗来纳州", "zh-TW": "北卡羅萊納州" },
  "north dakota": { en: "North Dakota", "zh-CN": "北达科他州", "zh-TW": "北達科他州" },
  ohio: { en: "Ohio", "zh-CN": "俄亥俄州", "zh-TW": "俄亥俄州" },
  oklahoma: { en: "Oklahoma", "zh-CN": "俄克拉荷马州", "zh-TW": "奧克拉荷馬州" },
  oregon: { en: "Oregon", "zh-CN": "俄勒冈州", "zh-TW": "奧勒岡州" },
  pennsylvania: { en: "Pennsylvania", "zh-CN": "宾夕法尼亚州", "zh-TW": "賓夕法尼亞州" },
  "rhode island": { en: "Rhode Island", "zh-CN": "罗德岛州", "zh-TW": "羅德島州" },
  "south carolina": { en: "South Carolina", "zh-CN": "南卡罗来纳州", "zh-TW": "南卡羅萊納州" },
  "south dakota": { en: "South Dakota", "zh-CN": "南达科他州", "zh-TW": "南達科他州" },
  tennessee: { en: "Tennessee", "zh-CN": "田纳西州", "zh-TW": "田納西州" },
  texas: { en: "Texas", "zh-CN": "得克萨斯州", "zh-TW": "德克薩斯州" },
  utah: { en: "Utah", "zh-CN": "犹他州", "zh-TW": "猶他州" },
  vermont: { en: "Vermont", "zh-CN": "佛蒙特州", "zh-TW": "佛蒙特州" },
  virginia: { en: "Virginia", "zh-CN": "弗吉尼亚州", "zh-TW": "維吉尼亞州" },
  washington: { en: "Washington", "zh-CN": "华盛顿州", "zh-TW": "華盛頓州" },
  "west virginia": { en: "West Virginia", "zh-CN": "西弗吉尼亚州", "zh-TW": "西維吉尼亞州" },
  wisconsin: { en: "Wisconsin", "zh-CN": "威斯康星州", "zh-TW": "威斯康辛州" },
  wyoming: { en: "Wyoming", "zh-CN": "怀俄明州", "zh-TW": "懷俄明州" },
};

const US_STATE_ALIASES: Record<string, string> = {
  "washington, d.c.": "district of columbia",
  "washington d.c.": "district of columbia",
  "washington dc": "district of columbia",
  "d.c.": "district of columbia",
  dc: "district of columbia",
};

/** Common English aliases to ISO 3166-1 alpha-2 / UN M49 region codes. */
const REGION_ALIASES: Record<string, string> = {
  usa: "US",
  "u.s.": "US",
  "u.s.a.": "US",
  us: "US",
  "united states of america": "US",
  america: "US",
  uk: "GB",
  "u.k.": "GB",
  "great britain": "GB",
  britain: "GB",
  "the netherlands": "NL",
  holland: "NL",
  "south korea": "KR",
  "republic of korea": "KR",
  "north korea": "KP",
  "czech republic": "CZ",
  czechia: "CZ",
  turkey: "TR",
  turkiye: "TR",
  "türkiye": "TR",
  "ivory coast": "CI",
  "cote d'ivoire": "CI",
  "côte d'ivoire": "CI",
  uae: "AE",
  "u.a.e.": "AE",
  russia: "RU",
  "russian federation": "RU",
  vietnam: "VN",
  "viet nam": "VN",
  taiwan: "TW",
  "hong kong": "HK",
  macau: "MO",
  macao: "MO",
  palestine: "PS",
  iran: "IR",
  syria: "SY",
  laos: "LA",
  brunei: "BN",
  bolivia: "BO",
  venezuela: "VE",
  tanzania: "TZ",
  moldova: "MD",
  myanmar: "MM",
  burma: "MM",
  "european union": "EU",
  eu: "EU",
  europe: "150",
};

let englishNameToCode: Map<string, string> | null = null;
const displayNamesCache = new Map<string, Intl.DisplayNames | null>();

function getDisplayNames(lang: string): Intl.DisplayNames | null {
  if (displayNamesCache.has(lang)) return displayNamesCache.get(lang) ?? null;
  let dn: Intl.DisplayNames | null = null;
  try {
    dn = new Intl.DisplayNames([lang], { type: "region" });
  } catch {
    dn = null;
  }
  displayNamesCache.set(lang, dn);
  return dn;
}

function getEnglishNameMap(): Map<string, string> {
  if (englishNameToCode) return englishNameToCode;
  const map = new Map<string, string>();
  const dn = getDisplayNames("en");
  if (dn) {
    const A = 65;
    for (let i = 0; i < 26; i++) {
      for (let j = 0; j < 26; j++) {
        const code = String.fromCharCode(A + i, A + j);
        // Skip unknown/private-use codes.
        if (code === "ZZ" || code === "XA" || code === "XB") continue;
        try {
          const name = dn.of(code);
          if (name && name !== code && !/^unknown region$/i.test(name)) {
            const key = name.toLowerCase();
            // Do not overwrite Georgia (US state) only when explicitly checking states later;
            // here country "Georgia" maps to GE.
            if (!map.has(key)) map.set(key, code);
          }
        } catch {
          // ignore invalid code
        }
      }
    }
  }
  for (const [alias, code] of Object.entries(REGION_ALIASES)) {
    map.set(alias, code);
  }
  englishNameToCode = map;
  return map;
}

/** Resolves an English country/region name or 2-letter code to a CLDR region code, or null. */
export function resolveRegionCode(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (REGION_ALIASES[lower]) return REGION_ALIASES[lower];
  if (/^[A-Z]{2}$/.test(trimmed)) {
    const dn = getDisplayNames("en");
    const name = dn?.of(trimmed);
    if (name && name !== trimmed && !/^unknown region$/i.test(name)) return trimmed;
  }
  return getEnglishNameMap().get(lower) ?? null;
}

/**
 * Translates a Buzzora country, region, US state, or "Worldwide" tag into `lang`.
 * Returns the trimmed original string when no localized name is known.
 */
export function translateCountryTag(raw: string, lang: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const lower = trimmed.toLowerCase();
  const baseLang = lang.toLowerCase().split("-")[0];

  if (WORLDWIDE_ALIASES.has(lower)) {
    if (WORLDWIDE_BY_LANG[lang]) return WORLDWIDE_BY_LANG[lang];
    if (WORLDWIDE_BY_LANG[baseLang]) return WORLDWIDE_BY_LANG[baseLang];
    const dn = getDisplayNames(lang);
    const world = dn?.of("001");
    if (world && world !== "001") return world;
    return "Worldwide";
  }

  // Country/region via Intl.DisplayNames (except bare "Georgia" which is ambiguous;
  // in Buzzora, US states are common, while country Georgia uses Intl.DisplayNames).
  // Check US state aliases and states first when unambiguous; for "georgia" check region if not US-prefixed.
  const stateKey = US_STATE_ALIASES[lower] ?? (lower in US_STATE_NAMES ? lower : null);
  if (stateKey && lower !== "georgia") {
    const entry = US_STATE_NAMES[stateKey];
    if (lang === "zh-CN") return entry["zh-CN"];
    if (lang === "zh-TW") return entry["zh-TW"];
    return entry.en;
  }

  const code = resolveRegionCode(trimmed);
  if (code) {
    const short = shortRegionName(code, lang, baseLang);
    if (short) return short;
    const dn = getDisplayNames(lang);
    const localized = dn?.of(code);
    if (localized && localized !== code) return localized;
  }

  // Handle "US - Texas" or "United States - Texas" or "Texas, US"
  const usSplit = trimmed.match(/^(?:u\.?s\.?(?:a\.?)?|united states)\s*[-–—:,/]\s*(.+)$/i);
  if (usSplit) {
    const sub = usSplit[1].trim().toLowerCase();
    const sk = US_STATE_ALIASES[sub] ?? (sub in US_STATE_NAMES ? sub : null);
    if (sk) {
      const entry = US_STATE_NAMES[sk];
      const usLabel = getDisplayNames(lang)?.of("US") ?? "United States";
      const stateLabel = lang === "zh-CN" ? entry["zh-CN"] : lang === "zh-TW" ? entry["zh-TW"] : entry.en;
      return `${usLabel} · ${stateLabel}`;
    }
  }

  return trimmed;
}
