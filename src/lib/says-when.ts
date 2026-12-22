/**
 * Does a sentence say WHEN, in any words? "The week after next", "over the holidays", "u
 * subotu". It decides nothing about which date is meant: it only tells a plan somebody dated
 * from one nobody did, so it is generous, and its misses are the costly side.
 */
const NUMBER = String.raw`(?:an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|couple(?:\s+of)?|few|\d+)`;
const UNIT = String.raw`(?:days?|nights?|weeks?|wks?|fortnights?|months?|weekends?)`;
const TIME = String.raw`(?:morning|afternoon|evening|night|day|week|wk|weekend|month|winter|spring|summer|autumn|fall|season|year)`;
const ORDINAL = String.raw`(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|(?:thir|four|fif|six|seven|eigh|nine)teenth|twentieth|thirtieth|(?:twenty|thirty)[\s-](?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth))`;

const ENGLISH = new RegExp(
  [
    String.raw`\b(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:days?)?\b`,
    String.raw`\b(?:january|february|april|june|july|august|september|october|november|december|jan|feb|apr|jun|jul|aug|sept?|oct|nov|dec)\b`,
    String.raw`\b(?:march|mar|may)\.?\s+\d|\d(?:st|nd|rd|th)?\s+(?:of\s+)?(?:march|mar|may)\b|\b(?:in|this|next|early|mid|late|of)[\s-]+(?:march|may)\b`,
    String.raw`\b\d{1,2}(?:st|nd|rd|th)\b|\bthe\s+\d{1,2}\b|\b\d{1,4}[/.-]\d{1,2}(?:[/.-]\d{1,4})?\b`,
    String.raw`\b(?:the|on|from|until|till|to|by)\s+${ORDINAL}\b(?!\s+(?:time|day\s+back|thing|run|ski|trip|lift|set))`,
    String.raw`\b(?:today|tonight|tomorrow|tmrw|tmr|week-?ends?|mid-?week)\b`,
    String.raw`\b(?:this|next|coming|following|same|(?:rest|end|start|beginning|middle)\s+of\s+(?:the|this|next))\s+${TIME}\b`,
    String.raw`\b${TIME}\s+(?:after\s+next|after\s+(?:my|the|our)|before\s+(?:my|the|our)|from\s+(?:now|today|tomorrow))\b`,
    String.raw`\b(?:in|within|for\s+the\s+next)\s+(?:about\s+|around\s+)?(?:the\s+)?(?:a\s+)?${NUMBER}\s+(?:more\s+)?${UNIT}\b`,
    String.raw`\b(?:a\s+)?${NUMBER}\s+${UNIT}\s+(?:from\s+(?:now|today)|time|out|away)\b`,
    String.raw`\b(?:over|during|for|at|on|after|before)\s+(?:the\s+)?(?:holidays|holiday\s+(?:week|weekend)|break)\b`,
    String.raw`\b(?:winter|spring|summer|autumn|fall|school|mid-?term|half[\s-]?term|christmas|reading)\s+(?:break|holidays?|vacation|week)\b|\bhalf[\s-]?term\b`,
    String.raw`\b(?:christmas|xmas|new\s+year|nye|easter|thanksgiving|boxing\s+day|hanukk?ah|chanukah|diwali|eid|passover|halloween|juneteenth|good\s+friday|mlk|martin\s+luther\s+king|(?:presidents?|valentine|labou?r|memorial|veterans|columbus|independence|canada|australia|st\.?\s+patrick|mother|father|bank)['’]?s?['’]?\s+(?:holiday|day)|fourth\s+of\s+july)\b`,
  ].join("|"),
  "i"
);

// Relative words other languages say a date with.
const ELSEWHERE_WORDS =
  "heute morgen ubermorgen wochenende woche demain aujourd week-end semaine manana hoy semana domani oggi settimana amanha hoje sutra danas prekosutra vikend nedelje nedjelje tjedan imorgon idag helgen vecka jutro dzisiaj tydzien zitra dnes tyden vandaag завтра сегодня выходные неделе недели утре dnes huomenna yarin bugun hafta 明日 今日 今週 来週 週末 明天 今天 下周 周末 내일 오늘 주말 다음주".split(" ");
const LOCALES = ["es", "fr", "de", "it", "pt", "nl", "sr-Latn", "sr", "hr", "sl", "pl", "cs", "sk", "sv", "nb", "da", "fi", "hu", "ro", "tr", "ru", "uk", "bg", "el", "ja", "ko", "zh", "vi", "id"];
// Names that are English words too: they date nothing on their own.
const ENGLISH_TOO = new Set(["mars", "mart", "mai", "set", "sat", "mar", "may", "marts", "sept", "juli", "juni", "martie"]);

const plain = (text: string) => text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/ß/g, "ss").replace(/ı/g, "i").replace(/ł/g, "l");
let abroad: RegExp | null = null;

/** The day and month names of other languages, by the stem their endings hang on. */
function otherNames(): RegExp {
  if (abroad) return abroad;
  const names = new Set(ELSEWHERE_WORDS.map(plain));
  for (const locale of LOCALES) {
    const format = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" });
    for (let i = 0; i < 12; i++) {
      names.add(plain(format({ month: "long" }).format(Date.UTC(2024, i, 15))));
      if (i < 7) names.add(plain(format({ weekday: "long" }).format(Date.UTC(2024, 0, 1 + i))));
    }
  }
  const latin: string[] = [];
  const other: string[] = [];
  for (const name of names) {
    if (/\d/.test(name) || ENGLISH_TOO.has(name)) continue;
    if (/^[a-z -]+$/.test(name)) latin.push(name.length > 5 ? `${name.slice(0, -1)}\\p{L}{0,3}` : name.length > 3 ? name : "");
    else other.push(/[぀-ヿ一-鿿가-힯]/.test(name) || name.length < 5 ? name : name.slice(0, -1));
  }
  abroad = new RegExp(`(?<!\\p{L})(?:${latin.filter(Boolean).join("|")})(?!\\p{L})|${other.join("|")}`, "u");
  return abroad;
}

export function saysWhen(text: string | null | undefined): boolean {
  const said = String(text ?? "");
  return ENGLISH.test(said) || otherNames().test(plain(said));
}
