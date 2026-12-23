fetch('/api/config').then((r) => r.json()).then((c) => {
  if (c.wordLimit) document.getElementById('words').textContent = `${c.wordLimit} words`;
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
