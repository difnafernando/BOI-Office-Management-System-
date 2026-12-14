const AUTH_KEY = 'ivs_auth';
  const DATA_KEY = 'ivs_data';
  const DB_URL_KEY = 'ivs_db_url';
  const GEMINI_KEY_STORAGE = 'ivs_gemini_key';
  const UNITS = [
    {key:'visa', label:'Visa Unit'},
    {key:'documentation', label:'Documentation Unit'},
    {key:'verification', label:'Verification Unit'}
  ];
  const TASKS_PER_UNIT = 13;

  let activeUnit = 'visa';
  let data = null;
  let pollTimer = null;
  const openStepNotes = new Set(); // keys "unit:taskIdx:stepIdx" currently expanded

  // ---------- Normalization (defends against Firebase dropping empty fields) ----------
  function normalizeStep(s){
    if(typeof s === 'string'){
      // old format from before rich notes existed - keep the text, nothing else
      return { text: s, notesHtml: '', photos: [] };
    }
    return {
      text: (s && typeof s.text === 'string') ? s.text : '',
      notesHtml: (s && typeof s.notesHtml === 'string') ? s.notesHtml : '',
      photos: (s && Array.isArray(s.photos)) ? s.photos : []
    };
  }
  function stripHtmlToText(html){
    const div = document.createElement('div');
    div.innerHTML = html || '';
    div.querySelectorAll('li').forEach(li => { li.textContent = '- ' + li.textContent; });
    div.querySelectorAll('br,p,div,li').forEach(el => el.insertAdjacentText('afterend', '\n'));
    return (div.textContent || '').replace(/\n{3,}/g,'\n\n').trim();
  }
  function normalizeNotepad(n){
    return {
      html: (n && typeof n.html === 'string') ? n.html : '',
      photos: (n && Array.isArray(n.photos)) ? n.photos : []
    };
  }
  function normalizeTask(t){
    return {
      title: (t && typeof t.title === 'string') ? t.title : '',
      intro: normalizeNotepad(t && t.intro),
      responsibilities: normalizeNotepad(t && t.responsibilities),
      tools: normalizeNotepad(t && t.tools),
      steps: (t && Array.isArray(t.steps)) ? t.steps.map(normalizeStep) : [],
      comments: (t && Array.isArray(t.comments)) ? t.comments : [],
      attachments: (t && Array.isArray(t.attachments)) ? t.attachments : [],
      updated: (t && t.updated) ? t.updated : null
    };
  }
  function normalizeDataset(d){
    const out = {};
    UNITS.forEach(u => {
      const arr = (d && Array.isArray(d[u.key])) ? d[u.key] : [];
      const length = Math.max(arr.length, TASKS_PER_UNIT);
      out[u.key] = [];
      for(let i=0;i<length;i++){
        out[u.key].push(normalizeTask(arr[i]));
      }
    });
    return out;
  }
  function mergeTask(lt, rt){
    // Title/steps: best-effort, whichever side saved more recently.
    let title = lt.title, steps = lt.steps, intro = lt.intro,
        responsibilities = lt.responsibilities, tools = lt.tools;
    if(rt.updated && (!lt.updated || new Date(rt.updated) > new Date(lt.updated))){
      title = rt.title; steps = rt.steps; intro = rt.intro;
      responsibilities = rt.responsibilities; tools = rt.tools;
    }
    // Comments and attachments are additive - always combine both sides so
    // one computer's refresh can never erase what another computer added.
    const commentKey = c => (c.date||'') + '|' + (c.text||'');
    const seenC = new Set();
    const comments = [];
    [...lt.comments, ...rt.comments].forEach(c => {
      const k = commentKey(c);
      if(!seenC.has(k)){ seenC.add(k); comments.push(c); }
    });
    comments.sort((a,b) => new Date(a.date||0) - new Date(b.date||0));

    const attKey = a => (a.name||'') + '|' + (a.added||'');
    const seenA = new Set();
    const attachments = [];
    [...lt.attachments, ...rt.attachments].forEach(a => {
      const k = attKey(a);
      if(!seenA.has(k)){ seenA.add(k); attachments.push(a); }
    });

    const ltT = lt.updated ? new Date(lt.updated).getTime() : 0;
    const rtT = rt.updated ? new Date(rt.updated).getTime() : 0;
    const updated = (ltT||rtT) ? new Date(Math.max(ltT,rtT)).toISOString() : null;

    return { title, intro, responsibilities, tools, steps, comments, attachments, updated };
  }

  function mergeDatasets(local, remote){
    const nl = normalizeDataset(local);
    if(!remote) return nl;
    const nr = normalizeDataset(remote);
    const merged = {};
    UNITS.forEach(u=>{
      const length = Math.max(nl[u.key].length, nr[u.key].length);
      merged[u.key] = [];
      for(let i=0;i<length;i++){
        const lt = nl[u.key][i] || normalizeTask(null);
        const rt = nr[u.key][i] || normalizeTask(null);
        merged[u.key].push(mergeTask(lt, rt));
      }
    });
    return merged;
  }

  function blankTask(){
    return normalizeTask(null);
  }
  function freshDataset(){
    const fresh = {};
    UNITS.forEach(u => { fresh[u.key] = Array.from({length:TASKS_PER_UNIT}, blankTask); });
    return fresh;
  }

  function addTask(){
    logAction('Added a new task slot', UNITS.find(x=>x.key===activeUnit).label);
    data[activeUnit].push(blankTask());
    saveLocalData();
    pushRemoteData();
    renderTasks();
  }

  function initStorage(){
    if(!localStorage.getItem(AUTH_KEY)){
      localStorage.setItem(AUTH_KEY, JSON.stringify({user:'IVSBOI', pass:'IVS123'}));
    }
    if(!localStorage.getItem(DATA_KEY)){
      localStorage.setItem(DATA_KEY, JSON.stringify(freshDataset()));
    }
  }

  // PASTE YOUR FIREBASE DATABASE URL BETWEEN THE QUOTES BELOW (one time only).
  // Example: 'https://yourproject-default-rtdb.firebaseio.com'
  const DEFAULT_DB_URL = (window.IVS_CONFIG && window.IVS_CONFIG.firebaseUrl) || '';

  function getDbUrl(){
    return (localStorage.getItem(DB_URL_KEY) || DEFAULT_DB_URL || '').trim().replace(/\/+$/,'');
  }
  function getGeminiKey(){
    return (localStorage.getItem(GEMINI_KEY_STORAGE) || '').trim();
  }

  function loadLocalData(){
    data = normalizeDataset(JSON.parse(localStorage.getItem(DATA_KEY)));
  }
  function saveLocalData(){
    localStorage.setItem(DATA_KEY, JSON.stringify(data));
  }
  function getAuth(){
    return JSON.parse(localStorage.getItem(AUTH_KEY));
  }
  function saveLocalAuth(auth){
    localStorage.setItem(AUTH_KEY, JSON.stringify(auth));
  }

  // ---------- Remote (Firebase Realtime Database REST) ----------
  async function remoteGet(path){
    const base = getDbUrl();
    if(!base) throw new Error('not configured');
    const res = await fetch(base + '/' + path + '.json');
    if(!res.ok) throw new Error('bad response ' + res.status);
    return await res.json();
  }
  async function remotePut(path, obj){
    const base = getDbUrl();
    if(!base) throw new Error('not configured');
    const res = await fetch(base + '/' + path + '.json', {
      method:'PUT',
      headers:{'Content-Type':'application/json'},
      body: JSON.stringify(obj)
    });
    if(!res.ok) throw new Error('bad response ' + res.status);
    return await res.json();
  }

  function setStatus(kind, text){
    const dot = document.getElementById('statusDot');
    const label = document.getElementById('statusText');
    if(!dot || !label) return;
    dot.className = 'status-dot' + (kind ? ' ' + kind : '');
    label.textContent = text;
  }

  async function pullRemoteData(silent){
    const base = getDbUrl();
    if(!base){
      setStatus('warn', 'Not connected to shared storage - saved on this computer only. Use "Shared storage setup" to connect all desktops.');
      return;
    }
    try{
      const [remoteDataRaw, remoteAuth, remoteSettings] = await Promise.all([
        remoteGet('data'), remoteGet('auth'), remoteGet('settings')
      ]);
      data = mergeDatasets(data, remoteDataRaw);
      saveLocalData();
      await remotePut('data', data);
      if(remoteAuth){
        saveLocalAuth(remoteAuth);
      } else if(!silent){
        await remotePut('auth', getAuth());
      }
      if(remoteSettings && remoteSettings.geminiKey){
        localStorage.setItem(GEMINI_KEY_STORAGE, remoteSettings.geminiKey);
      } else if(!silent && getGeminiKey()){
        await remotePut('settings', { geminiKey: getGeminiKey() });
      }
      setStatus('ok', 'Connected - shared across all desktops. Last refreshed ' + new Date().toLocaleTimeString());
    }catch(e){
      setStatus('error', 'Could not reach shared storage - showing last saved copy on this computer.');
    }
  }

  // touched (optional): {unit, idx} of the task that was just edited, so the
  // shared database's own clock stamps it - not this computer's clock. This
  // avoids one computer's saved edit getting overwritten by an older edit
  // from a computer whose system clock happens to be a little ahead.
  async function pushRemoteData(touched){
    const base = getDbUrl();
    if(!base) return;
    try{
      let payload = data;
      if(touched && data[touched.unit] && data[touched.unit][touched.idx]){
        payload = JSON.parse(JSON.stringify(data));
        payload[touched.unit][touched.idx].updated = { '.sv': 'timestamp' };
      }
      const resolved = await remotePut('data', payload);
      if(touched && resolved && resolved[touched.unit] && resolved[touched.unit][touched.idx]){
        const rUpd = resolved[touched.unit][touched.idx].updated;
        if(typeof rUpd === 'number'){
          data[touched.unit][touched.idx].updated = new Date(rUpd).toISOString();
          saveLocalData();
        }
      }
      setStatus('ok', 'Connected - shared across all desktops. Saved ' + new Date().toLocaleTimeString());
    }catch(e){
      setStatus('error', 'Saved on this computer, but could not reach shared storage to sync it.');
    }
  }

  async function pushRemoteAuth(auth){
    const base = getDbUrl();
    if(!base) return;
    try{ await remotePut('auth', auth); }catch(e){ /* keep local copy regardless */ }
  }

  function manualRefresh(){
    setStatus('', 'Refreshing...');
    pullRemoteData(false).then(() => { if(document.getElementById('mainScreen').classList.contains('active')) renderTasks(); });
  }

  function startPolling(){
    if(pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(() => {
      if(document.getElementById('mainScreen').classList.contains('active')){
        pullRemoteData(true).then(renderTasks);
      }
    }, 20000);
  }

  // ---------- Users & activity log ----------
  const LOG_KEY = 'ivs_log_local';
  let currentUser = '';
  let isAdmin = false;

  function getUsers(auth){
    const u = auth && auth.users;
    return Array.isArray(u) ? u : Object.values(u || {});
  }
  function taskLabel(idx){
    const t = data[activeUnit][idx];
    const unit = UNITS.find(x=>x.key===activeUnit).label;
    return 'Task ' + (idx+1) + ' (' + unit + ')' + (t && t.title ? ' "' + t.title + '"' : '');
  }
  async function logAction(action, detail){
    const entry = { t:new Date().toISOString(), u:currentUser || 'unknown', a:action, d:detail || '' };
    const base = getDbUrl();
    try{
      if(!base) throw new Error('local');
      const res = await fetch(base + '/log.json', {method:'POST', body:JSON.stringify(entry)});
      if(!res.ok) throw new Error('bad');
    }catch(e){
      const arr = JSON.parse(localStorage.getItem(LOG_KEY) || '[]');
      arr.push(entry);
      localStorage.setItem(LOG_KEY, JSON.stringify(arr.slice(-500)));
    }
  }
  let logEntries = [];
  async function openLog(){
    let remote = [];
    try{ const r = await remoteGet('log'); remote = r ? Object.values(r) : []; }catch(e){}
    const local = JSON.parse(localStorage.getItem(LOG_KEY) || '[]');
    logEntries = [...remote, ...local].sort((a,b)=> new Date(b.t) - new Date(a.t));
    const sel = document.getElementById('logFilter');
    const prev = sel.value;
    sel.innerHTML = '';
    const all = document.createElement('option'); all.value=''; all.textContent='Everyone'; sel.appendChild(all);
    [...new Set(logEntries.map(e=>e.u))].forEach(n=>{ const o=document.createElement('option'); o.value=n; o.textContent=n; sel.appendChild(o); });
    sel.value = prev;
    renderLog();
    document.getElementById('logModal').classList.add('active');
  }
  function renderLog(){
    const f = document.getElementById('logFilter').value;
    const body = document.getElementById('logBody');
    body.innerHTML = '';
    const rows = logEntries.filter(e => !f || e.u === f);
    if(!rows.length){ body.innerHTML = '<tr><td colspan="3">No activity recorded yet.</td></tr>'; return; }
    rows.forEach(e=>{
      const tr = document.createElement('tr');
      [new Date(e.t).toLocaleString(), e.u, e.a + (e.d ? ' - ' + e.d : '')].forEach(txt=>{
        const td = document.createElement('td'); td.textContent = txt; tr.appendChild(td);
      });
      body.appendChild(tr);
    });
  }
  function closeLog(){ document.getElementById('logModal').classList.remove('active'); }

  function renderUsers(){
    const list = document.getElementById('userList');
    list.innerHTML = '';
    const users = getUsers(getAuth());
    if(!users.length){ list.textContent = 'No staff users yet.'; return; }
    users.forEach((u,i)=>{
      const row = document.createElement('div'); row.className = 'user-row';
      const name = document.createElement('span'); name.textContent = u.user;
      const rm = document.createElement('button'); rm.className = 'btn danger small'; rm.textContent = 'Remove';
      rm.onclick = () => {
        if(!confirm('Remove user "' + u.user + '"?')) return;
        const auth = getAuth(); const arr = getUsers(auth); arr.splice(i,1); auth.users = arr;
        saveLocalAuth(auth); pushRemoteAuth(auth); logAction('Removed user', u.user); renderUsers();
      };
      row.appendChild(name); row.appendChild(rm); list.appendChild(row);
    });
  }
  function openUsers(){
    document.getElementById('usersMsg').textContent = '';
    document.getElementById('nuUser').value = ''; document.getElementById('nuPass').value = '';
    renderUsers();
    document.getElementById('usersModal').classList.add('active');
  }
  function closeUsers(){ document.getElementById('usersModal').classList.remove('active'); }
  function addUser(){
    const u = document.getElementById('nuUser').value.trim();
    const p = document.getElementById('nuPass').value;
    const msg = document.getElementById('usersMsg');
    const auth = getAuth(); const arr = getUsers(auth);
    msg.style.color = 'var(--danger)';
    if(!u || !p){ msg.textContent = 'Enter both a user ID and a password.'; return; }
    if(u.toLowerCase() === auth.user.toLowerCase() || arr.some(x=>x.user.toLowerCase()===u.toLowerCase())){ msg.textContent = 'That user ID already exists.'; return; }
    arr.push({user:u, pass:p}); auth.users = arr;
    saveLocalAuth(auth); pushRemoteAuth(auth); logAction('Added user', u);
    document.getElementById('nuUser').value = ''; document.getElementById('nuPass').value = '';
    msg.style.color = 'var(--success)'; msg.textContent = 'User added. They can sign in on any connected desktop.';
    renderUsers();
  }

  // ---------- Login / logout ----------
  async function handleLogin(){
    const user = document.getElementById('loginUser').value.trim();
    const pass = document.getElementById('loginPass').value;
    const errEl = document.getElementById('loginError');

    const base = getDbUrl();
    if(base){
      try{
        const remoteAuth = await remoteGet('auth');
        if(remoteAuth) saveLocalAuth(remoteAuth);
      }catch(e){ /* fall back to local copy below */ }
    }

    const auth = getAuth();
    let matched = null;
    if(user === auth.user && pass === auth.pass) matched = {name:auth.user, admin:true};
    else { const m = getUsers(auth).find(x => x.user === user && x.pass === pass); if(m) matched = {name:m.user, admin:false}; }
    if(matched){
      currentUser = matched.name; isAdmin = matched.admin;
      document.querySelectorAll('.admin-only').forEach(b => b.style.display = isAdmin ? 'block' : 'none');
      logAction('Signed in', '');
      errEl.textContent = '';
      document.getElementById('loginScreen').classList.remove('active');
      document.getElementById('mainScreen').classList.add('active');
      document.getElementById('loginPass').value = '';
      loadLocalData();
      setStatus('', 'Checking connection...');
      await pullRemoteData(false);
      switchUnit('visa');
      startPolling();
      document.getElementById('askFab').style.display = 'flex';
    } else {
      errEl.textContent = 'Incorrect user ID or password.';
    }
  }

  function handleLogout(){
    logAction('Signed out', '');
    if(pollTimer) clearInterval(pollTimer);
    document.getElementById('mainScreen').classList.remove('active');
    document.getElementById('loginScreen').classList.add('active');
    document.getElementById('loginUser').value = '';
    document.getElementById('loginPass').value = '';
    document.getElementById('askFab').style.display = 'none';
  }

  // ---------- Settings ----------
  function openSettings(){
    document.getElementById('settingsMsg').textContent = '';
    document.getElementById('curPass').value = '';
    document.getElementById('newUser').value = '';
    document.getElementById('newPass').value = '';
    document.getElementById('settingsModal').classList.add('active');
  }
  function closeSettings(){
    document.getElementById('settingsModal').classList.remove('active');
  }
  function saveSettings(){
    const auth = getAuth();
    const cur = document.getElementById('curPass').value;
    const msgEl = document.getElementById('settingsMsg');
    const rec = isAdmin ? auth : getUsers(auth).find(x => x.user === currentUser);
    if(!rec || cur !== rec.pass){
      msgEl.style.color = 'var(--danger)';
      msgEl.textContent = 'Current password is incorrect.';
      return;
    }
    const newUser = document.getElementById('newUser').value.trim();
    const newPass = document.getElementById('newPass').value;
    if(newUser) { rec.user = newUser; currentUser = newUser; }
    if(newPass) rec.pass = newPass;
    if(!isAdmin){ const arr = getUsers(auth); arr[arr.findIndex(x=>x.user===rec.user)] = rec; auth.users = arr; }
    logAction('Changed own login details', '');
    saveLocalAuth(auth);
    pushRemoteAuth(auth);
    msgEl.style.color = 'var(--success)';
    msgEl.textContent = 'Saved. This applies on every connected desktop next time they refresh.';
  }

  // ---------- Sync settings ----------
  function openSyncSettings(){
    document.getElementById('syncMsg').textContent = '';
    document.getElementById('dbUrlInput').value = getDbUrl();
    document.getElementById('syncModal').classList.add('active');
  }
  function closeSyncSettings(){
    document.getElementById('syncModal').classList.remove('active');
  }
  async function saveSyncSettings(){
    const url = document.getElementById('dbUrlInput').value.trim().replace(/\/+$/,'');
    const msgEl = document.getElementById('syncMsg');
    localStorage.setItem(DB_URL_KEY, url);
    if(!url){
      msgEl.style.color = 'var(--warn)';
      msgEl.textContent = 'Cleared. This computer will only save locally.';
      setStatus('warn', 'Not connected to shared storage - saved on this computer only.');
      return;
    }
    msgEl.style.color = 'var(--muted)';
    msgEl.textContent = 'Connecting...';
    await pullRemoteData(false);
    renderTasks();
    msgEl.style.color = 'var(--success)';
    msgEl.textContent = 'Connected. Copy this same web address into "Shared storage setup" on every other desktop.';
  }

  // ---------- Gemini AI settings ----------
  function openGeminiSettings(){
    document.getElementById('geminiMsg').textContent = '';
    document.getElementById('geminiKeyInput').value = getGeminiKey();
    document.getElementById('geminiModal').classList.add('active');
  }
  function closeGeminiSettings(){
    document.getElementById('geminiModal').classList.remove('active');
  }
  async function saveGeminiSettings(){
    const key = document.getElementById('geminiKeyInput').value.trim();
    const msgEl = document.getElementById('geminiMsg');
    localStorage.setItem(GEMINI_KEY_STORAGE, key);

    const connected = !!getDbUrl();
    if(connected){
      try{ await remotePut('settings', { geminiKey: key }); }catch(e){ /* still saved locally below */ }
    }

    if(!key){
      msgEl.style.color = 'var(--warn)';
      msgEl.textContent = connected
        ? 'Cleared everywhere - other connected desktops will stop using Gemini once they refresh.'
        : 'Cleared. Ask will use the on-device AI or built-in search instead.';
    } else {
      msgEl.style.color = 'var(--success)';
      msgEl.textContent = connected
        ? 'Saved and shared - every desktop connected to the same shared storage will pick this up automatically, no copy-pasting needed.'
        : 'Saved on this computer only (shared storage isn\'t connected, so this won\'t reach other desktops).';
    }
  }

  // ---------- Unit switching ----------
  function switchUnit(key){
    activeUnit = key;
    document.querySelectorAll('.unit-btn').forEach(b=>{
      b.classList.toggle('active', b.dataset.unit === key);
    });
    const meta = UNITS.find(u=>u.key===key);
    document.getElementById('unitTitle').textContent = meta.label;
    renderTasks();
  }

  // ---------- Rendering ----------
  function renderTasks(){
    const list = document.getElementById('taskList');
    list.innerHTML = '';
    data[activeUnit].forEach((task, idx) => {
      list.appendChild(buildTaskCard(task, idx));
    });
  }

  function buildTaskCard(taskRaw, idx){
    const task = normalizeTask(taskRaw);
    data[activeUnit][idx] = task;

    const card = document.createElement('div');
    card.className = 'task-card';

    const top = document.createElement('div');
    top.className = 'task-top';

    const num = document.createElement('div');
    num.className = 'task-num';
    num.textContent = String(idx+1).padStart(2,'0');

    const titleInput = document.createElement('textarea');
    titleInput.className = 'task-title-input';
    titleInput.placeholder = 'Add task name...';
    titleInput.value = task.title;
    titleInput.rows = 1;
    const autoGrow = (el) => { el.style.height = 'auto'; el.style.height = el.scrollHeight + 'px'; };
    titleInput.oninput = (e) => {
      data[activeUnit][idx].title = e.target.value;
      autoGrow(e.target);
    };
    titleInput.onkeydown = (e) => { if(e.key === 'Enter'){ e.preventDefault(); } };
    setTimeout(() => autoGrow(titleInput), 0);

    const savedTag = document.createElement('div');
    savedTag.className = 'saved-tag';
    savedTag.textContent = task.updated ? ('Saved ' + new Date(task.updated).toLocaleString()) : 'Not saved yet';

    top.appendChild(num);
    top.appendChild(titleInput);
    top.appendChild(savedTag);
    card.appendChild(top);

    // Task-level notepads: what the task is, who does what, and what's needed
    card.appendChild(buildTaskNotepadSection(idx, 'intro', 'What is this task?',
      'Introduction', 'Write a short introduction - what this task is and why it is done...'));
    card.appendChild(buildTaskNotepadSection(idx, 'responsibilities', 'Responsibilities',
      'Responsibilities', 'Write who is responsible for what in this task...'));
    card.appendChild(buildTaskNotepadSection(idx, 'tools', 'Tools',
      'Tools', 'List the tools, systems, forms or documents needed for this task...'));

    const stepsHeader = document.createElement('div');
    stepsHeader.className = 'steps-header';
    const stepsTitle = document.createElement('span');
    stepsTitle.className = 'steps-title';
    stepsTitle.textContent = 'Procedure Steps';
    const stepsCount = document.createElement('span');
    stepsCount.className = 'steps-count';
    stepsCount.textContent = task.steps.length + (task.steps.length === 1 ? ' step' : ' steps');
    stepsHeader.appendChild(stepsTitle);
    stepsHeader.appendChild(stepsCount);
    card.appendChild(stepsHeader);

    if(task.steps.length === 0){
      const note = document.createElement('div');
      note.className = 'empty-note';
      note.textContent = 'No steps added yet.';
      card.appendChild(note);
    }

    task.steps.forEach((step, sIdx) => {
      const stepKey = activeUnit + ':' + idx + ':' + sIdx;
      const stepBlock = document.createElement('div');
      stepBlock.className = 'step-block';

      const row = document.createElement('div');
      row.className = 'step-row';

      const stepNum = document.createElement('div');
      stepNum.className = 'step-num';
      stepNum.textContent = sIdx + 1;

      const stepInput = document.createElement('input');
      stepInput.value = step.text;
      stepInput.placeholder = 'Describe this step...';
      stepInput.oninput = (e) => { data[activeUnit][idx].steps[sIdx].text = e.target.value; };

      const hasExtra = !!(step.notesHtml && step.notesHtml.trim()) || step.photos.length > 0;
      const notesToggle = document.createElement('button');
      notesToggle.className = 'step-notes-toggle';
      notesToggle.type = 'button';
      notesToggle.textContent = (openStepNotes.has(stepKey) ? 'Hide notes' : (hasExtra ? 'View notes' : '+ Notes'));
      notesToggle.onclick = () => {
        if(openStepNotes.has(stepKey)) openStepNotes.delete(stepKey); else openStepNotes.add(stepKey);
        renderTasks();
      };

      const removeBtn = document.createElement('button');
      removeBtn.className = 'step-remove';
      removeBtn.innerHTML = '&times;';
      removeBtn.title = 'Remove step';
      removeBtn.onclick = () => {
        data[activeUnit][idx].steps.splice(sIdx,1);
        openStepNotes.delete(stepKey);
        renderTasks();
      };

      row.appendChild(stepNum);
      row.appendChild(stepInput);
      row.appendChild(notesToggle);
      row.appendChild(removeBtn);
      stepBlock.appendChild(row);

      if(openStepNotes.has(stepKey)){
        stepBlock.appendChild(buildStepNotesPanel(idx, sIdx, step, stepKey));
      }

      card.appendChild(stepBlock);
    });

    const addStepBtn = document.createElement('button');
    addStepBtn.className = 'btn ghost small';
    addStepBtn.textContent = '+ Add step';
    addStepBtn.onclick = () => { data[activeUnit][idx].steps.push(normalizeStep('')); renderTasks(); };
    card.appendChild(addStepBtn);

    const commentsLabel = document.createElement('div');
    commentsLabel.className = 'section-label';
    commentsLabel.textContent = 'Comments';
    card.appendChild(commentsLabel);

    if(task.comments.length === 0){
      const note = document.createElement('div');
      note.className = 'empty-note';
      note.textContent = 'No comments yet.';
      card.appendChild(note);
    }

    task.comments.forEach((c, cIdx) => {
      const item = document.createElement('div');
      item.className = 'comment-item';

      const body = document.createElement('div');
      body.className = 'c-body';
      const meta = document.createElement('div');
      meta.className = 'c-meta';
      meta.textContent = c.date ? new Date(c.date).toLocaleString() : '';
      const text = document.createElement('div');
      text.textContent = c.text;
      body.appendChild(meta);
      body.appendChild(text);

      const delBtn = document.createElement('button');
      delBtn.className = 'c-delete';
      delBtn.innerHTML = '&times;';
      delBtn.title = 'Delete comment';
      delBtn.onclick = () => {
        if(confirm('Delete this comment? This removes it everywhere it is shared.')){
          data[activeUnit][idx].comments.splice(cIdx,1);
          data[activeUnit][idx].updated = new Date().toISOString();
          saveLocalData();
          pushRemoteData({unit:activeUnit, idx});
          renderTasks();
        }
      };

      item.appendChild(body);
      item.appendChild(delBtn);
      card.appendChild(item);
    });

    const addRow = document.createElement('div');
    addRow.className = 'comment-add';
    const textarea = document.createElement('textarea');
    textarea.placeholder = 'Write a comment...';
    const addCommentBtn = document.createElement('button');
    addCommentBtn.className = 'btn small';
    addCommentBtn.textContent = 'Add comment';
    addCommentBtn.onclick = () => {
      const val = textarea.value.trim();
      if(!val) return;
      logAction('Added comment', taskLabel(idx) + ': ' + val.slice(0,120));
      data[activeUnit][idx].comments.push({text:val, date:new Date().toISOString()});
      data[activeUnit][idx].updated = new Date().toISOString();
      saveLocalData();
      pushRemoteData({unit:activeUnit, idx});
      renderTasks();
    };
    addRow.appendChild(textarea);
    addRow.appendChild(addCommentBtn);
    card.appendChild(addRow);

    // attachments
    const attachLabel = document.createElement('div');
    attachLabel.className = 'section-label';
    attachLabel.textContent = 'Attached PDFs';
    card.appendChild(attachLabel);

    if(task.attachments.length === 0){
      const note = document.createElement('div');
      note.className = 'empty-note';
      note.textContent = 'No PDFs attached yet.';
      card.appendChild(note);
    }

    task.attachments.forEach((att, aIdx) => {
      const row = document.createElement('div');
      row.className = 'attach-item';

      const icon = document.createElement('span');
      icon.className = 'attach-icon';
      icon.textContent = 'PDF';

      const name = document.createElement('span');
      name.className = 'attach-name';
      name.textContent = att.name || ('attachment-' + (aIdx+1) + '.pdf');
      name.title = 'Open ' + name.textContent;
      name.onclick = () => openAttachment(att);

      const removeBtn = document.createElement('button');
      removeBtn.innerHTML = '&times;';
      removeBtn.title = 'Remove attachment';
      removeBtn.onclick = () => {
        if(confirm('Remove "' + name.textContent + '" from this task?')){
          logAction('Removed attachment', taskLabel(idx) + ': ' + name.textContent);
          data[activeUnit][idx].attachments.splice(aIdx,1);
          data[activeUnit][idx].updated = new Date().toISOString();
          saveLocalData();
          pushRemoteData({unit:activeUnit, idx});
          renderTasks();
        }
      };

      row.appendChild(icon);
      row.appendChild(name);
      row.appendChild(removeBtn);
      card.appendChild(row);
    });

    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = 'application/pdf';
    fileInput.multiple = true;
    fileInput.style.display = 'none';
    fileInput.onchange = (e) => attachPdfs(idx, e.target.files);
    card.appendChild(fileInput);

    const attachBtn = document.createElement('button');
    attachBtn.className = 'btn ghost small';
    attachBtn.textContent = '+ Attach PDF';
    attachBtn.onclick = () => fileInput.click();
    card.appendChild(attachBtn);

    // actions
    const actions = document.createElement('div');
    actions.className = 'task-actions';

    const saveBtn = document.createElement('button');
    saveBtn.className = 'btn small';
    saveBtn.textContent = 'Save';
    saveBtn.onclick = () => {
      const t = data[activeUnit][idx];
      logAction('Saved task', taskLabel(idx) + ' - ' + (t.steps||[]).length + ' step(s): ' + JSON.stringify(t.steps||[]).slice(0,300));
      data[activeUnit][idx].updated = new Date().toISOString();
      saveLocalData();
      pushRemoteData({unit:activeUnit, idx});
      renderTasks();
    };

    const downloadBtn = document.createElement('button');
    downloadBtn.className = 'btn ghost small';
    downloadBtn.textContent = 'Download';
    downloadBtn.onclick = () => downloadTask(activeUnit, idx);

    const deleteBtn = document.createElement('button');
    deleteBtn.className = 'btn danger small';
    deleteBtn.textContent = 'Delete';
    deleteBtn.onclick = () => {
      const label = UNITS.find(u=>u.key===activeUnit).label;
      if(confirm('Clear Task ' + (idx+1) + ' in ' + label + '? This removes its title, steps and comments everywhere it is shared.')){
        const old = data[activeUnit][idx];
        logAction('DELETED task', taskLabel(idx) + ' - previous title: ' + (old.title||'') + ' | steps: ' + JSON.stringify(old.steps||[]).slice(0,400));
        data[activeUnit][idx] = normalizeTask(null);
        data[activeUnit][idx].updated = new Date().toISOString();
        saveLocalData();
        pushRemoteData({unit:activeUnit, idx});
        renderTasks();
      }
    };

    actions.appendChild(saveBtn);
    actions.appendChild(downloadBtn);
    actions.appendChild(deleteBtn);
    card.appendChild(actions);

    return card;
  }

  function readFileAsDataUrl(file){
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }

  async function attachPdfs(idx, fileList){
    const files = Array.from(fileList || []);
    if(files.length === 0) return;
    for(const file of files){
      const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
      if(!isPdf){
        alert('"' + file.name + '" is not a PDF file and was skipped.');
        continue;
      }
      if(file.size > 8 * 1024 * 1024){
        alert('"' + file.name + '" is larger than 8 MB. Please attach a smaller PDF, since large files slow down syncing for everyone.');
        continue;
      }
      try{
        const dataUrl = await readFileAsDataUrl(file);
        logAction('Attached PDF', taskLabel(idx) + ': ' + file.name);
        data[activeUnit][idx].attachments.push({ name:file.name, dataUrl:dataUrl, added:new Date().toISOString() });
      }catch(e){
        alert('Could not read "' + file.name + '". Please try again.');
      }
    }
    data[activeUnit][idx].updated = new Date().toISOString();
    saveLocalData();
    pushRemoteData({unit:activeUnit, idx});
    renderTasks();
  }

  function openAttachment(att){
    const a = document.createElement('a');
    a.href = att.dataUrl;
    a.download = att.name || 'attachment.pdf';
    a.target = '_blank';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }

  // ---------- Step notes: bold / colored text / bullets / photos ----------
  function buildStepNotesPanel(idx, sIdx, step, stepKey){
    const panel = document.createElement('div');
    panel.className = 'step-notes-panel';

    const toolbar = document.createElement('div');
    toolbar.className = 'rt-toolbar';

    const editor = document.createElement('div');
    editor.className = 'rt-editor';
    editor.contentEditable = 'true';
    editor.setAttribute('data-placeholder', 'Write how to do this step - formatting and photos below...');
    editor.innerHTML = step.notesHtml || '';
    editor.oninput = () => { data[activeUnit][idx].steps[sIdx].notesHtml = editor.innerHTML; };

    function addToolBtn(label, title, onRun){
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'rt-btn';
      b.textContent = label;
      b.title = title;
      // preventDefault on mousedown keeps the editor focused/selection intact
      b.onmousedown = (e) => e.preventDefault();
      b.onclick = () => { editor.focus(); onRun(); editor.focus(); };
      toolbar.appendChild(b);
      return b;
    }
    addToolBtn('B', 'Bold', () => document.execCommand('bold'));
    addToolBtn('•', 'Bullet points', () => document.execCommand('insertUnorderedList'));

    function addColorBtn(hex, title){
      const b = addToolBtn('', title, () => document.execCommand('foreColor', false, hex));
      b.classList.add('rt-color-dot');
      b.style.background = hex;
    }
    addColorBtn('#2563EB', 'Blue text');
    addColorBtn('#111827', 'Black text');
    addColorBtn('#DC2626', 'Red text');

    panel.appendChild(toolbar);
    panel.appendChild(editor);

    const photosWrap = document.createElement('div');
    photosWrap.className = 'step-photos';

    step.photos.forEach((photo, pIdx) => {
      const thumb = document.createElement('div');
      thumb.className = 'step-photo';
      const img = document.createElement('img');
      img.src = photo.dataUrl;
      img.title = photo.name || 'Open photo';
      img.onclick = () => window.open(photo.dataUrl, '_blank');
      const removeBtn = document.createElement('button');
      removeBtn.innerHTML = '&times;';
      removeBtn.title = 'Remove photo';
      removeBtn.onclick = () => {
        if(confirm('Remove this photo from the step?')){
          data[activeUnit][idx].steps[sIdx].photos.splice(pIdx,1);
          data[activeUnit][idx].updated = new Date().toISOString();
          saveLocalData();
          pushRemoteData({unit:activeUnit, idx});
          renderTasks();
        }
      };
      thumb.appendChild(img);
      thumb.appendChild(removeBtn);
      photosWrap.appendChild(thumb);
    });

    const photoInput = document.createElement('input');
    photoInput.type = 'file';
    photoInput.accept = 'image/*';
    photoInput.multiple = true;
    photoInput.style.display = 'none';
    photoInput.onchange = (e) => attachStepPhotos(idx, sIdx, e.target.files);
    const addPhotoBtn = document.createElement('button');
    addPhotoBtn.className = 'step-photo-add';
    addPhotoBtn.type = 'button';
    addPhotoBtn.textContent = '+ Photo';
    addPhotoBtn.onclick = () => photoInput.click();

    photosWrap.appendChild(addPhotoBtn);
    photosWrap.appendChild(photoInput);
    panel.appendChild(photosWrap);

    return panel;
  }

  function buildTaskNotepadSection(idx, field, label, shortName, placeholder){
    const key = activeUnit + ':' + idx + ':' + field;
    const notepad = data[activeUnit][idx][field];
    const hasContent = !!(notepad.html && notepad.html.trim()) || notepad.photos.length > 0;
    const isOpen = openStepNotes.has(key);

    const wrap = document.createElement('div');
    wrap.className = 'np-section np-' + field;

    const header = document.createElement('div');
    header.className = 'np-header';
    const title = document.createElement('div');
    title.className = 'np-title';
    title.textContent = label;
    if(hasContent){
      const dot = document.createElement('span');
      dot.className = 'np-filled';
      dot.title = 'Has content';
      title.appendChild(dot);
    }
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'step-notes-toggle';
    toggle.textContent = isOpen ? 'Hide' : (hasContent ? 'View / edit' : '+ Add');
    toggle.onclick = () => {
      if(openStepNotes.has(key)) openStepNotes.delete(key); else openStepNotes.add(key);
      renderTasks();
    };
    header.appendChild(title);
    header.appendChild(toggle);
    wrap.appendChild(header);

    if(!isOpen) return wrap;

    const panel = document.createElement('div');
    panel.className = 'step-notes-panel';
    const toolbar = document.createElement('div');
    toolbar.className = 'rt-toolbar';
    const editor = document.createElement('div');
    editor.className = 'rt-editor';
    editor.contentEditable = 'true';
    editor.setAttribute('data-placeholder', placeholder);
    editor.innerHTML = notepad.html || '';
    editor.oninput = () => { data[activeUnit][idx][field].html = editor.innerHTML; };

    function addToolBtn(text, tip, run){
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'rt-btn'; b.textContent = text; b.title = tip;
      b.onmousedown = (e) => e.preventDefault();
      b.onclick = () => { editor.focus(); run(); editor.focus(); };
      toolbar.appendChild(b);
      return b;
    }
    addToolBtn('B', 'Bold', () => document.execCommand('bold'));
    addToolBtn('\u2022', 'Bullet points', () => document.execCommand('insertUnorderedList'));
    [['#2563EB','Blue text'],['#111827','Black text'],['#DC2626','Red text']].forEach(c => {
      const b = addToolBtn('', c[1], () => document.execCommand('foreColor', false, c[0]));
      b.classList.add('rt-color-dot'); b.style.background = c[0];
    });
    panel.appendChild(toolbar);
    panel.appendChild(editor);

    const photosWrap = document.createElement('div');
    photosWrap.className = 'step-photos';
    notepad.photos.forEach((photo, pIdx) => {
      const thumb = document.createElement('div');
      thumb.className = 'step-photo';
      const img = document.createElement('img');
      img.src = photo.dataUrl; img.title = photo.name || 'Open photo';
      img.onclick = () => window.open(photo.dataUrl, '_blank');
      const rm = document.createElement('button');
      rm.innerHTML = '&times;'; rm.title = 'Remove photo';
      rm.onclick = () => {
        if(confirm('Remove this photo?')){
          data[activeUnit][idx][field].photos.splice(pIdx,1);
          data[activeUnit][idx].updated = new Date().toISOString();
          saveLocalData();
          pushRemoteData({unit:activeUnit, idx});
          renderTasks();
        }
      };
      thumb.appendChild(img); thumb.appendChild(rm);
      photosWrap.appendChild(thumb);
    });
    const photoInput = document.createElement('input');
    photoInput.type = 'file'; photoInput.accept = 'image/*'; photoInput.multiple = true;
    photoInput.style.display = 'none';
    photoInput.onchange = (e) => attachNotepadPhotos(idx, field, e.target.files);
    const addPhoto = document.createElement('button');
    addPhoto.type = 'button'; addPhoto.className = 'step-photo-add'; addPhoto.textContent = '+ Photo';
    addPhoto.onclick = () => photoInput.click();
    photosWrap.appendChild(addPhoto);
    photosWrap.appendChild(photoInput);
    panel.appendChild(photosWrap);

    wrap.appendChild(panel);
    return wrap;
  }

  async function attachNotepadPhotos(idx, field, fileList){
    const files = Array.from(fileList || []);
    if(files.length === 0) return;
    for(const file of files){
      if(!file.type.startsWith('image/')){
        alert('"' + file.name + '" is not an image and was skipped.');
        continue;
      }
      if(file.size > 5 * 1024 * 1024){
        alert('"' + file.name + '" is larger than 5 MB. Please use a smaller photo, since photos are stored in the shared database.');
        continue;
      }
      try{
        const dataUrl = await readFileAsDataUrl(file);
        data[activeUnit][idx][field].photos.push({ name:file.name, dataUrl, added:new Date().toISOString() });
      }catch(e){
        alert('Could not read "' + file.name + '". Please try again.');
      }
    }
    data[activeUnit][idx].updated = new Date().toISOString();
    saveLocalData();
    pushRemoteData({unit:activeUnit, idx});
    renderTasks();
  }

  async function attachStepPhotos(idx, sIdx, fileList){
    const files = Array.from(fileList || []);
    if(files.length === 0) return;
    for(const file of files){
      const isImage = file.type.startsWith('image/');
      if(!isImage){
        alert('"' + file.name + '" is not an image and was skipped.');
        continue;
      }
      if(file.size > 5 * 1024 * 1024){
        alert('"' + file.name + '" is larger than 5 MB. Please use a smaller photo, since photos are stored in the shared database.');
        continue;
      }
      try{
        const dataUrl = await readFileAsDataUrl(file);
        data[activeUnit][idx].steps[sIdx].photos.push({ name:file.name, dataUrl, added:new Date().toISOString() });
      }catch(e){
        alert('Could not read "' + file.name + '". Please try again.');
      }
    }
    data[activeUnit][idx].updated = new Date().toISOString();
    saveLocalData();
    pushRemoteData({unit:activeUnit, idx});
    renderTasks();
  }


  function downloadTask(unitKey, idx){
    const task = normalizeTask(data[unitKey][idx]);
    const label = UNITS.find(u=>u.key===unitKey).label;
    const title = task.title || ('Task ' + (idx+1));

    if(!window.jspdf){
      alert('PDF export needs an internet connection the first time it runs (to load the PDF library). Please check your connection and try again.');
      return;
    }
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ unit:'pt', format:'a4' });
    const pageWidth = doc.internal.pageSize.getWidth();
    const margin = 48;
    const maxWidth = pageWidth - margin*2;
    let y = 56;

    function ensureSpace(lines){
      const pageHeight = doc.internal.pageSize.getHeight();
      if(y + lines*16 > pageHeight - 48){
        doc.addPage();
        y = 56;
      }
    }
    function addWrapped(text, size, styleBold){
      doc.setFontSize(size);
      doc.setFont(undefined, styleBold ? 'bold' : 'normal');
      const lines = doc.splitTextToSize(text, maxWidth);
      ensureSpace(lines.length);
      doc.text(lines, margin, y);
      y += lines.length * (size * 1.35);
    }

    addWrapped(label + ' - Task ' + (idx+1), 11, false);
    addWrapped(title, 18, true);
    y += 6;

    [['What is this task?', task.intro], ['Responsibilities', task.responsibilities], ['Tools', task.tools]].forEach(pair => {
      const txt = stripHtmlToText(pair[1].html);
      if(txt || pair[1].photos.length){
        addWrapped(pair[0], 12, true);
        if(txt) txt.split('\n').filter(l => l.trim()).forEach(line => addWrapped(line, 11, false));
        if(pair[1].photos.length){
          addWrapped('(' + pair[1].photos.length + ' photo' + (pair[1].photos.length===1?'':'s') + ' attached - open the task in the app to view)', 9, false);
        }
        y += 6;
      }
    });

    addWrapped('Procedure Steps', 12, true);
    if(task.steps.length === 0){
      addWrapped('(none added)', 11, false);
    } else {
      task.steps.forEach((s,i) => {
        addWrapped((i+1) + '. ' + (s.text || '(empty)'), 11, false);
        const notesText = stripHtmlToText(s.notesHtml);
        if(notesText){
          notesText.split('\n').filter(l=>l.trim()).forEach(line => addWrapped('   ' + line, 10, false));
        }
        if(s.photos && s.photos.length){
          addWrapped('   (' + s.photos.length + ' photo' + (s.photos.length===1?'':'s') + ' attached - open the task in the app to view)', 9, false);
        }
      });
    }
    y += 6;

    addWrapped('Comments', 12, true);
    if(task.comments.length === 0){
      addWrapped('(none added)', 11, false);
    } else {
      task.comments.forEach(c => {
        addWrapped('[' + (c.date ? new Date(c.date).toLocaleString() : '') + '] ' + c.text, 11, false);
      });
    }
    y += 6;

    addWrapped('Attached PDFs', 12, true);
    if(task.attachments.length === 0){
      addWrapped('(none attached - open the task in the app to view attachments)', 11, false);
    } else {
      task.attachments.forEach(a => addWrapped('- ' + a.name, 11, false));
    }
    y += 10;

    doc.setFontSize(9);
    doc.setFont(undefined, 'normal');
    doc.setTextColor(120,120,120);
    addWrapped('Last saved: ' + (task.updated ? new Date(task.updated).toLocaleString() : 'not saved yet'), 9, false);

    const safeUnit = unitKey.replace(/[^a-z0-9]/gi,'');
    const safeTitle = title.replace(/[^a-z0-9]+/gi,'_').slice(0,40) || 'task';
    doc.save(safeUnit + '_Task' + String(idx+1).padStart(2,'0') + '_' + safeTitle + '.pdf');
  }

  // ---------- Ask about tasks: on-device AI (falls back to keyword search) ----------
  const AI_MODEL_ID = 'SmolLM2-360M-Instruct-q4f16_1-MLC';
  let aiState = 'unchecked'; // unchecked | loading | ready | unsupported
  let aiEngine = null;
  let aiLoadPromise = null;

  function setAiStatus(kind, text){
    const el = document.getElementById('askAiStatus');
    if(!el) return;
    el.className = 'ask-ai-status' + (kind ? ' ' + kind : '');
    el.textContent = text;
  }

  async function checkAiSupport(){
    if(getGeminiKey()){
      setAiStatus('ready', 'Using Gemini for answers (needs internet). Falls back automatically if unavailable.');
      return;
    }
    if(!('gpu' in navigator)){
      aiState = 'unsupported';
      setAiStatus('unsupported', 'On-device AI needs a newer browser/computer - using built-in search on this device instead.');
      return;
    }
    setAiStatus('', 'On-device AI is available on this computer. It loads (one-time download) the first time you ask a question.');
  }

  // Loads the AI model if not already loaded/loading. Updates botBubble with
  // progress while it downloads. Returns the engine, or null if unavailable.
  async function ensureAiEngine(botBubble){
    if(aiState === 'ready') return aiEngine;
    if(aiState === 'unsupported') return null;
    if(!('gpu' in navigator)){
      aiState = 'unsupported';
      setAiStatus('unsupported', 'On-device AI isn\'t supported on this computer/browser - using built-in search instead.');
      return null;
    }
    if(botBubble) botBubble.textContent = 'Loading the on-device AI model (first time only, this can take a few minutes)...';
    setAiStatus('loading', 'Loading on-device AI...');

    if(!aiLoadPromise){
      aiState = 'loading';
      aiLoadPromise = (async () => {
        const mod = await window.__webllmPromise;
        if(!mod) throw new Error('web-llm library failed to load (no internet?)');
        return await mod.CreateMLCEngine(AI_MODEL_ID, {
          initProgressCallback: (report) => {
            const pct = report && typeof report.progress === 'number' ? Math.round(report.progress*100) : null;
            const msg = 'Loading the on-device AI model...' + (pct!==null ? ' ' + pct + '%' : '');
            if(botBubble) botBubble.textContent = msg;
            setAiStatus('loading', msg);
          }
        });
      })();
    }
    try{
      aiEngine = await aiLoadPromise;
      aiState = 'ready';
      setAiStatus('ready', 'On-device AI is ready and answering from your saved tasks.');
      return aiEngine;
    }catch(e){
      aiState = 'unsupported';
      setAiStatus('unsupported', 'Couldn\'t load the on-device AI on this computer - using built-in search instead.');
      return null;
    }
  }

  function formatTaskForAI(r){
    let s = r.unitLabel + ' - Task ' + (r.idx+1) + ': ' + r.task.title + '\n';
    [['What the task is', r.task.intro], ['Responsibilities', r.task.responsibilities], ['Tools', r.task.tools]].forEach(pair => {
      const txt = stripHtmlToText(pair[1].html);
      if(txt) s += pair[0] + ': ' + txt.replace(/\n/g, ' ') + '\n';
    });
    if(r.task.steps.length){
      s += 'Steps:\n' + r.task.steps.map((st,i) => {
        const notes = stripHtmlToText(st.notesHtml);
        return (i+1) + '. ' + (st.text || '(empty)') + (notes ? ' - ' + notes.replace(/\n/g,' ') : '');
      }).join('\n') + '\n';
    }
    if(r.task.comments.length){
      s += 'Comments:\n' + r.task.comments.map(c => '- ' + c.text).join('\n') + '\n';
    }
    return s;
  }

  function buildContextForAI(query){
    const lines = [];
    const posMatch = handlePositionQuery(query);
    if(posMatch && posMatch.task.title){
      lines.push(formatTaskForAI(posMatch));
    } else if(isListAllQuery(query)){
      UNITS.forEach(u => {
        lines.push('## ' + u.label);
        const entries = (data[u.key] || []).map((t,i) => ({t:normalizeTask(t), i})).filter(x => x.t.title);
        if(entries.length === 0){
          lines.push('(no tasks added yet)');
        } else {
          entries.forEach(x => lines.push((x.i+1) + '. ' + x.t.title + (x.t.steps.length ? ' - ' + x.t.steps.length + ' steps' : '')));
        }
      });
    } else {
      const results = searchTasks(query);
      if(results.length === 0){
        lines.push('(No closely matching task was found for this question.)');
      } else {
        results.forEach(r => lines.push(formatTaskForAI(r)));
      }
    }
    return lines.join('\n');
  }

  function buildAskSystemPrompt(context){
    return 'You are an assistant inside an internal office app called IVS Office Manager, used by an ' +
      'Investor Service Department with three units: Visa, Documentation, and Verification. ' +
      'Answer the user\'s question using ONLY the office task information given below - never use ' +
      'outside knowledge, and never make anything up. If the answer isn\'t contained in the ' +
      'information below, say plainly that it hasn\'t been saved in the app, and suggest checking ' +
      'with a supervisor or adding it. Keep answers short and practical.\n\n' +
      'OFFICE TASK INFORMATION:\n' + context;
  }

  async function askGemini(query, botBubble){
    const key = getGeminiKey();
    if(!key) return false; // no key set - caller tries the next option

    if(botBubble) botBubble.textContent = 'Asking Gemini...';
    try{
      const context = buildContextForAI(query);
      const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent', {
        method: 'POST',
        headers: { 'Content-Type':'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: buildAskSystemPrompt(context) }] },
          contents: [{ role:'user', parts: [{ text: query }] }]
        })
      });
      if(!res.ok) throw new Error('Gemini request failed: ' + res.status);
      const data = await res.json();
      const text = data && data.candidates && data.candidates[0] && data.candidates[0].content
        && data.candidates[0].content.parts && data.candidates[0].content.parts[0]
        ? data.candidates[0].content.parts[0].text.trim() : '';
      if(!text) throw new Error('empty response');
      botBubble.textContent = text;
      return true;
    }catch(e){
      return false; // caller falls back to on-device AI or search
    }
  }

  async function askAI(query, botBubble){
    const gotGeminiAnswer = await askGemini(query, botBubble);
    if(gotGeminiAnswer) return true;

    const engine = await ensureAiEngine(botBubble);
    if(!engine) return false; // caller falls back to deterministic search

    try{
      const context = buildContextForAI(query);
      const messages = [
        { role:'system', content: buildAskSystemPrompt(context) },
        { role:'user', content: query }
      ];
      const reply = await engine.chat.completions.create({ messages, temperature:0.2 });
      const text = reply && reply.choices && reply.choices[0] && reply.choices[0].message
        ? reply.choices[0].message.content.trim() : '';
      botBubble.textContent = text || 'I wasn\'t able to generate an answer. Please try rephrasing.';
      return true;
    }catch(e){
      return false; // caller falls back to deterministic search
    }
  }

  function openAsk(){
    document.getElementById('askModal').classList.add('active');
    document.getElementById('askInput').focus();
    if(aiState === 'unchecked'){ checkAiSupport(); }
  }
  function closeAsk(){
    document.getElementById('askModal').classList.remove('active');
  }

  function isListAllQuery(query){
    const q = query.toLowerCase();
    return /\ball tasks?\b|\bevery task\b|\ball units?\b|\ball three units?\b|\blist (all|everything|tasks)\b|\bshow (me )?(all|everything)\b|\bwhat tasks\b/.test(q);
  }

  function buildAllTasksBlocks(botBubble){
    UNITS.forEach(u => {
      const entries = (data[u.key] || [])
        .map((t, i) => ({ t: normalizeTask(t), i }))
        .filter(x => x.t.title);

      const block = document.createElement('div');
      block.className = 'match-block';

      const title = document.createElement('div');
      title.className = 'match-title';
      title.textContent = u.label;
      block.appendChild(title);

      if(entries.length === 0){
        const note = document.createElement('div');
        note.className = 'match-comment';
        note.textContent = 'No tasks added yet in this unit.';
        block.appendChild(note);
      } else {
        const ol = document.createElement('ol');
        entries.forEach(x => {
          const li = document.createElement('li');
          const stepCount = x.t.steps.length;
          li.textContent = x.t.title + (stepCount > 0 ? ' (' + stepCount + ' step' + (stepCount===1?'':'s') + ')' : '');
          ol.appendChild(li);
        });
        block.appendChild(ol);
      }

      botBubble.appendChild(block);
    });
  }

  const ASK_STOPWORDS = new Set(['a','an','the','is','are','was','were','what','whats',"what's",'which','who','whom',
    'how','why','when','where','of','for','to','in','on','at','by','with','about','me','my','you','your',
    'please','can','could','would','will','do','does','did','tell','show','give','i','want','know','need',
    'this','that','these','those','it','its','and','or','be','there','any','all','list']);

  function askStem(w){
    w = w.toLowerCase();
    if(w.length > 4){
      if(w.endsWith('ing')) return w.slice(0,-3);
      if(w.endsWith('ies')) return w.slice(0,-3) + 'y';
      if(w.endsWith('ed')) return w.slice(0,-2);
      if(w.endsWith('es')) return w.slice(0,-2);
      if(w.endsWith('s')) return w.slice(0,-1);
    }
    return w;
  }
  function askTokenize(text){
    return (text || '').toLowerCase().replace(/[^a-z0-9\s]/g,' ').split(/\s+/)
      .filter(w => w.length > 1 && !ASK_STOPWORDS.has(w)).map(askStem);
  }
  function askLevenshtein(a,b){
    const m=a.length, n=b.length;
    const dp = Array.from({length:m+1}, () => new Array(n+1).fill(0));
    for(let i=0;i<=m;i++) dp[i][0]=i;
    for(let j=0;j<=n;j++) dp[0][j]=j;
    for(let i=1;i<=m;i++){
      for(let j=1;j<=n;j++){
        dp[i][j] = a[i-1]===b[j-1] ? dp[i-1][j-1] : 1 + Math.min(dp[i-1][j], dp[i][j-1], dp[i-1][j-1]);
      }
    }
    return dp[m][n];
  }
  function askWordScore(qWord, tWord){
    if(qWord === tWord) return 1;
    if(tWord.startsWith(qWord) || qWord.startsWith(tWord)) return 0.7;
    if(Math.min(qWord.length,tWord.length) >= 4 && askLevenshtein(qWord,tWord) <= 1) return 0.5;
    return 0;
  }

  function searchTasks(query){
    const qTokens = askTokenize(query);
    if(qTokens.length === 0) return [];
    const rawQuery = query.toLowerCase().trim();
    const results = [];
    UNITS.forEach(u => {
      (data[u.key] || []).forEach((taskRaw, idx) => {
        const t = normalizeTask(taskRaw);
        if(!t.title) return; // skip empty task slots
        const titleTokens = askTokenize(t.title);
        const stepTokens = askTokenize(
          t.steps.map(s => s.text + ' ' + stripHtmlToText(s.notesHtml)).join(' ') + ' ' +
          stripHtmlToText(t.intro.html) + ' ' + stripHtmlToText(t.responsibilities.html) + ' ' + stripHtmlToText(t.tools.html));
        const commentTokens = askTokenize(t.comments.map(c => c.text).join(' '));

        let score = 0;
        qTokens.forEach(qw => {
          let bestTitle = 0, bestStep = 0, bestComment = 0;
          titleTokens.forEach(tw => { bestTitle = Math.max(bestTitle, askWordScore(qw, tw)); });
          stepTokens.forEach(tw => { bestStep = Math.max(bestStep, askWordScore(qw, tw)); });
          commentTokens.forEach(tw => { bestComment = Math.max(bestComment, askWordScore(qw, tw)); });
          score += bestTitle*3 + bestStep*2 + bestComment*1;
        });
        if(rawQuery.length > 2 && t.title.toLowerCase().includes(rawQuery)) score += 5;

        if(score > 0){
          results.push({ unitLabel: u.label, idx, task: t, score });
        }
      });
    });
    results.sort((a,b) => b.score - a.score);
    // If one result clearly stands out, answer with just that one (like a direct answer)
    // rather than a scattershot list of loosely related tasks.
    if(results.length > 1 && results[0].score >= results[1].score * 1.8){
      return results.slice(0,1);
    }
    return results.slice(0,5);
  }

  const ASK_ORDINALS = { first:1, second:2, third:3, fourth:4, fifth:5, sixth:6, seventh:7,
    eighth:8, ninth:9, tenth:10, eleventh:11, twelfth:12, thirteenth:13, fourteenth:14, fifteenth:15 };

  function extractOrdinalNumber(q){
    const m = q.match(/\b(\d{1,3})(st|nd|rd|th)?\b/);
    if(m) return parseInt(m[1], 10);
    for(const word in ASK_ORDINALS){
      if(q.includes(word)) return ASK_ORDINALS[word];
    }
    return null;
  }
  function extractUnitFromQuery(q){
    for(const u of UNITS){
      if(q.includes(u.key)) return u.key;
    }
    return null;
  }
  // Handles direct position questions like "1st task about visa", "task 3 in
  // documentation", "third task" - a plain keyword search can't understand a
  // number/ordinal, so this is checked separately, before scoring by words.
  function handlePositionQuery(query){
    const q = query.toLowerCase();
    const mentionsTask = /\btask\b/.test(q);
    const mentionsOrdinalWord = Object.keys(ASK_ORDINALS).some(w => q.includes(w));
    const mentionsOrdinalSuffix = /\d(st|nd|rd|th)\b/.test(q);
    if(!mentionsTask && !mentionsOrdinalWord && !mentionsOrdinalSuffix) return null;

    const num = extractOrdinalNumber(q);
    if(!num || num < 1) return null;

    const unitKey = extractUnitFromQuery(q) || activeUnit;
    const idx = num - 1;
    const arr = data[unitKey];
    if(!arr || !arr[idx]) return null;

    const t = normalizeTask(arr[idx]);
    const label = UNITS.find(u => u.key === unitKey).label;
    return { unitLabel: label, idx, task: t };
  }

  function renderMatchBlock(botBubble, r){
    const block = document.createElement('div');
    block.className = 'match-block';

    const title = document.createElement('div');
    title.className = 'match-title';
    title.innerHTML = r.task.title + ' <span class="match-unit">(' + r.unitLabel + ', Task ' + (r.idx+1) + ')</span>';
    block.appendChild(title);

    if(r.task.steps.length > 0){
      const ol = document.createElement('ol');
      r.task.steps.forEach(s => {
        const li = document.createElement('li');
        li.textContent = s.text || '(empty step)';
        ol.appendChild(li);
      });
      block.appendChild(ol);
    }

    if(r.task.comments.length > 0){
      const lastComment = r.task.comments[r.task.comments.length - 1];
      const c = document.createElement('div');
      c.className = 'match-comment';
      c.textContent = 'Latest comment: ' + lastComment.text;
      block.appendChild(c);
    }

    botBubble.appendChild(block);
  }

  function renderDeterministicAnswer(botBubble, query){
    const posMatch = handlePositionQuery(query);
    if(posMatch){
      if(posMatch.task.title){
        renderMatchBlock(botBubble, posMatch);
      } else {
        botBubble.textContent = 'Task ' + (posMatch.idx+1) + ' in ' + posMatch.unitLabel + ' hasn\'t been added yet - it\'s still empty.';
      }
      return;
    }
    if(isListAllQuery(query)){
      buildAllTasksBlocks(botBubble);
      return;
    }
    const results = searchTasks(query);
    if(results.length === 0){
      botBubble.textContent = 'I couldn\'t find anything about "' + query + '" in the saved tasks. Try different keywords, or check that the task has been typed in and saved.';
    } else {
      results.forEach(r => renderMatchBlock(botBubble, r));
    }
  }

  async function sendAskQuestion(){
    const input = document.getElementById('askInput');
    const query = input.value.trim();
    if(!query) return;
    input.value = '';

    const emptyNote = document.getElementById('askEmptyNote');
    if(emptyNote) emptyNote.remove();

    const log = document.getElementById('askLog');

    const userRow = document.createElement('div');
    userRow.className = 'chat-row user';
    const userBubble = document.createElement('div');
    userBubble.className = 'chat-bubble';
    userBubble.textContent = query;
    userRow.appendChild(userBubble);
    log.appendChild(userRow);

    const botRow = document.createElement('div');
    botRow.className = 'chat-row bot';
    const botBubble = document.createElement('div');
    botBubble.className = 'chat-bubble';
    botRow.appendChild(botBubble);
    log.appendChild(botRow);
    log.scrollTop = log.scrollHeight;

    const aiAnswered = await askAI(query, botBubble);
    if(!aiAnswered){
      renderDeterministicAnswer(botBubble, query);
    }

    log.scrollTop = log.scrollHeight;
  }

  // ---------- Init ----------
  initStorage();
