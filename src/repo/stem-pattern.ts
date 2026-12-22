// A REGEX THAT COMPILES ONLY WHEN ITS TEXT COULD MATCH. The word readers hold over a hundred long
// patterns; compiling them all costs a quarter of a second the first time, for a text that has none
// of their words in it. So each pattern first looks for its stems: groups of words, from each of which
// any match must contain at least one. They are read off the pattern's own source, never listed by hand, so the
// check cannot fall behind the pattern and cannot cause a miss.
//
// PURE. Case-sensitive patterns over text already in lower case.

export interface StemPattern {
  exec(text: string): RegExpExecArray | null;
  test(text: string): boolean;
}

let checking = true;

/** Whether a check by hand in front of a costly pattern may answer "no" yet. */
export const mayRuleOut = (passes: boolean): boolean => checking && !passes;

/** For the test that compares both routes: run with every pattern always tried. */
export function withoutStemCheck<T>(run: () => T): T {
  checking = false;
  try {
    return run();
  } finally {
    checking = true;
  }
}

const shortest = (group: readonly string[]): number => {
  let least = group[0].length;
  for (const stem of group) if (stem.length < least) least = stem.length;
  return least;
};

export function stemPattern(source: string): StemPattern {
  let stems: Stems | undefined;
  let compiled: RegExp | null = null;
  const exec = (text: string): RegExpExecArray | null => {
    stems ??= stemsOf(source);
    if (checking && !stems.every((group) => group.some((stem) => text.includes(stem)))) return null;
    compiled ??= new RegExp(source);
    return compiled.exec(text);
  };
  return { exec, test: (text) => exec(text) != null };
}

/** One word at least of every group is in the text. */
type Stems = readonly (readonly string[])[];

/** Long groups already read: the readers build their patterns from the same few pieces. */
const GROUPS = new Map<string, { text: string; stems: Stems }[]>();

/** What any match of `source` holds: a word of each group. Empty when it promises nothing. */
export function stemsOf(source: string): Stems {
  let at = 0;

  /** Reads a quantifier; true when what it follows may be absent. */
  const mayBeAbsent = (): boolean => {
    const c = source[at];
    let absent = false;
    if (c === "?" || c === "*") absent = true;
    else if (c === "{") {
      const count = /^\{(\d+)(?:,\d*)?\}/.exec(source.slice(at, at + 12));
      if (!count) return false;
      absent = Number(count[1]) === 0;
      at += count[0].length - 1;
    } else if (c !== "+") return false;
    at++;
    if (source[at] === "?") at++;
    return absent;
  };

  const either = (): Stems => {
    const branches: Stems[] = [sequence()];
    while (source[at] === "|") {
      at++;
      branches.push(sequence());
    }
    if (branches.length === 1) return branches[0];
    // Each branch answers with the one group it is most told by; one with none leaves nothing sure.
    if (branches.some((branch) => !branch.length)) return [];
    const best = (branch: Stems) =>
      branch.length === 1 ? branch[0] : branch.reduce((a, b) => (shortest(b) > shortest(a) ? b : a));
    return [branches.flatMap(best)];
  };

  const sequence = (): Stems => {
    const needed: (readonly string[])[] = [];
    let run = "";
    const endRun = (): void => {
      if (run.trim()) needed.push([run]);
      run = "";
    };
    while (at < source.length && source[at] !== "|" && source[at] !== ")") {
      const c = source[at];
      if (c === "(") {
        endRun();
        const opens = source.startsWith("(?:", at)
          ? "(?:"
          : (/^\((?:\?(?:=|!|<=|<!|<\w+>))?/.exec(source.slice(at, at + 32))?.[0] ?? "(");
        const from = at;
        const key = source.slice(at, at + 32);
        const seen = GROUPS.get(key)?.find((group) => source.startsWith(group.text, from));
        let inside: Stems;
        if (seen) {
          inside = seen.stems;
          at += seen.text.length;
        } else {
          at += opens.length;
          inside = either();
          at++;
          if (at - from > 80)
            GROUPS.set(key, [...(GROUPS.get(key) ?? []), { text: source.slice(from, at), stems: inside }]);
        }
        const looksOnly = /^\(\?<?[=!]/.test(opens);
        if (!mayBeAbsent() && !looksOnly) needed.push(...inside);
      } else if (c === "[") {
        endRun();
        at++;
        while (source[at] !== "]") at += source[at] === "\\" ? 2 : 1;
        at++;
        mayBeAbsent();
      } else if (c === "." || c === "^" || c === "$" || (c === "\\" && /\w/.test(source[at + 1] ?? ""))) {
        endRun();
        const escaped = /^\\(?:u[0-9a-f]{4}|p\{\w+\}|\w)/i.exec(source.slice(at, at + 32));
        at += escaped ? escaped[0].length : 1;
        mayBeAbsent();
      } else {
        const letter = c === "\\" ? source[++at] : c;
        at++;
        const before = at;
        const absent = mayBeAbsent();
        if (!absent) run += letter;
        if (absent || at !== before) endRun();
      }
    }
    endRun();
    return needed;
  };

  return either();
}
