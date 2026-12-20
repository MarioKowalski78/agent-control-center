const tasks = document.querySelector('#tasks'); const template = document.querySelector('#card');
const pilotChatDrafts = new Map();
const advisorSelections = new Map();
const advisorNames = { chatgpt:'ChatGPT', claude:'Claude', codex:'Codex', 'claude-code':'Claude Code' };
const claudeRecipient = role => role === 'claude' || role === 'claude-code';
const sending = new Set();
const retries = new Map();
const feedback = new Map();
function inform(id, text, error = false) {
  feedback.set(id, { text, error });
  if (tasks.dataset.chat !== id) return;
  const output = tasks.querySelector('.advisor-form output');
  if (output) {
    output.textContent = text;
    output.dataset.error = String(error);
  }
}

function pauseText(state) {
  const failure = state.failure || {};
  const labels = { limit: 'Anbieterlimit', context: 'Kontextgrenze', stopped: 'Manuell gestoppt',
    auth: 'Anmeldung erforderlich', permission: 'Berechtigung fehlt', restart: 'Dienst unterbrochen',
    tests: 'Testnachweis fehlt', review: failure.stalled ? 'Korrekturschleife' : 'Prüfung offen' };
  if (failure.kind === 'budget') return 'Schreibe „weiter“ oder sende einen Auftrag. Fragen starten die Beratung.';
  if (!failure.kind) return 'Manuelle Pause. Zum Weiterarbeiten fortsetzen.';
  const retry = failure.retryAt && new Date(failure.retryAt).toLocaleString('de-DE', { timeZoneName: 'short' });
  const automatic = retry && state.autoRetry && !state.automaticAttempts;
  const next = automatic ? 'Automatische Fortsetzung ab ' + retry
    : retry ? 'Manuell fortsetzen ab ' + retry
    : failure.kind === 'context' ? 'Teilschritt unten im Chat eingeben und „Schritt verkleinern und neu planen“ wählen.'
    : 'Manuell fortsetzen.';
  return [labels[failure.kind] || 'Technischer Fehler', failure.message, failure.suggestion || next].filter(Boolean).join(' · ');
}

function pilotProgress(task) {
  if (task.discussionPending) return (advisorNames[task.discussionPending.advisorRole] || task.discussionPending.model || 'Modell') + ' antwortet · Entwicklungsstand bleibt erhalten';
  const state = task.pilot;
  const messages = (task.discussion || []).filter(entry => entry.role === 'Du' && !entry.pilotApproval && !entry.storageAction);
  const delivery = !messages.length ? '' : state.receivedClarifications >= messages.length
    ? 'Letzte Klarstellung im Modellaufruf enthalten' : 'Letzte Nachricht gespeichert, Übergabe beim nächsten Aufruf';
  return [pilotLabels[roleFor(state)], pilotPhases[state.phase]?.[0], pilotStatuses[state.status],
    (state.metrics?.modelCalls || 0) + ' Modellaufrufe', delivery].filter(Boolean).join(' · ');
}
const newTaskDialog = document.querySelector('#new-task');
function openNewTask() {
  if (!newTaskDialog.open) newTaskDialog.showModal();
}
document.querySelector('#open-new-task').onclick = openNewTask;
document.querySelector('#close-new-task').onclick = () => newTaskDialog.close();
const resetDialog = document.createElement('dialog');
resetDialog.innerHTML = `<form method="dialog" class="reset-dialog"><button class="close" value="cancel" aria-label="Schließen">×</button><h3>Neue Aufgabe</h3><p>Der Projektordner bleibt unverändert.</p><label class="option"><input type="radio" name="resetMode" value="continue" checked><strong>Aktuelles Thema fortsetzen</strong><small>Ergebnis, offener Plan und deine Entscheidungen werden übernommen.</small></label><label class="option"><input type="radio" name="resetMode" value="fresh"><strong>Neue Aufgabe im Projekt beginnen</strong><small>Der Chat ist eigenständig. Frühere Pläne und Entscheidungen bleiben im Projektgedächtnis.</small></label><label>Titel der neuen Aufgabe<input name="title" required></label><label>Details für eine neue Aufgabe<textarea name="description" placeholder="Nur bei „Neue Aufgabe“ nötig"></textarea></label><button value="submit">Aufgabe anlegen</button></form>`;
document.body.append(resetDialog);
const missionScene = document.querySelector('#mission-scene');
const solarSurfaces = import('/solar-surface.js?v=surface-spin-4').catch(() => null);
const solarMotion = import('/solar-motion.js');
const orbitalModule = import('/orbital-engine.js?v=follow-planets-2').catch(() => null);
const pilotActionsSlot = document.querySelector('#pilot-actions-slot');
const controlMoon = document.querySelector('.control-moon');
const moonStop = document.querySelector('#mission-stop');
const stellarSky = document.querySelector('.stellar-sky');
const missionDetails = document.createElement('dialog');
missionDetails.className = 'mission-dialog mission-details';
document.body.append(missionDetails);
const modelFields = {
  chatgpt: ['chatgptModel', 'chatgptEffort'],
  claude: ['claudePlanModel', 'claudePlanEffort'],
  codex: ['codexModel', 'codexEffort', 'deepseekEffort'],
  'claude-code': ['claudeModel', 'claudeEffort']
};
let manualModelLabels = new Map();
function dialogHeading(dialog, title) {
  const head = document.createElement('div');
  head.className = 'mission-dialog-head';
  const heading = document.createElement('h2');
  heading.textContent = title;
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = '×';
  close.setAttribute('aria-label', 'Schließen');
  close.onclick = () => dialog.close();
  head.append(heading, close);
  dialog.replaceChildren(head);
}
function modelTitle(id) {
  if (manualModelLabels.has(id)) return manualModelLabels.get(id);
  const claude = /^claude-([a-z]+)-(\d+)(?:-(\d+))?$/.exec(id);
  if (claude) return claude[1][0].toUpperCase() + claude[1].slice(1) + ' ' + claude.slice(2).filter(Boolean).join('.');
  return String(id || '').replace(/^gpt-([\d.]+)-(.*)$/i, (_, version, name) =>
    'GPT-' + version + ' ' + name[0].toUpperCase() + name.slice(1));
}

async function showPlanetSettings(actor) {
  const host = document.querySelector('#control-model-content');
  host.replaceChildren();
  host.dataset.actor = actor;
  const status = document.createElement('output');
  status.setAttribute('role', 'status');
  status.textContent = 'Einstellungen werden geladen …';
  host.append(status);
  try {
    const { settings, options, releases, paid, catalogAt, manualModels = [] } = await request('/api/models');
    if (!status.isConnected) return;
    manualModelLabels = new Map(manualModels.map(m => [m.key, m.model + ' · ' + m.provider + (m.baseUrl ? ' · ' + new URL(m.baseUrl).host : '')]));
    const form = document.createElement('form');
    const modelKey = modelFields[actor][0];
    const current = draw.selectedTask?.pilot;
    const pinned = current?.status !== 'done' && current?.models?.[actor];
    const assignment = document.createElement('p');
    assignment.className = 'model-assignment';
    function showAssignment() {
      assignment.textContent = [pinned && 'Aktueller Schritt · ' + modelTitle(pinned),
        'Nächster Schritt · ' + modelTitle(settings[modelKey])].filter(Boolean).join('\n');
    }
    showAssignment();
    form.append(assignment);
    if (actor.startsWith('claude') && releases) {
      const note = document.createElement('small');
      note.className = 'catalog-note';
      const selectable = options[modelKey].map(modelTitle);
      const extras = releases.names.filter(name => !selectable.includes(name));
      note.textContent = [
        catalogAt ? 'Claude-Code-Katalog vom ' + new Date(catalogAt).toLocaleDateString('de-DE') : 'Lokaler Katalog nicht verfügbar.',
        releases.status === 'ok' ? 'Veröffentlichungen geprüft am ' + new Date(releases.checkedAt).toLocaleDateString('de-DE') + '.'
          : releases.status === 'pending' ? 'Veröffentlichungen werden geprüft.' : 'Onlineprüfung nicht verfügbar.',
        ...extras.map(name => name + (paid.map(modelTitle).includes(name) ? ' · separate Kosten' : ' · nicht im Abo-Menü'))
      ].join('\n');
      form.append(note);
    }
    const fieldLabels = ['Modell', 'Denkstufe', 'DeepSeek-Ersatz · Denkstufe'];
    for (const [index, key] of modelFields[actor].entries()) {
      if (!options[key]) continue;
      if (key === 'codexModel' || key === 'chatgptModel') {
        const choices = document.createElement('fieldset');
        choices.className = 'model-choices';
        const legend = document.createElement('legend');
        legend.textContent = 'Modell für den nächsten Schritt';
        choices.append(legend);
        for (const value of new Set([...options[key], settings[key]].filter(Boolean))) {
          const label = document.createElement('label');
          const radio = document.createElement('input');
          radio.type = 'radio';
          radio.name = key;
          radio.value = value;
          radio.checked = settings[key] === value;
          radio.onchange = () => { status.textContent = modelTitle(value) + ' ausgewählt. Bitte speichern.'; };
          label.append(radio, modelTitle(value));
          choices.append(label);
        }
        form.append(choices);
        continue;
      }
      const label = document.createElement('label');
      label.textContent = fieldLabels[index];
      const select = document.createElement('select');
      select.name = key;
      const values = [...new Set([settings[key], ...options[key]].filter(Boolean))];
      for (const value of values) select.add(new Option(modelTitle(value), value));
      select.value = settings[key];
      label.append(select);
      form.append(label);
    }
    const provider = actor.startsWith('claude') ? 'claude' : 'codex';
    const accessNote = document.createElement('small');
    accessNote.className = 'catalog-note';
    accessNote.textContent = provider === 'claude'
      ? 'Claude und Claude Code teilen den Claude-Abo-Zugang. Der Katalog allein bestätigt den Modellzugriff nicht.'
      : 'ChatGPT und Codex nutzen hier die Codex-CLI mit deinem ChatGPT-Abo. Der Katalog allein bestätigt den Modellzugriff nicht.';
    form.append(accessNote);
    const check = document.createElement('button');
    check.type = 'button';
    check.textContent = 'Zugang für gewähltes Modell prüfen';
    check.onclick = async () => {
      const model = new FormData(form).get(modelKey);
      check.disabled = true;
      status.textContent = 'Kurzer Modellaufruf ohne Projektkontext läuft …';
      try {
        const result = await request('/api/models/check', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ actor, model })
        });
        status.textContent = result.ok
          ? modelTitle(model) + ' · Modellaufruf erfolgreich.'
          : modelTitle(model) + ' · ' + result.error + (result.kind === 'auth' ? ' Bitte unten anmelden und erneut prüfen.' : '');
      } catch (error) { status.textContent = error.message; }
      finally { check.disabled = false; }
    };
    const login = document.createElement('button');
    login.type = 'button';
    login.textContent = provider === 'claude' ? 'Claude-Abo anmelden' : 'ChatGPT-Abo für Codex anmelden';
    login.onclick = async () => {
      login.disabled = true;
      try {
        await request('/api/models/login', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ provider })
        });
        status.textContent = 'Anmeldung im Terminal geöffnet. Schließe sie dort ab und prüfe anschließend den Modellzugang.';
      } catch (error) { status.textContent = error.message; }
      finally { login.disabled = false; }
    };
    form.append(check, login);
    const save = document.createElement('button');
    save.type = 'submit';
    save.textContent = 'Speichern';
    form.append(save);
    status.before(form);
    const registry = document.createElement('details');
    registry.className = 'manual-registry';
    const summary = document.createElement('summary');
    summary.textContent = 'Modell manuell hinzufügen';
    const addForm = document.createElement('form');
    const providerField = document.createElement('select');
    providerField.name = 'provider';
    for (const [value, label] of [['local-openai', 'Lokal · OpenAI-kompatibel'], ['local-anthropic', 'Lokal · Anthropic-kompatibel'],
      ['openai', 'OpenAI API'], ['anthropic', 'Anthropic API']]) providerField.add(new Option(label, value));
    const idField = document.createElement('input');
    idField.name = 'model'; idField.required = true; idField.placeholder = 'Exakte Modell-ID';
    const urlField = document.createElement('input');
    urlField.name = 'baseUrl'; urlField.required = true;
    const httpLabel = document.createElement('label');
    const httpCheck = document.createElement('input');
    httpCheck.type = 'checkbox';
    httpLabel.append(httpCheck, 'Entferntes HTTP ausdrücklich erlauben (Schlüssel und Daten unverschlüsselt)');
    const authLabel = document.createElement('label');
    const authCheck = document.createElement('input');
    authCheck.type = 'checkbox';
    authLabel.append(authCheck, 'Server verlangt einen Schlüssel, auch bei localhost oder SSH-Tunnel');
    function updateUrl() {
      const local = providerField.value.startsWith('local-');
      urlField.hidden = !local; urlField.required = local;
      httpLabel.hidden = authLabel.hidden = !local;
      urlField.value = providerField.value === 'local-anthropic'
        ? 'http://127.0.0.1:10100/inference/anthropic' : 'http://127.0.0.1:10100/inference/v1';
    }
    providerField.onchange = updateUrl;
    updateUrl();
    const add = document.createElement('button');
    add.type = 'submit'; add.textContent = 'Modell eintragen';
    const keyButton = document.createElement('button');
    keyButton.type = 'button'; keyButton.textContent = 'Cloud-API-Schlüssel einrichten';
    keyButton.onclick = async () => {
      try {
        await request('/api/model-registry/key', { method: 'POST' });
        status.textContent = 'Schlüsselbund-Einrichtung im Terminal geöffnet.';
      } catch (error) { status.textContent = error.message; }
    };
    addForm.append(providerField, idField, urlField, httpLabel, authLabel, add, keyButton);
    registry.append(summary, addForm);
    const servers = new Map(manualModels.filter(m => m.serverKey).map(m => [m.serverKey, new URL(m.baseUrl).origin]));
    for (const [serverKey, origin] of servers) {
      const entry = manualModels.find(m => m.serverKey === serverKey);
      const button = document.createElement('button');
      button.type = 'button'; button.textContent = 'Server-Schlüssel einrichten · ' + origin;
      button.onclick = async () => {
        try {
          await request('/api/model-registry/key', { method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ key: entry.key }) });
          status.textContent = 'Schlüsselbund-Einrichtung im Terminal geöffnet.';
        } catch (error) { status.textContent = error.message; }
      };
      registry.append(button);
    }
    status.before(registry);
    addForm.onsubmit = async event => {
      event.preventDefault();
      add.disabled = true;
      try {
        await request('/api/model-registry', { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...Object.fromEntries(new FormData(addForm)),
            allowHttp: httpCheck.checked, requiresKey: authCheck.checked }) });
        await showPlanetSettings(actor);
      } catch (error) { status.textContent = error.message; }
      finally { add.disabled = false; }
    };
    status.textContent = '';
    form.onsubmit = async event => {
      event.preventDefault();
      save.disabled = true;
      try {
        const updated = Object.fromEntries(new FormData(form));
        const values = Object.fromEntries(Object.entries(updated).filter(([key, value]) => value !== settings[key]));
        if (Object.keys(values).length) {
          const result = await request('/api/models', {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(values)
          });
          Object.assign(settings, result.settings);
          showAssignment();
          if (availablePilot?.[actor]) {
            availablePilot[actor].selection = result.settings[modelFields[actor][0]];
            availablePilot[actor].model = manualModels.find(m => m.key === availablePilot[actor].selection)?.model || availablePilot[actor].selection;
            availablePilot[actor].access = String(availablePilot[actor].selection).startsWith('manual:');
          }
          const task = draw.selectedTask;
          renderPilot(task);
        }
        status.textContent = modelTitle(settings[modelKey]) + ' für den nächsten Arbeitsschritt gespeichert.';
      } catch (error) { status.textContent = error.message; }
      finally { save.disabled = false; }
    };
  } catch (error) { status.textContent = error.message; }
}
const modelRole = document.querySelector('#control-model-role');
const modelSection = document.querySelector('#control-models');
modelSection.addEventListener('toggle', () => {
  if (modelSection.open && !document.querySelector('#control-model-content').hasChildNodes()) void showPlanetSettings(modelRole.value);
});
modelRole.addEventListener('change', () => void showPlanetSettings(modelRole.value));
function showMissionDetails(title, sections) {
  dialogHeading(missionDetails, title);
  for (const [label, text] of sections) {
    if (!text) continue;
    const heading = document.createElement('h3');
    heading.textContent = label;
    const content = document.createElement('pre');
    content.textContent = text;
    missionDetails.append(heading, content);
  }
  missionDetails.showModal();
}
async function request(url, options) { const r = await fetch(url, options); const data = await r.json(); if (!r.ok) throw new Error(data.error || 'Unbekannter Fehler'); return data; }
async function refreshServiceStatus() {
  const status=document.querySelector('#service-status');
  try {
    const health=await request('/api/health');
    status.textContent=`Server läuft · ${health.activeRuns} Agenten${health.activeRuns === 1 ? 'lauf' : 'läufe'} aktiv`;
    status.dataset.state='online';
    status.title=`Prozess-ID ${health.pid} · gestartet ${new Date(health.startedAt).toLocaleString('de-DE')} · ${health.tasks} Aufgaben gespeichert`;
  } catch {
    status.textContent='Server nicht erreichbar · Verbindung wird erneut geprüft …';
    status.dataset.state='offline';
    status.title='Der Server antwortet gerade nicht. Die Seite verbindet sich automatisch erneut.';
  }
}
const restartAgent = document.querySelector('#restart-agent');
restartAgent.onclick = async () => {
  const notice = document.querySelector('#restart-agent-status');
  restartAgent.disabled = true;
  notice.textContent = 'Neustart wird vorbereitet …';
  try {
    const previous = await request('/api/restart', { method: 'POST' });
    notice.textContent = 'Agent startet neu. Die Verbindung wird geprüft …';
    const deadline = Date.now() + 35_000;
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 750));
      const current = await request('/api/health', { signal: AbortSignal.timeout(2000) }).catch(() => null);
      if (current?.ok && current.pid !== previous.pid && current.startedAt !== previous.startedAt) {
        notice.textContent = 'Agent neu gestartet und verbunden.';
        await refreshServiceStatus();
        return;
      }
    }
    notice.textContent = 'Der Neustart konnte nicht bestätigt werden. Prüfe den Serverstatus.';
  } catch (error) {
    notice.textContent = error.message;
  } finally {
    restartAgent.disabled = false;
  }
};
function esc(text='') { const d=document.createElement('div'); d.textContent=text; return d.innerHTML.replaceAll('"','&quot;'); }
function shortTitle(text='') {
  const firstLine = text.split(/\r?\n/,1)[0].trim();
  return firstLine.length > 76 ? firstLine.slice(0,73).trimEnd() + '…' : firstLine;
}
function appendChatBubble(feed, role, text, classes=[]) {
  const message=document.createElement('div'); message.className=['message',...classes].join(' ');
  const label=document.createElement('strong'); label.textContent=`${role} · ${new Date().toLocaleTimeString('de-DE')}`;
  const content=document.createElement('div'); content.textContent=text;
  message.append(label,content); feed.append(message); feed.scrollTop=feed.scrollHeight;
  return content;
}
function renderChoice(form, task) {
  const decision = task.pendingDecision;
  if (!decision) { form.classList.remove('active'); form.innerHTML = ''; return; }
  form.classList.add('active');
  form.innerHTML = `<h4>${esc(decision.question)}</h4><p class="recommendation">Empfehlung des Agents: ${esc(decision.recommendation || 'keine')}</p>${decision.options.map((option, index) => `<label class="option"><input required type="radio" name="optionId" value="${esc(option.id)}" ${index === 0 ? 'checked' : ''}><strong>${esc(option.id)} · ${esc(option.title)}</strong><small>${esc(option.impact)}${option.details ? `<br>${esc(option.details)}` : ''}</small></label>`).join('')}<label class="confirm"><input required type="checkbox" name="confirmed"> Ich bestätige diese Variante.</label><button>Umsetzen</button>`;
  form.onsubmit = async event => {
    event.preventDefault();
    await submitDecision(form, task, Object.fromEntries(new FormData(form)));
  };
}
async function submitDecision(form, task, data) {
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    await request(`/api/tasks/${task.id}/decision`, {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(data)});
    await draw();
  } catch (error) {
    alert(error.message);
    button.disabled = false;
  }
}
function decisionDetails(label, text) {
  const details = document.createElement('details');
  const summary = document.createElement('summary'); summary.textContent = label;
  const content = document.createElement('div'); content.textContent = text;
  details.append(summary, content);
  return details;
}

function reportBrief(text) {
  const brief = text.split(/\r?\n/, 5).find(line => /^KURZ FÜR DICH:[ \t]+/i.test(line));
  const content = brief?.replace(/^KURZ FÜR DICH:[ \t]+/i, '').trim();
  return content && content.length <= 420 ? content : '';
}

function olderReportBrief(entry) {
  const lines = entry.text.trim().split(/\r?\n/);
  if (entry.role === 'System') return lines[0];
  const plain = line => line.replace(/\s*\((?:Prüfkriterien\b|[^)]*`)[^)]*\)\.?$/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\bFortsetzungspunkt\b/g, 'Notiz zum Weitermachen')
    .replace(/`revise`/g, 'Die Neuplanung')
    .replace(/\*\*|`/g, '').trim();
  const findings = lines.flatMap(line => {
    const heading = /^(?:#{1,6}\s+)?(?:\*\*)?Befund(?:\s+\d+)?:\s+(.+)/i.exec(line) ||
      /^\*\*\d+[.)]\s+(.+?)\*\*(?:\s*\(.*\))?\s*$/.exec(line);
    if (!heading) return [];
    const finding = plain(heading[1]);
    return finding.length > 12 && finding.length <= 145 ? [finding] : [];
  });
  const question = lines.find(line => /^[A-ZÄÖÜ].{15,200}\?$/.test(line.trim()));
  const next = lines.map(plain).find(line => /^(?:Noch offen|Als Nächstes|Nächster Schritt):\s+.{12,120}$/i.test(line));
  if (findings.length) return [...findings, next].filter(Boolean).slice(0, 3)
    .map(finding => /[.!?]$/.test(finding) ? finding : finding + '.').join('\n');
  if (question && /^\*{0,2}ENTSCHEIDUNG\b/.test(lines[0])) return plain(question);
  const opening = lines.find(line => /^[A-ZÄÖÜ][a-zäöüß].{24,210}[.!?]$/.test(line.trim()) && !line.includes('`'));
  return [opening && plain(opening), next].filter(Boolean).join('\n');
}
function renderPlanApproval(form, task) {
  if (task.status !== 'Planfreigabe nötig' || !task.pendingPlanApproval || task.pendingDecision) { form.hidden = true; form.replaceChildren(); return; }
  form.hidden = false;
  form.className = 'plan-approval';
  const heading = document.createElement('h4'); heading.textContent = 'Plan freigeben';
  const intro = document.createElement('p'); intro.textContent = task.planConsensus
    ? 'Claude und Codex haben den Plan abgestimmt.'
    : 'Claude und Codex haben noch offene Punkte. Wähle ausdrücklich, welche Fassung Codex umsetzen soll.';
  form.replaceChildren(heading, intro);
  const currentPlan = task.planConsensusReport || task.planReconciliation || task.planReport;
  if (currentPlan) form.append(decisionDetails('Aktueller Plan', currentPlan));
  if (task.planReviewReport) form.append(decisionDetails('Codex’ Prüfhinweise', task.planReviewReport));
  if (task.planReport && task.planReport !== currentPlan) form.append(decisionDetails('Ursprünglicher Plan', task.planReport));
  const laterPlanSaysS9Done = /S9[\s\S]{0,140}(?:erledigt|abgenommen)/i.test(task.planReconciliation || task.planConsensusReport || '');
  const originalPlanSaysS9Open = /S9[\s\S]{0,100}(?:noch offen|offen)/i.test(task.planReport || '');
  const options = task.planReviewReport
    ? [[ 'agreed', task.planConsensus ? 'Abgestimmten Plan starten' : `Spätere Claude-Fassung starten${laterPlanSaysS9Done ? ' (S9 als erledigt)' : ''}`], ['original', `Claude-Originalplan starten${originalPlanSaysS9Open ? ' (S9 als offen)' : ''}`]]
    : [['agreed', 'Claude-Plan freigeben und starten']];
  const choices = document.createElement('div'); choices.className = 'plan-options';
  for (const [choice, label] of options) {
    const option = document.createElement('label'); option.className = 'plan-option';
    const radio = document.createElement('input'); radio.type = 'radio'; radio.name = 'choice'; radio.value = choice; radio.checked = (task.planConsensus || !task.planReviewReport) && choices.childElementCount === 0;
    const text = document.createElement('strong'); text.textContent = label;
    radio.onchange = () => choices.querySelectorAll('.plan-option').forEach(item => item.classList.toggle('selected', item.contains(radio)));
    if (radio.checked) option.classList.add('selected');
    option.append(radio, text); choices.append(option);
  }
  form.append(choices);
  const actions = document.createElement('div'); actions.className = 'decision-actions';
  const confirm = document.createElement('button'); confirm.textContent = 'Starten';
  const dismiss = document.createElement('button'); dismiss.type = 'button'; dismiss.textContent = 'Freigabe verwerfen';
  actions.append(confirm, dismiss); form.append(actions);
  dismiss.onclick = async () => {
    dismiss.disabled = confirm.disabled = true;
    try { await request(`/api/tasks/${task.id}/plan-dismiss`, { method:'POST' }); await draw(); }
    catch(error) { alert(error.message); dismiss.disabled = confirm.disabled = false; }
  };
  form.onsubmit = async event => {
    event.preventDefault();
    const choice = new FormData(form).get('choice');
    confirm.disabled = dismiss.disabled = true; confirm.textContent = 'Codex startet …';
    try { await request(`/api/tasks/${task.id}/plan-approval`, { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({choice}) }); await draw(); }
    catch(error) { alert(error.message); confirm.disabled = dismiss.disabled = false; confirm.textContent = 'Starten'; }
  };
}
function renderImplementationApproval(section, task) {
  const offer = task.implementationOffer;
  section.className = 'implementation-approval';
  if (!offer || task.status === 'läuft' || task.discussionPending) {
    section.hidden = true;
    section.replaceChildren();
    return;
  }
  section.hidden = false;
  const heading = document.createElement('h4');
  heading.textContent = 'Umsetzungsstart';
  const intro = document.createElement('p');
  intro.textContent = offer.consensus
    ? 'Claude und Codex sind sich einig. Soll Codex den besprochenen Plan jetzt umsetzen?'
    : 'Codex hat noch offene Prüfhinweise. Du kannst die Beratung fortsetzen oder die Umsetzung nach ausdrücklicher Bestätigung starten.';
  const form = document.createElement('form');
  form.className = 'implementation-approval-form';
  if (!offer.consensus) {
    const confirm = document.createElement('label');
    confirm.className = 'confirm';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.name = 'acceptOpenPoints';
    checkbox.required = true;
    const text = document.createElement('span');
    text.textContent = 'Ich habe Codex’ offene Hinweise gelesen und gebe den Plan trotzdem frei.';
    confirm.append(checkbox, text);
    form.append(confirm);
  }
  const start = document.createElement('button');
  start.type = 'submit';
  start.textContent = 'Umsetzung starten';
  form.append(start);
  section.replaceChildren(heading, intro);
  for (const [label, at] of [['Besprochener Plan', offer.claudeAt], ['Codex’ Prüfhinweise', offer.codexAt]]) {
    const report = task.discussion?.find(entry => entry.at === at);
    if (report?.text) section.append(decisionDetails(label, report.text));
  }
  section.append(form);
  form.onsubmit = async event => {
    event.preventDefault();
    start.disabled = true;
    try {
      const created = await request('/api/tasks/' + task.id + '/implementation-start', {
        method:'POST',
        headers:{'content-type':'application/json'},
        body:JSON.stringify({acceptOpenPoints:offer.consensus || form.elements.acceptOpenPoints?.checked === true})
      });
      // The implementation runs as a separate task. Select it immediately so
      // the user sees Codex's live work and its final report without hunting
      // for a newly-created item in the task menu.
      localStorage.setItem('selectedChat', created.id);
      await draw();
    } catch(error) {
      alert(error.message);
      start.disabled = false;
    }
  };
}
const consultationDialog = document.querySelector('#consultation-result');
const seenConsultations = new Set();
let consultationKey = '';
function showConsultation(task) {
  const result = task.consultationResult;
  if (!result) return;
  const key = task.id + ':' + result.at;
  consultationKey = key;
  const head = document.createElement('div'); head.className = 'mission-dialog-head';
  const title = document.createElement('h2'); title.id = 'consultation-title'; title.textContent = 'Ergebnis der Beratung';
  const close = document.createElement('button'); close.type = 'button'; close.textContent = '×'; close.setAttribute('aria-label', 'Schließen');
  close.onclick = () => consultationDialog.close();
  head.append(title, close);
  const body = document.createElement('div'); body.className = 'consultation-body';
  const intro = document.createElement('p');
  intro.textContent = result.consensus ? 'Die Modelle haben sich auf einen Plan geeinigt. Wie möchtest du weitergehen?' : 'Die Beratung ist beendet. Prüfe den Vorschlag und entscheide, wie es weitergeht.';
  body.append(intro);
  for (const [index, report] of result.reports.entries()) {
    const section = document.createElement('section');
    const label = document.createElement('h3'); label.textContent = report.model || 'Beratung';
    const content = document.createElement('div'); content.className = 'consultation-report';
    const text = report.text.replace(/^KURZ FÜR DICH:[^\n]*\n?/im, '').trim();
    for (const line of text.split('\n')) {
      const row = document.createElement('div');
      row.textContent = line.replace(/^#{1,6}\s+/, '').replace(/\*\*(.+?)\*\*/g, '$1') || '\u00a0';
      content.append(row);
    }
    if (index > 0 && result.reports.length > 1) {
      const details = document.createElement('details');
      const summary = document.createElement('summary'); summary.textContent = 'Vorheriger Beitrag · ' + (report.model || 'Beratung');
      details.append(summary, content); section.append(details);
    } else section.append(label, content);
    body.append(section);
  }
  const footer = document.createElement('div'); footer.className = 'consultation-footer';
  const input = document.createElement('textarea'); input.rows = 4; input.hidden = true;
  input.placeholder = 'Schreibe deine Vorgabe für die erneute Beratung …';
  input.setAttribute('aria-label', 'Eigener Text');
  const actions = document.createElement('div'); actions.className = 'decision-actions';
  const status = document.createElement('output'); status.setAttribute('aria-live', 'polite');
  const button = (label, action) => {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = label;
    b.onclick = async () => {
      const buttons = [...actions.querySelectorAll('button')]; buttons.forEach(x => x.disabled = true);
      status.textContent = 'Wird übergeben …';
      try { await action(); consultationDialog.close(); await draw(); }
      catch (error) { status.textContent = error.message; }
      finally { buttons.forEach(x => x.disabled = false); }
    };
    return b;
  };
  const start = async choice => {
    const created = await request('/api/tasks/' + task.id + '/implementation-start', {
      method:'POST', headers:{'content-type':'application/json'},
      body:JSON.stringify({choice, acceptOpenPoints:true})
    });
    localStorage.setItem('selectedChat', created.id);
  };
  const consultAgain = async message => {
    await request('/api/tasks/' + task.id + '/consultation-direction', {
      method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({message})
    });
    // The consultation continues on the server while the dashboard polls.
    const pending = request('/api/tasks/' + task.id + '/consult', {method:'POST'});
    pending.catch(error => { const notice = document.querySelector('.notice'); if (notice) notice.textContent = error.message; });
  };
  const own = document.createElement('button'); own.type = 'button'; own.textContent = 'Eigenen Text eingeben';
  own.onclick = () => {
    input.hidden = !input.hidden;
    send.hidden = input.hidden;
    if (!input.hidden) input.focus();
  };
  const send = button('Text senden und erneut beraten', async () => {
    if (!input.value.trim()) throw new Error('Bitte gib zuerst deinen Text ein.');
    await consultAgain(input.value.trim());
  });
  send.hidden = true;
  actions.append(button('So machen', () => start('proposal')),
    button('Ursprungsaufgabe machen', () => start('original')),
    button('Erneut beraten', () => consultAgain('Berate erneut anhand des ursprünglichen Auftrags und der bisherigen Hinweise.')),
    own, send);
  footer.append(input, actions, status);
  consultationDialog.replaceChildren(head, body, footer);
  if (!consultationDialog.open) consultationDialog.showModal();
  seenConsultations.add(key);
}
function renderConsultationResult(card, task) {
  if (!task.consultationResult || task.discussionPending || task.status === 'läuft') return false;
  const key = task.id + ':' + task.consultationResult.at;
  const panel = card.querySelector('.decision-window');
  const open = document.createElement('button'); open.type = 'button'; open.textContent = 'Beratungsergebnis öffnen';
  open.onclick = () => showConsultation(task);
  panel.append(open); panel.hidden = false;
  if (!seenConsultations.has(key) && !consultationDialog.open) showConsultation(task);
  return true;
}
function renderDecisionWindow(card, task) {
  const panel = card.querySelector('.decision-window');
  const state = task.pilot;
  if (renderConsultationResult(card, task)) return;
  if (state) {
    if (state.status === 'decision') {
      const heading = document.createElement('h4');
      heading.textContent = 'Deine Entscheidung';
      const controls = document.createElement('div'); controls.className = 'pilot-actions';
      const topic = document.createElement('textarea'); topic.rows = 3;
      topic.setAttribute('aria-label', 'Entscheidung oder Korrektur');
      topic.placeholder = 'Entscheidung oder Korrektur für diesen Arbeitsschritt';
      const notice = document.createElement('output'); notice.setAttribute('aria-live', 'polite');
      controls.append(topic, pilotActionButton(task, 'Zur Planung zurückgeben', 'revise', notice, { topic }));
      controls.append(notice);
      panel.append(heading);
      const brief = reportBrief(state.review || '');
      if (brief) {
        const explanation = document.createElement('p');
        explanation.textContent = brief;
        panel.append(explanation);
      }
      if (state.plan) panel.append(decisionDetails('Aktueller Plan', state.plan));
      if (state.review) panel.append(decisionDetails('Prüfbefund', state.review));
      panel.append(controls);
    }
  } else if (task.status === 'Entscheidung nötig') {
    const form = document.createElement('form');
    if (task.pendingDecision) {
      form.className = 'choice';
      renderChoice(form, task);
    } else {
      form.className = 'decision';
      form.innerHTML = '<label>Deine Konstruktionsentscheidung<input name="answer" required></label><button>Entscheidung speichern</button>';
      form.onsubmit = async event => {
        event.preventDefault();
        await submitDecision(form, task, Object.fromEntries(new FormData(form)));
      };
    }
    panel.append(form);
  } else if (task.status === 'Planfreigabe nötig' && task.pendingPlanApproval) {
    const form = document.createElement('form');
    renderPlanApproval(form, task);
    panel.append(form);
  } else if (task.implementationOffer && task.status !== 'läuft' && !task.pausedBefore && !task.discussionPending) {
    const offer = document.createElement('section');
    renderImplementationApproval(offer, task);
    panel.append(offer);
  }
  const deciding = panel.hasChildNodes();
  panel.hidden = !deciding;
}
function openReset(task) {
  const form = resetDialog.querySelector('form');
  form.reset(); form.elements.title.value = `Weiter: ${task.title}`;
  form.onsubmit = async event => {
    event.preventDefault(); const data = new FormData(form);
    if (event.submitter?.value === 'cancel') { resetDialog.close(); return; }
    try { const created = await request(`/api/tasks/${task.id}/reset`, {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({mode:data.get('resetMode'), title:data.get('title'), description:data.get('description')})}); resetDialog.close(); document.querySelector("#chats").replaceChildren(); localStorage.setItem("selectedChat",created.id); await draw(); } catch(error) { alert(error.message); }
  };
  resetDialog.showModal();
}
function reportsFor(task) {
  const reports = task.reports || [];
  const history = [];
  let run;
  function finish() {
    if (!run?.ended || reports.some(r => r.stage === run.stage && r.at >= run.ended && (!run.next || r.at < run.next))) return;
    history.push({role:run.role,stage:run.stage,at:run.ended,text:run.failed
      ? "Der Lauf endete mit einem Fehler. Ein vollständiger Bericht über die Umsetzung liegt nicht vor."
      : run.text || "Kein Abschlussbericht im Verlauf gespeichert."});
  }
  for (const entry of task.logs || []) {
    const start = entry.role === 'System' && entry.text.match(/^(.+) gestartet: (\S+)$/);
    if (start) {
      if (run) run.next = entry.at;
      finish();
      run = {role:start[1],stage:start[2]};
    } else if (run && entry.role === 'System' && entry.text.startsWith(run.role + ' beendet:')) {
      run.ended = entry.at;
      run.failed = !entry.text.includes('Code 0,');
    } else if (run && entry.role === run.role) run.text = entry.text;
  }
  finish();
  const advice = task.status === 'Fehler' && task.failureAdvice;
  return [...history,...reports,...(advice ? [{ role:'System', at:advice.at, text:`${advice.message}\nLösungsvorschlag: ${advice.suggestion}` }] : [])];
}
function updateLiveFeed(feed, task) {
  feed.replaceChildren();
  const pilot = task.pilot?.status === 'running' ? task.pilot : null;
  if (task.status !== 'läuft' && !pilot) { feed.hidden = true; return; }
  feed.hidden = false;
  const stageLabels = {'claude-plan':'Claude liest Projekt und erstellt den nächsten Plan','codex-plan-review':'Codex prüft Claude-Plan','claude-plan-response':'Claude antwortet auf Codex-Prüfung','codex-plan-confirm':'Codex prüft Claudes letzte Ergänzung','codex-implement':'Codex setzt den freigegebenen Plan um','codex-escalated':'Codex 6.2 bessert den bestätigten Fehler nach','deepseek-implement':'DeepSeek setzt den bestätigten Plan um','claude-review':'Claude prüft Änderungen und Prüfergebnisse'};
  const heading = document.createElement('strong'); heading.className = 'live-title';
  const phase = pilot && pilotPhases[pilot.phase];
  const title = pilot?.pendingTest ? `Docker · ${pilot.pendingTest.name === 'browser' ? 'Browserprüfung' : 'Regressionstests'}`
    : phase ? `${pilotLabels[roleFor(pilot)]} · ${phase[0]}` : stageLabels[activeStageFor(task)] || 'Agent arbeitet';
  heading.innerHTML = '<span class="live-dot"></span> Live · ' + esc(title);
  feed.append(heading);
  if (pilot) return;
  const activity = task.activity || [];
  if (!activity.length) {
    const waiting = document.createElement('div'); waiting.className = 'live-item'; waiting.textContent = 'Der Agent startet und liest die nötigen Projektdateien.'; feed.append(waiting);
  } else for (const item of activity.slice(-8).reverse()) {
    const row = document.createElement('div'); row.className = 'live-item';
    const time = new Date(item.at).toLocaleTimeString('de-DE');
    row.textContent = `${time} · ${item.text}`; feed.append(row);
  }
}
// Used by the full render and by the refreshes of a running task, so status additions are not dropped.
function renderStatus(status, task, fallback) {
  const stageLabels = {'claude-plan':'Claude plant','codex-plan-review':'Codex prüft den Plan','claude-plan-response':'Claude bespricht den Vorschlag','codex-plan-confirm':'Codex prüft Claudes Ergänzung','codex-implement':'Codex setzt um','codex-escalated':'Sol 6.2 bessert nach','deepseek-implement':'DeepSeek setzt um','claude-review':'Claude prüft'};
  const authFailure = task.status === 'Fehler' && (task.logs || []).slice(-2).some(l => /401 Unauthorized|missing bearer/i.test(l.text));
  const health = task.runHealth;
  const quietMinutes = health ? Math.floor(health.silentSeconds / 60) : 0;
  const healthText = health && !health.processAlive
    ? ' · Prozess reagiert nicht; sichere Wiederaufnahme läuft'
    : health && health.silentSeconds >= 60
      ? ` · letzte Ausgabe vor ${quietMinutes || 1} Min.; Prozess lebt`
      : '';
  status.textContent = 'Status · ' + (authFailure ? 'Anmeldung fehlgeschlagen' : stageLabels[activeStageFor(task)] || fallback) + healthText;
  status.dataset.role = health?.role || '';
  status.dataset.health = health && health.silentSeconds >= 60 ? 'idle' : 'active';
  status.title = health ? `Prozess-ID ${health.pid || 'wird gestartet'} · gestartet ${health.startedAt || 'unbekannt'} · letzte Ausgabe ${health.lastOutputAt || 'noch keine'} · Protokoll ${health.traceFile}` : '';
  status.setAttribute('role','status');
  // The desktop layout hides the card header unless the status carries one of these additions.
  status.toggleAttribute('data-addition', Boolean(authFailure || healthText));
}
function activeStageFor(task) {
  if (task.activeStage) return task.activeStage;
  if (task.status !== 'läuft') return '';
  const nextStage = {
    'claude-plan':'codex-plan-review',
    'codex-plan-review':'claude-plan-response',
    'claude-plan-response':'codex-plan-review',
    'codex-implement':'claude-review',
    'codex-escalated':'claude-review',
    'deepseek-implement':'claude-review',
    'claude-review':'codex-implement'
  };
  if (task.lastStage === 'claude-plan-response') return task.planConsensus ? 'codex-plan-confirm' : 'codex-plan-review';
  return nextStage[task.lastStage] || '';
}
function updateActivityPulse(card, task) {
  if (!card) return;
  const panels = card.querySelectorAll('.conversation-panel, .live-panel');
  for (const panel of panels) {
    panel.classList.remove('model-active-claude', 'model-active-codex');
    panel.removeAttribute('data-active-model');
  }
  if (task.status === 'läuft') {
    const stage = activeStageFor(task);
    const activeClass = stage.startsWith('claude-') ? 'model-active-claude' : stage.startsWith('codex-') || stage.startsWith('deepseek-') ? 'model-active-codex' : '';
    if (activeClass) {
      const codingStage = /implement|fix|escalated/.test(stage);
      const hasLiveActivity = (task.activity || []).length > 0;
      const activePanel = card.querySelector(codingStage || hasLiveActivity ? '.live-panel' : '.conversation-panel');
      activePanel?.classList.add(activeClass);
      if (activePanel) activePanel.dataset.activeModel = stage.startsWith('deepseek-') ? 'DeepSeek' : stage.startsWith('claude-') ? 'Claude' : 'Codex';
    }
  }
  if (task.discussionPending) {
    const isClaude = /claude|sonnet|opus|haiku/i.test(task.discussionPending.model || '');
    const panel = card.querySelector('.conversation-panel');
    panel?.classList.add(isClaude ? 'model-active-claude' : 'model-active-codex');
    if (panel) panel.dataset.activeModel = isClaude ? 'Claude' : 'Codex';
  }
}
function renderLiveChanges(panel, task, keepSelection = false) {
  if (!panel) return;
  const files = [...(task.liveChanges || [])].sort((a,b) => (b.updatedAt || '').localeCompare(a.updatedAt || '') || (b.sequence || 0) - (a.sequence || 0));
  const coding = task.pilot?.status === 'running' && task.pilot.phase === 'implementation' || task.status === 'läuft';
  const reconstructed = task.liveChangeSource === 'worktree';
  const signature = JSON.stringify([coding, task.liveChangeSource, task.liveChangeUnavailable, files.map(file => [file.path,file.kind,file.updatedAt,file.diff])]);
  if (panel.dataset.signature === signature) return;
  panel.dataset.signature = signature;
  panel.hidden = false;
  panel.replaceChildren();
  if (panel.hidden) return;
  const heading = document.createElement('div'); heading.className = 'live-changes-heading';
  const title = document.createElement('strong');
  title.textContent = reconstructed ? 'Betroffene Dateien · aktueller Git-Diff' : 'Live-Änderungen · neueste zuerst';
  if (reconstructed) title.title = 'Nachträglicher Vergleich mit Git. Er kann frühere Änderungen an denselben Dateien enthalten.';
  const count = document.createElement('span'); count.textContent = files.length
    ? `${files.length} ${files.length === 1 ? 'Datei' : 'Dateien'}`
    : task.liveChangeUnavailable ? 'nicht verfügbar' : coding ? 'wartet auf Änderungen' : 'kein aktiver Codierlauf';
  heading.append(title,count); panel.append(heading);
  if (!files.length) {
    const empty = document.createElement('p'); empty.className = 'live-changes-empty';
    empty.textContent = task.liveChangeUnavailable
      ? 'Für eine Live-Vorschau der Dateiunterschiede braucht dieses Projekt Git.'
      : coding
        ? 'Hier erscheinen Dateien, sobald der Agent sie im Projekt ändert.'
        : 'Dateiänderungen erscheinen beim nächsten Codierabschnitt hier.';
    panel.append(empty); return;
  }
  const selected = (keepSelection && files.find(file => file.path === panel.dataset.selected)) || files[0];
  panel.dataset.selected = selected.path;
  const layout = document.createElement('div'); layout.className = 'live-changes-layout';
  const list = document.createElement('div'); list.className = 'live-change-files'; list.setAttribute('aria-label','Geänderte Projektdateien');
  for (const file of files) {
    const button = document.createElement('button'); button.type = 'button'; button.className = 'live-change-file';
    button.classList.toggle('selected',file.path === selected.path);
    button.setAttribute('aria-pressed',String(file.path === selected.path));
    button.textContent = `${file.path} · ${file.kind}`;
    button.onclick = () => { panel.dataset.selected = file.path; panel.dataset.signature = ''; renderLiveChanges(panel,task,true); };
    list.append(button);
  }
  const viewer = document.createElement('pre'); viewer.className = 'live-diff'; viewer.setAttribute('aria-label',`Änderungen in ${selected.path}`);
  for (const line of selected.diff.split('\n')) {
    const row = document.createElement('span');
    row.className = line.startsWith('+') && !line.startsWith('+++') ? 'diff-add' : line.startsWith('-') && !line.startsWith('---') ? 'diff-remove' : line.startsWith('@@') ? 'diff-range' : '';
    row.textContent = line; viewer.append(row,document.createTextNode('\n'));
  }
  layout.append(list,viewer); panel.append(layout);
  // Measure after the diff is in the document; before that scrollHeight is 0.
  list.scrollTop = 0;
  viewer.scrollTop = viewer.scrollHeight;
}
const pilotLabels = { chatgpt: 'ChatGPT', claude: 'Claude', 'claude-code': 'Claude Code', codex: 'Codex' };
const pilotPhases = {
  plan: ['Plan erstellen', 'chatgpt', 'claude'],
  planReview: ['Plan prüfen', 'claude', 'chatgpt'],
  implementation: ['Code umsetzen', 'codex', 'claude-code'],
  codeReview: ['Code prüfen', 'claude-code', 'codex']
};
function roleFor(state, phase = state.phase) {
  return state.roles?.[phase] || pilotPhases[phase]?.[1 + (state.step - 1) % 2];
}
const pilotStatuses = {
  running: 'In Arbeit', approval: 'Plan wird erneut geprüft', paused: 'Pausiert',
  decision: 'Entscheidung nötig', done: 'Abgeschlossen'
};
let availablePilot;
let pilotUsageStatus;
let startQueuedOnLoad = true;
const quotaResetDate = new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'numeric' });
function usageAge(observedAt) {
  const minutes = Math.floor((Date.now() - observedAt) / 60_000);
  if (minutes < 1) return 'Stand gerade eben';
  return minutes < 60 ? `Stand vor ${minutes} Min.` : `Stand vor ${Math.floor(minutes / 60)} Std.`;
}
function applyPetalUsage(circle) {
  const isCodex = ['chatgpt', 'codex'].includes(circle.dataset.actor);
  const model = circle.dataset.model;
  const windows = isCodex ? pilotUsageStatus?.codex : pilotUsageStatus?.claude;
  let applicable = circle.dataset.api === 'true' ? [] : windows || [];
  if (isCodex) {
    const normalize = value => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const specific = applicable.filter(window => !window.general && model &&
      [normalize(model), 'codex' + normalize(model)].includes(normalize(window.bucket)));
    applicable = specific.length ? specific : applicable.filter(window => window.general);
  } else {
    applicable = applicable.filter(window => !window.model || window.model === model);
  }
  for (const [label, property] of [['5 Stunden', '--pilot-fill-5h'], ['7 Tage', '--pilot-fill-7d']]) {
    const matching = applicable.filter(window => window.label === label);
    const values = matching.map(window => window.remaining).filter(Number.isFinite);
    const remaining = values.length ? Math.min(...values) : null;
    const short = label === '5 Stunden' ? '5h' : '7d';
    const legend = circle.querySelector(`[data-quota-window="${short}"]`);
    legend.textContent = remaining === null ? `${short} ?` : `${short} ${remaining}%`;
    legend.classList.toggle('quota-unknown', remaining === null);
    circle.style.setProperty(property, `${remaining ?? 0}%`);
    if (short === '7d') {
      const resets = matching.filter(window => remaining === null || window.remaining === remaining)
        .map(window => window.resetsAt).filter(value => Number.isFinite(value) && value > 0);
      const date = circle.querySelector('.planet-quota-reset');
      date.textContent = resets.length ? quotaResetDate.format(Math.min(...resets)) : '';
      date.hidden = !resets.length;
    }
  }
  const dates = new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const details = applicable.map(window => [
    window.label,
    Number.isFinite(window.remaining) ? `${window.remaining} % übrig` : 'Restwert unbekannt',
    window.resetsAt ? `Reset ${dates.format(window.resetsAt)}` : '',
    Number.isFinite(window.observedAt) ? usageAge(window.observedAt) : ''
  ].filter(Boolean).join(' · '));
  for (const label of ['5 Stunden', '7 Tage']) {
    if (!applicable.some(window => window.label === label)) details.push(`${label} · Restwert unbekannt`);
  }
  if (!isCodex && circle.dataset.api !== 'true' && pilotUsageStatus?.claudeReason) details.push(pilotUsageStatus.claudeReason);
  const description = details;
  circle.title = [circle.dataset.label, ...description].join('\n');
  circle.setAttribute('aria-label', [circle.dataset.label, ...description,
    circle.classList.contains('is-active') ? 'arbeitet' : ''].filter(Boolean).join('. '));
}
async function refreshPilotUsage() {
  if (document.hidden || !missionScene.querySelector('.pilot-panel')) return;
  try { pilotUsageStatus = await request('/api/pilot/usage'); }
  catch { pilotUsageStatus = undefined; }
  missionScene.querySelectorAll('.pilot-petal').forEach(applyPetalUsage);
}
function latestTaskText(task) {
  const discussion = task.discussion || [];
  const original = task.pilot?.topic || task.description || task.title;
  const topicAt = task.pilot?.topicAt;
  const latest = discussion.findLast((entry, index) => entry.role === 'Du' &&
    (!topicAt || entry.at >= topicAt) &&
    !/^(?:Setze (?:genau )?beim? |Setze am unterbrochenen)/i.test(entry.text) &&
    !(discussion[index + 1]?.at === entry.at && /^(?:Agentenstand gesichert|Plan abgelegt):/.test(discussion[index + 1]?.text || '')));
  return latest?.text || original;
}

const solarOrbitRoutes = new WeakMap();

function planetOrbitRoute({ x, y, a, b, matrix, scale, planetOnLeft, planet }) {
  const direction = planetOnLeft ? -1 : 1;
  const distance = Math.hypot(planet.x - x, planet.y - y);
  const axis = { x: direction * (planet.x - x) / distance, y: direction * (planet.y - y) / distance };
  const tip = distance + planet.bodyRadius + 14;
  const rise = planet.bodyRadius * .5 / Math.sqrt(1 - (distance / tip) ** 2);
  const boundary = Array.from({ length: 360 }, (_, index) => {
    const angle = index * Math.PI / 180;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const planetSide = cos * direction > 0;
    const radius = a * (planetSide ? 1 : scale);
    const p = new DOMPoint(radius * cos, b * sin).matrixTransform(matrix);
    if (!planetSide) return { x: x + p.x, y: y + p.y };

    // Ease toward an ellipse centered on the planet's actual sightline.
    // The change tapers to zero at the seam with the original solar arc.
    const blend = Math.min(1, Math.abs(cos) / .7);
    const weight = blend * blend * (3 - 2 * blend);
    const lead = tip * cos, across = rise * sin;
    const nearX = axis.x * lead - axis.y * across;
    const nearY = axis.y * lead + axis.x * across;
    return { x: x + p.x + weight * (nearX - p.x), y: y + p.y + weight * (nearY - p.y) };
  });
  boundary.push(boundary[0]);
  const distances = [0];
  for (let index = 1; index < boundary.length; index++) {
    const from = boundary[index - 1], to = boundary[index];
    distances.push(distances.at(-1) + Math.hypot(to.x - from.x, to.y - from.y));
  }
  const length = distances.at(-1);
  let edge = 0;
  const points = Array.from({ length: 512 }, (_, index) => {
    const distance = index * length / 512;
    while (distances[edge + 1] < distance) edge++;
    const start = boundary[edge], end = boundary[edge + 1];
    const portion = (distance - distances[edge]) / (distances[edge + 1] - distances[edge]);
    return { x: start.x + portion * (end.x - start.x), y: start.y + portion * (end.y - start.y) };
  });
  return { x, y, axis, matrix, points, length };
}

function prepareOrbitCanvas(context, bounds) {
  const scale = Math.min(devicePixelRatio || 1, 2);
  context.canvas.width = Math.ceil(bounds.width * scale);
  context.canvas.height = Math.ceil(bounds.height * scale);
  context.setTransform(scale, 0, 0, scale, 0, 0);
}

function clipOrbitLayer(layer, { x, y, axis, occlusion }, reach, side) {
  const { x: xx, y: xy } = axis;
  layer.beginPath();
  layer.moveTo(x - xx * reach, y - xy * reach);
  layer.lineTo(x + xx * reach, y + xy * reach);
  layer.lineTo(x + (xx - xy * side) * reach, y + (xy + xx * side) * reach);
  layer.lineTo(x + (-xx - xy * side) * reach, y + (-xy + xx * side) * reach);
  layer.clip();
  layer.clip(occlusion, 'evenodd');
}

function maskSolarTracks(panel) {
  const bounds = panel.getBoundingClientRect();
  const planets = [...panel.querySelectorAll('.solar-planet')].map(planet => {
    const body = planet.getBoundingClientRect();
    const x = body.left - bounds.left + body.width / 2;
    const y = body.top - bounds.top + body.height / 2;
    const bodyRadius = body.width / 2;
    return { actor: planet.dataset.actor, x, y, bodyRadius, radius: bodyRadius + (planet.classList.contains('is-active') ? 2 : 1) };
  });
  const sun = panel.querySelector('.solar-sun').getBoundingClientRect();
  const x = sun.left - bounds.left + sun.width / 2;
  const y = sun.top - bounds.top + sun.height / 2;
  const sunRadius = sun.width / 2;
  const routes = new Map();
  if (bounds.width > 0 && sunRadius > 0) {
    for (const planet of planets) {
      const orbit = panel.querySelector(`.solar-orbit[data-actor="${planet.actor}"]`);
      const style = getComputedStyle(orbit);
      const matrix = new DOMMatrixReadOnly(style.transform);
      const a = parseFloat(style.width) / 2, b = parseFloat(style.height) / 2;
      if (!(a > 0 && b > 0)) continue;
      const major = new DOMPoint(a, 0).matrixTransform(matrix);
      const minor = new DOMPoint(0, b).matrixTransform(matrix);
      const dx = planet.x - x, dy = planet.y - y;
      const gap = Math.max(0, Math.hypot(dx, dy) - planet.bodyRadius - sunRadius);
      const target = sunRadius + gap / 3;
      const majorSquared = major.x ** 2 + major.y ** 2;
      const minorRoom = target ** 2 - minor.x ** 2 - minor.y ** 2;
      const dot = major.x * minor.x + major.y * minor.y;
      // Measure the farthest point after the CSS stretch and tilt, not just the tip along the major axis.
      const scale = Math.min(1, target / Math.sqrt(majorSquared + (minorRoom > 0 ? dot ** 2 / minorRoom : 0)));
      const planetOnLeft = dx * matrix.d - dy * matrix.c < 0;
      const route = planetOrbitRoute({ x, y, a, b, matrix, scale, planetOnLeft, planet });
      // Let the front arc cross its own planet. Other planets still occlude the route.
      route.occlusion = new Path2D();
      route.occlusion.rect(0, 0, bounds.width, bounds.height);
      for (const other of planets) {
        if (other.actor === planet.actor) continue;
        route.occlusion.moveTo(other.x + other.radius, other.y);
        route.occlusion.arc(other.x, other.y, other.radius, 0, 2 * Math.PI);
      }
      route.color = style.getPropertyValue('--orbit-ink').trim();
      routes.set(planet.actor, route);
    }
  }
  solarOrbitRoutes.set(panel, routes);
  for (const tracks of panel.querySelectorAll('.solar-tracks')) {
    const layer = tracks.querySelector('.solar-orbit-lines').getContext('2d');
    if (!layer) continue;
    prepareOrbitCanvas(layer, bounds);
    const side = tracks.classList.contains('solar-tracks-rear') ? -1 : 1;
    const reach = 2 * Math.hypot(bounds.width, bounds.height);
    for (const route of routes.values()) {
      layer.save();
      clipOrbitLayer(layer, route, reach, side);
      layer.beginPath();
      layer.moveTo(route.points[0].x, route.points[0].y);
      for (const point of route.points.slice(1)) layer.lineTo(point.x, point.y);
      layer.closePath();
      layer.lineWidth = .55;
      layer.strokeStyle = route.color;
      layer.stroke();
      layer.restore();
    }
  }
  maskStellarSky(panel);
}

let orbitCometFrame;
let resizeOrbitComets;
const orbitMotion = matchMedia('(prefers-reduced-motion: reduce)');
orbitMotion.addEventListener('change', () => resizeOrbitComets?.());
// The canvas fallback stops its loop while the tempo is ×0 and must resume afterwards.
window.addEventListener('solar-speed-change', () => resizeOrbitComets?.());

function mountOrbitComets(panel) {
  cancelAnimationFrame(orbitCometFrame);
  solarMotion.then(({clock})=>{
    if(!panel.isConnected)return;
    const planets=[...panel.querySelectorAll('.solar-planet.is-active')];
    if(!planets.length)return;
    const canvas=document.createElement('canvas');
    canvas.className='orbit-fallback';canvas.setAttribute('aria-hidden','true');panel.append(canvas);
    const ctx=canvas.getContext('2d');if(!ctx)return;
    function draw(now){
      if(!canvas.isConnected)return;
      const bounds=panel.getBoundingClientRect(),sun=panel.querySelector('.solar-sun').getBoundingClientRect();
      if(!bounds.width||!bounds.height)return;
      const dpr=Math.min(devicePixelRatio||1,1.5);
      if(canvas.width!==Math.round(bounds.width*dpr)||canvas.height!==Math.round(bounds.height*dpr)){
        canvas.width=Math.round(bounds.width*dpr);canvas.height=Math.round(bounds.height*dpr);
      }
      ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,bounds.width,bounds.height);
      const sx=sun.left+sun.width/2-bounds.left,sy=sun.top+sun.height/2-bounds.top;
      for(const planet of planets){
        const p=planet.getBoundingClientRect(),px=p.left+p.width/2-bounds.left,py=p.top+p.height/2-bounds.top;
        const t=clock.time(now)/5;
        for(let lane=0;lane<7;lane++){
          const bend=(lane-3)*sun.width*.21;
          const point=u=>({x:sx+(px-sx)*u,y:sy+(py-sy)*u+Math.sin(Math.PI*u)*bend});
          ctx.beginPath();ctx.moveTo(sx,sy);
          for(let k=1;k<=64;k++){const q=point(k/64);ctx.lineTo(q.x,q.y)}
          ctx.strokeStyle=lane%2?'#84baff66':'#f9a65a66';ctx.lineWidth=1.5;ctx.stroke();
          for(let k=0;k<8;k++){
            const q=point((k/8+t*(.12+lane*.009))%1);
            ctx.beginPath();ctx.arc(q.x,q.y,2,0,Math.PI*2);
            ctx.fillStyle=planet.dataset.actor==='codex'||planet.dataset.actor==='chatgpt'?'#9ad6ff':'#ffc489';ctx.fill();
          }
        }
      }
      if(!clock.stopped)orbitCometFrame=requestAnimationFrame(draw);
    }
    resizeOrbitComets=()=>{cancelAnimationFrame(orbitCometFrame);draw(performance.now())};
    resizeOrbitComets();
  });
}

function maskStellarSky(panel) {
  const bodies = [...panel.querySelectorAll('.solar-sun, .solar-planet'), controlMoon];
  const holes = bodies.map(body => {
    const { left, top, width, height } = body.getBoundingClientRect();
    const radius = width / 2;
    return `radial-gradient(circle at ${left + radius}px ${top + height / 2}px, #000 ${radius}px, transparent ${radius + 1}px)`;
  });
  stellarSky.style.maskImage = ['linear-gradient(#000, #000)', ...holes].join(', ');
  stellarSky.style.maskComposite = ['subtract', ...holes.map(() => 'add')].join(', ');
}

let skyFrame;
function scheduleSkyMask() {
  if (skyFrame !== undefined) return;
  skyFrame = requestAnimationFrame(() => {
    skyFrame = undefined;
    const panel = missionScene.querySelector('.solar-system');
    if (panel) maskStellarSky(panel);
  });
}
window.addEventListener('resize', scheduleSkyMask);
window.addEventListener('solar-frame', scheduleSkyMask);
window.addEventListener('scroll', scheduleSkyMask, { passive: true });
// Planets travel on their Kepler orbits; the star mask has to follow every painted position.
window.addEventListener('solar-frame', scheduleSkyMask);
const solarTrackObserver = new ResizeObserver(entries => {
  for (const { target } of entries) maskSolarTracks(target);
  resizeOrbitComets?.();
});

function pilotActionButton(task, label, action, notice, { topic, autoRetry, disabled = false } = {}) {
  const element = document.createElement('button');
  element.type = 'button';
  element.textContent = label;
  element.disabled = disabled;
  element.onclick = async () => {
    if (sending.has(task.id)) {
      notice.textContent = 'Übermittlung läuft. Bitte kurz warten.';
      return;
    }
    const narrow = action === 'revise' && task.pilot?.failure?.kind === 'context';
    const value = narrow ? pilotChatDrafts.get(task.id) || '' : topic?.value;
    if ((action === 'revise' || (action === 'start' && task.pilot)) && !value?.trim()) {
      notice.textContent = narrow ? 'Gib den kleineren Teilschritt im Chat ein.' : 'Bitte gib zuerst einen Text ein.';
      inform(task.id, notice.textContent, true);
      (narrow ? tasks.querySelector('[name=message]') : topic)?.focus();
      return;
    }
    sending.add(task.id);
    const buttons = [...element.parentElement.querySelectorAll('button:not(:disabled)')];
    for (const button of buttons) button.disabled = true;
    notice.textContent = 'Wird übermittelt …';
    inform(task.id, notice.textContent);
    try {
      await request(`/api/tasks/${task.id}/pilot`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, topic: value, revision: task.pilot?.revision, autoRetry: autoRetry?.checked })
      });
      if (narrow && pilotChatDrafts.get(task.id) === value) { pilotChatDrafts.delete(task.id); retries.delete(task.id); }
      tasks.dataset.snapshot = '';
      inform(task.id, action === 'revise' ? 'Teilschritt angenommen. Planung gestartet.' : 'Auftrag angenommen.');
    } catch (error) {
      notice.textContent = error.message;
      inform(task.id, error.message, true);
    } finally {
      sending.delete(task.id);
      for (const button of buttons) button.disabled = false;
      await draw().catch(error => inform(task.id, 'Statusabruf fehlgeschlagen. ' + error.message, true));
    }
  };
  return element;
}

let orbitalView;
let orbitalTasks = [];
const orbitalTools = new Map();
const sonarMotion = matchMedia('(prefers-reduced-motion: reduce)');
function triggerSonar(echo) {
  if (!echo.isConnected || !echo.parentElement?.classList.contains('is-active')) return;
  if (!document.hidden && !sonarMotion.matches) {
      const delays = [0, 220 + Math.random() * 110, 820 + Math.random() * 230];
      for (const [index, delay] of delays.entries()) {
        const wave = document.createElement('span');
        wave.className = 'planet-echo-wave';
        wave.dataset.tone = index === 1 ? 'coding' : 'planning';
        echo.append(wave);
        const animation = wave.animate([{transform:'scale(1)',opacity:1},{transform:'scale(1.7)',opacity:0}], {
          duration: 2600, delay, easing:'ease-out'
        });
        animation.onfinish = () => wave.remove();
      }
  }
  setTimeout(() => triggerSonar(echo), 1500 + Math.random() * 100);
}
function ringActivity(phases = []) {
  const planning = phases.some(phase => ['PLAN', 'PLANREVIEW', 'REVIEW'].includes(phase));
  const coding = phases.some(phase => ['IMPLEMENTATION', 'CODEREVIEW', 'CODE'].includes(phase));
  return planning && coding ? 'both' : planning ? 'planning' : coding ? 'coding' : 'other';
}
function updateActivityRings(streams) {
  for (const planet of document.querySelectorAll('.solar-planet')) {
    for (const ring of planet.querySelectorAll('.planet-activity-echo')) {
      ring.dataset.activity = ringActivity(streams.get(planet.dataset.actor));
    }
  }
}
function activeStreams() {
  const streams = new Map();
  function register(id, task, phase) {
    if (!Object.hasOwn(pilotLabels, id)) return;
    const strings = streams.get(id) || new Set([id.toUpperCase()]);
    strings.add(phase);
    const tool = orbitalTools.get(task.id);
    if (tool?.actor === id && tool.phase === task.pilot?.phase && tool.at >= Date.parse(task.pilot?.topicAt)) {
      strings.add(tool.name);
    }
    if (task.pilot?.pendingTest) strings.add(task.pilot.pendingTest.name.toUpperCase());
    if (/^[a-f0-9]{8,}$/i.test(task.pilot?.sourceChecksum)) strings.add(task.pilot.sourceChecksum.slice(0,8));
    streams.set(id, strings);
  }
  for (const task of orbitalTasks) {
    const p = task.pilot;
    if (p?.status === 'running' && !p.pendingNote) register(roleFor(p), task, p.phase.toUpperCase());
    if (!p && task.runHealth?.role === 'Codex') register('codex', task, 'CODE');
    if (!p && task.runHealth?.role === 'Claude') register(task.runHealth.stage === 'claude-review' ? 'claude-code' : 'claude', task, 'REVIEW');
    if (task.discussionPending?.model) register(/gpt|codex/i.test(task.discussionPending.model) ? 'codex' : 'claude', task, 'CHAT');
  }
  return new Map([...streams].map(([id, names]) => [id, [...names]]));
}
window.addEventListener('orbital-activity', ({detail}) => {
  if (!detail?.actor || !detail.taskId || typeof detail.tool !== 'string' || !/^[a-zA-ZäöüÄÖÜ-]{1,28}$/.test(detail.tool)) return;
  const at = Date.parse(detail.at);
  if (!Number.isFinite(at) || at <= (orbitalTools.get(detail.taskId)?.at || 0)) return;
  orbitalTools.set(detail.taskId, {actor: detail.actor, phase: detail.phase, at, name: detail.tool.toUpperCase()});
  const streams = activeStreams();
  updateActivityRings(streams);
  orbitalView?.setAgents(streams);
});

function renderPilot(selectedTask, list = orbitalTasks) {
  orbitalTasks = list;
  const streams = activeStreams();
  const task = selectedTask || { status: '', title: '', discussion: [] };
  const state = task.pilot;
  const phase = state && pilotPhases[state.phase];
  const actor = state && roleFor(state);
  const canStart = Boolean(task.id) && !state && ['neu', 'Fertig'].includes(task.status);
  let active = state?.status === 'running' && !state.pendingNote ? actor : null;
  if (!state && task.runHealth?.role === 'Codex') active = 'codex';
  if (!state && task.runHealth?.role === 'Claude') active = task.runHealth.stage === 'claude-review' ? 'claude-code' : 'claude';
  if (!active && task.discussionPending?.model) {
    active = /gpt|codex/i.test(task.discussionPending.model) ? 'codex' : 'claude';
  }
  const taskText = latestTaskText(task);
  const briefing = taskText?.replace(/\s+/g, ' ').trim() || '';
  const memory = [task.projectMemory, state?.evidence?.length ? state.evidence.join('\n') : ''];
  const retryBlocked = Date.parse(state?.failure?.retryAt) > Date.now();
  const signature = JSON.stringify([task.id, task.title, task.projectPath, task.status, briefing, memory, state, active, [...streams.keys()], availablePilot, task.statusReport?.at, retryBlocked]);
  const streamSignature = JSON.stringify([...streams]);
  if (renderPilot.signature === signature) {
    updateActivityRings(streams);
    if (renderPilot.streamSignature !== streamSignature) orbitalView?.setAgents(streams);
    renderPilot.streamSignature = streamSignature;
    return;
  }
  renderPilot.streamSignature = streamSignature;
  renderPilot.signature = signature;
  const draft = pilotActionsSlot.dataset.task === task.id ? pilotActionsSlot.querySelector('textarea')?.value : '';
  pilotActionsSlot.replaceChildren();
  pilotActionsSlot.dataset.task = task.id || '';
  const panel = document.createElement('section');
  panel.className = 'pilot-panel solar-system';
  panel.setAttribute('aria-label', 'Sonnensystem der Agenten');
  const tracks = document.createElement('div');
  tracks.className = 'solar-tracks';
  tracks.setAttribute('aria-hidden', 'true');
  const rearTracks = document.createElement('div');
  rearTracks.className = 'solar-tracks solar-tracks-rear';
  rearTracks.setAttribute('aria-hidden', 'true');
  for (const layer of [tracks, rearTracks]) {
    const canvas = document.createElement('canvas');
    canvas.className = 'solar-orbit-lines';
    layer.append(canvas);
  }
  panel.append(tracks, rearTracks);
  for (const [id, label] of Object.entries(pilotLabels)) {
    const orbit = document.createElement('div');
    orbit.className = 'solar-orbit';
    orbit.dataset.actor = id;
    orbit.classList.toggle('is-active', active === id);
    const planet = document.createElement('button');
    planet.type = 'button';
    planet.className = 'pilot-petal solar-planet';
    const planetName = document.createElement('span');
    planetName.className = 'planet-name';
    planetName.textContent = label;
    const dial = document.createElement('span');
    dial.className = 'planet-quota-divider';
    dial.setAttribute('aria-hidden', 'true');
    const legend = document.createElement('small');
    legend.className = 'planet-quota-legend';
    legend.setAttribute('aria-hidden', 'true');
    for (const window of ['5h', '7d']) {
      const label = document.createElement('span');
      label.dataset.quotaWindow = window;
      legend.append(label);
    }
    const resetDate = document.createElement('span');
    resetDate.className = 'planet-quota-reset';
    resetDate.hidden = true;
    legend.append(resetDate);
    const echo = document.createElement('span');
    echo.className = 'planet-activity-echo';
    echo.dataset.activity = ringActivity(streams.get(id));
    echo.setAttribute('aria-hidden', 'true');
    planet.append(dial, planetName, legend, echo);
    planet.dataset.actor = id;
    planet.classList.toggle('is-active', streams.has(id));
    if (streams.has(id)) queueMicrotask(() => triggerSonar(echo));
    const connection = availablePilot?.[id];
    const connectionStatus = connection?.status || (connection?.configured ? 'konfiguriert' : 'Status der Anbindung unbekannt');
    const pinned = state?.status !== 'done' && state?.models?.[id];
    planet.dataset.model = pinned || connection?.selection || connection?.model || '';
    planet.dataset.api = String(pinned ? String(pinned).startsWith('manual:') : Boolean(connection?.access));
    planet.dataset.label = [label, connection?.transport, modelTitle(planet.dataset.model),
      pinned && connection?.model && pinned !== connection.model && 'Nächster Schritt · ' + modelTitle(connection.model), connectionStatus].filter(Boolean).join(' · ');
    planet.setAttribute('aria-haspopup', 'dialog');
    planet.onclick = () => {
      const drawer = document.querySelector('#control-drawer');
      if (drawer.hidden) document.querySelector('#open-control').click();
      modelSection.open = true;
      modelRole.value = id;
      void showPlanetSettings(id);
    };
    applyPetalUsage(planet);
    tracks.append(orbit);
    panel.append(planet);
  }

  const center = document.createElement('div');
  center.className = 'solar-sun';
  center.setAttribute('aria-hidden', 'true');
  const contents = document.createElement('div');
  contents.className = 'solar-sun-content';
  const inner = document.createElement('div');
  inner.className = 'solar-sun-text';
  const heading = document.createElement('strong');
  heading.textContent = state?.topic || task.title || 'Keine Aufgabe';
  heading.title = heading.textContent;
  const summary = document.createElement('p');
  summary.className = 'solar-brief';
  summary.textContent = briefing.length > 150 ? briefing.slice(0, 147).replace(/\s+\S*$/, '') + '…' : briefing;
  summary.title = briefing;
  const status = document.createElement('div');
  status.className = 'solar-status';
  status.setAttribute('role', 'status');
  if (state && task.discussionPending) status.textContent = 'Codex · Beratung läuft';
  else if (state) {
    const counterpart = state.phase === 'planReview' ? roleFor(state, 'plan')
      : state.phase === 'codeReview' ? roleFor(state, 'implementation') : null;
    const ownership = counterpart ? `${pilotLabels[actor]} prüft ${state.phase === 'planReview' ? 'den Plan' : 'den Code'} von ${pilotLabels[counterpart]}`
      : `${phase[0]} · ${pilotLabels[actor]}`;
    status.textContent = state.status === 'running' && state.pendingNote
      ? 'Vermerk wird gespeichert'
      : `${pilotStatuses[state.status]} · ${ownership}`;
  } else {
    status.textContent = active ? `${pilotLabels[active]} arbeitet` : task.status;
  }
  const scope = [
    ['Neueste Aufgabe', taskText], ['Projektgedächtnis', memory[0]], ['Bestätigte Erkenntnisse', memory[1]],
    ['Aktueller Plan', state?.plan], ['Prüfbefund', state?.review], ['Ergebnis der Umsetzung', state?.result],
    ['Letzte Statusprüfung', task.statusReport?.text],
    ['Gespeicherter Plan', state?.noteFile],
    ['Unterbrechung', state?.status === 'paused' && pauseText(state)]
  ];
  inner.append(heading);
  if (briefing && briefing !== heading.textContent) inner.append(summary);
  if (status.textContent) inner.append(status);
  if (task.id) {
    const details = document.createElement('button');
    details.type = 'button';
    details.className = 'solar-memory';
    details.textContent = 'Projektgedächtnis';
    details.setAttribute('aria-haspopup', 'dialog');
    details.onclick = () => showMissionDetails('Aufgabe und Projektgedächtnis', scope);
    inner.append(details);
  }
  contents.append(inner);
  panel.append(center, contents);
  solarTrackObserver.disconnect();
  missionScene.replaceChildren(panel);
  solarMotion.then(module => { if (panel.isConnected) module.attach(panel); });
  solarSurfaces.then(surface => {
    if (surface && panel.isConnected) surface.mountRotatingSurfaces(panel, controlMoon);
  });
  maskSolarTracks(panel);
  const stopFallback = () => {
    cancelAnimationFrame(orbitCometFrame);
    resizeOrbitComets = undefined;
    panel.querySelectorAll('.solar-comets,.orbit-fallback').forEach(canvas => canvas.remove());
  };
  stopFallback();
  panel.addEventListener('orbital-fallback', () => mountOrbitComets(panel));
  panel.addEventListener('orbital-restored', stopFallback);
  orbitalModule.then(module => {
    if (!panel.isConnected) return;
    if (orbitalView) orbitalView.attach(panel, activeStreams());
    else if (module) orbitalView = module.mountOrbitalEngine(panel, activeStreams());
    if (!orbitalView) mountOrbitComets(panel);
  });
  solarTrackObserver.observe(panel);
  const project = document.querySelector('#mission-project');
  project.textContent = task.projectPath || '';
  project.title = task.projectPath || '';
  if ((!state && !canStart) || ['approval', 'decision', 'running'].includes(state?.status)) return;

  const controls = document.createElement('div');
  controls.className = 'pilot-actions';
  const topic = document.createElement('textarea');
  topic.rows = 2;
  topic.value = draft || '';
  topic.setAttribute('aria-label', 'Thema oder Entscheidung für den Pilotversuch');
  topic.placeholder = state?.status === 'done' ? 'Thema für den nächsten Arbeitsschritt' : 'Thema oder Korrektur für diesen Arbeitsschritt';
  const notice = document.createElement('output');
  notice.setAttribute('aria-live', 'polite');
  const autoRetry = document.createElement('input');
  autoRetry.type = 'checkbox';
  autoRetry.checked = state?.autoRetry || false;
  if (!state || state.status === 'done') {
    const autoLabel = document.createElement('label');
    autoLabel.append(autoRetry, ' Nach Nutzungslimit einmal automatisch fortsetzen');
    controls.append(topic, autoLabel, pilotActionButton(task, state ? 'Nächsten Pilotschritt planen' : 'Vierer-Pilot starten', 'start', notice, { topic, autoRetry }));
  } else if (state.status === 'paused') {
    const needsNarrowing = state.failure?.kind === 'context';
    if (needsNarrowing) {
      controls.append(pilotActionButton(task, 'Schritt verkleinern und neu planen', 'revise', notice));
    }
    const resume = pilotActionButton(task, 'Offenen Schritt fortsetzen', 'resume', notice, { disabled: retryBlocked });
    if (state.failure?.kind === 'review' && state.phase === 'codeReview') {
      const test = pilotActionButton(task, 'Docker-Tests und Review fortsetzen', 'test-review', notice);
      const testHelp = document.createElement('p');
      testHelp.className = 'pilot-action-help';
      testHelp.id = 'pilot-test-review-help';
      testHelp.textContent = 'Startet zuerst einen automatischen Test. Wenn er besteht, prüft der Agent den Code weiter.';
      test.setAttribute('aria-describedby', testHelp.id);
      const resumeHelp = document.createElement('p');
      resumeHelp.className = 'pilot-action-help';
      resumeHelp.id = 'pilot-resume-help';
      resumeHelp.textContent = 'Prüft direkt weiter. Wähle diesen Weg, wenn noch Fehler am Code korrigiert werden müssen.';
      resume.setAttribute('aria-describedby', resumeHelp.id);
      controls.append(test, testHelp, resume, resumeHelp);
    } else if (!needsNarrowing) {
      controls.append(resume);
    }
  }
  controls.append(notice);
  if (state?.status === 'paused') {
    const failure = document.createElement('p');
    failure.className = 'pilot-assignment';
    failure.dataset.kind = state.failure?.kind || 'stopped';
    failure.textContent = scope.at(-1)[1];
    pilotActionsSlot.append(failure);
  }
  pilotActionsSlot.append(controls);
}
function updateMoonStop(task) {
  const active = Boolean(task?.discussionPending) || (task?.pilot ? task.pilot.status === 'running' : task?.status === 'läuft');
  const stopping = Boolean(task && moonStop.dataset.stopping === task.id);
  moonStop.disabled = !active || stopping;
  moonStop.firstElementChild.textContent = stopping ? 'Stoppt …' : 'Stop';
  moonStop.title = active ? 'Laufenden Modellschritt anhalten.' : 'Es läuft gerade kein Modell.';
}
moonStop.onclick = async () => {
  const task = draw.selectedTask;
  if (!task || moonStop.disabled) return;
  moonStop.dataset.stopping = task.id;
  updateMoonStop(task);
  try { await request(`/api/tasks/${task.id}/stop`, {method:'POST'}); await draw(); }
  catch (error) { document.querySelector('#storage-status').textContent = error.message; }
  finally { delete moonStop.dataset.stopping; updateMoonStop(draw.selectedTask); }
};

function conversationSignature(task) {
  const decisions = (task.logs || []).filter(entry => entry.role === 'Deine Entscheidung');
  return JSON.stringify([task.title,task.description,task.projectMemory || '',task.reports || [],decisions,task.discussion || [],task.discussionPending || null,task.failureAdvice || null,task.status]);
}
const clearAgent = document.querySelector('#clear-agent');
let clearingAgent = false;
clearAgent.onclick = async () => {
  if (!window.confirm('Alle Aufgaben, Chats, Berichte und Laufprotokolle werden zuerst gesichert und dann aus dem Agenten entfernt. Projektdateien und Modelleeinstellungen bleiben erhalten. Agent leeren?')) return;
  const notice = document.querySelector('#storage-status');
  clearingAgent = true;
  clearAgent.disabled = true;
  notice.textContent = 'Verlauf wird gesichert und geleert …';
  try {
    await request('/api/tasks/reset-all', {method:'POST'});
    localStorage.removeItem('selectedChat');
    localStorage.removeItem('openedLinkedSteps');
    pilotChatDrafts.clear(); feedback.clear(); retries.clear();
    document.querySelector('#create').reset();
    document.querySelector('#chats').replaceChildren();
    await draw();
    openNewTask();
    notice.textContent = 'Verlauf gesichert. Der Agent ist bereit für eine neue Aufgabe.';
  } catch (error) {
    notice.textContent = error.message;
  } finally {
    clearingAgent = false;
    clearAgent.disabled = !document.querySelector('#chats').options.length;
  }
};

async function draw() {
  const list = await request('/api/tasks');
  clearAgent.disabled = clearingAgent || !list.length;
  const picker = document.querySelector('#chats');
  let selected = picker.value || localStorage.getItem('selectedChat');
  let openedChildren = [];
  try { openedChildren = JSON.parse(localStorage.getItem('openedLinkedSteps') || '[]'); } catch {}
  const linkedNextStep = list.find(item => item.originTaskId === selected && !openedChildren.includes(item.id) && ['läuft','Planfreigabe nötig','Entscheidung nötig'].includes(item.status));
  if (linkedNextStep) {
    selected = linkedNextStep.id;
    localStorage.setItem('selectedChat', selected);
    localStorage.setItem('openedLinkedSteps', JSON.stringify([...openedChildren, linkedNextStep.id].slice(-30)));
  }
  picker.replaceChildren(...list.map(t => { const option = new Option(shortTitle(t.title), t.id); option.title = t.title; return option; }));
  if (list.some(t => t.id === selected)) picker.value = selected;
  const task = list.find(t => t.id === picker.value);
  if (startQueuedOnLoad) {
    startQueuedOnLoad = false;
    if (task?.pilotStartRequested && !task.pilot) {
      try {
        await request(`/api/tasks/${task.id}/pilot`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'start-queued' })
        });
        return draw();
      } catch (error) {
        document.querySelector('#storage-status').textContent = `Vorbereiteter Start: ${error.message}`;
      }
    }
  }
  draw.selectedTask = task;
  renderPilot(task, list);
  updateMoonStop(task);
  for (const id of ['refresh', 'save-checkpoint', 'save-plan']) {
    const button = document.querySelector('#' + id);
    const checking = id === 'refresh' && (task?.statusCheckQueuedAt || task?.statusCheckPending);
    button.disabled = !task || button.dataset.saving === 'true' || Boolean(checking);
    if (id === 'refresh') button.firstElementChild.textContent = checking ? 'Prüft …' : 'Status';
  }
  const currentFeed = tasks.querySelector('.live-feed');
  if (task?.status === 'läuft' && tasks.dataset.chat === task.id && currentFeed && tasks.querySelector('.decision-window').hidden) {
    updateActivityPulse(tasks.querySelector('.card'), task);
    updateLiveFeed(currentFeed, task);
    renderLiveChanges(tasks.querySelector('.live-changes'), task);
    const currentStatus = tasks.querySelector('.status');
    if (currentStatus) renderStatus(currentStatus, task, 'Agent arbeitet');
    if (tasks.querySelector('.logs')?.dataset.contentSignature === conversationSignature(task)) return;
  }
  const signature = JSON.stringify(task);
  if (tasks.dataset.snapshot === signature) return;
  tasks.dataset.snapshot = signature;
  const oldFeed = tasks.querySelector('.logs');
  const selectedFile = tasks.dataset.chat === task?.id ? tasks.querySelector('.live-changes')?.dataset.selected : '';
  const follow = !oldFeed || tasks.dataset.chat !== task?.id || oldFeed.scrollHeight-oldFeed.scrollTop-oldFeed.clientHeight < 80;
  const position = oldFeed?.scrollTop || 0;
  tasks.dataset.chat = task?.id || '';
  tasks.replaceChildren();
  if (!list.length) { tasks.innerHTML='<p class="empty">Noch keine Aufgabe. Lege oben die erste an.</p>'; return; }
  if (task) {
    const node=template.content.cloneNode(true); const card=node.querySelector('.card');
    card.dataset.id = task.id;
    updateActivityPulse(card, task);
    card.querySelector('h3').textContent = shortTitle(task.title);
    card.querySelector('h3').title = task.title;
    card.querySelector('.path').textContent = task.projectPath;
    const logs = card.querySelector('.logs');
    const titles = {'claude-plan':'Planung','codex-plan-review':'Planprüfung','claude-plan-response':'Planabgleich','codex-plan-confirm':'Prüfung von Claudes Ergänzung','codex-implement':'Umsetzung','deepseek-implement':'Umsetzung','claude-review':'Prüfung'};
    const pendingReply = task.discussionPending ? {...task.discussionPending,text:task.discussionPending.text || 'Antwort wird erstellt …',pending:true} : null;
    const entries = [{role:'Du', at:task.createdAt, text:task.description || task.title}, ...reportsFor(task), ...(task.logs || []).filter(l=>l.role==='Deine Entscheidung'), ...(task.discussion || []), ...(pendingReply ? [pendingReply] : [])].sort((a,b)=>a.at.localeCompare(b.at));
    logs.dataset.contentSignature = conversationSignature(task);
    for (const entry of entries) {
      const message = document.createElement('div');
      message.className = 'message';
      if (['Du','Deine Entscheidung'].includes(entry.role)) message.classList.add('mine');
      if (entry.role === 'Beratung') message.classList.add('advisor-message');
      const speaker = [entry.role, entry.model || ''].join(' ');
      if (/claude|haiku|sonnet|opus/i.test(speaker)) message.classList.add('from-claude');
      if (/codex|gpt|deepseek/i.test(speaker)) message.classList.add('from-codex');
      if (entry.role === 'System') message.classList.add('system');
      if (entry.pilotActor) message.dataset.pilotActor = entry.pilotActor;
    const label = document.createElement('strong');
      label.textContent = [advisorNames[entry.advisorRole] || entry.role, entry.recipient && 'An ' + advisorNames[entry.recipient],
        entry.queuedAdvisor && 'Antwort vorgemerkt', titles[entry.stage],entry.model,entry.effort,new Date(entry.at).toLocaleTimeString('de-DE')].filter(Boolean).join(' · ');
      const content = document.createElement('div');
      const isReport = entry.pilotActor || entry.stage || ['Prüfung', 'Beratung'].includes(entry.role) ||
        (entry.role === 'System' && entry.text.startsWith('Docker-Test '));
      const brief = isReport && !entry.pending
        ? reportBrief(entry.text) || (entry.text.length > 420 ? olderReportBrief(entry) : '') : '';
      const collapseReport = Boolean(brief);
      const promptIsLong = entry.role === 'Du' && entry.at === task.createdAt && entry.text.length > 500;
      const promptContent = promptIsLong || collapseReport ? document.createElement('details') : content;
      if (collapseReport) {
        const summary = document.createElement('div');
        summary.textContent = brief;
        content.append(summary);
      }
      if (promptIsLong || collapseReport) {
        promptContent.className = 'prompt-details';
        const promptSummary = document.createElement('summary');
        promptSummary.textContent = collapseReport ? 'Vollständigen Bericht anzeigen' : 'Vollständigen Arbeitsauftrag anzeigen';
        promptContent.append(promptSummary);
      }
      for (const line of entry.text.replace(/^(WEITER|FERTIG|PLAN BESTÄTIGT|ÄNDERUNGSVORSCHLAG|KONSENS|NOCH OFFEN)\s*\n/i,'').split('\n')) {
        const row = document.createElement(/^#{1,6} /.test(line) ? 'h4' : 'div');
        row.textContent = line.replace(/^#{1,6} /,'').replace(/\*\*(.+?)\*\*/g,'$1') || '\u00a0';
        promptContent.append(row);
      }
      if (promptIsLong || collapseReport) content.append(promptContent);
      message.append(label, content);
      if ((entry.pilotActor || ['Claude','Codex','DeepSeek Flash','Prüfung','Beratung'].includes(entry.role)) && entry.text) {
        const copy = document.createElement('button');
        copy.type = 'button'; copy.className = 'copy-report'; copy.textContent = 'Kopieren';
        copy.onclick = async () => {
          try {
            await navigator.clipboard.writeText(entry.text);
            copy.textContent = 'Kopiert';
            setTimeout(() => { copy.textContent = 'Kopieren'; }, 1400);
          } catch { copy.textContent = 'Kopieren nicht möglich'; }
        };
        message.append(copy);
      }
      logs.append(message);
    }
    updateLiveFeed(card.querySelector('.live-feed'), task);
    const changesPanel = card.querySelector('.live-changes');
    if (selectedFile) changesPanel.dataset.selected = selectedFile;
    renderLiveChanges(changesPanel, task, Boolean(selectedFile));
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = 'Arbeitsschritte und technische Details';
    const trace = document.createElement('pre');
    trace.style.whiteSpace = 'pre-wrap';
    trace.style.overflowWrap = 'anywhere';
    trace.textContent = [...(task.logs || [])].reverse().map(l => l.role + ' · ' + l.text).join('\n\n');
    details.append(summary, trace);
    details.open = Boolean(draw.openLogs?.has(task.id));
    details.ontoggle = () => {
      draw.openLogs ??= new Set();
      if (details.open) draw.openLogs.add(task.id); else draw.openLogs.delete(task.id);
    };
    card.append(details);
    card.querySelectorAll('[data-stage]').forEach(button => button.remove());
    const start = document.createElement('button');
    start.textContent = ['Gestoppt','Fehler'].includes(task.status) ? 'Vorgang fortsetzen' : 'Vorgang starten';
    start.className = 'purple-action';
    start.hidden = false;
    start.disabled = ['läuft','Fertig','Entscheidung nötig','Planfreigabe nötig'].includes(task.status);
    start.title = task.status === 'Fertig'
      ? 'Dieser Vorgang ist abgeschlossen. Mit Clear kannst du einen neuen Vorgang vorbereiten.'
      : task.status === 'Planfreigabe nötig'
        ? 'Prüfe den Plan und bestätige ihn mit dem Knopf „Starten“ im Planfreigabefeld.'
        : task.status === 'Entscheidung nötig'
          ? 'Zuerst die offene Entscheidung beantworten.'
          : task.status === 'läuft' ? 'Der Vorgang läuft bereits.' : '';
    start.onclick = async () => {
      start.disabled = true;
      try {
        if (['Gestoppt','Fehler'].includes(task.status)) {
          await request('/api/tasks/'+task.id+'/resume',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({message:'Setze am unterbrochenen Arbeitsschritt fort. Prüfe den gespeicherten Stand und die offenen Prüfungen.'})});
        } else await request('/api/tasks/'+task.id+'/run',{method:'POST'});
        await draw();
      }
      catch(error){alert(error.message); start.disabled=false;}
    };
    if (task.status === 'Fehler' && task.resumeStage && ['configuration','connection','error'].includes(task.failureAdvice?.kind)) {
      const repair = document.createElement('button');
      repair.type = 'button';
      repair.className = 'purple-action';
      repair.textContent = 'Beheben und fortsetzen';
      repair.title = 'Gibt die technische Reparatur und anschließende Fortsetzung frei.';
      repair.onclick = async () => {
        repair.disabled = true;
        try {
          await request('/api/tasks/'+task.id+'/repair', {method:'POST'});
          await draw();
        } catch (error) {
          repair.textContent = 'Start fehlgeschlagen: ' + error.message;
          repair.disabled = false;
        }
      };
      card.querySelector('.buttons').prepend(repair);
    }
    card.querySelector('.buttons').prepend(start);
    const consult = document.createElement('button');
    consult.type = 'button';
    consult.className = 'purple-action';
    consult.textContent = 'Beratung';
    consult.disabled = task.status === 'läuft' || Boolean(task.discussionPending);
    consult.onclick = async () => {
      consult.disabled = true;
      try { await request(`/api/tasks/${task.id}/consult`, {method:'POST'}); await draw(); }
      catch(error) { alert(error.message); consult.disabled = false; await draw(); }
    };
    renderStatus(card.querySelector('.status'), task, task.status);
    card.querySelector('.buttons').append(consult);
    renderDecisionWindow(card, task);
    const advisor = card.querySelector('.advisor-form');
    const advisorPanel = card.querySelector('.advisor');
    const modelSelect = advisor.elements.model;
    if (task.pilot) modelSelect.add(new Option('Vierer-Ablauf', 'workflow'), 0);
    modelSelect.value = advisorSelections.get(task.id) || (task.pilot ? 'workflow' : 'claude');
    const colorAdvisor = () => {
      advisorPanel.classList.toggle('model-claude', claudeRecipient(modelSelect.value));
      advisorPanel.classList.toggle('model-codex', !claudeRecipient(modelSelect.value));
    };
    modelSelect.onchange = () => { advisorSelections.set(task.id, modelSelect.value); colorAdvisor(); };
    const composer = advisor.elements.message;
    const output = advisor.querySelector('output');
    output.setAttribute('role', 'status');
    const info = feedback.get(task.id);
    output.textContent = info?.text || '';
    output.dataset.error = String(Boolean(info?.error));
    advisor.noValidate = true;
    advisor.querySelector('button').disabled = sending.has(task.id);
    composer.value = pilotChatDrafts.get(task.id) || '';
    composer.oninput = () => pilotChatDrafts.set(task.id, composer.value);
    if (task.pilot) {
      advisorPanel.classList.add('pilot-composer');
      advisorPanel.querySelector('p').textContent = 'Wähle eine Rolle für eine direkte Nachricht oder den Vierer-Ablauf für Arbeitsaufträge und Klarstellungen.';
      composer.placeholder = task.pilot.failure?.kind === 'context'
        ? 'Kleineren Teilschritt hier eingeben, dann oben neu planen' : task.pilot.status === 'running' ? 'Klarstellung für den laufenden Auftrag' : 'Frage stellen oder Auftrag senden · „weiter“ setzt die Arbeit fort';
      const progress = document.createElement('div');
      progress.className = 'pilot-progress';
      progress.textContent = pilotProgress(task);
      advisorPanel.prepend(progress);
    }
    colorAdvisor();
    composer.onkeydown = event => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        if (!event.repeat && !sending.has(task.id)) advisor.requestSubmit();
      }
    };
    advisor.onsubmit = async event => {
      event.preventDefault();
      if (sending.has(task.id)) return;
      const button = advisor.querySelector('button');
      const values = Object.fromEntries(new FormData(advisor));
      if (task.pilot) {
        values.directRecipient = values.model !== 'workflow';
        if (!values.directRecipient) values.model = 'codex';
      }
      const draft = composer.value;
      values.message = draft.trim();
      if (!values.message || values.message.length > 20000) {
        inform(task.id, values.message ? 'Die Nachricht ist zu lang (maximal 20.000 Zeichen).' : 'Bitte gib eine Nachricht ein.', true);
        return;
      }
      sending.add(task.id);
      button.disabled = true;
      inform(task.id, 'Nachricht wird übermittelt …');
      const previous = retries.get(task.id);
      values.messageId = previous?.draft === draft ? previous.messageId : crypto.randomUUID();
      retries.set(task.id, { draft, messageId: values.messageId });
      if (task.pilot) {
        inform(task.id, task.pilot.status === 'running' ? 'Klarstellung wird übermittelt …' : 'Nachricht wird verarbeitet …');
        try {
          const reply = await request(`/api/tasks/${task.id}/chat`, { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(values) });
          if (task.pilot.failure?.kind !== 'context' || reply.action !== 'advice') retries.delete(task.id);
          if (reply.saved) document.querySelector('#storage-status').textContent = reply.path;
          if (pilotChatDrafts.get(task.id) === draft && (task.pilot.failure?.kind !== 'context' || reply.action !== 'advice')) {
            pilotChatDrafts.delete(task.id);
            composer.value = '';
          }
          const receipts = {
            handoff: 'Die Beratung hat die Korrektur an die Umsetzung übergeben.',
            advice: 'Beratung beantwortet. Die Antwort steht im Chat.',
            resume: 'Nachricht angekommen. Arbeit am offenen Schritt gestartet.',
            revise: 'Teilschritt angenommen. Planung gestartet.',
            start: 'Neuer Auftrag angenommen. Planung gestartet.',
            queue: 'Nachricht angekommen. Übergabe beim nächsten Modellaufruf.',
            'queued-advice': 'Frage vorgemerkt. Die gewählte Rolle antwortet nach dem laufenden Schritt.',
            received: 'Diese Nachricht ist bereits angekommen.'
          };
          inform(task.id, reply.saved ? 'Gesichert.' : receipts[reply.action] || 'Nachricht angekommen.');
        } catch (error) { inform(task.id, error.message, true); }
        finally {
          sending.delete(task.id);
          button.disabled = false;
          tasks.dataset.snapshot = '';
          await draw().catch(error => inform(task.id, 'Statusabruf fehlgeschlagen. ' + error.message, true));
        }
        return;
      }
      const chatFeed=tasks.querySelector('.logs');
      appendChatBubble(chatFeed,'Du',values.message,['mine']);
      const pendingClasses=['advisor-message',claudeRecipient(modelSelect.value)?'from-claude':'from-codex'];
      appendChatBubble(chatFeed,advisorNames[modelSelect.value],'Antwort wird erstellt …',pendingClasses);
      const chatPanel=card.querySelector('.conversation-panel');
      const activityClass=claudeRecipient(modelSelect.value)?'model-active-claude':'model-active-codex';
      chatPanel.classList.remove('model-active-claude','model-active-codex');
      chatPanel.classList.add(activityClass);
      chatPanel.dataset.activeModel=advisorNames[modelSelect.value];
      try {
        const reply = await request(`/api/tasks/${task.id}/chat`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(values)});
        if (reply.saved) document.querySelector('#storage-status').textContent = reply.path;
        retries.delete(task.id);
        if (pilotChatDrafts.get(task.id) === draft) pilotChatDrafts.delete(task.id);
        inform(task.id, reply.action === 'handoff' ? 'Korrektur an Codex übergeben.' : 'Nachricht angekommen.');
      }
      catch(error) { inform(task.id, error.message, true); }
      finally {
        chatPanel.classList.remove('model-active-claude','model-active-codex');
        chatPanel.removeAttribute('data-active-model');
        sending.delete(task.id);
        button.disabled = false;
        tasks.dataset.snapshot = '';
        await draw().catch(error => inform(task.id, error.message, true));
      }
    };
    if (task.pilot) {
      card.querySelector('.buttons').hidden = true;
    }
    tasks.append(node);
    logs.scrollTop = follow ? logs.scrollHeight : position;
  }
}
document.querySelector('#chats').onchange = e => { localStorage.setItem('selectedChat',e.target.value); draw(); };
document.querySelector('#chooseFolder').onclick=async event=>{
  const button=event.currentTarget, status=document.querySelector('#folderStatus');
  button.disabled=true; status.textContent='Ordnerauswahl wird geöffnet …';
  try {
    const result=await request('/api/select-folder',{method:'POST'});
    if(result.manual){document.querySelector('[name=projectPath]').focus();status.textContent='Bitte den vollständigen Ordnerpfad eingeben.';}
    else if(result.path){document.querySelector('[name="projectPath"]').value=result.path;status.textContent='Ausgewählt: '+result.path;}
    else status.textContent='Keine Auswahl geändert.';
  } catch(error){status.textContent='Ordnerauswahl fehlgeschlagen: '+error.message;}
  finally{button.disabled=false;}
};
document.querySelector('#create').onsubmit=async e=>{
  e.preventDefault();
  const form = e.currentTarget;
  const submit=form.querySelector('.start-task'); submit.disabled=true; submit.textContent='Aufgabe wird angelegt …';
  try {
    const created=await request('/api/tasks',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(Object.fromEntries(new FormData(form)))});
    localStorage.setItem('selectedChat',created.id);
    document.querySelector('#chats').replaceChildren();
    await draw();
    form.reset();
    document.querySelector('#folderStatus').textContent = '';
    newTaskDialog.close();
  } catch(err) { alert(err.message); await draw(); }
  finally { submit.disabled=false; submit.textContent='Aufgabe anlegen'; }
};
const statusButton = document.querySelector('#refresh');
statusButton.onclick = async () => {
  const task = draw.selectedTask;
  if (!task || statusButton.disabled) return;
  statusButton.disabled = true;
  statusButton.dataset.saving = 'true';
  statusButton.firstElementChild.textContent = 'Prüft …';
  const output = document.querySelector('#storage-status');
  output.textContent = '';
  try {
    const result = await request(`/api/tasks/${task.id}/audit`, { method:'POST' });
    if (!result.queued) output.textContent = 'Statusbericht im Chat und im Projektgedächtnis.';
  } catch (error) { output.textContent = error.message; }
  finally { delete statusButton.dataset.saving; statusButton.disabled = false; await draw(); await refreshPilotUsage(); }
};
for (const [id, kind] of [['save-checkpoint', 'checkpoint'], ['save-plan', 'pause']]) {
  const button = document.querySelector('#' + id);
  button.onclick = async () => {
    const task = document.querySelector('#chats').value;
    if (!task) return;
    const output = document.querySelector('#storage-status');
    button.disabled = true;
    button.dataset.saving = 'true';
    output.textContent = kind === 'checkpoint' ? 'Arbeitsstand wird gesichert …' : 'Fortsetzungspunkt wird gespeichert …';
    try {
      const saved = await request(`/api/tasks/${task}/save`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind })
      });
      output.textContent = (kind === 'checkpoint' ? 'Sicherung erstellt: ' : 'Fortsetzungspunkt gespeichert: ') + saved.path;
      await draw();
    } catch (error) { output.textContent = error.message; }
    finally { delete button.dataset.saving; button.disabled = !document.querySelector('#chats').value; }
  };
}
request('/api/models').then(({ manualModels = [] }) => {
  manualModelLabels = new Map(manualModels.map(m => [m.key, m.model + ' · ' + m.provider + (m.baseUrl ? ' · ' + new URL(m.baseUrl).host : '')]));
}).catch(() => {});
request('/api/pilot').then(async configuration => {
  availablePilot = configuration;
  tasks.dataset.snapshot = '';
  await draw();
  await refreshPilotUsage();
}).catch(() => {});
setInterval(refreshPilotUsage, 30_000);
const initialArt = Promise.allSettled(['/assets/stars-background.jpg', '/assets/sun-sdo.jpg', '/assets/earth-background.jpg'].map(src => {
  const image = new Image();
  image.src = src;
  return image.decode();
}));
const interfaceReady = document.readyState === 'loading'
  ? new Promise(resolve => document.addEventListener('DOMContentLoaded', resolve, { once: true })) : Promise.resolve();
draw().then(() => Promise.allSettled([solarMotion, orbitalModule, solarSurfaces, initialArt, document.fonts.ready, interfaceReady]))
  .catch(() => {})
  .finally(() => window.revealControlCenter?.());
refreshServiceStatus(); setInterval(refreshServiceStatus, 2000); setInterval(async () => {
  const editing=document.querySelector(".decision-window:focus-within,.advisor-form:focus-within,.pilot-actions:focus-within,#create:focus-within");
  if (!editing) return draw().catch(() => {});
  try {
    const list=await request('/api/tasks'); const selected=document.querySelector('#chats').value; const task=list.find(item=>item.id===selected);
    if (task?.pilot) {
      renderPilot(task, list);
      updateMoonStop(task);
      const progress = tasks.querySelector('.pilot-progress');
      if (progress) progress.textContent = pilotProgress(task);
      if (task.pilot.status !== draw.selectedTask?.pilot?.status) return draw();
    }
    if (task?.discussionPending) return draw();
    const feed=document.querySelector('.live-feed');
    const status=document.querySelector('.card .status');
    if (task?.status === 'läuft' && status) renderStatus(status, task, 'Agent arbeitet');
    if (task && feed) {
      updateLiveFeed(feed, task);
      renderLiveChanges(document.querySelector('.live-changes'), task, true);
    }
  } catch {}
}, 1000);
