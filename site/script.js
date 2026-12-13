const tabs = [...document.querySelectorAll('[role="tab"]')];

function selectTab(tab) {
  for (const item of tabs) {
    const selected = item === tab;
    item.setAttribute('aria-selected', String(selected));
    item.tabIndex = selected ? 0 : -1;
    document.getElementById(item.getAttribute('aria-controls')).hidden = !selected;
  }
  document.querySelector('.copy-status').textContent = '';
}

tabs.forEach((tab, index) => {
  tab.addEventListener('click', () => selectTab(tab));
  tab.addEventListener('keydown', (event) => {
    let next;
    if (event.key === 'ArrowRight') next = tabs[(index + 1) % tabs.length];
    if (event.key === 'ArrowLeft') next = tabs[(index - 1 + tabs.length) % tabs.length];
    if (event.key === 'Home') next = tabs[0];
    if (event.key === 'End') next = tabs[tabs.length - 1];
    if (!next) return;
    event.preventDefault();
    selectTab(next);
    next.focus();
  });
});

if (navigator.clipboard?.writeText) {
  document.querySelectorAll('[data-copy]').forEach((button) => {
    button.hidden = false;
    button.addEventListener('click', async () => {
      const status = document.querySelector('.copy-status');
      const code = document.getElementById(`code-${button.dataset.copy}`).textContent;
      try {
        await navigator.clipboard.writeText(code);
        status.textContent = 'Commands copied. Your terminal is next.';
      } catch {
        status.textContent = 'Copy unavailable. Select the commands above to copy them.';
      }
    });
  });
}

// Each frame is a real CLI startup capture. Reveal the provider's existing
// 10px character cells in the SVG coordinate system of the 1028 × 848 images.
async function startProviderPreview() {
  const figure = document.querySelector('.hero-terminal');
  const capture = figure.querySelector('.terminal-capture');
  const frames = [...capture.querySelectorAll('img[data-provider]')];
  const label = figure.querySelector('.terminal-provider');
  const kind = figure.querySelector('.preview-kind');
  const wipe = figure.querySelector('.terminal-wipe');
  const [mask, cursor] = wipe.querySelectorAll('rect');
  const toggle = figure.querySelector('.preview-toggle');
  const next = figure.querySelector('.preview-next');
  const fullSize = figure.querySelector('.terminal-actions a');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  try {
    await Promise.all(frames.map(frame => frame.decode()));
  } catch {
    return; // Keep the first capture and its full-size link if a frame fails.
  }

  let index = 0;
  let paused = motion.matches;
  let timer;
  let count = 0;
  let deleting = false;

  function selectFrame(i) {
    frames[index].hidden = true;
    index = i % frames.length;
    const frame = frames[index];
    frame.hidden = false;
    kind.textContent = frame.hasAttribute('data-local') ? 'LOCAL' : 'CLOUD';
    capture.href = fullSize.href = frame.src;
    capture.setAttribute('aria-label', 'View full-size ' + frame.alt);
  }

  function render() {
    const name = frames[index].dataset.provider;
    label.textContent = name.slice(0, count);
    // The title says "LM Studio", but the CLI prints "lmstudio" in eight cells.
    const shown = label.textContent.replaceAll(' ', '').length;
    const total = name.replaceAll(' ', '').length;
    const x = 164 + 10 * shown;
    mask.setAttribute('x', x);
    mask.setAttribute('width', (total - shown) * 10 + 1);
    cursor.setAttribute('x', x);
    wipe.classList.toggle('is-typing', count < name.length);
  }

  function tick() {
    if (deleting && count === 0) {
      selectFrame(index + 1);
      deleting = false;
    }
    count += deleting ? -1 : 1;
    render();
    const complete = count === frames[index].dataset.provider.length;
    if (complete) deleting = true;
    timer = setTimeout(tick, complete ? 2800 : count === 0 ? 230 : deleting ? 70 : 135);
  }

  function settle() {
    clearTimeout(timer);
    count = frames[index].dataset.provider.length;
    deleting = true;
    render();
    toggle.textContent = paused ? 'Play' : 'Pause';
    if (!paused && !document.hidden) timer = setTimeout(tick, 2800);
  }

  toggle.addEventListener('click', () => { paused = !paused; settle(); });
  next.addEventListener('click', () => { selectFrame(index + 1); settle(); });
  motion.addEventListener('change', () => { paused = motion.matches; settle(); });
  document.addEventListener('visibilitychange', settle);
  toggle.hidden = next.hidden = false;
  if (paused || document.hidden) settle();
  else tick();
}

startProviderPreview();
