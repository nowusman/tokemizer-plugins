import { BytePairEncodingCore } from "../tokenizer/BytePairEncodingCore.js";
import { CL100K_TOKEN_SPLIT_REGEX } from "../tokenizer/encodingParams/constants.js";
import ranks from "../tokenizer/ranks.js";
let tokenizer;
export function loadLogTokenizer() {
    const encoding = tokenizer ??= new BytePairEncodingCore({
        bytePairRankDecoder: ranks,
        tokenSplitRegex: CL100K_TOKEN_SPLIT_REGEX,
        mergeCacheSize: 0,
    });
    // The shared reducer accepts ASCII logs and excludes the pipe in every special token.
    return {
        countTokens: (text) => encoding.countNative(text),
        setMergeCacheSize: (size) => encoding.setMergeCacheSize(size),
    };
}
