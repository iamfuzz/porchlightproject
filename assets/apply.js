const $ = (id) => document.getElementById(id);
let widget;
let wordLimit = 0;

function say(text, isError) {
  $('message').textContent = text;
  $('message').classList.toggle('error', !!isError);
}

fetch('/api/config').then((r) => r.json()).then((c) => {
  if (!c.open) {
    $('closed').hidden = false;
    return;
  }
  wordLimit = c.wordLimit;
  const range = c.minWords && c.wordLimit ? `${c.minWords} to ${c.wordLimit}`
    : c.minWords ? `at least ${c.minWords}` : c.wordLimit ? `up to ${c.wordLimit}` : '';
  $('instructions').textContent = `Do one of these, not both.${range ? ` Essays should be ${range} words.` : ''} Leave your name out of the essay.`;
  $('form').hidden = false;
  const script = document.createElement('script');
  script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
  script.onload = () => {
    widget = window.turnstile.render('#turnstile', { sitekey: c.turnstileSiteKey });
  };
  document.head.append(script);
}).catch(() => {
  $('closed').hidden = false;
});

$('essay').addEventListener('input', () => {
  const words = $('essay').value.trim().split(/\s+/).filter(Boolean).length;
  $('count').textContent = `${words} words${wordLimit ? ` of ${wordLimit}` : ''}`;
});

$('form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const file = $('file').files[0];
  if (!file === !$('essay').value.trim()) return say('Upload a document or paste your essay (one, not both).', true);
  if (file && file.size > 5 * 1024 * 1024) return say('That file is larger than 5 MB.', true);

  const button = event.submitter;
  button.disabled = true;
  say('Sending…');
  try {
    const res = await fetch('/api/submit', { method: 'POST', body: new FormData($('form')) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    $('number').textContent = data.confirmation;
    $('form').hidden = true;
    $('done').hidden = false;
    window.scrollTo(0, 0);
  } catch (err) {
    say(err.message || 'Something went wrong. Please try again.', true);
    button.disabled = false;
    window.turnstile?.reset(widget);
  }
});
