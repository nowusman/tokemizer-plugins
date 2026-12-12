export default {
  "id": "bracketed-log-v4",
  "max_input_bytes": 8192,
  "min_saving_percent": 20,
  "timestamp": "\\[[0-9]{2}:[0-9]{2}:[0-9]{2}(?:[.,][0-9]+)?(?:Z|[+-][0-9]{2}:?[0-9]{2})?\\]",
  "severity": "TRACE|DEBUG|INFO|WARN(?:ING)?|ERROR|FATAL|CRITICAL",
  "possible_pii": "@|address|name|customer|client|user|operator|reported|assigned|contact|employee|passport|national|ssn|social|password|passwd|\\bpwd\\b|api[ _-]?key|(?:access|refresh)[ _-]?token|authorization|sk-|gh[pousr]_|github_pat_|AIza|xox[baprs]-|\\\\u00[0-7][0-9a-f]|[0-9](?:[ ().+\\r\\n-]*[0-9]){6}",
  "unsupported": "[^\\x20-\\x7e\\r\\n]|\\||<protect|<<tzm:ccr:|\\[\\[|~~~|\\{\"tokemizer_columns\":"
};
