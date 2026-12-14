import { UNICODE_16_LETTER_RANGES, UNICODE_16_NUMBER_RANGES, UNICODE_16_O200K_LOWER_RANGES, UNICODE_16_O200K_UPPER_RANGES, UNICODE_17_TO_16_GUARD_RANGES, UNICODE_17_TO_16_LETTER_EXCLUDE_RANGES, UNICODE_17_TO_16_LETTER_INCLUDE_RANGES, UNICODE_17_TO_16_NUMBER_EXCLUDE_RANGES, UNICODE_17_TO_16_NUMBER_INCLUDE_RANGES, UNICODE_17_TO_16_O200K_LOWER_EXCLUDE_RANGES, UNICODE_17_TO_16_O200K_LOWER_INCLUDE_RANGES, UNICODE_17_TO_16_O200K_UPPER_EXCLUDE_RANGES, UNICODE_17_TO_16_O200K_UPPER_INCLUDE_RANGES } from "./unicode16Data.js";
const nativeVersion = void 0, unicode17Sets = (() => {
  if (nativeVersion !== "17.0") return !1;
  try {
    return new RegExp("[a--b]", "v").test("a");
  } catch {
    return !1;
  }
})(), flags = unicode17Sets ? "gv" : "gu";
function category(native2, stable2, exclude, include) {
  if (nativeVersion === "16.0") return native2;
  if (!unicode17Sets) return stable2;
  const corrected = exclude ? `[[${native2}]--[${exclude}]]` : `[${native2}]`;
  return include ? `[${corrected}${include}]` : corrected;
}
const L = category(String.raw`\p{L}`, UNICODE_16_LETTER_RANGES, UNICODE_17_TO_16_LETTER_EXCLUDE_RANGES, UNICODE_17_TO_16_LETTER_INCLUDE_RANGES), N = category(String.raw`\p{N}`, UNICODE_16_NUMBER_RANGES, UNICODE_17_TO_16_NUMBER_EXCLUDE_RANGES, UNICODE_17_TO_16_NUMBER_INCLUDE_RANGES), UPPER = category(String.raw`\p{Lu}\p{Lt}\p{Lm}\p{Lo}\p{M}`, UNICODE_16_O200K_UPPER_RANGES, UNICODE_17_TO_16_O200K_UPPER_EXCLUDE_RANGES, UNICODE_17_TO_16_O200K_UPPER_INCLUDE_RANGES), LOWER = category(String.raw`\p{Ll}\p{Lm}\p{Lo}\p{M}`, UNICODE_16_O200K_LOWER_RANGES, UNICODE_17_TO_16_O200K_LOWER_EXCLUDE_RANGES, UNICODE_17_TO_16_O200K_LOWER_INCLUDE_RANGES);
var StableUnicodeRegExp = class extends RegExp {
  stableRegex;
  nativeRegex;
  affected;
  constructor(stablePattern, nativePattern, affected2) {
    super(stablePattern, flags), this.stableRegex = new RegExp(stablePattern, flags), this.nativeRegex = new RegExp(nativePattern, "gu"), this.affected = affected2;
  }
  static get [Symbol.species]() {
    return RegExp;
  }
  [Symbol.match](text) {
    const selected = this.affected.test(text) ? this.stableRegex : this.nativeRegex;
    selected.lastIndex = this.lastIndex;
    const result = selected[Symbol.match](text);
    return this.lastIndex = selected.lastIndex, result;
  }
  [Symbol.matchAll](text) {
    const selected = this.affected.test(text) ? this.stableRegex : this.nativeRegex;
    return selected.lastIndex = this.lastIndex, selected[Symbol.matchAll](text);
  }
  exec(text) {
    const selected = this.affected.test(text) ? this.stableRegex : this.nativeRegex;
    selected.lastIndex = this.lastIndex;
    const result = selected.exec(text);
    return this.lastIndex = selected.lastIndex, result;
  }
};
const affected = unicode17Sets ? new RegExp(`[${UNICODE_17_TO_16_GUARD_RANGES}]`) : /\P{ASCII}/u, CONTRACTION_SUFFIX_PATTERN = String.raw`'(?:[sSſ]|[dD]|[mM]|[tT]|[lL][lL]|[vV][eE]|[rR][eE])`, OPTIONAL_CONTRACTION_SUFFIX = String.raw`(?:${CONTRACTION_SUFFIX_PATTERN})?`;
function patterns(letter, number, upper, lower) {
  return [
    String.raw`'s|'t|'re|'ve|'m|'ll|'d| ?[${letter}]+| ?[${number}]+| ?[^\p{White_Space}${letter}${number}]+|\p{White_Space}+(?!\P{White_Space})|\p{White_Space}+`,
    String.raw`${CONTRACTION_SUFFIX_PATTERN}|[^\r\n${letter}${number}]?[${letter}]+|[${number}]{1,3}| ?[^\p{White_Space}${letter}${number}]+[\r\n]*|\p{White_Space}+$|\p{White_Space}*[\r\n]|\p{White_Space}+(?!\P{White_Space})|\p{White_Space}`,
    String.raw`[^\r\n${letter}${number}]?[${upper}]*[${lower}]+${OPTIONAL_CONTRACTION_SUFFIX}|[^\r\n${letter}${number}]?[${upper}]+[${lower}]*${OPTIONAL_CONTRACTION_SUFFIX}|[${number}]{1,3}| ?[^\p{White_Space}${letter}${number}]+[\r\n\/]*|\p{White_Space}*[\r\n]+|\p{White_Space}+(?!\P{White_Space})|\p{White_Space}+`
  ];
}
const native = patterns(String.raw`\p{L}`, String.raw`\p{N}`, String.raw`\p{Lu}\p{Lt}\p{Lm}\p{Lo}\p{M}`, String.raw`\p{Ll}\p{Lm}\p{Lo}\p{M}`), stable = patterns(L, N, UPPER, LOWER), makeRegex = (index) => nativeVersion === "16.0" ? new RegExp(native[index], "gu") : new StableUnicodeRegExp(stable[index], native[index], affected), R50K_TOKEN_SPLIT_REGEX = makeRegex(0), CL100K_TOKEN_SPLIT_REGEX = makeRegex(1), O200K_TOKEN_SPLIT_REGEX = makeRegex(2);
export { CL100K_TOKEN_SPLIT_REGEX, O200K_TOKEN_SPLIT_REGEX, R50K_TOKEN_SPLIT_REGEX };
