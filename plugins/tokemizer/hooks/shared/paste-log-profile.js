export default {
  "id": "paste-v11",
  "default_max_chars": 32768,
  "hard_max_chars": 65536,
  "min_saving_percent": 20,
  "timestamp": "\\[[0-9]{2}:[0-9]{2}:[0-9]{2}(?:[.,][0-9]+)?(?:Z|[+-][0-9]{2}:?[0-9]{2})?\\]",
  "iso_timestamp": "[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}:[0-9]{2}(?:[.,][0-9]{1,6})?(?:Z|[+-][0-9]{2}:[0-9]{2})?",
  "log_date": "^(?:  )?\\[?[0-9]{4}-[0-9]{2}-[0-9]{2}(?=[T ][0-9]{2}:[0-9]{2}:[0-9]{2})",
  "severity": "TRACE|DEBUG|INFO|WARN(?:ING)?|ERROR|FATAL|CRITICAL",
  "plain_severity": "(?:PASS|FAIL|TRACE|DEBUG|INFO|WARN(?:ING)?|ERROR|FATAL|CRITICAL)[: ]|\\[(?:PASS|FAIL|TRACE|DEBUG|INFO|WARN(?:ING)?|ERROR|FATAL|CRITICAL)\\][: ]|(?:npm|pnpm|yarn) (?:info|notice|verbose|warn|err(?:or)?)[ !:]",
  "log_heading": "Running tests[.:]?",
  "literal_task": "\\b(?:translate|transliterate|spell|verbatim|unaltered|unmodified|unchanged|as[- ]is|byte[- ]for[- ]byte|exact(?:ly)?|literal(?:ly)?|reproduce|reprint|preserve|raw (?:text|log|output)|line numbers?|whitespace|indentation|(?:how many|count|number of) (?:the )?(?:words|characters|bytes))\\b",
  "literal_instruction": "\\b(?:(?:do not|don['’]t|never) (?:change|edit|modify|compress|abbreviate|rewrite|rephrase|dedup(?:e|licate)?|fold|collapse|merge)|(?:keep|preserve|retain|match) (?:the )?(?:original )?(?:spelling|punctuation|numbering)|(?:keep|retain|(?:do not|don['’]t|never) remove) (?:all |each |every |the |any )?(?:duplicates?|repetitions?|repeated lines?|lines?|rows?|entr(?:y|ies)|occurrences?|original text))\\b",
  "literal_log": "\\b(?:verbatim|unaltered|unmodified|byte[\\s-]+for[\\s-]+byte|(?:exact|literal)\\s+(?:copy|logs?|lines?|records?|text|output|stdout|transcript)|(?:copy|quote|reproduce)\\s+(?:(?:all|the|original|raw|each)\\s+){0,3}(?:logs?|lines?|records?|text|output|stdout|transcript)|(?:calculate|compute|compare|verify)\\b[^\\r\\n]{0,48}\\b(?:checksum|hash))\\b",
  "stack_frame": "^[ \\t]+(?:at \\S|File \"[^\"\\r\\n]+\", line [0-9]+)|^(?:Caused by: |Traceback \\(most recent call last\\):|[\\w.]+(?:Exception|Error): )"
};
