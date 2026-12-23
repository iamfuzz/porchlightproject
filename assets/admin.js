const $ = (id) => document.getElementById(id);
let mustChange = false;

// Builds elements with textContent only, so nothing an applicant typed is ever treated as HTML.
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function say(text, isError) {
  $('message').textContent = text;
  $('message').classList.toggle('error', !!isError);
  if (text) window.scrollTo(0, 0);
}

function show(view) {
  for (const id of ['login', 'change', 'app']) $(id).hidden = id !== view;
}

async function api(path, body) {
  const res = await fetch(`/api/admin/${path}`, body === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (res.ok) return data;
  if (res.status === 401 && path !== 'login') show('login');
  if (res.status === 403 && data.error.startsWith('Change your password')) {
    mustChange = true;
    $('cancel').hidden = true;
    show('change');
  }
  throw new Error(data.error);
}

async function run(action, success = '') {
  try {
    say('');
    await action();
    if (success) say(success);
  } catch (err) {
    say(err.message, true);
  }
}

function card(s, criteria, isAdmin) {
  const labels = criteria.length ? criteria : ['Score (0 to 10)'];
  const inputs = labels.map((_, i) => el('input', {
    type: 'number', min: 0, max: 10, step: 0.5, required: true, value: s.myPoints?.[i] ?? '',
  }));
  const form = el('form', { className: 'scores' },
    ...labels.map((label, i) => el('label', {}, label, inputs[i])),
    el('button', { type: 'submit' }, 'Save my score'));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    run(async () => {
      await api(`score/${s.id}`, { points: inputs.map((i) => Number(i.value)) });
      await load(false);
    }, `Score saved for #${s.id}.`);
  });

  const status = el('select', {}, ...['received', 'scored', 'finalist', 'winner']
    .map((v) => el('option', { value: v, selected: v === s.status }, v)));
  status.addEventListener('change', () => run(async () => {
    try {
      await api(`status/${s.id}`, { status: status.value });
    } finally {
      await load(false);
    }
  }));

  let summary = s.myPoints ? 'You have scored this essay.' : 'Not scored by you yet.';
  if (isAdmin) {
    summary = s.average === null ? 'not scored' : `average ${s.average.toFixed(1)} from ${s.graders} grader(s)`;
  }
  return el('div', { className: 'card' },
    el('h3', {}, `#${s.id}`),
    el('p', { className: 'muted' }, summary),
    ...(s.name ? [el('p', {}, el('strong', {}, `${s.name} (${s.email})`))] : []),
    s.fileType
      ? el('a', { className: 'btn', href: `/api/admin/file/${s.id}`, target: '_blank' },
        s.fileType === 'application/pdf' ? 'Open PDF' : 'Download Word file')
      : el('div', { className: 'essay' }, s.text),
    ...(s.fileType ? [el('p', { className: 'muted' }, 'Uploaded file: length is not checked automatically.')] : []),
    form,
    ...(isAdmin ? [el('label', {}, 'Status', status)] : []));
}

function reviewerRow(email) {
  const remove = el('button', { type: 'button', className: 'plain' }, 'Remove');
  remove.addEventListener('click', () => {
    if (!window.confirm(`Remove ${email}? Scores already given are kept.`)) return;
    run(async () => {
      await api('reviewer-remove', { email });
      $('invite').hidden = true;
      await load(false);
    }, `Removed ${email}.`);
  });
  return el('p', {}, `${email} `, remove);
}

// fillSettings is false after scoring so unsaved settings edits are not overwritten.
async function load(fillSettings = true) {
  const { email, role, settings, submissions, reviewers = [] } = await api('data');
  const isAdmin = role === 'admin';
  for (const node of document.querySelectorAll('.admin-only')) node.hidden = !isAdmin;
  $('reviewers').replaceChildren(...reviewers.map(reviewerRow));
  show('app');
  $('who').textContent = `Logged in as ${email}`;
  if (fillSettings && isAdmin) {
    $('deadline').value = settings.deadline;
    $('minWords').value = settings.minWords;
    $('wordLimit').value = settings.wordLimit;
    $('criteria').value = settings.criteria.join('\n');
  }
  $('total').textContent = submissions.length;
  $('list').replaceChildren(...submissions.map((s) => card(s, settings.criteria, isAdmin)));
}

$('login').addEventListener('submit', (event) => {
  event.preventDefault();
  run(async () => {
    const password = $('password').value;
    const result = await api('login', { email: $('email').value, password });
    $('password').value = '';
    mustChange = result.mustChange;
    if (mustChange) {
      $('current').value = password;
      $('cancel').hidden = true;
      show('change');
      say('Choose a new password before continuing.');
    } else {
      await load();
    }
  });
});

$('change').addEventListener('submit', (event) => {
  event.preventDefault();
  if ($('next').value !== $('again').value) return say('The new passwords do not match.', true);
  run(async () => {
    await api('password', { current: $('current').value, next: $('next').value });
    $('change').reset();
    mustChange = false;
    await load();
  }, 'Password changed.');
});

$('open-change').addEventListener('click', () => {
  $('cancel').hidden = false;
  show('change');
});
$('cancel').addEventListener('click', () => show('app'));
$('logout').addEventListener('click', () => run(async () => {
  await api('logout', {});
  $('invite').hidden = true;
  $('invite').textContent = '';
  show('login');
}));

$('add-reviewer').addEventListener('submit', (event) => {
  event.preventDefault();
  run(async () => {
    const { email, password } = await api('reviewer', { email: $('reviewer-email').value });
    await load(false);
    $('add-reviewer').reset();
    $('invite').textContent = `Send this to ${email} (shown only once):\n\nJudging page: ${window.location.origin}/admin/\nEmail: ${email}\nTemporary password: ${password}`;
    $('invite').hidden = false;
  });
});

$('settings').addEventListener('submit', (event) => {
  event.preventDefault();
  run(async () => {
    await api('settings', {
      deadline: $('deadline').value,
      minWords: Number($('minWords').value),
      wordLimit: Number($('wordLimit').value),
      criteria: $('criteria').value.split('\n').map((c) => c.trim()).filter(Boolean),
    });
    await load();
  }, 'Settings saved.');
});

$('reveal').addEventListener('click', () => {
  if (!window.confirm('Show the winners’ names to all admins? Do this after scoring is finished.')) return;
  run(async () => {
    await api('reveal', {});
    await load(false);
  });
});

$('delete-all').addEventListener('click', () => {
  const answer = window.prompt('This removes every essay and score. Type DELETE to confirm.');
  if (answer === null) return;
  run(async () => {
    await api('delete-all', { confirm: answer });
    await load(false);
  }, 'All submissions deleted.');
});

load().catch(() => show(mustChange ? 'change' : 'login'));
