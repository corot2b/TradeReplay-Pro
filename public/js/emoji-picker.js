// Categorized Emoji Picker flyout matching the reference drawing toolbar (Video 2).

const EMOJI_CATEGORIES = [
  {
    id: 'smileys', icon: '😀', title: 'Smileys & People',
    items: [
      '😀','😃','😄','😁','😆','😅','🤣','😂','🙂','🙃','😉','😊','😇','🥰',
      '😍','🤩','😘','😗','😚','😙','🥲','😋','😛','😜','🤪','😝','🤑','🤗',
      '🤭','🤫','🤔','🤐','🤨','😐','😑','😶','😏','😒','🙄','😬','🤥','😌',
      '😔','😪','🤤','😴','😷','🤒','🤕','🤢','🤮','🤧','🥵','🥶','🥴','😵',
      '🤯','🤠','🥳','😎','🤓','🧐','😕','😟','🙁','☹️','😮','😯','😲','😳',
      '🥺','😦','😧','😨','😰','😥','😢','😭','😱','😖','😣','😞','😓','😩',
      '😤','😡','😠','🤬','😈','👿','💀','☠️','💩','🤡','👻','👽','👾','🤖',
      '👍','👎','👌','✌️','🤞','🤟','🤘','🤙','👈','👉','👆','👇','☝️','✋',
      '🤚','🖐️','🖖','👋','👏','🙌','👐','🤲','🤝','🙏','💪','🧠','👀','🔥',
    ],
  },
  {
    id: 'food', icon: '🍔', title: 'Food & Drink',
    items: [
      '🍏','🍎','🍐','🍊','🍋','🍌','🍉','🍇','🍓','🫐','🍈','🍒','🍑','🥭',
      '🍍','🥥','🥝','🍅','🥑','🥦','🥕','🌽','🌶️','🧄','🧅','🥔','🍞','🥐',
      '🧀','🥚','🍳','🥓','🥩','🍗','🍖','🌭','🍔','🍟','🍕','🥪','🌮','🌯',
      '🍜','🍝','🍣','🍱','🥟','🍤','🍦','🍩','🍪','🎂','🍰','🧁','🍫','🍬',
      '☕','🍵','🥤','🧃','🍺','🍻','🥂','🍷','🥃','🍸','🍹','🍾','🧊','💧',
    ],
  },
  {
    id: 'sports', icon: '⚽', title: 'Activities & Trading',
    items: [
      '⚽','🏀','🏈','⚾','🥎','🎾','🏐','🏉','🎱','🏓','🏸','🏒','🥊','🥋',
      '⛳','🏹','🎣','🎯','🏆','🥇','🥈','🥉','🏅','🎖️','🎪','🎭','🎨','🎬',
      '📈','📉','📊','💹','💰','💵','💴','💶','💷','💸','💳','🪙','💎','🏦',
      '⚖️','🧮','📌','📍','🔔','🔕','⏰','⏱️','⏳','📅','🗓️','📝','✅','❌',
    ],
  },
  {
    id: 'travel', icon: '🚗', title: 'Travel & Rocket',
    items: [
      '🚀','🛸','✈️','🛫','🛬','🚁','🚗','🚕','🚙','🚌','🏎️','🚓','🚑','🚒',
      '🚲','🛵','🏍️','🚂','🚆','🚇','🚢','⛵','🛥️','⚓','🗺️','🧭','🌍','🌎',
      '🌏','🗽','🗼','🏰','🏛️','🏟️','🏠','🏢','🏗️','⛽','🚦','🚧','⭐','🌙',
    ],
  },
  {
    id: 'objects', icon: '💡', title: 'Objects & Lights',
    items: [
      '💡','🔦','🕯️','💻','🖥️','⌨️','🖱️','📱','📞','📡','🔋','🔌','🔍','🔎',
      '🔒','🔓','🔐','🔑','🗝️','🛡️','⚔️','🛠️','⚙️','🔧','🔨','🧰','🧲','🧪',
      '🧬','🔬','🔭','📦','📬','📢','📣','📯','🎵','🎶','🎧','🎤','🎥','📷',
    ],
  },
  {
    id: 'hearts', icon: '❤️', title: 'Hearts & Symbols',
    items: [
      '❤️','🧡','💛','💚','💙','💜','🖤','🤍','🤎','💔','❣️','💕','💞','💓',
      '💗','💖','💘','💝','💯','💢','💥','💫','💦','💨','⚡','❄️','☀️','🌈',
      '⚠️','🚫','⛔','🔞','♻️','✔️','☑️','✖️','➕','➖','➗','‼️','⁉️','❓',
      '❗','🔴','🟠','🟡','🟢','🔵','🟣','⚫','⚪','🔶','🔷','🔸','🔹','🔺',
    ],
  },
];

let el = null;
let activeCat = 'smileys';
let onPickCb = null;

function render() {
  const cat = EMOJI_CATEGORIES.find((c) => c.id === activeCat) || EMOJI_CATEGORIES[0];
  el.innerHTML = `
    <div class="emoji-tabs" role="tablist">
      ${EMOJI_CATEGORIES.map((c) => `<button type="button" class="emoji-tab${c.id === cat.id ? ' on' : ''}" data-ecat="${c.id}" title="${c.title}">${c.icon}</button>`).join('')}
    </div>
    <div class="emoji-cat-title">${cat.title}</div>
    <div class="emoji-grid">
      ${cat.items.map((e) => `<button type="button" class="emoji-cell" data-emoji="${e}">${e}</button>`).join('')}
    </div>
  `;
}

function ensure() {
  if (el) return el;
  el = document.createElement('div');
  el.className = 'emoji-flyout';
  el.hidden = true;
  document.body.append(el);
  el.addEventListener('click', (e) => {
    const tab = e.target.closest('[data-ecat]');
    if (tab) { activeCat = tab.dataset.ecat; render(); return; }
    const cell = e.target.closest('[data-emoji]');
    if (cell) {
      const emoji = cell.dataset.emoji;
      closeEmojiPicker();
      onPickCb?.(emoji);
    }
  });
  document.addEventListener('mousedown', (e) => {
    if (!el.hidden && !el.contains(e.target) && !e.target.closest('[data-tool="emojiMarker"], [data-group="emoji"]')) {
      closeEmojiPicker();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !el.hidden) closeEmojiPicker();
  });
  return el;
}

export function openEmojiPicker(anchor, onPick) {
  ensure();
  onPickCb = onPick;
  render();
  el.hidden = false;
  const r = anchor.getBoundingClientRect();
  const left = Math.min(window.innerWidth - 322, r.right + 8);
  const top = Math.max(8, Math.min(r.top, window.innerHeight - 420));
  el.style.left = `${Math.max(8, left)}px`;
  el.style.top = `${top}px`;
}

export function closeEmojiPicker() {
  if (el) el.hidden = true;
}

export const isEmojiPickerOpen = () => !!el && !el.hidden;
