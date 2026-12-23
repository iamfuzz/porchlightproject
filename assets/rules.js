fetch('/api/config').then((r) => r.json()).then((c) => {
  let length = 'no set length';
  if (c.minWords && c.wordLimit) length = `${c.minWords} to ${c.wordLimit} words`;
  else if (c.minWords) length = `at least ${c.minWords} words`;
  else if (c.wordLimit) length = `up to ${c.wordLimit} words`;
  document.getElementById('words').textContent = length;
  if (c.deadline) {
    const date = new Date(`${c.deadline}T12:00:00`).toLocaleDateString('en-US', { dateStyle: 'long' });
    document.getElementById('deadline').textContent = `11:59 p.m. Eastern, ${date}`;
  }
  if (c.criteria?.length) {
    document.getElementById('criteria').replaceChildren(...c.criteria.map((text) => {
      const li = document.createElement('li');
      li.textContent = text;
      return li;
    }));
  }
}).catch(() => {});
