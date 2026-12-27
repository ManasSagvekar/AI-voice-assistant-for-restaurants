// Landing page: the account switcher (top right) and one link per configured table.

const ACCOUNTS = {
  guest: { initial: 'G', name: 'Guest', hi: 'Hi, Guest!', sub: 'Ordering from a table tablet', action: 'Choose your table', href: '#tables', avatar: 'bg-gold text-ink' },
  restaurant: { initial: 'R', name: 'Restaurant', hi: 'Restaurant staff', sub: 'Dashboard access needs the staff PIN', action: 'Open staff dashboard', href: '/restaurant', avatar: 'bg-ink text-gold' },
};
const KEY = 'crisp.account';
const OLD_KEY = 'tazte.account'; // the name used before the app was called Crisp
const read = () => { try { return localStorage.getItem(KEY) || localStorage.getItem(OLD_KEY); } catch (e) { return null; } };
const save = (v) => { try { localStorage.setItem(KEY, v); } catch (e) { /* storage unavailable */ } };

const btn = document.getElementById('acct-btn');
const pop = document.getElementById('acct-pop');
const rows = [...pop.querySelectorAll('[data-acct]')];

function paintAvatar(el, a) {
  el.textContent = a.initial;
  el.classList.remove('bg-gold', 'text-ink', 'text-white', 'bg-ink', 'text-gold');
  el.classList.add(...a.avatar.split(' '));
}

function select(id) {
  const a = ACCOUNTS[id] || ACCOUNTS.guest;
  if (!ACCOUNTS[id]) id = 'guest';
  paintAvatar(btn.querySelector('[data-avatar]'), a);
  paintAvatar(pop.querySelector('[data-avatar-lg]'), a);
  btn.querySelector('[data-name]').textContent = a.name;
  pop.querySelector('[data-hi]').textContent = a.hi;
  pop.querySelector('[data-sub]').textContent = a.sub;
  const action = pop.querySelector('[data-action]');
  action.textContent = a.action; action.href = a.href;
  rows.forEach((r) => r.setAttribute('aria-checked', String(r.dataset.acct === id)));
  document.querySelectorAll('[data-for]').forEach((s) => { s.hidden = s.dataset.for !== id; });
  save(id);
}

function open() {
  pop.hidden = false; btn.setAttribute('aria-expanded', 'true');
  (rows.find((r) => r.getAttribute('aria-checked') === 'true') || rows[0]).focus();
}
function close(refocus) {
  if (pop.hidden) return;
  pop.hidden = true; btn.setAttribute('aria-expanded', 'false');
  if (refocus) btn.focus();
}

btn.addEventListener('click', () => (pop.hidden ? open() : close(false)));
rows.forEach((r) => r.addEventListener('click', () => { select(r.dataset.acct); close(true); }));
pop.querySelector('[data-action]').addEventListener('click', () => close(false));
document.addEventListener('click', (e) => { if (!pop.contains(e.target) && !btn.contains(e.target)) close(false); });
document.addEventListener('keydown', (e) => {
  if (pop.hidden) return;
  if (e.key === 'Escape') { e.preventDefault(); close(true); return; }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const i = rows.indexOf(document.activeElement);
    rows[(i + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length].focus();
  }
});

select(read() || 'guest');

fetch('/api/config').then((r) => r.json()).then(({ tables, busy = [], mine = [], held = [], restaurant, service }) => {
  document.getElementById('restaurant-name').textContent = restaurant;
  document.title = restaurant;
  if (!service.active) { document.getElementById('paused').hidden = false; return; }
  const box = document.getElementById('tables');
  for (const t of tables) {
    // This device's own table always opens; one that is occupied or on another device doesn't.
    const own = mine.includes(t);
    const occupied = !own && (busy.includes(t) || held.includes(t));
    const choice = document.createElement(occupied ? 'button' : 'a');
    if (occupied) {
      choice.type = 'button';
      choice.disabled = true;
      choice.title = 'This table is in use';
      choice.setAttribute('aria-label', `Table ${t.slice(1)} is in use`);
    } else {
      choice.href = '/table/' + t.slice(1);
    }
    choice.className = 'chip glass-chip' + (occupied ? ' opacity-50 cursor-not-allowed' : '');
    choice.textContent = 'Table ' + t.slice(1) + (own ? ' · This device' : occupied ? ' · In use' : ' · Available');
    box.appendChild(choice);
  }
});
