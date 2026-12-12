const find = selector => document.querySelector(selector);
const menu = find('#menu');
const nav = find('#navigation');
function toggleMenu(open) {
  menu.setAttribute('aria-expanded', String(open));
  nav.classList.toggle('open', open);
}
menu.hidden = false;
menu.onclick = () => {
  const open = !nav.classList.contains('open');
  toggleMenu(open);
  if (open) nav.querySelector('a').focus({ preventScroll: true });
};
document.addEventListener('click', event => {
  if (!menu.contains(event.target)) toggleMenu(false);
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && nav.classList.contains('open')) {
    toggleMenu(false);
    menu.focus();
  }
});
find('header').addEventListener('focusout', event => {
  if (!event.currentTarget.contains(event.relatedTarget)) toggleMenu(false);
});

const screenLink = find('#screen');
const shot = find('#screen img');
const views = {
  editor: [shot.alt, find('#caption').textContent],
  titles: ['The Last Umbrella motion title over a rainy scene', 'Choose from 100 motion titles. Selected templates support word accents and headline wrapping.'],
  graded: ['Astronaut footage with the Copper Night look and color controls', 'Apply a LUT to a single clip or carry a look across cuts with an adjustment layer.'],
  export: ['RTX enhancement settings in the clip inspector', 'Enhance clips with the optional NVIDIA RTX pack or use the built-in Studio Sharp upscaler.']
};
const gallery = find('.gallery');
gallery.hidden = false;
gallery.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  const key = button.dataset.view;
  for (const item of gallery.children) item.setAttribute('aria-pressed', String(item === button));
  screenLink.href = shot.src = 'assets/' + key + '.webp';
  screenLink.setAttribute('aria-label', 'Enlarge ' + button.textContent + ' screenshot');
  [shot.alt, find('#caption').textContent] = views[key];
});

const dialog = find('dialog');
const player = find('video');
const expanded = find('dialog img');
if (dialog.showModal) {
  for (const link of [screenLink, find('#watch')]) {
    link.onclick = event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      const isImage = link === screenLink;
      player.hidden = isImage;
      expanded.hidden = !isImage;
      if (isImage) {
        expanded.src = shot.src;
        expanded.alt = shot.alt;
      } else {
        player.src = link.href;
      }
      dialog.showModal();
      if (!isImage) player.play().catch(() => { /* Manual playback remains available. */ });
    };
  }
  dialog.onclick = event => {
    if (event.target === dialog) dialog.close();
  };
  dialog.onclose = () => {
    player.pause();
    player.removeAttribute('src');
    player.load();
  };
}

const copy = find('#copy');
copy.hidden = false;
copy.onclick = async () => {
  const prompt = find('#prompt');
  try {
    await navigator.clipboard.writeText(prompt.textContent);
    find('#status').textContent = 'Prompt copied.';
  } catch {
    const range = document.createRange();
    range.selectNodeContents(prompt);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    find('#status').textContent = 'Prompt selected. Use Copy on your device.';
  }
};

const wipe = find('#wipe');
wipe.hidden = false;
wipe.oninput = () => {
  wipe.parentElement.style.setProperty('--split', wipe.value + '%');
  wipe.setAttribute('aria-valuetext', wipe.value + '% original');
};
wipe.oninput();

// This small color study leaves the product screenshots unaltered.
const themes = {
  'Nixtio Bento': ['#e3e5ed', '#ffffff', '#171920', '#171920', '#ffffff'],
  'Liquid Glass': ['#102341', '#233e65', '#e8f7ff', '#7dd3fc', '#122646'],
  'Alabaster Ink': ['#eeeef2', '#fcfcff', '#151824', '#000000', '#ffffff'],
  'Obsidian Dot': ['#090b11', '#181a22', '#f8f8ff', '#f28c28', '#121318'],
  'Carbon Pro': ['#121217', '#28282e', '#fffdf8', '#ffab54', '#141416'],
  'Tactile Espresso': ['#221811', '#443025', '#fff0de', '#ffb474', '#24160f'],
  'Warm Paper': ['#eee6dc', '#fffdf8', '#221c16', '#aa410b', '#ffffff'],
  'Matcha Zen': ['#e3edde', '#f7fbf3', '#18351e', '#286437', '#ffffff']
};
const theme = find('#theme');
const mini = find('.mini');
for (const name of Object.keys(themes)) theme.add(new Option(name, name));
function stylePreview() {
  const palette = themes[theme.value];
  ['--base', '--panel', '--text', '--accent', '--label'].forEach((key, i) => mini.style.setProperty(key, palette[i]));
  mini.dataset.layout = find('#layout').value;
  mini.dataset.icons = find('#icons').value;
}
find('.controls').onchange = stylePreview;
stylePreview();
find('.try').hidden = false;

function expandLinkedSection() {
  const target = document.getElementById(location.hash.slice(1));
  if (target?.tagName === 'DETAILS') target.open = true;
  if (target === find('#watch') && dialog.showModal && !dialog.open) target.click();
}
window.addEventListener('hashchange', expandLinkedSection);
expandLinkedSection();
