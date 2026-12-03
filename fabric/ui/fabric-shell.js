(() => {
  const root = document.getElementById('fab3d');
  const palette = {
    Paper: null,
    Sky:['#d9ecff','#c7def5','#2d5b84','#17384f','#29475d','#24323d','#31414f','#a5cde9','#e1edf7','#c1d4e2'],
    Lemon:['#fff6cc','#ebe2b6','#7d6625','#4e4210','#5d4b1f','#363126','#464030','#dac781','#f5edcf','#ddd2ac'],
    Mint:['#ddf4e5','#c8e1d1','#2f6a4f','#1f4c38','#315540','#25372c','#33483b','#9acfb0','#e1f1e6','#c1d8ca'],
    Rose:['#ffe1dc','#eccbc6','#8b4d47','#5f3431','#703f3c','#3d2d2b','#503c39','#e4b0aa','#f7e6e2','#e2c8c3'],
    Stone:['#dedede','#c9c9c9','#4b4b4b','#2f2f2f','#424242','#2c2c2c','#3b3b3b','#d0d0d0','#f0f0f0','#c9c9c9']
  };
  const names = Object.keys(palette);
  const paper = document.getElementById('cycle-paper');
  let theme = localStorage.getItem('fabric3d-paper') || 'Paper';

  function applyPaper() {
    const colors = palette[theme];
    const tokens = ['--paper', '--secondary', '--accent', '--ink', '--muted'];
    tokens.forEach((token, index) => {
      if (colors) root.style.setProperty(token, 'light-dark(' + colors[index] + ',' + colors[index + 5] + ')');
      else root.style.removeProperty(token);
    });
    paper.setAttribute('aria-label', 'Change paper color. Current color: ' + theme);
  }

  paper.onclick = () => {
    theme = names[(names.indexOf(theme) + 1) % names.length];
    localStorage.setItem('fabric3d-paper', theme);
    applyPaper();
  };
  applyPaper();

  document.getElementById('focus-prompt').onclick = () => document.getElementById('fnew').click();
  const invoke = window.__TAURI__.core.invoke;
  document.querySelectorAll('[data-window]').forEach(button => {
    button.onclick = () => invoke('window_action', { action: button.dataset.window });
  });
  document.getElementById('window-drag').onmousedown = event => {
    if (event.button === 0) invoke('window_action', { action: event.detail === 2 ? 'maximize' : 'drag' });
  };
})();
