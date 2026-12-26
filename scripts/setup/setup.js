const token = location.hash.slice(1) || sessionStorage.getItem('setup');
if (token) sessionStorage.setItem('setup', token);
history.replaceState(null, '', '/');
const $ = selector => document.querySelector(selector);
const all = selector => [...document.querySelectorAll(selector)];
const output = $('output');
let revision;

function step(n) {
  all('section').forEach((section, i) => section.hidden = i !== n);
  all('nav button').forEach((button, i) => button.setAttribute('aria-current', i === n ? 'step' : 'false'));
  $('#step').textContent = 'Step ' + (n + 1) + ' of 5';
  output.textContent = '';
  window.scrollTo(0, 0);
}

function render(state) {
  $('#mode').textContent = (state.live ? 'Live voice' : 'Mock voice') + ' · Paid dialling ' + (state.dialling ? 'switch on' : 'off');
  $('#saved').textContent = state.exists ? 'Review existing settings. Only changes are applied.' : 'Choose where to run the bridge and how it should answer.';
  $('#mock').textContent = state.tested ? 'Passed · Run again' : 'Run test call';
  $('#guide').replaceChildren(...state.guide.map((text, i) => {
    const li = document.createElement('li');
    const item = i === 2 ? document.createElement('code') : document.createElement('span');
    item.textContent = text;
    li.append(item);
    return li;
  }));
  if ($('#fields').childElementCount) return;
  for (const field of state.fields) {
    const label = document.createElement('label');
    label.textContent = field.label;
    const input = document.createElement(field.choices ? 'select' : 'input');
    if (field.choices) for (const option of field.choices) input.add(new Option(option, option));
    if (field.secret) { input.type = 'password'; input.autocomplete = 'new-password'; }
    input.name = field.key;
    input.value = state.values[field.key] ?? '';
    if (field.platform) label.dataset.platform = field.platform;
    label.append(input);
    $('#fields').append(label);
  }
  const platform = $('[name=platform]');
  platform.onchange = () => all('[data-platform]').forEach(label => label.hidden = label.dataset.platform !== platform.value);
  platform.onchange();
}

async function request(action, data = {}) {
  all('button').forEach(button => button.disabled = true);
  output.className = '';
  output.textContent = action === 'mock' ? 'Building the image and checking audio. Keep this tab open.' : 'Working…';
  try {
    const response = await fetch('/api', { method: 'POST', headers: {
      Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
    }, body: JSON.stringify({ action, ...data }) });
    if (response.status === 403) throw new Error('Open the private link shown in the terminal.');
    if (response.status === 409) throw new Error('A check is already running.');
    const result = await response.json();
    if (!response.ok) throw new Error(result.message);
    if (action === 'state' || action === 'save') revision = result.state.revision;
    render(result.state);
    if (action === 'save') step(2);
    output.textContent = result.message;
  } catch (error) {
    output.className = 'error';
    output.textContent = error.message;
  } finally {
    all('button').forEach(button => button.disabled = false);
    all('[type=password]').forEach(input => input.value = '');
    if (output.textContent) output.scrollIntoView({ block: 'nearest' });
  }
}

all('[data-step]').forEach(button => button.onclick = () => step(Number(button.dataset.step)));
all('[data-action]').forEach(button => button.onclick = () => request(button.dataset.action));
all('form').forEach(form => form.onsubmit = event => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(form));
  if (form.id === 'settings') request('save', { values, revision });
  else request(form.id, values);
});
step(0);
request('state');
