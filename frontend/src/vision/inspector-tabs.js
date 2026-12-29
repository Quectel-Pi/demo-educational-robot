export function initializeInspectorTabs({ root, onSelect, signal }) {
  const names = ['guide', 'python', 'camera', 'ultrasonic', 'lighting', 'buzzer'];
  const $ = (id) => root.getElementById(id);
  const tabs = names.map((name) => $(`tab-${name}`));
  const inspector = $('python-pane').closest('.inspector');

  function select(index) {
    const name = names[index];
    inspector.dataset.view = name;
    names.forEach((key, i) => {
      $(`${key}-pane`).hidden = i !== index;
      tabs[i].setAttribute('aria-selected', String(i === index));
      tabs[i].tabIndex = i === index ? 0 : -1;
    });
    $('copy-code').hidden = name !== 'python';
    onSelect(name);
  }

  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => select(index), { signal });
    tab.addEventListener('keydown', (event) => {
      let next;
      switch (event.key) {
        case 'Home': next = 0; break;
        case 'End': next = names.length - 1; break;
        case 'ArrowLeft': next = (index + names.length - 1) % names.length; break;
        case 'ArrowRight': next = (index + 1) % names.length; break;
        default: return;
      }
      event.preventDefault();
      select(next);
      tabs[next].focus();
    }, { signal });
  });
  select(names.indexOf('python'));
}