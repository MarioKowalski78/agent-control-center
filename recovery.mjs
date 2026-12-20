export function recoveryOffer(kind) {
  return ["configuration", "connection", "error"].includes(kind);
}

export function recoveryPrompt(recovery) {
  return `Du reparierst ausschließlich den belegten technischen Fehler eines unterbrochenen Vorgangs.
Fehlerart: ${recovery.kind}
Fehlerbeschreibung: ${recovery.message}
Laufprotokoll: ${recovery.traceFile || "nicht vorhanden"}
Unterbrochene Phase: ${recovery.stage}
Prüfe zuerst Protokoll und aktuellen Quellstand. Behebe die Ursache mit einer möglichst kleinen Änderung und führe gezielte Tests aus. Bei Konfigurationsfehlern prüfe den Agent-Control-Center-Quellcode. Ändere keine Zugangsdaten, Rechte, Abrechnung oder fremden Dienste. Keine externen Veröffentlichungen. Wenn eine Entscheidung oder Anmeldung nötig ist, beginne mit BLOCKIERT und nenne die nötige Handlung. Beginne nur nach erfolgreicher Prüfung mit REPARIERT und nenne Änderung und Testergebnis. Setze den ursprünglichen Auftrag noch nicht selbst fort.`;
}
