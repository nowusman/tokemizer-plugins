// Keep the deterministic, context-independent subset of the optimizer's lexical rules.
const phrases = {
    "due to the fact that": "because",
    "in spite of the fact that": "although",
    "despite the fact that": "although",
    "at the present time": "now",
    "on an hourly basis": "hourly",
    "on a daily basis": "daily",
    "on a weekly basis": "weekly",
    "on a monthly basis": "monthly",
    "on a quarterly basis": "quarterly",
    "on an annual basis": "annually",
    "on a yearly basis": "yearly",
    "on a regular basis": "regularly",
    "with regard to": "regarding",
    "each and every": "every",
    "all of the": "all the",
    "with the exception of": "except",
    "take into consideration": "consider",
    "took into consideration": "considered",
    "carried out an investigation into": "investigated",
    "conducted an investigation into": "investigated",
    "carried out an analysis of": "analyzed",
    "conducted an analysis of": "analyzed",
    "carried out a review of": "reviewed",
    "conducted a review of": "reviewed",
    "carried out an inspection of": "inspected",
    "conducted an inspection of": "inspected",
    "carried out an assessment of": "assessed",
    "conducted an assessment of": "assessed",
    "came to the conclusion that": "concluded that",
    "reached the conclusion that": "concluded that",
    "made a decision to": "decided to",
    "made the decision to": "decided to",
    "reached a decision to": "decided to",
    "gave consideration to": "considered",
    "gave an explanation of": "explained",
    "provided an explanation of": "explained",
    "is in possession of": "possesses",
    "was in possession of": "possessed",
    "as a consequence of": "because of",
    "as a result of": "because of",
    "in the absence of": "without",
    "make sure that you": "ensure you",
    "make sure that": "ensure that",
    "you are required to": "you must",
    "you are not allowed to": "you must not",
    "you are not permitted to": "you must not",
};
// Treat referenced wording as source data, including unquoted examples and counting tasks.
export const literalProse = [
    /\b(?:quote|transcribe|word[ -]for[ -]word|phrases?|wording|spelling|sign[ -]?off|dear \w+|as (?:given|written|provided|shown))\b/,
    /\b(?:the|this|these|those|following|below) (?:words?|sentences?|text|message(?! finds you well)|email|note|closing|passage|expression)\b/,
    /\b(?:meaning of|difference between|differs? from|quoted|quotation|politeness|(?:sounds?|is) polite)\b/,
    /\b(?:his|her|their|my) (?:reply|response|message)\b/,
    /\b(?:(?:next|last|first|previous) (?:\d+ )?lines?|line \d+|(?:reply|respond|end|start|begin)s? (?:only )?with|ending (?:in|with)|followed by)\b/,
    /\b(?:how many|count|number of|retain|keep) (?:all |each |every |the )?(?:sentences?|words?|occurrences?|instances?|times|lines?)\b/,
    /\b(?:(?:occurrences?|instances?) of|repeated (?:words?|sentences?|lines?)|(?:include|copy|print|write|return|output|append) the following)\b/,
    /\b(?:following|below|reads?|says?) *[:.]\s/,
    /^ *(?:#{1,6} +)?(?:user|assistant|tool|function|examples?(?: \d+)?|input|output|transcript|content|text|body|message|prompt):/,
];
const wordy = new RegExp("(?<![\\p{L}\\p{N}_-])(?:" + Object.keys(phrases).join("|") + ")(?![\\p{L}\\p{N}_-])", "giu");
function shortenPhrases(line) {
    // Keep expressions under discussion intact without disabling other instructions.
    if (/\b(?:compare|differ|versus|vs|means?|meant by)\b/i.test(line))
        return line;
    return line.replace(wordy, original => {
        const lower = original.toLowerCase();
        if (lower.slice(1) !== original.slice(1))
            return original;
        const short = phrases[lower];
        return original === lower ? short : short[0].toUpperCase() + short.slice(1);
    });
}
const greeting = /^(?:(?:(?:hi|hello|hey)(?: there| team| all)?|good (?:morning|afternoon|evening))[!.,]+[ \r\n]+)?(?:I hope (?:(?:you are|you['’]re) (?:doing )?well(?: today)?|this message finds you well)[.!]+[ \r\n]+)?/i;
const thanks = /(?<=[.!?])(?: +|\r?\n)(?:(?:many )?thanks|thank you)(?: (?:so|very) much)?(?: in advance)?(?: for (?:your|the|any) help)?(?:[,.!]+ ?I (?:really )?appreciate it)?[.!]* *(?=\r?\n?$)/i;
// Match a request only at a sentence boundary. Leave qualifiers and negation in the action.
const action = "(?:(?:carefully|thoroughly|always|never|only|briefly|just|also|do not|don['’]t) )*" +
    "(?:explain|summari[sz]e|list|describe|analy[sz]e|show|write|create|compare|provide|give|review|fix|implement|" +
    "return|output|find|calculate|generate|help|keep|remove|check|draft|make|ensure|add|use|optimi[sz]e|include|" +
    "verify|report|tell me|take a look at|let me know|reply|answer|identify|outline|clarify|extract|suggest|" +
    "recommend|rewrite|evaluate|investigate|debug|refactor|share|send|delete|restart|disclose|reveal|follow|respond)\\b";
const direct = new RegExp("^" + action, "i");
const lead = "(?:^ *(?:(?:[-*+]|\\d+[.)]|[Ss]ystem:|[Dd]eveloper:) +)?|(?<=[.!?]) +)";
const request = new RegExp("(" + lead + "(?:also,? )?)" +
    "(?:(?:please|kindly),? +|(?:I was wondering if you could|(?:could|would|can) you) (?=please|kindly)|would you be so kind as to |" +
    "I(?: would like|['’]d like| want) you to |I would (?:really )?appreciate it if you could |" +
    "I would be (?:very )?grateful if you could |I(?: am|['’]m) writing to ask you to |your task is to |" +
    "what I would (?:really )?like you to do is (?:to )?)+" +
    "(?=" + action + ")([a-z])", "gim");
// Only shorten these at the start of an instruction. An event can also be a real occasion.
const opening = (pattern) => new RegExp("(" + lead + ")" + pattern, "gm");
const openings = [
    [opening("In order to "), "To "],
    [opening("At this point in time, "), "Now, "],
    [opening("In the event that (?=[^,.!?\\r\\n]+, (?:you |we |they |it )?(?:must|should|shall|will|never|do not)\\b)"), "If "],
    [opening("(?:Give me|Provide(?: me with)?) a detailed explanation of (?=why |how |what |when |whether )"), "Explain in detail "],
    [opening("(?:Give me|Provide(?: me with)?) a brief summary of "), "Briefly summarize "],
    [opening("(?:Give me|Provide(?: me with)?) a list of "), "List "],
    [opening("Provide me with "), "Provide "],
];
// Count only complete, adjacent, byte-identical sentences within the same line.
function foldSentences(line) {
    const sentences = line.split(/(?<=[.!?。！？؟۔])(?<!\b(?:[A-Z]\.[A-Z]|Dr|Mr|Mrs|Ms|Prof|vs|etc)\.) (?=\p{L})/u);
    if (sentences.length < 2)
        return line;
    const output = [];
    for (let i = 0; i < sentences.length;) {
        const sentence = sentences[i];
        let end = i + 1;
        while (sentences[end] === sentence)
            end++;
        const count = end - i;
        if ((count - 1) * sentence.length >= 16)
            output.push(sentence + " [count: " + count + "]");
        else
            for (let j = i; j < end; j++)
                output.push(sentence);
        i = end;
    }
    return output.join(" ");
}
export function compactProse(text, targets, blockLayout) {
    // Examples, conversations, quoted material and executable syntax need the server's span classifier.
    if (/["“”‘«»<>{}\[\]=\\\/\t]|(?<!\p{L})['’]|['’](?!\p{L})|^ {4}/mu.test(text))
        return text;
    if (/\b(?:wrote|said|excerpt|saying(?: only)?|stdout|this prompt|summari[sz]e|rewrite|print|say|output|return)\s*:/i.test(text))
        return text;
    // Fold exact copies before rewriting. Never remove a line from a counted block.
    const folded = (blockLayout ?? text).replace(/[^\r\n]+/g, foldSentences);
    const body = blockLayout ? folded : folded.replace(greeting, "");
    const asked = body.replace(request, (_, lead, initial) => lead + (/also,? $/i.test(lead) ? initial : initial.toUpperCase()));
    let result = asked;
    if (!blockLayout)
        result = asked !== body || direct.test(body) ? asked.replace(thanks, "") : folded;
    for (const [pattern, replacement] of openings)
        result = result.replace(pattern, "$1" + replacement);
    result = result.replace(/[^\r\n]+/g, shortenPhrases);
    // A customer spelling can itself be a courtesy or a wordy phrase. Only exact folds may remove copies.
    for (const target of targets) {
        if (folded.includes(target) && result.split(target).length < folded.split(target).length)
            return folded;
    }
    return result;
}
