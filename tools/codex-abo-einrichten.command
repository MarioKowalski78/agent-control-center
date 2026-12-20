#!/bin/zsh
set -u
unset OPENAI_API_KEY CODEX_API_KEY OPENAI_BASE_URL
cli="/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"
print "Melde Codex mit deinem ChatGPT-Abo an. Bestätige die Anmeldung im Browser."
if [[ ! -x "$cli" ]]; then
  print "Codex CLI wurde am vorgesehenen Ort nicht gefunden."
else
  "$cli" login
  result=$?
  if (( result == 0 )); then
    "$cli" login status
  else
    print "Die Anmeldung wurde nicht abgeschlossen."
  fi
fi
read "?Zum Schließen Enter drücken. "
