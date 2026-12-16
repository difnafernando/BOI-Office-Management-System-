const AUTH_KEY = 'ivs_auth';
const DATA_KEY = 'ivs_data';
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
const openStepNotes = new Set();

// ---------- Data normalization ----------

function normalizeStep(s){
  if(typeof s === 'string'){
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
  div.querySelectorAll('li').forEach(li => {
    li.textContent = '- ' + li.textContent;
  });
  div.querySelectorAll('br,p,div,li').forEach(el => {
    el.insertAdjacentText('afterend', '\n');
  });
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
  let title = lt.title;
  let steps = lt.steps;
  let intro = lt.intro;
  let responsibilities = lt.responsibilities;
  let tools = lt.tools;

  if(rt.updated && (!lt.updated || new Date(rt.updated) > new Date(lt.updated))){
    title = rt.title;
    steps = rt.steps;
    intro = rt.intro;
    responsibilities = rt.responsibilities;
    tools = rt.tools;
  }

  const commentKey = c => (c.date||'') + '|' + (c.text||'');
  const seenC = new Set();
  const comments = [];

  [...lt.comments, ...rt.comments].forEach(c => {
    const k = commentKey(c);
    if(!seenC.has(k)){
      seenC.add(k);
      comments.push(c);
    }
  });

  comments.sort((a,b) => new Date(a.date||0) - new Date(b.date||0));

  const attKey = a => (a.name||'') + '|' + (a.added||'');
  const seenA = new Set();
  const attachments = [];

  [...lt.attachments, ...rt.attachments].forEach(a => {
    const k = attKey(a);
    if(!seenA.has(k)){
      seenA.add(k);
      attachments.push(a);
    }
  });

  const ltT = lt.updated ? new Date(lt.updated).getTime() : 0;
  const rtT = rt.updated ? new Date(rt.updated).getTime() : 0;
  const updated = (ltT||rtT)
    ? new Date(Math.max(ltT,rtT)).toISOString()
    : null;

  return {
    title,
    intro,
    responsibilities,
    tools,
    steps,
    comments,
    attachments,
    updated
  };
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
  UNITS.forEach(u => {
    fresh[u.key] = Array.from({length:TASKS_PER_UNIT}, blankTask);
  });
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
    localStorage.setItem(
      AUTH_KEY,
      JSON.stringify({user:'IVSBOI', pass:'IVS123'})
    );
  }

  if(!localStorage.getItem(DATA_KEY)){
    localStorage.setItem(DATA_KEY, JSON.stringify(freshDataset()));
  }
}

// ---------- Configuration ----------

function getAppsScriptUrl(){
  return String(
    (window.IVS_CONFIG && window.IVS_CONFIG.appsScriptUrl) || ''
  ).trim();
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

// ---------- Google Apps Script data service ----------

async function remoteGet(path){
  const base = getAppsScriptUrl();

  if(!base){
    throw new Error('Google Apps Script URL is not configured in config.js');
  }

  const url = new URL(base);
  url.searchParams.set('path', path);

  const res = await fetch(url.toString(), {
    method:'GET',
    redirect:'follow'
  });

  if(!res.ok){
    throw new Error('Apps Script returned ' + res.status);
  }

  return await res.json();
}

async function remoteWrite(method, path, value){
  const base = getAppsScriptUrl();

  if(!base){
    throw new Error('Google Apps Script URL is not configured in config.js');
  }

  const res = await fetch(base, {
    method:'POST',
    redirect:'follow',
    headers:{
      'Content-Type':'text/plain;charset=utf-8'
    },
    body:JSON.stringify({method, path, value})
  });

  if(!res.ok){
    throw new Error('Apps Script returned ' + res.status);
  }

  return await res.json();
}

async function remotePut(path, value){
  return remoteWrite('PUT', path, value);
}

function setStatus(kind, text){
  const dot = document.getElementById('statusDot');
  const label = document.getElementById('statusText');

  if(!dot || !label) return;

  dot.className = 'status-dot' + (kind ? ' ' + kind : '');
  label.textContent = text;
}

async function pullRemoteData(silent){
  const base = getAppsScriptUrl();

  if(!base){
    setStatus(
      'warn',
      'Google Apps Script is not configured. Data is saved on this computer only.'
    );
    return;
  }

  try{
    const [remoteDataRaw, remoteAuth] = await Promise.all([
      remoteGet('data'),
      remoteGet('auth')
    ]);

    data = mergeDatasets(data, remoteDataRaw);
    saveLocalData();

    await remotePut('data', data);

    if(remoteAuth){
      saveLocalAuth(remoteAuth);
    }else if(!silent){
      await remotePut('auth', getAuth());
    }

    setStatus(
      'ok',
      'Connected to Google Apps Script. Last refreshed ' +
      new Date().toLocaleTimeString()
    );

  }catch(e){
    setStatus(
      'error',
      'Could not reach Google Apps Script. Showing the last saved copy on this computer.'
    );
  }
}

async function pushRemoteData(touched){
  if(!getAppsScriptUrl()) return;

  try{
    let payload = data;

    if(touched && data[touched.unit] && data[touched.unit][touched.idx]){
      payload = JSON.parse(JSON.stringify(data));
      payload[touched.unit][touched.idx].updated = {
        '.sv': 'timestamp'
      };
    }

    const resolved = await remotePut('data', payload);

    if(touched && resolved && resolved[touched.unit] && resolved[touched.unit][touched.idx]){
      const rUpd = resolved[touched.unit][touched.idx].updated;

      if(typeof rUpd === 'number'){
        data[touched.unit][touched.idx].updated = new Date(rUpd).toISOString();
        saveLocalData();
      }
    }

    setStatus(
      'ok',
      'Connected to Google Apps Script. Saved ' +
      new Date().toLocaleTimeString()
    );

  }catch(e){
    setStatus(
      'error',
      'Saved on this computer, but Google Apps Script sync failed.'
    );
  }
}

async function pushRemoteAuth(auth){
  if(!getAppsScriptUrl()) return;

  try{
    await remotePut('auth', auth);
  }catch(e){
    // Keep local copy regardless.
  }
}

function manualRefresh(){
  setStatus('', 'Refreshing...');

  pullRemoteData(false).then(() => {
    if(document.getElementById('mainScreen').classList.contains('active')){
      renderTasks();
    }
  });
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

  return 'Task ' + (idx+1) + ' (' + unit + ')' +
    (t && t.title ? ' "' + t.title + '"' : '');
}

async function logAction(action, detail){
  const entry = {
    t:new Date().toISOString(),
    u:currentUser || 'unknown',
    a:action,
    d:detail || ''
  };

  try{
    if(!getAppsScriptUrl()) throw new Error('local');
    await remoteWrite('POST', 'log', entry);
  }catch(e){
    const arr = JSON.parse(localStorage.getItem(LOG_KEY) || '[]');
    arr.push(entry);
    localStorage.setItem(LOG_KEY, JSON.stringify(arr.slice(-500)));
  }
}

let logEntries = [];

async function openLog(){
  let remote = [];

  try{
    const r = await remoteGet('log');
    remote = r ? Object.values(r) : [];
  }catch(e){}

  const local = JSON.parse(localStorage.getItem(LOG_KEY) || '[]');

  logEntries = [...remote, ...local].sort(
    (a,b)=> new Date(b.t) - new Date(a.t)
  );

  const sel = document.getElementById('logFilter');
  const prev = sel.value;

  sel.innerHTML = '';

  const all = document.createElement('option');
  all.value = '';
  all.textContent = 'Everyone';
  sel.appendChild(all);

  [...new Set(logEntries.map(e=>e.u))].forEach(n=>{
    const o = document.createElement('option');
    o.value = n;
    o.textContent = n;
    sel.appendChild(o);
  });

  sel.value = prev;
  renderLog();

  document.getElementById('logModal').classList.add('active');
}

function renderLog(){
  const f = document.getElementById('logFilter').value;
  const body = document.getElementById('logBody');

  body.innerHTML = '';

  const rows = logEntries.filter(e => !f || e.u === f);

  if(!rows.length){
    body.innerHTML = '<tr><td colspan="3">No activity recorded yet.</td></tr>';
    return;
  }

  rows.forEach(e=>{
    const tr = document.createElement('tr');

    [
      new Date(e.t).toLocaleString(),
      e.u,
      e.a + (e.d ? ' - ' + e.d : '')
    ].forEach(txt=>{
      const td = document.createElement('td');
      td.textContent = txt;
      tr.appendChild(td);
    });

    body.appendChild(tr);
  });
}

function closeLog(){
  document.getElementById('logModal').classList.remove('active');
}

// ---------- User management ----------

function renderUsers(){
  const list = document.getElementById('userList');
  list.innerHTML = '';

  const users = getUsers(getAuth());

  if(!users.length){
    list.textContent = 'No staff users yet.';
    return;
  }

  users.forEach((u,i)=>{
    const row = document.createElement('div');
    row.className = 'user-row';

    const name = document.createElement('span');
    name.textContent = u.user;

    const rm = document.createElement('button');
    rm.className = 'btn danger small';
    rm.textContent = 'Remove';

    rm.onclick = () => {
      if(!confirm('Remove user "' + u.user + '"?')) return;

      const auth = getAuth();
      const arr = getUsers(auth);

      arr.splice(i,1);
      auth.users = arr;

      saveLocalAuth(auth);
      pushRemoteAuth(auth);
      logAction('Removed user', u.user);
      renderUsers();
    };

    row.appendChild(name);
    row.appendChild(rm);
    list.appendChild(row);
  });
}

function openUsers(){
  document.getElementById('usersMsg').textContent = '';
  document.getElementById('nuUser').value = '';
  document.getElementById('nuPass').value = '';

  renderUsers();
  document.getElementById('usersModal').classList.add('active');
}

function closeUsers(){
  document.getElementById('usersModal').classList.remove('active');
}

function addUser(){
  const u = document.getElementById('nuUser').value.trim();
  const p = document.getElementById('nuPass').value;
  const msg = document.getElementById('usersMsg');

  const auth = getAuth();
  const arr = getUsers(auth);

  msg.style.color = 'var(--danger)';

  if(!u || !p){
    msg.textContent = 'Enter both a user ID and a password.';
    return;
  }

  if(
    u.toLowerCase() === auth.user.toLowerCase() ||
    arr.some(x=>x.user.toLowerCase()===u.toLowerCase())
  ){
    msg.textContent = 'That user ID already exists.';
    return;
  }

  arr.push({user:u, pass:p});
  auth.users = arr;

  saveLocalAuth(auth);
  pushRemoteAuth(auth);
  logAction('Added user', u);

  document.getElementById('nuUser').value = '';
  document.getElementById('nuPass').value = '';

  msg.style.color = 'var(--success)';
  msg.textContent = 'User added. They can sign in on any connected desktop.';

  renderUsers();
}

// ---------- Login / logout ----------

async function handleLogin(){
  const user = document.getElementById('loginUser').value.trim();
  const pass = document.getElementById('loginPass').value;
  const errEl = document.getElementById('loginError');

  if(getAppsScriptUrl()){
    try{
      const remoteAuth = await remoteGet('auth');
      if(remoteAuth) saveLocalAuth(remoteAuth);
    }catch(e){
      setStatus('error', 'Google Apps Script connection failed.');
    }
  }

  const auth = getAuth();
  let matched = null;

  if(user === auth.user && pass === auth.pass){
    matched = {name:auth.user, admin:true};
  }else{
    const m = getUsers(auth).find(x => x.user === user && x.pass === pass);
    if(m) matched = {name:m.user, admin:false};
  }

  if(matched){
    currentUser = matched.name;
    isAdmin = matched.admin;

    document.querySelectorAll('.admin-only').forEach(b => {
      b.style.display = isAdmin ? 'block' : 'none';
    });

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

  }else{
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

  const rec = isAdmin
    ? auth
    : getUsers(auth).find(x => x.user === currentUser);

  if(!rec || cur !== rec.pass){
    msgEl.style.color = 'var(--danger)';
    msgEl.textContent = 'Current password is incorrect.';
    return;
  }

  const newUser = document.getElementById('newUser').value.trim();
  const newPass = document.getElementById('newPass').value;

  if(newUser){
    rec.user = newUser;
    currentUser = newUser;
  }

  if(newPass) rec.pass = newPass;

  if(!isAdmin){
    const arr = getUsers(auth);
    arr[arr.findIndex(x=>x.user===rec.user)] = rec;
    auth.users = arr;
  }

  logAction('Changed own login details', '');
  saveLocalAuth(auth);
  pushRemoteAuth(auth);

  msgEl.style.color = 'var(--success)';
  msgEl.textContent = 'Saved. This applies on every connected desktop next time they refresh.';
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

function saveGeminiSettings(){
  const key = document.getElementById('geminiKeyInput').value.trim();
  const msgEl = document.getElementById('geminiMsg');

  localStorage.setItem(GEMINI_KEY_STORAGE, key);

  msgEl.style.color = 'var(--success)';
  msgEl.textContent = key
    ? 'Saved on this computer only.'
    : 'Gemini key cleared from this computer.';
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

  const autoGrow = (el) => {
    el.style.height = 'auto';
    el.style.height = el.scrollHeight + 'px';
  };

  titleInput.oninput = (e) => {
    data[activeUnit][idx].title = e.target.value;
    autoGrow(e.target);
  };

  titleInput.onkeydown = (e) => {
    if(e.key === 'Enter') e.preventDefault();
  };

  setTimeout(() => autoGrow(titleInput), 0);

  const savedTag = document.createElement('div');
  savedTag.className = 'saved-tag';
  savedTag.textContent = task.updated
    ? ('Saved ' + new Date(task.updated).toLocaleString())
    : 'Not saved yet';

  top.appendChild(num);
  top.appendChild(titleInput);
  top.appendChild(savedTag);
  card.appendChild(top);

  card.appendChild(buildTaskNotepadSection(
    idx, 'intro', 'What is this task?',
    'Introduction',
    'Write a short introduction - what this task is and why it is done...'
  ));

  card.appendChild(buildTaskNotepadSection(
    idx, 'responsibilities', 'Responsibilities',
    'Responsibilities',
    'Write who is responsible for what in this task...'
  ));

  card.appendChild(buildTaskNotepadSection(
    idx, 'tools', 'Tools',
    'Tools',
    'List the tools, systems, forms or documents needed for this task...'
  ));

  const stepsHeader = document.createElement('div');
  stepsHeader.className = 'steps-header';

  const stepsTitle = document.createElement('span');
  stepsTitle.className = 'steps-title';
  stepsTitle.textContent = 'Procedure Steps';

  const stepsCount = document.createElement('span');
  stepsCount.className = 'steps-count';
  stepsCount.textContent = task.steps.length +
    (task.steps.length === 1 ? ' step' : ' steps');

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

    stepInput.oninput = (e) => {
      data[activeUnit][idx].steps[sIdx].text = e.target.value;
    };

    const hasExtra = !!(step.notesHtml && step.notesHtml.trim()) ||
      step.photos.length > 0;

    const notesToggle = document.createElement('button');
    notesToggle.className = 'step-notes-toggle';
    notesToggle.type = 'button';
    notesToggle.textContent = openStepNotes.has(stepKey)
      ? 'Hide notes'
      : (hasExtra ? 'View notes' : '+ Notes');

    notesToggle.onclick = () => {
      if(openStepNotes.has(stepKey)){
        openStepNotes.delete(stepKey);
      }else{
        openStepNotes.add(stepKey);
      }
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

  addStepBtn.onclick = () => {
    data[activeUnit][idx].steps.push(normalizeStep(''));
    renderTasks();
  };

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

    logAction(
      'Added comment',
      taskLabel(idx) + ': ' + val.slice(0,120)
    );

    data[activeUnit][idx].comments.push({
      text:val,
      date:new Date().toISOString()
    });

    data[activeUnit][idx].updated = new Date().toISOString();

    saveLocalData();
    pushRemoteData({unit:activeUnit, idx});
    renderTasks();
  };

  addRow.appendChild(textarea);
  addRow.appendChild(addCommentBtn);
  card.appendChild(addRow);

  // Attachments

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

  // Task actions

  const actions = document.createElement('div');
  actions.className = 'task-actions';

  const saveBtn = document.createElement('button');
  saveBtn.className = 'btn small';
  saveBtn.textContent = 'Save';

  saveBtn.onclick = () => {
    const t = data[activeUnit][idx];

    logAction(
      'Saved task',
      taskLabel(idx) + ' - ' + (t.steps||[]).length +
      ' step(s): ' + JSON.stringify(t.steps||[]).slice(0,300)
    );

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

    if(confirm(
      'Clear Task ' + (idx+1) + ' in ' + label +
      '? This removes its title, steps and comments everywhere it is shared.'
    )){
      const old = data[activeUnit][idx];

      logAction(
        'DELETED task',
        taskLabel(idx) + ' - previous title: ' +
        (old.title||'') + ' | steps: ' +
        JSON.stringify(old.steps||[]).slice(0,400)
      );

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

// ---------- File handling ----------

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

      data[activeUnit][idx].attachments.push({
        name:file.name,
        dataUrl:dataUrl,
        added:new Date().toISOString()
      });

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

// ---------- Step notes ----------

function buildStepNotesPanel(idx, sIdx, step, stepKey){
  const panel = document.createElement('div');
  panel.className = 'step-notes-panel';

  const toolbar = document.createElement('div');
  toolbar.className = 'rt-toolbar';

  const editor = document.createElement('div');
  editor.className = 'rt-editor';
  editor.contentEditable = 'true';
  editor.setAttribute(
    'data-placeholder',
    'Write how to do this step - formatting and photos below...'
  );
  editor.innerHTML = step.notesHtml || '';

  editor.oninput = () => {
    data[activeUnit][idx].steps[sIdx].notesHtml = editor.innerHTML;
  };

  function addToolBtn(label, title, onRun){
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'rt-btn';
    b.textContent = label;
    b.title = title;

    b.onmousedown = (e) => e.preventDefault();
    b.onclick = () => {
      editor.focus();
      onRun();
      editor.focus();
    };

    toolbar.appendChild(b);
    return b;
  }

  addToolBtn('B', 'Bold', () => document.execCommand('bold'));
  addToolBtn('•', 'Bullet points', () => document.execCommand('insertUnorderedList'));

  function addColorBtn(hex, title){
    const b = addToolBtn('', title, () => {
      document.execCommand('foreColor', false, hex);
    });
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

  const hasContent = !!(notepad.html && notepad.html.trim()) ||
    notepad.photos.length > 0;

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
  toggle.textContent = isOpen
    ? 'Hide'
    : (hasContent ? 'View / edit' : '+ Add');

  toggle.onclick = () => {
    if(openStepNotes.has(key)){
      openStepNotes.delete(key);
    }else{
      openStepNotes.add(key);
    }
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

  editor.oninput = () => {
    data[activeUnit][idx][field].html = editor.innerHTML;
  };

  function addToolBtn(text, tip, run){
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'rt-btn';
    b.textContent = text;
    b.title = tip;

    b.onmousedown = (e) => e.preventDefault();
    b.onclick = () => {
      editor.focus();
      run();
      editor.focus();
    };

    toolbar.appendChild(b);
    return b;
  }

  addToolBtn('B', 'Bold', () => document.execCommand('bold'));
  addToolBtn('\u2022', 'Bullet points', () => {
    document.execCommand('insertUnorderedList');
  });

  [
    ['#2563EB','Blue text'],
    ['#111827','Black text'],
    ['#DC2626','Red text']
  ].forEach(c => {
    const b = addToolBtn('', c[1], () => {
      document.execCommand('foreColor', false, c[0]);
    });
    b.classList.add('rt-color-dot');
    b.style.background = c[0];
  });

  panel.appendChild(toolbar);
  panel.appendChild(editor);

  const photosWrap = document.createElement('div');
  photosWrap.className = 'step-photos';

  notepad.photos.forEach((photo, pIdx) => {
    const thumb = document.createElement('div');
    thumb.className = 'step-photo';

    const img = document.createElement('img');
    img.src = photo.dataUrl;
    img.title = photo.name || 'Open photo';
    img.onclick = () => window.open(photo.dataUrl, '_blank');

    const rm = document.createElement('button');
    rm.innerHTML = '&times;';
    rm.title = 'Remove photo';

    rm.onclick = () => {
      if(confirm('Remove this photo?')){
        data[activeUnit][idx][field].photos.splice(pIdx,1);
        data[activeUnit][idx].updated = new Date().toISOString();

        saveLocalData();
        pushRemoteData({unit:activeUnit, idx});
        renderTasks();
      }
    };

    thumb.appendChild(img);
    thumb.appendChild(rm);
    photosWrap.appendChild(thumb);
  });

  const photoInput = document.createElement('input');
  photoInput.type = 'file';
  photoInput.accept = 'image/*';
  photoInput.multiple = true;
  photoInput.style.display = 'none';
  photoInput.onchange = (e) => attachNotepadPhotos(idx, field, e.target.files);

  const addPhoto = document.createElement('button');
  addPhoto.type = 'button';
  addPhoto.className = 'step-photo-add';
  addPhoto.textContent = '+ Photo';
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

      data[activeUnit][idx][field].photos.push({
        name:file.name,
        dataUrl,
        added:new Date().toISOString()
      });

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

      data[activeUnit][idx].steps[sIdx].photos.push({
        name:file.name,
        dataUrl,
        added:new Date().toISOString()
      });

    }catch(e){
      alert('Could not read "' + file.name + '". Please try again.');
    }
  }

  data[activeUnit][idx].updated = new Date().toISOString();

  saveLocalData();
  pushRemoteData({unit:activeUnit, idx});
  renderTasks();
}

// ---------- PDF download ----------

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

  [
    ['What is this task?', task.intro],
    ['Responsibilities', task.responsibilities],
    ['Tools', task.tools]
  ].forEach(pair => {
    const txt = stripHtmlToText(pair[1].html);

    if(txt || pair[1].photos.length){
      addWrapped(pair[0], 12, true);

      if(txt){
        txt.split('\n').filter(l => l.trim()).forEach(line => {
          addWrapped(line, 11, false);
        });
      }

      if(pair[1].photos.length){
        addWrapped(
          '(' + pair[1].photos.length + ' photo' +
          (pair[1].photos.length===1?'':'s') +
          ' attached - open the task in the app to view)',
          9,
          false
        );
      }

      y += 6;
    }
  });

  addWrapped('Procedure Steps', 12, true);

  if(task.steps.length === 0){
    addWrapped('(none added)', 11, false);
  }else{
    task.steps.forEach((s,i) => {
      addWrapped((i+1) + '. ' + (s.text || '(empty)'), 11, false);

      const notesText = stripHtmlToText(s.notesHtml);

      if(notesText){
        notesText.split('\n').filter(l=>l.trim()).forEach(line => {
          addWrapped('   ' + line, 10, false);
        });
      }

      if(s.photos && s.photos.length){
        addWrapped(
          '   (' + s.photos.length + ' photo' +
          (s.photos.length===1?'':'s') +
          ' attached - open the task in the app to view)',
          9,
          false
        );
      }
    });
  }

  y += 6;
  addWrapped('Comments', 12, true);

  if(task.comments.length === 0){
    addWrapped('(none added)', 11, false);
  }else{
    task.comments.forEach(c => {
      addWrapped(
        '[' + (c.date ? new Date(c.date).toLocaleString() : '') +
        '] ' + c.text,
        11,
        false
      );
    });
  }

  y += 6;
  addWrapped('Attached PDFs', 12, true);

  if(task.attachments.length === 0){
    addWrapped('(none attached - open the task in the app to view attachments)', 11, false);
  }else{
    task.attachments.forEach(a => {
      addWrapped('- ' + a.name, 11, false);
    });
  }

  y += 10;

  doc.setFontSize(9);
  doc.setFont(undefined, 'normal');
  doc.setTextColor(120,120,120);

  addWrapped(
    'Last saved: ' +
    (task.updated ? new Date(task.updated).toLocaleString() : 'not saved yet'),
    9,
    false
  );

  const safeUnit = unitKey.replace(/[^a-z0-9]/gi,'');
  const safeTitle = title.replace(/[^a-z0-9]+/gi,'_').slice(0,40) || 'task';

  doc.save(
    safeUnit + '_Task' +
    String(idx+1).padStart(2,'0') + '_' +
    safeTitle + '.pdf'
  );
}

// ---------- IVS Smart Assistant: app help, task search and task review ----------

const AI_MODEL_ID = 'SmolLM2-360M-Instruct-q4f16_1-MLC';
let aiState = 'unchecked';
let aiEngine = null;
let aiLoadPromise = null;

function setAiStatus(kind, message){
  const el = document.getElementById('askAiStatus');
  if(!el) return;
  el.className = 'ask-ai-status' + (kind ? ' ' + kind : '');
  el.textContent = message;
}

function ivsTaskText(value){
  return stripHtmlToText(value && value.html ? value.html : '');
}

function ivsGetSavedTasks(){
  const rows = [];
  UNITS.forEach(unit => {
    (data && Array.isArray(data[unit.key]) ? data[unit.key] : []).forEach((raw, index) => {
      const task = normalizeTask(raw);
      if(task.title.trim()) rows.push({unitKey:unit.key, unitLabel:unit.label, idx:index, task});
    });
  });
  return rows;
}

function ivsIsAppHelpQuery(q){
  return /\b(app|application|system|website|button|menu|sidebar|login|log in|logout|log out|account|user|staff|unit|dashboard|activity log|gemini|shared storage|sync|synchroni[sz]e|how do i|how can i|where can i|what does)\b/i.test(q);
}

function ivsAppHelpAnswer(query){
  const q = query.toLowerCase();
  const answers = [];
  if(/\b(unit|visa|documentation|verification)\b/.test(q)){
    answers.push('The app has three work areas: Visa Unit, Documentation Unit, and Verification Unit. Use the unit navigation to open the relevant unit.');
  }
  if(/\b(task|tasks|procedure|step|responsibilit|tool|comment|attachment)\b/.test(q)){
    answers.push('Each unit contains task records. A task can store its title, introduction, responsibilities, tools, procedure steps, comments and attachments. Open the relevant unit and select the task to view or edit its saved information.');
  }
  if(/\b(login|log in|logout|log out|password|account|staff|user)\b/.test(q)){
    answers.push('Use the login screen to enter an existing staff account. User and account management options are available in the app for authorised staff. Never share your password or Gemini API key in the assistant chat.');
  }
  if(/\b(activity|log)\b/.test(q)){
    answers.push('The app includes an activity log for viewing recorded actions. Open the activity-log option in the app navigation or management area if it is available to your account.');
  }
  if(/\b(shared storage|sync|synchroni[sz]e|google apps script)\b/.test(q)){
    answers.push('The app supports local browser storage and can synchronise data through the configured Apps Script connection. Shared synchronisation works only when the Apps Script URL has been configured correctly.');
  }
  if(/\b(gemini|ai key|api key)\b/.test(q)){
    answers.push('Gemini can be configured in the app AI settings. Keep the API key private. In the current browser-based design, a key stored in browser storage is not suitable protection for sensitive production use; a secured backend is recommended.');
  }
  if(/\b(assistant|chatbot|ask)\b/.test(q)){
    answers.push('IVS Smart Assistant can explain known app workflows, search saved tasks across all three units, list tasks, and review task records for missing information. It should not be used as a source of official BOI policy or approval decisions.');
  }
  return answers.length ? answers.join('\n\n') : 'I can help with IVS Office Manager features and information saved in its Visa, Documentation and Verification task records. Please ask about a specific app feature or saved task.';
}

async function checkAiSupport(){
  if(getGeminiKey()){
    setAiStatus('ready','Gemini is configured. If it is unavailable, the assistant will use built-in task search.');
    return;
  }
  if(!navigator.gpu){
    aiState = 'unsupported';
    setAiStatus('unsupported','On-device AI is not supported in this browser. Built-in app help and task search are still available.');
    return;
  }
  setAiStatus('', 'On-device AI is available. The model downloads the first time it is used.');
}

async function ensureAiEngine(botBubble){
  if(aiState === 'ready') return aiEngine;
  if(aiState === 'unsupported' || !navigator.gpu) return null;
  if(botBubble) botBubble.textContent = 'Loading on-device AI. This may take a few minutes the first time...';
  setAiStatus('loading','Loading on-device AI...');
  if(!aiLoadPromise){
    aiState = 'loading';
    aiLoadPromise = (async () => {
      const mod = await window.__webllmPromise;
      if(!mod) throw new Error('On-device AI library could not be loaded.');
      return await mod.CreateMLCEngine(AI_MODEL_ID, {
        initProgressCallback: report => {
          const pct = report && typeof report.progress === 'number' ? Math.round(report.progress * 100) : null;
          const msg = 'Loading on-device AI' + (pct === null ? '...' : ' ' + pct + '%');
          if(botBubble) botBubble.textContent = msg;
          setAiStatus('loading',msg);
        }
      });
    })();
  }
  try{
    aiEngine = await aiLoadPromise;
    aiState = 'ready';
    setAiStatus('ready','On-device AI is ready. Answers are limited to the app and saved task context.');
    return aiEngine;
  }catch(error){
    aiState = 'unsupported';
    setAiStatus('unsupported','On-device AI could not be loaded. Built-in app help and task search remain available.');
    return null;
  }
}

function formatTaskForAI(record){
  const t = record.task;
  const lines = [record.unitLabel + ' — Task ' + (record.idx + 1) + ': ' + t.title];
  const fields = [
    ['Introduction', ivsTaskText(t.intro)],
    ['Responsibilities', ivsTaskText(t.responsibilities)],
    ['Tools', ivsTaskText(t.tools)]
  ];
  fields.forEach(([label,value]) => { if(value) lines.push(label + ': ' + value); });
  if(t.steps.length){
    lines.push('Procedure steps:');
    t.steps.forEach((step,i) => {
      const note = stripHtmlToText(step.notesHtml || '');
      lines.push((i+1) + '. ' + (step.text || '[empty step]') + (note ? ' — ' + note : ''));
    });
  }
  if(t.comments.length) lines.push('Comments: ' + t.comments.map(c => c.text || '').filter(Boolean).join(' | '));
  return lines.join('\n');
}

const ASK_STOPWORDS = new Set(['a','an','the','is','are','was','were','what','whats','which','who','how','why','when','where','of','for','to','in','on','at','by','with','about','me','my','you','your','please','can','could','would','will','do','does','did','tell','show','give','i','want','know','need','this','that','these','those','it','its','and','or','be','there','any','all','list','task','tasks']);
function askStem(word){
  word = word.toLowerCase();
  if(word.length > 4){
    if(word.endsWith('ing')) return word.slice(0,-3);
    if(word.endsWith('ies')) return word.slice(0,-3) + 'y';
    if(word.endsWith('ed')) return word.slice(0,-2);
    if(word.endsWith('es')) return word.slice(0,-2);
    if(word.endsWith('s')) return word.slice(0,-1);
  }
  return word;
}
function askTokenize(value){
  return (value || '').toLowerCase().replace(/[^a-z0-9\s]/g,' ').split(/\s+/).filter(w => w.length > 1 && !ASK_STOPWORDS.has(w)).map(askStem);
}
function askLevenshtein(a,b){
  const dp = Array.from({length:a.length+1},() => new Array(b.length+1).fill(0));
  for(let i=0;i<=a.length;i++) dp[i][0] = i;
  for(let j=0;j<=b.length;j++) dp[0][j] = j;
  for(let i=1;i<=a.length;i++) for(let j=1;j<=b.length;j++) dp[i][j] = a[i-1] === b[j-1] ? dp[i-1][j-1] : 1 + Math.min(dp[i-1][j],dp[i][j-1],dp[i-1][j-1]);
  return dp[a.length][b.length];
}
function askWordScore(a,b){
  if(a === b) return 1;
  if(b.startsWith(a) || a.startsWith(b)) return 0.7;
  if(Math.min(a.length,b.length) >= 4 && askLevenshtein(a,b) <= 1) return 0.5;
  return 0;
}
function searchTasks(query){
  const queryTokens = askTokenize(query);
  if(!queryTokens.length) return [];
  const results = [];
  ivsGetSavedTasks().forEach(record => {
    const t = record.task;
    const titleTokens = askTokenize(t.title);
    const bodyTokens = askTokenize([
      ivsTaskText(t.intro), ivsTaskText(t.responsibilities), ivsTaskText(t.tools),
      ...t.steps.map(s => (s.text || '') + ' ' + stripHtmlToText(s.notesHtml || '')),
      ...t.comments.map(c => c.text || '')
    ].join(' '));
    let score = 0;
    queryTokens.forEach(qw => {
      let titleBest = 0, bodyBest = 0;
      titleTokens.forEach(tw => titleBest = Math.max(titleBest,askWordScore(qw,tw)));
      bodyTokens.forEach(tw => bodyBest = Math.max(bodyBest,askWordScore(qw,tw)));
      score += titleBest * 3 + bodyBest * 1.5;
    });
    if(t.title.toLowerCase().includes(query.toLowerCase().trim())) score += 5;
    if(score > 0) results.push({...record,score});
  });
  results.sort((a,b) => b.score-a.score);
  if(results.length > 1 && results[0].score >= results[1].score * 1.8) return results.slice(0,1);
  return results.slice(0,6);
}

const ASK_ORDINALS = {first:1,second:2,third:3,fourth:4,fifth:5,sixth:6,seventh:7,eighth:8,ninth:9,tenth:10,eleventh:11,twelfth:12,thirteenth:13};
function extractOrdinalNumber(q){
  const m = q.match(/\b(\d{1,3})(st|nd|rd|th)?\b/);
  if(m) return parseInt(m[1],10);
  for(const word in ASK_ORDINALS) if(new RegExp('\\b'+word+'\\b').test(q)) return ASK_ORDINALS[word];
  return null;
}
function extractUnitFromQuery(q){
  for(const unit of UNITS) if(new RegExp('\\b'+unit.key+'\\b').test(q)) return unit.key;
  if(/\bvisa\b/.test(q)) return 'visa';
  if(/\bdocumentation\b/.test(q)) return 'documentation';
  if(/\bverification\b/.test(q)) return 'verification';
  return null;
}
function handlePositionQuery(query){
  const q = query.toLowerCase();
  if(!/\btask\b/.test(q)) return null;
  const number = extractOrdinalNumber(q);
  if(!number || number < 1) return null;
  const unitKey = extractUnitFromQuery(q) || activeUnit;
  const task = normalizeTask((data && data[unitKey] || [])[number-1]);
  return {unitLabel:UNITS.find(u => u.key === unitKey).label,unitKey,idx:number-1,task};
}
function isListAllQuery(query){
  return /\ball tasks?\b|\bevery task\b|\ball units?\b|\ball three units\b|\blist (all|everything|tasks)\b|\bshow (me )?(all|everything)\b|\bwhat tasks\b/i.test(query);
}
function isTaskAuditQuery(query){
  return /\b(incomplete|incompletions|missing information|missing details|review|audit|check all|check the tasks|what is missing|empty fields|task quality)\b/i.test(query);
}
function ivsAuditTask(record){
  const t = record.task;
  const missing = [];
  if(!t.title.trim()) missing.push('task title');
  if(!ivsTaskText(t.intro)) missing.push('introduction');
  if(!ivsTaskText(t.responsibilities)) missing.push('responsibilities');
  if(!ivsTaskText(t.tools)) missing.push('tools');
  if(!t.steps.length) missing.push('procedure steps');
  else if(t.steps.some(s => !(s.text || '').trim())) missing.push('one or more empty procedure steps');
  return missing;
}
function buildTaskAudit(botBubble){
  const records = ivsGetSavedTasks();
  const incomplete = records.map(r => ({record:r,missing:ivsAuditTask(r)})).filter(x => x.missing.length);
  const summary = document.createElement('p');
  summary.textContent = 'Reviewed ' + records.length + ' saved task(s). ' + incomplete.length + ' task(s) have one or more missing fields. This checks whether information is present; it does not judge whether the content is correct.';
  botBubble.appendChild(summary);
  if(!incomplete.length){
    const ok = document.createElement('p'); ok.textContent = 'No missing core fields were detected in the saved tasks.'; botBubble.appendChild(ok); return;
  }
  incomplete.forEach(item => {
    const block = document.createElement('div'); block.className = 'match-block';
    const heading = document.createElement('div'); heading.className = 'match-title';
    heading.textContent = item.record.unitLabel + ' — Task ' + (item.record.idx+1) + ': ' + item.record.task.title;
    const detail = document.createElement('div'); detail.className = 'match-comment';
    detail.textContent = 'Missing: ' + item.missing.join(', ');
    block.appendChild(heading); block.appendChild(detail); botBubble.appendChild(block);
  });
}
function renderMatchBlock(botBubble,record){
  const block = document.createElement('div'); block.className = 'match-block';
  const heading = document.createElement('div'); heading.className = 'match-title';
  heading.textContent = record.task.title + ' (' + record.unitLabel + ', Task ' + (record.idx+1) + ')';
  block.appendChild(heading);
  const intro = ivsTaskText(record.task.intro);
  if(intro){ const p=document.createElement('p'); p.textContent='Introduction: '+intro; block.appendChild(p); }
  if(record.task.steps.length){
    const label=document.createElement('p'); label.textContent='Procedure steps:'; block.appendChild(label);
    const ol=document.createElement('ol');
    record.task.steps.forEach(step=>{const li=document.createElement('li');li.textContent=step.text || '[empty step]';ol.appendChild(li);});
    block.appendChild(ol);
  }
  if(record.task.comments.length){const c=document.createElement('div');c.className='match-comment';c.textContent='Latest comment: '+(record.task.comments[record.task.comments.length-1].text || '');block.appendChild(c);}
  botBubble.appendChild(block);
}
function renderAllTasks(botBubble){
  UNITS.forEach(unit=>{
    const block=document.createElement('div');block.className='match-block';
    const heading=document.createElement('div');heading.className='match-title';heading.textContent=unit.label;block.appendChild(heading);
    const entries=ivsGetSavedTasks().filter(r=>r.unitKey===unit.key);
    if(!entries.length){const p=document.createElement('p');p.textContent='No titled tasks have been saved in this unit.';block.appendChild(p);}
    else {const ol=document.createElement('ol');entries.forEach(r=>{const li=document.createElement('li');li.textContent='Task '+(r.idx+1)+': '+r.task.title;ol.appendChild(li);});block.appendChild(ol);}
    botBubble.appendChild(block);
  });
}
function buildContextForAI(query){
  const position=handlePositionQuery(query);
  if(position && position.task.title) return formatTaskForAI(position);
  const matches=searchTasks(query);
  if(!matches.length) return 'No matching saved task was found.';
  return matches.map(formatTaskForAI).join('\n\n---\n\n');
}
function buildAskSystemPrompt(context){
  return 'You are IVS Smart Assistant inside IVS Office Manager. Your scope is only this app and its saved Visa, Documentation and Verification task records. Do not answer unrelated general questions. Do not invent app features, official rules, task steps, dates or decisions. Use only the context below. If information is absent, say it is not saved in the app. Do not expose passwords, API keys or private account information. Keep the answer clear and practical.\n\nVERIFIED SAVED TASK CONTEXT:\n'+context;
}
async function askGemini(query,botBubble){
  const key=getGeminiKey(); if(!key) return false;
  try{
    if(botBubble) botBubble.textContent='Checking the saved task information...';
    const response=await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent',{
      method:'POST',headers:{'Content-Type':'application/json','x-goog-api-key':key},
      body:JSON.stringify({system_instruction:{parts:[{text:buildAskSystemPrompt(buildContextForAI(query))}]},contents:[{role:'user',parts:[{text:query}]}]})
    });
    if(!response.ok) throw new Error('Gemini request failed');
    const result=await response.json();
    const answer=result && result.candidates && result.candidates[0] && result.candidates[0].content && result.candidates[0].content.parts ? result.candidates[0].content.parts.map(p=>p.text||'').join('\n').trim() : '';
    if(!answer) return false;
    botBubble.textContent=answer; return true;
  }catch(error){return false;}
}
async function askAI(query,botBubble){
  if(await askGemini(query,botBubble)) return true;
  const engine=await ensureAiEngine(botBubble); if(!engine) return false;
  try{
    const reply=await engine.chat.completions.create({messages:[{role:'system',content:buildAskSystemPrompt(buildContextForAI(query))},{role:'user',content:query}],temperature:0.1});
    const answer=reply && reply.choices && reply.choices[0] && reply.choices[0].message ? reply.choices[0].message.content.trim() : '';
    if(!answer) return false;
    botBubble.textContent=answer; return true;
  }catch(error){return false;}
}
function openAsk(){
  const modal=document.getElementById('askModal'); if(modal) modal.classList.add('active');
  const input=document.getElementById('askInput'); if(input) input.focus();
  if(aiState==='unchecked') checkAiSupport();
}
function closeAsk(){const modal=document.getElementById('askModal');if(modal)modal.classList.remove('active');}
function renderDeterministicAnswer(botBubble,query){
  if(ivsIsAppHelpQuery(query)){botBubble.textContent=ivsAppHelpAnswer(query);return;}
  if(isTaskAuditQuery(query)){buildTaskAudit(botBubble);return;}
  const position=handlePositionQuery(query);
  if(position){
    if(position.task.title) renderMatchBlock(botBubble,position);
    else botBubble.textContent='Task '+(position.idx+1)+' in '+position.unitLabel+' is currently empty.';
    return;
  }
  if(isListAllQuery(query)){renderAllTasks(botBubble);return;}
  const matches=searchTasks(query);
  if(!matches.length){botBubble.textContent='I could not find matching information in the saved task records. Try a task title, unit name, or a specific keyword.';return;}
  matches.forEach(record=>renderMatchBlock(botBubble,record));
}
async function sendAskQuestion(){
  const input=document.getElementById('askInput'); if(!input) return;
  const query=input.value.trim(); if(!query) return;
  input.value='';
  const empty=document.getElementById('askEmptyNote');if(empty)empty.remove();
  const log=document.getElementById('askLog');if(!log)return;
  const userRow=document.createElement('div');userRow.className='chat-row user';
  const userBubble=document.createElement('div');userBubble.className='chat-bubble';userBubble.textContent=query;userRow.appendChild(userBubble);log.appendChild(userRow);
  const botRow=document.createElement('div');botRow.className='chat-row bot';
  const botBubble=document.createElement('div');botBubble.className='chat-bubble';botRow.appendChild(botBubble);log.appendChild(botRow);
  log.scrollTop=log.scrollHeight;
  const appHelp=ivsIsAppHelpQuery(query);
  const audit=isTaskAuditQuery(query);
  const list=isListAllQuery(query);
  const position=handlePositionQuery(query);
  if(appHelp || audit || list || position){renderDeterministicAnswer(botBubble,query);}
  else {
    const aiAnswered=await askAI(query,botBubble);
    if(!aiAnswered) renderDeterministicAnswer(botBubble,query);
  }
  log.scrollTop=log.scrollHeight;
}

// ---------- Init ----------
initStorage();