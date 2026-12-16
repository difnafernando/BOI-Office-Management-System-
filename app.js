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
    (a,b) => new Date(b.t) - new Date(a.t)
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

// ============================================================
// IVS SMART ASSISTANT
// Part 1 of 2
// Keeps the existing app functions and adds verified app
// knowledge and task completeness checking.
// ============================================================

const AI_MODEL_ID = 'SmolLM2-360M-Instruct-q4f16_1-MLC';

let aiState = 'unchecked';
let aiEngine = null;
let aiLoadPromise = null;

// ---------- Assistant status ----------

function setAiStatus(kind, message){
  const el = document.getElementById('askAiStatus');
  if(!el) return;

  el.className = 'ask-ai-status' + (kind ? ' ' + kind : '');
  el.textContent = message;
}

// ---------- Safe text helpers ----------

function assistantPlainText(html){
  return stripHtmlToText(html || '');
}

function assistantHasText(value){
  return typeof value === 'string' && value.trim().length > 0;
}

// ---------- Verified application knowledge ----------

const IVS_APP_KNOWLEDGE = [
  {
    keywords: ['login', 'log in', 'sign in', 'password', 'account'],
    answer:
      'To access IVS Office Manager, enter your user ID and password on the login screen. ' +
      'Your account details are checked by the application. Use the account settings page ' +
      'to change your own login details.'
  },
  {
    keywords: ['logout', 'log out', 'sign out'],
    answer:
      'Use the Logout option to leave IVS Office Manager. The application records a sign-out activity.'
  },
  {
    keywords: ['unit', 'units', 'visa', 'documentation', 'verification'],
    answer:
      'IVS Office Manager has three work units: Visa Unit, Documentation Unit, and Verification Unit. ' +
      'Use the unit navigation buttons to switch between them.'
  },
  {
    keywords: ['add task', 'new task', 'task slot', 'create task'],
    answer:
      'Use the Add Task option to create another task slot in the currently selected unit. ' +
      'You can enter a task title, introduction, responsibilities, tools, and procedure steps.'
  },
  {
    keywords: ['introduction', 'intro', 'task description'],
    answer:
      'The Introduction section describes what the task is and why it is done. ' +
      'Open the Introduction section and enter the information.'
  },
  {
    keywords: ['responsibility', 'responsibilities'],
    answer:
      'The Responsibilities section records who is responsible for each part of a task.'
  },
  {
    keywords: ['tools', 'systems', 'forms', 'documents'],
    answer:
      'The Tools section records the tools, systems, forms, or documents needed to complete a task.'
  },
  {
    keywords: ['procedure', 'steps', 'step'],
    answer:
      'Use the Procedure Steps section to add the task procedure. Select Add Step to create a step. ' +
      'You can also add notes and photos to a step.'
  },
  {
    keywords: ['photo', 'photos', 'image', 'images'],
    answer:
      'The application supports photos in task information and procedure-step notes. ' +
      'Use the photo option in the relevant section.'
  },
  {
    keywords: ['comment', 'comments'],
    answer:
      'Use the Comments section inside a task to add a comment. Comments are saved with the task.'
  },
  {
    keywords: ['pdf', 'attachment', 'attachments', 'attach'],
    answer:
      'Use the Attach PDF option inside a task to attach PDF documents. ' +
      'The application also allows you to open or remove attached PDFs.'
  },
  {
    keywords: ['save', 'saving', 'saved'],
    answer:
      'Use the Save button on a task to save its latest information. ' +
      'The application stores a local copy and attempts to synchronise with Google Apps Script ' +
      'when a URL is configured in config.js.'
  },
  {
    keywords: ['download', 'export', 'pdf export'],
    answer:
      'Use the Download button on a task to export its information as a PDF document.'
  },
  {
    keywords: ['delete', 'remove task', 'clear task'],
    answer:
      'Use the Delete button on a task to clear that task. The application asks for confirmation first. ' +
      'Be careful because the task information is removed from the shared data when synchronisation is enabled.'
  },
  {
    keywords: ['refresh', 'synchronise', 'synchronization', 'sync', 'google apps script'],
    answer:
      'The application can synchronise task data and account data through the Google Apps Script URL ' +
      'configured in config.js. It also checks for updates periodically while the main screen is open. ' +
      'If the URL is not configured or the connection fails, the local saved copy remains available.'
  },
  {
    keywords: ['activity', 'activity log', 'history', 'actions'],
    answer:
      'The Activity Log records actions such as signing in, signing out, saving tasks, and managing users. ' +
      'It is not a complete version history of every edit.'
  },
  {
    keywords: ['staff', 'user management', 'add user', 'remove user'],
    answer:
      'The user-management section allows the administrator to add or remove staff accounts. ' +
      'Administrator-only options are displayed to the administrator account.'
  },
  {
    keywords: ['gemini', 'ai key', 'api key'],
    answer:
      'The application has a Gemini settings section for entering an API key. ' +
      'The current version stores that key in this browser’s local storage. ' +
      'This is not suitable for securely protecting a key in a shared production system.'
  },
  {
    keywords: ['chatbot', 'smart assistant', 'ask assistant', 'ask about tasks'],
    answer:
      'IVS Smart Assistant can explain verified application functions, search saved task information, ' +
      'and check task records for missing information.'
  }
];

// ---------- Find verified app feature information ----------

function getAppKnowledgeAnswer(query){
  const q = String(query || '').toLowerCase();

  let bestMatch = null;
  let bestScore = 0;

  IVS_APP_KNOWLEDGE.forEach(item => {
    let score = 0;

    item.keywords.forEach(keyword => {
      if(q.includes(keyword.toLowerCase())){
        score += keyword.includes(' ') ? 3 : 1;
      }
    });

    if(score > bestScore){
      bestScore = score;
      bestMatch = item;
    }
  });

  return bestMatch ? bestMatch.answer : null;
}

// ---------- Task completeness review ----------

function assistantTaskIsUsed(task){
  const t = normalizeTask(task);

  return assistantHasText(t.title) ||
    assistantHasText(assistantPlainText(t.intro.html)) ||
    assistantHasText(assistantPlainText(t.responsibilities.html)) ||
    assistantHasText(assistantPlainText(t.tools.html)) ||
    t.steps.some(s =>
      assistantHasText(s.text) ||
      assistantHasText(assistantPlainText(s.notesHtml)) ||
      (s.photos && s.photos.length > 0)
    ) ||
    t.comments.length > 0 ||
    t.attachments.length > 0;
}

function reviewOneTask(unit, task, index){
  const t = normalizeTask(task);
  const missing = [];

  if(!assistantHasText(t.title)){
    missing.push('Task title');
  }

  if(!assistantHasText(assistantPlainText(t.intro.html))){
    missing.push('Introduction');
  }

  if(!assistantHasText(assistantPlainText(t.responsibilities.html))){
    missing.push('Responsibilities');
  }

  if(!assistantHasText(assistantPlainText(t.tools.html))){
    missing.push('Tools');
  }

  if(t.steps.length === 0){
    missing.push('Procedure steps');
  }else{
    const emptySteps = [];

    t.steps.forEach((step, stepIndex) => {
      const hasStepText = assistantHasText(step.text);
      const hasNotes = assistantHasText(
        assistantPlainText(step.notesHtml)
      );

      if(!hasStepText && !hasNotes){
        emptySteps.push(stepIndex + 1);
      }
    });

    if(emptySteps.length){
      missing.push(
        'Empty procedure step(s): ' + emptySteps.join(', ')
      );
    }
  }

  return {
    unit: unit.label,
    unitKey: unit.key,
    taskNumber: index + 1,
    title: t.title || '(Untitled task)',
    missing,
    complete: missing.length === 0
  };
}

function reviewAllTasks(){
  const report = [];

  UNITS.forEach(unit => {
    const tasks = data && Array.isArray(data[unit.key])
      ? data[unit.key]
      : [];

    tasks.forEach((task, index) => {
      if(!assistantTaskIsUsed(task)) return;

      report.push(
        reviewOneTask(unit, task, index)
      );
    });
  });

  return report;
}

function buildTaskAuditAnswer(){
  const report = reviewAllTasks();

  if(report.length === 0){
    return 'There are no tasks with saved content to review yet.';
  }

  const incomplete = report.filter(item => !item.complete);
  const complete = report.filter(item => item.complete);

  let answer = 'TASK COMPLETENESS REVIEW\n\n';

  answer += 'Tasks reviewed: ' + report.length + '\n';
  answer += 'Complete tasks: ' + complete.length + '\n';
  answer += 'Tasks with missing information: ' + incomplete.length + '\n\n';

  if(incomplete.length === 0){
    answer += 'No missing required sections were found in the saved tasks.';
    return answer;
  }

  answer += 'TASKS THAT NEED ATTENTION:\n\n';

  incomplete.forEach(item => {
    answer += item.unit +
      ' - Task ' + item.taskNumber +
      ': ' + item.title + '\n';

    answer += 'Missing: ' + item.missing.join(', ') + '\n\n';
  });

  answer +=
    'This is an automatic completeness check based on empty fields. ' +
    'It does not confirm whether the procedure itself is correct or approved.';

  return answer;
}

// ---------- Detect task-review questions ----------

function isTaskAuditQuery(query){
  const q = String(query || '').toLowerCase();

  return (
    /\b(review|check|audit|analyse|analyze|incomplete|missing|empty)\b/.test(q) &&
    /\b(task|tasks|information|details|content|all|unit|units)\b/.test(q)
  ) ||
  /\b(check all tasks|review all tasks|find missing information|which tasks are incomplete)\b/.test(q);
}

// ---------- Detect list-all requests ----------

function isListAllQuery(query){
  const q = String(query || '').toLowerCase();

  return /\ball tasks?\b|\bevery task\b|\ball units?\b|\ball three units?\b|\blist (all|everything|tasks)\b|\bshow (me )?(all|everything)\b|\bwhat tasks\b/.test(q);
}

// ---------- Assistant scope protection ----------

function isAppRelatedQuestion(query){
  const q = String(query || '').toLowerCase();

  const appWords = [
    'task', 'tasks', 'visa', 'documentation', 'verification',
    'unit', 'units', 'office manager', 'ivs', 'boi',
    'login', 'log in', 'password', 'account', 'staff',
    'user', 'save', 'saved', 'delete', 'remove', 'download',
    'pdf', 'attachment', 'comment', 'procedure', 'step',
    'introduction', 'responsibility', 'responsibilities',
    'tools', 'photo', 'photos', 'sync', 'synchronise',
    'synchronization', 'refresh', 'activity log', 'gemini',
    'chatbot', 'assistant', 'application', 'app',
    'missing information', 'incomplete', 'review', 'audit'
  ];

  return appWords.some(word => q.includes(word));
}

// ---------- Format saved task information ----------

function formatTaskForAI(result){
  const t = normalizeTask(result.task);
  let output =
    result.unitLabel + ' - Task ' + (result.idx + 1) +
    ': ' + (t.title || '(Untitled task)') + '\n';

  const fields = [
    ['Introduction', t.intro],
    ['Responsibilities', t.responsibilities],
    ['Tools', t.tools]
  ];

  fields.forEach(pair => {
    const value = assistantPlainText(pair[1].html);

    if(value){
      output += pair[0] + ': ' + value + '\n';
    }
  });

  if(t.steps.length){
    output += 'Procedure steps:\n';

    t.steps.forEach((step, index) => {
      output += (index + 1) + '. ' +
        (step.text || '(empty step)');

      const notes = assistantPlainText(step.notesHtml);

      if(notes){
        output += ' - ' + notes;
      }

      output += '\n';
    });
  }

  if(t.comments.length){
    output += 'Comments:\n';

    t.comments.forEach(comment => {
      output += '- ' + (comment.text || '') + '\n';
    });
  }

  return output;
}

// ---------- Build context from saved tasks ----------

function buildContextForAI(query){
  const lines = [];
  const position = handlePositionQuery(query);

  if(position && position.task.title){
    lines.push(formatTaskForAI(position));

  }else if(isListAllQuery(query)){
    UNITS.forEach(unit => {
      lines.push('## ' + unit.label);

      const entries = (data[unit.key] || [])
        .map((task, index) => ({
          task: normalizeTask(task),
          index
        }))
        .filter(item => item.task.title);

      if(!entries.length){
        lines.push('(No titled tasks saved in this unit.)');
      }else{
        entries.forEach(item => {
          lines.push(
            'Task ' + (item.index + 1) +
            ': ' + item.task.title +
            ' (' + item.task.steps.length + ' steps)'
          );
        });
      }
    });

  }else{
    const results = searchTasks(query);

    if(!results.length){
      lines.push('(No matching saved task was found.)');
    }else{
      results.forEach(result => {
        lines.push(formatTaskForAI(result));
      });
    }
  }

  return lines.join('\n');
}
